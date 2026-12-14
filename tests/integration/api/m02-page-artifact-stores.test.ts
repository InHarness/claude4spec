import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import type { PluginLoadRecord } from '../../../src/server/core/plugin-host/loader.js';
import { FileWatchRuntime, type WatchScope } from '../../../src/server/fs/watcher.js';
import { artifactSource, pageSource } from '../../../src/server/fs/sources.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { writeConfig } from '../../../src/server/config.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import type { Root } from '../../../src/shared/types.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.1.118 — the atomized M02 criteria whose observable is the BUILD of a real
 * `ProjectContext` (M31): when the page and chat-artifact stores come into
 * being, from what, and what they feed (the shared M17 `FileVersionService` on
 * the project slot's database handle). The files are on disk before the build;
 * the boot baseline of every store (`bootSettled`) writes one `create` version
 * per file through that one service, so the `file_version` rows of the slot
 * database are what each store fed.
 *
 * Every test builds its own project (its own slot database), so the rows each
 * test reads were written by that test's own build. The watch runtime runs
 * without fs events: a file added while a context lives is driven through the
 * reaction chain with `flush(scope, source, relPath, 'add')`, deterministically.
 *
 * The mount-level half (facade over primitive, separate artifact stores) is in
 * `src/server/workspace/root-registry-runtime.test.ts`.
 */
describe('M02 page and chat-artifact stores on a real ProjectContext build (2.1.118)', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let httpServer: http.Server;
  let gateway: WsGateway;
  let watchRuntime: FileWatchRuntime;
  let pluginRegistry: PluginRegistryImpl;
  let pluginRecords: PluginLoadRecord[];
  let scopedSpy: { mock: { calls: Array<[WatchScope]> } };
  const open: ProjectContext[] = [];
  /** The watch scope each context instance was built with. */
  const scopeOf = new Map<ProjectContext, WatchScope>();

  interface Fixture {
    project: ProjectRecord;
    cwd: string;
  }

  const PAGES_ROOT: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
  const ADR_ROOT: Root = { id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages', builtin: false };

  /** A fresh project with one file per store on disk, before any build. */
  function freshProject(name: string): Fixture {
    const cwd = path.join(home, name);
    const project = bootstrapFixture(registry, workspace, cwd).project;
    workspace = registry.getWorkspace('default')!;
    const fx = { project, cwd };
    write(fx, 'pages/intro.md', '# Intro\n\nBody.\n');
    write(fx, 'docs/adr/0001.md', '# ADR 1\n\nBody.\n');
    write(
      fx,
      '.claude4spec/briefs/b1.md',
      '---\ntype: brief\nfrom_release: initial\nto_release: 1.0.0\nroots: [pages]\ngenerated_at: 2026-01-01T00:00:00.000Z\nimplemented: false\n---\n\n# Brief\n',
    );
    write(
      fx,
      '.claude4spec/patches/p1.md',
      '---\ntype: patch\nbrief: b1.md\npatch_kind: drift\ncreated_at: 2026-01-01T00:00:00.000Z\ncreated_by: rest\napplied: false\n---\n\n# Patch\n',
    );
    write(fx, '.claude4spec/plans/plan-1.md', '---\ntype: plan\n---\n\n# Plan\n');
    return fx;
  }

  async function build({ project, cwd }: Fixture): Promise<ProjectContext> {
    const callsBefore = scopedSpy.mock.calls.length;
    const ctx = await buildProjectContext({
      registry,
      pluginRegistry,
      pluginRecords,
      frontendBase: { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null },
      workspace,
      projectId: project.id,
      cwd,
      gateway,
      watchRuntime,
      mode: 'prod',
    });
    open.push(ctx);
    const scopes = scopedSpy.mock.calls.slice(callsBefore).map((call: [WatchScope]) => call[0]);
    expect(scopes).toHaveLength(1);
    expect(scopes[0]!.startsWith(`context:${project.id}#`)).toBe(true);
    scopeOf.set(ctx, scopes[0]!);
    await ctx.bootSettled;
    return ctx;
  }

  async function dispose(ctx: ProjectContext): Promise<void> {
    open.splice(open.indexOf(ctx), 1);
    await ctx.dispose();
  }

  /** The `file_version` rows of the context's slot database, as `rootId:path`. */
  function versionKeys(ctx: ProjectContext): string[] {
    const rows = ctx.db.handle
      .prepare(`SELECT rootId, path FROM file_version ORDER BY rootId, path`)
      .all() as Array<{ rootId: string; path: string }>;
    return rows.map((r) => `${r.rootId}:${r.path}`);
  }

  function write(fx: Fixture, rel: string, content: string): void {
    const abs = path.join(fx.cwd, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m02-stores-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    workspace = registry.selectOrCreate({ name: 'default' });

    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    // No fs events: the only trigger of a live reaction is `flush`.
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} }, fsEvents: false });
    scopedSpy = vi.spyOn(watchRuntime, 'scoped');
  }, 60_000);

  afterAll(async () => {
    for (const ctx of open.splice(0)) await ctx.dispose();
    await watchRuntime.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('[ac:ac-trzy-pary-pagesservice-pageswatcher-3] the stores are built with the ProjectContext from the project config\'s { rootId, dir }, not at process start', async () => {
    // ASSUMPTION:dev-0017 — the chat-artifact roots take fixed dirs from code
    // (`.claude4spec/{briefs,patches,plans}`), not from config keys; the user
    // roots take `{ id, dir }` from `config.roots[]`.
    const fx = freshProject('project-3');
    writeConfig(fx.cwd, { roots: [PAGES_ROOT] });

    // The process (plugin registry, watch runtime, gateway) is up, and no
    // project store has captured anything: the project has no context yet.
    expect(fs.existsSync(path.join(registry.slotDir(workspace, fx.project.id), 'db.sqlite'))).toBe(false);

    const first = await build(fx);
    const firstKeys = versionKeys(first);
    expect(firstKeys).toContain('pages:intro.md');
    expect(firstKeys).toEqual(
      expect.arrayContaining(['briefs:b1.md', 'patches:p1.md', 'plans:plan-1.md']),
    );
    // `docs/adr` holds a page, but no config root names it: no store on it.
    expect(firstKeys.some((k) => k.startsWith('adr:'))).toBe(false);
    expect(firstKeys.some((k) => k.includes('0001.md'))).toBe(false);
    await dispose(first);

    // The same process, a config naming `{ id: 'adr', dir: 'docs/adr' }`: the
    // NEXT context build mounts a store on that dir under that rootId.
    writeConfig(fx.cwd, { roots: [PAGES_ROOT, ADR_ROOT] });
    const second = await build(fx);
    expect(versionKeys(second)).toContain('adr:0001.md');
    await dispose(second);
  });

  it('[ac:ac-trzy-pary-pagesservice-pageswatcher-4] every page and chat-artifact store feeds the one M17 FileVersionService on the project slot\'s database handle', async () => {
    const fx = freshProject('project-4');
    writeConfig(fx.cwd, { roots: [PAGES_ROOT, ADR_ROOT] });
    // A fresh project: no slot database yet, so every row below is this build's.
    expect(fs.existsSync(path.join(registry.slotDir(workspace, fx.project.id), 'db.sqlite'))).toBe(false);
    const ctx = await build(fx);

    // The handle is the project slot's database file.
    expect(path.resolve(ctx.db.handle.name)).toBe(
      path.resolve(registry.slotDir(workspace, fx.project.id), 'db.sqlite'),
    );
    // One table on that handle holds the versions of every store: the two Page
    // Roots and the three chat-artifact stores.
    const keys = versionKeys(ctx);
    for (const key of ['pages:intro.md', 'adr:0001.md', 'briefs:b1.md', 'patches:p1.md', 'plans:plan-1.md']) {
      expect(keys, key).toContain(key);
    }
    const rootIds = new Set(keys.map((k) => k.slice(0, k.indexOf(':'))));
    expect([...rootIds].sort()).toEqual(expect.arrayContaining(['adr', 'briefs', 'pages', 'patches', 'plans']));

    // A file added while the context lives is captured on the same handle: the
    // add is driven through each store's reaction chain on the context's scope.
    expect(keys).not.toContain('adr:0002.md');
    expect(keys).not.toContain('briefs:b2.md');
    write(fx, 'docs/adr/0002.md', '# ADR 2\n');
    write(fx, '.claude4spec/briefs/b2.md', '---\ntype: brief\nfrom_release: 1.0.0\nto_release: 1.0.1\nroots: [pages]\ngenerated_at: 2026-01-02T00:00:00.000Z\nimplemented: false\n---\n\n# Brief 2\n');
    const scope = scopeOf.get(ctx)!;
    await watchRuntime.flush(scope, pageSource('adr'), '0002.md', 'add');
    await watchRuntime.flush(scope, artifactSource('brief'), 'b2.md', 'add');
    expect(versionKeys(ctx)).toEqual(expect.arrayContaining(['adr:0002.md', 'briefs:b2.md']));
    await dispose(ctx);
  });

  it('[ac:ac-trzy-pary-pagesservice-pageswatcher-5] the file versions of chat artifacts carry the rootId of their artifact root: briefs, patches, plans', async () => {
    // ASSUMPTION:dev-0018 — since 2.1.8 (migration 057) a chat-artifact version
    // carries the id of its system root, `briefs` / `patches` / `plans`; the old
    // markers `brief` / `patch` / `plan` are never written.
    const fx = freshProject('project-5');
    writeConfig(fx.cwd, { roots: [PAGES_ROOT] });
    // A fresh project: no slot database yet, so every row below is this build's.
    expect(fs.existsSync(path.join(registry.slotDir(workspace, fx.project.id), 'db.sqlite'))).toBe(false);
    const ctx = await build(fx);
    const rows = ctx.db.handle
      .prepare(`SELECT rootId, path FROM file_version WHERE path IN ('b1.md', 'p1.md', 'plan-1.md')`)
      .all() as Array<{ rootId: string; path: string }>;
    const rootIdOf = (p: string) => [...new Set(rows.filter((r) => r.path === p).map((r) => r.rootId))];
    expect(rootIdOf('b1.md')).toEqual(['briefs']);
    expect(rootIdOf('p1.md')).toEqual(['patches']);
    expect(rootIdOf('plan-1.md')).toEqual(['plans']);
    const all = ctx.db.handle.prepare(`SELECT DISTINCT rootId FROM file_version`).all() as Array<{ rootId: string }>;
    for (const legacy of ['brief', 'patch', 'plan']) {
      expect(all.map((r) => r.rootId)).not.toContain(legacy);
    }
    await dispose(ctx);
  });
});
