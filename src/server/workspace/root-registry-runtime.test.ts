import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { FileWatchRuntime, type WatchSubscriber } from '../fs/watcher.js';
import { ReactionBinder, validateKindRequirements, type ReactionHandler } from '../fs/reactions.js';
import { RootRegistry } from '../roots/registry.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import {
  KIND_DECLARATIONS,
  SIDEBAR_REDUCER_ID,
  kindDeclaration,
  type RootKind,
  type SidebarDeclaration,
} from '../../shared/root-kinds.js';
import { PagesService } from '../services/pages.js';
import { MarkdownFileStore } from '../services/markdown-file-store.js';
import { configPath } from '../config.js';
import { configRouter } from '../routes/config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import type { Root, WsEvent } from '../../shared/types.js';
import { registerCoreReactions, type CoreReactionContext } from './core-reactions.js';
import { ProjectContextCache } from './context-cache.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';
import {
  NAMESPACE_REMOUNT_ID,
  bindRegistryReactions,
  mountRegistryRoots,
  remountRootNamespace,
} from './root-registry-runtime.js';
import { gitignoreGlobs, namespaceExclusions } from '../roots/namespace.js';
import { isExcludedSubtree } from '../fs/watch-ignore.js';
import { RootSet } from '../discovery/roots.js';
import { ReleaseFileStore } from '../services/release-store.js';

/**
 * 2.1.8 — the build hook of the L13 implementor (M02), run while M31 builds a
 * `ProjectContext`: N `PagesService` facades (2.1.9: one per root whose kind's
 * `sidebar` is not `hidden`), a
 * mounted M40 source and the bound reactions for EVERY registry root; dispose
 * takes all of them down; a `roots[]` change invalidates the context and the
 * rebuild runs the hook again. Deterministic watcher mode (`fsEvents: false`).
 */

const tmpDirs: string[] = [];
const runtimes: FileWatchRuntime[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-root-runtime-'));
  tmpDirs.push(d);
  return d;
}

function runtime(): FileWatchRuntime {
  const r = new FileWatchRuntime({ fsEvents: false });
  runtimes.push(r);
  return r;
}

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };

function coreCtx(events: WsEvent[]): CoreReactionContext {
  return {
    ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
    frontmatterIndexer: NOOP,
    anchorInjectionFor: () => NOOP,
    sectionIndexer: NOOP,
    todosIndexer: NOOP,
    linkIndexer: NOOP,
    versionCapture: NOOP,
    entityIndexer: NOOP,
    releaseIndexer: NOOP,
    // 2.1.9 — the `skills` kind (M52) declares a reducer, so every full-registry binding binds `m02-sidebar-reducer`.
    sidebarReducer: NOOP,
  };
}

registerCoreReactions();

const USER_ROOTS: Root[] = [
  { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
  { id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages', builtin: false },
];

/** Puts `sidebar` on a kind for the duration of `fn` — the loop reads the declaration at call time. */
async function withSidebar<T>(kind: RootKind, sidebar: SidebarDeclaration, fn: () => Promise<T>): Promise<T> {
  const decl = KIND_DECLARATIONS[kind];
  const previous = decl.sidebar;
  decl.sidebar = sidebar;
  try {
    return await fn();
  } finally {
    decl.sidebar = previous;
  }
}

const fileChanged = (events: WsEvent[]) =>
  (events.filter((e) => e.kind === 'file:changed') as Array<Extract<WsEvent, { kind: 'file:changed' }>>).map(
    (e) => [e.rootId, e.path],
  );

describe('2.1.8 — root-registry runtime per ProjectContext (M02 m02multidir, L13)', () => {
  it('[ac:ac-projectcontext-montuje-n-par-pagesservic] N PagesService facades (one per root of a kind whose sidebar is not hidden), every registry root mounted and bound by the build hook; dispose takes down every source and binding; a roots[] change invalidates and the rebuild re-runs the hook', async () => {
    const cwd = tmp();
    const r = runtime();
    const w = r.scoped('context:p1#1');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });

    // N facades — exactly the roots of kinds with `sidebar` ≠ `hidden` (today: the
    // `pages` roots and, 2.1.9, the `skills` root of M52), each its own PagesService.
    expect(registry.facades().map((root) => root.id)).toEqual(['pages', 'adr', 'skills']);
    for (const root of registry.list()) {
      expect(registry.facades().includes(root), root.id).toBe(KIND_DECLARATIONS[root.kind].sidebar !== 'hidden');
    }
    expect(mounted.rootRuntimes.map((rt) => rt.root.id)).toEqual(registry.facades().map((root) => root.id));
    for (const rt of mounted.rootRuntimes) expect(rt.pages).toBeInstanceOf(PagesService);
    expect(mounted.rootRuntimes[0]!.pages).not.toBe(mounted.rootRuntimes[1]!.pages);
    // System roots (`hidden`) get a markdown store where their kind has markdown entries, never a facade.
    expect([...mounted.artifactMounts.values()].map((m) => m.rootId).sort()).toEqual(['briefs', 'patches', 'plans']);

    // The rule is the kind's `sidebar`, not the kind's name: a system kind that
    // is not `hidden` gets a facade over its root's store too (one more facade).
    await withSidebar('plans', 'accordion', async () => {
      const wPlans = runtime().scoped('context:p1-plans#1');
      const withPlans = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w: wPlans });
      expect(withPlans.rootRuntimes.map((rt) => rt.root.id)).toEqual(['pages', 'adr', 'plans', 'skills']);
      const plansFacade = withPlans.rootRuntimes.find((rt) => rt.root.id === 'plans')!;
      expect(plansFacade.kind).toBe('plans');
      expect(plansFacade.pages).toBeInstanceOf(PagesService);
      expect(plansFacade.pages.store).toBe(withPlans.storeByRootId.get('plans'));
      expect(plansFacade.root).toEqual({ id: 'plans', name: 'Plans', dir: '.claude4spec/plans', builtin: false });
      await wPlans.dispose();
    });

    // The hook mounts a source for EVERY registry root — user and system roots alike.
    const allIds = registry.list().map((root) => root.id);
    expect([...mounted.sourceByRootId.keys()]).toEqual(allIds);
    expect(allIds).toEqual(expect.arrayContaining(['pages', 'adr', 'plans', 'briefs', 'patches', 'entities', 'releases']));
    for (const source of mounted.sourceByRootId.values()) expect(w.isMounted(source)).toBe(true);
    for (const root of registry.list()) expect(fs.existsSync(path.join(cwd, root.dir))).toBe(true);

    // … and binds the kind's reactions + the base one on every root.
    const events: WsEvent[] = [];
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, coreCtx(events)));
    fs.writeFileSync(path.join(cwd, 'docs/adr', 'a.md'), '# A\n');
    await w.flush(mounted.sourceByRootId.get('adr')!, 'a.md');
    const entitiesDir = registry.get('entities')!.dir;
    fs.mkdirSync(path.join(cwd, entitiesDir, 'endpoint'), { recursive: true });
    fs.writeFileSync(path.join(cwd, entitiesDir, 'endpoint', 'e.json'), '{}');
    await w.flush(mounted.sourceByRootId.get('entities')!, 'endpoint/e.json');
    expect(fileChanged(events)).toEqual([
      ['adr', 'a.md'],
      ['entities', 'endpoint/e.json'],
    ]);

    // Dispose: every registry source is unmounted and its bindings are gone —
    // a fresh mount in the same scope dispatches to nobody.
    await w.dispose();
    for (const source of mounted.sourceByRootId.values()) expect(w.isMounted(source)).toBe(false);
    const adrSource = mounted.sourceByRootId.get('adr')!;
    w.mountSource({ source: adrSource, dir: path.join(cwd, 'docs/adr') });
    fs.writeFileSync(path.join(cwd, 'docs/adr', 'a.md'), '# A2\n');
    await w.flush(adrSource, 'a.md');
    expect(fileChanged(events)).toHaveLength(2);
    await w.unmountSource(adrSource);

    // A roots[] save invalidates the context: `roots` is a context-rebuild field,
    // so PATCH /config pings the invalidation hook …
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    fs.writeFileSync(configPath(cwd), JSON.stringify({ $schemaVersion: 5, name: 'test', roots: USER_ROOTS }));
    fs.mkdirSync(path.join(cwd, 'specs'), { recursive: true });
    const onContextConfigChanged = vi.fn();
    const nextRoots: Root[] = [...USER_ROOTS, { id: 'specs', name: 'Specs', dir: 'specs', kind: 'pages', builtin: false }];
    const skillStub = { isSelectable: () => false, listSelectable: () => [] } as unknown as SkillRegistry;
    await request(express().use(express.json()).use(configRouter({ cwd, skillRegistry: skillStub, onContextConfigChanged })))
      .patch('/config')
      .send({ roots: nextRoots })
      .expect(200);
    expect(onContextConfigChanged).toHaveBeenCalledTimes(1);

    // … which the server wires to `cache.invalidate`: the old context is disposed
    // and the next request builds a new one …
    const built: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const cache = new ProjectContextCache(async () => {
      const ctx = { projectId: 'p1', hasInFlightTurn: () => false, dispose: vi.fn(async () => {}) };
      built.push(ctx);
      return ctx as unknown as ProjectContext;
    });
    const project = { id: 'p1' } as ProjectRecord;
    await cache.get(project);
    cache.invalidate('p1');
    await cache.get(project);
    expect(built).toHaveLength(2);
    await vi.waitFor(() => expect(built[0]!.dispose).toHaveBeenCalled());

    // … whose build hook runs again over the new registry: N+1 facades, every root mounted.
    const w2 = r.scoped('context:p1#2');
    const registry2 = new RootRegistry(nextRoots);
    const remounted = await mountRegistryRoots({ cwd, registry: registry2, userRoots: nextRoots, w: w2 });
    expect(remounted.rootRuntimes.map((rt) => rt.root.id)).toEqual(['pages', 'adr', 'specs', 'skills']);
    for (const source of remounted.sourceByRootId.values()) expect(w2.isMounted(source)).toBe(true);
    expect(() =>
      bindRegistryReactions(registry2, remounted.sourceByRootId, new ReactionBinder(w2, coreCtx(events))),
    ).not.toThrow();
    // (The build-order source check — mount, bind, then boot indexAll — lives in
    // tests/integration/architecture/registry-mounts-source.test.ts.)
  });

  it('[ac:ac-section-indexer-walidacja-referencji-i] section index, reference validation and version capture follow the reactions and flags of the root\'s KIND, not fields of its entry; files of a kind without m06-anchor-injection get no anchors', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:p3#1');
    // A user root entry still carrying the retired per-root switches, all OFF.
    const legacy = {
      id: 'adr',
      name: 'ADRs',
      dir: 'docs/adr',
      kind: 'pages',
      builtin: false,
      sectionIndexed: false,
      releasable: false,
      referenceValidated: false,
    } as Root;
    const roots: Root[] = [USER_ROOTS[0]!, legacy];
    const registry = new RootRegistry(roots);

    // The sets every consumer iterates are derived from the kind: the switches
    // on the entry change nothing — `adr` is indexed, validated and captured.
    expect(registry.get('adr')).toEqual({ id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages', builtin: false });
    expect(registry.selecting('m06-section-indexer').map((r) => r.id)).toEqual(['pages', 'adr']);
    // 2.1.9 — `skills` (M52) is in the reference graph by its kind's flag, not indexed.
    expect(registry.withFlag('references').map((r) => r.id)).toEqual(['pages', 'adr', 'skills']);
    expect(registry.selecting('m17-capture').map((r) => r.id)).toEqual(
      expect.arrayContaining(['pages', 'adr', 'plans', 'briefs', 'patches']),
    );
    const pageCore = new RootSet(roots);
    expect(pageCore.sectionIndexed().map((r) => r.id)).toEqual(['pages', 'adr']);
    expect(pageCore.referenceValidated().map((r) => r.id)).toEqual(['pages', 'adr']);
    // A kind that did not select the indexer / has `references = false` is out
    // of both sets, whatever its entry says.
    for (const kind of ['briefs', 'patches'] as const) {
      expect(registry.selecting('m06-section-indexer').some((r) => r.kind === kind)).toBe(false);
      expect(registry.withFlag('references').some((r) => r.kind === kind)).toBe(false);
      expect(kindDeclaration(kind).reactions).not.toContain('m06-anchor-injection');
    }

    // The runtime: what the build hook binds per root is what runs per file.
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: roots, w });
    const ran: string[] = [];
    const rec = (name: string) => ({
      onChange: (_s: unknown, _src: string, rel: string, _o: unknown, input: { rootId: string }) =>
        void ran.push(`${name}@${input.rootId}:${rel}`),
      onUnlink: () => {},
    });
    // A stand-in write-back that appends an anchor line — so a file it reached
    // would carry an anchor on disk.
    const injectedSources: string[] = [];
    const injector = (source: string) => ({
      onChange: (_s: unknown, _src: string, rel: string, _o: unknown, input: { rootId: string }) => {
        injectedSources.push(source);
        const abs = path.join(cwd, registry.get(input.rootId)!.dir, rel);
        fs.appendFileSync(abs, '<!-- anchor: injected -->\n');
      },
      onUnlink: () => {},
    });
    const ctx = {
      ...coreCtx([]),
      anchorInjectionFor: injector,
      sectionIndexer: rec('index'),
      versionCapture: rec('capture'),
    } as unknown as CoreReactionContext;
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, ctx));

    const body = '# Title\n\n## Section\n\ntext\n';
    for (const id of ['adr', 'briefs', 'patches']) {
      fs.writeFileSync(path.join(cwd, registry.get(id)!.dir, 'doc.md'), body);
      await w.flush(mounted.sourceByRootId.get(id)!, 'doc.md');
    }

    // `adr` (kind pages, switches off on the entry): anchored, indexed, captured.
    expect(fs.readFileSync(path.join(cwd, 'docs/adr', 'doc.md'), 'utf8')).toContain('anchor: injected');
    expect(ran).toContain('index@adr:doc.md');
    expect(ran).toContain('capture@adr:doc.md');
    // briefs / patches (kinds without the injection or the indexer): captured,
    // never indexed, and their files carry no anchor — byte-for-byte unchanged.
    for (const id of ['briefs', 'patches']) {
      expect(ran).toContain(`capture@${id}:doc.md`);
      expect(ran).not.toContain(`index@${id}:doc.md`);
      expect(injectedSources).not.toContain(mounted.sourceByRootId.get(id));
      expect(fs.readFileSync(path.join(cwd, registry.get(id)!.dir, 'doc.md'), 'utf8')).toBe(body);
    }
  });

  it('[entity:page-root-runtime-construction] the loop over the registry: mount per root, a MarkdownFileStore primitive per markdown kind (bare for plans/briefs/patches), the PagesService facade over it only for kinds whose sidebar is not hidden, kind reactions + base reaction bound on every root', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:p2#1');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    // Markdown store: every kind whose file map has a markdown entry (pages + plans/briefs/patches),
    // and it is the bare PRIMITIVE — never a facade, whatever the root's kind.
    expect([...mounted.storeByRootId.keys()].sort()).toEqual(['adr', 'briefs', 'pages', 'patches', 'plans', 'skills']);
    for (const [rootId, store] of mounted.storeByRootId) {
      expect(store, rootId).toBeInstanceOf(MarkdownFileStore);
      expect(store, rootId).not.toBeInstanceOf(PagesService);
      expect(store.rootId).toBe(rootId);
      expect(store.root).toBe(path.join(cwd, registry.get(rootId)!.dir));
    }
    // System roots plans/briefs/patches: the store with NO facade over it.
    for (const m of mounted.artifactMounts.values()) {
      expect(m.store).toBe(mounted.storeByRootId.get(m.rootId));
      expect(m.store).not.toBeInstanceOf(PagesService);
      expect(m).not.toHaveProperty('pages');
    }
    // Facade: `if (kind.sidebar !== 'hidden')` — `new PagesService({ root, store })`
    // over THAT root's store; today exactly the `pages` roots.
    expect(mounted.rootRuntimes.map((rt) => rt.root.id)).toEqual(
      registry.list().filter((r) => kindDeclaration(r.kind).sidebar !== 'hidden').map((r) => r.id),
    );
    expect(mounted.rootRuntimes.map((rt) => rt.root.id)).toEqual(['pages', 'adr', 'skills']);
    for (const rt of mounted.rootRuntimes) {
      expect(kindDeclaration(registry.get(rt.root.id)!.kind).sidebar).not.toBe('hidden');
      expect(rt.kind).toBe(registry.get(rt.root.id)!.kind);
      expect(rt.pages).toBeInstanceOf(PagesService);
      expect(rt.pages.store).toBe(mounted.storeByRootId.get(rt.root.id));
      expect(rt.pages.rootId).toBe(rt.root.id);
    }
    // A facade over another root's store is refused.
    expect(
      () => new PagesService({ root: USER_ROOTS[0]!, store: mounted.storeByRootId.get('adr')! }),
    ).toThrow(/facade for root 'pages' over the store of 'adr'/);
    // entities / releases: a source, no store.
    expect(mounted.storeByRootId.has('entities')).toBe(false);
    expect(mounted.sourceByRootId.has('entities')).toBe(true);
    expect(mounted.sourceByRootId.has('releases')).toBe(true);
    // Step 4 on every root: the kind's reactions, then the base `m02-file-changed`, each with the root's id.
    const calls: Array<[string, string, string]> = [];
    const recorder = {
      bindReaction: (id: string, source: string, _kind: string, input: { rootId: string }) =>
        void calls.push([input.rootId, id, source]),
    } as unknown as ReactionBinder<CoreReactionContext>;
    bindRegistryReactions(registry, mounted.sourceByRootId, recorder);
    for (const root of registry.list()) {
      const ids = calls.filter(([rootId]) => rootId === root.id).map(([, id]) => id);
      expect(ids, root.id).toEqual([
        ...kindDeclaration(root.kind).reactions,
        'm02-file-changed',
        // 2.1.9 — `skills` (M52) declares a reducer: step 5 binds it there.
        ...(root.kind === 'skills' ? [SIDEBAR_REDUCER_ID] : []),
      ]);
      for (const [rootId, , source] of calls) if (rootId === root.id) expect(source).toBe(mounted.sourceByRootId.get(root.id));
    }
    // The source names: `pages:<id>` for the configuration source, the kind's
    // name for the code source, `artifacts:*` kept for plans/briefs/patches.
    expect(Object.fromEntries(mounted.sourceByRootId)).toEqual({
      pages: 'pages:pages',
      adr: 'pages:adr',
      plans: 'artifacts:plan',
      briefs: 'artifacts:brief',
      patches: 'artifacts:patch',
      entities: 'entities',
      releases: 'releases',
      skills: 'skills',
      // M66 `zqxu0hmm` — the `workflow-runs` code root, named after its kind.
      'workflow-runs': 'workflow-runs',
    });
    // Step 5: a kind whose `sidebar` declares a reducer gets `m02-sidebar-reducer`
    // bound on its roots' sources, after its own reactions and the base one;
    // `hidden` / `accordion` kinds never do.
    expect(calls.filter(([, id]) => id === SIDEBAR_REDUCER_ID).map(([rootId]) => rootId)).toEqual(['skills']);
    calls.length = 0;
    await withSidebar('pages', { glob: '*/index.md', reduce: () => [] }, async () => {
      bindRegistryReactions(registry, mounted.sourceByRootId, recorder);
    });
    for (const root of registry.list()) {
      const ids = calls.filter(([rootId]) => rootId === root.id).map(([, id]) => id);
      expect(ids, root.id).toEqual(
        root.kind === 'pages' || root.kind === 'skills'
          ? [...kindDeclaration(root.kind).reactions, 'm02-file-changed', SIDEBAR_REDUCER_ID]
          : [...kindDeclaration(root.kind).reactions, 'm02-file-changed'],
      );
    }
    // Binding before a mount is fail-fast (mount → bind is a contract per source).
    const unmounted = new Map(mounted.sourceByRootId);
    unmounted.delete('adr');
    expect(() => bindRegistryReactions(registry, unmounted, new ReactionBinder(w, coreCtx([])))).toThrow(
      /'adr' has no mounted source/,
    );
  });

  it('M29 m29idx001: M29 mounts no source — the L13 implementor mounts the `entities` root and binds m29-entity-indexer there (json: entity files + tags.json, input rootId `entities`, no requirements); m29-release-cache is a json projection definition with no requirements', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:m29');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    const entitiesSource = mounted.sourceByRootId.get('entities')!;
    expect(w.isMounted(entitiesSource)).toBe(true);

    // The entity indexer receives what the kind selected it for, with the binding's rootId.
    const seen: Array<[string, string]> = [];
    // The binder hands the binding's input as the handler's 5th argument.
    const entityIndexer: ReactionHandler = {
      onChange: (_s, _src, rel, _o, input) => void seen.push([input.rootId, rel]),
      onUnlink: () => {},
    };
    const binder = new ReactionBinder(w, {
      ...coreCtx([]),
      entityIndexer: entityIndexer as unknown as WatchSubscriber,
    } as CoreReactionContext);
    bindRegistryReactions(registry, mounted.sourceByRootId, binder);
    expect(binder.isBound('m29-entity-indexer', entitiesSource)).toBe(true);
    // Bound nowhere else: the selection is the kind's, not a hand-made mount.
    for (const root of registry.list()) {
      if (root.id === 'entities') continue;
      expect(binder.isBound('m29-entity-indexer', mounted.sourceByRootId.get(root.id)!), root.id).toBe(false);
    }
    const dir = path.join(cwd, registry.get('entities')!.dir);
    fs.mkdirSync(path.join(dir, 'endpoint'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tags.json'), '{"tags":[]}');
    fs.writeFileSync(path.join(dir, 'endpoint', 'a.json'), '{}');
    fs.writeFileSync(path.join(dir, 'notes.md'), '# not json\n');
    for (const rel of ['tags.json', 'endpoint/a.json', 'notes.md']) await w.flush(entitiesSource, rel);
    expect(seen).toEqual([
      ['entities', 'tags.json'],
      ['entities', 'endpoint/a.json'],
    ]);

    // Both M29 definitions: no requirement on reactions or flags.
    for (const id of ['m29-entity-indexer', 'm29-release-cache']) {
      expect(() =>
        validateKindRequirements({
          ...KIND_DECLARATIONS.entities,
          reactions: [id],
          flags: { release: false, references: false, agentDirectFs: false, zapis: true },
        }),
      ).not.toThrow();
    }

  });

  it('M29 m29idx001: the L13 implementor mounts the `releases` root (fixed `.claude4spec/releases`) and binds m29-release-cache there because the `releases` kind selects it — json `<slug>.json` only, input rootId `releases`, cache key = slug from the path', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:m29-releases');
    const registry = new RootRegistry(USER_ROOTS);
    const root = registry.get('releases')!;
    expect(root.kind).toBe('releases');
    expect(root.dir).toBe('.claude4spec/releases');
    expect(KIND_DECLARATIONS.releases.reactions).toContain('m29-release-cache');
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    const releasesSource = mounted.sourceByRootId.get('releases')!;
    expect(w.isMounted(releasesSource)).toBe(true);

    const seen: Array<[string, string]> = [];
    const releaseIndexer: ReactionHandler = {
      onChange: (_s, _src, rel, _o, input) => void seen.push([input.rootId, rel]),
      onUnlink: () => {},
    };
    const binder = new ReactionBinder(w, {
      ...coreCtx([]),
      releaseIndexer: releaseIndexer as unknown as WatchSubscriber,
    } as CoreReactionContext);
    bindRegistryReactions(registry, mounted.sourceByRootId, binder);
    expect(binder.isBound('m29-release-cache', releasesSource)).toBe(true);
    for (const r of registry.list()) {
      if (r.id === 'releases') continue;
      expect(binder.isBound('m29-release-cache', mounted.sourceByRootId.get(r.id)!), r.id).toBe(false);
    }

    // A release metadata record reaches the cache; other files of the source are skipped.
    const dir = path.join(cwd, root.dir);
    fs.writeFileSync(path.join(dir, '2-1-8.json'), '{}');
    fs.writeFileSync(path.join(dir, 'notes.md'), '# not a release\n');
    for (const rel of ['2-1-8.json', 'notes.md']) await w.flush(releasesSource, rel);
    expect(seen).toEqual([['releases', '2-1-8.json']]);
    // The cache keys on the slug derived from the path.
    const store = new ReleaseFileStore(cwd, root.dir, { suppress: () => {} });
    expect(store.parseRelPath('2-1-8.json')).toBe('2-1-8');
    expect(store.parseRelPath('notes.md')).toBeNull();
  });
});

describe('2.1.8 — event sources of the `entities` and `releases` roots (M02 m02l13001, L13)', () => {
  it('[ac:ac-zrodla-zdarzen-korzeni-entities-i-rel] the L13 implementor mounts the `entities` and `releases` sources (through the registry build hook), and no entity-projection module mounts one', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:sources');
    const registry = new RootRegistry(USER_ROOTS);
    // Nothing is mounted before the implementor's build hook runs.
    expect(w.isMounted('entities')).toBe(false);
    expect(w.isMounted('releases')).toBe(false);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    // Both are registry roots of their own kind, at the fixed dirs, and the hook mounted their sources.
    for (const id of ['entities', 'releases'] as const) {
      const root = registry.get(id)!;
      expect(root.kind).toBe(id);
      expect(root.dir).toBe(`.claude4spec/${id}`);
      expect(mounted.sourceByRootId.get(id)).toBe(id);
      expect(w.isMounted(id)).toBe(true);
      expect(fs.existsSync(path.join(cwd, root.dir))).toBe(true);
    }
    // The source half — no M29 store/indexer mounts or watches on its own, and the
    // context build mounts no registry root by hand — is the architecture test
    // tests/integration/architecture/registry-mounts-source.test.ts.
  });

  it('[ac:ac-zmiana-pliku-w-dowolnym-korzeniu-reje] a file change in ANY registry root — entities and releases included — emits file:changed carrying that root\'s id', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:file-changed');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
    const events: WsEvent[] = [];
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, coreCtx(events)));

    // One file per registry root, each matching an entry of its kind's file map.
    const fileFor = (kind: string): string =>
      kind === 'entities' ? 'endpoint/e.json' : kind === 'releases' ? '2-1-8.json' : 'doc.md';
    const expected: Array<[string, string]> = [];
    for (const root of registry.list()) {
      const rel = fileFor(root.kind);
      const abs = path.join(cwd, root.dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, rel.endsWith('.json') ? '{}' : '# Doc\n');
      await w.flush(mounted.sourceByRootId.get(root.id)!, rel);
      expected.push([root.id, rel]);
    }
    expect(registry.list().map((r) => r.id)).toEqual(
      expect.arrayContaining(['pages', 'adr', 'plans', 'briefs', 'patches', 'entities', 'releases']),
    );
    expect(fileChanged(events)).toEqual(expected);
  });
});

/** 2.1.169 — a `config.roots[]` entry of kind `sources` (no reserved id; the registry reads its kind from `kind`). */
const PAGES_ROOT: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
const CODE_ROOT: Root = { id: 'code', name: 'Code', dir: '.', kind: 'sources' };
const CODE_SOURCE = 'sources:code';
/**
 * 2.2.20 (M02 `l13model0`): a project's registry holds a `code` kind's root only
 * with its subject — a Capability Model (type + `inEveryType`) with the subject
 * `sources` and the artifact/entity subjects, so plans/briefs/patches/entities
 * and the every-type roots are present beside the code root.
 */
const SOURCES_MODEL = capabilityModelOf(['sources', 'plans', 'briefs', 'patches', 'entities']);

describe('2.1.89 — the registry loop over the `sources` kind (page-root-runtime-construction)', () => {
  it('[ac:ac-wpis-config-roots-z-kind-sources-mont] [entity:page-root-runtime-construction] 2.1.169: a `config.roots[]` entry with `kind: sources` mounts a root with the `sources` kind\'s map, flags and reactions under the source `sources:<rootId>` — `hasMarkdown || hasFacade` builds the store and a facade with `readOnly: !kind.flags.zapis`; only the base reaction is bound on it', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:sources#1');
    const userRoots: Root[] = [PAGES_ROOT, CODE_ROOT];
    // The kind is read from the entry's `kind` field, never from its id or dir.
    const registry = new RootRegistry(userRoots, { capabilities: SOURCES_MODEL });
    expect(registry.get('code')).toEqual({ id: 'code', name: 'Code', dir: '.', kind: 'sources', builtin: false });
    expect(registry.get('sources')).toBeUndefined();
    expect(new RootRegistry([{ ...CODE_ROOT, id: 'pages' }]).get('pages')?.kind).toBe('sources');
    const decl = kindDeclaration('sources');
    expect(decl.fileMap.some((e) => e.format === 'markdown')).toBe(false);
    expect(decl.sidebar).not.toBe('hidden');

    const mounted = await mountRegistryRoots({ cwd, registry, userRoots, w });
    const store = mounted.storeByRootId.get('code');
    expect(store).toBeInstanceOf(MarkdownFileStore);
    expect(store!.root).toBe(path.resolve(cwd, '.'));
    expect(store!.kind).toBe('sources');
    expect(mounted.byteStoreByRootId.has('code')).toBe(true);
    const rt = mounted.rootRuntimes.find((r) => r.root.id === 'code')!;
    expect(rt.root).toBe(CODE_ROOT);
    expect(rt.kind).toBe('sources');
    expect(rt.pages).toBeInstanceOf(PagesService);
    expect(rt.pages.store).toBe(store);
    // readOnly = !kind.flags.zapis — per root, from the kind's flag.
    for (const r of mounted.rootRuntimes) {
      expect(r.pages.readOnly, r.root.id).toBe(!kindDeclaration(r.kind).flags.zapis);
    }
    expect(rt.pages.readOnly).toBe(true);
    expect(mounted.sourceByRootId.get('code')).toBe(CODE_SOURCE);
    expect(mounted.sourceByRootId.get('pages')).toBe('pages:pages');
    expect(mounted.artifactMounts.size).toBe(3);

    const calls: Array<[string, string]> = [];
    const recorder = {
      bindReaction: (id: string, _source: string, _kind: string, input: { rootId: string }) => void calls.push([input.rootId, id]),
    } as unknown as ReactionBinder<CoreReactionContext>;
    bindRegistryReactions(registry, mounted.sourceByRootId, recorder);
    expect(calls.filter(([rootId]) => rootId === 'code').map(([, id]) => id)).toEqual(['m02-file-changed']);
  });

  it('[entity:page-root-runtime-construction] 2.1.89: `const exclude = namespaceExclusions(kind, root)` goes to `mountSource({ source, dir, scope, exclude })` and to `new MarkdownFileStore({ rootId, dir, exclude })`: the kind\'s exclusions (+ the root\'s .gitignore) for `sources`, the dot rule for a kind without them', async () => {
    const cwd = tmp();
    const write = (rel: string, text = 'x\n') => {
      const abs = path.join(cwd, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    };
    write('.gitignore', '# build output\nout/\n/secret.txt\n*.log\n');
    write('src/main.ts');
    write('.github/workflows/ci.yml');
    write('node_modules/pkg/index.js');
    write('.git/HEAD');
    write('.claude4spec/plans/p.md', '# P\n');
    write('out/bundle.js');
    write('secret.txt');
    write('logs/app.log');
    write('pages/.hidden/x.md', '# X\n');
    write('pages/doc.md', '# Doc\n');

    const w = runtime().scoped('context:sources-exclude#1');
    const mountSpy = vi.spyOn(w, 'mountSource');
    const userRoots: Root[] = [PAGES_ROOT, CODE_ROOT];
    const registry = new RootRegistry(userRoots, { capabilities: SOURCES_MODEL });
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots, w });

    // The namespace of `sources`: the kind's list replaces the dot rule; `.gitignore` adds the file's patterns.
    const ns = mounted.namespaceByRootId.get('code')!.namespace;
    expect(ns.followsGitignore).toBe(true);
    for (const rel of ['.git/HEAD', '.claude4spec/plans/p.md', 'node_modules/pkg/index.js', 'out/bundle.js', 'secret.txt', 'logs/app.log']) {
      expect(ns.excludes(rel), rel).toBe(true);
    }
    for (const rel of ['src/main.ts', '.github/workflows/ci.yml', '.gitignore']) expect(ns.excludes(rel), rel).toBe(false);
    // A kind without `exclusions` keeps the dot rule.
    expect(mounted.namespaceByRootId.get('pages')!.namespace.excludes('.hidden/x.md')).toBe(true);
    expect(mounted.namespaceByRootId.get('pages')!.namespace.followsGitignore).toBe(false);

    // 1. the mount gets `exclude`: the namespace predicate for `sources`, the dot rule (+ heavy dirs) for the others.
    const mountOf = (source: string) => mountSpy.mock.calls.find(([o]) => o.source === source)![0];
    const sourcesExclude = mountOf(CODE_SOURCE).exclude!;
    expect(mountOf(CODE_SOURCE).dir).toBe(path.resolve(cwd, '.'));
    // Directories are asked as directories (the provider passes the kind it knows).
    expect(sourcesExclude('node_modules', true)).toBe(true);
    expect(sourcesExclude('.git', true)).toBe(true);
    expect(sourcesExclude('out', true)).toBe(true);
    // A directory-only `.gitignore` line (`out/`) leaves a plain file of that name observed (root-kinds rev-0003).
    expect(sourcesExclude('out', false)).toBe(false);
    expect(sourcesExclude('out/bundle.js')).toBe(true);
    expect(sourcesExclude('.github', true)).toBe(false);
    expect(sourcesExclude('src/main.ts')).toBe(false);
    expect(mountOf('pages:pages').exclude).toBe(isExcludedSubtree);

    // 2. the store gets the same `exclude`: tree, walker and content operations.
    const store = mounted.storeByRootId.get('code')!;
    expect(store.excludes('node_modules/pkg/index.js')).toBe(true);
    const rt = mounted.rootRuntimes.find((r) => r.root.id === 'code')!;
    const tree = await rt.pages.listTree();
    const names = tree.map((n) => n.name).sort();
    expect(names).toEqual(['.github', '.gitignore', 'logs', 'pages', 'src']);
    const logs = tree.find((n) => n.name === 'logs')!;
    expect(logs.type === 'folder' ? logs.children : null).toEqual([]);
    const pagesStore = mounted.storeByRootId.get('pages')!;
    expect(await pagesStore.listMarkdownFiles()).toEqual(['doc.md']);
  });

  it('[entity:page-root-runtime-construction] 2.1.89: a change of the root\'s .gitignore (its kind\'s exclusions list `.gitignore`) re-computes the namespace and re-mounts — unmountSource + mountSource — and binds the root again', async () => {
    const cwd = tmp();
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'out/\n');
    fs.mkdirSync(path.join(cwd, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'tmp/a.txt'), 'a\n');
    const w = runtime().scoped('context:sources-remount#1');
    const userRoots: Root[] = [PAGES_ROOT, CODE_ROOT];
    const registry = new RootRegistry(userRoots, { capabilities: SOURCES_MODEL });
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots, w });
    const events: WsEvent[] = [];
    const binder = new ReactionBinder(w, coreCtx(events));
    const subscribeSpy = vi.spyOn(w, 'subscribe');
    bindRegistryReactions(registry, mounted.sourceByRootId, binder, mounted.namespaceByRootId);
    // The `.gitignore` watch is subscribed only on the root whose kind's exclusions list `.gitignore`.
    expect(subscribeSpy.mock.calls.filter(([, , o]) => o.id === NAMESPACE_REMOUNT_ID).map(([src, , o]) => [src, o.filter])).toEqual([
      [CODE_SOURCE, '.gitignore'],
    ]);
    const ns = mounted.namespaceByRootId.get('code')!;
    const store = mounted.storeByRootId.get('code')!;
    expect(store.excludes('tmp/a.txt')).toBe(false);

    const mountSpy = vi.spyOn(w, 'mountSource');
    const unmountSpy = vi.spyOn(w, 'unmountSource');
    // Unchanged .gitignore → no re-mount.
    expect(await remountRootNamespace(registry.get('code')!, CODE_SOURCE, binder, ns)).toBe(false);
    expect(unmountSpy).not.toHaveBeenCalled();

    // The .gitignore changes → the event re-computes the namespace and re-mounts.
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'out/\ntmp/\n');
    await w.flush(CODE_SOURCE, '.gitignore', 'change');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(unmountSpy.mock.calls.map(([src]) => src)).toEqual([CODE_SOURCE]);
    expect(mountSpy.mock.calls.map(([o]) => o.source)).toEqual([CODE_SOURCE]);
    expect(mountSpy.mock.calls[0]![0].exclude!('tmp', true)).toBe(true);
    expect(store.excludes('tmp/a.txt')).toBe(true);
    expect(w.isMounted(CODE_SOURCE)).toBe(true);

    // Bound again after the re-mount: a file change in the root still emits file:changed.
    fs.writeFileSync(path.join(cwd, 'logo.png'), 'png');
    await w.flush(CODE_SOURCE, 'logo.png', 'change');
    expect(fileChanged(events)).toContainEqual(['code', 'logo.png']);
  });

  it('the .gitignore re-mount: a failure is logged, never an unhandled rejection; a dispose in the same tick leaves no watch mounted in the dead scope (root-kinds rev-0001, rev-0002)', async () => {
    const cwd = tmp();
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'out/\n');
    const userRoots: Root[] = [PAGES_ROOT, CODE_ROOT];
    const registry = new RootRegistry(userRoots, { capabilities: SOURCES_MODEL });

    // 1. A throw inside the re-mount is caught and logged.
    const w1 = runtime().scoped('context:sources-remount-fail#1');
    const m1 = await mountRegistryRoots({ cwd, registry, userRoots, w: w1 });
    const binder1 = new ReactionBinder(w1, coreCtx([]));
    bindRegistryReactions(registry, m1.sourceByRootId, binder1, m1.namespaceByRootId);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(w1, 'mountSource').mockImplementation(() => {
      throw new Error('mount refused');
    });
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'out/\ntmp/\n');
    await w1.flush(CODE_SOURCE, '.gitignore', 'change');
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
    expect(logged.mock.calls.some(([msg]) => String(msg).includes('[m02] namespace remount failed'))).toBe(true);
    vi.restoreAllMocks();

    // 2. A dispose racing the re-mount: nothing stays mounted in the disposed scope.
    const w2 = runtime().scoped('context:sources-remount-dispose#1');
    const m2 = await mountRegistryRoots({ cwd, registry, userRoots, w: w2 });
    const binder2 = new ReactionBinder(w2, coreCtx([]));
    bindRegistryReactions(registry, m2.sourceByRootId, binder2, m2.namespaceByRootId);
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'out/\n');
    const remount = remountRootNamespace(registry.get('code')!, CODE_SOURCE, binder2, m2.namespaceByRootId.get('code')!);
    await w2.dispose();
    expect(await remount).toBe(true);
    expect(w2.isMounted(CODE_SOURCE)).toBe(false);
  });

  it('[entity:page-root-runtime-construction] namespaceExclusions: .gitignore lines become globs (unanchored at any depth, leading / anchored, trailing / directory only)', () => {
    expect(gitignoreGlobs('# c\n\nout/\n/secret.txt\n*.log\n!keep.log\na/b\n')).toEqual([
      '**/out/**',
      'secret.txt',
      'secret.txt/**',
      '**/*.log',
      '**/*.log/**',
      'a/b',
      'a/b/**',
    ]);
    const dotRule = namespaceExclusions({}, { id: 'pages', dir: 'pages' }, tmp());
    expect(dotRule.excludes('.x/y.md')).toBe(true);
    expect(dotRule.excludes('y.md')).toBe(false);
  });
});

/**
 * 2.1.118 — the atomized M02 criteria on page and chat-artifact stores, one
 * `it` per criterion. The build-time half (ProjectContext, FileVersionService)
 * is in `tests/integration/api/m02-page-artifact-stores.test.ts`.
 */
describe('M02 page and chat-artifact stores, one criterion each (2.1.118)', () => {
  it('[ac:ac-trzy-pary-pagesservice-pageswatcher] a PagesService facade over a MarkdownFileStore primitive and a mounted M40 watch source for every Page Root: the builtin `pages` and each config.roots[] entry', async () => {
    const cwd = tmp();
    const w = runtime().scoped('context:m02-base#1');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });

    for (const userRoot of USER_ROOTS) {
      const rt = mounted.rootRuntimes.find((r) => r.root.id === userRoot.id);
      expect(rt, userRoot.id).toBeDefined();
      if (!rt) throw new Error(`no runtime for ${userRoot.id}`);
      // The facade …
      expect(rt.pages).toBeInstanceOf(PagesService);
      expect(rt.root).toEqual(userRoot);
      // … over the root's own MarkdownFileStore primitive, on the root's dir …
      expect(rt.pages.store).toBeInstanceOf(MarkdownFileStore);
      expect(rt.pages.store).not.toBeInstanceOf(PagesService);
      expect(rt.pages.store).toBe(mounted.storeByRootId.get(userRoot.id));
      expect(rt.pages.store.rootId).toBe(userRoot.id);
      expect(rt.pages.store.root).toBe(path.join(cwd, userRoot.dir));
      // … and the root's watch (D9 FSWatcher, an M40 source) mounted on that dir.
      expect(rt.source).toBe(mounted.sourceByRootId.get(userRoot.id));
      expect(w.isMounted(rt.source)).toBe(true);
    }
    // The builtin root and the user root are two pairs, not one shared.
    const [builtin, adr] = USER_ROOTS.map((root) => mounted.rootRuntimes.find((r) => r.root.id === root.id)!);
    expect(builtin!.root.builtin).toBe(true);
    expect(builtin!.pages).not.toBe(adr!.pages);
    expect(builtin!.pages.store).not.toBe(adr!.pages.store);
    expect(builtin!.source).not.toBe(adr!.source);

    // The watcher is live: a file written into each Page Root reaches that root's subscription.
    const seen: Array<[string, string]> = [];
    for (const userRoot of USER_ROOTS) {
      const source = mounted.sourceByRootId.get(userRoot.id)!;
      w.subscribe(
        source,
        { onChange: (_scope: string, _source: string, relPath: string) => void seen.push([userRoot.id, relPath]), onUnlink: () => {} },
        { id: `m02-test-${userRoot.id}`, phase: 'projection' },
      );
      fs.writeFileSync(path.join(cwd, userRoot.dir, 'x.md'), '# X\n');
      await w.flush(source, 'x.md');
    }
    expect(seen).toEqual([
      ['pages', 'x.md'],
      ['adr', 'x.md'],
    ]);
    await w.dispose();
  });

  it('[ac:ac-trzy-pary-pagesservice-pageswatcher-2] brief, patch and plan each get their own MarkdownFileStore and mounted watch source on their own dir, with no PagesService facade', async () => {
    // ASSUMPTION:dev-0017 — since 2.1.8 the three artifact stores are mounted as
    // system roots of the Root Registry (fixed dirs `.claude4spec/{briefs,patches,plans}`,
    // no config keys), not outside it; what holds is three separate store + watcher pairs.
    const cwd = tmp();
    const w = runtime().scoped('context:m02-artifacts#1');
    const registry = new RootRegistry(USER_ROOTS);
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });

    expect([...mounted.artifactMounts.keys()].sort()).toEqual(['brief', 'patch', 'plan']);
    const stores = [...mounted.artifactMounts.values()].map((m) => m.store);
    expect(new Set(stores).size).toBe(3);
    const sources = [...mounted.artifactMounts.values()].map((m) => m.source);
    expect(new Set(sources).size).toBe(3);
    const expectedDir: Record<string, string> = {
      brief: '.claude4spec/briefs',
      patch: '.claude4spec/patches',
      plan: '.claude4spec/plans',
    };
    for (const m of mounted.artifactMounts.values()) {
      expect(m.store, m.kind).toBeInstanceOf(MarkdownFileStore);
      expect(m.store, m.kind).not.toBeInstanceOf(PagesService);
      expect(m.store.root, m.kind).toBe(path.join(cwd, expectedDir[m.kind]!));
      expect(w.isMounted(m.source), m.kind).toBe(true);
      // No facade over an artifact store: no page runtime carries its root.
      expect(mounted.rootRuntimes.some((rt) => rt.root.id === m.rootId), m.kind).toBe(false);
      // None of them shares a store with a Page Root.
      for (const rt of mounted.rootRuntimes) expect(rt.pages.store).not.toBe(m.store);
    }
    await w.dispose();
  });
});
