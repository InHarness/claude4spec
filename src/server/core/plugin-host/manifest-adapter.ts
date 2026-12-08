/**
 * M33: lower a runtime plugin's authoring shape (`EntityContribution`) into the
 * internal `BackendModule` the host already understands. This keeps
 * `mountBackend` / `MountContext` / `ProjectPluginHost` 100% unchanged — the
 * manifest is purely an authoring envelope, reconciled here.
 *
 * M13: backend mounting is now declarative by default. `lowerEntityContribution`
 * narrows the authoring `backend.{service,routes,mcpServer}` slots (typed
 * `unknown` in the shared/dep-free `EntityContribution`) into their typed
 * `BackendModule` counterparts; `synthesizeMount` (below) is the single choke
 * point that turns those slots into an equivalent imperative `mount`.
 * 2.1.65 (M13 `tvqcehf5`, `mzjftvzp`): every type — built-in or external —
 * enters through its package's envelope, so every module reaching the registry
 * was lowered here first (`registerPlugin` → `validateAndLower`, and the
 * overlay loader likewise); there is no hand-built `BackendModule` registered
 * directly, bypassing `EntityContribution`, any more. An explicit
 * `backend.mount` (full-power escape hatch) always takes precedence and is
 * passed through untouched.
 */

import type { Router } from 'express';
import type { Database } from 'better-sqlite3';
import type {
  EntityContribution,
  PluginSkillContribution,
  WritingStyleContribution,
} from '../../../shared/plugin-host/manifest.js';
import type { SerializationContribution } from '../../serialization/types.js';
import type { McpServerFactory } from '../../../shared/plugin-host/mcp.js';
import type { BackendModule, MountContext, PluginMountFn, ProjectPluginHost } from './types.js';
import type { EntityStore } from '../../services/entity-store.js';
import { declaresRefs, rewriteRefsForRename } from '../../db/ref-rewrite.js';
import { HOST_API_VERSION } from '../../../shared/plugin-host/manifest.js';
import { hostApiContextTypesFor, type HostApiContextTypeSet } from './contribution-scope.js';
import { RESERVED_TITLE_FIELD, TITLE_MAX_LENGTH } from '../../../shared/plugin-host/data-schema.js';


/** Thrown when a contribution is structurally invalid. Caught per-package by the loader. */
export class PluginManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginManifestError';
  }
}

/**
 * 2.1.63 (M13 `m13pool0`) — a type contributed twice within ONE layer. The base
 * enforces the rule the overlay always had: the second contribution is rejected
 * (`PLUGIN_TYPE_CONFLICT`), never a silent last-wins over the first. The direct
 * registration tier that justified last-wins (idempotent re-registration of
 * built-in types) is empty since 2.1.63.
 */
export class PluginTypeConflictError extends Error {
  readonly code = 'PLUGIN_TYPE_CONFLICT' as const;
  constructor(
    message: string,
    /** The entity type contributed twice. */
    public readonly type: string,
  ) {
    super(`PLUGIN_TYPE_CONFLICT: ${message}`);
    this.name = 'PluginTypeConflictError';
  }
}

/**
 * Why this contribution's `contextTypes` is unusable, or `null` when it is fine.
 *
 * 2.1.88 (M33 `9734yj2e`) — every value must belong to the `ContextType` set of
 * the Host API version the plugin DECLARED (`scope`, from
 * `hostApiContextTypesFor(manifest.hostApiVersion)`), not to a fixed enum and
 * not to the project's context-type registry: narrowing to the turns a project
 * has is the M37 resolver's job, never the loader's.
 *
 * Deliberately NOT part of {@link validateSkillContribution}, which throws and so
 * takes the WHOLE envelope down with the entry. A bad `contextTypes` costs its own
 * contribution and nothing else, because the field is a SELECTOR over turns rather
 * than part of the skill's identity. A subagent's explicit `contextTypes` is held
 * to the same declared set by `admitSubagentContextTypes` (contribution-scope.ts);
 * a NON-ARRAY there is left to the per-turn resolver (`services/plugin-subagents.ts`).
 *
 * Omission is legal and is not resolved here: the entry enters unchanged, and the
 * declared version's set is its scope (M13 `irsmg4jn`). An EMPTY array is not an
 * error either — a package that lists nothing has asked to appear nowhere on the
 * listing, which is a coherent (if odd) request the resolver honours.
 */
export function skillContextTypesReason(
  c: PluginSkillContribution,
  scope: HostApiContextTypeSet = hostApiContextTypesFor(HOST_API_VERSION),
): string | null {
  if (c.contextTypes === undefined) return null;
  if (!Array.isArray(c.contextTypes)) return 'contextTypes must be an array when present';
  const bad = c.contextTypes.filter((t) => !scope.contextTypes.includes(t));
  if (bad.length > 0) {
    // `JSON.stringify(undefined)` is `undefined`, not a string — an array hole or
    // an explicit `undefined` would otherwise render as nothing at all.
    const shown = bad.map((b) => JSON.stringify(b) ?? String(b)).join(', ');
    const set = scope.contextTypes.map((t) => `'${t}'`).join(' | ');
    return `contextTypes contains ${shown}, outside the context types of the declared Host API ${scope.version} (${set})`;
  }
  return null;
}

/**
 * Drop the CONTEXTUAL entries whose `contextTypes` is unusable, warning once per
 * drop. The declared Host API version's set — the scope of an entry that omits
 * the field — is carried beside the admitted entries by the caller
 * (`scopeSkills`, `ScopedPluginSkill`).
 *
 * Runs BEFORE `validateSkillContribution` so the skip beats the throw: an entry
 * that is bad in both ways is skipped rather than aborting its envelope, which is
 * the weaker and therefore safer of the two outcomes.
 *
 * A `scope: 'writing-style'` entry is WARNED BUT KEPT. It can only arrive through
 * the `skills` slot (the `writingStyles` sugar has no `contextTypes` to get
 * wrong), and dropping it would not cost the stated price of one listing row: a
 * style reaches a turn through `config.writingStyle` and its own block, so
 * skipping it takes the project's selected style out of the selector and out of
 * the prompt entirely — over a field that has no effect on a style either way.
 */
export function admitSkillContextTypes(
  pluginName: string,
  list: PluginSkillContribution[],
  /**
   * 2.1.9 (M33 `9734yj2e`) — receives the slug of every SKIPPED entry, so the
   * caller can report it to the M37 registry as "known, unresolved" with the
   * reason "wkład koperty niezaładowany". An entry without a usable slug has
   * nothing to report.
   */
  rejected?: string[],
  /** The `ContextType` set of the plugin's declared Host API version (2.1.88). */
  scope: HostApiContextTypeSet = hostApiContextTypesFor(HOST_API_VERSION),
): PluginSkillContribution[] {
  return list.filter((c) => {
    const reason = c && typeof c === 'object' ? skillContextTypesReason(c, scope) : null;
    if (reason === null) return true;
    // `slug` is not validated yet — it may be missing or not a string, and the
    // warning has to stay readable when it is.
    const label = typeof c.slug === 'string' && c.slug.length > 0 ? c.slug : '(no slug)';
    if (c.scope === 'writing-style') {
      console.warn(
        `[plugin] ${pluginName}: writing style "${label}" — ${reason}; ignoring the field (a writing style is never listed)`,
      );
      return true;
    }
    console.warn(
      `[plugin] ${pluginName}: skill "${label}" — ${reason}; skipping this contribution (the rest of the package still loads)`,
    );
    if (rejected && typeof c.slug === 'string' && c.slug.length > 0) rejected.push(c.slug);
    return false;
  });
}

/**
 * Validate one skill contribution (M37, 0.2.19 — generalised from
 * `validateWritingStyle`). Mirrors the SKILL.md frontmatter checks in
 * skill-registry so a plugin skill is held to the same shape as a file-authored
 * one, `scope` included. Throws `PluginManifestError` (caught per-package by the
 * loader) on any structural problem.
 */
export function validateSkillContribution(c: PluginSkillContribution): PluginSkillContribution {
  if (!c || typeof c !== 'object') {
    throw new PluginManifestError('skill contribution must be an object');
  }
  if (typeof c.slug !== 'string' || c.slug.length === 0) {
    throw new PluginManifestError('skill — slug must be a non-empty string');
  }
  if (typeof c.title !== 'string' || c.title.length === 0) {
    throw new PluginManifestError(`skill "${c.slug}" — title must be a non-empty string`);
  }
  if (typeof c.description !== 'string' || c.description.length === 0) {
    throw new PluginManifestError(`skill "${c.slug}" — description must be a non-empty string`);
  }
  // `compatVersion` is optional (M37 `2k3yrou1`): when present it must be a
  // positive integer. There is deliberately NO upper-bound check here — the
  // plugin source does not gate on it; the loader's `hostApiVersion` gate
  // decides a plugin's compatibility with the host (M37 `r23brl2y`).
  if (
    c.compatVersion !== undefined &&
    (typeof c.compatVersion !== 'number' || !Number.isInteger(c.compatVersion) || c.compatVersion < 1)
  ) {
    throw new PluginManifestError(`skill "${c.slug}" — compatVersion must be a positive integer when present`);
  }
  if (c.language !== 'en' && c.language !== 'pl') {
    throw new PluginManifestError(`skill "${c.slug}" — language must be 'en' or 'pl'`);
  }
  if (c.scope !== 'writing-style' && c.scope !== 'contextual') {
    throw new PluginManifestError(`skill "${c.slug}" — scope must be 'writing-style' or 'contextual'`);
  }
  if (typeof c.content !== 'string') {
    throw new PluginManifestError(`skill "${c.slug}" — content must be a string`);
  }
  return c;
}

/**
 * M15 sugar: a `writingStyles` entry is a skill contribution with `scope`
 * implied. Lowering it here — rather than at the registry — is what makes the two
 * manifest slots produce a byte-identical entry, which is the whole claim of
 * "`writingStyles` is sugar over `skills`".
 */
export function validateWritingStyle(c: WritingStyleContribution): PluginSkillContribution {
  return validateSkillContribution({ ...c, scope: 'writing-style' });
}

const MANIFEST_FIELDS = [
  'type',
  'data',
  'slugPattern',
  'payloadVersion',
  'label',
  'labelPlural',
  'pathPrefix',
] as const;

/**
 * Slots removed in Host API 2.0.0, each with the successor to name in the error.
 *
 * A manifest still carrying one of these is REJECTED rather than tolerated. It
 * was authored against 1.x, so its DDL, its slug function and its snapshot are
 * all describing a contract the host no longer honours — loading it would
 * produce a type whose table is never created and whose slugs are never
 * generated. The semver gate catches the well-behaved case (a declared
 * `hostApiVersion` range); this catches the manifest that lies about its range,
 * and gives the author the same migration line `plugins doctor` prints.
 */
const REMOVED_SLOTS: ReadonlyArray<[string, string]> = [
  ['slugFrom', 'slugPattern'],
  ['table', 'data.schema (the projection is generated)'],
  ['composition', 'data.schema (the descriptor is derived)'],
];
const REMOVED_BACKEND_SLOTS: ReadonlyArray<[string, string]> = [
  ['migrations', 'data.schema (the projection is generated)'],
  ['auxTables', "data.schema (declare the collection that owns the table)"],
  // Rejected rather than ignored, for the same reason as the serializer slots
  // below: a manifest that migrated its projection and left this hook behind
  // reads as migrated. Dropping it silently would leave that plugin's references
  // rotting on every rename — and if the reference is not expressible as a `ref`
  // flag, the author needs to hear that now rather than from stale data later.
  ['onEntityRenamed', "data.schema (flag the field `ref: '<type>'`)"],
];

/**
 * Slots a 1.x serializer carried that Host API 2.0.0 derives instead.
 *
 * Rejected, not ignored: a package still shipping `snapshot` believes it owns
 * its file format, and loading it would leave the host generating a DIFFERENT
 * snapshot than the one the plugin was written to read back. Silence there costs
 * data; an error costs one line of migration.
 *
 * These are checked against the CONTRIBUTION OBJECT a 1.x/2.x plugin passed as
 * `serializer`. The slot itself is now rejected too (see
 * {@link assertNoSerializerSlot}) — but its contents are still enumerated here,
 * because "the whole object moved" is the wrong advice for `snapshot`: that one
 * did not move anywhere.
 */
const REMOVED_SERIALIZER_SLOTS: ReadonlyArray<[string, string]> = [
  ['type', 'the manifest already declares it'],
  /**
   * Listed even though it outlived the wrapper — it survived the 2.0.0 unwrap as
   * a top-level slot and was removed on its own in 0.2.31. A package still
   * shipping the wrapped spelling would otherwise be told to declare
   * `payloadUpgrades`, which is true but silent about the half of its
   * contribution that no longer has anywhere to go.
   */
  [
    'diff',
    '`collection: { kind, identity }` on the collections that have an element identity — ' +
      'the host generates the semantic delta from `data.schema` (removed in 0.2.31)',
  ],
  ['version', 'payloadVersion (an integer, enforced by the upgrade chain)'],
  /**
   * The five view callbacks.
   *
   * They pointed at `views.*` while that slot existed; 0.2.23 removed it, so the
   * answer for all five is the same and it is not a move: the host derives the
   * record from `data.schema`, and a caller narrows it with `select`. They stay
   * listed because a package still shipping one is describing a read shape this
   * host will not honour, and finding that out at registration beats finding it
   * out from a payload that quietly lost fields.
   */
  /**
   * The 2.x spelling — the map the five callbacks moved INTO in 2.0.0, and the
   * only one a plugin written against this host could plausibly still ship.
   *
   * It has to be listed precisely because the baseline stays at `2.0.0`: a
   * package declaring `hostApiVersion: '^2.0.0'` and carrying a `views` map
   * passes the semver gate, so without this line it would register clean and
   * have its read code ignored — the exact silent-loss failure the flat 1.x
   * entries below exist to prevent.
   */
  ['views', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['inlineMention', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['singleElement', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['elementListItem', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['taggedListItem', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['detail', 'nothing — the record is derived from data.schema, narrowed by select'],
  ['schema', 'nothing — schemas are derived from data.schema'],
  // Removed in tier B PR2. A manifest that still carries either one is not
  // merely out of date: its snapshot would be IGNORED while the host generated a
  // different payload from the declaration, so the type would keep compiling,
  // keep registering, and quietly write files in a shape its own code disagrees
  // with. Rejecting the slot is the only version of this that a plugin author
  // finds out about.
  ['snapshot', 'nothing — snapshot is generated from data.schema'],
  ['restore', 'nothing — restore is generated from data.schema'],
];

/**
 * The M13 half of registration, exported because the registry runs it at
 * commit time, in its internal `registerEntityModule` slot.
 *
 * 2.1.65 (M13 `tvqcehf5`, `mzjftvzp`): every module that reaches that slot was
 * lowered from an `EntityContribution` by `registerPlugin` — there is no direct
 * registration of a hand-built `BackendModule` any more — so the slot is the
 * commit-time backstop that what `registerPlugin` validated is what lands.
 */
export function assertSerializationContribution(
  type: string,
  module: Record<string, unknown>,
  payloadVersion: number,
): void {
  assertNoSerializerSlot(type, module);
  const upgrades = module.payloadUpgrades;
  /**
   * 0.2.31 — the `diff` slot is REJECTED, not ignored.
   *
   * The semantic delta is generated by the host from the type's logical schema
   * and its `collection.identity` declarations; there is no slot left for a type
   * to contribute an algorithm to. Ignoring a stale `diff` would be the worst of
   * the three options: the author's function would sit there looking honoured
   * while every delta came from somewhere else. The envelope has no slot for it,
   * so an unknown key does not pass quietly.
   */
  if ('diff' in module && module.diff !== undefined) {
    throw new PluginManifestError(
      `entity "${type}" — the \`diff\` slot was removed in 0.2.31; the host generates the ` +
        'semantic delta from `data.schema` and the `collection: { kind, identity }` declarations. ' +
        'Declare element identity on the collections that have one instead',
    );
  }
  if (upgrades != null && (!Array.isArray(upgrades) || upgrades.some((u) => typeof u !== 'function'))) {
    throw new PluginManifestError(`entity "${type}" — payloadUpgrades must be an array of functions`);
  }
  /**
   * One step per version transition, no more and no less — and checked whether
   * or not the slot is present.
   *
   * It used to be gated on `upgrades != null`, which made the ABSENT chain the
   * one shape that slipped through: a type bumping to `payloadVersion: 2` with
   * no `payloadUpgrades` at all registered cleanly. What followed was silent and
   * unrecoverable. `upgradePayload` warns about the missing step, `continue`s,
   * and still reports `upgraded: true`, so the indexer rewrites every file of
   * that type STAMPED v2 while its content is still v1. Ship the real migration
   * a release later and the marker now says the work is done: the chain
   * short-circuits and the v1 payloads are stranded for good.
   *
   * Absent is therefore just a chain of length zero, and only legal at version 1.
   */
  const declared = Array.isArray(upgrades) ? upgrades.length : 0;
  if (declared !== payloadVersion - 1) {
    throw new PluginManifestError(
      `entity "${type}" — payloadUpgrades must have exactly ${payloadVersion - 1} step(s) for ` +
        `payloadVersion ${payloadVersion}, got ${declared}` +
        (upgrades == null ? ' (the slot is absent — a bump needs a migration)' : ''),
    );
  }
}

/**
 * The `serializer` container itself, rejected as a removed slot.
 *
 * A package still shipping one is not merely out of date: its `payloadUpgrades`
 * sit one level too deep, so the host would find none. `payloadVersion` would
 * appear to be 1 with no steps declared, and every payload the plugin has ever
 * written would be read at the wrong shape without a word.
 *
 * The message names the slot that actually matters. If the object carries a
 * `snapshot` or a `views` map, the enclosed slot is reported instead — telling
 * such an author to "unwrap the object" would be advice to hoist a callback the
 * host stopped honouring two releases ago.
 */
function assertNoSerializerSlot(type: string, module: Record<string, unknown>): void {
  const serializer = module.serializer;
  if (serializer == null) return;
  if (typeof serializer === 'object') {
    for (const [slot, successor] of REMOVED_SERIALIZER_SLOTS) {
      if ((serializer as Record<string, unknown>)[slot] != null) {
        throw new PluginManifestError(
          `entity "${type}" — \`serializer.${slot}\` was removed in Host API 2.0.0; use \`${successor}\``,
        );
      }
    }
  }
  throw new PluginManifestError(
    `entity "${type}" — the \`serializer\` slot was removed in Host API 2.0.0; ` +
      'declare `payloadUpgrades` directly on the type ' +
      '(`payloadVersion` already lives there)',
  );
}

/**
 * 0.2.90 — the closed key set of the type envelope.
 *
 * The payload-timeline slots (`payloadVersion`, `payloadUpgrades`) are slots of
 * THIS manifest; there is no second registry to spill into (render slots are
 * not here at all since 2.1.20 — they ride the plugin's browser entry), so a key outside the set is a manifest error,
 * not a no-op. Runs AFTER the removed-slot checks so a 1.x slot still gets its
 * successor named instead of a bare "unknown key". Top level only: `backend.*`
 * keeps tolerating the dropped 2.0.0 `crud` slot (see `synthesizeMount`).
 */
const ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'type',
  'data',
  'slugPattern',
  'slugCollision',
  'payloadVersion',
  'payloadUpgrades',
  'label',
  'labelPlural',
  'pathPrefix',
  'dependsOn',
  'systemPrompt',
  'backend',
]);

/**
 * 2.1.20 (M13 `z7l89jhf`, M33 `m33load01`) — the `frontend` slot is no longer
 * part of the type contribution. The host never read it: a type's frontend
 * enters the client registry only through the plugin's own browser entry,
 * which calls `registerFrontendModule` from `@c4s/plugin-runtime` when the host
 * imports it from the frontend manifest. Rejected rather than ignored, with
 * that successor named: a package still shipping the key believes its render
 * slots travel with the type, and silence would leave its chips unregistered.
 */
function assertNoFrontendSlot(type: string, record: Record<string, unknown>): void {
  if (record.frontend !== undefined) {
    throw new PluginManifestError(
      `entity "${type}" — the \`frontend\` slot was withdrawn from the type contribution; ` +
        "register the type's frontend module from the plugin's browser entry " +
        '(`registerFrontendModule` from `@c4s/plugin-runtime`, `exports["./frontend"]`)',
    );
  }
}

function assertNoUnknownKeys(type: string, record: Record<string, unknown>): void {
  const unknown = Object.keys(record).filter((k) => !ENVELOPE_KEYS.has(k) && record[k] !== undefined);
  if (unknown.length > 0) {
    throw new PluginManifestError(
      `entity "${type}" — unknown manifest key(s): ${unknown.map((k) => `\`${k}\``).join(', ')}`,
    );
  }
}

function assertContribution(c: EntityContribution): void {
  if (!c || typeof c !== 'object') {
    throw new PluginManifestError('entity contribution must be an object');
  }
  const record = c as unknown as Record<string, unknown>;
  for (const f of MANIFEST_FIELDS) {
    if (record[f] == null) {
      throw new PluginManifestError(`entity "${c.type ?? '?'}" missing required field "${f}"`);
    }
  }
  for (const [slot, successor] of REMOVED_SLOTS) {
    if (record[slot] != null) {
      throw new PluginManifestError(
        `entity "${c.type}" — \`${slot}\` was removed in Host API 2.0.0; declare \`${successor}\` instead`,
      );
    }
  }
  const backendRecord = record.backend as Record<string, unknown> | undefined;
  for (const [slot, successor] of REMOVED_BACKEND_SLOTS) {
    if (backendRecord?.[slot] != null) {
      throw new PluginManifestError(
        `entity "${c.type}" — \`backend.${slot}\` was removed in Host API 2.0.0; declare ` +
          `\`${successor}\` instead`,
      );
    }
  }
  assertSerializationContribution(c.type, c as unknown as Record<string, unknown>, c.payloadVersion);
  assertNoFrontendSlot(c.type, record);
  assertNoUnknownKeys(c.type, record);
  // M13 `x2nr826t` — the policy is a closed pair. Anything else is refused
  // rather than read as one of the two: a misspelt `'reject'` must not quietly
  // become a suffixing type (or a refusing one the author did not ask for).
  if (record.slugCollision !== undefined && record.slugCollision !== 'error' && record.slugCollision !== 'suffix') {
    throw new PluginManifestError(
      `entity "${c.type}" — slugCollision must be 'error' or 'suffix', got ${JSON.stringify(record.slugCollision)}`,
    );
  }
  if (c.systemPrompt == null) {
    throw new PluginManifestError(`entity "${c.type}" — systemPrompt is required`);
  }
  const backend = c.backend;
  if (backend != null && typeof backend !== 'object') {
    throw new PluginManifestError(`entity "${c.type}" — backend must be an object`);
  }
}

/**
 * Convert one `EntityContribution` (shared authoring shape with `unknown`
 * server payloads) into a fully-typed `BackendModule`. Narrows the declarative
 * slots into their typed counterparts but does NOT synthesize `mount` — the
 * caller (`PluginRegistryImpl.validateAndLower`, the overlay loader) applies
 * `synthesizeMount` next, and the registry reapplies it at commit time (a no-op
 * once `mount` is set).
 */
export function lowerEntityContribution(c: EntityContribution): BackendModule {
  assertContribution(c);

  const backend = c.backend;
  let backendSlot: BackendModule['backend'];

  if (backend) {
    const mount = backend.mount as PluginMountFn | undefined;
    if (mount && typeof mount !== 'function') {
      throw new PluginManifestError(`entity "${c.type}" — backend.mount must be a function`);
    }

    backendSlot = {
      mount,
      service: backend.service as ((ctx: MountContext) => unknown) | undefined,
      routes: backend.routes as { router: (service: unknown, ctx: MountContext) => Router } | undefined,
      mcpServer: backend.mcpServer as
        | ((service: unknown, ctx: MountContext) => McpServerFactory)
        | undefined,
      // No `auxTables`: `REMOVED_BACKEND_SLOTS` above throws on it, so a
      // contribution carrying one never reaches this line. The slot survives on
      // the server-side `BackendModule` type only; since 2.1.65 (M13
      // `tvqcehf5`) every module is lowered from an envelope, so no
      // registration path fills it any more.
    };
  }

  return {
    type: c.type,
    label: c.label,
    labelPlural: c.labelPlural,
    data: c.data,
    slugPattern: c.slugPattern,
    ...(c.slugCollision ? { slugCollision: c.slugCollision } : {}),
    payloadVersion: c.payloadVersion,
    pathPrefix: c.pathPrefix,
    dependsOn: c.dependsOn,
    ...(c.payloadUpgrades
      ? { payloadUpgrades: c.payloadUpgrades as SerializationContribution<unknown>['payloadUpgrades'] }
      : {}),
    systemPrompt: c.systemPrompt,
    backend: backendSlot,
  };
}

/**
 * Fill the host's DEFAULT bound on the reserved `title` where a type declared none.
 *
 * 0.2.51 turned `maxLength: 200` from a constant every type had to spell back
 * into a default a type may narrow or widen. "May" implies "need not", and a
 * type that says nothing has to end up with a number anyway: the zod shapes in
 * `crud-schema-gen`, the `constraints` list `describe_entity_type` publishes and
 * the read-budget gate in `data-schema-validation` all read `maxLength` off the
 * node, and three consumers each defaulting on their own is three places for the
 * default to drift.
 *
 * So it is resolved ONCE, here, at the registration choke point both origins
 * share, and everything downstream sees a concrete number whose provenance no
 * longer matters. Non-destructive: the declaration is copied rather than
 * mutated, because `data` is a module-level constant a type may also import into
 * its client bundle, and key order is preserved because it is the generated
 * table's column order.
 */
export function applyReservedTitleDefault(module: BackendModule): BackendModule {
  const schema = module.data?.schema;
  const node = schema?.[RESERVED_TITLE_FIELD];
  if (!schema || !node || node.type !== 'string' || node.maxLength !== undefined) return module;
  return {
    ...module,
    data: {
      ...module.data,
      schema: { ...schema, [RESERVED_TITLE_FIELD]: { ...node, maxLength: TITLE_MAX_LENGTH } },
    },
  };
}

/**
 * M13 — the single lowering choke point: turn a module's declarative backend
 * slots (`service`/`routes`/`mcpServer`) into an equivalent imperative
 * `mount`, iff no explicit `mount` was already supplied (the escape hatch
 * always wins, unchanged). Called for every module after
 * `lowerEntityContribution` — by `PluginRegistryImpl.validateAndLower` and the
 * overlay loader — and again by the registry's internal `registerEntityModule`
 * slot at commit time. 2.1.65 (M13 `tvqcehf5`): every module, built-in ones
 * included, comes from an envelope; there is no hand-built `BackendModule`
 * registered directly.
 *
 * Idempotent / side-effect-free at registration time: it only builds a new
 * `mount` closure, never calls it. Throws `PluginManifestError` if
 * `routes.router` is present but not a function (the pre-M13 bare-Router
 * sugar), which would otherwise fail confusingly at first mount, deep inside a
 * project's request path.
 *
 * 2.0.0 tier K — the `mcpServer requires service` check is GONE. It encoded the
 * old shape where a custom MCP server was a thin wrapper over that type's CRUD
 * service; now that CRUD is the host's, a type can perfectly well contribute a
 * non-CRUD tool and no service at all (`diagram`'s `validate_diagram` checks a
 * raw string and touches no database). The service argument is simply
 * `undefined` for such a type, which its own factory already ignores.
 *
 * 2.0.0 (A.8) — rename propagation left this function too. It was never a
 * backend slot: it is derived from `data.schema`, so gating it on the presence
 * of a synthesized `mount` meant a hand-written `mount` module got it only via a
 * composed-closure special case. `registerRefRewriteListeners` below registers
 * it for every module by one path.
 */
export function synthesizeMount(module: BackendModule): BackendModule {
  const backend = module.backend;

  // The escape hatch wins for everything it owns.
  if (backend?.mount) return module;

  const { service, routes, mcpServer } = backend ?? {};
  if (!service && !routes && !mcpServer) return module;

  if (routes && typeof routes.router !== 'function') {
    // M13 breaking change: backend.routes.router is now ALWAYS a factory
    // `(service, ctx) => Router` — a manifest still written against the old
    // pre-M13 "bare Router" sugar (`backend.routes = someRouterInstance`)
    // would otherwise only fail later, deep inside mountBackend, as a raw
    // "routes.router is not a function" TypeError that fails the whole
    // project load. Fail fast here with a readable, attributable error.
    throw new PluginManifestError(
      `entity "${module.type}" — backend.routes.router must be a function (service, ctx) => Router; ` +
        `a bare express Router is no longer accepted (breaking change from the pre-M13 "routes" sugar)`,
    );
  }

  const mount: PluginMountFn = (ctx: MountContext): void => {
    // 2.0.0 tier K: whatever the slot builds is a DOMAIN HELPER, opaque to the
    // host. It is handed straight back to the two factories that asked for it —
    // the type's own `routes`/`mcpServer` — which are the only code that knows
    // what it is.
    let instance: unknown;
    if (service) {
      instance = service(ctx);
      ctx.registerEntityService(module.type, instance);
    }
    if (routes) {
      ctx.app.use(module.pathPrefix, routes.router(instance, ctx));
    }
    if (mcpServer) {
      // 0.1.133: the slot returns the MCP server HANDLE directly (not a thunk).
      // Per-QUERY freshness is host-owned — wrap the slot factory in a thunk so
      // `buildMcpServers()` re-invokes it for every `adapter.execute()` and gets a
      // fresh, connectable server (an MCP instance can't be re-`connect`ed, and a
      // turn issues one query per merged-dispatch drain on top of its first).
      // Thunk auto-unwrapping (pre-0.1.133 contract) and shape validation both
      // live in `ProjectPluginHostImpl.buildMcpServers()` — the single choke
      // point every registered factory passes through, including the ones a
      // plugin's own `mount()` registers without going through this adapter.
      const svc = instance;
      ctx.registerMcpServer(`${module.type}-tools`, () => mcpServer(svc, ctx));
    }
  };

  return { ...module, backend: { ...backend, mount } };
}

/**
 * The generated replacement for `backend.onEntityRenamed` (removed in 2.0.0).
 *
 * Repoint whatever the declaration says references the renamed type, then
 * re-persist the files whose data actually changed. A file that will not write
 * must not abort the rename — the index is already correct by then, and the three
 * hooks this replaces swallowed the same failure.
 *
 * 2.0.0 (A.8) — called once by `ProjectContext` over every registered module,
 * rather than from inside each type's synthesized `mount`. Item 24 says a `ref`
 * flag earns propagation "with no per-type code on either side"; registering it
 * from the lowering step made that true only for modules that HAD slots to lower,
 * and a hand-written `mount` needed a composed closure to get the same thing.
 * Here there is one path and one condition — the declaration.
 */
export function registerRefRewriteListeners(host: ProjectPluginHost, db: Database, store: EntityStore): void {
  for (const module of host.listEntities()) {
    if (!declaresRefs(module)) continue;
    host.registerRenameListener(({ type, oldSlug, newSlug }) => {
      for (const slug of rewriteRefsForRename(db, module, type, oldSlug, newSlug)) {
        try {
          store.persist(module.type, slug);
        } catch (err) {
          console.warn(
            `[plugin-host] ${module.type}/${slug}: re-persist after ${type} rename ` +
              `${oldSlug} -> ${newSlug} failed: ${String(err)}`,
          );
        }
      }
    });
  }
}
