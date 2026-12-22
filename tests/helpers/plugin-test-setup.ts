/**
 * 2.1.20 (M33 `ywud56l6`) — the host repo's internal, unpublished test setup for
 * the built-in envelopes.
 *
 * A built-in envelope's tests (`plugins/<name>/test/**`) reach a running host
 * only through here, by the alias `@c4s-internal/plugin-test-setup` that the
 * root `vitest.config.ts` and each envelope's own `vitest.config.ts` resolve to
 * this file. Host tests import it by its path.
 *
 * Not a contract: the package neither ships nor exports it (`files` has no
 * `tests/`, `exports` has no `./plugin-testing` — the published harness of
 * 2.1.17 is withdrawn; M33 `m33l11sc` keeps it as an intent, not a contract),
 * and a plugin outside the repository has no counterpart today. Moving an
 * envelope out of the repo changes no import in its tests (the alias stays), but
 * the tests have to be re-wired to whatever the host publishes by then.
 *
 * `createPluginTestApp(manifests)` stands a REAL host up in this process on a
 * throwaway project. Fidelity, and where it stops:
 *   - every manifest registers through `registry.registerPlugin(manifest)` — the
 *     registration point and fan-out the loader uses — next to the built-in
 *     envelopes (`loadBuiltinEnvelopes`), exactly as `startServer` lays the
 *     catalog out;
 *   - the project context is built by `buildProjectContext`, the runtime's own
 *     build, not by a test-only composition;
 *   - the host-owned `@c4s/plugin-runtime` resolver is installed the way the
 *     loader installs it (same latch, same fallback when the runtime has no
 *     module hooks);
 *   - NOT reproduced: discovery, the dynamic import of a package, the
 *     `hostApiVersion` / `engines` gate, the trust gate, hot reload;
 *   - the file-watch runtime observes the disk through the real fs provider
 *     unless `{ fsEvents: false }` is passed — then no provider event arrives
 *     at all and `runWatchChain` is the only trigger of the file-watch chain,
 *     which makes a test of that chain independent of when (and whether) the
 *     provider reports a change under the load of the fork pool.
 *
 * Lifetime: one instance = one temporary project with its own context, db handle
 * and broadcast buffer. `createPluginTestApp` returns once the context's
 * background boot work has settled, and `cleanup()` disposes the context
 * (watchers, MCP factories, db handle) and only then removes the temporary
 * directory — nothing of the instance runs or logs after it resolves. The db
 * handle is for test assertions only and is never put on a plugin's
 * `MountContext`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type Database from 'better-sqlite3';
import type { PluginManifest } from '../../src/shared/plugin-host/manifest.js';
import type { WsEvent } from '../../src/shared/types.js';
import { PluginRegistryImpl } from '../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes, type PluginLoadRecord } from '../../src/server/core/plugin-host/loader.js';
import { installPluginRuntimeResolver } from '../../src/server/core/plugin-host/plugin-runtime-resolver.js';
import type { CrudFacade, ProjectPluginHost } from '../../src/server/core/plugin-host/types.js';
import type { GitService } from '../../src/server/services/git.js';
import { FileWatchRuntime, type ScopedWatchRegistrar, type WatchOrigin, type WatchScope } from '../../src/server/fs/watcher.js';
import { errorHandler } from '../../src/server/routes/errors.js';
import { hostProjectTypeRegistry } from '../../src/server/project-types/registry.js';
import { bootstrapProject } from '../../src/server/workspace/bootstrap.js';
import { buildProjectContext } from '../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../src/server/workspace/registry.js';
import type { WorkspaceRecord } from '../../src/server/workspace/types.js';
import type { WsGateway } from '../../src/server/ws/gateway.js';

// Same resolver, same latch as the loader (`loadWorkspacePlugins`). At module
// evaluation, not only in `createPluginTestApp`: the manifests are the harness's
// INPUT, so the plugin module that exports them is imported before the call —
// and its bare `@c4s/plugin-runtime` import has to resolve by then.
installPluginRuntimeResolver();

/**
 * 2.1.118 — host functions an envelope test asserts its declarations against:
 * the host's slug evaluator, the generated projection's table naming and the
 * system-prompt assembly. Re-exported here so an envelope test reaches them
 * through the internal setup alias, never by a relative path out of its package.
 */
export { evaluateSlugPattern } from '../../src/shared/plugin-host/slug-pattern.js';
export { mainTableOf } from '../../src/server/db/projection.js';
export { buildSystemPrompt } from '../../src/server/services/chat-context.js';

/** Workspace name of every harness registry — each instance has its own home. */
const HARNESS_WORKSPACE = 'plugin-test';

export interface PluginTestApp {
  /** The HTTP application: the project's routes under `baseUrl`, as the server mounts them. */
  app: express.Express;
  /** The temporary project's stored id. */
  projectId: string;
  /** `/api/projects/<projectId>` — the prefix every project route (and a plugin frontend's fetch) uses. */
  baseUrl: string;
  /** Entity CRUD — the same write door the plugin's `MountContext.crud` is. */
  crud: CrudFacade;
  /** The project's plugin host facade (activation, entity modules, services). */
  host: ProjectPluginHost;
  /** 2.1.77 (M44 `1j39ajh8`): the context-type registry of the project (`ProjectContext.contextTypes`). */
  contextTypes: readonly string[];
  /** The temporary project's working directory. */
  cwd: string;
  /** The project database — for test assertions only; never on a plugin's `MountContext`. */
  db: Database.Database;
  /**
   * 2.1.158 (M28 `3buwjux7`): the context's git service. The git routes are
   * process-level (`/api/git/*`, mounted once per process, not under
   * `baseUrl`), so a suite that needs them mounts `gitRouter` over this service.
   */
  gitService: GitService | undefined;
  /** Every WS event the project broadcast, in order. Clear it with `broadcasts.length = 0`. */
  broadcasts: WsEvent[];
  /**
   * Run the file-watch reaction chain (M40 `runChain`) for a `change` of
   * `relPath` in the context's mounted `source`, with the given origin — the
   * same subscribers, phases and order a provider event dispatches, without a
   * provider and without the self-write suppression gate (that gate and the
   * provider's delivery are M40's own suites). Resolves once every phase has
   * settled.
   */
  runWatchChain: (source: string, relPath: string, origin: WatchOrigin) => Promise<void>;
  /**
   * The M40 sources the context has mounted right now, each with the directory
   * it observes — what a provider event (or `runWatchChain`) can reach.
   */
  mountedSources: () => Array<{ source: string; dir: string }>;
  /**
   * Disposes the context (watchers, MCP factories, db handle) and only then removes
   * the temporary directory. When it resolves nothing of this instance is running
   * or logging. Idempotent.
   */
  cleanup: () => Promise<void>;
}

/**
 * Stand a host up in this process on a temporary project, with `manifests`
 * registered next to the built-in types and envelopes and active without any
 * configuration: the project disables no plugin in `disabledPlugins`, and in a
 * type whose activation filter reads `writingStyle` (the Specification) the
 * project's `writingStyle` is a style the passed manifests contribute, so the
 * filter passes every one of them (built-ins keep their default activation).
 *
 * A manifest the registration point rejects is rejected here with the SAME
 * error `registry.registerPlugin` raises under the loader (the loader records
 * that error's message as `PLUGIN_INVALID_MANIFEST`); nothing is left on disk.
 */
export async function createPluginTestApp(
  manifests: PluginManifest[],
  /**
   * `projectType` — 2.1.77: the type of the harness project, given on the
   * new-project path (absent = `spec`), so a suite can build the context of a
   * type without some capability. `beforeBuild` — 2.1.89: runs on the bootstrapped
   * project directory before the context is built (e.g. a hand edit of `config.json`);
   * 2.1.158: it also gets the harness registry, the workspace view and the
   * project id (e.g. to seed the project's slot database). `projectWrites` —
   * 2.1.158: `'none'` builds the context as the background build does (M31
   * `m31ctx001`); absent = the build that follows an activation.
   */
  opts: {
    fsEvents?: boolean;
    projectType?: string;
    projectWrites?: 'allowed' | 'none';
    beforeBuild?: (
      cwd: string,
      setup: { registry: WorkspaceRegistry; workspace: WorkspaceRecord; projectId: string },
    ) => void;
  } = {},
): Promise<PluginTestApp> {
  installPluginRuntimeResolver();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-plugin-test-'));
  const removeTmp = () => fs.rmSync(tmp, { recursive: true, force: true });

  try {
    // The process-wide catalog, laid out as `startServer` lays it out: the
    // built-in envelopes, then the packages — here, the manifests under test,
    // through the loader's registration point.
    const pluginRegistry = new PluginRegistryImpl();
    const envelopeLoad = await loadBuiltinEnvelopes(pluginRegistry);
    let records: PluginLoadRecord[] = [...envelopeLoad.records];
    for (const manifest of manifests) {
      // An envelope's own suite hands in the manifest of the envelope already
      // loaded from its built bundle. It is the same package, so it REPLACES the
      // loaded version (as a reload does: unregister, then register) — the base
      // allows no second contribution of a type (2.1.63, `PLUGIN_TYPE_CONFLICT`).
      if (pluginRegistry.listPluginRecords().some((r) => r.name === manifest.name)) {
        pluginRegistry.unregisterPlugin(manifest.name);
        records = records.filter((r) => r.manifestName !== manifest.name);
      }
      // Not caught: the registration point's own error IS the harness's answer.
      pluginRegistry.registerPlugin(manifest);
      records.push({
        package: manifest.name,
        status: 'loaded',
        layer: 'base',
        manifestName: manifest.name,
        manifestVersion: manifest.version,
        contributedTypes: (manifest.contributes.entities ?? []).map((e) => e.type),
      });
    }

    // A registry in a throwaway home: the db slot, `workspaces.json` and the
    // project record never touch the developer's `~/.claude4spec`.
    const registry = new WorkspaceRegistry(path.join(tmp, 'home'));
    let workspace = registry.selectOrCreate({ name: HARNESS_WORKSPACE });
    const cwd = path.join(tmp, 'project');
    const projectType = opts.projectType ?? 'spec';
    const { project } = bootstrapProject(registry, workspace, cwd, undefined, projectType);
    workspace = registry.getWorkspace(HARNESS_WORKSPACE) ?? workspace;
    // 2.2.26 (M13 `m13actv0`): the passed manifests are active with no extra
    // configuration — the project disables none, and the type's activation
    // filter is fed so that it passes them. Before `beforeBuild`, so a suite
    // that hand-edits the config still has the last word.
    selectWritingStyleOfManifests(project.cwd, projectType, manifests);
    opts.beforeBuild?.(project.cwd, { registry, workspace, projectId: project.id });

    // Captured broadcasts: the project's room (services, routes, the crud door)
    // and the file-watch runtime's events, in arrival order.
    const broadcasts: WsEvent[] = [];
    const gateway = {
      broadcast: (_projectId: string, event: WsEvent) => void broadcasts.push(event),
      emit: (event: WsEvent) => void broadcasts.push(event),
      closeRoom: () => {},
    } as unknown as WsGateway;
    const watchRuntime = new ScopeRecordingWatchRuntime({
      fsEvents: opts.fsEvents,
      broadcaster: { broadcast: (_scope, event) => void broadcasts.push(event) },
    });

    const ctx = await buildProjectContext({
      registry,
      pluginRegistry,
      pluginRecords: records,
      // The harness lists no workspace package, so no workspace root is ever asked for.
      frontendBase: { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null },
      workspace,
      projectId: project.id,
      cwd: project.cwd,
      gateway,
      watchRuntime,
      mode: 'prod',
      ...(opts.projectWrites ? { projectWrites: opts.projectWrites } : {}),
    });

    // The context's boot passes (section/todos/link indexers, file-version and
    // frontmatter baselines, sidebar rebuild) run in the background; the server
    // serves without waiting. The harness waits: a test starts on a settled
    // project, and no boot pass is still reading the directory when a test that
    // never touched it cleans up right away.
    try {
      await ctx.bootSettled;
    } catch (err) {
      await ctx.dispose().catch(() => {});
      await watchRuntime.close().catch(() => {});
      throw err;
    }

    // The context registers under exactly one scope (`context:<id>#<instance>`).
    const [watchScope] = watchRuntime.scopes;
    if (!watchScope || watchRuntime.scopes.length !== 1) {
      throw new Error(`plugin-test-setup: expected one watch scope, got ${watchRuntime.scopes.length}`);
    }

    const baseUrl = `/api/projects/${project.id}`;
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(baseUrl, ctx.router);
    app.use('/api', errorHandler);

    let cleaned = false;
    return {
      app,
      projectId: project.id,
      baseUrl,
      crud: ctx.crud,
      host: ctx.pluginHost,
      contextTypes: ctx.contextTypes,
      cwd: project.cwd,
      db: ctx.db.handle,
      gitService: ctx.gitService,
      broadcasts,
      runWatchChain: async (source, relPath, origin) => {
        await watchRuntime.runChain(watchScope, source, relPath, 'change', origin);
      },
      mountedSources: () => watchRuntime.mountsOf(watchScope),
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        try {
          // Already settled by the time the instance was handed out; awaited
          // again so the order "background work over → dispose → remove the
          // directory" holds by construction, not by the call above.
          await ctx.bootSettled;
          await ctx.dispose();
          await watchRuntime.close();
        } finally {
          removeTmp();
        }
      },
    };
  } catch (err) {
    removeTmp();
    throw err;
  }
}

/**
 * 2.2.26 (M13 `m13actv0`, M58 `d4zumign`): a project type whose plugin
 * activation filter reads `writingStyle` (the Specification) rejects a plugin
 * contributing writing styles unless one of its styles is the project's
 * `writingStyle`. When passed manifests contribute styles, the harness writes
 * into the bootstrapped `config.json` a style slug every one of them
 * contributes, so the filter passes each. The key holds one slug, so manifests
 * contributing disjoint style sets cannot all be active in such a type: that is
 * refused here, naming them — pass `projectType` of a type without a filter, or
 * open one harness per manifest. A type without such a filter writes nothing.
 */
function selectWritingStyleOfManifests(cwd: string, projectType: string, manifests: PluginManifest[]): void {
  const filter = hostProjectTypeRegistry().get(projectType)?.pluginActivationFilter;
  if (!filter?.keys.includes('writingStyle')) return;
  const styled = manifests.filter((m) => (m.contributes.writingStyles ?? []).length > 0);
  if (styled.length === 0) return;
  const slugSets = styled.map((m) => new Set((m.contributes.writingStyles ?? []).map((s) => s.slug)));
  const common = [...slugSets[0]!].find((slug) => slugSets.every((set) => set.has(slug)));
  if (common === undefined) {
    throw new Error(
      `plugin-test-setup: project type "${projectType}" activates a writing-style plugin only when one of its ` +
        `styles is the project's writingStyle; the passed manifests ${styled.map((m) => `"${m.name}"`).join(', ')} ` +
        `share no style, so they cannot all be active — pass a projectType without an activation filter or one manifest per harness`,
    );
  }
  const configFile = path.join(cwd, '.claude4spec', 'config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(configFile, JSON.stringify({ ...config, writingStyle: common }, null, 2) + '\n');
}

/** The runtime, recording the scope the context registers under — `runWatchChain` needs it. */
class ScopeRecordingWatchRuntime extends FileWatchRuntime {
  readonly scopes: WatchScope[] = [];

  private readonly mountDirs = new Map<WatchScope, Map<string, string>>();

  override scoped(scope: WatchScope): ScopedWatchRegistrar {
    this.scopes.push(scope);
    return super.scoped(scope);
  }

  override mountSource(opts: Parameters<FileWatchRuntime['mountSource']>[0]): void {
    super.mountSource(opts);
    const dirs = this.mountDirs.get(opts.scope) ?? new Map<string, string>();
    dirs.set(opts.source, opts.dir);
    this.mountDirs.set(opts.scope, dirs);
  }

  override async unmountSource(source: string, scope: WatchScope): Promise<void> {
    this.mountDirs.get(scope)?.delete(source);
    await super.unmountSource(source, scope);
  }

  /** The sources mounted in `scope`, with their observed directories. */
  mountsOf(scope: WatchScope): Array<{ source: string; dir: string }> {
    return [...(this.mountDirs.get(scope) ?? new Map<string, string>())]
      .filter(([source]) => this.isMounted(source, scope))
      .map(([source, dir]) => ({ source, dir }));
  }
}
