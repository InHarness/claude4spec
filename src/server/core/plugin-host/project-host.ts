/**
 * M31: per-project plugin host. All mutable state that used to live in the
 * `pluginHost` singleton (activation sets, MCP factories, entity services)
 * is scoped to ONE ProjectContext — N projects in one process never share it.
 */

import { CLAUDE_CODE_RESERVED_MCP_SERVER_KEYS } from '@inharness-ai/agent-adapters/claude-code';
import type { McpServerFactory, McpToolDeclaration } from '../../../shared/plugin-host/mcp.js';
import type {
  BackendModule,
  EntityRenamedEvent,
  EntityServiceLike,
  MountContext,
  PluginRegistry,
  ProjectPluginHost,
  ProjectPluginOverlay,
  ShadowedType,
} from './types.js';
import type { PluginActivationState } from '../../../shared/plugin-host/types.js';
import type {
  PluginCommandContribution,
  PluginSubagentContribution,
} from '../../../shared/plugin-host/manifest.js';
import type {
  EntityDiff,
  RestoreContext,
  RestoreResult,
  SnapshotData,
} from '../../serialization/types.js';
import { RawEntityReader } from '../../discovery/raw-entity-reader.js';
import { diffEntity, restoreEntity, snapshotEntity } from '../../serialization/snapshot.js';
import { isPluginToolConflict, PluginToolConflictError } from '../../plugin-runtime/create-mcp-server.js';

/**
 * A factory handed back a server it had already handed back in the same
 * composition. Named, because the only useful report here is WHICH plugin —
 * the failure it prevents (an `McpServer` bound twice, tool results silently
 * gone for the whole mounted set) is invisible from the symptom.
 */
export class McpServerReuseError extends Error {
  constructor(
    message: string,
    /** The server name whose factory returned the repeat. */
    public readonly serverName: string,
  ) {
    super(message);
    this.name = 'McpServerReuseError';
  }
}

/**
 * 2.1.57 — build a plugin's tool server once, at plugin load, for the one
 * failure that must not wait for a turn: a tool name declared twice, which the
 * facade's `createMcpServer` refuses with `PLUGIN_TOOL_CONFLICT`. That refusal
 * propagates, attributed to the server's registered name. Every other failure
 * of the factory keeps its per-query posture in `buildMcpServers()` (one broken
 * plugin degrades to "its tools are missing"), so it is not raised here.
 */
function assertDistinctToolNames(name: string, factory: () => McpServerFactory): void {
  try {
    const server: unknown = factory();
    // A pre-0.1.133 thunk builds its server one call later.
    if (typeof server === 'function') (server as () => unknown)();
  } catch (err) {
    if (isPluginToolConflict(err)) {
      throw new PluginToolConflictError(`MCP server "${name}" — ${err.message.replace(`${err.code}: `, '')}`, name);
    }
  }
}

export class ProjectPluginHostImpl implements ProjectPluginHost {
  private activeTypes: Set<string> | null = null; // null = all active
  private unknownTypes: string[] = [];
  private mcpServerFactories = new Map<string, () => McpServerFactory>();
  private entityServices = new Map<string, unknown>();
  private renameListeners: Array<(ev: EntityRenamedEvent) => void> = [];
  /**
   * 2.0.0 — the index, for the questions a registered service used to be the only
   * way to ask. Wired post-construction (`consolidate` is a pure factory that
   * runs before the database exists) and optional: a host built by the CLI engine
   * or a test never gets one, and every consumer degrades to the service lookup
   * it used before.
   */
  private rawReader: RawEntityReader | null = null;
  setRawReader(reader: RawEntityReader): void {
    this.rawReader = reader;
  }
  // Project-local modules of THIS context, keyed by type. Empty when
  // `overlay === undefined` (parity with the base-only case).
  private readonly overlayModules = new Map<string, BackendModule>();
  // 2.1.78 (M44) — the layer of every MCP server a plugin registered while
  // mounting (see `pluginServerLayers`). Host-owned servers are not recorded.
  private readonly serverLayers = new Map<string, 'base' | 'overlay'>();

  pluginServerLayers(): ReadonlyMap<string, 'base' | 'overlay'> {
    return this.serverLayers;
  }

  constructor(
    private readonly registry: PluginRegistry,
    activeWhitelist: string[] | null | undefined,
    private readonly overlay?: ProjectPluginOverlay,
  ) {
    // Effective pool = base ∪ overlay. Overlay wins on cross-layer collision
    // (shadow) — `getAvailable`/`listAvailable` consult the overlay first.
    for (const m of overlay?.listLocal() ?? []) {
      this.overlayModules.set(m.type, m);
    }
    if (activeWhitelist == null) {
      this.activeTypes = null;
      this.unknownTypes = [];
      return;
    }
    // The whitelist is applied to the merged pool, not the base alone — an
    // overlay type is activatable exactly like a base type.
    const active = new Set<string>();
    const unknown: string[] = [];
    for (const type of activeWhitelist) {
      if (this.getAvailable(type)) active.add(type);
      else unknown.push(type);
    }
    this.activeTypes = active;
    this.unknownTypes = unknown;
  }

  listAvailable(): BackendModule[] {
    // Merge base + overlay; overlay shadows a same-typed base module.
    const merged = new Map<string, BackendModule>();
    for (const m of this.registry.listAvailable()) merged.set(m.type, m);
    for (const [type, m] of this.overlayModules) merged.set(type, m);
    return Array.from(merged.values()).sort((a, b) => a.type.localeCompare(b.type));
  }

  listEntities(): BackendModule[] {
    return this.listAvailable().filter((m) => this.isActive(m.type));
  }

  listCommands(): PluginCommandContribution[] {
    // Axis B (pool + trust), NOT axis A: deliberately unfiltered by
    // `config.entities` — editor commands are not entities. Base records are
    // always loaded+trusted; the overlay is only constructed on the trusted path.
    const base = this.registry.listPluginRecords().flatMap((r) => r.commands);
    return [...base, ...(this.overlay?.listCommands() ?? [])];
  }

  listSubagents(): PluginSubagentContribution[] {
    // CONCATENATION, not shadowing by plugin name: the dedupe key is
    // the subagent `name`, and it is resolved downstream with first-by-discovery
    // wins — so base must come first and the overlay must not overwrite it by
    // plugin name. Project-local contributes on equal footing with an
    // npm-installed package; the only asymmetry left is that the host's own
    // built-in names are reserved against both.
    const base = this.registry.listPluginRecords().flatMap((r) => r.subagents);
    return [...base, ...(this.overlay?.listSubagents() ?? [])];
  }

  getEntity(type: string): BackendModule | null {
    if (!this.isActive(type)) return null;
    return this.getAvailable(type);
  }

  getAvailable(type: string): BackendModule | null {
    // Overlay shadows base on cross-layer collision.
    return this.overlayModules.get(type) ?? this.registry.getAvailable(type) ?? null;
  }

  packageVersionOf(type: string): string | null {
    // An overlay module shadows the base one, and carries no package record.
    if (this.overlayModules.has(type)) return null;
    return this.registry.listPluginRecords().find((r) => r.contributedTypes.includes(type))?.version ?? null;
  }

  isActive(type: string): boolean {
    if (!this.getAvailable(type)) return false;
    if (this.activeTypes == null) return true;
    return this.activeTypes.has(type);
  }

  partition(): PluginActivationState {
    const active = this.listEntities().map((m) => m.type);
    const inactive = this.listAvailable()
      .filter((m) => !this.isActive(m.type))
      .map((m) => m.type);
    return { active, inactive, unknown: [...this.unknownTypes] };
  }

  shadowReport(): ShadowedType[] {
    const out: ShadowedType[] = [];
    for (const type of this.overlayModules.keys()) {
      // Cross-layer collision: the overlay type also exists in the base layer.
      if (this.registry.getAvailable(type)) {
        out.push({ type, overlayOrigin: this.overlay?.origin(type) ?? '' });
      }
    }
    return out;
  }

  /**
   * Host API 2.0.0 — `mountBackend` runs NO migrations.
   *
   * It used to run each module's `backend.migrations` before mounting it, in two
   * passes over different sets, with a warn-and-continue arm for deactivated
   * types whose DDL would not apply. All of that is gone: there is no
   * per-plugin migration chain and no `plugin_schema_migrations` ledger. Tables
   * come from `applyProjection`, generated from `data.schema` at ProjectContext
   * construction, before this method and before `indexAll()`.
   *
   * The properties that machinery existed to provide are now structural rather
   * than sequenced:
   *   - the projection covers every AVAILABLE type, not just active ones, so a
   *     deactivated type still has its (empty) table and `GET /entities/counts`
   *     cannot 500 on a missing one;
   *   - creating every table before mounting anything is what it always was, but
   *     now it is one call rather than an ordering constraint between passes;
   *   - a schema that "will not apply" no longer exists as a failure mode. The
   *     generator only CREATEs and ADDs COLUMNs; anything more is the rebuild's
   *     job, and the rebuild reads files, which always apply.
   *
   * A throwing mount still propagates — M31 turns it into a per-project build
   * failure (500 PROJECT_BUILD_FAILED), never a process crash.
   */
  mountBackend(ctx: MountContext): void {
    for (const m of this.listEntities()) {
      const known = new Set(this.mcpServerFactories.keys());
      m.backend?.mount?.(ctx);
      // 2.1.78 (M44) — every server this module registered belongs to its
      // layer: the profile gate trusts a tool's declared `operationClass` only
      // on a base-layer server, never on a project-local overlay's.
      const layer = this.overlayModules.get(m.type) === m ? 'overlay' : 'base';
      for (const name of this.mcpServerFactories.keys()) {
        if (!known.has(name)) this.serverLayers.set(name, layer);
      }
      // 2.1.57 (M13 `z7l89jhf`, M33 `m33load01` (d)) — a tool server a plugin
      // registered while mounting is built once here, at plugin load, so a tool
      // name it declares twice is refused now with `PLUGIN_TOOL_CONFLICT` rather
      // than dropping the whole server from every turn with a warning
      // (ASSUMPTION:dev-0009 — the refusal fails this context's build, M31).
      for (const [name, factory] of this.mcpServerFactories) {
        if (!known.has(name)) assertDistinctToolNames(name, factory);
      }
    }
  }

  /**
   * agent-adapters 0.10.0 never passes a server keyed by one of the CLI's own
   * (`workspace`) to the SDK — it drops it with a single `warning`, so a plugin
   * mounting there would just lose its tools mid-turn. Refused here instead, at
   * registration, where the error names the server and the project fails to build
   * loudly (M31) rather than every turn quietly missing a server.
   *
   * 2.1.57 (M13 `z7l89jhf`, M33 `m33load01` (d)) — a name already registered in
   * the pool is refused with `PLUGIN_TOOL_CONFLICT`, on the model of
   * `PLUGIN_TYPE_CONFLICT`: the second server no longer silently replaces the
   * first one's factory.
   */
  registerMcpServer(name: string, factory: () => McpServerFactory): void {
    if (CLAUDE_CODE_RESERVED_MCP_SERVER_KEYS.includes(name)) {
      throw new Error(
        `MCP server name "${name}" is reserved by the Claude Code CLI — register the server under a different name`,
      );
    }
    if (this.mcpServerFactories.has(name)) {
      throw new PluginToolConflictError(
        `MCP server "${name}" is already registered in the pool — server names must be unique`,
        name,
      );
    }
    this.mcpServerFactories.set(name, factory);
  }

  registerRenameListener(fn: (ev: EntityRenamedEvent) => void): void {
    this.renameListeners.push(fn);
  }

  listRenameListeners(): Array<(ev: EntityRenamedEvent) => void> {
    return [...this.renameListeners];
  }

  /**
   * Builds one fresh server per registered factory. Every entry is validated
   * before it leaves this method: the caller (`runAgentTurn`) reads `.config`
   * off each result straight into the adapter's `mcpServers` map, and a single
   * malformed entry lands there as `undefined` — the adapter then dies on
   * `serverConfig.type` and takes down EVERY turn in EVERY project of the
   * workspace, not just the offending type. One broken plugin must degrade to
   * "its tools are missing", never to "chat is dead".
   *
   * This is the single choke point for that check on purpose: it covers both
   * the declarative `backend.mcpServer` slot (wrapped in `synthesizeMount`) and
   * a plugin's own `mount()` calling `registerMcpServer` directly — the latter
   * bypasses `manifest-adapter` entirely, which is exactly how a hand-rolled
   * `{name, version, tools}` descriptor reached the adapter in the wild.
   *
   * One instance under two names is refused rather than skipped, because the
   * damage is not confined to the offending plugin. An `McpServer` binds to
   * exactly one transport: mounting the same instance twice makes the second
   * `connect()` reject with 'Already connected to a transport', the SDK swallows
   * that into a debug log and STILL advertises the server, and `_onclose` aborts
   * the in-flight handlers of the first binding. The whole map shares one
   * execute, so `brief-tools` goes dark alongside the offender and tool calls
   * return no `tool_result` at all.
   *
   * `strict` says whether that refusal is fatal, and only the MOUNT path passes
   * it. The other caller (`mcp/surface.ts`, composing the external read surface)
   * reads `.tools` off these handles and never connects them, so it carries none
   * of the transport hazard — and it runs inside an Express handler, where
   * throwing would take the process down over a fault that cannot hurt it. There
   * it degrades to a warning, per this method's usual posture.
   *
   * NOTE the limit of what this can see: `seen*` is scoped to ONE call, so it
   * catches one instance registered under two names. A factory that memoizes and
   * returns the same server on EVERY call looks fine here — each call gets a
   * consistent map — and is caught at the mount instead, by `assertFreshMount`
   * in `runAgentTurn`, which remembers across the queries of a turn.
   */
  buildMcpServers(
    opts: { strict?: boolean; include?: (name: string) => boolean } = {},
  ): Array<{ name: string; server: McpServerFactory }> {
    const out: Array<{ name: string; server: McpServerFactory }> = [];
    // Identity, not equality: two structurally identical handles built by two
    // `createMcpServer` calls are fine — the same object twice is not.
    const seenHandles = new Set<object>();
    const seenInstances = new Set<object>();
    for (const [name, factory] of this.mcpServerFactories) {
      // Selected by name BEFORE the factory runs: a server the caller does not
      // take is never built (M44 `3f5ej79s` — the turn narrows the pool here).
      if (opts.include && !opts.include(name)) continue;
      let server: unknown;
      try {
        server = factory();
      } catch (err) {
        console.warn(
          `[plugin-host] MCP server "${name}" — factory threw, skipping this server for the turn: ` +
            `${(err as Error).message}`,
        );
        continue;
      }
      // Backward-compat shim: a plugin built against the pre-0.1.133 contract
      // returns `() => McpServerFactory` (a thunk) instead of the handle.
      // A server handle is always a plain `{server, config}` object,
      // never callable, so `typeof === 'function'` identifies the old shape
      // unambiguously.
      if (typeof server === 'function') {
        console.warn(
          `[plugin-host] MCP server "${name}" returned a thunk (pre-0.1.133 contract) — ` +
            `auto-unwrapping for compatibility. Migrate this plugin to return the McpServerFactory handle directly.`,
        );
        try {
          server = (server as () => unknown)();
        } catch (err) {
          console.warn(
            `[plugin-host] MCP server "${name}" — unwrapped thunk threw, skipping: ${(err as Error).message}`,
          );
          continue;
        }
      }
      if (
        typeof server !== 'object' ||
        server === null ||
        (server as { config?: unknown }).config == null
      ) {
        console.warn(
          `[plugin-host] MCP server "${name}" — factory returned a value without a usable \`config\`, skipping. ` +
            `A backend MCP server must be built with \`createMcpServer(...)\` from the plugin runtime facade; ` +
            `a hand-rolled descriptor (e.g. \`{name, version, tools}\`) is NOT a valid McpServerFactory.`,
        );
        continue;
      }
      const handle = server as McpServerFactory & { server?: unknown };
      const instance = (handle.config as { instance?: unknown } | undefined)?.instance;
      const repeated =
        seenHandles.has(handle) || (instance != null && typeof instance === 'object' && seenInstances.has(instance));
      if (repeated) {
        const message =
          `[plugin-host] MCP server "${name}" — factory returned a server already returned for ` +
          `another server in this composition. Each factory must build a FRESH server per call ` +
          `(an McpServer binds to exactly one transport; a shared instance silently kills tool ` +
          `results for the whole mounted set). Fix the plugin to stop memoizing its handle.`;
        if (opts.strict) throw new McpServerReuseError(message, name);
        console.warn(`${message} Skipping this server.`);
        continue;
      }
      if (instance != null && typeof instance === 'object') seenInstances.add(instance);
      seenHandles.add(handle);
      out.push({ name, server: handle as McpServerFactory });
    }
    return out;
  }

  clearMcpFactories(): void {
    this.mcpServerFactories.clear();
  }

  /**
   * 0.2.13 — the type-specific operations a plugin declared in its
   * `backend.mcpServer` slot, as the host itself sees them.
   *
   * Reads `mcpServerFactories` — literally the map `buildMcpServers()` iterates —
   * so `GET /api/entities/:type/tools` and the MCP mount cannot disagree about
   * what a type can do. Deactivating a type through `config.entities` removes it
   * from `listEntities()`, `mountBackend` never registers its server, and the
   * operation disappears from BOTH renderings in the same breath. That is the
   * property being bought here; a separately-maintained list would not have it.
   *
   * The `${type}-tools` key is not a convention this method invented — it is
   * where `manifest-adapter` lowers the declarative slot, deriving the server
   * name from the type id rather than letting the plugin choose it.
   *
   * A type with no custom operations answers with an EMPTY LIST, not an error: a
   * plugin declaring no extra tools is the normal case (`dto`, `ui-view`,
   * `design-system` all do), not a misconfiguration.
   */
  listTypeTools(type: string): readonly McpToolDeclaration[] {
    const factory = this.mcpServerFactories.get(`${type}-tools`);
    if (!factory) return [];
    let server: unknown;
    try {
      server = factory();
    } catch (err) {
      // Same posture as buildMcpServers(): one broken plugin degrades to "its
      // tools are missing", never to a 500 on a route about a different type.
      console.warn(
        `[plugin-host] MCP server "${type}-tools" — factory threw while listing tools: ${(err as Error).message}`,
      );
      return [];
    }
    const tools = (server as { tools?: readonly McpToolDeclaration[] } | null)?.tools;
    return tools ?? [];
  }

  /**
   * Invoke one type-specific operation. The REST proxy is a PACKING layer, not a
   * second semantics: this calls the very handler the MCP channel calls, with
   * arguments validated by the very schema MCP validates against, and returns
   * its result unreshaped.
   *
   * Returns `undefined` when the type declares no such tool, so the caller can
   * answer `NOT_FOUND` with the list of the ones it does declare.
   */
  async callTypeTool(type: string, tool: string, args: Record<string, unknown>): Promise<unknown | undefined> {
    const found = this.listTypeTools(type).find((t) => t.name === tool);
    if (!found) return undefined;
    return found.handler(args, {});
  }

  entityExists(type: string, slug: string): boolean {
    // M29: slug is the sole identity. Prefer the registered entity service —
    // it may resolve an entity the raw row cannot express — and fall back to the
    // generated projection.
    //
    // 2.0.0: the fallback is the point. "Every active type exposes getBySlug"
    // stopped being true the moment a type could declare `data.schema` and ship
    // no `backend.service`, and this method answered `false` for those — so a
    // page's `<inline_mention/>` was never linked into `section_entity`, the
    // reference tools returned NOT_FOUND, and an AC verifying such an entity was
    // reported broken. All from one existence check, for an entity sitting in its
    // table the whole time.
    const service = this.entityServices.get(type) as
      | { getBySlug?: (slug: string) => unknown }
      | undefined;
    if (service?.getBySlug) return service.getBySlug(slug) != null;
    return this.rawReader?.getEntity(type, slug) != null;
  }

  registerEntityService(type: string, service: unknown): void {
    this.entityServices.set(type, service);
  }

  /**
   * 0.2.2 — the ONE door to a type's service. `null` covers both "inactive in
   * this project" and "contributed no `backend.service` slot"; callers that can
   * legitimately continue without a write door (restore) report a skip, callers
   * for which absence is a bug use `requireService`.
   *
   * The stored value is cast, not validated: `EntityServiceLike` is `Partial` on
   * both halves, so every registered service satisfies it structurally and the
   * caller narrows by probing the method it actually needs.
   */
  getEntityService(type: string): EntityServiceLike | null {
    if (!this.isActive(type)) return null;
    return (this.entityServices.get(type) as EntityServiceLike | undefined) ?? null;
  }

  requireService(type: string): EntityServiceLike {
    const service = this.getEntityService(type);
    if (!service) throw new Error(`entity service for type '${type}' not registered`);
    return service;
  }

  // ─── M17 snapshot helpers ────────────────────────────────────────────────

  snapshot(type: string, entity: unknown, reader: RawEntityReader): SnapshotData {
    return snapshotEntity(this, type, entity, reader);
  }

  restore(type: string, data: SnapshotData, ctx: RestoreContext): RestoreResult {
    return restoreEntity(this, type, data, ctx);
  }

  diff(type: string, a: SnapshotData, b: SnapshotData): EntityDiff {
    return diffEntity(this, type, a, b);
  }
}
