import type { ParsedArgs } from '../args.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { delegateGet } from '../delegate.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import type { PluginLoadCode } from '../../../server/core/plugin-host/loader.js';
import type {
  OverlayPackageTrust,
  ProjectPluginMetaRecord,
  ProjectPluginsMetaResponse,
} from '../../../server/core/plugin-host/meta-plugins.js';

/**
 * M11 / M33 — `c4s plugins <list|status|doctor>`.
 *
 * ## 0.2.13 item 25: whose loader is being reported
 *
 * Until this release the three subcommands ran a SECOND plugin loader inside the
 * `c4s` process (`collectPluginDiagnostics`): registry, built-in envelopes,
 * workspace packages, project overlay — the whole bootstrap, a second time. The
 * output was then presented as the project's plugin state.
 *
 * It was not. It was the state the CLI process WOULD have loaded, on this node
 * version, from this cwd, with whatever the package pool looked like at that
 * moment. The server running next to it could have — and after any install,
 * routinely did — a different answer. Two loaders means two answers, and the
 * question these subcommands exist for ("why is my entity type not active?") is
 * exactly the one where being told about the wrong process is worse than not
 * asking: `list` would show a package the server never loaded, and `doctor`
 * would pronounce a host-API verdict on a process that serves nothing.
 *
 * So the loader is gone from this process and the subcommands read the
 * server's diagnostics route, answered by the host that actually mounted the
 * types.
 *
 * ## 2.1.120 (M11 `m11plcmd`, M33 `mb89ks1x`, `854vqiup`): the effective pool
 *
 * All three subcommands read the PER-PROJECT route
 * `GET /api/projects/:id/_meta/plugins` (DTO `project-plugins-response`) — the
 * effective pool, base ∪ the project's overlay — and never the process-level
 * `GET /api/_meta/plugins`, which knows the base alone. The request goes through
 * {@link delegateGet}, whose base is the resolved project's `/api/projects/:id`
 * prefix, so the address is the project route by construction.
 *
 * The report follows the route's contract: the project's trust decision
 * (`trust`: `true` / `false`, `null` while undecided) and, per overlay package,
 * its own trust state (`trusted` / `untrusted`) kept apart from its status — an
 * untrusted overlay package is `trust: 'untrusted'` AND `status: 'skipped'` with
 * `PLUGIN_PROJECT_UNTRUSTED`, two fields, never the old combined
 * `untrusted-skipped` label. A base package carries no trust state (`null`).
 */

/** Where the three subcommands read: relative to the project prefix `/api/projects/:id`. */
const PROJECT_PLUGINS_ROUTE = '/_meta/plugins';

/**
 * The codes `doctor` aggregates into `HOST_API_INCOMPATIBLE`.
 *
 * Keyed on the CODE, not on `status === 'incompatible'`, and the distinction is
 * load-bearing. `incompatible` (M33 `854vqiup`) is a `hostApiVersion` MAJOR other
 * than the host's — the one case carrying `migration` — so two of the ways a
 * package can be turned away by the compatibility gate come back `skipped`:
 *
 *   - an `engines.node` miss (`PLUGIN_ENGINE_UNSATISFIED`), and
 *   - a host-API range unsatisfied within the host's major, or one whose major
 *     cannot be read (`PLUGIN_HOST_API_MISMATCH` with no migration).
 *
 * Filtering on the status dropped both, which meant `doctor` — the subcommand
 * whose entire job is to explain why a package did not load — stayed silent
 * about a package the loader had refused. `gateManifest` is the one place that
 * decides this, and these are its two codes.
 */
const INCOMPATIBLE_CODES: ReadonlySet<PluginLoadCode> = new Set<PluginLoadCode>([
  'PLUGIN_HOST_API_MISMATCH',
  'PLUGIN_ENGINE_UNSATISFIED',
]);

export async function runPlugins(args: ParsedArgs): Promise<void> {
  const sub = args.positional[0] ?? 'list';
  if (!['list', 'status', 'doctor'].includes(sub)) {
    throw new CliError('INVALID_ARGS', `unknown plugins subcommand '${sub}'`, 'use list | status | doctor');
  }

  const diag = (await delegateGet(args, PROJECT_PLUGINS_ROUTE)) as ProjectPluginsMetaResponse;
  const projectTrust = projectTrustDecision(diag);

  if (sub === 'list') {
    writeOutput(
      {
        hostApiVersion: diag.hostApiVersion,
        trust: projectTrust,
        localPluginsPresent: diag.localPluginsPresent ?? false,
        packages: diag.packages.map((p) => ({
          package: p.package,
          tier: p.layer ?? 'base',
          version: p.manifestVersion ?? null,
          contributedTypes: p.contributedTypes ?? [],
        })),
      },
      args,
    );
    return;
  }

  if (sub === 'status') {
    // One row per base AND overlay package of the effective pool: its load
    // `status` (`loaded` / `skipped` / `incompatible` / `failed`) with code and
    // reason, its layer and — for an overlay package — its trust state, separate
    // from the status. Always exit 0, whatever the statuses.
    writeOutput(
      {
        hostApiVersion: diag.hostApiVersion,
        trust: projectTrust,
        localPluginsPresent: diag.localPluginsPresent ?? false,
        packages: diag.packages.map((p) => ({
          package: p.package,
          tier: p.layer ?? 'base',
          status: p.status,
          code: p.code ?? null,
          reason: p.reason ?? null,
          hostApiVersion: diag.hostApiVersion,
          trust: packageTrust(p),
        })),
      },
      args,
    );
    return;
  }

  // doctor — emit the repair path for every incompatible package, then exit
  // non-zero if any exist (report on stdout first, error summary on stderr).
  const incompatible = diag.packages.filter((p) => p.code != null && INCOMPATIBLE_CODES.has(p.code));
  writeOutput(
    {
      hostApiVersion: diag.hostApiVersion,
      trust: projectTrust,
      incompatible: incompatible.map((p) => ({
        package: p.package,
        tier: p.layer ?? 'base',
        status: p.status,
        code: p.code ?? null,
        builtAgainst: p.code === 'PLUGIN_HOST_API_MISMATCH' ? p.reason ?? null : null,
        // The only field an `engines` miss has to offer — without it such a
        // package would appear in the report as a name and three nulls.
        reason: p.reason ?? null,
        migration: p.migration ?? null,
        /**
         * 0.2.65 — the APPLICABLE migration descriptors, per incompatible
         * package, at the top level of the row.
         *
         * They were already in the report, one level down inside `migration`,
         * which made the one part of the answer a reader acts on the one part
         * they had to go looking for. `migration` stays for what only it carries
         * (`targetHostApiVersion`, `shimAvailable`); the descriptors are the
         * repair path, so they sit next to the package they repair. Empty for a
         * `skipped` miss (an `engines` miss, a range unsatisfied within the
         * host's major), which has no migration path. Crossing the `2.0.0`
         * major, this list is exactly the envelope slots that major removed
         * (see `HOST_API_CHANGELOG`).
         */
        migrations: p.migration?.migrations ?? [],
      })),
      /**
       * 2.1.41 (M13) — registration warnings: a `ref` flag in a forbidden place,
       * or a `ref` naming a type no registered package contributes. Reported, never
       * fatal — every package listed here loaded, so they do not affect `ok` or
       * the exit code.
       */
      warnings: diag.packages.flatMap((p) =>
        (p.warnings ?? []).map((message) => ({ package: p.package, tier: p.layer ?? 'base', message })),
      ),
      ok: incompatible.length === 0,
    },
    args,
  );
  if (incompatible.length > 0) {
    const names = incompatible.map((p) => p.package).join(', ');
    throw new CliError(
      'HOST_API_INCOMPATIBLE',
      `${incompatible.length} package(s) the host refused to load: ${names}`,
      `target hostApiVersion "${diag.hostApiVersion}" — see the migration descriptors above`,
    );
  }
}

/** The project's trust decision as the route carries it; `null` while undecided (no key). */
function projectTrustDecision(diag: ProjectPluginsMetaResponse): boolean | null {
  return typeof diag.trust === 'boolean' ? diag.trust : null;
}

/**
 * Trust state of one package for `status`: an overlay package's own
 * `trusted` / `untrusted`, independent of its status; `null` for a base package,
 * which no trust gate applies to.
 */
function packageTrust(p: ProjectPluginMetaRecord): OverlayPackageTrust | null {
  if (p.layer !== 'overlay') return null;
  // The route always carries an overlay record's trust state (`toOverlayMetaRecord`).
  return p.trust;
}

export const pluginsCommand: CliCommandContribution = {
  name: 'plugins',
  executionMode: 'server-delegating',
  flags: [],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'HOST_API_INCOMPATIBLE'],
  handler: runPlugins,
};
