/**
 * Server-side plugin manifest. Extends the shared EntityModuleManifest with
 * server-only slots (serializer, services, mcpServer, routes, systemPrompt).
 *
 * `serializer` and `systemPrompt` are required; backend slots
 * (services, mcpServer, routes) are optional and filled per
 * entity in their vertical slice plugin.ts.
 */

import type { Router } from 'express';
import type { ZodRawShape } from 'zod';
import type { McpServerFactory, McpToolDeclaration } from '../../../shared/plugin-host/mcp.js';
import type {
  EntityModuleManifest,
  PluginPartition,
  SystemPromptContribution,
} from '../../../shared/plugin-host/types.js';
import type { ProjectTypeEntry } from '../../project-types/registry.js';
import type { ChangedBy } from '../../../shared/entities.js';
import type { ScopedPluginSkill } from './contribution-scope.js';
import type { PluginLoadRecord } from './loader.js';
import type { ToolRegistrationWarning } from './ref-warnings.js';
import type { Root } from '../../../shared/types.js';
import type {
  DescribeTypesInput,
  DescribeTypesResult,
  DiscoveryCore,
  GetEntitiesInput,
  GetEntitiesResult,
  GetFieldContentInput,
  GetFieldContentResult,
  ListEntitiesInput,
  ListEntitiesResult,
  ResolveIdentityInput,
  ResolveIdentityResult,
  SearchEntitiesInput,
  SearchEntitiesResult,
} from '../../discovery/types.js';
import type { AgentTurnScope } from '../../services/agent-execution-scope.js';
import type { UpsertResult } from '../../serialization/writer.js';
import type { SystemStamp } from '../../serialization/system-fields.js';
import type {
  PluginCommandContribution,
  PluginSubagentContribution,
  PluginManifest,
  PluginSkillContribution,
  WritingStyleContribution,
} from '../../../shared/plugin-host/manifest.js';
import type {
  EntityDiff,
  RestoreContext,
  RestoreResult,
  SerializationContribution,
  SnapshotData,
} from '../../serialization/types.js';
import type { RawEntityReader } from '../../discovery/raw-entity-reader.js';
import type { TagsService } from '../../services/tags.js';
import type { VersionService } from '../../services/versions.js';
import type { ReferencesService } from '../../services/references.js';
import type { WsEmitter } from '../../ws/project-emitter.js';
import type { EntityStore } from '../../services/entity-store.js';

/**
 * 0.2.2 — write-path options a service's restore/write facade accepts.
 *   - `capture`   gates the `entity_version` capture inside the mutation
 *                 (false on the index-rebuild path, true on a real restore).
 *   - `writeFile` gates re-persisting the entity's JSON file (always false on
 *                 both restore paths — the caller owns the file write).
 *   - `stamp`     (0.2.4) carries the entity file's `createdAt`/`updatedAt` so
 *                 the service writes them into its columns VERBATIM instead of
 *                 minting `datetime('now')`. Optional: a user mutation has no
 *                 file behind it yet and lets the service mint one.
 */
export interface WriteOpts {
  capture: boolean;
  writeFile: boolean;
  stamp?: SystemStamp;
}

/**
 * What `getEntityService(type)` hands back — 2.0.0 tier K: `unknown`.
 *
 * It used to be `Partial<EntityCrudService> & Partial<UpsertCapable>`: two
 * disjoint surfaces (the agent-facing CRUD one and the rich restore/write
 * facade) that callers narrowed by probing for the method they wanted. Both are
 * gone. CRUD is generated from `data.schema`, and the restore/write path goes
 * through `upsertProjectionRow` for every type — so the `?.upsert` probing that
 * type invited is exactly what tier K removed, and leaving the shape behind
 * would invite writing it again.
 *
 * What a type may still register here is a DOMAIN HELPER the host cannot derive
 * and does not understand (`ac`'s LLM audit is the only in-repo example, and it
 * is reached by its own MCP server, not through this lookup). `unknown` says
 * that: whoever registered it is the only code that knows what it is.
 */
export type EntityServiceLike = unknown;

/**
 * 2.0.0 (A.8) — the write door handed to a plugin's `mount`, bound to this
 * project's deps.
 *
 * A FACADE, not the host's `GenericCrudDeps` bag: a plugin cannot import
 * `genericCreate`/`genericUpdate` (they are host internals, and the published
 * `MountContext` types every host handle as `any` precisely so the contract
 * carries no host imports), so handing over the deps object would give it
 * something it has no way to call. These methods are the whole of what a
 * declarative type's write path is, and the first three are the SAME ones
 * `/api/{type}s` goes through — including validation, slug rules,
 * `entity_version` capture and the entity-file write.
 *
 * The two keyed operations share the capture and the file write but NOT the
 * REST half: no generated route reaches them (the M39 collection routes are
 * read-only by design), so they also do not run the generated create/update
 * schema. Their validation is the write path's own — the entry list, the
 * coordinates, the extents, the declared enums — and it rejects rather than
 * warns: a partial write is rolled back whole.
 *
 * `type` is a parameter rather than bound because a plugin legitimately writes
 * types other than its own (`endpoint` reads `dto` to validate a link).
 *
 * ASYNC, and not merely as a convenience: `update` propagates a rename to every
 * referencing entity and page, which is I/O. A synchronous facade could only
 * have skipped that step — which is exactly what the first version did.
 *
 * The last two exist because whole-entity verbs cannot express a KEYED
 * collection's write. `update` reconciles a supplied keyed collection
 * REPLACE-ALL, so changing one cell means resending the entire grid — which
 * defeats windowing, and makes two writers to disjoint cells overwrite each
 * other. `writeCollectionWindow` merges instead: only the keys named are
 * touched. Both go through the same domain write-path as the verbs above, so a
 * cell write stamps the parent's `updatedAt` and captures exactly ONE
 * `entity_version` row per call, whether it carried one key or a hundred.
 */
export interface CrudFacade {
  create(type: string, input: unknown, actor: ChangedBy): Promise<{ slug: string; warnings?: string[] }>;
  update(
    type: string,
    slug: string,
    input: unknown,
    actor: ChangedBy,
  ): Promise<{ slug: string; warnings?: string[] }>;
  delete(type: string, slug: string, actor: ChangedBy): Promise<{ deleted: boolean }>;
  /**
   * Point or range write into a keyed collection — a MERGE of the named keys.
   *
   * Each entry carries its own coordinates (the node's `keyFields`) alongside
   * the item payload. An entry whose payload is empty DELETES that key: a keyed
   * collection is sparse, so "no value here" and "no row here" are the same
   * state, and there is no separate delete verb to get them out of step.
   */
  writeCollectionWindow(
    type: string,
    slug: string,
    field: string,
    entries: readonly Record<string, unknown>[],
    actor: ChangedBy,
  ): Promise<{ slug: string; warnings?: string[] }>;
  /**
   * Insert or remove one position on an axis, reindexing every element behind
   * it and updating the parent's extent field.
   *
   * Not derivable from writing the extent through `update`: `nRows = 4` on a
   * 5-row grid does not say WHICH row went. Returns the extent AFTER the
   * operation — the caller cannot compute it, since keys are not a stable
   * identity across this call and a cached one now addresses a different item.
   */
  mutateCollectionAxis(
    type: string,
    slug: string,
    field: string,
    axisKey: string,
    op: 'insert' | 'delete',
    at: number,
    actor: ChangedBy,
  ): Promise<{ slug: string; extent: number }>;
}

/*
 * 2.0.0 — `RouteRegistration { prefix, router }` was REMOVED with
 * `routes.prefix`. A plugin's router is mounted at the module's `pathPrefix`, so
 * a per-registration prefix is no longer a thing a plugin can choose, and the
 * `routes` slot is `{ router }` alone. The interface outlived its last consumer
 * and was carrying a field the changelog lists as removed.
 */

/**
 * Mount-time context passed to each plugin's `backend.mount(ctx)`. Carries
 * cross-cutting deps + helpers for registering routes / MCP servers / id
 * resolvers without per-plugin special-casing in index.ts.
 */
export interface MountContext {
  /**
   * M31: per-project Express Router (NOT the process-level app). Plugins only
   * call `.use(pathPrefix, …)` — the dispatch middleware mounts the whole
   * router under `/api/projects/:id`, so prefixes are `/api`-less.
   */
  app: Router;
  /**
   * 2.0.0 (A.8) — `db: Database` was REMOVED, and these two replace it.
   *
   * The raw handle was here because every type built a CRUD service around it;
   * tier K deletes those, and what the survivors actually need is narrower. A
   * `Database` is arbitrary SQL — a plugin could write a projection row the host
   * never validated, in a shape the declaration does not describe, which is the
   * whole class of thing 2.0.0 removes. `reader` is read-only by construction,
   * and `crud` is the SAME write door the generated router uses, so a plugin's
   * own route and `/api/{type}s` cannot disagree about what a write means.
   */
  reader: RawEntityReader;
  crud: CrudFacade;
  /** M31: the project host being mounted — plugins needing host lookups (e.g. ac) use this, never a singleton. */
  host: ProjectPluginHost;
  /**
   * 0.2.24 — the M39 read core, for a plugin that needs to READ an entity of
   * some OTHER type.
   *
   * A thunk, because `mountBackend` runs before the context assembles its core:
   * the core is built over the plugin registry, which is what mounting fills.
   * Every consumer resolves it at tool-call time, long after both exist.
   *
   * It is the core rather than the serialization engine on purpose. The engine
   * is the registry, and an architecture gate holds it to one caller — reaching
   * it from a plugin would fork the read path, which is exactly the asymmetry
   * M39 exists to close.
   */
  discovery: () => DiscoveryCore;
  /**
   * 0.2.79 — the M39 read core's PLUGIN SURFACE: exactly six operations
   * (`getEntities`, `listEntities`, `searchEntities`, `describeTypes`,
   * `resolveIdentity`, `getFieldContent` — M39 `gz7q92lz`), by which an envelope
   * reads entities of types belonging to other plugins or modules.
   *
   * Bound HERE, at parity with `versionService` / `tagsService` /
   * `referencesService`, rather than re-exported from a barrel. The reason is
   * that the handle is project-scoped BY CONSTRUCTION — it comes from the
   * transport that has already resolved which project this is — and a
   * per-process singleton would not know which project a read is for.
   *
   * Enumerated PER OPERATION, not bound as a class: a class would carry
   * mechanism the envelope cannot see. `RawEntityReader` and the `serialize`
   * helper stay host-internal, and the other operations of the catalogue
   * (page-, section-, tag- and reference-scoped) are deliberately NOT here — a
   * signature once exposed is versioned forever, so widening the surface later
   * is allowed and narrowing it is not.
   *
   * What comes back is the SERIALIZED RECORD, never a raw projection row. The
   * projection's shape is a host detail, and the `contentBearing` field filter
   * lives in serialization — a raw read would bypass it.
   *
   * Lazy for the same reason `discovery()` is a thunk: mounting runs before the
   * core exists, so these resolve it at call time, not at mount time.
   */
  getEntities(input: GetEntitiesInput): GetEntitiesResult;
  listEntities(input: ListEntitiesInput): ListEntitiesResult;
  searchEntities(input: SearchEntitiesInput): SearchEntitiesResult;
  describeTypes(input?: DescribeTypesInput): DescribeTypesResult;
  resolveIdentity(input: ResolveIdentityInput): ResolveIdentityResult;
  /**
   * The sixth operation, added with the surface itself.
   *
   * `describeTypes` hands back a type's `contentFields` DESCRIPTORS; nothing
   * else on the surface FOLLOWS one. A read record answers a content-bearing
   * field with `<field>Has` / `<field>Bytes` / `<field>Operation` and never with
   * the value, so an envelope that audits entities of other types — which is
   * what `c4s-plugin-ac` does with the targets of `verifies[]` — would be handed
   * `{sourceHas: true, sourceBytes: 412}` and asked to judge a body it was never
   * shown. That is the exact regression 0.2.24 fixed for the in-core audit, and
   * it would come straight back on extraction.
   *
   * Widening the surface later is allowed and narrowing it is not, so this is
   * additive within the current baseline like the other five (rule (2), M33
   * `m33load01`): `HOST_API_VERSION` does not move and the loader gains no new
   * check.
   */
  getFieldContent(input: GetFieldContentInput): GetFieldContentResult;
  /**
   * 0.2.79 — the execution scope of an LLM turn, already resolved by the host.
   *
   * An envelope may run an adapter turn itself (`c4s-plugin-ac`'s semantic
   * audit did until 2.1.119), but it must not resolve the SCOPE of one: that reads the
   * project's `config.json` and `.claude/settings.json`, and a plugin
   * reproducing it would drift from the chat turn the moment either changed.
   * Worse, a plugin that simply omitted it would run unscoped — the library's
   * gate is `allowed.length || disallowed.length`, so an empty scope means
   * `bypassPermissions` — which is the 0.2.8 (A19) regression, re-introduced
   * from outside the host where nothing would catch it.
   *
   * So the resolvers stay host-owned and only their RESULT crosses the
   * boundary. Resolved per call, not at mount, so a config edit hot-reloads
   * exactly as it does for the chat turn.
   */
  agentScope(opts?: { planMode?: boolean }): AgentTurnScope;
  /** Project root — needed by plugins that run an LLM adapter. */
  cwd: string;
  /**
   * 0.2.8 (A19): the project's effective page roots. Plugins that run an LLM adapter need
   * them together with `cwd` to resolve the same FS path scope as the chat turn — the
   * roots the context was built from, not a re-read of `config.json`.
   */
  roots: Root[];
  ws: WsEmitter;
  tagsService: TagsService;
  versionService: VersionService;
  referencesService: ReferencesService;
  /** M29: file store — entity services persist their JSON file after each mutation. */
  entityStore: EntityStore;
  /**
   * Register a *factory* that builds a fresh MCP server instance. The host
   * invokes it once per `adapter.execute()` (see `buildMcpServers`) so every SDK
   * query gets its own `McpServer` — sharing one instance across two queries
   * breaks, because MCP `Protocol.connect` throws once an instance already holds
   * a transport, and its `_onclose` nulls the binding the OTHER query is using.
   *
   * The unit is the QUERY, not the turn. A turn issues one query for its initial
   * prompt plus one per merged-dispatch drain (`routes/agent-turn.ts`), so
   * "per turn" — what this said before brief `0-2-23-to-next` — silently reused
   * instances and made every whitelisted server stop answering mid-turn.
   *
   * 2.1.79 (M44) — a server registered with this callback may carry a name
   * other than `${type}-tools`; for the context-type profile gate it is a
   * plugin server exactly like one from the `mcpServer?` slot (the host records
   * its envelope's layer at `mountBackend`).
   */
  registerMcpServer(name: string, factory: () => McpServerFactory): void;
  /**
   * M17: register the entity's L2 service with the host so cross-cutting
   * consumers (release restore) can drive idempotent UPSERT through normal
   * write-API. Stored untyped — callers cast on retrieval.
   */
  registerEntityService(type: string, service: unknown): void;
  /**
   * 0.2.2: register a handler for "some entity was renamed". Used by
   * `synthesizeMount` to bind the listener generated from a module's `ref`
   * flags; a module writing `mount` by hand can call it directly.
   */
  registerRenameListener(fn: (ev: EntityRenamedEvent) => void): void;
}

/**
 * Per-plugin mount hook. Constructs the entity service from cross-cutting
 * deps + db, mounts its Express subrouter under `/api${pathPrefix}`, registers
 * the MCP server as `${type}-tools`, and registers the entity service.
 */
export type PluginMountFn = (ctx: MountContext) => void;

/** 0.2.2 — an entity changed slug. See `registerRenameListener`. */
export interface EntityRenamedEvent {
  type: string;
  oldSlug: string;
  newSlug: string;
}

export interface BackendModule extends EntityModuleManifest {
  /**
   * M47 — the payload's history, and nothing else.
   *
   * 0.2.24 removed the `serializer` container this slot used to sit in. It had
   * been shrinking for four releases — `snapshot`/`restore` went in 0.2.9,
   * `views` in 0.2.23 — until what remained was not a serializer in any sense.
   * 0.2.31 took the last of its company, `diff?`: the delta is generated from
   * `data.schema`, so the one axis a schema genuinely cannot express is the only
   * one left here.
   *
   * `payloadUpgrades[i]` takes payload `i+1` to `i+2`; `payloadVersion`
   * (required, on the manifest) is cross-checked against the chain's length.
   */
  payloadUpgrades?: SerializationContribution<unknown>['payloadUpgrades'];

  /** M05 — system prompt contribution composed by buildSystemPrompt. */
  systemPrompt: SystemPromptContribution;

  /**
   * L1–L4 backend slots. Either declare `service`/`routes`/`mcpServer`
   * (the host synthesizes an equivalent `mount`, see
   * `manifest-adapter.ts#synthesizeMount`) or write `mount` directly as an
   * escape hatch — `mount`, when present, always wins.
   */
  backend?: {
    mount?: PluginMountFn;
    /**
     * L2 DOMAIN-HELPER factory, instantiated once per `ProjectContext` and
     * registered under `getEntityService(type)`.
     *
     * 2.0.0 tier K: this stopped being a CRUD service. The six that were one are
     * deleted; what a type may still contribute here is domain logic the host
     * cannot derive from `data.schema` — `ac`'s LLM analysis service,
     * `design-system`'s `resolve(groups, modes, activeMode?)`. Hence `unknown`:
     * the host neither knows nor needs the shape, and typing it as
     * `EntityCrudService` invited exactly the by-shape `?.upsert` probing that
     * kept the deleted write fork alive.
     *
     * 2.0.0 tier K — `crud` was REMOVED. Its `createSchema`/`updateSchema` are
     * generated from `data.schema` (item 27, `crud-schema-gen.ts`); a second
     * hand-written description of the same fields could only ever drift from the
     * table, the payload and the write door, which is what it did.
     */
    service?: (ctx: MountContext) => unknown;
    /**
     * A factory receiving the same service instance as `mcpServer`.
     * ALWAYS a factory (never a bare `Router`) — express's `Router` type is
     * itself callable (`(req, res, next) => void`), so a `Router | (fn)`
     * union can't be discriminated at runtime by `typeof x === 'function'`
     * (true for both members). A plugin with no service dependency just
     * ignores the arguments: `router: (_service, _ctx) => myRouter`.
     */
    routes?: {
      router: (service: unknown, ctx: MountContext) => Router;
    };
    /**
     * Custom `${type}-tools` server for this type's non-CRUD tools. 0.1.133:
     * the slot returns the MCP server HANDLE directly — the result of
     * `createMcpServer(...)` (published as the opaque C4S `McpServerFactory`) —
     * NOT a `() => instance` thunk. Per-QUERY freshness is host-owned: the host
     * wraps this factory in a thunk in `synthesizeMount` (`registerMcpServer`),
     * so `buildMcpServers()` rebuilds a fresh, connectable server for every
     * `adapter.execute()` behind the facade — see `registerMcpServer` on why the
     * unit is the query and not the turn. 2.1.57: a tool name declared twice in
     * this server, or a `${type}-tools` name already in the pool, is refused at
     * plugin load with `PLUGIN_TOOL_CONFLICT`.
     */
    mcpServer?: (service: unknown, ctx: MountContext) => McpServerFactory;
    /**
     * 0.2.2 — AUXILIARY tables this module owns beyond `table` itself: junctions
     * and side indexes whose rows are derived from the entity files and so must
     * be cleared when the index is rebuilt from scratch.
     *
     * Declared rather than callback-shaped on purpose: the index rebuild runs in
     * one transaction, and a name in an array can be validated as an identifier
     * and skipped when the table does not exist. Arbitrary code inside that
     * transaction could roll the whole rebuild back.
     *
     * The host clears these; it never interprets them. It is the module's job to
     * repopulate them from its own restore path.
     */
    auxTables?: string[];
    /*
     * 2.0.0 — `onEntityRenamed` was REMOVED. The host knows an entity was
     * renamed AND, since `data.schema`, which fields reference it: the `ref`
     * flag is the declaration the three hooks were three spellings of. The
     * generated listener lives in `synthesizeMount` and the rewrite in
     * `db/ref-rewrite.ts`; nothing about the fan-out changed.
     */
  };

  /*
   * 0.2.15 — the `frontend.referenceType` slot was REMOVED, and with it the
   * whole `frontend` object, which had no other member. An entity no longer
   * brings a tag of its own; it is embedded through the generic M19 tags
   * dispatched on `type=`, and brings its appearance through the client-side
   * `renderChip` / `renderCard` / `renderRow` slots instead.
   */
}

/**
 * M33: per-`ProjectContext` overlay of project-local plugins loaded
 * from `<cwd>/.claude4spec/plugins/` (behind the `trustProjectPlugins` gate).
 * The overlay is relative to the project — two projects in one process carry
 * different overlays. `listLocal()` returns already-validated, trust-gated
 * modules; `origin(type)` maps a type back to its source path under
 * `.claude4spec/plugins/` for diagnostics (shadow report).
 */
export interface ProjectPluginOverlay {
  /** Project-local modules of THIS project (post validation + trust gate). */
  listLocal(): BackendModule[];
  /** Source path under `<cwd>/.claude4spec/plugins/` for the given type. */
  origin(type: string): string;
  /**
   * 2.2.26 (M13 `m13pool0`, `m13actv0`) — the project-local PLUGINS of this
   * overlay: package name, the types each contributed and its contributions
   * (what the type's activation filter reads). The unit of activation is the
   * plugin, so the host needs names to apply `disabledPlugins` to the overlay.
   * The overlay loader always provides it — one record per loaded trusted
   * package, named by its manifest, also for a package with no entities.
   * Optional only for hand-rolled test overlays: one without it is grouped by
   * `origin(type)` — one plugin per source path, named by that path, with no
   * contributions besides its types.
   */
  listPlugins?(): OverlayPluginRecord[];
  /**
   * M33 — declarative editor commands from trusted project-local plugins. The
   * host attributes each entry to the `listPlugins()` record whose
   * `contributes.commands` holds it (by identity) and hands it out only while
   * that plugin is active (`ProjectPluginHost.listContributions('commands')`).
   */
  listCommands(): PluginCommandContribution[];
  /**
   * M33/M05 — subagent contributions from trusted project-local plugins, after
   * the loader's `contextTypes` admission. Attributed to their plugin like
   * `listCommands()`; handed out by `listContributions('subagents')`.
   */
  listSubagents(): PluginSubagentContribution[];
}

/**
 * M33 — a registered base-layer plugin, retained by the registry so the
 * host can surface its non-entity capabilities (commands/subagents) and the
 * hot-reload pipeline can drop the whole record on re-registration. Retaining
 * the record IS the fan-out: skills, the commands and the subagents are all
 * read off it by their consumers, so deleting it unwires them.
 */
export interface RegisteredPluginRecord {
  name: string;
  version: string;
  /** Entity types this plugin contributed (for unregister + diagnostics). */
  contributedTypes: string[];
  commands: PluginCommandContribution[];
  /** M33/M05 — raw subagent contributions; policy is applied at turn build. */
  subagents: PluginSubagentContribution[];
  /**
   * 2.2.26 (M13 `m13actv0`, L20 `Filtr aktywacji pluginów`) — the manifest's
   * `contributes`, what the project type's activation filter reads. Optional so
   * a hand-rolled record in a test needs none; absent reads as `{}`.
   */
  contributes?: PluginManifest['contributes'];
  /**
   * 0.2.29 — OPTIONAL teardown hook for the plugin's OWN resources (see
   * `PluginManifest.onUnregister`). `undefined` when the manifest declares none,
   * which is the normal case for a purely declarative package. The registry does
   * NOT call it; the reload pipeline reads it off this record and calls the OLD
   * version's hook before `unregisterPlugin`.
   */
  onUnregister?: () => void;
}

/** 2.2.26 — one trusted project-local plugin of an overlay (see `ProjectPluginOverlay.listPlugins`). */
export interface OverlayPluginRecord {
  /** `manifest.name` of the package. */
  name: string;
  /** Entity types it contributed to the overlay. */
  contributedTypes: string[];
  /** Its `contributes` — the input of the project type's activation filter. */
  contributes: PluginManifest['contributes'];
}

/** One overlay type that shadows a same-named base type (cross-layer collision). */
export interface ShadowedType {
  type: string;
  /** Source path of the overlay module that won. */
  overlayOrigin: string;
}

/**
 * 2.1.9 (M33 `m33load01` / `9734yj2e`) — a skill slug of an envelope that did not
 * load: its package was skipped by the compatibility gate after the manifest was
 * read, or the single entry was rejected by the contribution check. Reported to
 * the M37 registry, which resolves the slug with the reason "wkład koperty
 * niezaładowany" instead of "styl spoza rejestru".
 */
export interface UnloadedSkillSlug {
  slug: string;
  /** `manifest.name` of the package that carried the slug. */
  plugin: string;
  /** Human detail: which package / which value — mirrors the loader's warning. */
  detail: string;
}

/**
 * M31 split: process-immutable plugin catalog. Populated once at process
 * start by the loader (built-in envelopes, then packages); `consolidate` is a PURE factory —
 * it derives a per-project ProjectPluginHost and mutates nothing here.
 */
export interface PluginRegistry {
  /*
   * 2.1.65 (M13 `tvqcehf5`, `mzjftvzp`) — no `registerEntityModule` here. It is
   * the registry's internal fan-out slot, called only by `registerPlugin`:
   * there is no direct registration of a type bypassing the envelope.
   */

  /**
   * M33: register a runtime plugin manifest — the ONLY way a type enters the
   * registry. Validates the manifest shape and fans `contributes.entities[]`
   * out to the internal `registerEntityModule` slot (each lowered from its
   * authoring shape). 2.1.63 (M13 `m13pool0`): a type the base already holds
   * throws `PluginTypeConflictError` (`PLUGIN_TYPE_CONFLICT`) — no silent
   * last-wins. Throws `PluginManifestError` on a
   * structurally invalid manifest, and `PluginTypeConflictError` when a type it
   * contributes is already in the base (or declared twice in the manifest) —
   * the loader catches both per-package. Does
   * NOT gate on hostApiVersion/engines (that is the loader's job).
   */
  registerPlugin(manifest: PluginManifest): void;

  /**
   * M33 — validate a manifest's shape + lower all its contributions
   * WITHOUT mutating the registry; throws on a structural problem. The reload
   * pipeline calls this before `unregisterPlugin` so a structurally-broken new
   * version never leaves the pool missing a type (atomic "old stays"). The types
   * the same-named plugin already holds are its own, not a conflict; a type
   * held by any other registration is `PLUGIN_TYPE_CONFLICT`.
   */
  validatePlugin(manifest: PluginManifest): void;

  /**
   * M33 — the mirror of `registerPlugin`: drop a previously-registered base
   * plugin by name, fanning out BACKWARDS over its `contributedTypes[]`. Removes
   * its entity modules (so the types fall out of `listAvailable()`/`getAvailable`)
   * and its retained capability record — and with the record go the skills, the
   * commands and the subagents, since all three are pull-read off it. Nothing
   * is handed to a settings registry (2.1.21: plugins contribute no settings).
   *
   * 0.2.29 — this clears the REGISTRY only. It no longer calls the plugin's
   * `onUnregister` (the reload pipeline owns that, and calls it first), and it
   * does not remove what is MOUNTED — Express routes, MCP server factories and
   * DI services come down on `ProjectContext` invalidation + rebuild. Only both
   * operations together guarantee no duplicated slots after a reload.
   *
   * Idempotent: a no-op, not an error, for a name absent from the registry.
   */
  unregisterPlugin(name: string): void;

  /** M33 — retained base-layer plugin records (for capabilities + reload). */
  listPluginRecords(): RegisteredPluginRecord[];

  /** All registered modules, regardless of activation. */
  listAvailable(): BackendModule[];

  /** Lookup including inactive — used for broken-chip categorisation. */
  getAvailable(type: string): BackendModule | null;

  /**
   * M15/M37: skills contributed by base-layer (workspace/npm) plugins — both
   * `contributes.skills` and the `contributes.writingStyles` sugar, already
   * lowered to one shape — collected during `registerPlugin`. Pushed into each
   * project's SkillRegistry as `source: "plugin"` at context build (project-local
   * overlay skills are pushed separately, behind the trust gate).
   */
  listSkills(): PluginSkillContribution[];

  /**
   * 2.1.88 (rev-0001) — `listSkills`, each entry carried with the `ContextType`
   * set of its manifest's declared Host API version: the scope of an entry that
   * omits `contextTypes`. The fan-out into the SkillRegistry reads this.
   */
  listScopedSkills(): ScopedPluginSkill[];

  /**
   * 2.1.9 — record the skill slugs of a base-layer package the loader's gate
   * skipped after reading its manifest (`contributes.skills` + `writingStyles`).
   * A later successful `registerPlugin` of the same name clears them.
   */
  noteUnloadedSkills(pluginName: string, slugs: string[], detail: string): void;

  /**
   * 2.1.9 — every base-layer skill slug that did not load: gate-skipped packages
   * plus single entries the contribution check rejected (`contextTypes` outside
   * the enum). Pushed into each project's SkillRegistry as "known, unresolved".
   */
  listUnloadedSkills(): UnloadedSkillSlug[];

  /**
   * Derive a per-project host — a PURE factory (M13 `tvqcehf5`, `m13pool0`):
   *
   * 1. `effective_pool = base ∪ overlay` (plugins; the overlay shadows the base,
   *    by type and by plugin name). `overlay === undefined` ⇒ pool = base.
   * 2. `offer = effective_pool − config.disabledPlugins` (names matched after
   *    shadowing; built-in envelopes are disableable too).
   * 3. `active = filter(offer)` — the project type's plugin activation filter
   *    (`pluginActivationFilterOf(projectType)`) fed with the values of its keys
   *    read off `config`; a `null` filter passes every plugin.
   *
   * A type is active iff an active plugin contributed it; in a project type
   * without the `entities` subject no type is active. No side effects.
   *
   * `diagnostics` (2.2.26, M13 `m13actv0`) — the pool diagnostics of this
   * project (axis B: base and overlay package records). A `disabledPlugins`
   * name outside the pool that names one of them carries its status in
   * `partition().plugins.unknown`; absent, every such name is `unknown`.
   */
  consolidate(
    config: ConsolidateConfig,
    projectType: ProjectTypeEntry,
    overlay?: ProjectPluginOverlay,
    diagnostics?: PoolDiagnostics,
  ): ProjectPluginHost;
}

/**
 * 2.2.26 (M13 `m13actv0`, M33 `854vqiup`) — the axis-B package records of one
 * project's pool, as `GET /_meta/plugins` reports them: base (synthetic
 * built-in + workspace/npm) and this project's overlay.
 */
export interface PoolDiagnostics {
  readonly base?: readonly PluginLoadRecord[];
  readonly overlay?: readonly PluginLoadRecord[];
  /**
   * Package directory id → the name its `package.json` declares, for the
   * overlay records refused for want of trust (`untrustedOverlayDeclaredNames`).
   * Before consent the manifest is never read, so a `disabledPlugins` name of
   * an overlay plugin is matched against the package id or this name.
   */
  readonly overlayDeclaredNames?: Readonly<Record<string, string>>;
}

/**
 * What `consolidate` reads off a project's config: `disabledPlugins` (M13
 * `o4ju2d7m`) and the values of the keys the project type's activation filter
 * reads. Structural, so the normalized config can be passed as is.
 */
export interface ConsolidateConfig {
  /** Package names of the plugins the project disables; absent = `[]`. */
  readonly disabledPlugins?: readonly string[];
  /** Values of the activation filter's keys (e.g. `writingStyle` for Specification). */
  readonly [filterKey: string]: unknown;
}

/** 2.2.26 (M13 `5brtfqmb`) — the `contributes.*` slots a host hands out per plugin. */
export type ContributionSlot = 'entities' | 'skills' | 'writingStyles' | 'subagents' | 'commands' | 'frontend';

/**
 * 2.2.26 (M13 `m13plset`) — the plugin's entry in the project's frontend
 * manifest: one per plugin, whether or not the plugin ships a frontend entry.
 * The manifest announces a frontend source only when its plugin is named here.
 */
export interface FrontendContribution {
  /** `manifest.name` of the plugin. */
  name: string;
  /** The pool layer the plugin came from. */
  layer: 'base' | 'overlay';
}

/** 2.2.26 — what one slot of `listContributions` carries per contribution. */
export interface ContributionBySlot {
  /** The type's module as the effective pool holds it (an overlay module shadows the base one). */
  entities: BackendModule;
  /** `contributes.skills` entries as the manifest declares them. */
  skills: PluginSkillContribution;
  /** `contributes.writingStyles` entries as the manifest declares them. */
  writingStyles: WritingStyleContribution;
  /** Raw subagent contributions after the loader's `contextTypes` admission; policy is `subagentsFor`'s. */
  subagents: PluginSubagentContribution;
  /** Declarative editor slash-commands. */
  commands: PluginCommandContribution;
  /** The plugin's frontend-manifest entry. */
  frontend: FrontendContribution;
}

export type Contribution<S extends ContributionSlot> = ContributionBySlot[S];

/** One contribution with the name of the plugin that brought it. */
export interface PluginContribution<S extends ContributionSlot> {
  plugin: string;
  contribution: Contribution<S>;
}

export type { PluginPartition, PluginUnknownStatus } from '../../../shared/plugin-host/types.js';

/** Plugin self-registration hook — exported by each entities/*\/plugin.ts. */
export type PluginOnRegister = (registry: PluginRegistry) => void;

export interface ProjectPluginHost {
  /** All registered modules, regardless of activation (delegates to the registry). */
  listAvailable(): BackendModule[];

  /** Active modules only — the types of the plugins active in this project. */
  listEntities(): BackendModule[];

  /**
   * 2.2.26 (M13 `5brtfqmb`, `m13plset`) — the contributions of one
   * `contributes.*` slot, each with the name of its plugin. The plugin is the
   * unit of activation: by default (`from: 'active'`) only plugins active in
   * this project contribute — a disabled or filter-rejected plugin contributes
   * nothing in any slot, commands and subagents included. `from: 'offer'` reads
   * the offer (pool − `disabledPlugins`, before the type filter): the source of
   * the options of a key the type filter reads.
   *
   * Order is the effective pool's: base plugins first, then the project-local
   * overlay, in discovery order. Subagents are concatenated, not deduped by
   * their `name` — first-by-discovery wins downstream (`subagentsFor()`), so the
   * base must lead. Contributions are read by pull: a plugin unregistered from
   * the pool contributes nothing from the next call on. `entities` is empty in
   * a project type without the `entities` subject.
   */
  listContributions<S extends ContributionSlot>(slot: S, from?: 'active' | 'offer'): PluginContribution<S>[];

  /** Lookup by type — returns null for inactive or unknown. */
  getEntity(type: string): BackendModule | null;

  /** Lookup including inactive — used for broken-chip categorisation. */
  getAvailable(type: string): BackendModule | null;

  /**
   * 2.1.118 (M29 `ou3zx7q8`) — the version of the package that contributed
   * `type`, or `null` when no package record names it (a project-local overlay
   * type, a fixture). Part of the identity of the type's payload-upgrade chain:
   * a refused entity file is tried again when it changes. Optional, so a
   * hand-rolled host in a test needs no stub; absent reads as `null`.
   */
  packageVersionOf?(type: string): string | null;

  /** True iff a plugin active in this project contributed `type` (and the project has `entities`). */
  isActive(type: string): boolean;

  /** Partition of plugins and types — input for GET /_meta/entities. */
  partition(): PluginPartition;

  /**
   * M33: overlay types that shadow a same-named base type. Empty when
   * there is no overlay or no cross-layer collision. Decides the `shadowed`
   * state of the type axis (`types[]`) of the per-project `/_meta/plugins`.
   */
  shadowReport(): ShadowedType[];

  /**
   * Mount every active backend module into the supplied Express app + the
   * host-internal MCP registry. Iterates `listEntities()` and invokes each
   * plugin's `backend.mount(ctx)`. Inactive plugins are skipped — no routes,
   * no MCP server, no id resolver registered.
   */
  mountBackend(ctx: MountContext): void;

  /**
   * Register an MCP server *factory* under a unique name (e.g. "dto-tools").
   * Stored as a thunk, not an instance: `buildMcpServers` calls it once per
   * `adapter.execute()`, so every SDK query gets a fresh `McpServer` — neither
   * concurrent turns nor successive queries of ONE turn may share an instance
   * (see the MountContext note). "Per turn" is precisely the granularity error
   * that let brief `0-2-23-to-next` survive; do not restate it that way.
   *
   * Throws for a name in `CLAUDE_CODE_RESERVED_MCP_SERVER_KEYS` (`workspace`):
   * the CLI reserves it, and agent-adapters 0.10.0 would drop such a server.
   * 2.1.57 (M13 `z7l89jhf`) — throws `PLUGIN_TOOL_CONFLICT` for a name already
   * registered in the pool, and `mountBackend` throws it for a server a plugin
   * mounted with a tool name declared twice.
   */
  registerMcpServer(name: string, factory: () => McpServerFactory): void;

  /**
   * 2.1.78 (M44, M13 `sxzegart`) — the layer of each MCP server a PLUGIN
   * registered while `mountBackend` ran it: `'base'` for a workspace,
   * npm/preinstalled or built-in envelope, `'overlay'` for a project-local one.
   * Host-owned servers (`entity-tools`, `reference-tools`, …) are absent. The
   * profile gate reads it: a tool's declared `operationClass` is trusted only on
   * a base-layer server. Optional so a hand-rolled test double still type-checks;
   * absent means "no plugin server recorded".
   */
  pluginServerLayers?(): ReadonlyMap<string, 'base' | 'overlay'>;

  /**
   * 2.2.33 (M13 `g2q8gg1v`) — the registration warnings `mountBackend` raised
   * for the tools of the plugin servers it built: no `operationClass`, or
   * `'read'` on a name starting with a write verb. Each names the mounting type
   * and its layer, so the per-project `/_meta/plugins` attaches it to that
   * package record. Optional so a hand-rolled test double still type-checks;
   * absent means none.
   */
  toolRegistrationWarnings?(): readonly ToolRegistrationWarning[];

  /**
   * 0.2.2 — rename listeners contributed by modules at mount time. The host
   * collects them; `ReferencesService` fans a rename out to all of them so no
   * host code has to know which types embed which other type's slug.
   */
  registerRenameListener(fn: (ev: EntityRenamedEvent) => void): void;
  listRenameListeners(): Array<(ev: EntityRenamedEvent) => void>;

  /**
   * 2.0.0 — hand the host the project's index, so `entityExists` can answer for a
   * type that declares `data.schema` and registers no `backend.service`. Wired
   * post-construction: `consolidate` is a pure factory that runs before the
   * database exists.
   */
  setRawReader(reader: RawEntityReader): void;

  /**
   * Build a fresh MCP server instance from every registered factory. Called
   * once per `adapter.execute()` by the chat handler to wire the adapter — a
   * turn calls it more than once when the merged-dispatch queue drains. Each
   * call produces brand-new instances, so neither concurrent turns nor
   * successive queries of one turn collide on a shared transport.
   */
  /**
   * `strict` — refuse a repeat server instance with a thrown
   * `McpServerReuseError` instead of skipping it with a warning. Passed by the
   * MOUNT path only (`runAgentTurn`), where a shared instance darkens the whole
   * map; the external read surface never connects these handles.
   *
   * `include` — a predicate over the server NAME, applied before the factory
   * is invoked: a server it rejects is not built at all. The turn handler
   * skips with it the pool servers its own host servers shadow and the servers
   * of the pin outside a workflow sub-thread.
   */
  buildMcpServers(opts?: {
    strict?: boolean;
    include?: (name: string) => boolean;
  }): Array<{ name: string; server: McpServerFactory }>;

  /**
   * 0.2.13 — the type-specific operations of `:type`, read from the SAME factory
   * map `buildMcpServers()` builds from. This is what lets `GET /api/entities/
   * :type/tools` be a rendering of the plugin's one declaration rather than a
   * second list that drifts from it. A type with no custom operations answers
   * with an empty array — that is the normal case, not an error.
   */
  listTypeTools(type: string): readonly McpToolDeclaration[];

  /**
   * Invoke one of them. Calls the very handler the MCP channel calls and returns
   * its result unreshaped — the REST proxy is packing, not a second semantics.
   * `undefined` when the type declares no such tool, so the caller can answer
   * NOT_FOUND with the names it does declare.
   */
  callTypeTool(type: string, tool: string, args: Record<string, unknown>): Promise<unknown | undefined>;

  /**
   * M29: existence check by slug (the sole entity identity). Delegates to the
   * registered entity service's `getBySlug`. Consumed by section-indexer and
   * reference-tools to validate page-level mentions without per-type switches.
   */
  entityExists(type: string, slug: string): boolean;

  /**
   * M17 entity service registry. Plugins register their L2 service during
   * mount; cross-cutting consumers retrieve them by type.
   *
   * 0.2.2: the retrieval side is no longer `unknown`. It returns the structural
   * `EntityServiceLike` — the single door through which EVERY host-side consumer
   * of a type's service (EntityWriter/M17 restore, the L4 write-path, the release
   * layer, c4s-reader/M12, the indexer/M29) must go. None of them may
   * `import { XService } from '…/entities/…'` any more; they consume the service
   * BY SHAPE. Returns `null` when the type is inactive in this project OR
   * contributed no `backend.service` slot.
   *
   * Boundary: the cross-cutting HOST services on `MountContext`
   * (`tagsService`, `versionService`, `referencesService`, `entityStore`) are
   * host-owned and deliberately NOT subject to this rule.
   */
  registerEntityService(type: string, service: unknown): void;
  getEntityService(type: string): EntityServiceLike | null;

  /**
   * Same lookup as `getEntityService`, but throws instead of returning `null`.
   * Use it where the absence of a service is a programming error; use
   * `getEntityService` where it is a legitimate "this type has no write door"
   * outcome the caller reports as a skip (see `restoreEntity`).
   */
  requireService(type: string): EntityServiceLike;

  // ─── M17 snapshot helpers ────────────────────────────────────────────────
  /** Plugin-owned snapshot. Throws SnapshotNotImplementedError if slot absent. */
  snapshot(type: string, entity: unknown, reader: RawEntityReader): SnapshotData;
  /** Plugin-owned restore (UPSERT through normal write-API). */
  restore(type: string, data: SnapshotData, ctx: RestoreContext): RestoreResult;
  /**
   * The semantic delta, GENERATED from the type's `data.schema`.
   *
   * No longer "plugin-owned": 0.2.31 removed the `diff?` slot and the deep-diff
   * fallback with it, so there is one producer and one shape. `slug` is gone
   * from the signature because the delta no longer carries identity — the
   * caller pairs the two snapshots and owns which entity they belong to.
   */
  diff(type: string, a: SnapshotData, b: SnapshotData): EntityDiff;

  /** M31 dispose: drop per-project MCP factories so a retired context leaks nothing. */
  clearMcpFactories(): void;
}

/**
 * Back-compat alias — pre-M31 consumers typed against the singleton's
 * interface name. The per-project host is the only host shape now.
 */
export type PluginHost = ProjectPluginHost;
