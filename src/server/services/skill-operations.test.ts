import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listSkills, loadSkillFile } from './skill-operations.js';
import {
  SkillRegistry,
  SkillResolver,
  toPackageFiles,
  type SkillMetadata,
  type SkillSourceRegistration,
} from './skill-registry.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';
import { KNOWN_CONTEXT_TYPES } from './chat-context.js';
import { DomainError } from './tags.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { HOST_API_CONTEXT_TYPES } from '../../shared/plugin-host/manifest.js';

/**
 * The listing a plugin contextual skill that omits `contextTypes` gets under one
 * value: the skill reaches the Host API version's set (M13 `irsmg4jn`, M37
 * `uo5ybjxr`). 2.1.103: `brief_implementation` is a code-map value outside that
 * set — its listing carries the `host` skill only (M65 `8042q158`) — so such a
 * plugin skill is not a row there.
 */
function pluginReach(ct: string, slugs: string[]): string[] {
  return (HOST_API_CONTEXT_TYPES as readonly string[]).includes(ct) ? slugs : [];
}

/**
 * 0.2.99 M37 — the two registry operations as core functions. Every channel
 * (internal MCP, external MCP, REST, `c4s`) calls these, so the semantics are
 * asserted ONCE here; the channel tests only check the envelope around them.
 */
describe('M37 core — list_skills / load_skill_file', () => {
  let tmp: string;
  /** The project's `skills` root, read by the `project-rooted` source (M52). */
  let skillsDir: string;

  function writeProjectSkill(slug: string, scope: 'writing-style' | 'contextual' = 'writing-style'): string {
    const dir = path.join(skillsDir, slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\ntitle: ${slug} title\ndescription: about ${slug}\nlanguage: en\nscope: ${scope}\n---\n# ${slug}\nthe body\n`,
    );
    return dir;
  }

  /** The registry (own source: `plugin`) with the project's `project-rooted` source registered. */
  function loadRooted(): SkillRegistry {
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.registerSource(new ProjectRootedSkillSource(skillsDir));
    return registry;
  }

  function addPluginContextual(registry: SkillRegistry, slug: string, contextTypes?: Array<'chat' | 'patch' | 'ask' | 'codebase_chat'>) {
    registry.addPluginSkill({
      slug,
      title: slug,
      description: `from plugin ${slug}`,
      language: 'en',
      scope: 'contextual',
      ...(contextTypes ? { contextTypes } : {}),
      content: `body of ${slug}`,
    });
  }

  function setWritingStyle(slug: string | null) {
    const dir = path.join(tmp, '.claude4spec');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ writingStyle: slug }));
  }

  function refusal(fn: () => unknown): DomainError {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      return err as DomainError;
    }
    throw new Error('expected a refusal');
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-ops-'));
    skillsDir = path.join(tmp, '.claude4spec', 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('list_skills', () => {
    it('[ac:ac-list-skills-wywolane-bez-contexttype] without contextType returns the whole registry — every contextual skill, whatever its reach', () => {
      const registry = loadRooted();
      addPluginContextual(registry, 'everywhere');
      addPluginContextual(registry, 'brief-only', ['codebase_chat']);
      addPluginContextual(registry, 'chat-only', ['chat']);
      const resolver = new SkillResolver(registry, tmp);

      const all = listSkills(resolver);
      expect(all.listing.map((s) => s.slug)).toEqual(['everywhere', 'brief-only', 'chat-only']);
      expect(all.listing[0]).toEqual({ slug: 'everywhere', description: 'from plugin everywhere', origin: 'plugin' });

      // A context type narrows it to the resolver's set — the same answer the turn's
      // `<available_skills>` block is built from.
      expect(listSkills(resolver, 'codebase_chat').listing.map((s) => s.slug)).toEqual(['everywhere', 'brief-only']);
      expect(listSkills(resolver, 'codebase_chat').listing).toEqual(resolver.resolveForContext('codebase_chat').listing);
    });

    it('[ac:ac-list-skills-z-contexttype-spoza-enume] refuses a contextType outside the enumeration with INVALID_ARGUMENT', () => {
      const resolver = new SkillResolver(SkillRegistry.load(), tmp);
      expect(refusal(() => listSkills(resolver, 'breif')).code).toBe('INVALID_ARGUMENT');
      // An empty string is not "omitted" — it is a value, and not a legal one.
      expect(refusal(() => listSkills(resolver, '')).code).toBe('INVALID_ARGUMENT');
    });

    it('[ac:ac-komunikat-odmowy-list-skills-przy-con] names every legal value in the refusal', () => {
      const resolver = new SkillResolver(SkillRegistry.load(), tmp);
      const err = refusal(() => listSkills(resolver, 'breif'));
      expect(KNOWN_CONTEXT_TYPES).toEqual(['chat', 'codebase_chat', 'patch', 'pages_reader', 'code_reader', 'brief_implementation', 'workflow_editor']);
      for (const legal of KNOWN_CONTEXT_TYPES) expect(err.message).toContain(legal);
    });

    it('[ac:ac-list-skills-zwraca-wskazanie-aktywneg] reports the active writing style beside the listing, never as a row', () => {
      writeProjectSkill('house-style');
      writeProjectSkill('other-style');
      const registry = loadRooted();
      addPluginContextual(registry, 'mockups');
      setWritingStyle('house-style');
      const resolver = new SkillResolver(registry, tmp);

      for (const [ct, res] of [
        [undefined, listSkills(resolver)] as const,
        ...KNOWN_CONTEXT_TYPES.map((ct) => [ct, listSkills(resolver, ct)] as const),
      ]) {
        expect(res.writingStyle, ct).toEqual({ slug: 'house-style', title: 'house-style title' });
        const slugs = res.listing.map((s) => s.slug);
        expect(slugs, ct).toEqual(ct === undefined ? ['mockups'] : pluginReach(ct, ['mockups']));
        // Neither the active style nor an inactive one is a listing row.
        expect(slugs).not.toContain('house-style');
        expect(slugs).not.toContain('other-style');
      }
    });

    it('answers { listing: [], writingStyle: null } for an empty registry — a true answer, not a refusal', () => {
      const resolver = new SkillResolver(SkillRegistry.load(), tmp);
      expect(listSkills(resolver)).toEqual({ listing: [], writingStyle: null });
      expect(listSkills(resolver, 'pages_reader')).toEqual({ listing: [], writingStyle: null });
    });

    it('dedupes by slug and follows precedence for the description', () => {
      const registry = loadRooted();
      addPluginContextual(registry, 'dup');
      addPluginContextual(registry, 'dup', ['ask']); // second push of one slug is ignored
      const res = listSkills(new SkillResolver(registry, tmp));
      expect(res.listing.filter((s) => s.slug === 'dup')).toHaveLength(1);
    });

  });

  describe('load_skill_file', () => {
    /**
     * A registered source standing in for one that declares a manifest limit and a
     * `hash` (the shape M52's sources take) — the registry only knows the contract.
     */
    function limitedSource(opts: { manifestLimit?: number; hash?: string; files: Record<string, string> }): SkillSourceRegistration {
      const meta: SkillMetadata = {
        slug: 'exposed-skill',
        title: 'Exposed skill',
        description: 'from a source with a manifest limit',
        language: 'en',
        scope: 'contextual',
        source: 'project-exposed',
        path: '',
      };
      return {
        name: 'test-limited',
        source: 'project-exposed',
        scopes: ['contextual'],
        rank: { contextual: 'project-exposed' },
        writable: opts.hash !== undefined,
        scan: 'live',
        ...(opts.manifestLimit !== undefined ? { manifestLimit: opts.manifestLimit } : {}),
        list: () => ({ entries: [meta], skipped: [] }),
        read: () => ({
          content: '# exposed\nbody',
          files: toPackageFiles(opts.files),
          ...(opts.hash !== undefined ? { hash: opts.hash } : {}),
        }),
        unresolved: () => [],
      };
    }

    it('[ac:ac-wywolanie-load-skill-file-slug-bez-fi] opening returns the body with one manifest row { path, bytes, lines, isText } per other file, up to the limit the source declares', () => {
      // No limit declared (`project-rooted` source): every other file of the package is a row.
      const dir = writeProjectSkill('house-style');
      fs.mkdirSync(path.join(dir, 'workflows'));
      fs.writeFileSync(path.join(dir, 'workflows', 'brief.md'), 'one\ntwo\n');
      fs.writeFileSync(path.join(dir, 'NOTES.md'), 'n\n');
      const registry = loadRooted();
      const open = loadSkillFile(registry, 'house-style');
      expect(open.content).toContain('the body');
      expect(open.files).toEqual([
        { path: 'NOTES.md', bytes: 2, lines: 1, isText: true },
        { path: 'workflows/brief.md', bytes: 8, lines: 2, isText: true },
      ]);
      expect(open.truncated).toBeUndefined();

      // A source declaring a limit of 2: the manifest is cut to it and says so.
      registry.registerSource(
        limitedSource({ manifestLimit: 2, files: { 'a.md': 'a\n', 'b.md': 'bb\n', 'c.md': 'ccc\n' } }),
      );
      const cut = loadSkillFile(registry, 'exposed-skill');
      expect(cut.content).toBe('# exposed\nbody');
      expect(cut.files).toEqual([
        { path: 'a.md', bytes: 2, lines: 1, isText: true },
        { path: 'b.md', bytes: 3, lines: 1, isText: true },
      ]);
      expect(cut.truncated).toBe(true);
      expect(cut.truncationHint).toContain('2 of its 3');
      // A file left out of the cut manifest stays addressable by (slug, file).
      expect(loadSkillFile(registry, 'exposed-skill', 'c.md')).toEqual({ slug: 'exposed-skill', path: 'c.md', content: 'ccc\n' });
    });

    it('opening carries the winner\'s `source`, and `hash` only when its source returns one', () => {
      writeProjectSkill('house-style');
      const registry = loadRooted();
      addPluginContextual(registry, 'mockups');
      registry.registerSource(limitedSource({ hash: 'sha256:abc', files: {} }));

      const rooted = loadSkillFile(registry, 'house-style');
      expect(rooted.source).toBe('project-rooted');
      expect(rooted.hash).toMatch(/^[0-9a-f]{64}$/);
      const plugin = loadSkillFile(registry, 'mockups');
      expect(plugin.source).toBe('plugin');
      expect(plugin).not.toHaveProperty('hash');
      const exposed = loadSkillFile(registry, 'exposed-skill');
      expect(exposed).toMatchObject({ source: 'project-exposed', hash: 'sha256:abc' });
      // A subfile read carries neither — they belong to the opening shape.
      expect(loadSkillFile(registry, 'house-style', 'SKILL.md')).not.toHaveProperty('source');
    });

    it('[ac:ac-skill-user-authored-o-tym-samym-slugu] a project-rooted writing-style colliding with a plugin contextual slug: load_skill_file serves the plugin entry', () => {
      writeProjectSkill('shared-slug');
      const registry = loadRooted();
      addPluginContextual(registry, 'shared-slug');

      const res = loadSkillFile(registry, 'shared-slug');
      expect(res.content).toBe('body of shared-slug');
      expect(res.content).not.toContain('the body');
      expect(res).toMatchObject({ source: 'plugin', scope: 'contextual', description: 'from plugin shared-slug' });
    });

    it('[ac:ac-katalog-writing-style-author-upuszczo] a writing-style-author package in the project skills root does not shadow the envelope contribution: load_skill_file serves the plugin entry', () => {
      // A same-slug package of either scope in the `skills` root: `contextual` loses the
      // contextual chain (plugin > project-rooted), `writing-style` loses across scopes.
      writeProjectSkill('writing-style-author', 'contextual');
      const registry = loadRooted();
      addPluginContextual(registry, 'writing-style-author', ['chat']);
      expect(registry.list().filter((m) => m.slug === 'writing-style-author').map((m) => m.source)).toEqual([
        'plugin',
        'project-rooted',
      ]);

      const res = loadSkillFile(registry, 'writing-style-author');
      expect(res).toMatchObject({ source: 'plugin', scope: 'contextual', description: 'from plugin writing-style-author' });
      expect(res.content).toBe('body of writing-style-author');
      expect(res).not.toHaveProperty('hash');
      expect(listSkills(new SkillResolver(registry, tmp), 'chat').listing).toEqual([
        { slug: 'writing-style-author', description: 'from plugin writing-style-author', origin: 'plugin' },
      ]);

      fs.rmSync(path.join(skillsDir, 'writing-style-author'), { recursive: true });
      writeProjectSkill('writing-style-author', 'writing-style');
      expect(loadSkillFile(registry, 'writing-style-author')).toMatchObject({ source: 'plugin', content: 'body of writing-style-author' });
    });

    it('SKILL_NOT_FOUND names the reason a known slug is unresolved: a plugin package that did not load', () => {
      writeProjectSkill('house-style');
      const registry = loadRooted();
      registry.addUnloadedPluginSkill('lost-style', 'package "c4s-plugin-lost" was skipped: host API mismatch');

      const err = refusal(() => loadSkillFile(registry, 'lost-style'));
      expect(err.code).toBe('SKILL_NOT_FOUND');
      expect(err.message).toContain('did not load');
      expect(err.message).toContain('c4s-plugin-lost');
    });

    it('opens a package: the raw SKILL.md of its source, metadata, manifest — and no disk path anywhere', () => {
      const dir = writeProjectSkill('house-style');
      fs.mkdirSync(path.join(dir, 'workflows'));
      fs.writeFileSync(path.join(dir, 'workflows', 'brief.md'), 'one\ntwo\n');
      const res = loadSkillFile(loadRooted(), 'house-style');

      expect(res).toMatchObject({
        slug: 'house-style',
        title: 'house-style title',
        description: 'about house-style',
        scope: 'writing-style',
        files: [{ path: 'workflows/brief.md', bytes: 8, lines: 2, isText: true }],
      });
      // `project-rooted` reads the raw file, frontmatter included (M52 `q6jr8zoj`).
      expect(res.content.startsWith('---\n')).toBe(true);
      expect(res.content).toContain('the body');
      expect(res.path).toBeUndefined();
      expect(JSON.stringify(res)).not.toContain(tmp);
    });

    it('reads a subfile by (slug, file)', () => {
      const dir = writeProjectSkill('house-style');
      fs.mkdirSync(path.join(dir, 'workflows'));
      fs.writeFileSync(path.join(dir, 'workflows', 'brief.md'), 'methodology\n');
      const res = loadSkillFile(loadRooted(), 'house-style', 'workflows/brief.md');
      expect(res).toEqual({ slug: 'house-style', path: 'workflows/brief.md', content: 'methodology\n' });
    });

    it('answers the four refusals with their codes', () => {
      const dir = writeProjectSkill('house-style');
      fs.writeFileSync(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0xff, 0xfe]));
      const registry = loadRooted();

      expect(refusal(() => loadSkillFile(registry, 'hose-style')).code).toBe('SKILL_NOT_FOUND');
      expect(refusal(() => loadSkillFile(registry, 'house-style', 'nope.md')).code).toBe('SKILL_FILE_NOT_FOUND');
      expect(refusal(() => loadSkillFile(registry, 'house-style', '../../etc/passwd')).code).toBe('INVALID_ARGUMENT');
      expect(refusal(() => loadSkillFile(registry, 'house-style', '/etc/passwd')).code).toBe('INVALID_ARGUMENT');
      // [ac:ac-odczyt-podpliku-binarnego-odmawia-tym] — the manifest announced it.
      expect(loadSkillFile(registry, 'house-style').files).toContainEqual(expect.objectContaining({ path: 'logo.png', isText: false }));
      expect(refusal(() => loadSkillFile(registry, 'house-style', 'logo.png')).code).toBe('NOT_TEXT');
    });

    it('[ac:ac-budzet-uciecia-tresci-podpliku-jest-i] cuts a subfile at the one shared DEFAULT_BUDGET_CHARS', () => {
      expect(DEFAULT_BUDGET_CHARS).toBe(50_000);
      const dir = writeProjectSkill('big');
      fs.writeFileSync(path.join(dir, 'huge.md'), 'x'.repeat(DEFAULT_BUDGET_CHARS + 10));
      const res = loadSkillFile(loadRooted(), 'big', 'huge.md');
      expect(res.content).toHaveLength(DEFAULT_BUDGET_CHARS);
      expect(res.truncated).toBe(true);
      expect(res.truncationHint).toContain('huge.md');
      expect(res.path).toBe('huge.md');
    });

    it('[ac:ac-wolajacy-spoza-procesu-otwiera-skill] opens a skill no context type lists — visibility is not permission', () => {
      writeProjectSkill('house-style');
      const registry = loadRooted();
      const resolver = new SkillResolver(registry, tmp); // no active style → house-style is in no set
      expect(listSkills(resolver).listing).toEqual([]);
      for (const ct of KNOWN_CONTEXT_TYPES) expect(listSkills(resolver, ct).listing).toEqual([]);

      expect(loadSkillFile(registry, 'house-style').content).toContain('the body');
    });
  });
});
