import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RootRegistry } from './registry.js';
import { readConfig } from '../config.js';
import {
  KIND_DECLARATIONS,
  SYSTEM_ROOTS,
  agentDeniedDirs,
  fileMapEntryOf,
  fileMapFilter,
  globToRegExp,
  isSystemRootId,
  namespacesOverlap,
} from '../../shared/root-kinds.js';

// Shared by both describe blocks (the kind-declaration tests build registries and temp projects too).
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const user = [
  { id: 'pages', name: 'Pages', dir: 'pages', builtin: true },
  { id: 'adr', name: 'ADRs', dir: 'docs/adr', builtin: false },
];

/** 2.1.8 — the root registry: user roots (kind `pages`) + five system roots in code. */
describe('RootRegistry', () => {
  it('lists the user roots (kind pages, roots[] order) followed by the five system roots', () => {
    const reg = new RootRegistry(user);
    expect(reg.list().map((r) => [r.id, r.kind, r.dir])).toEqual([
      ['pages', 'pages', 'pages'],
      ['adr', 'pages', 'docs/adr'],
      ['plans', 'plans', '.claude4spec/plans'],
      ['briefs', 'briefs', '.claude4spec/briefs'],
      ['patches', 'patches', '.claude4spec/patches'],
      ['entities', 'entities', '.claude4spec/entities'],
      ['releases', 'releases', '.claude4spec/releases'],
      // 2.1.9 — M52's `skills` kind (source `code`), registered after the core kinds.
      ['skills', 'skills', '.claude4spec/skills'],
      // M66 `zqxu0hmm` — the `workflow-runs` kind (source `code`, no capability).
      ['workflow-runs', 'workflow-runs', '.claude4spec/workflow-runs'],
    ]);
    expect(reg.builtin().id).toBe('pages');
    expect(reg.pages().map((r) => r.id)).toEqual(['pages', 'adr']);
  });

  it('gates behaviour by the kind: release roots, reference roots, roots selecting a reaction', () => {
    const reg = new RootRegistry(user);
    expect(reg.withFlag('release').map((r) => r.id)).toEqual(['pages', 'adr', 'entities']);
    expect(reg.withFlag('references').map((r) => r.id)).toEqual(['pages', 'adr', 'skills']);
    expect(reg.selecting('m06-anchor-injection').map((r) => r.id)).toEqual(['pages', 'adr', 'plans']);
    expect(reg.selecting('m06-section-indexer').map((r) => r.id)).toEqual(['pages', 'adr']);
  });

  it('the agent deny-set is the dir of every root whose kind has agentDirectFs = false', () => {
    expect(agentDeniedDirs(user)).toEqual([
      '.claude4spec/plans',
      '.claude4spec/briefs',
      '.claude4spec/patches',
      '.claude4spec/entities',
      '.claude4spec/releases',
      '.claude4spec/workflow-runs',
    ]);
    // 2.1.9 — the `skills` system root keeps agentDirectFs = yes (M52): not denied.
    expect(SYSTEM_ROOTS.map((r) => r.dir)).toContain('.claude4spec/skills');
  });

  it('[ac:ac-przy-config-json-z-kluczem-dir-dla-pl] a legacy plansDir pointing elsewhere warns, and plans still resolve ONLY to .claude4spec/plans', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-registry-'));
    dirs.push(cwd);
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'x', roots: [user[0]], plansDir: 'docs/plans' }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = readConfig(cwd);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/plansDir.*\.claude4spec\/plans/);
    expect(cfg).not.toHaveProperty('plansDir');
    expect(new RootRegistry(cfg.roots).system('plans').dir).toBe('.claude4spec/plans');
  });
});

describe('root kinds', () => {
  it('merges a kind file map into one mechanical filter per accepted format set', () => {
    expect(fileMapFilter('pages', ['markdown'])).toBe('**/*.{md,mdx}');
    expect(fileMapFilter('pages', ['markdown', 'json', 'raw'])).toBe('**/*.{md,mdx,html}');
    expect(fileMapFilter('entities', ['markdown'])).toBeUndefined();
    expect(fileMapFilter('releases', ['json'])).toBe('*.json');
  });

  it('narrows the filter by version track: only `file_version` entries, in any format (M17 yg8keaew)', () => {
    const all = ['markdown', 'json', 'raw'] as const;
    // pages: `.html` is track `none`, so it falls out.
    expect(fileMapFilter('pages', all, ['file_version'])).toBe('**/*.{md,mdx}');
    expect(fileMapFilter('plans', all, ['file_version'])).toBe('*.md');
    // entities (`entity_version`) and releases (`none`) carry no `file_version` entry.
    expect(fileMapFilter('entities', all, ['file_version'])).toBeUndefined();
    expect(fileMapFilter('releases', all, ['file_version'])).toBeUndefined();
  });

  it('namespaces exclude dot-segment subtrees, both ways', () => {
    expect(namespacesOverlap('.', '.claude4spec/plans')).toBe(false);
    expect(namespacesOverlap('.claude4spec', '.claude4spec/plans')).toBe(true);
    expect(namespacesOverlap('.claude4spec/plans/x', '.claude4spec/plans')).toBe(true);
    expect(namespacesOverlap('docs', 'docs/adr')).toBe(true);
    expect(namespacesOverlap('docs', 'docs/.hidden')).toBe(false);
    // Non-canonical spellings of a system root's dir still collide with it.
    expect(namespacesOverlap('pages/../.claude4spec/plans', '.claude4spec/plans')).toBe(true);
    expect(namespacesOverlap('.claude4spec//plans', '.claude4spec/plans')).toBe(true);
    expect(namespacesOverlap('./.claude4spec/./plans/', '.claude4spec/plans')).toBe(true);
  });

  it('the `entities` system root is a registry entry from code: id = kind, fixed .claude4spec/entities, hidden, reserved id, found by kind even when the base root is renamed (M02 l13model0)', () => {
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', builtin: true }]);
    const entities = renamed.system('entities');
    expect(entities).toEqual({ id: 'entities', name: 'Entities', dir: '.claude4spec/entities', kind: 'entities', builtin: false });
    expect(SYSTEM_ROOTS.filter((r) => r.kind === 'entities')).toHaveLength(1);
    expect(KIND_DECLARATIONS.entities.source).toBe('code');
    expect(KIND_DECLARATIONS.entities.sidebar).toBe('hidden');
    expect(isSystemRootId('entities')).toBe(true);
    // A root at `.` coexists with the fixed dir: the dot subtree is outside its namespace (D4).
    expect(namespacesOverlap('.', entities.dir)).toBe(false);
  });

  it('M29 f952122v: the `entities` kind declaration — tags.json on HEAD, */*.json on entity_version, only `release` = yes, reaction m29-entity-indexer', () => {
    const decl = KIND_DECLARATIONS.entities;
    expect(decl).toEqual({
      kind: 'entities',
      source: 'code',
      sidebar: 'hidden',
      fileMap: [
        { pattern: 'tags.json', format: 'json', track: 'HEAD' },
        { pattern: '*/*.json', format: 'json', track: 'entity_version' },
      ],
      flags: { release: true, references: false, agentDirectFs: false, zapis: true },
      reactions: ['m29-entity-indexer'],
    });
    // First matching entry wins: tag definitions vs one entity snapshot per `<type>/<slug>.json`.
    expect(fileMapEntryOf('entities', 'tags.json')).toMatchObject({ format: 'json', track: 'HEAD' });
    expect(fileMapEntryOf('entities', 'endpoint/get-user.json')).toMatchObject({ format: 'json', track: 'entity_version' });
    expect(fileMapEntryOf('entities', 'endpoint\\get-user.json')?.track).toBe('entity_version');
    // Anything else in the root is not an entry of the kind.
    expect(fileMapEntryOf('entities', 'other.json')).toBeUndefined();
    expect(fileMapEntryOf('entities', 'endpoint/nested/x.json')).toBeUndefined();
    expect(fileMapEntryOf('entities', 'endpoint/tags.json')?.track).toBe('entity_version');
    expect(fileMapEntryOf('entities', 'notes.md')).toBeUndefined();
    // The indexer's binding filter is exactly that map, compiled by the matcher M40 uses.
    const filter = fileMapFilter('entities', ['json'])!;
    expect(filter).toBe('{tags.json,*/*.json}');
    const re = globToRegExp(filter);
    expect(['tags.json', 'endpoint/a.json', 'dto/b.json'].every((p) => re.test(p))).toBe(true);
    expect(['other.json', 'a/b/c.json', 'endpoint/a.md', 'xtags.json'].some((p) => re.test(p))).toBe(false);
    // No file_version entry: m17-capture can never be bound on it; the HEAD entry alone is selectable by track.
    expect(fileMapFilter('entities', ['json'], ['file_version'])).toBeUndefined();
    expect(fileMapFilter('entities', ['json'], ['HEAD'])).toBe('tags.json');
    // Only `release` is set, so the entities root (and only it among system roots) joins the release-flag roots.
    const reg = new RootRegistry(user);
    expect(reg.withFlag('release').filter((r) => r.kind !== 'pages').map((r) => r.id)).toEqual(['entities']);
    expect(reg.withFlag('references').some((r) => r.kind === 'entities')).toBe(false);
    expect(reg.withFlag('agentDirectFs', false).map((r) => r.id)).toContain('entities');
    expect(reg.selecting('m29-entity-indexer').map((r) => r.id)).toEqual(['entities']);
  });

  it('M17 1dufnk2n: the `releases` kind declaration — one root from code at .claude4spec/releases, *.json on track none, only `zapis` = yes, reaction m29-release-cache', () => {
    expect(KIND_DECLARATIONS.releases).toEqual({
      kind: 'releases',
      source: 'code',
      sidebar: 'hidden',
      fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
      flags: { release: false, references: false, agentDirectFs: false, zapis: true },
      reactions: ['m29-release-cache'],
    });
    // Exactly one root, reserved id, fixed dir — found by kind even under a renamed base root at `.`.
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', builtin: true }]);
    expect(renamed.system('releases')).toEqual({ id: 'releases', name: 'Releases', dir: '.claude4spec/releases', kind: 'releases', builtin: false });
    expect(SYSTEM_ROOTS.filter((r) => r.kind === 'releases')).toHaveLength(1);
    expect(isSystemRootId('releases')).toBe(true);
    // A legacy `releasesDir` key does not move it.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-releases-root-'));
    dirs.push(cwd);
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'x', roots: [user[0]], releasesDir: 'elsewhere' }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = readConfig(cwd);
    expect(cfg).not.toHaveProperty('releasesDir');
    expect(new RootRegistry(cfg.roots).system('releases').dir).toBe('.claude4spec/releases');
    // The release metadata record is the root's only entry; anything else is not a file of the kind.
    expect(fileMapEntryOf('releases', 'v1-0.json')).toMatchObject({ format: 'json', track: 'none' });
    expect(fileMapEntryOf('releases', 'nested/v1-0.json')).toBeUndefined();
    expect(fileMapEntryOf('releases', 'notes.md')).toBeUndefined();
    // Not in the release-flag set (git pathspecs add it separately, m17reldiff); release cache bound on it only.
    const reg = new RootRegistry(user);
    expect(reg.withFlag('release').some((r) => r.kind === 'releases')).toBe(false);
    expect(reg.selecting('m29-release-cache').map((r) => r.id)).toEqual(['releases']);
  });

  it('M17 9vwvitnu: the two iterations — release-flag roots (git pathspecs) are the `pages` roots plus `entities`; the `pages`-kind roots (file_version track, roots/paths filters) leave out every system root', () => {
    const reg = new RootRegistry(user);
    expect(reg.pages().map((r) => r.id)).toEqual(['pages', 'adr']);
    expect(reg.withFlag('release').map((r) => r.id)).toEqual(['pages', 'adr', 'entities']);
    // plans/briefs/patches/skills carry file_version rows but are not of kind `pages` — out of the release by construction (2.1.52: skills).
    for (const kind of ['plans', 'briefs', 'patches', 'skills'] as const) {
      expect(KIND_DECLARATIONS[kind].fileMap.some((e) => e.track === 'file_version')).toBe(true);
      expect(reg.pages().some((r) => r.kind === kind)).toBe(false);
      expect(reg.withFlag('release').some((r) => r.kind === kind)).toBe(false);
    }
  });

  it('every kind carries the four policy flags (2.1.111: no `gitignore`) and only system kinds come from code', () => {
    for (const decl of Object.values(KIND_DECLARATIONS)) {
      expect(Object.keys(decl.flags).sort()).toEqual(['agentDirectFs', 'references', 'release', 'zapis']);
      expect(decl.flags).not.toHaveProperty('gitignore');
      expect(decl.source).toBe(decl.kind === 'pages' ? 'config' : 'code');
    }
  });
});

describe('2.1.9 — M52 i5frb6it: the `skills` kind declaration', () => {
  it('one root from code: id `skills` (reserved), fixed .claude4spec/skills, references + agentDirectFs, only m17-capture, a sidebar reducer', () => {
    const decl = KIND_DECLARATIONS.skills;
    expect(decl.source).toBe('code');
    expect(decl.flags).toEqual({ release: false, references: true, agentDirectFs: true, zapis: true });
    expect(decl.reactions).toEqual(['m17-capture']);
    expect(typeof decl.sidebar).toBe('object');
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', builtin: true }]);
    expect(renamed.system('skills')).toEqual({ id: 'skills', name: 'Skills', dir: '.claude4spec/skills', kind: 'skills', builtin: false });
    expect(isSystemRootId('skills')).toBe(true);
    expect(namespacesOverlap('.', '.claude4spec/skills')).toBe(false);
    // In the reference graph beside the page roots, never addressable by discovery.
    expect(renamed.referenceOnly()).toEqual([
      { root: { id: 'skills', name: 'Skills', dir: '.claude4spec/skills', builtin: false }, kind: 'skills' },
    ]);
    expect(renamed.pages().some((r) => r.kind === 'skills')).toBe(false);
  });

  it('file map, first match wins: */SKILL.md markdown with the skill-registry header (all fields mutable), other package markdown versioned, everything else raw and unversioned', () => {
    expect(fileMapEntryOf('skills', 'pkg/SKILL.md')).toMatchObject({ format: 'markdown', track: 'file_version' });
    expect(fileMapEntryOf('skills', 'pkg/SKILL.md')?.header?.mutable).toEqual(
      expect.arrayContaining(['title', 'description', 'version', 'language', 'scope', 'contextTypes']),
    );
    expect(fileMapEntryOf('skills', 'pkg/SKILL.md')?.header?.immutable).toEqual([]);
    expect(fileMapEntryOf('skills', 'pkg/workflows/brief.md')).toMatchObject({ format: 'markdown', track: 'file_version' });
    expect(fileMapEntryOf('skills', 'pkg/notes.mdx')?.header).toBeUndefined();
    expect(fileMapEntryOf('skills', 'pkg/img/diagram.png')).toMatchObject({ format: 'raw', track: 'none' });
    expect(fileMapEntryOf('skills', 'loose.md')).toMatchObject({ format: 'raw', track: 'none' });
    // The M40 filters merge the entries (a brace pattern is expanded into the alternation).
    const versioned = fileMapFilter('skills', ['markdown', 'json', 'raw'], ['file_version'])!;
    expect(versioned).toBe('{*/SKILL.md,*/**/*.md,*/**/*.mdx}');
    const re = globToRegExp(versioned);
    expect(['a/SKILL.md', 'a/w/brief.md', 'a/x.mdx'].every((p) => re.test(p))).toBe(true);
    expect(['loose.md', 'a/img.png'].some((p) => re.test(p))).toBe(false);
    const all = globToRegExp(fileMapFilter('skills', ['markdown', 'json', 'raw'])!);
    expect(['a/SKILL.md', 'a/img.png', 'loose.md', 'a/b/c.txt'].every((p) => all.test(p))).toBe(true);
  });

  it('the reducer: one accordion per first-level directory holding any file, key = path = the directory, label = SKILL.md title else the directory, alphabetical by label; a loose file adds none', () => {
    const reducer = KIND_DECLARATIONS.skills.sidebar;
    if (typeof reducer !== 'object') throw new Error('skills declares a reducer');
    expect(reducer.glob).toBe('*/SKILL.md');
    const out = reducer.reduce({
      paths: ['zeta/SKILL.md', 'alpha/SKILL.md', 'alpha/workflows/brief.md', 'no-entry/notes.md', 'loose.md'],
      frontmatter: new Map<string, Record<string, unknown>>([
        ['zeta/SKILL.md', { title: 'Authoring guide' }],
        ['alpha/SKILL.md', {}],
      ]),
    });
    expect(out).toEqual([
      { key: 'alpha', label: 'alpha', path: 'alpha' },
      { key: 'zeta', label: 'Authoring guide', path: 'zeta' },
      { key: 'no-entry', label: 'no-entry', path: 'no-entry' },
    ]);
  });
});

describe('2.1.89 — M62 fxwttx2v: the `sources` kind declaration', () => {
  it('one root from code at `.` (the project directory), only with `code-root`; an `accordion`; images raw, everything else text, both unversioned; the exclusions; every flag `nie` (zapis included); no reactions', () => {
    const decl = KIND_DECLARATIONS.sources;
    expect(decl.source).toBe('code');
    expect(decl.dir).toBe('.');
    expect(decl.capability).toBe('code-root');
    expect(decl.sidebar).toBe('accordion');
    expect(decl.fileMap).toEqual([
      { pattern: '**/*.{png,jpg,jpeg,gif,webp,ico,svg}', format: 'raw', track: 'none' },
      { pattern: '**/*', format: 'text', track: 'none' },
    ]);
    expect(fileMapEntryOf('sources', 'assets/logo.svg')).toMatchObject({ format: 'raw' });
    expect(fileMapEntryOf('sources', 'src/index.ts')).toMatchObject({ format: 'text' });
    expect(fileMapEntryOf('sources', 'README.md')).toMatchObject({ format: 'text' });
    expect(decl.exclusions).toEqual(['.git/**', '**/.claude4spec/**', '**/node_modules/**', '.gitignore']);
    expect(decl.flags).toEqual({ release: false, references: false, agentDirectFs: false, zapis: false });
    expect(decl.reactions).toEqual([]);
    // The registry: no `sources` root without the capability; with it, id `sources` at `.`.
    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }];
    expect(new RootRegistry(userRoots).get('sources')).toBeUndefined();
    expect(SYSTEM_ROOTS.some((r) => r.kind === 'sources')).toBe(false);
    const withCap = new RootRegistry(userRoots, { capabilities: new Set(['code-root']) });
    expect(withCap.system('sources')).toEqual({ id: 'sources', name: 'Code', dir: '.', kind: 'sources', builtin: false });
    expect(withCap.facades().map((r) => r.id)).toContain('sources');
    expect(withCap.withFlag('zapis', false).map((r) => r.id)).toEqual(['sources', 'workflow-runs']);
  });
});

describe('2.1.107 — M65 7hayx8ii: the `implementations` kind declaration', () => {
  const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }];

  it('one root from code, reserved id `implementations`, fixed .claude4spec/implementations, only with `code-write`; hidden; *.json on track none; the dot rule; every flag `nie`; no reactions', () => {
    expect(KIND_DECLARATIONS.implementations).toEqual({
      kind: 'implementations',
      source: 'code',
      capability: 'code-write',
      sidebar: 'hidden',
      fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
      flags: { release: false, references: false, agentDirectFs: false, zapis: false },
      reactions: [],
    });
    // No exclusions field = the dot rule; no `dir` = `.claude4spec/<kind>`.
    expect(KIND_DECLARATIONS.implementations.exclusions).toBeUndefined();
    expect(KIND_DECLARATIONS.implementations.dir).toBeUndefined();
    expect(fileMapEntryOf('implementations', 'v1-to-v2.json')).toMatchObject({ format: 'json', track: 'none' });
    expect(fileMapEntryOf('implementations', 'nested/v1.json')).toBeUndefined();
    expect(fileMapEntryOf('implementations', 'notes.md')).toBeUndefined();
    // No version track: m17-capture can never bind on it.
    expect(fileMapFilter('implementations', ['json'], ['file_version'])).toBeUndefined();
  });

  it('the registry holds its root only with code-write; it has no facade, is read-only, outside every flag set and disjoint from the `sources` root at `.`', () => {
    expect(SYSTEM_ROOTS.some((r) => r.kind === 'implementations')).toBe(false);
    expect(new RootRegistry(userRoots).get('implementations')).toBeUndefined();
    expect(new RootRegistry(userRoots, { capabilities: new Set(['code-root']) }).get('implementations')).toBeUndefined();
    const reg = new RootRegistry(userRoots, { capabilities: new Set(['code-root', 'code-write']) });
    expect(reg.system('implementations')).toEqual({
      id: 'implementations',
      name: 'Implementations',
      dir: '.claude4spec/implementations',
      kind: 'implementations',
      builtin: false,
    });
    expect(reg.facades().some((r) => r.kind === 'implementations')).toBe(false);
    expect(reg.withFlag('zapis', false).map((r) => r.id)).toEqual(['sources', 'implementations', 'workflow-runs']);
    expect(reg.withFlag('agentDirectFs', false).map((r) => r.id)).toContain('implementations');
    for (const flag of ['release', 'references'] as const) {
      expect(reg.withFlag(flag).some((r) => r.kind === 'implementations')).toBe(false);
    }
    expect(namespacesOverlap('.', '.claude4spec/implementations')).toBe(false);
  });
});

describe('M66 zqxu0hmm: the `workflow-runs` kind declaration', () => {
  const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }];

  it('one root from code, reserved id `workflow-runs`, fixed .claude4spec/workflow-runs; hidden; *.json on track none; the dot rule; every flag `nie`; no reactions', () => {
    expect(KIND_DECLARATIONS['workflow-runs']).toEqual({
      kind: 'workflow-runs',
      source: 'code',
      name: 'Workflow runs',
      sidebar: 'hidden',
      fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
      flags: { release: false, references: false, agentDirectFs: false, zapis: false },
      reactions: [],
    });
    expect(KIND_DECLARATIONS['workflow-runs'].capability).toBeUndefined();
    expect(KIND_DECLARATIONS['workflow-runs'].exclusions).toBeUndefined();
    expect(KIND_DECLARATIONS['workflow-runs'].dir).toBeUndefined();
    expect(fileMapEntryOf('workflow-runs', 'run-1.json')).toMatchObject({ format: 'json', track: 'none' });
    expect(fileMapEntryOf('workflow-runs', 'nested/run-1.json')).toBeUndefined();
    expect(fileMapEntryOf('workflow-runs', 'notes.md')).toBeUndefined();
    expect(fileMapFilter('workflow-runs', ['json'], ['file_version'])).toBeUndefined();
  });

  it('the registry holds its root in every project; it has no facade, is read-only, denied to the agent, outside the release and reference sets', () => {
    expect(SYSTEM_ROOTS.filter((r) => r.kind === 'workflow-runs')).toHaveLength(1);
    for (const reg of [
      new RootRegistry(userRoots),
      new RootRegistry(userRoots, { capabilities: new Set(['code-root', 'code-write']) }),
    ]) {
      expect(reg.system('workflow-runs')).toEqual({
        id: 'workflow-runs',
        name: 'Workflow runs',
        dir: '.claude4spec/workflow-runs',
        kind: 'workflow-runs',
        builtin: false,
      });
      expect(reg.facades().some((r) => r.kind === 'workflow-runs')).toBe(false);
      expect(reg.withFlag('zapis', false).map((r) => r.id)).toContain('workflow-runs');
      expect(reg.withFlag('agentDirectFs', false).map((r) => r.id)).toContain('workflow-runs');
      for (const flag of ['release', 'references'] as const) {
        expect(reg.withFlag(flag).some((r) => r.kind === 'workflow-runs')).toBe(false);
      }
    }
    expect(agentDeniedDirs(userRoots)).toContain('.claude4spec/workflow-runs');
    expect(namespacesOverlap('.', '.claude4spec/workflow-runs')).toBe(false);
  });
});
