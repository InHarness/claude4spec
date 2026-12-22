/**
 * EntityModule manifest types shared between server and client.
 *
 * Server-only slots (serializer, services, mcpServer, routes, systemPrompt)
 * live in src/server/core/plugin-host/types.ts. Client-only slots (React
 * components, RouteTreeFragment, editor extensions) live in
 * src/client/core/plugin-host/types.ts. The split prevents bundlers from
 * pulling better-sqlite3/express into the client bundle.
 */

import type { DefaultPredicate, DataDeclaration } from './data-schema.js';
import type { SlugPattern } from './slug-pattern.js';

/**
 * ## No teardown hook — and why a plugin with native handles must clean up itself
 *
 * This contract has no counterpart to registration: nothing here is called when
 * a ProjectContext is disposed, and nothing can be. Node's ESM registry caches
 * modules by URL and exposes no API to unload one, so a manifest, once
 * imported, stays imported for the life of the process.
 *
 * What that buys and what it costs:
 *
 * - **Isolation between projects** rests entirely on the import URL carrying the
 *   project's path — two projects load two module instances because they load
 *   two URLs, not because anything separates them afterwards.
 * - **Freshness** rests on the content-hash cache-bust (`plugin-host/cache-bust.ts`):
 *   an edited file is a new URL, hence a new instance.
 * - **A context REBUILD is neither.** Same path, same content, same URL — so the
 *   rebuilt context re-imports the *same object*. `dispose()` drops the host's
 *   references (the parity move to `clearMcpFactories`), but the module itself
 *   is still in Node's cache with whatever state it accumulated.
 *
 * The consequence for plugin authors is a single rule: a **stateless manifest is
 * safe**, and a plugin that opens **native handles** — file descriptors, sockets
 * or database connections, worker threads, watchers — owns closing them itself,
 * because no host callback will ever ask it to. Prefer opening such a resource
 * lazily, per call, and releasing it in the same call. This is a documented
 * boundary, not a defect to code around; a plugin that genuinely needs
 * process-lifetime native resources is the signal to add a teardown slot here,
 * not a reason to assume one exists.
 */
export interface EntityModuleManifest {
  /** Stable type discriminator, kebab-case. 1:1 with XML tag attribute. */
  type: string;

  /**
   * Host API 2.0.0 — the LOGICAL SCHEMA. Required.
   *
   * The host derives from it: the SQLite projection (`src/server/db/projection.ts`),
   * the composition descriptor, the searchable paths, and — in later tiers — the
   * CRUD input schemas and snapshot/restore. See `./data-schema.ts`.
   */
  data: DataDeclaration;

  /**
   * Host API 2.0.0 — how a slug is derived at CREATE, as data rather than as a
   * function. Replaces `slugFrom`. See `./slug-pattern.ts`.
   */
  slugPattern: SlugPattern;

  /**
   * What a CREATE does when the slug DERIVED from `slugPattern` is taken: `'error'`
   * answers `SLUG_CONFLICT`, `'suffix'` appends a disambiguating `-2`, `-3`.
   * Omitted means `'error'`. An EXPLICIT slug is outside this declaration: its
   * collision is always `SLUG_CONFLICT` (M13 `x2nr826t`).
   *
   * 2.1.57 (M13 `z7l89jhf`) — the identity slot the specification names
   * `slugCollision`; it replaces `slugConflict` (`'reject' | 'suffix'`), with
   * no alias: a manifest still carrying the old key is refused as an unknown key.
   * ASSUMPTION:dev-0006 slugCollision replaces slugConflict ('reject' → 'error') with no alias.
   *
   * The two answers are both correct, for different KINDS of slug source, and
   * the six built-ins were split on it exactly that way: `ac` (slugified from
   * free-form `text`) and `diagram` (from an optional `caption`) suffixed —
   * `-2`, `-3` — because two acceptance criteria that happen to start the same
   * way are two different criteria. The other four derive their slug from an
   * IDENTITY (`dto`/`ui-view`/`design-system` from `name`, `endpoint` from
   * method + path) and threw `SLUG_CONFLICT`, because a second `GET /api/users`
   * is not a second endpoint, it is the same one documented twice.
   *
   * Tier E generalized the suffix to everything, on the strength of `ac`'s
   * comment. That silently turned "you already have this" into a duplicate the
   * author will edit while every `<single_element slug="…"/>` keeps resolving to
   * the stale original. `'error'` is the default because it is what five of the
   * six did and because the failure is loud rather than silent; a type whose
   * slug is prose says so.
   */
  slugCollision?: 'error' | 'suffix';

  /**
   * Host API 2.0.0 — version of the PAYLOAD shape, a positive integer.
   *
   * Distinct from the serializer's old `version: string`, which was semver, was
   * never enforced, and described the serializer rather than the data. This one
   * is the index into `payloadUpgrades` (tier B) and is what gets stamped into
   * `entity_version.serializer_version` at capture.
   */
  payloadVersion: number;



  /** Singular human label, e.g. "Endpoint". */
  label: string;

  /** Plural human label, e.g. "Endpoints" — used in sidebar tabs and prose. */
  labelPlural: string;

  // 2.1.26 — the identity carries NO ordering field. `displayOrder` is retired:
  // the DEFAULT order of ELEMENTS entries is the frontend's `sidebarTab.order`
  // (2.1.50: the team's `elementsMenu` layout goes over it), and a type without
  // a sidebar tab declares no order.

  /**
   * Derive a slug from a CreateInput payload.
   *
   * @deprecated Removed in Host API 2.0.0 — see {@link EntityModuleManifest.slugPattern}.
   * A function could read the database, call a service or answer differently on
   * a second call, which made slug derivation the one part of a type's identity
   * the host could neither inspect nor reproduce. The slot is gone; a manifest
   * still declaring it is rejected at registration with a migration descriptor.
   */
  slugFrom?: never;

  /**
   * URL prefix for the plugin's REST routes and client navigation, e.g.
   * "/endpoints" or "/database-tables". Used by both server `mount*Routes`
   * helpers and client `openEntityRoute()` to avoid hardcoded paths in
   * cross-cutting code.
   */
  pathPrefix: string;

  /**
   * 0.2.2 — entity types that must be restored/indexed BEFORE this one, declared
   * by the module that knows the dependency rather than inferred by the host.
   *
   * Restore and index order used to be two hardcoded, silently divergent arrays
   * (`release.ts` listed four types and omitted `ac`/`design-system`/`diagram`;
   * `entity-indexer.ts` listed all seven in a different order). Both now consume
   * `topoSortModules()` over this hint, so "DTO before Endpoint" is the RESULT of
   * `endpoint` declaring `dependsOn: ['dto']` — not host knowledge about a
   * specific pair. A type contributed by a plugin can therefore express an
   * ordering constraint the host has never heard of.
   *
   * Unknown or inactive types in the list are ignored (a soft hint, not a
   * referential-integrity constraint): deactivating `design-system` must not
   * strand `ui-view`.
   */
  dependsOn?: string[];
}

/**
 * SystemPromptContribution — slot consumed by buildSystemPrompt (M05).
 * Server-only at runtime, but the shape is shared so plugins can declare it
 * uniformly. Plugins set this as part of their backend manifest.
 *
 * The slot's name is broader than every field's audience: `defaultPredicate`
 * lives here but the prompt no longer reads it (0.2.92).
 */
export interface SystemPromptContribution {
  /** Plural noun for role description, e.g. "Endpoints". */
  roleNoun: string;

  /**
   * Host API 2.0.0 — a DECLARATIVE count filter, replacing `countStat`.
   *
   * `countStat.sqlQuery` was deprecated-and-ignored in 0.2.4 (the last place a
   * module handed the host raw SQL) and is removed here. Ignoring it cost `ac`
   * its `status = 'active'` filter, which is what this restores — as data the
   * host evaluates, over the type's own fields, with no SQL crossing the
   * manifest boundary.
   *
   * Its count consumer is the entity counter — the sidebar aggregate
   * (`GET /entities/counts`) and the agent's `list_entities({ mode: 'count' })`,
   * both through `RawEntityReader.count`, so the number the agent sees and the
   * number the user sees cannot diverge. The system prompt carries no counts
   * (0.2.92). Absent or empty means count everything. The label is
   * `labelPlural`, never a description of the filter (no "AC (active)").
   */
  defaultPredicate?: DefaultPredicate;

  /**
   * MCP tools listing line for this type's CUSTOM server, e.g.
   * "endpoint-tools: link_dto, unlink_dto". Optional since M13 — CRUD tools
   * live on the generic `entity-tools` server (composed by the host, not
   * per-type); a type contributes no line here unless it also registers a
   * custom `${type}-tools` server for non-CRUD tools.
   *
   * 0.2.50 — this slot NO LONGER feeds the prompt's `<tooling>` block. That
   * block is now derived from the servers actually mounted for the turn (their
   * `McpServerFactory.tools`, after the gate of the value row's cells and the
   * turn modifiers, M44), so a
   * hand-written line here can no longer make the prompt advertise a tool that
   * is absent, or stay silent about one that is present. The field remains
   * because the rest of the host reads it as a DECLARATION of the type's custom
   * operations — `serialization-engine`, `composition-validation`,
   * `data-schema-validation` (as an "is this operation known" check), the
   * discovery meta surface, and the `spec-explore` subagent's tool allow-list.
   * Keep it accurate; it is a manifest fact, no longer prompt copy.
   */
  mcpToolsLine?: string;

  /**
   * Optional domain-specific paragraph injected after the core narrative — one
   * `<entity type="…">` row in the prompt's `<entities>` block.
   *
   * 0.2.50 — the budget is stated by SUBJECT rather than by length, because the
   * old wording ("what the entity IS") invited exactly what had to be cut. What
   * belongs here is a RULE FOR USING THE TYPE THAT `describe_entity_type` DOES
   * NOT RETURN. That tool answers every question about shape — field names,
   * types, enums, required-ness, `constraints` (including named validators with
   * their own prose), `contentFields`, `selectableFields`, `searchableFields` —
   * and answers it DERIVED from the declared data schema, so it cannot drift
   * from what the host enforces, while a paragraph here can and did.
   *
   * So: no field lists, no enum values, no "read X with tool Y" (that is
   * `contentFields`), no embed grammar (that is `<entity_embeds>`), and no
   * implementation detail (storage layout, migrations, validation mechanics).
   * What is left is worth the tokens: when to reach for the type, the
   * conventions no validator enforces, and the refusals an agent would
   * otherwise read as a bug. 2-3 sentences.
   *
   * Note this text is ALSO the type's `description` in `c4s catalog` output
   * (`serialization-engine`), so it is read outside the prompt too.
   */
  narrativeBlock?: string;

  /**
   * 0.2.50 — full XML blocks this type contributes to the prompt's writing-
   * conventions layer, emitted in `listEntities()` order and ONLY while the type
   * is active.
   *
   * `narrativeBlock` answers "what is this entity" in two or three sentences,
   * inside the shared `<entities>` block. This slot is for the other thing a
   * type sometimes owns: a whole convention the agent must follow when writing
   * about it — the referencing grammar of `diagram`, say — which used to be
   * hardcoded in the core prompt builder and emitted even when the type was not
   * mounted. A block belongs to the type that owns the convention, and travels
   * with it.
   *
   * `name` is the XML tag name (used for ordering assertions and diagnostics);
   * `body` is the complete block including its opening and closing tags.
   */
  promptBlocks?: readonly { name: string; body: string }[];
}

/**
 * 2.2.26 (M13 `5brtfqmb`, `m13actv0`) — the per-project partition of plugins
 * and entity types, returned by `ProjectPluginHost.partition()` and by
 * GET /api/_meta/entities. Replaces the type-whitelist `PluginActivationState`.
 *
 * - `plugins.active`: in the effective pool, not on the plugin blacklist, passed
 *   the project type's activation filter — in deterministic (name) order.
 * - `plugins.disabled`: pool plugins named on the blacklist, inactive
 *   whatever the filter says.
 * - `plugins.filtered`: rejected by the type filter, with the predicate's reason.
 * - `plugins.unknown`: blacklist names outside the effective pool,
 *   with their axis-B status, or `unknown` when the workspace does not know them.
 * - `types.active`: types contributed by an active plugin (empty in a project
 *   without the `entities` capability); `types.inactive`: every other type of
 *   the effective pool.
 */
export interface PluginPartition {
  plugins: {
    active: string[];
    disabled: string[];
    filtered: { name: string; reason: string }[];
    unknown: { name: string; status: PluginUnknownStatus }[];
  };
  types: { active: string[]; inactive: string[] };
}

/**
 * 2.2.26 (DTO `entity-partition-response`) — the 200 body of the per-project
 * diagnostic route GET /api/_meta/entities: exactly the project's
 * `PluginPartition` (`ProjectPluginHost.partition()`). Two keys, `plugins`
 * `{ active, disabled, filtered, unknown }` and `types` `{ active, inactive }`,
 * every field required; no top-level `active`/`inactive`/`unknown`, no counts,
 * no schemas (those are `/_meta/types`).
 */
export type EntityPartitionResponse = PluginPartition;

/** Axis-B status of a plugin-blacklist name outside the effective pool. */
export type PluginUnknownStatus = 'skipped' | 'incompatible' | 'failed' | 'untrusted' | 'unknown';
