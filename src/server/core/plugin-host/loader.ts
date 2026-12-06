/**
 * M33 plugin loader — the single mechanism that turns workspace-declared npm
 * packages into registered host capabilities, run identically from every entry
 * point (server, `c4s`, `c4s-mcp`, `c4s-reader`).
 *
 * Four steps, per package, each isolated in its own try/catch so a single bad
 * plugin is skipped — never crashing the process:
 *   1. Dynamic import      — `await import(pkg)` (native ESM).
 *   2. Manifest extraction — `mod.manifest` or `mod.default`.
 *   3. Validation gate     — hostApiVersion range + engines.node.
 *   4. Registration        — `registry.registerPlugin(manifest)`.
 */

import { pathToFileURL, fileURLToPath } from 'node:url';
import semver from 'semver';
import type { PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { HOST_API_VERSION, parseMajor } from '../../../shared/plugin-host/manifest.js';
import {
  buildMigrationInfo,
  rangeMajor,
  type PluginMigrationInfo,
} from '../../../shared/plugin-host/host-api.js';
import { entryCacheBust } from './cache-bust.js';
import { installPluginRuntimeResolver } from './plugin-runtime-resolver.js';
import { discoverBuiltinEnvelopes } from './builtin-envelopes.js';
import { PluginTypeConflictError } from './manifest-adapter.js';
import type { PluginRegistry } from './types.js';
import type { BasePackageLocator } from './workspace-packages.js';

/**
 * Load status of one base or overlay package (M33 "Status pakietu i werdykt
 * nakładki"):
 *   - `loaded`       — import, validation gate and registration all passed;
 *   - `skipped`      — none of the package's code ran: `PLUGIN_HOST_API_MISMATCH`
 *                      (range unsatisfied within the host's Host API major, or a
 *                      major that cannot be read off the range),
 *                      `PLUGIN_ENGINE_UNSATISFIED`, `PLUGIN_NOT_INSTALLED` (base)
 *                      or `PLUGIN_PROJECT_UNTRUSTED` (overlay);
 *   - `incompatible` — `PLUGIN_HOST_API_MISMATCH` with a `hostApiVersion` major
 *                      other than the host's; the record carries `migration`,
 *                      also when its descriptor list is empty;
 *   - `failed`       — loading broke: `PLUGIN_IMPORT_FAILED` (a thrown `import()`
 *                      or no ESM entry), `PLUGIN_INVALID_MANIFEST` or
 *                      `PLUGIN_TYPE_CONFLICT` (a type collision within one layer).
 */
export const PLUGIN_LOAD_STATUSES = ['loaded', 'skipped', 'incompatible', 'failed'] as const;
export type PluginLoadStatus = (typeof PLUGIN_LOAD_STATUSES)[number];

export type PluginLoadCode =
  | 'PLUGIN_HOST_API_MISMATCH'
  | 'PLUGIN_ENGINE_UNSATISFIED'
  | 'PLUGIN_IMPORT_FAILED'
  | 'PLUGIN_INVALID_MANIFEST'
  // Base layer (2.1.58): a listed package absent from the workspace `node_modules`.
  | 'PLUGIN_NOT_INSTALLED'
  // Both layers (2.1.63 — the base too): a type already provided within the layer.
  | 'PLUGIN_TYPE_CONFLICT'
  // Overlay layer:
  | 'PLUGIN_PROJECT_UNTRUSTED';

/** Which layer a record belongs to — base (workspace/npm) vs overlay (project-local). */
export type PluginLayer = 'base' | 'overlay';

/**
 * Per-package outcome. Adds `layer` (base/overlay), `trust`, `origin`
 * (project-local source path), and `shadows`/`shadowedTypes` — all optional so
 * base records keep their shape.
 */
export interface PluginLoadRecord {
  /** Source identifier: the npm package name, or a synthetic id for built-ins. */
  package: string;
  status: PluginLoadStatus;
  /** Machine code for skipped/incompatible/failed packages. */
  code?: PluginLoadCode;
  /** Human-readable explanation for skipped/failed packages. */
  reason?: string;
  manifestName?: string;
  manifestVersion?: string;
  /** Entity types this package contributed (only when `loaded`). */
  contributedTypes?: string[];
  /** Which layer this record came from (base/overlay). */
  layer?: PluginLayer;
  /** Trust state of the project-local layer (overlay only). */
  trust?: 'trusted' | 'untrusted';
  /** Source path under `<cwd>/.claude4spec/plugins/` (overlay only). */
  origin?: string;
  /**
   * M33: present on `incompatible` records — the repair path (target
   * Host API version, applicable migration descriptors, shim availability).
   */
  migration?: PluginMigrationInfo;
  /**
   * 2.1.41 (M13) — registration warnings for the types this package contributed:
   * a `ref` flag in a forbidden place, or a `ref` naming a type no registered
   * package contributes. The package is `loaded` regardless; `c4s plugins doctor`
   * prints these lines.
   */
  warnings?: string[];
}

export interface PluginLoadResult {
  records: PluginLoadRecord[];
}

/** Module importer — overridable in tests; defaults to native dynamic import. */
export type PluginImporter = (specifier: string) => Promise<unknown>;
const defaultImporter: PluginImporter = (specifier) => import(specifier);

/** Pull the `PluginManifest` off a freshly-imported module namespace. Shared by
 * the workspace loader and the project-local overlay loader. */
export function extractManifest(mod: unknown): PluginManifest | null {
  if (mod == null || typeof mod !== 'object') return null;
  const ns = mod as Record<string, unknown>;
  const candidate = (ns.manifest ?? ns.default) as PluginManifest | undefined;
  if (candidate == null || typeof candidate !== 'object') return null;
  return candidate;
}

/** A structurally-valid manifest carries at least string `name` + `hostApiVersion`. */
export function isValidManifestShape(manifest: PluginManifest | null): manifest is PluginManifest {
  return (
    manifest != null &&
    typeof manifest.name === 'string' &&
    typeof manifest.hostApiVersion === 'string'
  );
}

/**
 * 2.1.9 (M33 `m33load01`) — the skill slugs a manifest carries, from both skill
 * slots (`contributes.skills` and the `contributes.writingStyles` sugar). Read off
 * a manifest that did not pass the gate, so nothing here is validated: an entry
 * without a usable slug simply has nothing to report.
 */
export function contributedSkillSlugs(manifest: PluginManifest): string[] {
  const c = (manifest.contributes ?? {}) as PluginManifest['contributes'];
  const entries: unknown[] = [
    ...(Array.isArray(c.skills) ? c.skills : []),
    ...(Array.isArray(c.writingStyles) ? c.writingStyles : []),
  ];
  const slugs: string[] = [];
  for (const e of entries) {
    const slug = e && typeof e === 'object' ? (e as { slug?: unknown }).slug : undefined;
    if (typeof slug === 'string' && slug.length > 0 && !slugs.includes(slug)) slugs.push(slug);
  }
  return slugs;
}

/**
 * The load record's code for a registration the registry refused: a type the
 * base already holds is `PLUGIN_TYPE_CONFLICT` (2.1.63, M13 `m13pool0`); every
 * other refusal is a manifest the registry could not lower.
 */
function registrationFailure(err: unknown): { code: PluginLoadCode; reason: string } {
  if (err instanceof PluginTypeConflictError) {
    return { code: 'PLUGIN_TYPE_CONFLICT', reason: err.message.replace(`${err.code}: `, '') };
  }
  return { code: 'PLUGIN_INVALID_MANIFEST', reason: (err as Error).message };
}

/** engines.node satisfied by the running node? Missing constraint = satisfied. */
function enginesSatisfied(manifest: PluginManifest): boolean {
  const node = manifest.engines?.node;
  if (!node) return true;
  return semver.satisfies(process.versions.node, node);
}

/**
 * Outcome of the compatibility gate. `status` lets the caller record an
 * `incompatible` (a `hostApiVersion` major other than the host's — carries a
 * `migration` repair path) distinctly from a `skipped` (a host-api miss within
 * the host's major or with an unreadable major, or an `engines` miss).
 */
export interface GateResult {
  status: 'skipped' | 'incompatible';
  code: PluginLoadCode;
  reason: string;
  migration?: PluginMigrationInfo;
}

/**
 * Compatibility gate shared by all layers: hostApiVersion range + engines.node.
 * Returns `null` when the manifest may register; otherwise the gate result.
 *
 * An unsatisfied `hostApiVersion` range is classified by its MAJOR (M33
 * `m33load01`, `mb89ks1x`): a major other than the host's Host API major →
 * `incompatible` with `migration`; the host's own major (the range needs a
 * newer minor or patch) or a major that cannot be read off the range →
 * `skipped`. Both carry `PLUGIN_HOST_API_MISMATCH`. The status follows the
 * majors alone — not whether any migration descriptor exists: an `incompatible`
 * record carries `migration` even when its descriptor list is empty. An
 * `engines` miss → `skipped`.
 */
export function gateManifest(manifest: PluginManifest): GateResult | null {
  if (!semver.satisfies(HOST_API_VERSION, manifest.hostApiVersion)) {
    const reason = `host API ${HOST_API_VERSION} does not satisfy plugin requirement "${manifest.hostApiVersion}"`;
    const pluginMajor = rangeMajor(manifest.hostApiVersion);
    const hostMajor = parseMajor(HOST_API_VERSION);
    if (pluginMajor != null && hostMajor != null && pluginMajor !== hostMajor) {
      return {
        status: 'incompatible',
        code: 'PLUGIN_HOST_API_MISMATCH',
        reason,
        // `buildMigrationInfo` reads the same two majors, so it answers here; the
        // fallback only keeps the status independent of the descriptor lookup.
        migration: buildMigrationInfo(manifest.hostApiVersion) ?? {
          targetHostApiVersion: HOST_API_VERSION,
          migrations: [],
          shimAvailable: false,
        },
      };
    }
    return { status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH', reason };
  }
  if (!enginesSatisfied(manifest)) {
    return {
      status: 'skipped',
      code: 'PLUGIN_ENGINE_UNSATISFIED',
      reason: `node ${process.versions.node} does not satisfy engines.node "${manifest.engines?.node}"`,
    };
  }
  return null;
}

/**
 * Load and register the given workspace plugin packages onto `registry`.
 * Returns one record per package for the diagnostics route. Never throws.
 *
 * 2.1.58 (M33 `m33l2001` step 1 (iii)): with a `locator` — the base tier's
 * workspace packages — each package is resolved in the workspace `node_modules`
 * and the loader imports the very file the locator resolved (the same file
 * whose directory the `plugins:base` mount watches). A listed package that is
 * not installed there is `skipped` with `PLUGIN_NOT_INSTALLED` and a reason
 * naming the directory — the diagnosis `c4s plugins status` prints — and the
 * start goes on. The loader never installs it. Without a locator the specifier
 * is imported as given (built-in envelopes pass `file://` URLs).
 */
export async function loadWorkspacePlugins(
  registry: PluginRegistry,
  packageNames: string[],
  importer: PluginImporter = defaultImporter,
  locator?: BasePackageLocator,
): Promise<PluginLoadResult> {
  const records: PluginLoadRecord[] = [];

  // Bind the bare `@c4s/plugin-runtime` alias before the first plugin import.
  // Installing here rather than at the call sites keeps this the "single mechanism
  // run identically from every entry point" the docblock above promises. Skipped
  // when there is nothing to load, so a plugin-free CLI never spawns a loader thread.
  if (packageNames.length > 0) installPluginRuntimeResolver();

  for (const pkg of packageNames) {
    let specifier = pkg;
    if (locator) {
      if (!locator.isInstalled(pkg)) {
        // M33 `854vqiup`: a listed base package absent from the workspace
        // `node_modules` is `skipped` + PLUGIN_NOT_INSTALLED, its reason naming the directory.
        const reason = `package "${pkg}" is not installed in ${locator.nodeModulesDir} — install it there (npm install ${pkg}); the server never installs packages`;
        console.warn(`[plugin-loader] PLUGIN_NOT_INSTALLED ${pkg}: ${reason}`);
        records.push({ package: pkg, status: 'skipped', layer: 'base', code: 'PLUGIN_NOT_INSTALLED', reason });
        continue;
      }
      const entry = locator.resolveEntry(pkg);
      if (!entry) {
        const reason = `package "${pkg}" in ${locator.nodeModulesDir} has no ESM entry (exports "." under import/node/default, or main)`;
        console.warn(`[plugin-loader] PLUGIN_IMPORT_FAILED ${pkg}: ${reason}`);
        records.push({ package: pkg, status: 'failed', layer: 'base', code: 'PLUGIN_IMPORT_FAILED', reason });
        continue;
      }
      specifier = pathToFileURL(entry).href;
    }
    let mod: unknown;
    try {
      mod = await importer(specifier);
    } catch (err) {
      const reason = (err as Error).message;
      console.warn(`[plugin-loader] PLUGIN_IMPORT_FAILED ${pkg}: ${reason}`);
      records.push({ package: pkg, status: 'failed', layer: 'base', code: 'PLUGIN_IMPORT_FAILED', reason });
      continue;
    }

    const manifest = extractManifest(mod);
    if (!isValidManifestShape(manifest)) {
      const reason = 'package does not export a valid PluginManifest (manifest/default)';
      console.warn(`[plugin-loader] PLUGIN_INVALID_MANIFEST ${pkg}: ${reason}`);
      records.push({ package: pkg, status: 'failed', layer: 'base', code: 'PLUGIN_INVALID_MANIFEST', reason });
      continue;
    }

    const base: PluginLoadRecord = {
      package: pkg,
      status: 'loaded',
      layer: 'base',
      manifestName: manifest.name,
      manifestVersion: manifest.version,
    };

    const gate = gateManifest(manifest);
    if (gate) {
      console.warn(`[plugin-loader] ${gate.code} ${pkg}: ${gate.reason}`);
      // 2.1.9: the manifest WAS read, so its skill slugs are known — report them to
      // the skill registry, which then resolves them with "envelope not loaded"
      // rather than "outside the registry". (A package whose import threw has no
      // manifest and reports nothing.)
      registry.noteUnloadedSkills(
        manifest.name,
        contributedSkillSlugs(manifest),
        `package "${manifest.name}" was skipped by the loader: ${gate.code} — ${gate.reason}`,
      );
      records.push({
        ...base,
        status: gate.status,
        code: gate.code,
        reason: gate.reason,
        migration: gate.migration,
      });
      continue;
    }

    try {
      registry.registerPlugin(manifest);
    } catch (err) {
      const { code, reason } = registrationFailure(err);
      console.warn(`[plugin-loader] ${code} ${pkg}: ${reason}`);
      records.push({ ...base, status: 'failed', code, reason });
      continue;
    }

    records.push({
      ...base,
      contributedTypes: (manifest.contributes.entities ?? []).map((e) => e.type),
    });
  }

  return { records };
}

/**
 * 0.2.2 (brief item 10) — step 1 of discovery gains a THIRD sub-source: built-in
 * envelopes from `<hostRoot>/plugins/*`, registered BEFORE `node_modules` packages
 * and before the workspace registry (M31).
 *
 * The ordering is deliberate, not incidental: core code registers first and so
 * claims its types. A later base package contributing one of them is rejected with
 * `PLUGIN_TYPE_CONFLICT` (2.1.63, M13 `m13pool0` — no silent last-wins within the
 * base); replacing an envelope's type is the project overlay's job, which shadows
 * it per project.
 *
 * Envelopes are trusted by virtue of living in the host repo and are therefore NOT
 * subject to `trustProjectPlugins` — that gate wraps only the project-local overlay
 * (`<cwd>/.claude4spec/plugins/`). They also resolve `@c4s/plugin-runtime` intra-repo
 * by IMPORT RULE rather than through the bare-specifier resolver, which is what makes
 * extracting one to its own repo a change of resolution mechanism only, not of code.
 *
 * Delegates the per-package pipeline to `loadWorkspacePlugins` — same import →
 * manifest → version gate → `registerPlugin` steps, same per-package isolation —
 * then relabels each record with the envelope's directory name rather than the
 * `file://` specifier it was imported by.
 *
 * Returns `{records: []}` when there is no `plugins/` directory, which is the
 * normal state until the first envelope lands.
 */
export async function loadBuiltinEnvelopes(
  registry: PluginRegistry,
  importer: PluginImporter = defaultImporter,
  root?: string | null,
): Promise<PluginLoadResult> {
  const envelopes = root === undefined ? discoverBuiltinEnvelopes() : discoverBuiltinEnvelopes(root);
  if (envelopes.length === 0) return { records: [] };

  const bySpecifier = new Map(envelopes.map((e) => [e.specifier, e.name]));
  const result = await loadWorkspacePlugins(
    registry,
    envelopes.map((e) => e.specifier),
    importer,
  );
  return {
    records: result.records.map((r) => ({ ...r, package: bySpecifier.get(r.package) ?? r.package })),
  };
}

/**
 * Resolve a base package's main entry (the `.` export) to an absolute path,
 * using the SAME ESM resolution as the bootstrap `import(pkg)` — `import.meta.resolve`
 * honors the `import` condition, so an ESM-only package (`exports["."]` with only
 * `import`, no `require`/`default`) resolves where CJS `createRequire(...).resolve`
 * would throw `ERR_PACKAGE_PATH_NOT_EXPORTED`.
 *
 * 2.1.58: this is the host's OWN resolution — the one a predefined package
 * (shipped in the distribution's `node_modules`) resolves with, through the
 * base locator (`workspace-packages.ts`). A workspace-listed package resolves
 * in the workspace `node_modules` instead; the server hands the locator's
 * `resolveEntry` to `reloadPlugin` and to the base-watcher discovery, so load
 * and watch still share one resolution.
 */
export function resolveBaseEntry(pkg: string): string | null {
  try {
    return fileURLToPath(import.meta.resolve(pkg));
  } catch {
    return null;
  }
}

/** Seams for `reloadPlugin`. */
export interface ReloadPluginOptions {
  importer?: PluginImporter;
  /**
   * How the package's entry is resolved — the base locator's `resolveEntry`
   * (the workspace `node_modules`, the same resolution the bootstrap load used).
   * Required: a reload never falls back to the host's own resolution.
   */
  resolveEntry: (pkg: string) => string | null;
  cacheBust?: (entry: string) => string;
}

/**
 * M33 — hot-reload pipeline for ONE base (workspace/npm) package.
 *
 * Atomicity: the failure modes the brief names "old stays" — import failure,
 * missing manifest export, incompatible major — are all checked BEFORE any
 * teardown, so the previously-registered version remains registered and the
 * caller surfaces a warning.
 *
 * 0.2.29 — once a fresh, compatible manifest IS in hand, the pipeline is:
 *   1. cache-bust the dynamic import (above)
 *   2a. PLUGIN, optional — the OLD instance's `onUnregister`, if it declared one,
 *       releasing only its own `backend.mount` resources. A throw is a warning.
 *   2b. HOST, unconditional — `registry.unregisterPlugin(name)`, unwiring the
 *       envelope's capability over `contributedTypes[]`. 2a must never block 2b:
 *       a faulty plugin hook cannot hold up the host's own teardown.
 *   3. re-`registerPlugin`
 *   4. rebuild the `ProjectContext` (the caller's job — only there do the Express
 *      routes and MCP factories come down) + broadcast WS `plugin:reloaded`.
 *
 * Returns the per-package record (`loaded` / `skipped` / `failed`). Never throws.
 */
export async function reloadPlugin(
  registry: PluginRegistry,
  pkg: string,
  opts: ReloadPluginOptions,
): Promise<PluginLoadRecord> {
  const importer = opts.importer ?? defaultImporter;
  const resolveEntry = opts.resolveEntry;
  const cacheBust = opts.cacheBust ?? entryCacheBust;
  const base: PluginLoadRecord = { package: pkg, status: 'loaded', layer: 'base' };

  // Independently of `loadWorkspacePlugins`: a reload can be the first plugin import
  // of a process (e.g. a `tsx watch` respawn). The latch makes the repeat call free.
  // Note the cache-bust below busts the PLUGIN entry, never the host barrel — so a
  // reloaded plugin keeps resolving to the same live facade instance.
  installPluginRuntimeResolver();

  // 2.1.58: an unresolvable entry is a failed reload (old version retained),
  // never a bare `import(pkg)` — that would resolve from the HOST's location,
  // not from the workspace `node_modules` the package was loaded and watched in.
  const entry = resolveEntry(pkg);
  if (!entry) {
    const reason = `package "${pkg}" no longer resolves to an ESM entry`;
    console.warn(`[plugin-loader] reload PLUGIN_IMPORT_FAILED ${pkg}: ${reason} (old version retained)`);
    return { ...base, status: 'failed', code: 'PLUGIN_IMPORT_FAILED', reason };
  }
  const specifier = pathToFileURL(entry).href + cacheBust(entry);

  let mod: unknown;
  try {
    mod = await importer(specifier);
  } catch (err) {
    const reason = (err as Error).message;
    console.warn(`[plugin-loader] reload PLUGIN_IMPORT_FAILED ${pkg}: ${reason} (old version retained)`);
    return { ...base, status: 'failed', code: 'PLUGIN_IMPORT_FAILED', reason };
  }

  const manifest = extractManifest(mod);
  if (!isValidManifestShape(manifest)) {
    const reason = 'package does not export a valid PluginManifest (manifest/default)';
    console.warn(`[plugin-loader] reload PLUGIN_INVALID_MANIFEST ${pkg}: ${reason} (old version retained)`);
    return { ...base, status: 'failed', code: 'PLUGIN_INVALID_MANIFEST', reason };
  }

  const named = { ...base, manifestName: manifest.name, manifestVersion: manifest.version };
  const gate = gateManifest(manifest);
  if (gate) {
    console.warn(`[plugin-loader] reload ${gate.code} ${pkg}: ${gate.reason} (old version retained)`);
    return { ...named, status: gate.status, code: gate.code, reason: gate.reason, migration: gate.migration };
  }

  // Atomicity: validate + lower the NEW manifest BEFORE tearing the old one
  // down, so a structurally-broken new version leaves the old one in place
  // (parity with the import/gate failures above — "old stays").
  try {
    registry.validatePlugin(manifest);
  } catch (err) {
    const { code, reason } = registrationFailure(err);
    console.warn(`[plugin-loader] reload ${code} ${pkg}: ${reason} (old version retained)`);
    return { ...named, status: 'failed', code, reason };
  }
  // Fresh, compatible, valid: tear the old version down, then register the new.
  // 2a — the OLD, mounted instance's hook (the one that actually allocated any
  // resources in `backend.mount`); the freshly imported manifest has mounted
  // nothing yet. Optional, so most packages skip this entirely.
  const previous = registry.listPluginRecords().find((r) => r.name === manifest.name);
  try {
    previous?.onUnregister?.();
  } catch (err) {
    // Warning only — step 2b runs regardless.
    console.warn(
      `[plugin-loader] onUnregister of "${manifest.name}" threw: ${(err as Error).message} (continuing)`,
    );
  }
  // 2b — host-owned and unconditional.
  registry.unregisterPlugin(manifest.name);
  registry.registerPlugin(manifest);

  return {
    ...named,
    contributedTypes: (manifest.contributes.entities ?? []).map((e) => e.type),
  };
}
