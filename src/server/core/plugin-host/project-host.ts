/**
 * M31: per-project plugin host. All mutable state that used to live in the
 * `pluginHost` singleton (activation sets, MCP factories, entity services)
 * is scoped to ONE ProjectContext — N projects in one process never share it.
 */

import { CLAUDE_CODE_RESERVED_MCP_SERVER_KEYS } from '@inharness-ai/agent-adapters/claude-code';
import type { McpServerFactory, McpToolDeclaration } from '../../../shared/plugin-host/mcp.js';
import type {
  BackendModule,
  ConsolidateConfig,
  ContributionSlot,
  EntityRenamedEvent,
  EntityServiceLike,
  MountContext,
  OverlayPluginRecord,
  PluginContribution,
  PluginRegistry,
  PoolDiagnostics,
  ProjectPluginHost,
  ProjectPluginOverlay,
  ShadowedType,
} from './types.js';
import type { PluginPartition, PluginUnknownStatus } from '../../../shared/plugin-host/types.js';
import type { PluginLoadRecord } from './loader.js';
import type {
  PluginCommandContribution,
  PluginManifest,
  PluginSubagentContribution,
} from '../../../shared/plugin-host/manifest.js';
import { pluginActivationFilterOf, type ProjectTypeEntry } from '../../project-types/registry.js';
import { readDisabledPlugins } from './disabled-plugins.js';
import type {
  EntityDiff,
  RestoreContext,
  RestoreResult,
  SnapshotData,
} from '../../serialization/types.js';
import { RawEntityReader } from '../../discovery/raw-entity-reader.js';
import { diffEntity, restoreEntity, snapshotEntity } from '../../serialization/snapshot.js';
import { isPluginToolConflict, PluginToolConflictError } from '../../plugin-runtime/create-mcp-server.js';
import {
  logToolRegistrationWarnings,
  toolRegistrationWarnings,
  type ToolRegistrationWarning,
} from './ref-warnings.js';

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
 *
 * 2.2.33 (M13 `g2q8gg1v`) — returns the `.tools` of the server it built (empty
 * when the factory failed or built no tool list), so the caller can raise the
 * registration warnings off the same single build.
 */
function assertDistinctToolNames(
  name: string,
  factory: () => McpServerFactory,
): readonly { readonly name: string; readonly operationClass?: unknown }[] {
  try {
    let server: unknown = factory();
    // A pre-0.1.133 thunk builds its server one call later.
    if (typeof server === 'function') server = (server as () => unknown)();
    const tools = (server as { tools?: unknown } | null | undefined)?.tools;
    return Array.isArray(tools)
      ? tools.filter((t): t is { name: string; operationClass?: unknown } => typeof t?.name === 'string')
      : [];
  } catch (err) {
    if (isPluginToolConflict(err)) {
      throw new PluginToolConflictError(`MCP server "${name}" — ${err.message.replace(`${err.code}: `, '')}`, name);
    }
    return [];
  }
}

/**
 * 2.2.26 (M13 `m13pool0`) — one plugin of a project's effective pool, after
 * shadowing: the layer it came from, the types it owns in THIS pool (a base
 * plugin loses the types an overlay module shadows) and its contributions.
 */
interface PoolPlugin {
  name: string;
  layer: 'base' | 'overlay';
  types: string[];
  contributes: PluginManifest['contributes'];
  /** Its editor commands. */
  commands: PluginCommandContribution[];
  /** Its subagents, after the loader's `contextTypes` admission. */
  subagents: PluginSubagentContribution[];
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 2.2.26 (M13 `m13actv0`, M33 `854vqiup`) — the axis-B status of one package
 * record outside the pool: `skipped` for want of trust is `untrusted`; any other
 * non-loaded status is carried as is. A `loaded` record says nothing about a
 * name outside the pool, so it gives no status.
 */
function poolStatusOf(record: PluginLoadRecord): Exclude<PluginUnknownStatus, 'unknown'> | null {
  if (record.status === 'loaded') return null;
  if (record.status === 'skipped' && record.code === 'PLUGIN_PROJECT_UNTRUSTED') return 'untrusted';
  return record.status;
}

/**
 * 2.2.26 (M13 `m13actv0`) — the axis-B status of a `disabledPlugins` name
 * outside the effective pool: the status of the package of the pool
 * diagnostics it names (base or overlay, by its manifest name or its package
 * id) — `skipped`, `incompatible`, `failed`, `untrusted`; `unknown` when the
 * workspace does not know it at all. Overlay records are consulted first —
 * they are this project's own. An overlay record refused for want of trust
 * carries no manifest name (no code ran), so it is also matched by the name
 * its `package.json` declares (`overlayDeclaredNames`): the consent gates the
 * entry into the pool, and before it the plugin is `untrusted`, never an error.
 */
function unknownStatusOf(name: string, diagnostics: PoolDiagnostics | undefined): PluginUnknownStatus {
  const declared = diagnostics?.overlayDeclaredNames ?? {};
  const overlayRecords = (diagnostics?.overlay ?? []).map((record) => ({ record, declaredName: declared[record.package] }));
  const baseRecords = (diagnostics?.base ?? []).map((record) => ({ record, declaredName: undefined as string | undefined }));
  for (const { record, declaredName } of [...overlayRecords, ...baseRecords]) {
    if (record.manifestName !== name && record.package !== name && declaredName !== name) continue;
    const status = poolStatusOf(record);
    if (status) return status;
  }
  return 'unknown';
}

export class ProjectPluginHostImpl implements ProjectPluginHost {
  /** Types contributed by an active plugin — empty without the `entities` capability. */
  private readonly activeTypes = new Set<string>();
  /** The project's plugin partition, computed once at construction (pure per context). */
  private readonly plugins: PluginPartition['plugins'];
  /** Names of the active plugins (`listContributions` default). */
  private readonly activeNames: ReadonlySet<string>;
  /** Names of the offer — pool − `disabledPlugins`, before the type filter. */
  private readonly offerNames: ReadonlySet<string>;
  /** Whether the project type has the `entities` subject. */
  private readonly hasEntities: boolean;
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

  // 2.2.33 (M13 `g2q8gg1v`) — the registration warnings `mountBackend` raised
  // for the tools of the plugin servers it built (see `toolRegistrationWarnings`).
  private readonly toolWarnings: ToolRegistrationWarning[] = [];

  toolRegistrationWarnings(): readonly ToolRegistrationWarning[] {
    return this.toolWarnings;
  }

  /**
   * 2.2.26 (M13 `m13pool0`, `m13actv0`, `m13plset`) — activation per plugin,
   * computed once here, in the order the spec fixes:
   *
   * 1. `effective_pool = base ∪ overlay`. The overlay shadows the base: by
   *    type (an overlay module wins the type, so the base plugin no longer owns
   *    it in this pool) and by plugin name (an overlay plugin named like a base
   *    one replaces it). Built-in envelopes are base plugins like any other.
   * 2. `offer = effective_pool − disabledPlugins`, the names matched after
   *    shadowing. A name outside the pool is kept and reported, never an error.
   * 3. `active = filter(offer)` — the project type's activation filter fed with
   *    the values of its keys read off `config`; `null` filter passes all.
   *
   * A type is active iff an active plugin contributed it. In a project type
   * without the `entities` subject no type is active (non-entity
   * contributions of active plugins are unaffected).
   */
  constructor(
    private readonly registry: PluginRegistry,
    config: ConsolidateConfig,
    projectType: ProjectTypeEntry,
    private readonly overlay?: ProjectPluginOverlay,
    diagnostics?: PoolDiagnostics,
  ) {
    for (const m of overlay?.listLocal() ?? []) {
      this.overlayModules.set(m.type, m);
    }
    const pool = this.effectivePool();
    const poolByName = new Map(pool.map((p) => [p.name, p]));

    const disabledNames = new Set(readDisabledPlugins(config));
    const disabled: string[] = [];
    const unknown: PluginPartition['plugins']['unknown'] = [];
    for (const name of disabledNames) {
      if (poolByName.has(name)) disabled.push(name);
      else unknown.push({ name, status: unknownStatusOf(name, diagnostics) });
    }
    if (unknown.length > 0) {
      console.warn(
        `[plugin-host] disabledPlugins: ${unknown.map((u) => `"${u.name}"`).join(', ')} ` +
          `not in the effective plugin pool — kept in the config, nothing to disable`,
      );
    }

    const filter = pluginActivationFilterOf(projectType);
    const keyValues: Record<string, unknown> = {};
    for (const key of filter?.keys ?? []) keyValues[key] = config[key];

    const active: string[] = [];
    const offer: string[] = [];
    const filtered: { name: string; reason: string }[] = [];
    for (const plugin of pool) {
      if (disabledNames.has(plugin.name)) continue;
      offer.push(plugin.name);
      const verdict = filter ? filter.predicate({ contributes: plugin.contributes }, keyValues) : { pass: true as const };
      if (verdict.pass) active.push(plugin.name);
      else filtered.push({ name: plugin.name, reason: verdict.reason });
    }

    this.activeNames = new Set(active);
    this.offerNames = new Set(offer);
    const hasEntities = projectType.capabilities.subjects.includes('entities');
    this.hasEntities = hasEntities;
    if (hasEntities) {
      for (const name of active) {
        for (const type of poolByName.get(name)!.types) this.activeTypes.add(type);
      }
    }

    this.plugins = {
      active: active.sort(byName),
      disabled: disabled.sort(byName),
      filtered: filtered.sort((a, b) => byName(a.name, b.name)),
      unknown: unknown.sort((a, b) => byName(a.name, b.name)),
    };
  }

  /**
   * The effective pool of THIS context as plugins (step 1 of `m13pool0`): the
   * base records minus those an overlay plugin of the same name shadows, each
   * keeping only the types no overlay module shadows, then the overlay plugins.
   *
   * Shadowing by NAME drops the whole base record: a type that base plugin
   * contributed and the same-named overlay plugin does not re-contribute stays
   * in `listAvailable()` (the base registry still holds its module) but has no
   * owner in this pool, so no active plugin contributed it and it lands in
   * `types.inactive`. The overlay plugin replaces the base one as a whole,
   * with all its contributions.
   *
   * An overlay plugin's commands and subagents are the entries of its
   * `contributes` that the overlay admitted (`listCommands()` /
   * `listSubagents()`, matched by identity), so the loader's `contextTypes`
   * admission holds per plugin as it does for a base record.
   */
  private effectivePool(): PoolPlugin[] {
    const overlayPlugins = this.overlayPlugins();
    const overlayNames = new Set(overlayPlugins.map((p) => p.name));
    const base: PoolPlugin[] = this.registry
      .listPluginRecords()
      .filter((r) => !overlayNames.has(r.name))
      .map((r) => ({
        name: r.name,
        layer: 'base' as const,
        types: r.contributedTypes.filter((t) => !this.overlayModules.has(t)),
        contributes: r.contributes ?? {},
        commands: r.commands ?? [],
        subagents: r.subagents ?? [],
      }));
    const admittedCommands = new Set<object>(this.overlay?.listCommands() ?? []);
    const admittedSubagents = new Set<object>(this.overlay?.listSubagents() ?? []);
    const local: PoolPlugin[] = overlayPlugins.map((p) => ({
      name: p.name,
      layer: 'overlay' as const,
      types: p.contributedTypes.filter((t) => this.overlayModules.has(t)),
      contributes: p.contributes ?? {},
      commands: (p.contributes?.commands ?? []).filter((c) => admittedCommands.has(c)),
      subagents: (p.contributes?.subagents ?? []).filter((s) => admittedSubagents.has(s)),
    }));
    return [...base, ...local];
  }

  /**
   * The overlay's plugins: `listPlugins()`, which the real overlay loader
   * always provides (one record per loaded trusted package, by manifest name).
   * The fallback — modules grouped by source path, one plugin per
   * `origin(type)` named by it — serves only hand-rolled test overlays.
   */
  private overlayPlugins(): OverlayPluginRecord[] {
    if (!this.overlay) return [];
    const listed = this.overlay.listPlugins?.();
    if (listed) return listed;
    const byOrigin = new Map<string, OverlayPluginRecord>();
    for (const type of this.overlayModules.keys()) {
      const name = this.overlay.origin(type) || type;
      const entry = byOrigin.get(name) ?? { name, contributedTypes: [], contributes: {} };
      entry.contributedTypes.push(type);
      byOrigin.set(name, entry);
    }
    return [...byOrigin.values()];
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

  /**
   * 2.2.26 (M13 `5brtfqmb`, `m13plset`) — every slot follows plugin activity:
   * only plugins of the chosen set (active by default, the offer on request)
   * contribute, commands and subagents included.
   *
   * Read by pull over the CURRENT effective pool, filtered by the names
   * computed at construction: a plugin unregistered from the pool contributes
   * nothing from the next call on, with no teardown step here.
   *
   * Subagents are CONCATENATED in pool order — base first, then the overlay —
   * and not deduped by their `name`: that is resolved downstream with
   * first-by-discovery wins. Project-local plugins contribute on equal footing
   * with npm-installed ones; the host's own built-in names are reserved
   * against both by the resolver.
   */
  listContributions<S extends ContributionSlot>(
    slot: S,
    from: 'active' | 'offer' = 'active',
  ): PluginContribution<S>[] {
    const names = from === 'offer' ? this.offerNames : this.activeNames;
    const out: PluginContribution<S>[] = [];
    for (const plugin of this.effectivePool()) {
      if (!names.has(plugin.name)) continue;
      for (const contribution of this.slotOf(plugin, slot)) {
        out.push({ plugin: plugin.name, contribution } as PluginContribution<S>);
      }
    }
    return out;
  }

  /** One plugin's contributions in `slot`. */
  private slotOf(plugin: PoolPlugin, slot: ContributionSlot): readonly unknown[] {
    switch (slot) {
      case 'entities':
        // Same rule as `listEntities()`: no type without the `entities` subject.
        if (!this.hasEntities) return [];
        return plugin.types.map((t) => this.getAvailable(t)).filter((m): m is BackendModule => m != null);
      case 'skills':
        return plugin.contributes.skills ?? [];
      case 'writingStyles':
        return plugin.contributes.writingStyles ?? [];
      case 'subagents':
        return plugin.subagents;
      case 'commands':
        return plugin.commands;
      case 'frontend':
        return [{ name: plugin.name, layer: plugin.layer }];
      default:
        return [];
    }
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
    return this.activeTypes.has(type) && this.getAvailable(type) != null;
  }

  partition(): PluginPartition {
    const active = this.listEntities().map((m) => m.type);
    const inactive = this.listAvailable()
      .filter((m) => !this.isActive(m.type))
      .map((m) => m.type);
    return {
      plugins: {
        active: [...this.plugins.active],
        disabled: [...this.plugins.disabled],
        filtered: this.plugins.filtered.map((f) => ({ ...f })),
        unknown: this.plugins.unknown.map((u) => ({ ...u })),
      },
      types: { active, inactive },
    };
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
      //
      // 2.2.33 (M13 `g2q8gg1v`) — the same build yields the warnings for a tool
      // with no `operationClass` and for a `'read'` tool named with a write
      // verb: logged once here and kept for the package record of
      // `/_meta/plugins`. They never throw and never change the tool's cell.
      const raised: ToolRegistrationWarning[] = [];
      for (const [name, factory] of this.mcpServerFactories) {
        if (known.has(name)) continue;
        const tools = assertDistinctToolNames(name, factory);
        raised.push(...toolRegistrationWarnings(name, tools, { type: m.type, layer }));
      }
      logToolRegistrationWarnings(raised);
      this.toolWarnings.push(...raised);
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
   * what a type can do. Deactivating a type (its plugin in `disabledPlugins`) removes it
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
