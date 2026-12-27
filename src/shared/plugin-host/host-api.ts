/**
 * M33 — Host API versioning surface: the per-major changelog and the
 * migration descriptors a plugin author needs when their package was built
 * against an incompatible major.
 *
 * Versioning rule (mirrored in the manifest doc): additive same-major slots =
 * minor bump; a breaking slot-shape change = major bump WITH a descriptor here
 * and a deprecation window (a slot deprecated in major N may be removed only in
 * N+1). `incompatible` (major mismatch) is distinct from `skipped` (an `engines`
 * miss — an environment problem with no migration path).
 *
 * The surface now also covers the `stable` Host UI Kit components (M34/L12); a
 * breaking prop-shape change there is a major bump with a `ui-prop-reshape`
 * descriptor (see {@link VERSIONED_UI_KIT_COMPONENTS}).
 *
 * Since 0.1.133 the surface also covers the MCP builder FACADE (the opaque
 * `McpServerFactory` handle + the `createMcpServer` / `mcpTool` signatures
 * re-exported from `@c4s/plugin-runtime`). Crucially, a version bump of the
 * vendor `@inharness-ai/agent-adapters` hidden BEHIND that facade is NOT a
 * surface change and does NOT bump `hostApiVersion` while the facade shape
 * holds — only a change to the facade shape itself qualifies as a major.
 */

import { HOST_API_VERSION, parseMajor } from './manifest.js';
import { UI_KIT_STABLE_COMPONENTS } from './ui-kit-surface.js';

/**
 * The component prop contracts counted into the versioned `hostApiVersion`
 * surface from the Host UI Kit (M34/L12): the `stable` (Core) tier ONLY. A
 * breaking prop-shape change to one of these is a major bump carrying a
 * `ui-prop-reshape` descriptor below (AC3). `experimental` kit components are
 * exposed by `@c4s/plugin-runtime/ui` but excluded here — their props may change
 * without a major and they are NOT gated at plugin load (AC4). Promoting an
 * `experimental` component to `stable` adds it to {@link UI_KIT_STABLE_COMPONENTS}
 * and thereby to this surface (AC5).
 */
export const VERSIONED_UI_KIT_COMPONENTS = UI_KIT_STABLE_COMPONENTS;

/** One versioned change to the Host API contract between two adjacent majors. */
export interface HostApiMigration {
  fromMajor: number;
  toMajor: number;
  /** The affected slot / surface, e.g. "onUnregister" or a `stable` kit component. */
  slot: string;
  /**
   * `ui-prop-reshape` — a breaking prop-shape change to a `stable` Host UI Kit
   * component (M34/L12). The others cover the manifest/contributes/editor
   * surfaces.
   */
  kind: 'slot-required' | 'slot-removed' | 'field-rename' | 'contributes-reshape' | 'ui-prop-reshape';
  /** Human-readable migration instruction. */
  summary: string;
}

/** Migration path attached to an `incompatible` package record. */
export interface PluginMigrationInfo {
  /** The Host API version to target after migrating. */
  targetHostApiVersion: string;
  /** Versioned descriptors of the shape changes between the plugin's major and the host's. */
  migrations: HostApiMigration[];
  /** Whether a compat-shim exists for the deprecated slot(s). */
  shimAvailable: boolean;
}

/**
 * The Host API changelog, one entry per breaking change at a major boundary.
 *
 * There is ONE crossing, 1 → 2, and the baseline has stayed on it. The shape
 * changes that landed after it — the reserved `title`, the `select` projection
 * replacing the `view` axis, the redefined `contentBearing`, and the removal of
 * the `views?` slot itself — are absorbed INTO 2.0.0 rather than raising it,
 * under the stabilisation rule: 2.0.0 is not published and has no external
 * plugin consumer, so there is nobody a major bump could protect.
 *
 * 1 → 2 is that crossing, and it is the whole point of 2.0.0: an entity
 * type stops CARRYING behaviour (DDL, a slug function, a serializer's
 * snapshot/restore) and starts DECLARING data, from which the host generates
 * the rest. Every entry below is a removal, and every one has
 * `shimAvailable: false` — a shim would have to invent a logical schema out of
 * hand-written SQL, which is exactly the inference this release exists to stop
 * doing. There is no deprecation window: a package built against 1.x does not
 * load, and `c4s plugins doctor` prints these lines.
 */
const HOST_API_CHANGELOG: HostApiMigration[] = [
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'backend.migrations',
    kind: 'slot-removed',
    summary:
      'Per-plugin DDL is gone, along with the `plugin_schema_migrations` ledger. ' +
      'Declare `data.schema` — a logical field set — and the host generates the ' +
      'SQLite projection from it. A schema change regenerates the projection ' +
      'rather than migrating it: the entity files are authoritative and the index ' +
      'is rebuilt from them.',
  },
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'slugFrom',
    kind: 'slot-removed',
    summary:
      'Replaced by `slugPattern`, the same derivation as DATA: a closed grammar of ' +
      'literal | slugify(field) | truncate(n) | nanoid(n). A function could read ' +
      'the database or answer differently on a second call, which made slug ' +
      'derivation the one part of a type\'s identity the host could neither inspect ' +
      'nor reproduce.',
  },
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'serializer.{version,inlineMention,singleElement,elementListItem,taggedListItem,schema}',
    kind: 'slot-removed',
    summary:
      'The serializer became a `SerializationContribution`: an integer ' +
      '`payloadVersion` and an ordered `payloadUpgrades` chain. (It briefly also ' +
      'carried an optional semantic `diff`; 0.2.31 removed that slot within this ' +
      'same baseline — the host generates the delta from `data.schema`.) The advisory semver is gone — the registry never enforced it — ' +
      'and JSON Schemas are derived from `data.schema` instead of being ' +
      'hand-written per view or reflected off the SQLite columns. A type ' +
      'contributes NO read code: the host derives the whole record from ' +
      '`data.schema` and the caller narrows it with `select`.',
  },
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'serializer.{snapshot,restore}',
    kind: 'slot-removed',
    summary:
      'The host GENERATES both from `data.schema`, over its own `RawEntity` ' +
      'wrapper (`{ type, slug, data, tags }`) — domain fields live under `.data`, ' +
      'not flat. Which restore a collection gets follows from its declaration ' +
      'rather than from hand-written code: `collection: \'value\'` is replaced ' +
      'wholesale, `collection: \'keyed\'` is reconciled replace-all. A ' +
      'hand-written pair could disagree with the projection it wrote into; a ' +
      'generated one cannot. Payload shape changes now travel as an ordered ' +
      '`payloadUpgrades` chain instead of being absorbed silently by `restore`.',
  },
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'routes.prefix',
    kind: 'slot-removed',
    summary:
      "A domain router inherits the type's `pathPrefix` rather than declaring its " +
      'own. Two spellings of one path meant a type could answer on one prefix and ' +
      'be linked at another.',
  },
  {
    fromMajor: 1,
    toMajor: 2,
    slot: 'backend.onEntityRenamed',
    kind: 'slot-removed',
    summary:
      'Rename propagation reads the `ref` flag on the field that holds the ' +
      'reference. The three hooks this replaces were three spellings of one rule ' +
      '— rewrite the slug wherever the declaration says it is stored — and each ' +
      'had to re-derive its own table, column and JSON path by hand. A type now ' +
      'declares `ref: \'<type>\'` (or `ref: \'$type\'` for a polymorphic ref ' +
      'discriminated by a sibling `type` field) and the host repoints it.',
  },
  /**
   * 2 → 3. Where 1 → 2 moved BEHAVIOUR out of a type and into a declaration,
   * this crossing changes what the declaration must SAY and what a read of it
   * gives back. Every entry is mandatory work for a plugin author, and none has
   * a shim: a `title` cannot be invented for somebody else's entities, and a
   * projection cannot guess which of a type's fields were meant to be content.
   */
];

/** One slot changed WITHOUT crossing a major, during stabilization. */
export interface HostApiUnversionedChange {
  /** Release that made the change, e.g. "0.2.4". */
  release: string;
  /** The affected slot's path on the manifest / interface. */
  slot: string;
  /**
   * `slot-added` carries no obligation on a plugin author at all — it is here
   * because a surface that grew silently is a surface nobody knows they may
   * use, which is the additive twin of the failure the removals below record.
   */
  /**
   * `behaviour-changed` carries no slot change at all: the surface is identical
   * and the answer it gives is different. Recorded for the same reason as the
   * other two — a repair nobody can see is a repair nobody can reason about when
   * their data looks different after an upgrade.
   */
  kind: 'slot-removed' | 'slot-added' | 'behaviour-changed';
  /** Why it needed no bump, and what it replaces or enables. */
  summary: string;
  /**
   * 2.1.20 (M33 `m33load01`) — the change this entry records to the composition
   * of `UI_KIT_STABLE_COMPONENTS`: a catalog component promoted to `stable`, or
   * taken off it. The composition of that list is a versioned surface, so a
   * change to it without such an entry is an error (see
   * {@link recordedUiKitStableComponents}).
   */
  uiKitStable?: UiKitStableDelta;
}

/** A change to the composition of the `stable` Host UI Kit list. */
export interface UiKitStableDelta {
  /** Components promoted `experimental → stable`. */
  promoted?: readonly string[];
  /** Components taken off the `stable` list. */
  demoted?: readonly string[];
}

/**
 * Changes made inside the current baseline without a version bump.
 *
 * This list exists because "no version bump" must never mean "no record". A
 * removal that nobody wrote down is strictly worse than a recorded breaking
 * change: the plugin author who eventually trips over it has nothing to read.
 *
 * Deliberately NOT part of {@link HOST_API_CHANGELOG}: that list is keyed by
 * major boundaries and drives `migrationsBetween`/`buildMigrationInfo`, so a
 * 1→1 entry there would surface as a migration instruction on a crossing that
 * never happened. These entries are documentation, not a migration path —
 * their whole point is that no migration is required.
 */
export const HOST_API_UNVERSIONED_CHANGES: readonly HostApiUnversionedChange[] = [
  {
    release: '2.2.32',
    slot: 'contributes.subagents / spec-explore: plugin tool class from the effective cell (operationClass), not the tool name',
    kind: 'behaviour-changed',
    summary:
      'A tool without an `operationClass` declaration is no longer available to plugin subagents or to ' +
      '`spec-explore`. A write verb in the name no longer excludes a tool declared `\'read\'` from a ' +
      'base-layer envelope: a plugin subagent keeps it when it selected it in `tools`, and `spec-explore` ' +
      'gets it when an entity server exposes it. A project-local overlay contributes no tool there, which ' +
      'is a narrowing for the overlay. `HOST_API_VERSION` stays `2.4.0` (M33 `9uq3kui1`).',
  },
  {
    release: '2.2.26',
    slot: '@c4s/plugin-runtime/ui: HOST_TOKEN_NAMES / HostTokenName (--text-field-touch)',
    kind: 'slot-added',
    summary:
      'The token bridge gains one typography name, `--text-field-touch` — the text size of edit ' +
      'fields on a touch screen — in `HOST_TOKEN_NAMES` and the `HostTokenName` union, so the ' +
      'dictionary grows from 38 to 39 names (16 typography). It carries the `text-field-touch` ' +
      'token of `c4s-paper-terra` (`{text-md}`, 16px) and, like all typography, has one value in ' +
      'both theme modes; the catalogue\'s text-edit fields use it on a touch screen. ' +
      '`readHostTokens()` and `useHostTokens()` keep their signatures; the returned record has one ' +
      'more key. A new name beside the existing ones: additive (rule (2)) within the current ' +
      'baseline; the token dictionary does not count towards `hostApiVersion`, so ' +
      '`HOST_API_VERSION` stays `2.4.0`. The `stable` list is unchanged (M33 `806cm5nd`).',
  },
  {
    release: '2.1.193',
    slot: 'contributes.subagents / contributes.skills: registry column Plugin subagents, contextTypes: []',
    kind: 'behaviour-changed',
    summary:
      'A row of the context type registry may reject subagent contributions with its `Plugin subagents` ' +
      'column; in 2.3.0 `pages_reader` and `codebase_chat` reject them, so a subagent contribution naming ' +
      'either is skipped there with a resolver warning. `contextTypes: []` in an envelope, for a skill and ' +
      'for a subagent, means "nowhere": the contribution is loaded and validated, but enters no turn and ' +
      'raises no warning; omitting the field still means the default set. Both are narrowings inside the ' +
      'baseline (rule (2)); the host does not rewrite plugin declarations. `HOST_API_VERSION` stays ' +
      '`2.3.0` (M33 `k054k541`).',
  },
  {
    release: '2.1.176',
    slot: 'ContextType: pages_reader in place of ask (2.3.0 set)',
    kind: 'behaviour-changed',
    summary:
      'The `ContextType` value `ask` is renamed `pages_reader` (the light read-only value now belongs to the ' +
      'pages module, M02), with no alias: the 2.3.0 set is `chat`, `patch`, `pages_reader`, `code_reader`, ' +
      '`codebase_chat`. By rule (1) a rename would need a major with `migrations[]`; recorded instead as a ' +
      'deliberate exception, because first-party plugins change the contract and their manifests together ' +
      'with the host. Cost accepted openly: a `^2.3.0` plugin naming `ask` in `contextTypes` has the entry ' +
      'skipped with a warning, and a `^2.2.0` plugin naming `ask` still passes the gate (the 2.2.0 set has ' +
      'it) and the value, absent from the project registry, is skipped without error. The host does not ' +
      'rewrite declarations. `HOST_API_VERSION` stays `2.3.0` (M33 `adfgortd`).',
  },
  {
    release: '2.1.151',
    slot: 'ContextType: codebase_chat in place of brief (2.3.0 set)',
    kind: 'behaviour-changed',
    summary:
      'The `ContextType` set of 2.3.0 gains `codebase_chat` (brought by the codebase chat module, M74) and ' +
      'loses `brief`; `code_reader` changes meaning and is from now on the light value of workflow nodes ' +
      '(M62 `m62ctxreg`). By rule (2) the addition would bump the minor and by rule (1) the change of ' +
      'meaning would need a major with `migrations[]`; recorded instead as a deliberate exception, because ' +
      'first-party plugins change the contract and their manifests together with the host. Cost accepted ' +
      'openly: a plugin skill naming `code_reader` in `contextTypes` reaches workflow nodes, not the code ' +
      'chat — the chat is reached by naming `codebase_chat`; the host does not rewrite declarations. A ' +
      '`^2.2.0` plugin naming `brief` still passes the gate (the 2.2.0 set has it) and the value, absent ' +
      'from the project registry, is skipped without error. `HOST_API_VERSION` stays `2.3.0` (M33 `rr72s1tg`).',
  },
  {
    release: '2.1.127',
    slot: 'contributes.skills / contributes.writingStyles: version → compatVersion?',
    kind: 'slot-removed',
    summary:
      '`PluginSkillContribution`, its sugar `WritingStyleContribution` and the M37 ' +
      '`SkillMetadata` lose the REQUIRED `version` field; the OPTIONAL `compatVersion` ' +
      '(a positive integer: the version of the package-format contract, not of the ' +
      'content; absent = compatible with every host) takes its place (M37 `2k3yrou1`). ' +
      'By rule (2) this is additive and would bump the minor; recorded instead as a ' +
      'deliberate exception, because first-party plugins change the contract together ' +
      'with the host. Cost accepted openly: a plugin without `compatVersion` on a host ' +
      'from before this change loses its skills (that host required `version`), and ' +
      'the `hostApiVersion` range cannot require a host after this change. ' +
      '`HOST_API_VERSION` stays `2.3.0` (M33 `mv8nxcl4`).',
  },
  {
    release: '2.1.44',
    slot: '@c4s/plugin-runtime/ui: TagFilterBar',
    kind: 'slot-added',
    summary:
      '`TagFilterBar.variant` (`\'collapsed\' | \'wrap\'`, default `\'collapsed\'`) and ' +
      '`TagFilterBar.entityType` (optional); `tags` accepts items with an optional ' +
      '`counts`. Additive, no bump; the default layout changes the look of the bar ' +
      'for all consumers.',
  },
  {
    release: '2.1.25',
    slot: '@c4s/plugin-runtime: VersionListItem.releaseId (EntityVersionMeta)',
    kind: 'behaviour-changed',
    summary:
      'Every row of the entity version list now carries `releaseId`: the id of ' +
      'the release the version belongs to, or `null` for a change not yet ' +
      'released, where the field used to be omitted. The row is named after its ' +
      'DTO, `EntityVersionMeta`, which `VersionListItem` extends, and its type ' +
      'widens from `number | undefined` to `number | null | undefined`. Additive ' +
      'inside the baseline: a reader testing `releaseId != null` behaves exactly ' +
      'as before, and the id is the key of the `useReleases()` map, so a plugin ' +
      'joins a version to its release name without storing anything.',
  },
  {
    release: '0.2.4',
    slot: 'backend.crud.searchableFields',
    kind: 'slot-removed',
    summary:
      'Declarative narrowing of search scope. Removed together with ' +
      '`EntityCrudService.search?`: leaving either would let one type rank ' +
      'differently depending on which MCP tool asked. Search scope now has a ' +
      "single source — the text paths derived from `backend.crud.createSchema` — " +
      "with the agent's `fields` parameter as the only override. Both slots were " +
      'optional and had zero producers across the host repo, the preinstalled ' +
      'envelope and external packages; the sole occurrence was a test fixture. ' +
      'No action is required of any plugin.',
  },
  {
    release: '0.2.4',
    slot: 'EntityCrudService.search',
    kind: 'slot-removed',
    summary:
      'Per-type search implementation. Ranking belongs to the M39 core, which ' +
      'applies one order relation (exact > prefix > earlier substring position > ' +
      'slug ascending) to every type on every surface. A service ranking over ' +
      'columns the host cannot see could not honestly report `searchedFields`. ' +
      'The interface keeps the write path and the operations that cannot be ' +
      'derived from the composition descriptor.',
  },
  {
    release: '0.2.12',
    slot: 'MountContext.crud.writeCollectionWindow / MountContext.crud.mutateCollectionAxis',
    kind: 'slot-added',
    summary:
      'The point/range write and the axis insert/delete for a KEYED collection. ' +
      'Both operations were already specified (M39 tier C) and already ' +
      'implemented on the domain write-path, but no host-facing surface reached ' +
      'them: `crud.update` reconciles a supplied keyed collection replace-all, ' +
      'so a plugin could only change one cell by resending the whole grid — ' +
      'which loses the merge, and with it the guarantee that two writers to ' +
      'disjoint keys do not overwrite each other. This CLOSES that contract ' +
      'rather than opening a new one, which is why it is additive: no existing ' +
      'slot changes shape, no plugin needs to do anything, and a package built ' +
      'against 2.0.0 keeps loading. Per M33 an additive slot stays inside the ' +
      'current baseline while no external packages are published; once they are, ' +
      'the same class of change bumps the MINOR.',
  },
  {
    release: '0.2.12',
    slot: 'ScalarNode.integer / ScalarNode.min / ScalarNode.max',
    kind: 'slot-added',
    summary:
      'Numeric bounds on a `kind: \'number\'` leaf, applied by `crud-schema-gen` ' +
      'to the generated create/update shapes. Added because the declaration had ' +
      'no way to say "this is a count": a type carrying one had to either accept ' +
      '`-1` and `2.5` or hand-write the schema it was supposed to derive, and ' +
      'the first type to declare a keyed collection showed what that costs — an ' +
      'axis extent of `-1` makes every cell write and every axis insert refuse, ' +
      'so the row is created and is then unusable by construction. Optional and ' +
      'absent everywhere until declared, so no existing type changes shape. The ' +
      'flags are rejected at registration on a non-number leaf rather than ' +
      'ignored, because a constraint the author believes is enforced is worse ' +
      'than no constraint.',
  },
  {
    release: '0.2.12',
    slot: 'keyed collection — rows past an axis extent',
    kind: 'behaviour-changed',
    summary:
      'A keyed row whose coordinate exceeds its axis\'s declared extent is now ' +
      'removed when the entity is written, instead of lingering in the ' +
      'projection. Nothing else in the host believed such a row existed: the ' +
      'write door refuses that coordinate, an axis op refuses that position, ' +
      'and `collectionOverview` reports the grid FROM the extent columns rather ' +
      'than from MAX(coordinate). Only the projection disagreed — and because ' +
      'the snapshot reads the projection, those rows were being written into the ' +
      'entity FILE, so shrinking a grid did not survive a round trip and growing ' +
      'it back resurrected content the author had deleted. Reaching that state ' +
      'requires writing an out-of-extent coordinate through a path that does not ' +
      'validate (a restore, or a hand-edited file); no supported write produces ' +
      'one, which is why this is a repair rather than a semantic change.',
  },
  {
    release: '0.2.13',
    slot: 'ScalarNode.pattern',
    kind: 'slot-added',
    summary:
      'A regex a `kind: \'string\'` leaf must match, applied by `crud-schema-gen` ' +
      'to the generated create/update shapes. Added on the same argument as the ' +
      'numeric bounds: the declaration had no way to say "this value is an ' +
      'identifier", and after tier K deleted `backend.crud` there is no ' +
      'per-type schema left to say it in either — `EntityContribution` carries ' +
      'no validation hook at all. A source string, not a `RegExp`, because a ' +
      'declaration has to survive serialisation; applied with `.regex()`, which ' +
      'SEARCHES, so a caller anchors it. Rejected at registration on a ' +
      'non-string leaf, and rejected when it does not compile, so a typo cannot ' +
      'surface later as a throw from inside router construction. Optional and ' +
      'absent everywhere until declared, so no existing type changes shape.',
  },
  {
    release: '0.2.13',
    slot: 'ScalarNode.notReserved',
    kind: 'slot-added',
    summary:
      'Refuses a `kind: \'string\'` value that is a reserved SQL word, compared ' +
      'case-insensitively against `SQL_RESERVED_WORDS` — the list ' +
      '`data-schema-validation` already screened host-DERIVED identifiers with, ' +
      'hoisted to `shared/` so a caller-SUPPLIED value can be screened against ' +
      'the same copy. A separate slot rather than a `pattern` with a negative ' +
      'lookahead: a 123-alternative lookahead is unreviewable, is ' +
      'case-sensitive where the rule is not, and collapses "that word is ' +
      'reserved" into a generic shape mismatch that does not tell the author ' +
      'what to do. A flag rather than a list on the declaration, because a type ' +
      'transcribing its own copy drifts from the host on the first keyword the ' +
      'host adds.',
  },
  {
    release: '0.2.27',
    slot: "ScalarNode.kind (and the FieldNode discriminator, now `type`)",
    kind: 'slot-added',
    summary:
      'The value-constraint dictionary closes at three: `type: \'enum\'` + ' +
      '`values`, `maxLength`, and `kind: <name>` — a NAMED VALIDATOR resolved ' +
      'from a host registry (`named-validators`), whose only entry today is ' +
      '`sql-identifier` and whose first consumer is `database-table.title`. The ' +
      'name resolves to host CODE, not to an expression in the declaration: the ' +
      'type says which rule, the host knows what it means. It REPLACES ' +
      '`ScalarNode.pattern` and `ScalarNode.notReserved`, both removed here, and ' +
      'replaces them without reopening them — `minLength` and `pattern` are not ' +
      'in the dictionary and are not coming, so a field with a fixed format gets ' +
      'a named validator or nothing. Adding an entry to the registry is a Host ' +
      'API change on the same footing as adding a field flag, because the host ' +
      'has to learn to honour it. Enforced on the input schema through both ' +
      'external doors, never on a read, and never reaching DDL — like ' +
      '`maxLength`, and unlike `maxLength`, a migration over failing values must ' +
      'rewrite or refuse rather than truncate. The rename that made room for it ' +
      '(`FieldNode`\'s variant discriminator `kind` → `type`) is the same change ' +
      'seen from the declaration side: the specification always wrote ' +
      '`type: "enum"`, and the `kind`-discriminated union was implementation ' +
      'invention occupying a contract-reserved word. Absorbed into the 2.0.0 ' +
      'baseline under the stabilisation rule — no published plugins, so a ' +
      'breaking declaration change breaks nobody.',
  },
  {
    release: '0.2.27',
    slot: 'reserved `title` — floor, not ceiling',
    kind: 'behaviour-changed',
    summary:
      'A type may now declare NARROWING constraints beside the reserved title ' +
      'instead of matching the host declaration exactly, and may omit ' +
      '`computedDefault` entirely. The host still fixes `type: \'string\'`, ' +
      '`required: true` and `maxLength: 200`, and still refuses any attempt to ' +
      'drop or widen them; what changes is that "exactly this" becomes "at least ' +
      'this". Without it a type whose name IS its identifier could not say so, ' +
      'because the rule would have had to go on every other type\'s title or ' +
      'nowhere. A type with nothing to derive a title from declares no default ' +
      'and a write without one fails input validation, which is the honest ' +
      'outcome rather than a gap.',
  },
  {
    release: '0.2.13',
    slot: 'ref / onMissing on a nested or embedded field',
    kind: 'behaviour-changed',
    summary:
      'A dangling `ref` now warns wherever the declaration puts one, instead of ' +
      'only on a top-level scalar or the DIRECT field of a table-backed ' +
      'collection\'s item. Not a new slot — the flags already existed and were ' +
      'being silently ignored everywhere else, which is the failure mode the ' +
      'flag screening elsewhere in this file exists to prevent. The gap was the ' +
      'width of every embedded container: a ref inside an object inside an ' +
      'embedded value collection was invisible to `danglingScalarRefs` (which ' +
      'skipped collections outright) and to `syncProjectionTable` (which never ' +
      'runs for an embedded collection), so the reference dangled and every ' +
      'write reported clean. The walk is now shape-driven and deliberately the ' +
      'same recursion `ref-rewrite` uses for renames: a ref the rename path can ' +
      'repoint is a ref the warning path must be able to report, or the two ' +
      'disagree about what a reference IS. Table-backed collections are skipped ' +
      'here and still reported by `syncProjectionTable`, which also DROPS the ' +
      'row — walking both would double-report and then contradict itself.',
  },
  {
    release: '0.2.19',
    slot: 'contributes.skills',
    kind: 'slot-added',
    summary:
      'The fifth manifest slot: `PluginSkillContribution[]`, carrying skills of ' +
      'either scope. `contributes.writingStyles` becomes sugar over it — each ' +
      'entry is lowered to `scope: "writing-style"` and routed to the same ' +
      'SkillRegistry, producing an identical entry and identical selection ' +
      'behaviour, so the older slot keeps working unchanged. The asymmetry is in ' +
      'the other scope: a `scope: "contextual"` skill is attached ' +
      'unconditionally and in full to ALL FOUR context types, with no selector ' +
      'entry, no config opt-in, no opt-out and no way to narrow it to one type. ' +
      'Additive to the manifest, so no bump; `skills` joins the versioned ' +
      'surface beside `entities` / `writingStyles` / `settings` / `commands`.',
  },
  {
    release: '0.2.19',
    slot: 'FieldFlags.contentBearing',
    kind: 'slot-added',
    summary:
      'A field carrying bulk content rather than a value to compare. The host ' +
      'excludes it from all five generated views and emits `has<Field>: boolean` ' +
      '+ `<field>Bytes: number` in its place; the field stays in the snapshot ' +
      '(it is reproducible from the entity file and the projection invariant ' +
      'still binds it), and the delta reports it as `field_changed_opaque` with ' +
      'a `{ fromBytes, toBytes }` pair instead of two payloads nobody ' +
      'can read side by side. Two rules bind a declaring type: it may NOT also ' +
      'declare its own `views?` (the flag only has meaning for host-generated ' +
      'views, so the combination is rejected at load time), and it MUST expose ' +
      'the content through some declared operation — a field excluded from every ' +
      'view with no way to read it would be write-only data. Adding a flag to a ' +
      'closed dictionary is a Host API change precisely because a layer has to ' +
      'learn to honour it, but it is additive to the declaration shape.',
  },
  {
    release: '0.2.19',
    slot: 'injection (SKILL.md frontmatter, SkillMetadata, WritingStyleContribution)',
    kind: 'slot-removed',
    summary:
      'Forcing a skill into the prompt was never a property of the skill — it is ' +
      'a property of the writing-style SLOT, of which there is exactly one per ' +
      'prompt. With `injection` gone, a prompt carries at most one ' +
      '`<project_skill/>` block (the active writing style) in each of the four ' +
      'context types, and every other skill rides `inlineSkills` for the model ' +
      'to open on demand. Legacy frontmatter carrying `injection` is IGNORED, ' +
      'not rejected: the field is treated like any other unknown key, so an ' +
      'existing style neither fails to parse nor drops out of selection. ' +
      'Formally breaking, absorbed into the baseline under the same ' +
      'stabilization rule as the 0.2.4 removal above — zero published plugins ' +
      'means zero possible breakage. Once a third-party plugin is published, ' +
      'removals go back under the major-bump rule.',
  },
  {
    release: '0.2.31',
    slot: 'SerializationContribution.diff / EntityModule.diff / BackendModule.diff',
    kind: 'slot-removed',
    summary:
      'The last place a type could inject its own algorithm into the versioning ' +
      'path. The host now generates the semantic delta from the type\'s logical ' +
      'schema, matching elements of a value collection by a declared ' +
      '`collection: { kind: \'value\', identity, rekeyOn? }`. Five types shipped ' +
      'five mutually incompatible `changes` shapes; all are replaced by one ' +
      'closed dictionary of eight `DiffOp` operations under a `{ op, changes }` ' +
      'envelope, so no consumer branches per entity type any more. A manifest ' +
      'still declaring `diff` is REJECTED at registration rather than ignored — ' +
      'the envelope has no slot for it, so an unknown key does not pass quietly. ' +
      'There is no second diff mode: a type declaring no identity matches its ' +
      'elements BY INDEX, which is a decision (reordering IS a change), not a ' +
      'degradation. Formally breaking, absorbed into the 2.0.0 baseline under ' +
      'the same stabilization rule as the `injection` removal above — zero ' +
      'published plugins means zero possible breakage. The versioned surface ' +
      'stops naming the `diff` slot and starts naming the shape of `EntityDiff` ' +
      'as returned by `useVersionDiff`.',
  },
  {
    release: '0.2.31',
    slot: 'CollectionNode.collection (object form)',
    kind: 'slot-added',
    summary:
      'The flag gains an object spelling, `{ kind, identity?, rekeyOn? }`, ' +
      'alongside the bare `\'value\'` / `\'keyed\'` which stay legal — additive, ' +
      'not a migration. `identity` names ELEMENT fields the host matches on when ' +
      'computing a delta; `rekeyOn` is a proper non-empty prefix of it, feeding a ' +
      'second matching pass so that editing a key field returns as `item_rekeyed` ' +
      'rather than as a remove/add pair. Four rules are checked at registration ' +
      'and all reject loudly: an identity name absent from the item schema, a ' +
      'name resolving to a non-scalar or to a `contentBearing` field, a `rekeyOn` ' +
      'that is not a proper non-empty prefix, and an `identity` declared on a ' +
      'keyed collection (whose `keyFields` already ARE its identity). This is a ' +
      'new VALUE SHAPE for an existing flag, not a new entry in the closed flag ' +
      'dictionary.',
  },
  {
    release: '0.2.50',
    slot: 'SystemPromptContribution.promptBlocks',
    kind: 'slot-added',
    summary:
      'Full XML blocks a type contributes to the prompt\'s writing-conventions ' +
      'layer, emitted in `listEntities()` order and only while the type is ' +
      'active. `narrativeBlock` says what an entity IS in two or three sentences ' +
      'inside the shared `<entities>` block; this slot is for the other thing a ' +
      'type sometimes owns — a whole convention governing how the agent writes ' +
      'ABOUT it. The first migrant is `<diagram_references>`, which the core ' +
      'prompt builder emitted unconditionally, including for projects where the ' +
      '`diagram` type is not mounted, while the diagram\'s own `narrativeBlock` ' +
      'carried a pointer to it: one convention in two files, neither of which ' +
      'owned it. Purely additive — a manifest without the slot renders exactly ' +
      'as before. Note what was NOT removed in the same round: `mcpToolsLine` ' +
      'stopped feeding `<tooling>` (now derived from the servers actually ' +
      'mounted, post-gate) but stays on the surface, because five other ' +
      'subsystems read it as a declaration of the type\'s custom operations.',
  },
  {
    release: '0.2.51',
    slot: 'reserved `title` — `maxLength` is a default, not a constant',
    kind: 'behaviour-changed',
    summary:
      'The host\'s `maxLength: 200` on the reserved title stops being a number ' +
      'every type had to spell back verbatim and becomes the value a type gets ' +
      'when it declares none. A type that declares its own bound now gets it in ' +
      'EITHER direction — narrower or wider — where 0.2.27 admitted narrowing ' +
      'only, and only through the value-constraint dictionary rather than the ' +
      'number itself. `ac` is what forced it: with `text` and `description` ' +
      'collapsed into `title`, the criterion\'s own words ARE the instance\'s ' +
      'name, and 200 characters is a label bound applied to content. It declares ' +
      '500. ADDITIVE, INSIDE THE BASELINE, NO BUMP: every `data.schema` written ' +
      'before this release stays legal and means exactly what it meant, because ' +
      'they all declare 200 explicitly and 200 is still what 200 means. The new ' +
      'freedom is optional. Two things the inversion does NOT relax: `type: ' +
      '"string"` and `required: true` are still the host\'s and still ' +
      'unmovable, and the bound must stay below the read budget ' +
      '(`DEFAULT_BUDGET_CHARS`) — which is what turns "a title never needs ' +
      'shortening at read time" from a free consequence of 200 into a gate ' +
      'checked once at registration, statically, from the manifest. The two ' +
      'directions also do not cost the same: widening is additive and needs ' +
      'nothing, while narrowing invalidates values already on disk and must be ' +
      'carried by a `payloadUpgrades` step, which is where the type chooses ' +
      'between truncating and refusing. NOT A HOST API CHANGE, and worth saying ' +
      'because both numbers live in the same manifest: RETIRING A FIELD from a ' +
      'type is versioned by that type\'s `payloadVersion`, never by the surface ' +
      'version — `ac` dropping `text` and `description` in this same release ' +
      'moves its payload 2 → 3 and leaves `hostApiVersion` untouched.',
  },
  {
    release: '0.2.66',
    slot: 'PluginSkillContribution.contextTypes',
    kind: 'slot-added',
    summary:
      'Which context types a contextual skill is LISTED in, declared by the ' +
      'package that contributes it. Added because the host lost its own answer: ' +
      "0.2.66 retires `CONTEXT_TYPE_REGISTRY[ct].attachInternalSkills`, the last " +
      'hardcoded producer of `<available_skills>` rows, together with the ' +
      "`bundled` skill source it existed to place. With no host-side map left, " +
      'the reach of a skill can only come from the package that owns it. ' +
      'ADDITIVE, INSIDE THE BASELINE, NO BUMP: the field is optional and its ' +
      'omission means all four context types, which is exactly what every ' +
      'already-published contribution gets — no manifest changes shape and no ' +
      'package needs to do anything. Two asymmetries are deliberate and worth ' +
      'recording next to the slot. Against the subagent field of the same name, ' +
      'omission means all four here and `[\'chat\']` there, because a ' +
      'mis-declared subagent costs a turn while a mis-declared skill costs one ' +
      'line of a listing. And against every other field of the contribution, a ' +
      'bad value here is warned-and-skipped rather than thrown: it selects over ' +
      'turns instead of forming part of the skill\'s identity, so it may not ' +
      'take its envelope down with it.',
  },
  /*
   * 2.1.20 (M33 `m33load01`) — every in-baseline entry of the specification's
   * Host API changelog has its counterpart here. The four below were changes
   * the code already carried with no record; the rule is that a surface change
   * with no entry in either registry is an error whether or not it bumps.
   */
  {
    release: '0.2.29',
    slot: 'PluginManifest.onUnregister (required → optional)',
    kind: 'behaviour-changed',
    summary:
      'Unregistering a package is the HOST\'s job: `registry.unregisterPlugin(name)` ' +
      'removes its capabilities and the project context is invalidated and rebuilt. ' +
      'The hook stays only for resources the plugin opened itself in `backend.mount`, ' +
      'so it is now optional. Relaxing a required slot to an optional one is backwards ' +
      'compatible — a manifest that declares it stays valid — so it fits the current ' +
      'baseline with no bump.',
  },
  {
    release: '0.2.79',
    slot: 'MountContext.{getEntities,listEntities,searchEntities,describeTypes,resolveIdentity,getFieldContent}',
    kind: 'slot-added',
    summary:
      'The six entity operations of the M39 read core, bound through `MountContext`, ' +
      'through which an envelope reads entities of OTHER types and gets the serialized ' +
      'record rather than a raw projection row; `getFieldContent` is the sixth, the ' +
      'one that follows a `contentFields` descriptor to the value. A surface change on both sides — ' +
      '`mountBackend(ctx)` is itself versioned, so widening the context widens M13 too. ' +
      'Purely additive: nothing that existed changes signature, so no bump.',
  },
  {
    release: '0.2.80',
    slot: 'clientPluginHost.onRegistryChanged / clientPluginHost.registryVersion',
    kind: 'slot-added',
    summary:
      'A subscription to changes of the client registry and the counter of its version, ' +
      'in the browser leg of `@c4s/plugin-runtime`, beside the existing `listEntities`. ' +
      'No existing call changes: additive, inside the current baseline, no bump.',
  },
  {
    release: '2.1.12',
    slot: 'mcpTool(…, annotations?)',
    kind: 'slot-added',
    summary:
      'The facade signature of `mcpTool` gains an optional `annotations?` parameter ' +
      '(`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`, `title`) ' +
      'that the host lists beside the tool in the external `tools/list`. Optional, so ' +
      'every existing call stays valid: additive, no bump. The annotations belong to the ' +
      'facade shape, not to the vendor type, so a vendor version bump behind the facade ' +
      'still does not move the version.',
  },
  {
    release: '2.1.12',
    slot: 'FrontendModule.stateSlice / EntityContribution.frontend / sidebarTab.emptyState',
    kind: 'slot-removed',
    summary:
      'Three frontend fields of an entity type that had no effect in the host: no host ' +
      'store ever took a registered state slice; the type contribution\'s `frontend` key ' +
      'was never read — a type\'s frontend enters only through the plugin\'s own browser ' +
      'entry (`registerFrontendModule`), and a contribution still carrying the key is now ' +
      'rejected at registration; and the sidebar reads only the tab\'s icon, label and ' +
      'order. Formally a narrowing of the surface; absorbed into the current baseline ' +
      'under the same precedent as the `injection` removal and the withdrawal of ' +
      '`registerExtensionReferenceType` — none of the fields changed host behaviour and no ' +
      'external plugin is published. No bump, no `migrations[]` descriptor.',
  },
  {
    release: '2.1.12',
    slot: '@c4s/plugin-runtime: openPopover / openModal / confirmDestructive / toast',
    kind: 'slot-added',
    summary:
      'The browser leg gains the four shell window facades (M50): the very functions ' +
      'the host\'s own modules open windows and toasts with, so a plugin operates a ' +
      '`kind` instead of dispatching host events. `kind` is an open string — plugin ' +
      'kinds enter dynamically and are not checked against the host\'s kind maps. ' +
      'New names beside the existing ones, so no existing call changes: additive ' +
      'within the current baseline, no bump.',
  },
  {
    release: '2.1.21',
    slot: 'contributes.settings / PluginSettingsModule / PluginSettingField / ProjectPluginHost.listSettings()',
    kind: 'slot-removed',
    summary:
      'The plugin settings capability is retired: the envelope slot `contributes.settings`, ' +
      'its two types and the host\'s settings listing are gone, together with the ' +
      '`/_meta/plugin-settings` route. `registerPlugin` / `unregisterPlugin` hand nothing ' +
      'to any settings registry; besides entities, only commands and subagents stay active ' +
      'regardless of the project\'s entity-type whitelist. Formally breaking under rule (1), but ' +
      'with zero published plugins it is absorbed into the current baseline under rule (2): ' +
      '`HOST_API_VERSION` is unchanged and there is no `migrations[]` descriptor. A stale ' +
      '`settings` key on an old manifest is not read by anything.',
  },
  {
    release: '2.1.25',
    slot: '@c4s/plugin-runtime/ui: UI_KIT_STABLE_COMPONENTS (browser leg)',
    kind: 'slot-added',
    summary:
      'The browser leg of `/ui` exports the list of `stable` component names under ' +
      '`UI_KIT_STABLE_COMPONENTS`, the name the backend leg already carried; it is ' +
      'derived from the catalog and equal to the backend value. The `/ui` types declare ' +
      'that one constant for both legs (`UI_KIT_CATALOG` and the components for the ' +
      'browser leg only). A new name: additive within the current baseline, no bump. ' +
      'The composition of the list does not change, so the explicit rule for the ' +
      '`stable` list asks for no changelog entry.',
  },
  {
    release: '2.1.25',
    slot: '@c4s/plugin-runtime/ui: STABLE_UI_KIT_COMPONENTS (browser leg)',
    kind: 'slot-removed',
    summary:
      'The previous browser-leg name of the `stable` list is gone with no alias — ' +
      'replaced by `UI_KIT_STABLE_COMPONENTS`, the one name both `/ui` legs share. ' +
      'Formally a narrowing under rule (1); with zero published plugins it is absorbed ' +
      'into the current baseline under the precedent of the `injection` retirement: ' +
      '`HOST_API_VERSION` is unchanged and there is no `migrations[]` descriptor.',
  },
  {
    release: '2.1.26',
    slot: 'EntityModuleManifest.displayOrder (EntityContribution)',
    kind: 'slot-removed',
    summary:
      'The `displayOrder` field is gone from the type identity (`EntityModuleManifest`, ' +
      'hence `EntityContribution`). The order of the ELEMENTS entries comes only from ' +
      '`sidebarTab.order`; a type without a tab declares no order at all. The field was ' +
      'required but the host never read it for anything a user could see — the sidebar ' +
      'already sorted by `sidebarTab.order` — and a contribution still declaring it is ' +
      'now refused at registration as an unknown key. Formally a narrowing under rule (1); ' +
      'absorbed into the current baseline under the precedent of the three frontend-field ' +
      'retirement (2.1.12): `HOST_API_VERSION` is unchanged and there is no `migrations[]` ' +
      'descriptor.',
  },
  {
    release: '2.1.38',
    slot: '@c4s/plugin-runtime/ui: HOST_TOKEN_NAMES / HostTokenName (--text-sm, --text-xs, --text-2xs)',
    kind: 'slot-added',
    summary:
      'The token bridge gains three UI text sizes — `--text-sm`, `--text-xs`, `--text-2xs` — ' +
      'in `HOST_TOKEN_NAMES` and the `HostTokenName` union, so the dictionary grows from 35 ' +
      'to 38 names. They carry the `text-sm` / `text-xs` / `text-2xs` tokens of ' +
      '`c4s-paper-terra` for lists, labels and counters, not entity text styles, and like ' +
      'all typography they have one value in both theme modes. `readHostTokens()` and ' +
      '`useHostTokens()` keep their signatures; the returned record has three more keys. ' +
      'New names beside the existing ones: additive within the current baseline, ' +
      '`HOST_API_VERSION` stays `2.1.0`. The `stable` list is unchanged.',
  },
  {
    release: '2.1.40',
    slot: 'EntityRowProps.tagLookup (RowProps) + @c4s/plugin-runtime: Tag',
    kind: 'slot-added',
    summary:
      'The `renderRow` slot receives `tagLookup: ReadonlyMap<string, Tag>` — every tag of ' +
      'the project, from one host `[\'tags\']` query per list, the same map instance for ' +
      'every row — so a row draws its tag chips in the project colours without fetching ' +
      'anything itself. The root of `@c4s/plugin-runtime` exports the M18 `Tag` type ' +
      '(`slug`, `name`, `color?`, `description?`, no counts); `/ui` re-exports the same ' +
      'type. Additive under rule (2): an existing slot may ignore the new prop and the ' +
      'type is a new name beside the existing ones. `HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.41',
    slot: 'EntityRowProps.refLookup / EntityCardProps.refLookup + @c4s/plugin-runtime: useRefLookup, RefLookupEntry + data.schema ref placement',
    kind: 'slot-added',
    summary:
      '`refLookup` in `RowProps` / `CardProps`, the `useRefLookup` hook, the placement of the `ref` flag — ' +
      'additive within the current baseline. The `renderRow` and `renderCard` slots receive from the ' +
      'host a map resolving the values of `ref`-flagged fields in the new `refLookup` prop, and the ' +
      'browser leg of `@c4s/plugin-runtime` gains the `useRefLookup` hook and the `RefLookupEntry` type. ' +
      'A prop added to what the host hands a slot does not break an existing slot — the `tagLookup` ' +
      'precedent — and the hook is a new name beside the existing ones. The placement rule for the `ref` ' +
      'flag closes the domain of an existing flag without a new vocabulary entry: a flag anywhere else is a ' +
      'registration warning, so no manifest valid today is rejected. The `EntityRefValue` component is ' +
      '`experimental`, so the composition of the `stable` list does not change. The change is purely ' +
      'additive (rule (2)) and fits within the current baseline, with no bump. `HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.57',
    slot: 'EntityModuleManifest.slugCollision (EntityContribution)',
    kind: 'slot-added',
    summary:
      'The type identity gains an optional `slugCollision?: \'error\' | \'suffix\'`; omitted means ' +
      '`\'error\'`. It sets what a slug derived from `slugPattern` does on a collision: `\'error\'` ' +
      'answers `SLUG_CONFLICT`, `\'suffix\'` appends a distinguishing suffix. An explicit slug always ' +
      'answers `SLUG_CONFLICT`. An optional slot invalidates no valid manifest: additive (rule (2)), ' +
      'no bump. The host behaviour changes for a type that used to suffix on a collision, so every ' +
      'such first-party type declares `\'suffix\'` in the same round. In code the slot replaces the ' +
      'earlier `slugConflict?: \'reject\' | \'suffix\'` with no alias (ASSUMPTION:dev-0006). ' +
      '`HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.57',
    slot: 'backend.mcpServer / MountContext.registerMcpServer: PLUGIN_TOOL_CONFLICT',
    kind: 'behaviour-changed',
    summary:
      'Registering a plugin tool server refuses, at plugin load, a tool name declared twice in one ' +
      '`${type}-tools` server and a server name already registered in the pool, with the new code ' +
      '`PLUGIN_TOOL_CONFLICT` (modelled on `PLUGIN_TYPE_CONFLICT`). Before, a second server of the same ' +
      'name silently replaced the first, and a duplicate tool dropped the whole server from every turn ' +
      'with a warning. Formally a narrowing of the valid manifests under rule (1); absorbed into the ' +
      'current baseline under the precedent of the `injection` retirement — a manifest with a duplicate ' +
      'did not work anyway and no external plugin is published: `HOST_API_VERSION` is unchanged and ' +
      'there is no `migrations[]` descriptor.',
  },
  {
    release: '2.1.63',
    slot: 'EntityCardProps.onCaptionChange + @c4s/plugin-runtime: EntityOverlayProps (renderOverlay)',
    kind: 'slot-added',
    summary:
      '`onCaptionChange` in `EntityCardProps` and the name `EntityOverlayProps` — additive within the ' +
      'current baseline. The `renderCard` slot receives from the host an optional `onCaptionChange` ' +
      'callback that changes the caption of THIS reference: the host writes it into the `caption` ' +
      'attribute of the page\'s `single_element` tag, never onto the entity, and passes no callback in a ' +
      'read-only context (chat). The props shape of the `renderOverlay` slot, `{ slug, caption?, onClose }`, ' +
      'gets the name `EntityOverlayProps` and joins the versioned surface. An optional field added to the ' +
      'props the host hands a slot does not break an existing slot — the `refLookup` precedent — and naming ' +
      'a shape that was already passed changes nothing in it. The change is purely additive (rule (2)) and ' +
      'fits within the current baseline, with no bump. `HOST_API_VERSION` stays `2.1.0`.',
  },
  /*
   * 2.1.65 (M33 `m33load01`) — four changelog entries the specification moved
   * out of M13's Version surface paragraph into the Host API changelog. The
   * surfaces themselves shipped earlier; what is new is the changelog entry,
   * and "changelog and both registries describe the same set of changes" makes
   * each of them owe a record here. None bumps `HOST_API_VERSION`.
   */
  {
    release: '2.1.65',
    slot:
      '@c4s/plugin-runtime: versionService / tagsService / referencesService / releasesService ' +
      '(+ hooks, incl. useVersions, useVersionDiff, useReleases) / lineDiffHunks',
    kind: 'slot-added',
    summary:
      'Frontend data services and the line-diff util — additive within the current baseline. The browser ' +
      'leg of `@c4s/plugin-runtime` carries the frontend data services `versionService`, `tagsService`, ' +
      '`referencesService` and `releasesService` with their hooks, among them `useVersions`, ' +
      '`useVersionDiff` and `useReleases`, and the pure line-diff util `lineDiffHunks`. They enter the ' +
      'published type surface as typed signatures beside the existing names, so no existing call changes. ' +
      'Purely additive (rule (2)), no bump; `HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.65',
    slot: '@c4s/plugin-runtime: McpServerFactory / createMcpServer / mcpTool (facade signatures)',
    kind: 'slot-added',
    summary:
      'The facade type `McpServerFactory` — the return type of the `backend.mcpServer` slot — and the facade ' +
      'signatures of the `createMcpServer` / `mcpTool` builder re-exported from `@c4s/plugin-runtime` enter ' +
      'the published surface. The types belong to C4S; the vendor types of `@inharness-ai/agent-adapters` ' +
      'behind the facade do not enter it. Additive (rule (2)), no bump; `HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.65',
    slot: 'ProjectPluginHost.getEntityService(type) / EntityWriter.upsert(type, slug, input, actor, opts)',
    kind: 'slot-added',
    summary:
      'The project activation host gains the optional method `getEntityService(type)`, resolving a ' +
      'type\'s domain-method service by shape, and the versioned write gets the generic ' +
      '`upsert(type, slug, input, actor, opts)` instead of per-type methods. The withdrawn per-type ' +
      'methods were host-internal and no published plugin consumes them. Additive (rule (2)), no bump; ' +
      '`HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.65',
    slot: 'PluginSubagentContribution.maxTurns (omitted → host default; excess clamped)',
    kind: 'behaviour-changed',
    summary:
      'An omitted `maxTurns` in a subagent contribution means the host\'s default turn budget, and an ' +
      'excess is clamped to the ceiling instead of rejected. The shape of the field does not change — it ' +
      'was optional and stays optional — only what the host does with its absence. Within the current ' +
      'baseline, no bump; `HOST_API_VERSION` stays `2.1.0`.',
  },
  /*
   * 2.1.78 (M33 changelog) — the two entries new in content: `sxzegart` (the
   * operation class of a plugin tool, M44's profile gate) and `qgwtavuv` (the
   * refusal of a duplicate type in the base). Both fit the current baseline.
   */
  {
    release: '2.1.78',
    slot: 'mcpTool(…, annotations?, operationClass?) / McpToolOperationClass',
    kind: 'slot-added',
    summary:
      '(`sxzegart`) The facade builder `mcpTool` gains a sixth, optional, C4S-owned parameter ' +
      '`operationClass?: McpToolOperationClass` (`\'read\' | \'write\'`) after `annotations?`. It declares ' +
      'the class of the tool\'s operation, which the context-type profile gate reads for a plugin server\'s ' +
      'tool: honoured for a base-layer envelope, ignored (`write`) for a project-local overlay, `write` when ' +
      'absent. `annotations` — `readOnlyHint` included — are never an input of the gate. Every existing ' +
      'call stays valid: additive (rule (2)), no bump and no `migrations[]` descriptor. ' +
      // 2.1.79 — the entry now also records the narrowing (the effect on plugin authors).
      'Effect on plugin authors: the rule covers every server registered while an envelope mounts, not only ' +
      'the `${type}-tools` server — a server registered under its own name through the `registerMcpServer` ' +
      'escape hatch is a plugin server too, so without an `operationClass: \'read\'` declaration from a ' +
      'base-layer envelope its tools are unavailable in read-only profiles. Nothing changes for the tools of ' +
      'external plugins\' `${type}-tools` servers against the state before the entry. Narrowing availability ' +
      'does not change the shape of the surface, and in the stabilisation phase there are no published ' +
      'plugins it could break, so this part also fits the current baseline. `HOST_API_VERSION` stays `2.1.0`.',
  },
  {
    release: '2.1.78',
    slot: 'registerPlugin / contributes.entities: PLUGIN_TYPE_CONFLICT in the base',
    kind: 'behaviour-changed',
    summary:
      // 2.1.79 — the entry states the contract, not a departure from a former last-wins.
      '(`qgwtavuv`) The Host API contract applies to the base the same type-collision rule that holds inside ' +
      'the overlay: of two base packages contributing the same entity `type`, the second in load order is ' +
      'refused with a hard `PLUGIN_TYPE_CONFLICT`, and the type stays with the module registered first. ' +
      'Because built-in envelopes are discovered first, the refusal goes to an external package contributing ' +
      'a built-in envelope\'s type; only a project-local overlay may shadow a base type. The refusal formally ' +
      'narrows the set of valid base manifests and falls under rule (1); the qualification is settled by the ' +
      'precedent of the `injection` retirement and by parity with the refusal of a duplicate tool ' +
      '(`PLUGIN_TOOL_CONFLICT`), and the base of published external plugins is zero. The change fits the ' +
      'current baseline: no bump and no `migrations[]` descriptor; `HOST_API_VERSION` stays `2.1.0`.',
  },
];

/**
 * The composition of `UI_KIT_STABLE_COMPONENTS` when the 2.0.0 major was cut. The
 * four Core components have been `stable` since the catalog was introduced (M34,
 * 0.1.80) — before the 1 → 2 crossing — and no promotion or demotion has been
 * recorded since.
 */
const UI_KIT_STABLE_AT_2_0_0 = ['EntityListHeader', 'DetailPanelShell', 'FieldRow', 'FieldGrid'] as const;

/** One entry of the Host API release registry — a value `HOST_API_VERSION` has held. */
export interface HostApiRelease {
  /** The `HOST_API_VERSION` value this release set. */
  version: string;
  /** `major` crosses a boundary and carries `migrations[]`; `minor` never cuts a package off. */
  kind: 'major' | 'minor';
  title: string;
  /** Major only — the descriptors of the crossing into this major. */
  migrations?: readonly HostApiMigration[];
  /** Minor only — the changes the bump carried. */
  changes?: HostApiMinorRelease['changes'];
  /**
   * Major only — the full `stable` UI-kit composition at this release; later
   * entries record changes to it as {@link UiKitStableDelta}s.
   */
  uiKitStable?: readonly string[];
  /** Minor only — a change to the `stable` UI-kit composition this bump carried. */
  uiKitStableDelta?: UiKitStableDelta;
  /**
   * 2.1.88 (M13 `irsmg4jn`) — the `ContextType` value set THIS version
   * announces. A plugin's contribution scope (`contextTypes` of its skills and
   * subagents) is a subset of the set of the version it declared, and a skill
   * that omits the field gets that set, frozen there: a value a later release
   * adds is not in it. Not the list of a project's context-type registry rows.
   */
  contextTypes: readonly string[];
}

/** One MINOR bump of `HOST_API_VERSION` — additive or harmless within the major. */
export interface HostApiMinorRelease {
  /** The `HOST_API_VERSION` value the bump set, e.g. "2.1.0". */
  version: string;
  title: string;
  changes: ReadonlyArray<{ slot: string; kind: 'slot-added' | 'slot-removed'; summary: string }>;
  /**
   * The `ContextType` set this bump announces, when it changes it; omitted, the
   * bump announces the same set as the release before it.
   */
  contextTypes?: readonly string[];
}

/**
 * The `ContextType` set announced at 2.0.0, the first real major — the four
 * turn kinds the host has had since the field was introduced (0.2.66). It held
 * through 2.2.0; 2.3.0 adds `code_reader` and `codebase_chat` and drops `brief`;
 * 2.4.0, 2.5.0 and 2.6.0 keep the 2.3.0 set.
 * Typed as plain strings: `brief` is no longer a value of the running
 * `ContextType` union (`manifest.ts`), yet it stays in the sets of the older versions.
 */
const CONTEXT_TYPES_AT_2_0_0: readonly string[] = ['chat', 'brief', 'patch', 'ask'];

/**
 * Minor bumps of the Host API, newest last. A minor never cuts a package off:
 * the gate is a full semver range match, and a first-party `^2.0.0` accepts
 * every `2.x` — so these carry no `migrations[]` descriptor.
 */
export const HOST_API_MINOR_RELEASES: readonly HostApiMinorRelease[] = [
  {
    version: '2.1.0',
    title: 'XML markup registry (M51), the first minor bump',
    // 2.1.57 (M51 `klprfawm`) — one item. The optional `form` of the XML tag
    // registration shape is not here: that shape is an internal host contract,
    // outside the versioned surface. The bump was allowed, not required.
    changes: [
      {
        slot: '@c4s/plugin-runtime registerExtensionReferenceType',
        kind: 'slot-removed',
        summary:
          'Removed from the runtime surface: a loaded plugin contributes no tag NAME, so ' +
          'there is nothing to call it with. No first-party package imported it and no ' +
          'external plugin is published, so it needs neither a major nor a `migrations[]` ' +
          'descriptor: rule (2) fits it in the baseline, and the minor bump was allowed, not required.',
      },
    ],
  },
  /*
   * 2.1.84 (M33) — the end of the stabilisation phase. The bump makes REQUIRABLE
   * what was added inside the baseline after 2.1.0: hosts before it report
   * `2.1.0` whether or not they carry these members, so a plugin needing one
   * declares `^2.2.0` and is skipped there — a false refusal accepted as safe,
   * since released versions cannot be fixed. Every in-baseline entry of
   * {@link HOST_API_UNVERSIONED_CHANGES} logged after 2.1.0 is guaranteed by
   * this release; the two below are the members it names.
   */
  {
    version: '2.2.0',
    title: 'End of the stabilisation phase — post-2.1.0 surface members become requirable',
    changes: [
      {
        slot: 'EntityRowProps.refLookup / EntityCardProps.refLookup + @c4s/plugin-runtime: useRefLookup, RefLookupEntry',
        kind: 'slot-added',
        summary:
          'Shipped in 2.1.41 inside the baseline (see the unversioned entry); guaranteed from 2.2.0, so a ' +
          'plugin reading `refLookup` or calling `useRefLookup` declares `^2.2.0`.',
      },
      {
        slot: 'mcpTool(…, annotations?, operationClass?) / McpToolOperationClass',
        kind: 'slot-added',
        summary:
          'Shipped in 2.1.78 inside the baseline (see the unversioned entry); guaranteed from 2.2.0, so a ' +
          'plugin whose read tools rely on `operationClass: \'read\'` to pass the profile gate declares `^2.2.0`.',
      },
    ],
  },
  /*
   * 2.1.89 (M33 `tdap83ol`) — originally one item: `code_reader` joins the
   * `ContextType` set (brought by the code root module, M62). A new value in the
   * set a plugin may name in `contextTypes` is additive, so rule (2) bumps the
   * minor. The set per version below is what the loader reads the declared
   * version's set from: a `^2.2.0` skill omitting `contextTypes` keeps the 2.2.0
   * set on a 2.3.0 host.
   *
   * 2.1.151 (M33 `rr72s1tg`) — inside the baseline, the 2.3.0 set gains
   * `codebase_chat` (M74) and loses `brief`; `code_reader` becomes the light
   * value of workflow nodes. Recorded in `HOST_API_UNVERSIONED_CHANGES`.
   *
   * 2.1.176 (M33 `adfgortd`) — inside the baseline, `ask` of the 2.3.0 set is
   * renamed `pages_reader` without an alias. Recorded in `HOST_API_UNVERSIONED_CHANGES`.
   */
  {
    version: '2.3.0',
    title: '`code_reader` and `codebase_chat` in `ContextType`',
    changes: [
      {
        slot: 'ContextType: code_reader, codebase_chat',
        kind: 'slot-added',
        summary:
          'The `ContextType` set is `chat`, `patch`, `pages_reader`, `code_reader`, `codebase_chat` (no `brief`). A plugin ' +
          'whose `hostApiVersion` lower bound is at least 2.3.0 may name `code_reader` and `codebase_chat` in ' +
          '`contextTypes`; below it those values are outside the declared set and the entry is skipped with a ' +
          'warning, and a skill omitting `contextTypes` does not reach them. A plugin with a lower bound of at ' +
          'least 2.3.0 naming `brief` has the entry skipped with a warning.',
      },
    ],
    contextTypes: ['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat'],
  },
  /*
   * 2.2.26 (M33 `3wlhpmel`) — one item: the `stable` catalogue component
   * `FieldRow` gains the optional prop `layout` with a default. A new optional
   * prop changes no existing call, so it is additive and rule (2) bumps the
   * minor. The `ContextType` set is unchanged from 2.3.0, so the entry
   * announces none and inherits that set.
   */
  {
    version: '2.4.0',
    title: '`FieldRow.layout` in the UI catalogue',
    changes: [
      {
        slot: '@c4s/plugin-runtime/ui FieldRowProps.layout',
        kind: 'slot-added',
        summary:
          "`FieldRow` gains the optional prop `layout?: 'inline' | 'stacked'` (default `'inline'`). A plugin " +
          'whose `hostApiVersion` lower bound is at least 2.4.0 may pass `layout`. Caret ranges `^2.0.0` to ' +
          '`^2.3.0` still load; tilde and exact `2.3.x` ranges are skipped with `PLUGIN_HOST_API_MISMATCH`.',
      },
    ],
  },
  /*
   * 2.2.33 (M33 `zzyzt6zn`) — one item: the named-validator registry behind the
   * field constraint `kind` gains `kebab-slug` and `pascal-case`. A registry
   * entry is a surface member (M13 `m18788k3`) and a new name is additive, so
   * rule (2) bumps the minor. The `ContextType` set is unchanged from 2.4.0, so
   * the entry announces none and inherits that set. The tool-class change made
   * inside the 2.4.0 baseline (M33 `9uq3kui1`) is guaranteed by this release
   * through its "within the current baseline" clause and stays in
   * `HOST_API_UNVERSIONED_CHANGES` — it is deliberately not listed here.
   */
  {
    version: '2.5.0',
    title: '`kebab-slug` and `pascal-case` in the `kind` registry',
    changes: [
      {
        slot: 'data field constraint kind: kebab-slug, pascal-case (named-validator registry)',
        kind: 'slot-added',
        summary:
          "The named-validator registry gains `kebab-slug` and `pascal-case`. A plugin whose `hostApiVersion` " +
          "lower bound is at least 2.5.0 may declare `kind: 'kebab-slug'` or `kind: 'pascal-case'` on a text " +
          'field; a plugin declaring either with a lower bound below 2.5.0 registers on a 2.5.0 host but is ' +
          'rejected at registration on an older one, so it declares `^2.5.0`. Caret ranges `^2.0.0` to ' +
          '`^2.4.0` still load; tilde and exact `2.4.x` ranges are skipped with `PLUGIN_HOST_API_MISMATCH`.',
      },
    ],
  },
  /*
   * 2.2.41 (M33 `0fpbj1cl`) — one item: `startSeededThread` of the browser leg
   * `@c4s/plugin-runtime` accepts an optional plan-mode start state for the
   * first turn (M53 `m05seedthr`). The action's signature is a surface member
   * (M53 `1kbdqsh4`) and a new optional parameter is additive, so rule (2)
   * bumps the minor. The `ContextType` set is unchanged from 2.5.0, so the
   * entry announces none and inherits that set.
   */
  {
    version: '2.6.0',
    title: 'Optional plan-mode start state of `startSeededThread`',
    changes: [
      {
        slot: '@c4s/plugin-runtime startSeededThread(prompt, { planMode? })',
        kind: 'slot-added',
        summary:
          '`startSeededThread` gains the optional option `planMode?: boolean`: the first turn of the seeded ' +
          'thread is sent with that plan-mode state; omitted, it inherits the current popover choice as before. ' +
          'A plugin whose `hostApiVersion` lower bound is at least 2.6.0 may pass `planMode` and is guaranteed ' +
          'the first turn runs with it; with a lower bound below 2.6.0 the parameter is not guaranteed to work, ' +
          'so a plugin that needs it declares `^2.6.0`. Caret ranges `^2.0.0` to `^2.5.0` still load; tilde ' +
          'and exact `2.5.x` ranges are skipped with `PLUGIN_HOST_API_MISMATCH`.',
      },
    ],
  },
];

/**
 * 2.1.20 (M33 `m33load01`) — the Host API release registry: one entry per
 * versioned entry of the specification's Host API changelog, oldest first. Its
 * last entry is the running {@link HOST_API_VERSION}. Changes made inside the
 * current baseline are not releases and live in {@link HOST_API_UNVERSIONED_CHANGES};
 * together the two registries describe the same set of changes as the changelog.
 */
export const HOST_API_RELEASES: readonly HostApiRelease[] = [
  {
    version: '2.0.0',
    kind: 'major',
    title: 'The envelope declares its data structure — the first real major',
    migrations: HOST_API_CHANGELOG.filter((m) => m.toMajor === 2),
    uiKitStable: UI_KIT_STABLE_AT_2_0_0,
    contextTypes: CONTEXT_TYPES_AT_2_0_0,
  },
  ...withInheritedContextTypes(HOST_API_MINOR_RELEASES, CONTEXT_TYPES_AT_2_0_0),
];

/** Lower the minor bumps to releases, each inheriting the `ContextType` set of the one before unless it announces its own. */
function withInheritedContextTypes(
  minors: readonly HostApiMinorRelease[],
  base: readonly string[],
): HostApiRelease[] {
  let current: readonly string[] = base;
  return minors.map((r): HostApiRelease => {
    current = r.contextTypes ?? current;
    return { version: r.version, kind: 'minor', title: r.title, changes: r.changes, contextTypes: current };
  });
}

/**
 * The `ContextType` set the running {@link HOST_API_VERSION} announces, as the
 * release registry records it. A test holds it equal to
 * `HOST_API_CONTEXT_TYPES` (`manifest.ts`), so the value union and the registry cannot drift.
 */
export function recordedRunningContextTypes(): readonly string[] {
  return HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.contextTypes;
}

/**
 * The `stable` UI-kit composition the two registries record: the composition at
 * the last major, folded with every recorded promotion and demotion after it. A
 * test holds it equal to `UI_KIT_STABLE_COMPONENTS`, so changing that list
 * without a registry entry fails — the explicit `stable`-list rule of M33.
 */
export function recordedUiKitStableComponents(): string[] {
  const majors = HOST_API_RELEASES.filter((r) => r.kind === 'major');
  const base = majors[majors.length - 1];
  const set = new Set<string>(base?.uiKitStable ?? []);
  const apply = (delta: UiKitStableDelta | undefined): void => {
    for (const name of delta?.promoted ?? []) set.add(name);
    for (const name of delta?.demoted ?? []) set.delete(name);
  };
  for (const r of HOST_API_RELEASES.slice(base ? HOST_API_RELEASES.indexOf(base) + 1 : 0)) apply(r.uiKitStableDelta);
  for (const change of HOST_API_UNVERSIONED_CHANGES) apply(change.uiKitStable);
  return [...set];
}

/** First numeric component of a semver RANGE (e.g. "^1.4.0" → 1, ">=2.5.0" → 2). */
export function rangeMajor(range: string): number | null {
  const m = /(\d+)/.exec(range);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** Changelog entries spanning the majors between (inclusive of the boundary crossings). */
export function migrationsBetween(fromMajor: number, toMajor: number): HostApiMigration[] {
  const [lo, hi] = fromMajor <= toMajor ? [fromMajor, toMajor] : [toMajor, fromMajor];
  return HOST_API_CHANGELOG.filter((m) => m.fromMajor >= lo && m.toMajor <= hi);
}

/**
 * Build the migration info for a plugin whose `hostApiVersion` RANGE targets a
 * different major than the running host. Returns `null` when the majors match
 * (no migration needed) or the range major is unparseable.
 */
export function buildMigrationInfo(pluginRange: string): PluginMigrationInfo | null {
  const pluginMajor = rangeMajor(pluginRange);
  const hostMajor = parseMajor(HOST_API_VERSION);
  if (pluginMajor == null || hostMajor == null || pluginMajor === hostMajor) return null;
  const migrations = migrationsBetween(pluginMajor, hostMajor);
  return {
    targetHostApiVersion: HOST_API_VERSION,
    migrations,
    /**
     * No shim without descriptors, and two kinds can never be shimmed:
     * `slot-required` (the author must implement it) and `slot-removed` (there
     * is nothing left to forward to). Shimming 2.0.0's removals would mean
     * inferring a logical schema from hand-written DDL — the exact inference the
     * release exists to stop making. Empty changelog ⇒ false.
     */
    shimAvailable:
      migrations.length > 0 &&
      migrations.every((m) => m.kind !== 'slot-required' && m.kind !== 'slot-removed'),
  };
}
