import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceRegistry } from './registry.js';
import { bootstrapFixture } from '../../../tests/helpers/bootstrap-fixture.js';
import { RootRegistry } from '../roots/registry.js';
import { KIND_DECLARATIONS, SYSTEM_ROOTS, systemRootDir, type RootKind, type SystemRootKind } from '../../shared/root-kinds.js';
import { createRegistryRootDirs } from './bootstrap.js';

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
    // `source: 'code'` (and is not gated by its subject) — not from a list kept
    // by bootstrap or by this test.
    const codeKinds = (Object.keys(KIND_DECLARATIONS) as RootKind[]).filter(
      (k) => KIND_DECLARATIONS[k].source === 'code' && KIND_DECLARATIONS[k].onlyWithSubject !== true,
    );
    const codeRoots = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]).codeRoots();
    expect(codeRoots.map((r) => r.kind)).toEqual(codeKinds);
    expect(codeRoots.map((r) => r.id)).toEqual(SYSTEM_ROOTS.map((r) => r.id));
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
    const registry = new RootRegistry(
      [
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'code', name: 'Code', dir: '.', kind: 'sources' },
      ],
      { capabilities: new Set(['pages', 'sources', 'entities', 'briefs']) },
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
      created = createRegistryRootDirs(fresh, registry.list(), new Set(['pages', 'sources', 'entities', 'briefs']));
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

  it('2.1.121 (M23 `iifnvhtu`): the patch root needs `pages`, the brief root `briefs` — a project with `pages` and without `briefs` gets `patches`, not `briefs`', () => {
    const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    const roots = registry.list();
    const patches = roots.find((r) => r.kind === 'patches');
    const briefs = roots.find((r) => r.kind === 'briefs');
    expect(patches).toBeDefined();
    expect(briefs).toBeDefined();

    const spec = path.join(dir, 'spec');
    fs.mkdirSync(spec);
    const createdSpec = createRegistryRootDirs(spec, roots, new Set(['pages', 'entities']));
    expect(createdSpec).toContain(patches!.id);
    expect(createdSpec).not.toContain(briefs!.id);
    expect(fs.statSync(path.join(spec, patches!.dir)).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(spec, briefs!.dir))).toBe(false);

    const code = path.join(dir, 'code');
    fs.mkdirSync(code);
    const createdCode = createRegistryRootDirs(code, roots, new Set(['briefs']));
    expect(createdCode).toContain(briefs!.id);
    expect(createdCode).not.toContain(patches!.id);
    expect(fs.existsSync(path.join(code, patches!.dir))).toBe(false);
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
