import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkillRegistry, SkillResolver, type BindingSkillDeclOf } from './skill-registry.js';
import { listSkills } from './skill-operations.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';
import { CONTEXT_TYPE_REGISTRY } from './context-types/registry.js';
import { BRIEF_AUTHORING_SKILL, BRIEF_AUTHORING_SKILL_SLUG, registerBriefAuthoringSkill } from './brief-authoring-skill.js';
import { buildBindingSkill, type BindingSkillScopeContribution } from './system-prompt/blocks/m37-skills.js';

/**
 * 2.1.121 — unit `wiazacy-skill-tury`, part `rezolwer-skilli`: the per-context
 * resolver answers `bindingSkill: { slug, title, source } | null`, its source
 * chosen by the row's `Wiążący skill` column (M37 `m37attach`, M44 `3f5ej79s`);
 * the skill it names is no row of the same turn's listing; M37 owns the frame of
 * `<binding_skill>` (`hobladq2`, `km3u513k`).
 */

function writeStyle(root: string, slug: string): void {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${slug} title\ndescription: a style\nversion: 1\nlanguage: en\nscope: writing-style\n---\nbody\n`,
  );
}

/** The registry with the `project-rooted` source over the project's `skills` root (M52). */
function loadRooted(skillsRoot: string): SkillRegistry {
  const registry = SkillRegistry.load();
  registry.registerSource(new ProjectRootedSkillSource(skillsRoot));
  return registry;
}

function writeConfig(cwd: string, writingStyle: string | null): void {
  fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ writingStyle }));
}

describe('the turn binding skill (M37 m37attach, 2.1.121)', () => {
  let dir: string;
  let stylesRoot: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-binding-skill-')));
    stylesRoot = path.join(dir, 'skills');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:m37attach] a value whose row names the writing style binds to the active style; `—` binds to nothing', () => {
    writeStyle(stylesRoot, 'house-style');
    writeConfig(dir, 'house-style');
    const registry = loadRooted(stylesRoot);
    const resolver = new SkillResolver(registry, dir);

    for (const ct of ['chat', 'pages_reader', 'patch'] as const) {
      expect(CONTEXT_TYPE_REGISTRY[ct].bindingSkill.kind, ct).toBe('writing-style');
      expect(resolver.resolveForContext(ct).bindingSkill, ct).toEqual({
        slug: 'house-style',
        title: 'house-style title',
        source: 'writing-style',
      });
    }
    for (const ct of ['codebase_chat', 'code_reader', 'brief_implementation'] as const) {
      expect(CONTEXT_TYPE_REGISTRY[ct].bindingSkill.kind, ct).toBe('none');
      expect(resolver.resolveForContext(ct).bindingSkill, ct).toBeNull();
    }
  });

  it('[section:m37edge01] config.writingStyle === null: no binding skill where the row names the style', () => {
    writeStyle(stylesRoot, 'house-style');
    writeConfig(dir, null);
    const resolver = new SkillResolver(loadRooted(stylesRoot), dir);
    for (const ct of ['chat', 'pages_reader', 'patch'] as const) expect(resolver.resolveForContext(ct).bindingSkill, ct).toBeNull();
    // The thread pin overrides config, both ways.
    expect(resolver.resolveForContext('chat', { writingStyle: 'house-style' }).bindingSkill?.slug).toBe('house-style');
  });

  it('[section:m37attach] a value whose row names a host skill binds to the host entry of that slug, whatever config.writingStyle says', () => {
    writeStyle(stylesRoot, 'house-style');
    writeConfig(dir, 'house-style');
    const registry = loadRooted(stylesRoot);
    // 2.1.122 (M37 `fgehgc8h`): the one host entry is M21's `brief-authoring`. 2.1.151 (M74
    // `t6h0l0p3`): no row of the registry binds it any more (`codebase_chat` declares `—`),
    // so the host-skill source is exercised through a rig declaration.
    registerBriefAuthoringSkill(registry);
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.bindingSkill.kind).toBe('none');
    const declOf: BindingSkillDeclOf = (ct) =>
      ct === 'codebase_chat' ? { kind: 'host-skill', slug: BRIEF_AUTHORING_SKILL_SLUG } : CONTEXT_TYPE_REGISTRY[ct]?.bindingSkill;
    const resolver = new SkillResolver(registry, dir, undefined, declOf);

    expect(resolver.resolveForContext('codebase_chat').bindingSkill).toEqual({
      slug: BRIEF_AUTHORING_SKILL_SLUG,
      title: BRIEF_AUTHORING_SKILL.title,
      source: 'host-skill',
    });
    // Config null changes nothing for a host-skill row.
    writeConfig(dir, null);
    expect(resolver.resolveForContext('codebase_chat').bindingSkill?.slug).toBe(BRIEF_AUTHORING_SKILL_SLUG);
  });

  it('[section:hobladq2] a host skill the registry does not hold does not resolve: no binding skill', () => {
    const registry = SkillRegistry.load();
    const resolver = new SkillResolver(registry, dir, undefined, () => ({ kind: 'host-skill', slug: 'brief-authoring' }));
    expect(resolver.resolveForContext('codebase_chat').bindingSkill).toBeNull();
  });

  it('[ac:ac-skill-wskazany-jako-wiazacy-w-bloku-b] the skill named as binding is not a row of the listing of the same turn', () => {
    const registry = SkillRegistry.load();
    registerBriefAuthoringSkill(registry);
    // The `codebase_chat` row declares no binding skill (2.1.151), so the host entry is an ordinary listing row …
    const plain = new SkillResolver(registry, dir);
    expect(plain.resolveForContext('codebase_chat').listing.map((e) => e.slug)).toEqual([BRIEF_AUTHORING_SKILL_SLUG]);
    // … and once a row (rig) names it as binding, it leaves the listing.
    const bound = new SkillResolver(registry, dir, undefined, () => ({ kind: 'host-skill', slug: BRIEF_AUTHORING_SKILL_SLUG }));
    const { listing, bindingSkill } = bound.resolveForContext('codebase_chat');
    expect(bindingSkill?.slug).toBe(BRIEF_AUTHORING_SKILL_SLUG);
    expect(listing.map((e) => e.slug)).not.toContain(BRIEF_AUTHORING_SKILL_SLUG);
    // Discovery, not access: the whole-registry listing still names it.
    expect(bound.resolveAll().listing.map((e) => e.slug)).toContain(BRIEF_AUTHORING_SKILL_SLUG);
  });

  it('[section:d015saim] list_skills keeps its contract: the listing plus the project active writing style', () => {
    writeStyle(stylesRoot, 'house-style');
    writeConfig(dir, 'house-style');
    const resolver = new SkillResolver(loadRooted(stylesRoot), dir);
    const style = { slug: 'house-style', title: 'house-style title' };
    expect(listSkills(resolver)).toEqual({ listing: [], writingStyle: style });
    expect(listSkills(resolver, 'chat')).toEqual({ listing: [], writingStyle: style });
    expect(listSkills(resolver, 'codebase_chat')).toEqual({ listing: [], writingStyle: style });
  });
});

describe('the frame of <binding_skill> (M37 hobladq2, template szablon-binding-skill)', () => {
  const style = { slug: 'house-style', title: 'House "Style"', source: 'writing-style' as const };
  const scopes: BindingSkillScopeContribution[] = [
    { module: 'M15', matches: (s) => s.source === 'writing-style', lines: ['STYLE SCOPE SENTENCE'] },
    { module: 'M21', matches: (s) => s.source === 'host-skill' && s.slug === 'brief-authoring', lines: ['BRIEF SCOPE SENTENCE'] },
  ];

  it('[section:hobladq2] names the skill by slug and title, carries the source scope sentence, orders it opened before the first tool call and treated as authoritative', () => {
    expect(buildBindingSkill(style, scopes)).toBe(
      [
        '<binding_skill slug="house-style" title="House &quot;Style&quot;">',
        'STYLE SCOPE SENTENCE',
        '',
        'You do not know its content yet, and this block does not summarise it.',
        '  1. Before your first tool call in this thread, call load_skill_file("house-style") and read it.',
        '  2. Treat its content as authoritative. If a request seems to contradict it, surface the conflict rather than quietly overriding it.',
        '</binding_skill>',
      ].join('\n'),
    );
  });

  it('[section:km3u513k] one block for every source: only the scope sentence differs', () => {
    const host = buildBindingSkill({ slug: 'brief-authoring', title: 'Brief authoring', source: 'host-skill' }, scopes);
    expect(host.startsWith('<binding_skill slug="brief-authoring" title="Brief authoring">\nBRIEF SCOPE SENTENCE\n')).toBe(true);
    expect(host).not.toContain('STYLE SCOPE SENTENCE');
    expect(host).toContain('call load_skill_file("brief-authoring")');
    // The block renders no description of the skill.
    expect(host).not.toContain('description');
  });
});
