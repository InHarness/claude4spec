import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceRegistry } from './registry.js';
import { bootstrapFixture } from '../../../tests/helpers/bootstrap-fixture.js';
import { RootRegistry } from '../roots/registry.js';
import { KIND_DECLARATIONS, SYSTEM_ROOTS, systemRootDir, type RootKind, type SystemRootKind } from '../../shared/root-kinds.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';
import { createRegistryRootDirs } from './bootstrap.js';
import { createPluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import request from 'supertest';
import { FileWatchRuntime, type WatchSubscriber } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { artifactSource, sourceNameFor } from '../fs/sources.js';
import { registerCoreReactions, type CoreReactionContext } from './core-reactions.js';
import { bindRegistryReactions, mountRegistryRoots } from './root-registry-runtime.js';
import type { WsEvent } from '../../shared/types.js';

/**
 * 2.1.8 — activation creates the directory of every registry root, the five
 * system roots included, and writes none of them into `config.json`.
 */
describe('bootstrapProject — system roots', () => {
  let dir: string;
  let cwd: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-boot-roots-'));
    cwd = path.join(dir, 'project');
    fs.mkdirSync(cwd, { recursive: true });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const boot = () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    return bootstrapFixture(registry, ws, cwd);
  };

  it('[ac:ac-swiezy-bootstrap-tworzy-katalogi-wszy] a fresh bootstrap creates the fixed directory from the kind declaration of every root with source `code` in the root registry', () => {
    // The set comes from the registry — the kinds whose declaration says
    // `source: 'code'` and whose subject the project's Capability Model has
    // (2.2.20, M02 `l13model0`; the fixture bootstraps a `spec` project) — not
    // from a list kept by bootstrap or by this test.
    const specEntry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!;
    const model = capabilityModelOf(typeItemsOf(specEntry));
    const codeKinds = (Object.keys(KIND_DECLARATIONS) as RootKind[]).filter(
      (k) => KIND_DECLARATIONS[k].source === 'code' && model.has(KIND_DECLARATIONS[k].subject),
    );
    const codeRoots = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }], {
      capabilities: model,
    }).codeRoots();
    expect(codeRoots.map((r) => r.kind)).toEqual(codeKinds);
    expect(codeRoots.map((r) => r.id)).toEqual(codeKinds);
    // Today's code-source kinds — a premise of the fixture, not of the rule.
    expect(codeKinds).toEqual(expect.arrayContaining(['plans', 'briefs', 'patches', 'entities', 'releases']));
    for (const root of codeRoots) {
      expect(root.dir).toBe(`.claude4spec/${root.kind}`);
      expect(fs.existsSync(path.join(cwd, root.dir))).toBe(false);
    }
    boot();
    for (const root of codeRoots) {
      expect(fs.statSync(path.join(cwd, '.claude4spec', root.kind)).isDirectory(), root.kind).toBe(true);
    }
  });

  it('[ac:ac-swiezy-bootstrap-tworzy-katalogi-wszy] 2.1.89: every code root\'s fixed directory comes from its kind declaration and is created — except the root whose `dir` is the project directory (2.1.169: the `roots[]` entry of kind `sources` at `.`)', () => {
    // 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`, at the entry's dir.
    // 2.2.20: a Capability Model with `plans`, so the `plans` root is present.
    const CAPS = capabilityModelOf(['pages', 'sources', 'entities', 'briefs', 'plans']);
    const registry = new RootRegistry(
      [
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'code', name: 'Code', dir: '.', kind: 'sources' },
      ],
      { capabilities: CAPS },
    );
    const codeRoots = registry.codeRoots();
    for (const root of codeRoots) expect(root.dir, root.kind).toBe(systemRootDir(root.kind as SystemRootKind));
    expect(codeRoots.some((r) => r.kind === 'sources')).toBe(false);
    expect(registry.get('code')?.dir).toBe('.');
    const fresh = path.join(dir, 'fresh');
    fs.mkdirSync(fresh);
    const mkdirs: string[] = [];
    const real = fs.mkdirSync;
    const spy = vi.spyOn(fs, 'mkdirSync').mockImplementation(((p: fs.PathLike, o?: fs.MakeDirectoryOptions) => {
      mkdirs.push(path.resolve(String(p)));
      return real(p, o);
    }) as typeof fs.mkdirSync);
    let created: string[];
    try {
      created = createRegistryRootDirs(fresh, registry.list(), CAPS);
    } finally {
      spy.mockRestore();
    }
    // Every code root but `sources` got its fixed `.claude4spec/<kind>` directory …
    expect(created).toEqual(['pages', ...codeRoots.filter((r) => r.dir !== '.').map((r) => r.id)]);
    for (const root of codeRoots.filter((r) => r.dir !== '.')) {
      expect(fs.statSync(path.join(fresh, root.dir)).isDirectory(), root.kind).toBe(true);
    }
    // … and the project directory itself (the code root's dir) was never a mkdir target.
    expect(created).not.toContain('code');
    expect(mkdirs).toContain(path.resolve(fresh, '.claude4spec/plans'));
    expect(mkdirs).not.toContain(path.resolve(fresh));
  });

  const modelOfType = (slug: string) =>
    capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug)!));
  const pagesRoot = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true } as const;

  it('2.2.20 (M23 `yp20j51v`, M02 `l13model0`): the `patches` root exists only with the subject `patches` — a project of type Agent has none in its registry, a `spec` project has it', () => {
    const agentRoots = new RootRegistry([pagesRoot], { capabilities: modelOfType('agent') }).list();
    expect(agentRoots.some((r) => r.kind === 'patches')).toBe(false);
    expect(agentRoots.some((r) => r.id === 'patches')).toBe(false);

    const specRoots = new RootRegistry([pagesRoot], { capabilities: modelOfType('spec') }).list();
    expect(specRoots.find((r) => r.kind === 'patches')).toMatchObject({ id: 'patches', dir: '.claude4spec/patches' });
  });

  it('2.2.20: createRegistryRootDirs creates the directories of exactly the listed roots — it keeps no per-kind skip of its own', () => {
    const caps = modelOfType('agent');
    const roots = new RootRegistry([pagesRoot], { capabilities: caps }).list();
    const fresh = path.join(dir, 'fresh');
    fs.mkdirSync(fresh);
    const created = createRegistryRootDirs(fresh, roots, caps);
    expect(created).toEqual(roots.filter((r) => r.dir !== '.').map((r) => r.id));
    expect(fs.existsSync(path.join(fresh, '.claude4spec', 'patches'))).toBe(false);
  });

  it('2.2.20 (M23 `yp20j51v`): activating a project of type Agent creates no `.claude4spec/patches`; activating a `spec` project creates it', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    bootstrapFixture(registry, ws, cwd, undefined, 'agent');
    expect(fs.existsSync(path.join(cwd, '.claude4spec', 'patches'))).toBe(false);
    // The roots of the Agent's subjects are still created.
    expect(fs.statSync(path.join(cwd, '.claude4spec', 'plans')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(cwd, '.claude4spec', 'entities')).isDirectory()).toBe(true);

    const specCwd = path.join(dir, 'spec-project');
    fs.mkdirSync(specCwd);
    bootstrapFixture(registry, ws, specCwd, undefined, 'spec');
    expect(fs.statSync(path.join(specCwd, '.claude4spec', 'patches')).isDirectory()).toBe(true);
  });

  it('2.2.20 (brief §1.2): activation leaves an existing `.claude4spec/patches` of a project without `patches` untouched', () => {
    const legacy = path.join(cwd, '.claude4spec', 'patches');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'old.md'), '# old patch\n');
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    bootstrapFixture(registry, ws, cwd, undefined, 'agent');
    expect(fs.readFileSync(path.join(legacy, 'old.md'), 'utf8')).toBe('# old patch\n');
  });

  it('[ac:ac-swiezy-bootstrap-nie-zapisuje-w-confi] a fresh bootstrap writes no system root into config.json — neither as roots[] entries nor as separate keys', () => {
    boot();
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as Record<string, unknown>;
    for (const key of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir']) expect(raw).not.toHaveProperty(key);
    const roots = raw.roots as Array<Record<string, unknown>>;
    expect(roots.map((r) => r.id)).toEqual(['pages']);
    // No value in the file names a system root's fixed directory.
    expect(JSON.stringify(raw)).not.toContain('.claude4spec/');
    expect(Object.keys(roots[0]!).sort()).toEqual(['builtin', 'dir', 'id', 'kind', 'name']);
    // `tags.json` stays lazy.
    expect(fs.existsSync(path.join(cwd, '.claude4spec', 'entities', 'tags.json'))).toBe(false);
  });

  it('activation creates the directory of every registry root — user roots of kind pages included (M31 bootstrap)', () => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 5,
        name: 'p',
        roots: [
          { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
          { id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages', builtin: false },
        ],
      }),
    );
    boot();
    for (const dir of ['pages', 'docs/adr']) expect(fs.statSync(path.join(cwd, dir)).isDirectory()).toBe(true);
  });

  it('[ac:ac-bootstrap-tworzy-aktualizuje-gitignore] [ac:ac-m28-blok-gitignore-tylko-deprecated] activating a fresh project writes a managed .gitignore block holding only *.deprecated', () => {
    boot();
    const text = fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8');
    const block = text.slice(text.indexOf('# claude4spec (auto-added)'), text.indexOf('# /claude4spec (auto-added)'));
    expect(block.split('\n').slice(1).filter(Boolean)).toEqual(['*.deprecated']);
    for (const root of SYSTEM_ROOTS) expect(text).not.toContain(root.dir);
    expect(text).not.toContain('config.json');
    expect(text).not.toContain('db.sqlite');
  });

  it('[ac:ac-bootstrap-nie-ignoruje-entitiesdir-ta] a fresh `spec` project with the subject `entities`: git status shows the entity files and tags.json as untracked (not ignored), the managed block names no entities dir, no db.sqlite* lives in the project directory', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git('init', '-b', 'main');
    const specEntry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!;
    expect(capabilityModelOf(typeItemsOf(specEntry)).has('entities')).toBe(true);
    boot();
    const entitiesDir = path.join(cwd, '.claude4spec', 'entities');
    expect(fs.statSync(entitiesDir).isDirectory()).toBe(true);
    fs.mkdirSync(path.join(entitiesDir, 'ac'), { recursive: true });
    fs.writeFileSync(path.join(entitiesDir, 'ac', 'sample.json'), '{\n  "slug": "sample"\n}\n');
    fs.writeFileSync(path.join(entitiesDir, 'tags.json'), '[]\n');

    // The managed .gitignore block carries no entities directory.
    const text = fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8');
    const block = text.slice(text.indexOf('# claude4spec (auto-added)'), text.indexOf('# /claude4spec (auto-added)'));
    expect(block).not.toContain('entities');
    expect(text).not.toContain('.claude4spec/entities');

    // git status lists the entity file and tags.json — they are to be committed.
    const status = git('status', '--porcelain', '--untracked-files=all')
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3));
    expect(status).toContain('.claude4spec/entities/ac/sample.json');
    expect(status).toContain('.claude4spec/entities/tags.json');
    expect(status.filter((p) => p.includes('db.sqlite'))).toEqual([]);
    // Nothing under the entities dir is ignored.
    const ignored = git('status', '--porcelain', '--ignored', '--untracked-files=all')
      .split('\n')
      .filter((l) => l.startsWith('!! '))
      .map((l) => l.slice(3));
    expect(ignored.filter((p) => p.startsWith('.claude4spec/entities'))).toEqual([]);

    // The index lives in the workspace slot, not in the project directory.
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)],
      );
    expect(walk(cwd).filter((f) => path.basename(f).startsWith('db.sqlite'))).toEqual([]);
  });

  it('[ac:ac-bootstrap-tworzy-aktualizuje-gitignore] activation appends the managed block to an existing .gitignore — the author lines stay first', () => {
    fs.writeFileSync(path.join(cwd, '.gitignore'), 'node_modules/\n');
    boot();
    const text = fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8');
    expect(text).toBe('node_modules/\n\n# claude4spec (auto-added)\n*.deprecated\n# /claude4spec (auto-added)\n');
  });

  it('[ac:ac-m28-aktywacja-nie-usuwa-linii-gitignore] activation removes no line of an existing .gitignore — a managed block of an older version with root dirs included', () => {
    const legacy =
      'node_modules/\n\n# claude4spec (auto-added)\n.claude4spec/plans/\n.claude4spec/briefs/\n.claude4spec/patches/\n' +
      '.claude4spec/releases/\n*.deprecated\n# /claude4spec (auto-added)\n\ndist/\n';
    fs.writeFileSync(path.join(cwd, '.gitignore'), legacy);
    boot();
    expect(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8')).toBe(legacy);
  });

  it('[ac:ac-gdy-gitignore-ignoruje-caly-katalog-c-2] a .gitignore ignoring the whole .claude4spec/ dir is left unchanged by activation', () => {
    fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude4spec/\n');
    boot();
    expect(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8')).toBe('.claude4spec/\n');
  });
});

/**
 * 2.2.20 (M01 `3kr80yfh` step 5 and 9, M31 `m31boot01`): activation and the
 * context build create the directories of the registry's roots only. A project
 * without the subject `plans` (a Codebase) has no `plans` root, so neither the
 * activation's mkdir, nor the context build's mount loop, nor the legacy plan
 * cutover, nor the detached plan store creates `.claude4spec/plans`. A `spec`
 * project, which has the subject, gets it (control).
 */
describe('activation + context build — no `.claude4spec/plans` without the subject `plans`', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  const seedRepo = (cwd: string) => {
    git(cwd, 'init', '-b', 'main');
    git(cwd, 'config', 'user.email', 'test@example.com');
    git(cwd, 'config', 'user.name', 'Test');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
    git(cwd, 'add', 'src/main.ts');
    git(cwd, 'commit', '-m', 'seed');
  };

  it('a Codebase project (no subject `plans`) has no `.claude4spec/plans` after activation and the context build', async () => {
    expect(capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'codebase')!)).has('plans')).toBe(
      false,
    );
    let afterActivation: boolean | undefined;
    const app = await createPluginTestApp([], {
      projectType: 'codebase',
      beforeBuild: (projectCwd) => {
        afterActivation = fs.existsSync(path.join(projectCwd, '.claude4spec', 'plans'));
        seedRepo(projectCwd);
      },
    });
    try {
      expect(afterActivation).toBe(false);
      expect(fs.existsSync(path.join(app.cwd, '.claude4spec', 'plans'))).toBe(false);
    } finally {
      await app.cleanup();
    }
  }, 120_000);

  it('control: a `spec` project (subject `plans`) has `.claude4spec/plans` after activation and the context build', async () => {
    let afterActivation: boolean | undefined;
    const app = await createPluginTestApp([], {
      projectType: 'spec',
      beforeBuild: (projectCwd) => {
        afterActivation = fs.existsSync(path.join(projectCwd, '.claude4spec', 'plans'));
      },
    });
    try {
      expect(afterActivation).toBe(true);
      expect(fs.statSync(path.join(app.cwd, '.claude4spec', 'plans')).isDirectory()).toBe(true);
    } finally {
      await app.cleanup();
    }
  }, 120_000);

  /**
   * M31 `m31boot01`: the background build (`projectWrites: 'none'`) writes in the
   * project directory only the missing directories of the registry's roots — the
   * mount loop's mkdir. A Codebase project whose root dirs are gone gets them back,
   * but never `.claude4spec/plans`; a `spec` project gets its `plans` dir back.
   */
  it('background build (`projectWrites: none`) of a Codebase project recreates missing registry root dirs, never `.claude4spec/plans`', async () => {
    let briefsExisted = false;
    const app = await createPluginTestApp([], {
      projectType: 'codebase',
      projectWrites: 'none',
      beforeBuild: (projectCwd) => {
        seedRepo(projectCwd);
        const base = path.join(projectCwd, '.claude4spec');
        // `briefs` is a registry root of a Codebase (the subject `briefs`): its
        // directory, gone before the build, is one the mount loop recreates.
        briefsExisted = fs.existsSync(path.join(base, 'briefs'));
        fs.rmSync(path.join(base, 'briefs'), { recursive: true, force: true });
        expect(fs.existsSync(path.join(base, 'plans'))).toBe(false);
      },
    });
    try {
      expect(briefsExisted).toBe(true);
      expect(fs.statSync(path.join(app.cwd, '.claude4spec', 'briefs')).isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(app.cwd, '.claude4spec', 'plans'))).toBe(false);
    } finally {
      await app.cleanup();
    }
  }, 120_000);

  it('control: background build (`projectWrites: none`) of a `spec` project recreates a missing `.claude4spec/plans`', async () => {
    const app = await createPluginTestApp([], {
      projectType: 'spec',
      projectWrites: 'none',
      beforeBuild: (projectCwd) => {
        fs.rmSync(path.join(projectCwd, '.claude4spec', 'plans'), { recursive: true, force: true });
      },
    });
    try {
      expect(fs.statSync(path.join(app.cwd, '.claude4spec', 'plans')).isDirectory()).toBe(true);
    } finally {
      await app.cleanup();
    }
  }, 120_000);
});

/**
 * 2.2.20 (brief §1.2; M02 `m02multidir`, `l13model0`; M01 `dklcl4nf`): a
 * project without the subject `briefs` (a `spec` project) has no `briefs` root
 * in its registry. An existing `.claude4spec/briefs` is a plain directory to
 * it: activation and the context build leave its files untouched, no M40
 * source is mounted over it, no reaction is bound to it, and neither the
 * frontmatter indexer, the sidebar accordions nor `FileVersionService` see it.
 * The detached brief store the context builds over the fixed address (so the
 * brief services exist in every project) registers nothing and indexes nothing.
 */
describe('existing `.claude4spec/briefs` without the subject `briefs` — untouched and not indexed', () => {
  registerCoreReactions();
  const specModel = () => capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!));
  const BRIEF = '---\ntype: brief\ntitle: Legacy\n---\n# Legacy brief\n';
  const fingerprint = (file: string) => ({
    content: fs.readFileSync(file, 'utf8'),
    hash: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    mtimeMs: fs.statSync(file).mtimeMs,
  });
  const BRIEFS_SOURCE = sourceNameFor({ id: 'briefs', kind: 'briefs' });

  let dir: string;
  const runtimes: FileWatchRuntime[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-legacy-briefs-'));
  });
  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the registry loop of a `spec` project mounts no source, store or reaction over `.claude4spec/briefs`; a change of its file dispatches nothing', async () => {
    const model = specModel();
    expect(model.has('briefs')).toBe(false);
    const cwd = dir;
    const legacy = path.join(cwd, '.claude4spec', 'briefs');
    fs.mkdirSync(legacy, { recursive: true });
    const file = path.join(legacy, 'x.md');
    fs.writeFileSync(file, BRIEF);
    const before = fingerprint(file);

    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true } as const];
    const registry = new RootRegistry([...userRoots], { capabilities: model });
    expect(registry.list().some((r) => r.kind === 'briefs' || r.id === 'briefs')).toBe(false);
    expect(registry.list().some((r) => r.dir === '.claude4spec/briefs')).toBe(false);
    // The frontmatter indexer's roots (`rootRegistry.selecting('m02-frontmatter-indexer')`) …
    expect(registry.selecting('m02-frontmatter-indexer').map((r) => r.id)).not.toContain('briefs');
    // … and the version capture's roots leave it out.
    expect(registry.selecting('m17-capture').map((r) => r.id)).not.toContain('briefs');

    const r = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(r);
    const w = r.scoped('context:legacy-briefs#1');
    const mounted = await mountRegistryRoots({ cwd, registry, userRoots: [...userRoots], w });
    expect(mounted.sourceByRootId.has('briefs')).toBe(false);
    expect(mounted.storeByRootId.has('briefs')).toBe(false);
    expect(mounted.artifactMounts.has('brief')).toBe(false);
    expect([...mounted.sourceByRootId.values()]).not.toContain(BRIEFS_SOURCE);
    expect(w.isMounted(BRIEFS_SOURCE)).toBe(false);

    const events: WsEvent[] = [];
    const NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };
    // A non-NOOP subscriber: every path the frontmatter indexer is handed.
    const indexed: string[] = [];
    const frontmatterSpy: WatchSubscriber = {
      onChange: (_scope, source, relPath) => void indexed.push(`${source}:${relPath}`),
      onUnlink: (_scope, source, relPath) => void indexed.push(`${source}:${relPath}`),
    };
    const ctx: CoreReactionContext = {
      ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
      frontmatterIndexer: frontmatterSpy,
      anchorInjectionFor: () => NOOP,
      sectionIndexer: NOOP,
      todosIndexer: NOOP,
      linkIndexer: NOOP,
      versionCapture: NOOP,
      entityIndexer: NOOP,
      releaseIndexer: NOOP,
      sidebarReducer: NOOP,
    };
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, ctx), mounted.namespaceByRootId);

    // The file is untouched by the loop: same content, hash and mtime.
    expect(fingerprint(file)).toEqual(before);

    // Positive control: a change in the mounted `pages` root does reach the
    // bound reactions — so an empty record below means something.
    const pagesSource = mounted.sourceByRootId.get('pages');
    expect(pagesSource).toBeDefined();
    fs.mkdirSync(path.join(cwd, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'pages', 'control.md'), '---\ntitle: Control\n---\n# Control\n');
    await w.flush(pagesSource!, 'control.md');
    expect(indexed.length + events.length).toBeGreaterThan(0);
    expect(indexed.join('\n')).toContain('control.md');

    // A change of the legacy file reaches no reaction and no WS event: every
    // mounted source whose directory holds the file is flushed for it (none
    // does), the would-be `briefs` source too, and nothing more comes in.
    indexed.length = 0;
    events.length = 0;
    fs.writeFileSync(file, BRIEF + '\nchanged\n');
    const covering = registry.list().flatMap((root) => {
      const source = mounted.sourceByRootId.get(root.id);
      const rel = path.relative(path.resolve(cwd, root.dir), file);
      return source && !rel.startsWith('..') && !path.isAbsolute(rel) ? [{ source, rel }] : [];
    });
    expect(covering).toEqual([]);
    for (const { source, rel } of covering) await w.flush(source, rel);
    await w.flush(BRIEFS_SOURCE, 'x.md');
    expect(indexed).toEqual([]);
    expect(events.filter((e) => /briefs|x\.md/.test(JSON.stringify(e)))).toEqual([]);
    await w.dispose();
  });

  it('activation and the context build of a `spec` project leave `.claude4spec/briefs/x.md` untouched; no file_version, sidebar accordion or WS event names it', async () => {
    let before: ReturnType<typeof fingerprint> | undefined;
    const app = await createPluginTestApp([], {
      projectType: 'spec',
      beforeBuild: (projectCwd) => {
        // Activation already ran: it created no `briefs` root dir.
        expect(fs.existsSync(path.join(projectCwd, '.claude4spec', 'briefs'))).toBe(false);
        const legacy = path.join(projectCwd, '.claude4spec', 'briefs');
        fs.mkdirSync(legacy, { recursive: true });
        fs.writeFileSync(path.join(legacy, 'x.md'), BRIEF);
        before = fingerprint(path.join(legacy, 'x.md'));
      },
    });
    try {
      const file = path.join(app.cwd, '.claude4spec', 'briefs', 'x.md');
      // Same content, hash and mtime after the context build and its boot passes.
      expect(fingerprint(file)).toEqual(before);
      expect(fs.readdirSync(path.join(app.cwd, '.claude4spec', 'briefs'))).toEqual(['x.md']);

      // FileVersionService: no baseline for the legacy file under any root.
      const rows = app.db
        .prepare("SELECT rootId, path FROM file_version WHERE rootId = 'briefs' OR path = 'x.md'")
        .all();
      expect(rows).toEqual([]);

      // Sidebar accordions: no `briefs` root.
      const res = await request(app.app).get(`${app.baseUrl}/sidebar-accordions`);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/briefs/);

      // No WS event of the build (frontmatter indexer, sidebar, file events) names it.
      expect(JSON.stringify(app.broadcasts)).not.toMatch(/briefs|brief:/);

      // The live context (the detached brief store included) mounted no M40
      // source over the legacy directory: neither the `briefs` root source, nor
      // the brief artifact source, nor any source whose directory holds the file.
      const mounts = app.mountedSources();
      expect(mounts.length).toBeGreaterThan(0);
      const sources = mounts.map((m) => m.source);
      expect(sources).not.toContain(BRIEFS_SOURCE);
      expect(sources).not.toContain(artifactSource('brief'));
      const covering = mounts.filter((m) => {
        const rel = path.relative(path.resolve(app.cwd, m.dir), file);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      });
      expect(covering).toEqual([]);

      // Positive control: a change in the mounted `pages` root does run the
      // chain and broadcast — so an empty record below means something.
      const pagesMount = mounts.find((m) => path.resolve(app.cwd, m.dir) === path.join(app.cwd, 'pages'));
      expect(pagesMount).toBeDefined();
      app.broadcasts.length = 0;
      fs.writeFileSync(path.join(app.cwd, 'pages', 'control.md'), '---\ntitle: Control\n---\n# Control\n');
      await app.runWatchChain(pagesMount!.source, 'control.md', 'external');
      expect(app.broadcasts.length).toBeGreaterThan(0);

      // A change of the legacy file while the context is live: the chain of
      // every mounted source that could hold it (none) and of the would-be
      // brief sources is run, and the provider's debounce is waited out. No
      // WS event and no new `file_version` row follow.
      app.broadcasts.length = 0;
      fs.writeFileSync(file, BRIEF + '\nchanged\n');
      for (const m of covering) {
        await app.runWatchChain(m.source, path.relative(path.resolve(app.cwd, m.dir), file), 'external');
      }
      await app.runWatchChain(BRIEFS_SOURCE, 'x.md', 'external');
      await app.runWatchChain(artifactSource('brief'), 'x.md', 'external');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      // (A late provider echo of the control page may still arrive; none names the legacy file.)
      expect(app.broadcasts.filter((e) => /briefs|brief:|x\.md/.test(JSON.stringify(e)))).toEqual([]);
      expect(
        app.db.prepare("SELECT rootId, path FROM file_version WHERE rootId = 'briefs' OR path LIKE '%x.md'").all(),
      ).toEqual([]);
    } finally {
      await app.cleanup();
    }
  }, 120_000);
});
