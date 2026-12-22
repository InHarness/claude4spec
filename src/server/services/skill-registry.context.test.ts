import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry, SkillResolver, type SkillRoot } from './skill-registry.js';
import { checkWritingStyleAtStart } from './writing-style-start.js';
import { PluginRegistryImpl } from '../core/plugin-host/registry.js';
import { SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { HOST_API_VERSION, type PluginManifest } from '../../shared/plugin-host/manifest.js';
import { disabledStyleCarrier, fanPluginSkills } from '../workspace/project-skills.js';
import { DISABLED_PLUGINS_KEY } from '../core/plugin-host/disabled-plugins.js';

/** Write a SKILL.md with arbitrary frontmatter overrides and return the root spec. */
function writeSkill(
  root: string,
  slug: string,
  source: SkillRoot['source'],
  fm: { title?: string; description?: string; language?: string; scope?: string; injection?: string } = {},
): SkillRoot {
  const f = { title: slug, description: `from ${source}`, language: 'en', scope: 'writing-style', ...fm };
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  const injectionLine = f.injection !== undefined ? `injection: ${f.injection}\n` : '';
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${f.title}\ndescription: ${f.description}\nlanguage: ${f.language}\nscope: ${f.scope}\n${injectionLine}---\nbody from ${source}\n`,
  );
  return { dir: root, source };
}

/** Write a minimal `.claude4spec/config.json` with just `writingStyle` set, for SkillResolver tests. */
function writeConfig(cwd: string, writingStyle: string | null): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ writingStyle }));
}

/**
 * A contextual skill, which since 0.2.66 can ONLY be a package's contribution: the
 * FS roots admit `scope: 'writing-style'` and nothing else, and the in-package root
 * that used to carry one is gone.
 */
function pushContextual(
  registry: SkillRegistry,
  slug: string,
  opts: { description?: string; contextTypes?: ('chat' | 'codebase_chat' | 'patch' | 'ask')[] } = {},
): void {
  registry.addPluginSkill({
    slug,
    title: slug,
    description: opts.description ?? `from plugin ${slug}`,
    language: 'en',
    scope: 'contextual',
    ...(opts.contextTypes ? { contextTypes: opts.contextTypes } : {}),
    content: `body of ${slug}`,
  });
}

describe('SkillRegistry — legacy `injection` frontmatter (0.2.19: retired)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-injection-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('loads a skill whose frontmatter still carries injection, ignoring the field', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'my-style', 'user', { injection: 'available' });
    const registry = SkillRegistry.load([root]);
    expect(registry.has('my-style')).toBe(true);
    expect(registry.isSelectable('my-style')).toBe(true);
    expect(registry.resolve('my-style').metadata).not.toHaveProperty('injection');
  });

  it('does NOT skip a skill whose injection value is nonsense — an unknown key is an unknown key', () => {
    // Pre-0.2.19 this threw during parse and dropped the style from selection.
    // Upgrading the host must not silently unselect a style authored against the
    // old frontmatter, so an invalid value of a retired field cannot be fatal.
    const root = writeSkill(path.join(tmp, 'styles'), 'legacy-style', 'user', { injection: 'sometimes' });
    const registry = SkillRegistry.load([root]);
    expect(registry.has('legacy-style')).toBe(true);
    expect(registry.listSelectable().map((s) => s.slug)).toContain('legacy-style');
  });

  it('carries no injection into what a turn resolves', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user', { injection: 'forced' });
    const registry = SkillRegistry.load([root]);
    writeConfig(tmp, 'house-style');
    const { bindingSkill } = new SkillResolver(registry, tmp).resolveForContext('chat');
    expect(bindingSkill).toEqual({ slug: 'house-style', title: 'house-style', source: 'writing-style' });
  });
});

describe('SkillRegistry — the whole package is held in memory (0.2.19; metrics 0.2.36)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-files-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('collects every file except SKILL.md, whatever directory it sits in', () => {
    // The retired whitelist was ['templates','examples','workflows']; `reference/`
    // and a root-level file were silently invisible to the model.
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const dir = path.join(root.dir, 'house-style');
    fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'reference', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workflows', 'brief.md'), 'brief methodology');
    fs.writeFileSync(path.join(dir, 'reference', 'deep', 'glossary.md'), 'terms');
    fs.writeFileSync(path.join(dir, 'NOTES.md'), 'loose note at the package root');

    const files = SkillRegistry.load([root]).resolve('house-style').files;
    expect(Object.keys(files).sort()).toEqual([
      'NOTES.md',
      'reference/deep/glossary.md',
      'workflows/brief.md',
    ]);
    expect(files['workflows/brief.md'].content).toBe('brief methodology');
    // SKILL.md travels as `content`; shipping it twice would be the body duplicated.
    expect(files).not.toHaveProperty('SKILL.md');
  });

  it('0.2.36: carries per-file metrics — the manifest load_skill_file emits', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const dir = path.join(root.dir, 'house-style');
    fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'workflows', 'brief.md'), 'one\ntwo\nthree\n');

    const entry = SkillRegistry.load([root]).resolve('house-style').files['workflows/brief.md'];
    expect(entry).toEqual({
      path: 'workflows/brief.md',
      bytes: 14,
      lines: 3,
      isText: true,
      content: 'one\ntwo\nthree\n',
    });
  });

  it('0.2.36: a BINARY file stays in the package with isText:false and no content', () => {
    // It used to be dropped with a console warn, which made "the author never wrote
    // it" and "this channel will not serve it" the same observation from the model's
    // side. The manifest entry is what makes the later NOT_TEXT refusal predictable.
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const dir = path.join(root.dir, 'house-style');
    fs.writeFileSync(path.join(dir, 'diagram.png'), Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x01]));

    const entry = SkillRegistry.load([root]).resolve('house-style').files['diagram.png'];
    expect(entry).toMatchObject({ path: 'diagram.png', isText: false, content: '', lines: 0, bytes: 5 });
  });
});

describe('SkillResolver.resolveForContext', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-context-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('returns an empty listing and no binding skill for a context type with neither', () => {
    const registry = SkillRegistry.load([]);
    const resolver = new SkillResolver(registry, tmp);
    expect(resolver.resolveForContext('codebase_chat')).toEqual({ listing: [], bindingSkill: null });
  });

  it('0.2.36: resolves METADATA ONLY — no skill body is loaded on the turn path', () => {
    // The whole point of the release: a turn costs one prompt line per skill, and
    // `registry.resolve()` (the only thing that reads a package off disk) has exactly
    // one consumer left, `load_skill_file`.
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const registry = SkillRegistry.load([root]);
    pushContextual(registry, 'writing-style-author', { description: 'from plugin' });
    writeConfig(tmp, 'house-style');
    const spy = vi.spyOn(registry, 'resolve');

    const { listing, bindingSkill } = new SkillResolver(registry, tmp).resolveForContext('chat');

    expect(spy).not.toHaveBeenCalled();
    expect(listing).toEqual([{ slug: 'writing-style-author', description: 'from plugin', origin: 'plugin' }]);
    expect(bindingSkill).toEqual({ slug: 'house-style', title: 'house-style', source: 'writing-style' });
  });

  it('gives a patch thread the active writing style as its binding skill, and a brief thread none (2.1.121)', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const registry = SkillRegistry.load([root]);
    writeConfig(tmp, 'house-style');
    const resolver = new SkillResolver(registry, tmp);

    // 0.2.36: the binding skill is its OWN field and is deliberately absent from
    // the listing — it already has a block saying rather more than a listing row would.
    expect(resolver.resolveForContext('patch')).toEqual({
      listing: [],
      bindingSkill: { slug: 'house-style', title: 'house-style', source: 'writing-style' },
    });
    // 2.1.121: the brief row's `Wiążący skill` is `—` — the style no longer
    // carries the brief methodology, so the brief turn binds to nothing yet.
    // 2.1.151 (M74): that row is `codebase_chat`.
    expect(resolver.resolveForContext('codebase_chat')).toEqual({ listing: [], bindingSkill: null });
  });

  it('lists the contextual contributions, and the active writing style in its own field', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const registry = SkillRegistry.load([root]);
    pushContextual(registry, 'writing-style-author');
    writeConfig(tmp, 'house-style');
    const resolver = new SkillResolver(registry, tmp);

    const { listing, bindingSkill } = resolver.resolveForContext('chat');
    expect(listing.map((s) => s.slug)).toEqual(['writing-style-author']);
    expect(bindingSkill).toEqual({ slug: 'house-style', title: 'house-style', source: 'writing-style' });
  });

  /**
   * 0.2.66's headline, stated as a test. With `attachInternalSkills` gone the host
   * has no source of listing rows of its own, so a project that loaded no plugin gets
   * an EMPTY `<available_skills>` block in `chat` — the context type that used to be
   * the one row in the whole catalogue. An empty listing, never a fallback.
   */
  it('gives a chat turn an empty listing when no plugin is loaded — no hardcoded source is left', () => {
    const registry = SkillRegistry.load([]);
    const resolver = new SkillResolver(registry, tmp);
    expect(resolver.resolveForContext('chat')).toEqual({ listing: [], bindingSkill: null });
  });

  it('names the active writing style in its own field, never as a listing row', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    const registry = SkillRegistry.load([root]);
    writeConfig(tmp, 'house-style');
    const resolver = new SkillResolver(registry, tmp);

    const { listing, bindingSkill } = resolver.resolveForContext('pages_reader');
    expect(bindingSkill).toEqual({ slug: 'house-style', title: 'house-style', source: 'writing-style' });
    expect(listing).toEqual([]);
  });

  /**
   * 0.2.66 — the fan-out stopped being INDISCRIMINATE without stopping being
   * unconditional. There is still no config entry and no user opt-in; what changed is
   * that the PACKAGE now says where its skill belongs, and the host stopped holding a
   * map of where to pin it.
   */
  describe('contextTypes — the package declares its own reach', () => {
    const ALL = ['chat', 'codebase_chat', 'patch', 'ask'] as const;

    it('omitting the field means ALL FOUR, not none — the default leans wide', () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'everywhere');
      const resolver = new SkillResolver(registry, tmp);

      for (const ct of ALL) {
        expect(resolver.resolveForContext(ct).listing.map((x) => x.slug)).toEqual(['everywhere']);
      }
    });

    it("['chat'] lists the skill in chat and in no other context type", () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'writing-style-author', { contextTypes: ['chat'] });
      const resolver = new SkillResolver(registry, tmp);

      expect(resolver.resolveForContext('chat').listing.map((x) => x.slug)).toEqual([
        'writing-style-author',
      ]);
      for (const ct of ['codebase_chat', 'patch', 'ask'] as const) {
        expect(resolver.resolveForContext(ct).listing).toEqual([]);
      }
    });

    it('honours a proper subset of more than one type', () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'two-of-four', { contextTypes: ['codebase_chat', 'ask'] });
      const resolver = new SkillResolver(registry, tmp);

      const listed = ALL.filter((ct) => resolver.resolveForContext(ct).listing.length === 1);
      expect(listed).toEqual(['codebase_chat', 'ask']);
    });

    /**
     * The filter narrows DISCOVERY, not ACCESS. A model that knows the slug opens it
     * in any turn — which is what keeps the listing from silently becoming a
     * permission boundary. `load_skill_file` reads `registry.list()`, and this is the
     * registry-level half of that guarantee.
     */
    it('leaves a skill hidden from a turn fully present in the registry', () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'writing-style-author', { contextTypes: ['chat'] });

      expect(new SkillResolver(registry, tmp).resolveForContext('codebase_chat').listing).toEqual([]);
      expect(registry.has('writing-style-author')).toBe(true);
      expect(registry.resolve('writing-style-author').content).toContain('writing-style-author');
    });

    /**
     * Reach is the package's statement about its OWN contribution. 2.1.9: a
     * same-slug user STYLE no longer overrides a contextual contribution at all —
     * a collision across scopes goes to the `contextual` entry (M37 `aw9kcadc`) —
     * so the row, and its reach, stay the contribution's.
     */
    it('keeps the contribution\'s reach and row beside a same-slug user style', () => {
      const userRoot = writeSkill(path.join(tmp, 'user'), 'writing-style-author', 'user', {
        scope: 'writing-style',
      });
      const registry = SkillRegistry.load([userRoot]);
      pushContextual(registry, 'writing-style-author', { contextTypes: ['chat'] });
      const resolver = new SkillResolver(registry, tmp);

      expect(resolver.resolveForContext('chat').listing).toEqual([
        { slug: 'writing-style-author', description: 'from plugin writing-style-author', origin: 'plugin' },
      ]);
      expect(resolver.resolveForContext('pages_reader').listing).toEqual([]);
    });

    it('an empty array asks to appear nowhere, and is honoured rather than corrected', () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'nowhere', { contextTypes: [] });
      const resolver = new SkillResolver(registry, tmp);
      for (const ct of ALL) expect(resolver.resolveForContext(ct).listing).toEqual([]);
    });
  });

  describe('the unconditional plugin fan-out (0.2.19)', () => {
    it('attaches every plugin contextual skill to ALL FOUR context types, with no config entry', () => {
      const registry = SkillRegistry.load([]);
      registry.addPluginSkill({
        slug: 'house-rules',
        title: 'House Rules',
        description: 'always on',
        language: 'en',
        scope: 'contextual',
        content: 'from the plugin',
      });
      const resolver = new SkillResolver(registry, tmp); // no config.writingStyle

      for (const ct of ['chat', 'codebase_chat', 'patch', 'ask'] as const) {
        expect(resolver.resolveForContext(ct).listing).toEqual([
          { slug: 'house-rules', description: 'always on', origin: 'plugin' },
        ]);
      }
    });

    it('attaches all of a plugin\'s contextual skills, not a selection of one', () => {
      const registry = SkillRegistry.load([]);
      for (const slug of ['rule-a', 'rule-b', 'rule-c']) {
        registry.addPluginSkill({
          slug,
          title: slug,
          description: slug,
          language: 'en',
          scope: 'contextual',
          content: slug,
        });
      }
      const names = new SkillResolver(registry, tmp)
        .resolveForContext('ask')
        .listing.map((s) => s.slug);
      expect(names).toEqual(['rule-a', 'rule-b', 'rule-c']);
    });

    it('does NOT fan out a plugin WRITING-STYLE skill — that one is selected, not attached', () => {
      const registry = SkillRegistry.load([]);
      registry.addPluginStyle({
        slug: 'plugin-style',
        title: 'Plugin Style',
        description: 'selectable',
        language: 'en',
        content: 'style body',
      });
      const resolver = new SkillResolver(registry, tmp); // config.writingStyle is null
      expect(resolver.resolveForContext('chat')).toEqual({ listing: [], bindingSkill: null });
      expect(registry.listSelectable().map((s) => s.slug)).toEqual(['plugin-style']);
    });

    it('advertises the WINNING description — the contextual entry wins a cross-scope collision (2.1.9)', () => {
      const userRoot = writeSkill(path.join(tmp, 'user'), 'house-rules', 'user', { scope: 'writing-style' });
      const registry = SkillRegistry.load([userRoot]);
      registry.addPluginSkill({
        slug: 'house-rules',
        title: 'House Rules',
        description: 'from the plugin',
        language: 'en',
        scope: 'contextual',
        content: 'PLUGIN BODY',
      });

      // The listing is what the model decides from, and `load_skill_file` resolves
      // the same chain: the row and the body come from ONE entry — here the
      // contextual contribution, which beats the same-slug user style.
      const { listing } = new SkillResolver(registry, tmp).resolveForContext('codebase_chat');
      expect(listing).toEqual([{ slug: 'house-rules', description: 'from the plugin', origin: 'plugin' }]);
      expect(registry.resolve('house-rules').content).toBe('PLUGIN BODY');
    });

    it('a contextual entry of the style\'s slug wins it — the style slot stays empty (2.1.9)', () => {
      // 2.1.9 (M37 `aw9kcadc`): a collision across scopes goes to the contextual
      // entry and the style is skipped; start-up validation (M01) stops a project
      // whose config.writingStyle names it. The resolver's defensive path: no
      // binding block, and the contextual skill is an ordinary listing row.
      const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
      const registry = SkillRegistry.load([root]);
      registry.addPluginSkill({
        slug: 'house-style',
        title: 'House Style',
        description: 'plugin copy',
        language: 'en',
        scope: 'contextual',
        content: 'plugin copy',
      });
      writeConfig(tmp, 'house-style');

      const { listing, bindingSkill } = new SkillResolver(registry, tmp).resolveForContext('chat');
      expect(bindingSkill).toBeNull();
      expect(listing).toEqual([{ slug: 'house-style', description: 'plugin copy', origin: 'plugin' }]);
    });

    it("a same-slug user style is no override of a contribution — the row stays the contribution's", () => {
      // A user root may only author `writing-style`-scoped skills; 2.1.9 sends a
      // collision across scopes to the contextual entry, so the user's directory
      // neither replaces the row nor claims the writing-style slot.
      const userRoot = writeSkill(path.join(tmp, 'user'), 'writing-style-author', 'user', { scope: 'writing-style' });
      const registry = SkillRegistry.load([userRoot]);
      pushContextual(registry, 'writing-style-author');
      const { listing, bindingSkill } = new SkillResolver(registry, tmp).resolveForContext('chat'); // no style selected

      expect(listing).toEqual([
        { slug: 'writing-style-author', description: 'from plugin writing-style-author', origin: 'plugin' },
      ]);
      expect(bindingSkill).toBeNull();
    });

    it('emits one entry per slug even when two plugins contribute it', () => {
      const registry = SkillRegistry.load([]);
      pushContextual(registry, 'writing-style-author', { description: 'first' });
      pushContextual(registry, 'writing-style-author', { description: 'second' });
      const { listing } = new SkillResolver(registry, tmp).resolveForContext('chat');
      // First plugin wins at push time; the turn carries the slug exactly once.
      expect(listing).toEqual([{ slug: 'writing-style-author', description: 'first', origin: 'plugin' }]);
    });
  });
});

describe('SkillRegistry.listSelectable', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-selectable-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('never offers a contextual skill, and an FS root cannot author one at all', () => {
    const root = writeSkill(path.join(tmp, 'styles'), 'house-style', 'user');
    // 0.2.66 admission rule: a contextual SKILL.md in an FS root is ignored outright,
    // which is what stops a directory dropped into `.claude/skills` from swapping out
    // an envelope's contribution.
    writeSkill(root.dir, 'writing-style-author', 'user', { scope: 'contextual' });
    const registry = SkillRegistry.load([root]);
    pushContextual(registry, 'plugin-rules');

    expect(registry.has('writing-style-author')).toBe(false);
    expect(registry.listSelectable().map((s) => s.slug)).toEqual(['house-style']);
  });
});

/**
 * 2.2.26 (M13 `m13plset`, `m13actv0`; M15 `fviol01i`, `iki28xmv`, `m15edg001`;
 * M58 `d4zumign`) — the style in force for a turn comes from ACTIVE plugins only;
 * the selectable catalogue reads the OFFER (pool − the plugin blacklist, before the
 * type's filter). Built the way `project-context.ts` builds it: the project host
 * consolidated first, then `fanPluginSkills` over the same pool.
 */
describe('plugin writing styles follow plugin activity (2.2.26)', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-style-activity-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A plugin with no entity types whose only contribution is one writing style. */
  function styleOnlyPlugin(name: string, slug: string): PluginManifest {
    return {
      name,
      version: '1.0.0',
      hostApiVersion: `^${HOST_API_VERSION}`,
      contributes: {
        writingStyles: [{ slug, title: `Title ${slug}`, description: `${slug} style`, language: 'en', content: `# ${slug}` }],
      } as PluginManifest['contributes'],
    };
  }

  /** `blacklisted` — the plugin names the project's blacklist key lists. */
  function project(config: { writingStyle: string | null; blacklisted?: string[] }) {
    const plugins = new PluginRegistryImpl();
    plugins.registerPlugin(styleOnlyPlugin('@acme/house-style', 'house'));
    plugins.registerPlugin(styleOnlyPlugin('@acme/other-style', 'other'));
    const host = plugins.consolidate(
      { writingStyle: config.writingStyle, [DISABLED_PLUGINS_KEY]: config.blacklisted ?? [] },
      SPEC_PROJECT_TYPE,
    );
    const registry = SkillRegistry.load([]);
    fanPluginSkills(registry, plugins, undefined, host);
    writeConfig(tmp, config.writingStyle);
    return { plugins, host, registry, resolver: new SkillResolver(registry, tmp) };
  }

  it('[ac:ac-styl-pisania-pluginu-nieaktywnego-w-p] the style of a plugin not active in the project is the style of no turn — not even pinned by a thread', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Selected `house`: `@acme/house-style` passes the Spec filter, `@acme/other-style` does not.
      const { host, registry, resolver } = project({ writingStyle: 'house' });
      expect(host.partition().plugins.filtered.map((f) => f.name)).toEqual(['@acme/other-style']);
      expect(resolver.resolveForContext('chat').bindingSkill).toEqual({ slug: 'house', title: 'Title house', source: 'writing-style' });
      // `other` is held for the catalogue, yet a thread pinning it gets no style block.
      expect(registry.isSelectable('other')).toBe(true);
      expect(registry.isInactivePluginEntry('other')).toBe(true);
      expect(resolver.resolveWritingStyle('other')).toBeNull();
      for (const ct of ['chat', 'patch'] as const) {
        expect(resolver.resolveForContext(ct, { writingStyle: 'other' }).bindingSkill).toBeNull();
      }
      // A disabled carrier's style is not even held: no turn gets it.
      const off = project({ writingStyle: 'house', blacklisted: ['@acme/other-style'] });
      expect(off.registry.has('other')).toBe(false);
      expect(off.resolver.resolveForContext('chat', { writingStyle: 'other' }).bindingSkill).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('[ac:ac-styl-pisania-z-pluginu-jest-do-wybran] in a Specification project that has not selected it, a plugin style stays selectable — the type filter does not take it off the catalogue', () => {
    const { host, registry } = project({ writingStyle: null });
    expect(host.partition().plugins.filtered.map((f) => f.name).sort()).toEqual(['@acme/house-style', '@acme/other-style']);
    expect(host.listContributions('writingStyles')).toEqual([]);
    expect(registry.listSelectable().map((s) => s.slug)).toEqual(['house', 'other']);
    expect(registry.isSelectable('house')).toBe(true);
  });

  it('[ac:ac-plugin-bez-typow-encji-wnoszacy-sam-s] a plugin with no entity types contributing only a style leaves the catalogue with its style once blacklisted', () => {
    const on = project({ writingStyle: null });
    expect(on.registry.listSelectable().map((s) => s.slug)).toContain('house');
    const off = project({ writingStyle: null, blacklisted: ['@acme/house-style'] });
    expect(off.host.partition().plugins.disabled).toEqual(['@acme/house-style']);
    expect(off.registry.listSelectable().map((s) => s.slug)).toEqual(['other']);
    expect(off.registry.isSelectable('house')).toBe(false);
  });

  it('[ac:ac-projekt-ktorego-wybrany-styl-pisania] a selected style whose carrier is blacklisted: the carrier is found (the start warns instead of stopping) and turns get no style block; an unknown slug keeps the hard stop', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { plugins, host, registry, resolver } = project({ writingStyle: 'house', blacklisted: ['@acme/house-style'] });
      // The bare registry check alone would stop the start: the style left the catalogue.
      expect(checkWritingStyleAtStart(registry, 'house')).toMatchObject({ ok: false });
      // The context build recognises the switched-off carrier and starts with a warning.
      expect(disabledStyleCarrier('house', plugins, undefined, host)).toBe('@acme/house-style');
      for (const ct of ['chat', 'patch'] as const) expect(resolver.resolveForContext(ct).bindingSkill).toBeNull();
      // Any other unresolvable slug has no disabled carrier — the hard stop stays.
      expect(disabledStyleCarrier('no-such-style', plugins, undefined, host)).toBeNull();
      expect(disabledStyleCarrier('other', plugins, undefined, host)).toBeNull();
      expect(checkWritingStyleAtStart(registry, 'no-such-style')).toMatchObject({ ok: false, reason: 'outside-registry' });
    } finally {
      warn.mockRestore();
    }
  });
});
