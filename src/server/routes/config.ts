import { moduleMounted } from '../project-types/module-requirements.js';
import type { WritingStyleSummary, WritingStylesResponse } from '../../shared/writing-styles.js';
import { Router } from 'express';
import path from 'node:path';
import {
  readConfig,
  writeConfig,
  builtinRoot,
  configHash,
  normalizeCodeConfig,
  normalizeCommandsConfig,
  normalizeImplementationConfig,
  type Config,
  type NormalizedConfig,
} from '../config.js';
import { buildFieldRegistry } from '../settings/registry.js';
import {
  checkFieldType,
  deletePath,
  fieldPath,
  type FieldRegistry,
  getPath,
  hasEffect,
  hasPath,
  setPath,
  type FieldValidationContext,
} from '../settings/field-registry.js';
import { indexStatusRouter } from './index-status.js';
import type { ProjectionStatusRegistry } from '../services/projection-status.js';
import type { ContextInvalidation, Root } from '../../shared/types.js';
import type { AppConfigResponse } from '../../shared/app-config.js';
import { readPackageVersion } from '../../bin/c4s/package-version.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import {
  architectureCapabilities,
  probeToolGating,
  type ToolGatingStrength,
  type ToolGroup,
} from '@inharness-ai/agent-adapters';
import { CLAUDE_CODE_TASK_TRACKING_TOOLS } from '@inharness-ai/agent-adapters/claude-code';
import { DIRECT_FILESYSTEM_DENY_GROUPS, toolGatingProbeOptions } from '../services/agent-tool-posture.js';
import { DISABLED_PLUGINS_KEY, pluginBlacklistEntry, readDisabledPlugins } from '../core/plugin-host/disabled-plugins.js';
import { resolveAgentExecutionScope, TURN_ARCHITECTURE } from '../services/agent-execution-scope.js';
import { hostCapabilityRegistry, projectCapabilitySet, type ProjectCapabilities } from '../project-types/capabilities.js';
import { contextTypesFor, contextTypeShellRowsFor } from '../services/chat-context.js';
import { admittedUserRootKinds } from '../../shared/root-kinds.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import type { CellMode } from '../../shared/project-types.js';

/**
 * 2.2.26 (M13 `h1rio2i1`, L20 `0ws3sjd4`): the config keys the project type's
 * plugin activation filter reads (for Specification: `writingStyle`). A save of
 * any of them invalidates the context like a `context-rebuild` field — the
 * active plugin set is computed at the context's build. `[]` for a type without
 * a filter or one the registry does not know.
 */
export function activationFilterKeysOf(projectType: string): readonly string[] {
  return hostProjectTypeRegistry().get(projectType)?.pluginActivationFilter?.keys ?? [];
}

/** 2.2.8 (M77 `9ck78djl`): `{ others }` of a registered type; `{}` for a type the registry does not know. */
function accessOthersOf(projectType: string): { others?: Readonly<Record<string, CellMode>> } {
  const entry = hostProjectTypeRegistry().get(projectType);
  return entry ? { others: entry.capabilities.others } : {};
}

export interface ConfigRouterDeps {
  cwd: string;
  skillRegistry: SkillRegistry;
  /**
   * The roots the RUNNING context was built from — `config.roots[]` as the build read
   * it (2.1.58: no start flag overrides a root's `dir`). Optional so tests and any
   * other caller can fall back to the on-disk roots.
   */
  effectiveRoots?: Root[];
  /**
   * M31: PATCH touching a context-defining field invalidates the project
   * context, and (2.1.60, M13 `m13actv0`, M31 `m31ctx001`) the invalidation
   * rebuilds it at once, without waiting for a request. No restart, no banner.
   *
   * 0.2.113: the set is no longer a list here — it is every field whose declarant
   * gave it the `context-rebuild` effect class (see `settings/registry.ts`).
   * (`pagesDir` was named here until config
   * v4 replaced the scalar with `roots[]`.)
   *
   * 2.1.16 (M50 `8h2a734u`): a save whose only rebuilding field is `entities`
   * passes `{ reason: 'activation-changed' }` — the saving tab re-applies
   * activation itself, so the context's `project:disposed` must not reload it.
   */
  onContextConfigChanged?: (opts?: ContextInvalidation) => void;
  /**
   * 0.1.56: fired after a PATCH persists `onboardingCompleted: true` (Continue
   * or Skip), with the effective post-write pages-root dir. Wires the deferred,
   * idempotent welcome `pages/index.md` step so changing the pages root's dir in
   * onboarding can't leave an orphan index on the old path.
   */
  onOnboardingCompleted?: (effectivePagesDir: string) => void;
  /**
   * 0.2.113: the projection registry behind `/_meta/index-status` — the settings
   * module mounts that route together with `/config`. Absent ⇒ not mounted.
   */
  projectionStatus?: ProjectionStatusRegistry;
  /**
   * 2.1.77 (M57 `rdztxzb8`, M26 `vm9rajvn`): the project's capability set — fixed
   * for the context's life, given by the context factory. It decides the ACTIVE
   * keys: GET returns only them, PATCH writes only them. Absent ⇒ every capability
   * the host declares (no row is filtered out).
   */
  capabilities?: ProjectCapabilities;
  /**
   * 2.2.8 (M77 `m5rt1n64`): the project's own id in the workspace — an `access`
   * entry keyed by it is refused with `400`. Absent (rigs) = not checked.
   */
  projectId?: string;
}


/**
 * Single source of the GET/PATCH /config response shape (was duplicated
 * inline in startServer before the M31 carve). M31 drops port/mode (workspace
 * settings now) and serverStartedAt (nothing requires a restart anymore).
 */
function configResponse(
  c: NormalizedConfig,
  cwd: string,
  skillRegistry: SkillRegistry,
  inactiveKeys: readonly string[] = [],
  registry: FieldRegistry | undefined,
  capabilities: ProjectCapabilities | undefined,
  scopeRoots: Root[],
) {
  const body = baseConfigResponse(c, cwd, skillRegistry, scopeRoots, capabilities);
  // 2.1.77 (M26 `ournm78e`): the read answers ACTIVE keys only — a key of a
  // capability the project lacks is not returned, even though it lies in the file.
  stripInactiveKeys(body as unknown as Record<string, unknown>, inactiveKeys, registry);
  // 2.1.89 (M15 `ponc12lm`): the degraded-state signal is the key's own — it goes with it.
  if (inactiveKeys.includes('writingStyle')) delete (body as { writingStyleUnavailable?: unknown }).writingStyleUnavailable;
  // 2.1.93 (M64 `55smxc9f`): `code.specProjects` — only where M64 is mounted
  // (the subject `sources`). 2.2.8 (file v6): no key of the file any more —
  // derived by the thin adapter from the `access` entries holding the whole
  // `#spec-projects` package, so the current card keeps reading it.
  if (capabilities && moduleMounted(capabilities, 'M64')) {
    (body as unknown as Record<string, unknown>).code = { specProjects: normalizeCodeConfig(c).specProjects };
  }
  // 2.1.103 (M65): `implementation.*` — answered at its file path, with its
  // default, only where the key is active (the `code-write` capability). 2.1.129:
  // only `implementation.checks` is left (M65 `t7fw7nwq`).
  if (capabilities && !inactiveKeys.includes('implementation.checks')) {
    (body as unknown as Record<string, unknown>).implementation = normalizeImplementationConfig(c);
  }
  // 2.1.117 (M68 `v38b9gxj`): `commands` — answered at its file path, with its
  // default (`[]`); the `#commands` settings card lists it read-only. 2.2.8
  // (brief §1.5): only where the key is active (the subject `commands`, M68's
  // requirement); elsewhere the project does not have it.
  if (!inactiveKeys.includes('commands')) {
    (body as unknown as Record<string, unknown>).commands = normalizeCommandsConfig(c);
  }
  // 2.1.77 (M57 `rdztxzb8`, M26 `7f76eszm`): the project's capability set, as the
  // context factory gave it — the client assembles the ACTIVE settings cards and
  // elements from it. Derived, never a file key.
  if (!capabilities) return body;
  // 2.1.88 (M52 `1osy2o5r`): the values of the project's context-type registry, in
  // registry order — the options of the `Context types` multiselect. Derived, never a file key.
  // 2.1.88 (M53 `64xb1u7b`): the same rows, in the two columns the chat shell
  // branches on (`Wątek`, `Powłoka`) — the client keeps no per-value table.
  // 2.2.18 (M76 `k2coadcb`): the modes of the type's cells toward other projects —
  // the client shows a card writing an `access` package only when the type has
  // `pick` for every cell of it (`#connected-projects`). Derived, never a file key.
  return {
    ...body,
    capabilities: [...capabilities].sort(),
    others: accessOthersOf(c.projectType).others ?? {},
    contextTypes: contextTypesFor(capabilities),
    contextTypeRows: contextTypeShellRowsFor(capabilities),
  };
}

/**
 * 2.1.77 (M26 `ournm78e`): the file keys whose place in the GET/PATCH /config
 * RESPONSE differs from their place in `config.json`. Every other key is
 * answered at its file path (`fieldPath`). A key added here must match
 * `baseConfigResponse`; one missing here is stripped at the wrong place.
 */
export const RESPONSE_PATHS: Readonly<Record<string, readonly string[]>> = {
  onboardingCompleted: ['onboarding', 'completed'],
};

/** Where a file key is answered in the response body. */
export function responsePath(key: string, registry?: FieldRegistry): readonly string[] {
  const mapped = RESPONSE_PATHS[key];
  if (mapped) return mapped;
  const decl = registry?.get(key);
  return decl ? fieldPath(decl) : key.split('.');
}

/** Removes every inactive key from a response body, at its RESPONSE path. */
export function stripInactiveKeys(
  body: Record<string, unknown>,
  inactiveKeys: readonly string[],
  registry?: FieldRegistry,
): void {
  for (const key of inactiveKeys) deletePath(body, responsePath(key, registry));
}

/**
 * 2.1.90 (M26 `ournm78e`, dto `app-config-response`): the base body is checked
 * against the response contract — its required fields (`name`, `onboarding`,
 * `$schemaVersion`, `configHash`) are answered in every project type, since no
 * capability gates them; the fields other modules add ride along untouched.
 */
function asAppConfigResponse<T extends AppConfigResponse>(body: T): T {
  return body;
}

function baseConfigResponse(
  c: NormalizedConfig,
  cwd: string,
  skillRegistry: SkillRegistry,
  scopeRoots: Root[],
  capabilities: ProjectCapabilities | undefined,
) {
  // 0.2.8 (C23): `readConfig` normalizes every branch below — no `??` here.
  const agentAllowedPaths = c.agent.allowedPaths;
  const agentDisallowedPaths = c.agent.disallowedPaths;
  // 2.1.167 (M05 `5xehv8t2`, dto `app-config-response`): no path-scope strength
  // and no hard-sandbox requirement in the response — nothing enforces the file
  // scope on system calls, and the #agent card reads the static architecture
  // capability (`agent.toolGating.pathScope`) instead of a probe.
  const pathScopeNative = architectureCapabilities(TURN_ARCHITECTURE).pathScope;

  /**
   * 0.2.53: one report for the whole project-constant posture. The groups are
   * probed together and reduced to the WEAKEST outcome across them, because the
   * badge makes a single claim about a single checkbox — a posture is only as
   * enforceable as its weakest group.
   *
   * 2.1.128 (M05 `25mntsy2`, `tpyeltwu`): this is the badge of the project
   * setting alone — `file-read`, `file-write`, `shell` — not of any one turn.
   * A turn's own pre-dispatch probe (`unenforceableToolGroups`) asks about
   * every group the turn takes away (the row's keep-list, the plan preset and
   * what the library implies) with the turn's `subagentsExclusive`, and refuses
   * the turn when one is unenforceable. `escapeSurfaces` is what the library
   * reports for these three groups; on `claude-code` the strength is `soft` —
   * the tools leave the model's catalogue, a model-behaviour gate, not a sandbox.
   *
   * 2.2.41 (M05 `bm9htlri`): asked the way a turn asks — under the project's
   * soft file scope (`resolveAgentExecutionScope`; its deny-list is never
   * empty) and with the `autoApproveTools` of a turn that has no row behind it:
   * the task-tracking core, no restoration (the badge is the project setting's,
   * not any row's; MCP prefixes play no part in the built-in gating).
   */
  const gatingReports = c.agent.disableDirectFilesystemAccess
    ? (() => {
        const scope = resolveAgentExecutionScope({ cwd, roots: scopeRoots, capabilities });
        return probeToolGating(
          'claude-code',
          DIRECT_FILESYSTEM_DENY_GROUPS as ToolGroup[],
          toolGatingProbeOptions({
            allowedPaths: scope.allowedPaths,
            disallowedPaths: scope.disallowedPaths,
            autoApproveTools: CLAUDE_CODE_TASK_TRACKING_TOOLS,
          }),
        );
      })()
    : [];
  const agentToolGating = {
    enforceable: gatingReports.every((r) => r.enforceable),
    // No reports means the flag is OFF and nothing is gated at all — which is
    // `none`, not the `hard` the `every`/`some` chain would otherwise fall
    // through to on an empty array. A consumer reading `strength` must never see
    // a hardness claim for a project with no gating.
    strength: (gatingReports.length === 0
      ? 'none'
      : gatingReports.some((r) => !r.enforceable || r.strength === 'none')
        ? 'none'
        : gatingReports.some((r) => r.strength === 'soft')
          ? 'soft'
          : 'hard') as ToolGatingStrength,
    escapeSurfaces: [...new Set(gatingReports.flatMap((r) => r.escapeSurfaces))],
    /**
     * 2.1.167 (M05 `5xehv8t2`, `lr7b5blv`): whether the turn architecture has a
     * native file scope (permission rules) — the static capability, not a probe.
     * Feeds the soft-only file-scope badge of the #agent card.
     */
    pathScope: pathScopeNative,
  };

  return asAppConfigResponse({
    name: c.name,
    // 2.1.77 (M57 `y47yl4xt`): the project's fixed type; absent in the file ⇒ `spec`.
    projectType: c.projectType,
    roots: c.roots,
    writingStyle: c.writingStyle,
    // Non-fatal degraded-state signal: the configured style was skipped this
    // session (see the soft-fail in project-context.ts buildInner) because it
    // no longer resolves. Live check, not a boot-time snapshot.
    writingStyleUnavailable: c.writingStyle !== null && !skillRegistry.isSelectable(c.writingStyle)
      ? { reason: skillRegistry.unselectableReason(c.writingStyle) }
      : null,
    language: c.language,
    description: c.description,
    // 2.1.9 (M52): `skill.*` as the file holds it; absent ⇒ `{}`.
    skill: c.skill ?? {},
    onboarding: { completed: c.onboardingCompleted },
    // 2.2.26 (M13 `o4ju2d7m`): no subject requirement — answered in every
    // project type; absent in the file ⇒ `[]`. Read through the plugin host's
    // accessor (M13 `no8witqs`).
    ...pluginBlacklistEntry(readDisabledPlugins(c)),
    // 2.1.50 (M13): the ELEMENTS menu layout as the file holds it; absent ⇒ omitted.
    elementsMenu: c.elementsMenu,
    agent: {
      claudeUsePreset: c.agent.claudeUsePreset,
      conversationalLanguage: c.agent.conversationalLanguage,
      allowedPaths: agentAllowedPaths,
      disallowedPaths: agentDisallowedPaths,
      disableDirectFilesystemAccess: c.agent.disableDirectFilesystemAccess,
      /**
       * 0.2.53: what the deny-groups will ACTUALLY buy on this host, probed here
       * because the package's main entry
       * pulls the agent runtime and is not browser-safe, so the client cannot ask
       * for itself.
       *
       * The badge this feeds must never say "hard": on `claude-code` the strength
       * is `soft` (the tools are removed from the model's catalog — a
       * model-behaviour gate, not a sandbox) and `escapeSurfaces` names the
       * documented bypass, the native Agent/Task subagent, which does not inherit
       * the deny-groups.
       */
      toolGating: agentToolGating,
    },
    // 2.1.158 (M28, dto `app-config-response`): no `git` — git sync has no
    // settings; a push follows every committed release unconditionally. A
    // legacy `git.*` in the file is a key without a registry row: it loads with
    // a warning and stays in the file untouched.
    // 2.1.142 (M24): no `remoteApiUrl` — the remote address is not a project key.
    // 2.2.8 (M77 `m5rt1n64`, dto `app-config-response`): the access relation, in
    // every project type, in the file's (append) order; default `{}`. An entry
    // for a project outside the workspace is answered as stored — its status is
    // the cards' read (`access/entry-status.ts`), not this response's.
    access: c.access,
    $schemaVersion: c.$schemaVersion,
    /** 0.2.113: the running app's version, for the About card beside `$schemaVersion`. */
    appVersion: readPackageVersion(),
    /**
     * 0.2.101: optimistic-concurrency token — sha256 of `config.json` as read.
     * A client hands it back as `expectedConfigHash` when renaming a root, the
     * same way a page write hands back `expectedHash`. Response-only: it is
     * never accepted in a PATCH body.
     */
    configHash: configHash(cwd),
  });
}

/** Structural equality of two JSON values (a `fixed` field's sent vs stored value). */
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Per-context config/meta/writing-styles routes (carved out of startServer,
 * M31). Mounted relative — the project router lives under /api/projects/:id.
 *
 * 0.2.113: this is the settings module's router — `/config` (GET/PATCH) and
 * `/_meta/index-status`. The configuration is a project singleton, so the paths
 * are not collections.
 */
export function configRouter(deps: ConfigRouterDeps): Router {
  const { cwd, skillRegistry } = deps;
  const router = Router();
  const capabilities: ProjectCapabilities =
    deps.capabilities ?? projectCapabilitySet(hostCapabilityRegistry().names());
  const fullRegistry = () => buildFieldRegistry();

  // 0.2.113: the settings module's own diagnostics route, mounted beside
  // `/config`. (The root rename under `/config/roots` belongs to the project
  // module and is mounted by it — see `project-context.ts`.)
  if (deps.projectionStatus) {
    router.use('/_meta/index-status', indexStatusRouter(deps.projectionStatus));
  }

  router.get('/meta', (_req, res) => {
    res.json({ cwd, cwdName: path.basename(cwd), c4sVersion: readPackageVersion() });
  });

  /**
   * readConfig narrowed to the mounted project: 2.1.169 (M01 `m01rootsval` pt 8,
   * `ac-get-api-config-w-projekcie-typu-codeb`) — `roots` keeps only the kinds
   * the context's capability set admits, so a type without `pages` never sees
   * the loader's default base root (neither in GET nor as PATCH's `current`).
   */
  const narrowRoots = (c: NormalizedConfig): NormalizedConfig => {
    if (!deps.capabilities) return c;
    const admitted = admittedUserRootKinds(deps.capabilities);
    return { ...c, roots: c.roots.filter((r) => admitted.includes(r.kind)) };
  };
  const readProjectConfig = (): NormalizedConfig => narrowRoots(readConfig(cwd));

  router.get('/config', (_req, res) => {
    // readConfig per-request: PATCH /config musi byc widoczny w GET bez restartu.
    // Spojne z istniejacym wzorcem SkillResolver (per-query disk read).
    const c = readProjectConfig();
    const all = fullRegistry();
    res.json(
      configResponse(c, cwd, skillRegistry, all.inactiveKeys(capabilities), all, capabilities, deps.effectiveRoots ?? c.roots),
    );
  });

  router.patch('/config', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const currentConfig = readProjectConfig();
      // 2.1.21 (M26 `vm9rajvn`): the layer's field tables only — no plugin fields.
      // 2.1.77: narrowed to the project's ACTIVE keys — a key of a capability the
      // project lacks is skipped without an error, its value in the file untouched.
      const all = fullRegistry();
      const inactive = all.inactiveKeys(capabilities);
      const registry = all.active(capabilities);
      const reject = (key: string, message: string, code = 'VALIDATION') =>
        res.status(400).json({ error: { code, message, details: { field: key } } });

      /**
       * 0.2.113: the whitelist IS the registry — the handler reads only the keys a
       * declarant marked `apiWritable`, and drops everything else without an error
       * (`port`/`mode` included: their dedicated 400 is gone, they are just unknown
       * keys now). A container the body carries in the wrong shape (`agent: 42`) is
       * still a type error, pinned to the container.
       */
      const writable = registry.list().filter((d) => d.apiWritable !== false);
      // Kept as SEGMENTS, not a dotted string, so a segment is never re-split.
      const containers = new Map<string, readonly string[]>();
      for (const d of writable) {
        const segs = fieldPath(d);
        for (let i = 1; i < segs.length; i++) containers.set(segs.slice(0, i).join('.'), segs.slice(0, i));
      }
      for (const [c, segs] of containers) {
        if (!hasPath(body, segs)) continue;
        const v = getPath(body, segs);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) return reject(c, `${c} must be an object`);
      }
      const carried = writable.filter((d) => hasPath(body, fieldPath(d)));
      // Stage 1 for `fixed` fields, then their rule (M26 `ournm78e`, L17 `stały`):
      // the stored value changes nothing and is no error — the key leaves the
      // request; another value refuses the WHOLE save with the declarant's code,
      // pinned to the key, before anything is written.
      for (const d of carried) {
        if (d.apiWritable !== 'fixed') continue;
        const sent = getPath(body, fieldPath(d));
        const typeError = checkFieldType(d.key, d.type, sent);
        if (typeError) return reject(d.key, typeError);
        if (!sameJson(sent, getPath(currentConfig, fieldPath(d)))) {
          return reject(
            d.key,
            `${d.key} is fixed when the project is founded and cannot be changed`,
            d.fixedErrorCode ?? 'VALIDATION',
          );
        }
      }
      const present = carried.filter((d) => d.apiWritable !== 'fixed');
      const touched = new Set(present.map((d) => d.key));
      // A `null` for a field whose absence is its default removes the key (no type, no rule).
      const removed = present.filter((d) => d.nullRemovesKey && getPath(body, fieldPath(d)) === null);
      const vctx: FieldValidationContext = {
        cwd,
        current: currentConfig,
        skillRegistry,
        effectiveRoots: deps.effectiveRoots ?? currentConfig.roots,
        touched,
        contextTypes: contextTypesFor(capabilities),
        // 2.1.169 (M01 `m01rootsval`): the `roots[]` rules bound to capabilities
        // read the mounted project's set; a rig without one falls back to the
        // set of the stored config's type.
        capabilities: deps.capabilities,
        ...(deps.projectId !== undefined ? { projectId: deps.projectId } : {}),
        // 2.2.8 (M77 `9ck78djl`): the modes of the stored type's cells toward
        // other projects — the `access` rules count against them.
        ...accessOthersOf(currentConfig.projectType),
      };

      // Stage 1 — the wire type of every present key.
      const written = present.filter((d) => !removed.includes(d));
      for (const d of written) {
        const typeError = checkFieldType(d.key, d.type, getPath(body, fieldPath(d)));
        if (typeError) return reject(d.key, typeError);
      }

      // Stage 2 — each field's own rule. A rule may normalize what it accepts.
      const values = new Map<string, unknown>();
      const warnings: string[] = [];
      for (const d of removed) values.set(d.key, undefined);
      for (const d of written) {
        let value = getPath(body, fieldPath(d));
        if (d.validate) {
          const r = await d.validate(value, vctx);
          if (!r.ok) return reject(d.key, r.error);
          if ('value' in r) value = r.value;
          if (r.warning) warnings.push(r.warning);
          if (r.warnings) warnings.push(...r.warnings);
        }
        values.set(d.key, value);
      }
      // 2.1.169 (M01 `kt5gesnm`, `m01rootsval` pt 11): "without `multi-root` at
      // most one root of each kind" is the `roots` field's own rule (stage 2,
      // `parseRootsArray`) — not repeated here.

      // Stage 3 — rules across fields, evaluated on the EFFECTIVE post-write config and
      // only when the request touches one of the rule's fields.
      const effective = (key: string): unknown =>
        values.has(key) ? values.get(key) : getPath(currentConfig, registry.get(key) ? fieldPath(registry.get(key)!) : key);
      for (const rule of registry.crossFieldRules()) {
        if (!rule.touches.some((k) => touched.has(k))) continue;
        const r = await rule.check(effective, vctx);
        if (!r.ok) return reject(r.key, r.error);
        warnings.push(...(r.warnings ?? []));
      }
      // A warning never blocks the save — it is surfaced on the channel boot uses and
      // handed back to whoever caused it.
      for (const w of warnings) console.warn(`[config] ${w}`);

      const patch: Record<string, unknown> = {};
      for (const d of written) setPath(patch, fieldPath(d), values.get(d.key));

      // 2.1.77: a save whose only carried fields are `fixed` ones at their stored
      // value does not touch the file at all — not even a re-serialization.
      const onlyFixed = carried.length > 0 && present.length === 0;
      const updated =
        onlyFixed
          ? currentConfig
          : writeConfig(cwd, patch as Partial<Config>, removed.map((d) => d.key as keyof Config));
      // 2.1.111 (M28 `2qwi21mw`): a settings save no longer touches `.gitignore`
      // — the managed block depends on no config key and is appended at activation.
      // 0.1.56: create the deferred welcome page BEFORE invalidating the context,
      // so the rebuild's indexAll() picks it up. Runs on the effective
      // post-write pages root (a roots change in the same atomic body is already
      // persisted in `updated`).
      // 2.1.169 (M01 `nai0sy86`): a project without the `pages` capability (a
      // codebase: `sources` entries only) has no base root and no welcome page.
      if (patch.onboardingCompleted === true && updated.roots.some((r) => r.kind === 'pages' && r.builtin)) {
        const pagesDir = builtinRoot(updated.roots).dir;
        deps.onOnboardingCompleted?.(pagesDir);
      }
      // M31 + 0.2.113: a save of any `context-rebuild` field invalidates the context.
      // 2.1.60 (M13 `m13actv0`, M31 `m31ctx001`): the invalidation rebuilds it at
      // once, without waiting for a request — `consolidate` + `mountBackend` with
      // the new set, no process restart; a turn in flight ends on the old context.
      // Only this route triggers it: a hand edit of `config.json` while the server
      // runs is not watched (`.claude4spec/` is an excluded subtree of every mount).
      // 2.2.26 (M26 `kkrparjf`): membership — a row may carry several classes.
      // 2.2.26 (M13 `h1rio2i1`): a key the type's activation filter reads
      // rebuilds too — the set is derived from the type entry's filter keys as
      // well as the effect class, so a filter key never misses the rebuild.
      const filterKeys = activationFilterKeysOf(currentConfig.projectType);
      const rebuilding = present.filter((d) => hasEffect(d, 'context-rebuild') || filterKeys.includes(d.key));
      if (rebuilding.length > 0) {
        // 2.1.16 (M50 `8h2a734u`): an activation-only save rebuilds the context
        // WITHOUT the M31 page reload — the ELEMENTS tabs follow in place. Any
        // other rebuilding field keeps the reload contract. 2.2.26: activation is
        // the plugin blacklist (under the interim bridge it changes only which types
        // are active).
        const activationOnly = rebuilding.every((d) => d.key === DISABLED_PLUGINS_KEY);
        deps.onContextConfigChanged?.(activationOnly ? { reason: 'activation-changed' } : undefined);
      }
      res.json({
        ...configResponse(
          narrowRoots(updated),
          cwd,
          skillRegistry,
          inactive,
          all,
          capabilities,
          deps.effectiveRoots ?? narrowRoots(updated).roots,
        ),
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * M15 L4 `zabga4p4` — the styles of EVERY registry source (2.1.9: the project's
   * `skills` root and attached exposed projects included), each with its `source`
   * value. Selection metadata only, never content.
   */
  // 2.1.89 (M15 `ponc12lm`): M15 exists only with `pages` — no route without it.
  if (moduleMounted(capabilities, 'M15')) router.get('/writing-styles', (_req, res) => {
    const c = readConfig(cwd);
    const body: WritingStylesResponse = {
      active: c.writingStyle,
      available: skillRegistry.listSelectable().map((s): WritingStyleSummary => ({
        slug: s.slug,
        title: s.title,
        description: s.description,
        language: s.language,
        source: s.source,
      })),
    };
    res.json(body);
  });

  return router;
}
