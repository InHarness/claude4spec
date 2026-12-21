import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RootRegistry } from './registry.js';
import { readConfig, validateRootDirs } from '../config.js';
import { capabilityModelOf, hostSubjectRegistry } from '../project-types/capabilities.js';
import { ROOT_REGISTRY_INVALID, assertRootKindSubjects } from './kind-subjects.js';
import {
  CODE_KIND_ADDRESSES,
  KIND_DECLARATIONS,
  SYSTEM_ROOTS,
  USER_ROOT_KINDS,
  agentDeniedDirs,
  codeKindAddress,
  codeRootsFor,
  registryList,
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
  { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true },
  { id: 'adr', name: 'ADRs', dir: 'docs/adr', kind: 'pages' as const, builtin: false },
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

  it('the agent deny-set ("Always excluded") is the user roots with agentDirectFs = false plus the fixed dir of every `code` kind with agentDirectFs = false, workflow included', () => {
    expect(agentDeniedDirs(user)).toEqual([
      '.claude4spec/plans',
      '.claude4spec/briefs',
      '.claude4spec/patches',
      '.claude4spec/entities',
      '.claude4spec/releases',
      '.claude4spec/workflow-runs',
      '.claude4spec/workflow',
    ]);
    // 2.2.20 (M05 `8lk6hpxp`) — whatever the project's type: a codebase project's
    // `sources` root comes first, then the enum's dirs, `.claude4spec/plans` and
    // `.claude4spec/workflow` among them; no duplicates.
    const codebaseDenied = agentDeniedDirs([{ id: 'code', name: 'Code', dir: 'src', kind: 'sources' }]);
    expect(codebaseDenied).toEqual([
      'src',
      '.claude4spec/plans',
      '.claude4spec/briefs',
      '.claude4spec/patches',
      '.claude4spec/entities',
      '.claude4spec/releases',
      '.claude4spec/workflow-runs',
      '.claude4spec/workflow',
    ]);
    expect(agentDeniedDirs([])).toEqual(agentDeniedDirs(user));
    expect(new Set(codebaseDenied).size).toBe(codebaseDenied.length);
    expect(agentDeniedDirs(user)).not.toContain('.claude4spec/skills');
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
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', kind: 'pages', builtin: true }]);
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
      subject: 'entities',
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
      subject: 'releases',
      source: 'code',
      sidebar: 'hidden',
      fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
      flags: { release: false, references: false, agentDirectFs: false, zapis: true },
      reactions: ['m29-release-cache'],
    });
    // Exactly one root, reserved id, fixed dir — found by kind even under a renamed base root at `.`.
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', kind: 'pages', builtin: true }]);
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
      expect(decl.source).toBe((USER_ROOT_KINDS as readonly string[]).includes(decl.kind) ? 'config' : 'code');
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
    const renamed = new RootRegistry([{ id: 'docs', name: 'Docs', dir: '.', kind: 'pages', builtin: true }]);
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
      expect.arrayContaining(['title', 'description', 'compatVersion', 'language', 'scope', 'contextTypes']),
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
  it('2.1.169: a kind with the source „konfiguracja” (no reserved id, no fixed dir); an `accordion`; images raw, everything else text, both on the track `HEAD` (2.1.121); the exclusions; `release` tak (2.1.121), every other flag `nie` (zapis included); no reactions', () => {
    const decl = KIND_DECLARATIONS.sources;
    expect(decl.source).toBe('config');
    expect(decl.dir).toBeUndefined();
    expect(decl.subject).toBe('sources');
    expect(decl.onlyWithSubject).toBeUndefined();
    expect(isSystemRootId('sources')).toBe(false);
    expect(decl.sidebar).toBe('accordion');
    expect(decl.fileMap).toEqual([
      { pattern: '**/*.{png,jpg,jpeg,gif,webp,ico,svg}', format: 'raw', track: 'HEAD' },
      { pattern: '**/*', format: 'text', track: 'HEAD' },
    ]);
    expect(fileMapEntryOf('sources', 'assets/logo.svg')).toMatchObject({ format: 'raw' });
    expect(fileMapEntryOf('sources', 'src/index.ts')).toMatchObject({ format: 'text' });
    expect(fileMapEntryOf('sources', 'README.md')).toMatchObject({ format: 'text' });
    expect(decl.exclusions).toEqual(['**/.git/**', '**/.claude4spec/**', '**/node_modules/**', '.gitignore']);
    expect(decl.flags).toEqual({ release: true, references: false, agentDirectFs: false, zapis: false });
    expect(decl.reactions).toEqual([]);
    // The registry: the capability alone registers no `sources` root — only `roots[]` entries do.
    const pagesOnly = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    expect(new RootRegistry(pagesOnly, { capabilities: new Set(['sources']) }).byKind('sources')).toEqual([]);
    expect(SYSTEM_ROOTS.some((r) => r.kind === 'sources')).toBe(false);
    const withCode = new RootRegistry(
      [
        { id: 'api', name: 'API', dir: 'api', kind: 'sources' as const },
        { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' as const },
      ],
      // 2.2.20: the project's Capability Model — the type's items plus every `inEveryType` subject.
      { capabilities: capabilityModelOf(['sources', 'multi-root']) },
    );
    expect(withCode.byKind('sources')).toEqual([
      { id: 'api', name: 'API', dir: 'api', kind: 'sources', builtin: false },
      { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources', builtin: false },
    ]);
    expect(withCode.facades().map((r) => r.id)).toEqual(expect.arrayContaining(['api', 'frontend']));
    expect(withCode.withFlag('zapis', false).map((r) => r.id)).toEqual(['api', 'frontend', 'workflow-runs']);
    // 2.1.121 (M62 fxwttx2v): the code root is release content.
    expect(withCode.withFlag('release').map((r) => r.id)).toContain('api');
  });

  it('[ac:ac-trzy-pary-pagesservice-pageswatcher] 2.1.169: the kind of a user root is read from its entry\'s `kind`, never from its id or dir', () => {
    const reg = new RootRegistry([
      { id: 'sources', name: 'Docs', dir: 'docs', kind: 'pages' as const, builtin: true },
      { id: 'pages', name: 'Code', dir: 'src', kind: 'sources' as const },
    ]);
    expect(reg.get('sources')?.kind).toBe('pages');
    expect(reg.get('pages')?.kind).toBe('sources');
    expect(reg.pages().map((r) => r.id)).toEqual(['sources']);
    expect(reg.builtin().id).toBe('sources');
  });
});

describe('2.1.115 — M65: the `implementations` kind is gone', () => {
  const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];

  it('no declaration of the kind; a project that admits brief implementation (`sources` + `commands` + `briefs`) registers no root beyond one with the subject `sources` alone, and nothing under the id `implementations`', () => {
    expect(Object.keys(KIND_DECLARATIONS)).not.toContain('implementations');
    expect(SYSTEM_ROOTS.some((r) => (r.kind as string) === 'implementations')).toBe(false);
    const reg = new RootRegistry(userRoots, { capabilities: capabilityModelOf(['sources', 'commands', 'briefs']) });
    expect(reg.get('implementations')).toBeUndefined();
    expect(reg.withFlag('zapis', false).map((r) => r.id)).toEqual(['workflow-runs']);
    expect(reg.withFlag('agentDirectFs', false).map((r) => r.id)).not.toContain('implementations');
  });
});

describe('M66 zqxu0hmm: the `workflow-runs` kind declaration', () => {
  const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];

  it('one root from code, reserved id `workflow-runs`, fixed .claude4spec/workflow-runs; hidden; *.json on track none; the dot rule; every flag `nie`; no reactions', () => {
    expect(KIND_DECLARATIONS['workflow-runs']).toEqual({
      kind: 'workflow-runs',
      subject: 'workflow-runs',
      source: 'code',
      name: 'Workflow runs',
      sidebar: 'hidden',
      fileMap: [{ pattern: '*.json', format: 'json', track: 'none' }],
      flags: { release: false, references: false, agentDirectFs: false, zapis: false },
      reactions: [],
    });
    expect(KIND_DECLARATIONS['workflow-runs'].onlyWithSubject).toBeUndefined();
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
      new RootRegistry(userRoots, { capabilities: capabilityModelOf(['sources', 'commands', 'briefs']) }),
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
    expect(agentDeniedDirs(userRoots)).toContain('.claude4spec/workflow');
    expect(agentDeniedDirs(userRoots)).toContain('.claude4spec/plans');
    expect(namespacesOverlap('.', '.claude4spec/workflow-runs')).toBe(false);
  });
});

describe('2.2.20 — brief §1.1: a `code` kind without its subject has no registry entry', () => {
  const pagesRoot = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
  const codeRoot = [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' as const }];
  const ids = (roots: readonly { id: string }[]) => roots.map((r) => r.id);
  // The Capability Model of each type of `project-types/entries.ts`: its subjects plus every `inEveryType` one.
  const spec = () => new RootRegistry(pagesRoot, { capabilities: capabilityModelOf(['pages', 'entities', 'plans', 'patches']) });
  const skill = () => new RootRegistry(pagesRoot, { capabilities: capabilityModelOf(['pages', 'plans', 'patches']) });
  const codebase = () => new RootRegistry(codeRoot, { capabilities: capabilityModelOf(['sources', 'briefs', 'commands']) });
  const workflow = () => new RootRegistry([], { capabilities: capabilityModelOf(['workflow']) });
  const agent = () => new RootRegistry(pagesRoot, { capabilities: capabilityModelOf(['pages', 'entities', 'plans']) });

  it('per type, the code roots are exactly those of the subjects in the model (releases, skills, workflow-runs in every type)', () => {
    expect(ids(spec().codeRoots())).toEqual(['plans', 'patches', 'entities', 'releases', 'skills', 'workflow-runs']);
    expect(ids(skill().codeRoots())).toEqual(['plans', 'patches', 'releases', 'skills', 'workflow-runs']);
    expect(ids(codebase().codeRoots())).toEqual(['briefs', 'releases', 'skills', 'workflow-runs']);
    expect(ids(workflow().codeRoots())).toEqual(['releases', 'skills', 'workflow-runs', 'workflow']);
    expect(ids(agent().codeRoots())).toEqual(['plans', 'entities', 'releases', 'skills', 'workflow-runs']);
  });

  it('Codebase: no plans/patches/entities entry — absent from list(), byKind(), get(), withFlag(...), selecting(...); system(kind) throws', () => {
    const reg = codebase();
    expect(ids(reg.list())).toEqual(['code', 'briefs', 'releases', 'skills', 'workflow-runs']);
    for (const kind of ['plans', 'patches', 'entities'] as const) {
      expect(reg.get(kind)).toBeUndefined();
      expect(reg.byKind(kind)).toEqual([]);
      expect(() => reg.system(kind)).toThrow(`root registry: no root of kind '${kind}'`);
    }
    expect(ids(reg.withFlag('release'))).toEqual(['code']);
    expect(ids(reg.withFlag('agentDirectFs', false))).toEqual(['code', 'briefs', 'releases', 'workflow-runs']);
    expect(ids(reg.withFlag('zapis'))).toEqual(['briefs', 'releases', 'skills']);
    expect(reg.selecting('m29-entity-indexer')).toEqual([]);
    expect(ids(reg.selecting('m17-capture'))).toEqual(['briefs', 'skills']);
  });

  it('spec: no briefs entry; agent: no patches entry (patches follows the subject `patches`, not `pages`)', () => {
    const s = spec();
    expect(s.get('briefs')).toBeUndefined();
    expect(() => s.system('briefs')).toThrow(/no root of kind 'briefs'/);
    expect(ids(s.withFlag('release'))).toEqual(['pages', 'entities']);
    expect(ids(s.selecting('m17-capture'))).toEqual(['pages', 'plans', 'patches', 'skills']);
    const a = agent();
    expect(a.get('patches')).toBeUndefined();
    expect(a.get('briefs')).toBeUndefined();
    expect(() => a.system('patches')).toThrow(/no root of kind 'patches'/);
    expect(ids(a.withFlag('agentDirectFs', false))).toEqual(['plans', 'entities', 'releases', 'workflow-runs']);
    const sk = skill();
    expect(sk.get('entities')).toBeUndefined();
    expect(ids(sk.withFlag('release'))).toEqual(['pages']);
  });

  it('workflow: only the `workflow` root joins the every-type roots; without the subject it has no entry', () => {
    const reg = workflow();
    expect(reg.system('workflow')).toEqual({ id: 'workflow', name: 'Workflow', dir: '.claude4spec/workflow', kind: 'workflow', builtin: false });
    expect(ids(reg.withFlag('release'))).toEqual(['workflow']);
    expect(spec().get('workflow')).toBeUndefined();
  });

  it('the enum of every `code` kind keeps each fixed address (id = kind, fixed dir), `workflow` included, whatever the subjects', () => {
    expect(CODE_KIND_ADDRESSES.map((r) => [r.id, r.kind, r.dir])).toEqual([
      ['plans', 'plans', '.claude4spec/plans'],
      ['briefs', 'briefs', '.claude4spec/briefs'],
      ['patches', 'patches', '.claude4spec/patches'],
      ['entities', 'entities', '.claude4spec/entities'],
      ['releases', 'releases', '.claude4spec/releases'],
      ['skills', 'skills', '.claude4spec/skills'],
      ['workflow-runs', 'workflow-runs', '.claude4spec/workflow-runs'],
      ['workflow', 'workflow', '.claude4spec/workflow'],
    ]);
    expect(codeKindAddress('plans')).toEqual({ id: 'plans', name: 'Plans', dir: '.claude4spec/plans', kind: 'plans', builtin: false });
    // The address does not depend on the project: a Codebase registry has no `plans` root, the enum still has its address.
    expect(codebase().get('plans')).toBeUndefined();
    expect(CODE_KIND_ADDRESSES.some((r) => r.kind === 'plans')).toBe(true);
  });

  it('`workflow` is reserved and its fixed dir is in the collision set also without the subject `workflow`; it stays out of the no-project list (onlyWithSubject)', () => {
    expect(CODE_KIND_ADDRESSES.some((r) => r.kind === 'workflow')).toBe(true);
    expect(isSystemRootId('workflow')).toBe(true);
    // onlyWithSubject still matters: the list a caller without a project gets leaves `workflow` out.
    expect(KIND_DECLARATIONS.workflow.onlyWithSubject).toBe(true);
    expect(SYSTEM_ROOTS.some((r) => r.kind === 'workflow')).toBe(false);
    // The project has no `workflow` root, yet its address is reserved.
    const caps = capabilityModelOf(['sources', 'briefs', 'commands']);
    expect(caps.has('workflow')).toBe(false);
    expect(codebase().get('workflow')).toBeUndefined();
    for (const d of ['.claude4spec/workflow', '.claude4spec/workflow/x']) {
      expect(validateRootDirs([{ id: 'code', dir: d }], caps).errors).toEqual(["config.json: 'code' overlaps write-target 'workflow'"]);
      expect(validateRootDirs([{ id: 'code', dir: d }]).errors).toEqual(["config.json: 'code' overlaps write-target 'workflow'"]);
    }
    expect(validateRootDirs([{ id: 'code', dir: '.' }], caps).errors).toEqual([]);
  });

  it('without a Capability Model (no project: tools, tests) the list carries SYSTEM_ROOTS; an empty model carries no code root', () => {
    expect(codeRootsFor(undefined)).toEqual([...SYSTEM_ROOTS]);
    expect(registryList(pagesRoot).slice(1)).toEqual([...SYSTEM_ROOTS]);
    expect(ids(new RootRegistry(pagesRoot).codeRoots())).toEqual(ids(SYSTEM_ROOTS));
    expect(codeRootsFor(new Set())).toEqual([]);
    expect(ids(new RootRegistry(pagesRoot, { capabilities: new Set(['pages']) }).list())).toEqual(['pages']);
  });
});

describe('2.2.20 — M57 rdztxzb8: presence of a subject is read from the Capability Model, never from the subject registry', () => {
  const pagesRoot = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
  const ids = (roots: readonly { id: string }[]) => roots.map((r) => r.id);

  it('the model of a type carries every inEveryType subject, so the releases/skills/workflow-runs roots stay in every type', () => {
    const everyType = hostSubjectRegistry().inEveryType();
    expect(everyType).toEqual(expect.arrayContaining(['releases', 'skills', 'workflow-runs']));
    // Even a type listing nothing: the model is the inEveryType subjects alone.
    const bare = capabilityModelOf([]);
    for (const s of ['releases', 'skills', 'workflow-runs']) expect(bare.has(s)).toBe(true);
    expect(ids(new RootRegistry(pagesRoot, { capabilities: bare }).codeRoots())).toEqual(['releases', 'skills', 'workflow-runs']);
    for (const items of [['pages'], ['sources', 'briefs', 'commands'], ['workflow'], ['pages', 'entities', 'plans', 'patches']]) {
      const reg = new RootRegistry(pagesRoot, { capabilities: capabilityModelOf(items) });
      for (const kind of ['releases', 'skills', 'workflow-runs'] as const) expect(reg.system(kind).kind).toBe(kind);
    }
  });

  it('the type\'s items alone (without the inEveryType subjects) carry no releases/skills/workflow-runs root — the registry adds nothing from the subject registry', () => {
    const typeOnly = new RootRegistry(pagesRoot, { capabilities: new Set(['pages', 'plans']) });
    expect(ids(typeOnly.codeRoots())).toEqual(['plans']);
    for (const kind of ['releases', 'skills', 'workflow-runs'] as const) expect(typeOnly.get(kind)).toBeUndefined();
  });

  it('a kind whose subject is declared in the subject registry but missing from the model has no entry', () => {
    const subjects = hostSubjectRegistry();
    for (const kind of ['plans', 'briefs', 'patches', 'entities', 'workflow'] as const) {
      expect(subjects.has(KIND_DECLARATIONS[kind].subject)).toBe(true);
      const reg = new RootRegistry(pagesRoot, { capabilities: capabilityModelOf(['pages']) });
      expect(reg.get(kind)).toBeUndefined();
      expect(reg.byKind(kind)).toEqual([]);
      expect(reg.codeRoots().some((r) => r.kind === kind)).toBe(false);
    }
  });

  it('the subject registry serves only the validation of the kind declarations: missing, undeclared or shared subject → ROOT_REGISTRY_INVALID', () => {
    const subjects = hostSubjectRegistry();
    expect(() => assertRootKindSubjects(KIND_DECLARATIONS, subjects)).not.toThrow();
    const err = (kinds: Record<string, { kind: string; subject?: unknown }>) => {
      try {
        assertRootKindSubjects(kinds, subjects);
      } catch (e) {
        return e as { code?: string; declaration?: string };
      }
      return undefined;
    };
    expect(err({ releases: { kind: 'releases' } })).toMatchObject({ code: ROOT_REGISTRY_INVALID, declaration: 'releases' });
    expect(err({ releases: { kind: 'releases', subject: 'no-such-subject' } })).toMatchObject({
      code: ROOT_REGISTRY_INVALID,
      declaration: 'releases',
    });
    expect(
      err({ releases: { kind: 'releases', subject: 'releases' }, other: { kind: 'other', subject: 'releases' } }),
    ).toMatchObject({ code: ROOT_REGISTRY_INVALID, declaration: 'other' });
  });
});
