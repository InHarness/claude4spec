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
import { resolveAgentPathScope } from '../services/agent-path-scope.js';
import { baseOnDenyList, resolveAgentExecutionScope, TURN_ARCHITECTURE } from '../services/agent-execution-scope.js';
import { RootRegistry } from '../roots/registry.js';
import {
  architectureCapabilities,
  probePathScope,
  probeToolGating,
  type PathScopeStrength,
  type ToolGatingStrength,
  type ToolGroup,
} from '@inharness-ai/agent-adapters';
import { DIRECT_FILESYSTEM_DENY_GROUPS } from '../services/agent-tool-posture.js';
import { hostCapabilityRegistry, projectCapabilitySet, type ProjectCapabilities } from '../project-types/capabilities.js';
import { contextTypesFor, contextTypeShellRowsFor } from '../services/chat-context.js';
import { rowKeptGroups, rowsOfRegistry } from '../services/context-types/registry.js';
import { multiRootViolation, userRootsFor } from '../project-types/resolve.js';

/** 2.1.89 (M61): the user roots the scopes see — none in a project without `pages`. */
function scopeRoots(c: NormalizedConfig, capabilities?: ProjectCapabilities): Root[] {
  return capabilities ? userRootsFor(c.roots, capabilities) : c.roots;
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
  /** 0.2.113: entity types the host knows — feeds the `entities` unknown-slug warning. */
  knownEntityTypes?: () => string[];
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
  registry?: FieldRegistry,
  capabilities?: ProjectCapabilities,
  /**
   * The capability set the path-scope posture (badge, `hardSandbox`) is read
   * with: the context's own set, or none — never the host's full set, so a
   * mount without a set reports the ungated roots only, as the turn does.
   */
  scopeCapabilities?: ProjectCapabilities,
) {
  const body = baseConfigResponse(c, cwd, skillRegistry, scopeCapabilities);
  // 2.1.77 (M26 `ournm78e`): the read answers ACTIVE keys only — a key of a
  // capability the project lacks is not returned, even though it lies in the file.
  stripInactiveKeys(body as unknown as Record<string, unknown>, inactiveKeys, registry);
  // 2.1.89 (M15 `ponc12lm`): the degraded-state signal is the key's own — it goes with it.
  if (inactiveKeys.includes('writingStyle')) delete (body as { writingStyleUnavailable?: unknown }).writingStyleUnavailable;
  // 2.1.93 (M64 `55smxc9f`): `code.specProjects` — answered at its file path,
  // with its default (`[]`), only where the key is active (the `code-root`
  // capability); elsewhere the project does not have it.
  if (capabilities && !inactiveKeys.includes('code.specProjects')) {
    (body as unknown as Record<string, unknown>).code = { specProjects: normalizeCodeConfig(c).specProjects };
  }
  // 2.1.103 (M65): `implementation.*` — answered at its file path, with its
  // default, only where the key is active (the `code-write` capability). 2.1.129:
  // only `implementation.checks` is left (M65 `t7fw7nwq`).
  if (capabilities && !inactiveKeys.includes('implementation.checks')) {
    (body as unknown as Record<string, unknown>).implementation = normalizeImplementationConfig(c);
  }
  // 2.1.117 (M68 `v38b9gxj`): `commands` — answered at its file path, with its
  // default (`[]`), in every project type (no capability gates it); the
  // `#commands` settings card lists it read-only.
  (body as unknown as Record<string, unknown>).commands = normalizeCommandsConfig(c);
  // 2.1.77 (M57 `rdztxzb8`, M26 `7f76eszm`): the project's capability set, as the
  // context factory gave it — the client assembles the ACTIVE settings cards and
  // elements from it. Derived, never a file key.
  if (!capabilities) return body;
  // 2.1.88 (M52 `1osy2o5r`): the values of the project's context-type registry, in
  // registry order — the options of the `Context types` multiselect. Derived, never a file key.
  // 2.1.88 (M53 `64xb1u7b`): the same rows, in the two columns the chat shell
  // branches on (`Wątek`, `Powłoka`) — the client keeps no per-value table.
  return {
    ...body,
    capabilities: [...capabilities].sort(),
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
 * 2.1.130 (M05 `gb3hn349`, dto `app-config-response`): the project needs the
 * hard sandbox when its turns' base (`cwd`) stands on the deny-list AND at least
 * one row of its context-type registry keeps a built-in group (`rowKeptGroups`,
 * the `Grupy wbudowane` column). A project whose every row keeps none is exempt:
 * its turns switch the sandbox on, but its absence is only a warning. The rule
 * reads the rows' field, never the project's file-access setting or plan mode.
 * Without a capability set the registry is every row, as the turn's is.
 *
 * `refused`: the architecture (static capability) or host (probe) has no hard
 * sandbox, so the turns that need it are refused with SANDBOX_REQUIRED.
 */
function hardSandboxState(
  c: NormalizedConfig,
  cwd: string,
  capabilities?: ProjectCapabilities,
): { required: boolean; refused: boolean } {
  const scope = resolveAgentExecutionScope({ cwd, roots: scopeRoots(c, capabilities), capabilities });
  const required =
    baseOnDenyList(scope.disallowedPaths, cwd) &&
    rowsOfRegistry(capabilities ? contextTypesFor(capabilities) : undefined).some((row) => rowKeptGroups(row).length > 0);
  if (!required) return { required: false, refused: false };
  const refused =
    !architectureCapabilities(TURN_ARCHITECTURE).pathScope ||
    probePathScope(TURN_ARCHITECTURE, {
      cwd,
      allowedPaths: scope.allowedPaths,
      disallowedPaths: scope.disallowedPaths,
      architectureConfig: { claude_sandbox: { enabled: true } },
    }).strength !== 'hard';
  return { required: true, refused };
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
  capabilities?: ProjectCapabilities,
) {
  // 0.2.8 (C23): `readConfig` normalizes every branch below — no `??` here.
  const agentAllowedPaths = c.agent.allowedPaths;
  const agentDisallowedPaths = c.agent.disallowedPaths;
  // 0.1.103: mirrors agent-turn.ts's exact pathScopeRequested gate — a pure
  // host-capability + current-config probe (what a turn run right now WOULD
  // get), not a specific past turn's actual adapter_ready event.
  const pathScopeRequested = agentAllowedPaths.length > 0 || agentDisallowedPaths.length > 0;
  // 0.1.130: the resolver also folds in the implicit artifact deny-set (2.1.8: derived from
  // the root registry). The strength badge deliberately still reflects only the USER's configured
  // scope (`pathScopeRequested`) — the always-on artifact deny is a separate, unshowable
  // hard-lock, so 'none' here means "no user scope", not "no enforcement".
  const pathScopeStrength: PathScopeStrength = pathScopeRequested
    ? probePathScope('claude-code', {
        cwd,
        ...resolveAgentPathScope({
          cwd,
          roots: new RootRegistry(scopeRoots(c, capabilities), capabilities ? { capabilities } : {}).list(),
          allowedPaths: agentAllowedPaths,
          disallowedPaths: agentDisallowedPaths,
        }),
        architectureConfig: { claude_sandbox: { enabled: true } },
      }).strength
    : 'none';

  const hardSandbox = hardSandboxState(c, cwd, capabilities);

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
   */
  const gatingReports = c.agent.disableDirectFilesystemAccess
    ? probeToolGating('claude-code', DIRECT_FILESYSTEM_DENY_GROUPS as ToolGroup[])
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
    entities: c.entities,
    // 2.1.50 (M13): the ELEMENTS menu layout as the file holds it; absent ⇒ omitted.
    elementsMenu: c.elementsMenu,
    agent: {
      claudeUsePreset: c.agent.claudeUsePreset,
      conversationalLanguage: c.agent.conversationalLanguage,
      allowedPaths: agentAllowedPaths,
      disallowedPaths: agentDisallowedPaths,
      // 0.1.103: real probed runtime enforcement strength for the current
      // config + host. 'none' when no scope is configured.
      pathScopeStrength,
      /**
       * 2.1.130 (M05 `gb3hn349`, `5xehv8t2`, dto `app-config-response`):
       * response-only — `true` when the project needs a hard file sandbox for
       * the agent turns that keep built-in tools (see `hardSandboxState`). Not
       * accepted by PATCH, like `pathScopeStrength`.
       */
      hardSandboxRequired: hardSandbox.required,
      /**
       * 2.1.89 (M05 `5xehv8t2`): `required` is `hardSandboxRequired`;
       * `refused`: this architecture (static capability) or host (probe) has
       * none, so the turns that need it are refused with SANDBOX_REQUIRED.
       */
      hardSandbox,
      disableDirectFilesystemAccess: c.agent.disableDirectFilesystemAccess,
      /**
       * 0.2.53: what the deny-groups will ACTUALLY buy on this host, probed here
       * for the same reason `pathScopeStrength` is — the package's main entry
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
    // 2.1.111 (M28 `vlxf9jw8`): no `enabled` — git sync has no switch; a
    // detected repository is the gate, so the response carries no master toggle.
    git: {
      syncPushOnRelease: c.git.syncPushOnRelease,
      commitTarget: {
        mode: c.git.commitTarget.mode,
        branch: c.git.commitTarget.branch,
        template: c.git.commitTarget.template,
        base: c.git.commitTarget.base,
      },
      switchAfterRelease: c.git.switchAfterRelease,
    },
    remoteApiUrl: c.remoteApiUrl ?? null,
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
  const fullRegistry = () =>
    buildFieldRegistry(deps.knownEntityTypes ? { knownEntityTypes: deps.knownEntityTypes } : {});

  // 0.2.113: the settings module's own diagnostics route, mounted beside
  // `/config`. (The root rename under `/config/roots` belongs to the project
  // module and is mounted by it — see `project-context.ts`.)
  if (deps.projectionStatus) {
    router.use('/_meta/index-status', indexStatusRouter(deps.projectionStatus));
  }

  router.get('/meta', (_req, res) => {
    res.json({ cwd, cwdName: path.basename(cwd), c4sVersion: readPackageVersion() });
  });

  router.get('/config', (_req, res) => {
    // readConfig per-request: PATCH /config musi byc widoczny w GET bez restartu.
    // Spojne z istniejacym wzorcem SkillResolver (per-query disk read).
    const c = readConfig(cwd);
    const all = fullRegistry();
    res.json(configResponse(c, cwd, skillRegistry, all.inactiveKeys(capabilities), all, capabilities, deps.capabilities));
  });

  router.patch('/config', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const currentConfig = readConfig(cwd);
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
        }
        values.set(d.key, value);
      }
      // 2.1.77 (M01 `kt5gesnm`): without `multi-root`, `roots[]` carries only the
      // base root's entry — any other entry is a validation error.
      if (values.has('roots')) {
        const violation = multiRootViolation(
          (values.get('roots') ?? []) as { id: string; builtin: boolean }[],
          capabilities,
        );
        if (violation) return reject('roots', violation);
      }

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
      if (patch.onboardingCompleted === true) {
        const pagesDir = builtinRoot(updated.roots).dir;
        deps.onOnboardingCompleted?.(pagesDir);
      }
      // M31 + 0.2.113: a save of any `context-rebuild` field invalidates the context.
      // 2.1.60 (M13 `m13actv0`, M31 `m31ctx001`): the invalidation rebuilds it at
      // once, without waiting for a request — `consolidate` + `mountBackend` with
      // the new set, no process restart; a turn in flight ends on the old context.
      // Only this route triggers it: a hand edit of `config.json` while the server
      // runs is not watched (`.claude4spec/` is an excluded subtree of every mount).
      const rebuilding = present.filter((d) => d.effect === 'context-rebuild');
      if (rebuilding.length > 0) {
        // 2.1.16 (M50 `8h2a734u`): an activation-only save (Settings → Entities)
        // rebuilds the context WITHOUT the M31 page reload — the ELEMENTS tabs
        // follow in place. Any other rebuilding field keeps the reload contract.
        const activationOnly = rebuilding.every((d) => d.key === 'entities');
        deps.onContextConfigChanged?.(activationOnly ? { reason: 'activation-changed' } : undefined);
      }
      res.json({
        ...configResponse(updated, cwd, skillRegistry, inactive, all, capabilities, deps.capabilities),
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
