/**
 * M33 — project-local plugin overlay loader.
 *
 * The second of the two M33 tracks (the first being the process-global
 * `loadWorkspacePlugins`). This one loads plugins committed into a repo at
 * `<cwd>/.claude4spec/plugins/<pkg>/` and builds a per-`ProjectContext`
 * `ProjectPluginOverlay`. Because a `git clone` brings this code with it,
 * loading is gated by `trustProjectPlugins` — the CALLER decides trust and only
 * invokes `loadProjectOverlay` when trusted; `enumerateOverlayPackages` is the
 * code-free probe used to drive the trust prompt.
 *
 * Per package, each step is isolated in its own try/catch so one bad plugin is
 * skipped — never failing the project build:
 *   1. Resolve entry  — package.json main/module/exports, else index.{js,mjs}.
 *   2. Dynamic import — `import(pathToFileURL(entry))` (native ESM).
 *   3. Validate+gate  — shared with the workspace loader (hostApiVersion+engines).
 *   4. Lower entities — `lowerEntityContribution`, enforcing within-overlay
 *      type uniqueness (second duplicate → PLUGIN_TYPE_CONFLICT, rejected).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { entryCacheBust } from './cache-bust.js';
import {
  contributedSkillSlugs,
  extractManifest,
  gateManifest,
  isValidManifestShape,
  type PluginLoadRecord,
} from './loader.js';
import {
  lowerEntityContribution,
  synthesizeMount,
  admitSkillContextTypes,
  validateSkillContribution,
  validateWritingStyle,
} from './manifest-adapter.js';
import { admitSubagentContextTypes, hostApiContextTypesFor, scopeSkills, type ScopedPluginSkill } from './contribution-scope.js';
import { attachComposition } from './composition-validation.js';
import { installPluginRuntimeResolver } from './plugin-runtime-resolver.js';
import type { BackendModule, OverlayPluginRecord, ProjectPluginOverlay, UnloadedSkillSlug } from './types.js';
import type {
  PluginCommandContribution,
  PluginSubagentContribution,
  PluginSkillContribution,
} from '../../../shared/plugin-host/manifest.js';

/** Importer seam — overridable in tests; defaults to native dynamic import. */
export type PluginImporter = (specifier: string) => Promise<unknown>;
const defaultImporter: PluginImporter = (specifier) => import(specifier);

export interface ProjectOverlayResult {
  /** The overlay, or `undefined` when no loadable project-local module exists. */
  overlay: ProjectPluginOverlay | undefined;
  /** Per-package diagnostics for the per-project `/_meta/plugins` route. */
  records: PluginLoadRecord[];
  /** M15/M37: trusted project-local skills (both manifest slots, lowered to one
   *  shape), pushed into SkillRegistry. */
  skills: PluginSkillContribution[];
  /**
   * 2.1.88 (rev-0001): `skills`, each carried with the `ContextType` set of its
   * package's declared Host API version — what the fan-out into the SkillRegistry
   * reads, so the declared set never has to be looked up by object identity.
   */
  scopedSkills: ScopedPluginSkill[];
  /**
   * 2.1.9: skill slugs of trusted project-local packages that did not load — gate
   * skipped after the manifest was read, or a single entry rejected by the
   * `contextTypes` check. Reported to the SkillRegistry as "known, unresolved".
   */
  unloadedSkills: UnloadedSkillSlug[];
  /** Best-effort detach of imported project-local modules (see dispose note). */
  dispose: () => void;
}

/** Absolute path to a project's local plugins directory. */
export function projectPluginsDir(cwd: string): string {
  return path.join(cwd, '.claude4spec', 'plugins');
}

/**
 * Package directory names under `<cwd>/.claude4spec/plugins/`. Pure FS read — no
 * code runs — so it is safe to call before the trust decision (drives the prompt
 * and the untrusted-layer diagnostics).
 */
export function enumerateOverlayPackages(cwd: string): string[] {
  const dir = projectPluginsDir(cwd);
  let entries: fs.Dirent[];
  try {
    if (!fs.existsSync(dir)) return [];
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/**
 * 2.2.26 (M13 `m13actv0`, M33 `m33trst0`) — the name a project-local package
 * declares in its `package.json`, read as data: no code runs, so it is safe
 * before the trust decision. Before consent the manifest is never read, so this
 * (beside the package directory id) is the only name under which a
 * `disabledPlugins` entry can be recognised as an overlay plugin of the
 * untrusted layer. `undefined` when the file is absent, unreadable or carries
 * no string `name`.
 */
export function readOverlayPackageName(cwd: string, pkg: string): string | undefined {
  try {
    const raw = fs.readFileSync(path.join(projectPluginsDir(cwd), pkg, 'package.json'), 'utf8');
    const name = (JSON.parse(raw) as { name?: unknown }).name;
    return typeof name === 'string' && name.length > 0 ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 2.2.26 (M13 `m13actv0`) — for the REFUSED records of an untrusted overlay
 * (`PLUGIN_PROJECT_UNTRUSTED`), package directory id → the name its
 * `package.json` declares. Fed to `consolidate` as
 * `PoolDiagnostics.overlayDeclaredNames`, so a `disabledPlugins` name of an
 * overlay plugin written before consent is reported `untrusted`, not `unknown`.
 * Code-free, like `enumerateOverlayPackages`.
 */
export function untrustedOverlayDeclaredNames(
  cwd: string,
  records: readonly PluginLoadRecord[],
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const record of records) {
    if (record.code !== 'PLUGIN_PROJECT_UNTRUSTED') continue;
    const name = readOverlayPackageName(cwd, record.package);
    if (name) names[record.package] = name;
  }
  return names;
}

/** True when the project ships at least one local plugin package. */
export function hasProjectPlugins(cwd: string): boolean {
  return enumerateOverlayPackages(cwd).length > 0;
}

/**
 * Resolve a package.json `exports` field to a relative entry path. Handles the
 * common shapes: a bare string, the `"."` subpath, and a conditions object
 * (`{ import, default, require, node }`) at either the top level or under `"."`.
 * Returns the first string match (preferring ESM `import`/`default`), or
 * undefined if no string entry is reachable (caller falls back to module/main).
 * Exported so the workspace-tier frontend resolver reuses the same condition
 * handling for a plugin's `exports['./frontend']` (see `frontend-assets.ts`).
 */
export function resolveExportsEntry(exp: unknown): string | undefined {
  if (typeof exp === 'string') return exp;
  if (!exp || typeof exp !== 'object') return undefined;
  const obj = exp as Record<string, unknown>;
  // Subpath map: drill into "." first, then treat the whole object as conditions.
  const dot = obj['.'];
  if (typeof dot === 'string') return dot;
  const conditions = (dot && typeof dot === 'object' ? (dot as Record<string, unknown>) : obj);
  for (const key of ['import', 'module', 'default', 'node', 'require']) {
    const v = conditions[key];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

/** Resolve the ESM entry file of a package directory. Returns null if none found. */
function resolveEntry(pkgDir: string): string | null {
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        main?: string;
        module?: string;
        exports?: unknown;
      };
      const rel = resolveExportsEntry(pkg.exports) ?? pkg.module ?? pkg.main;
      if (rel) {
        const abs = path.resolve(pkgDir, rel);
        if (fs.existsSync(abs)) return abs;
      }
    } catch {
      /* fall through to index.* probing */
    }
  }
  for (const candidate of ['index.js', 'index.mjs', 'index.cjs']) {
    const abs = path.join(pkgDir, candidate);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

/**
 * Load and validate the trusted project-local overlay for `cwd`. The caller must
 * have already confirmed `trustProjectPlugins === true`; this function executes
 * project-committed code.
 */
export async function loadProjectOverlay(
  cwd: string,
  importer: PluginImporter = defaultImporter,
): Promise<ProjectOverlayResult> {
  const records: PluginLoadRecord[] = [];
  const modules = new Map<string, BackendModule>();
  const originByType = new Map<string, string>();
  const skills: PluginSkillContribution[] = [];
  const scopedSkills: ScopedPluginSkill[] = [];
  const unloadedSkills: UnloadedSkillSlug[] = [];
  // M33: non-entity capabilities of trusted project-local plugins. An
  // entity-less plugin (commands/subagents only) still produces these.
  const commands: PluginCommandContribution[] = [];
  const subagents: PluginSubagentContribution[] = [];
  const teardowns: Array<() => void> = [];
  // 2.2.26 (M13 `m13pool0`, `m13actv0`): one record per LOADED trusted package —
  // with or without entities — named by its manifest, so `disabledPlugins`, the
  // shadowing by plugin name and the type's activation filter see the overlay
  // plugin under the name the user writes, with its contributions.
  const plugins: OverlayPluginRecord[] = [];

  // Bind the bare `@c4s/plugin-runtime` alias before the first overlay import. This
  // layer needs it most: a project-local package is loaded by raw `import()` of its
  // resolved entry, with no bridge to the host's own `node_modules`. Guarded so a
  // project with no local plugins never spawns a loader thread (this runs per
  // ProjectContext, unlike the once-per-process base load).
  const overlayPackages = enumerateOverlayPackages(cwd);
  if (overlayPackages.length > 0) installPluginRuntimeResolver();

  for (const pkg of overlayPackages) {
    const pkgDir = path.join(projectPluginsDir(cwd), pkg);
    const origin = path.join('.claude4spec', 'plugins', pkg);
    const base: PluginLoadRecord = { package: pkg, status: 'loaded', layer: 'overlay', trust: 'trusted', origin };

    const entry = resolveEntry(pkgDir);
    if (!entry) {
      // 2.1.116 (M33): a missing ESM entry is an import failure, as in the base
      // loader — `PLUGIN_INVALID_MANIFEST` is reserved for a manifest that was read.
      const reason = 'no resolvable ESM entry (package.json main/module/exports or index.{js,mjs,cjs})';
      console.warn(`[overlay-loader] PLUGIN_IMPORT_FAILED ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code: 'PLUGIN_IMPORT_FAILED', reason });
      continue;
    }

    let mod: unknown;
    try {
      mod = await importer(pathToFileURL(entry).href + entryCacheBust(entry));
    } catch (err) {
      const reason = (err as Error).message;
      console.warn(`[overlay-loader] PLUGIN_IMPORT_FAILED ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code: 'PLUGIN_IMPORT_FAILED', reason });
      continue;
    }

    const manifest = extractManifest(mod);
    if (!isValidManifestShape(manifest)) {
      const reason = 'package does not export a valid PluginManifest (manifest/default)';
      console.warn(`[overlay-loader] PLUGIN_INVALID_MANIFEST ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code: 'PLUGIN_INVALID_MANIFEST', reason });
      continue;
    }

    const gate = gateManifest(manifest);
    if (gate) {
      console.warn(`[overlay-loader] ${gate.code} ${pkg}: ${gate.reason}`);
      const detail = `project-local package "${manifest.name}" was skipped by the loader: ${gate.code} — ${gate.reason}`;
      for (const slug of contributedSkillSlugs(manifest)) unloadedSkills.push({ slug, plugin: manifest.name, detail });
      records.push({
        ...base,
        status: gate.status,
        code: gate.code,
        reason: gate.reason,
        migration: gate.migration,
        manifestName: manifest.name,
        manifestVersion: manifest.version,
      });
      continue;
    }

    // Lower contributions (entities + skills) before committing — a throw on
    // either fails the whole plugin atomically.
    let lowered: BackendModule[];
    let pkgSkills: PluginSkillContribution[];
    const rejectedSkills: string[] = [];
    const declaredSet = hostApiContextTypesFor(manifest.hostApiVersion);
    try {
      // M13: synthesizeMount is the same choke point registry.ts's
      // `validateAndLower` (and its commit-time slot) uses for base-layer
      // envelopes — apply it here too, or an overlay entity authored with the
      // declarative backend.{service,routes,mcpServer} style would register
      // successfully but never get a mount, silently going inert (no DI, no
      // REST, no MCP tools).
      // 0.2.4: and so is `attachComposition`, for the same reason. A descriptor
      // is a licence to DELETE from named tables; an overlay plugin is
      // project-committed code that arrives with a `git clone`, so it is the
      // LAST layer that should be exempt from the check base-layer plugins get.
      // Peers are the overlay's own modules — the prefix rule is what stops a
      // type claiming another layer's table (`note` cannot name `ac`), so the
      // cross-layer case needs no cross-layer peer list.
      const overlayBatch: BackendModule[] = [...modules.values()];
      lowered = (manifest.contributes?.entities ?? [])
        .map(lowerEntityContribution)
        .map(synthesizeMount)
        .map((m) => {
          const validated = attachComposition(m, overlayBatch);
          overlayBatch.push(validated);
          return validated;
        });
      // 0.2.66: same warn-and-skip on `contextTypes` as the base layer — see the
      // note in `registry.ts`. Overlay packages are the ones most likely to carry
      // a hand-written manifest, so the layer that must not abort on a typo is
      // this one above all.
      pkgSkills = [
        ...admitSkillContextTypes(
          manifest.name,
          manifest.contributes?.skills ?? [],
          rejectedSkills,
          declaredSet,
        ).map(
          validateSkillContribution,
        ),
        ...(manifest.contributes?.writingStyles ?? []).map(validateWritingStyle),
      ];
    } catch (err) {
      const reason = (err as Error).message;
      console.warn(`[overlay-loader] PLUGIN_INVALID_MANIFEST ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code: 'PLUGIN_INVALID_MANIFEST', reason });
      continue;
    }

    // Enforce within-overlay (same-layer) type uniqueness — against the other
    // project-local plugins, and (2.1.63) within this one manifest, so no
    // `modules.set` below ever overwrites a type silently.
    const twice = lowered.find((m, i) => lowered.findIndex((o) => o.type === m.type) !== i);
    const conflict = twice ?? lowered.find((m) => modules.has(m.type));
    if (conflict) {
      const reason = twice
        ? `type "${conflict.type}" is contributed twice by this project-local plugin`
        : `type "${conflict.type}" already provided by another project-local plugin (origin ${originByType.get(conflict.type)})`;
      console.warn(`[overlay-loader] PLUGIN_TYPE_CONFLICT ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code: 'PLUGIN_TYPE_CONFLICT', reason });
      continue;
    }

    // 0.2.15 — the `contributes.referenceTypes` registration that used to sit
    // here is gone with the slot. A project-local plugin contributes entities,
    // writing styles, skills, commands and subagents; XML reference tags are no longer
    // among them.
    for (const m of lowered) {
      modules.set(m.type, m);
      originByType.set(m.type, origin);
    }
    skills.push(...pkgSkills);
    scopedSkills.push(...scopeSkills(pkgSkills, declaredSet.contextTypes, { plugin: manifest.name, layer: 'overlay' }));
    for (const slug of rejectedSkills) {
      unloadedSkills.push({
        slug,
        plugin: manifest.name,
        detail: `entry "${slug}" of project-local package "${manifest.name}" was rejected by the loader (contextTypes outside the declared Host API version's context types)`,
      });
    }
    // M33: capture non-entity capabilities + teardown of this trusted plugin.
    commands.push(...(manifest.contributes?.commands ?? []));
    // 2.1.88 (rev-0002): an explicit subagent `contextTypes` outside the declared
    // Host API version's set drops that entry with a warning, as in `registry.ts`.
    subagents.push(...admitSubagentContextTypes(manifest.name, manifest.contributes?.subagents ?? [], declaredSet));
    // 0.2.29 — the slot is OPTIONAL and its absence is the normal case, so no
    // warning: a declarative overlay package holds no resource of its own. When
    // it IS declared it goes into `teardowns`, which is the legitimate
    // own-resources teardown (see `dispose` below).
    if (typeof manifest.onUnregister === 'function') {
      teardowns.push(manifest.onUnregister.bind(manifest));
    }
    plugins.push({
      name: manifest.name,
      contributedTypes: lowered.map((m) => m.type),
      contributes: manifest.contributes ?? {},
    });
    records.push({
      ...base,
      manifestName: manifest.name,
      manifestVersion: manifest.version,
      contributedTypes: lowered.map((m) => m.type),
    });
  }

  // Node's ESM registry caches modules by URL — a true unload is not possible.
  // dispose() runs each plugin's optional `onUnregister` — its OWN resources,
  // the only thing that hook is for since 0.2.29 — then drops the host-side
  // references (mirrors clearMcpFactories); a rebuild re-imports (cached) fresh
  // manifests. Dropping those references is the host's half, and it happens
  // whether or not any plugin declared a hook.
  const dispose = () => {
    for (const teardown of teardowns) {
      try {
        teardown();
      } catch (err) {
        console.warn(`[overlay-loader] onUnregister threw during dispose: ${(err as Error).message}`);
      }
    }
    modules.clear();
    originByType.clear();
    plugins.length = 0;
  };

  // No loaded trusted package ⇒ no overlay host layer. 2.2.26 (M13 `m13pool0`):
  // ANY loaded package — also one contributing only writing styles, skills,
  // commands or subagents — is a plugin of the effective pool (it can be
  // disabled, and the type's activation filter judges it), so it produces an
  // overlay. M33: the host attributes the commands and subagents of an
  // entity-less overlay plugin to that plugin, and hands them out only while
  // it is active (`listContributions`).
  if (plugins.length === 0) {
    return { overlay: undefined, records, skills, scopedSkills, unloadedSkills, dispose };
  }

  const overlay: ProjectPluginOverlay = {
    listLocal: () => Array.from(modules.values()),
    origin: (type) => originByType.get(type) ?? '',
    listPlugins: () => plugins,
    listCommands: () => commands,
    listSubagents: () => subagents,
  };

  return { overlay, records, skills, scopedSkills, unloadedSkills, dispose };
}
