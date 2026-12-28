import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import { SkillRegistry, SkillResolver } from '../../skill-registry.js';
import { CONTEXT_TYPE_ROWS } from '../../context-types/registry.js';
import { PROMPT_BLOCKS } from '../registry.js';
import { DEFAULT_COMPOSITION } from '../compositions/default.js';
import { CODEBASE_CHAT_COMPOSITION } from '../compositions/codebase-chat.js';
import { BINDING_SKILL_SCOPES } from './m37-skills.js';
import { BRIEF_AUTHORING_SKILL, BRIEF_AUTHORING_SKILL_SLUG, registerBriefAuthoringSkill } from '../../brief-authoring-skill.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';

/**
 * 2.1.121 — unit `wiazacy-skill-tury`, part `blok-prompt`: `<binding_skill>`
 * replaces `<project_writing_skill>` in the prompt composition (M48), its
 * frame owned by M37 and its scope sentence by the source module (M15 for the
 * writing style). 2.1.151: M21's sentence for `brief-authoring` is gone, and the
 * `codebase_chat` recipe has no `<binding_skill>` position (M74 `w0mos7e2`).
 */

const host = { listEntities: () => [] } as unknown as ProjectPluginHost;

function build(overrides: Partial<SystemPromptInput>): string {
  return buildSystemPrompt({
    host,
    projectName: 'My Spec',
    cwd: '/tmp/my-spec',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    ...overrides,
  });
}

const STYLE = { slug: 'house-style', title: 'House Style', source: 'writing-style' as const };

describe('<binding_skill> in the prompt composition (M48, 2.1.121)', () => {
  it('[section:wpgmam5d] no module declares <project_writing_skill> any more; <binding_skill> is declared once, by M37', () => {
    expect(PROMPT_BLOCKS.has('project_writing_skill')).toBe(false);
    expect(PROMPT_BLOCKS.has('binding_skill')).toBe(true);
    for (const composition of [DEFAULT_COMPOSITION, CODEBASE_CHAT_COMPOSITION]) {
      expect(composition.some((e) => e.block === 'project_writing_skill')).toBe(false);
    }
    expect(DEFAULT_COMPOSITION.filter((e) => e.block === 'binding_skill')).toHaveLength(1);
  });

  it('[section:mn7vdy4a] the skill catalogue stands immediately before the binding skill in the default composition', () => {
    const blocks = DEFAULT_COMPOSITION.map((e) => e.block);
    expect(blocks.indexOf('binding_skill')).toBe(blocks.indexOf('available_skills') + 1);
  });

  it('[section:w0mos7e2] [section:dkw9n1cn] [ac:ac-prompt-tury-codebase-chat-nie-zawiera] the codebase_chat composition has no <binding_skill> position', () => {
    expect(CODEBASE_CHAT_COMPOSITION.some((e) => e.block === 'binding_skill')).toBe(false);
    const out = build({
      contextType: 'codebase_chat',
      brief: null,
      bindingSkill: { slug: 'brief-authoring', title: 'Brief authoring', source: 'host-skill' },
    });
    expect(out).not.toContain('<binding_skill');
  });

  it('[ac:ac-system-prompt-zawiera-co-najwyzej-jed] a prompt carries at most one <binding_skill> and never a <project_writing_skill>', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({ contextType, bindingSkill: STYLE });
      expect(out.match(/<binding_skill /g), contextType).toHaveLength(1);
      expect(out, contextType).not.toContain('<project_writing_skill');
      expect(build({ contextType, bindingSkill: null }), contextType).not.toContain('<binding_skill');
    }
  });

  it('[section:km3u513k] [entity:szablon-binding-skill] the scope sentence comes from the source module: M15 for the writing style; no host-skill sentence today', () => {
    expect(BINDING_SKILL_SCOPES.map((s) => s.module)).toEqual(['M15']);
    const style = build({ contextType: 'chat', bindingSkill: STYLE });
    expect(style).toContain('This project has an active writing style, and it is BINDING');
    expect(style).not.toContain('This turn writes a brief');
    // A host skill named as binding (rig) gets the frame alone, without a scope sentence.
    const hostSkill = build({ contextType: 'chat', bindingSkill: { slug: 'brief-authoring', title: 'Brief authoring', source: 'host-skill' } });
    expect(hostSkill).toContain('<binding_skill slug="brief-authoring"');
    expect(hostSkill).not.toContain('This turn writes a brief');
    expect(hostSkill).not.toContain('This project has an active writing style');
  });

  it('[entity:szablon-claude4spec-plan-mode] plan mode points at the skill named in <binding_skill/>, not at a writing style', () => {
    const out = build({ contextType: 'chat', planMode: true, bindingSkill: STYLE });
    expect(out).toContain('The plan you draft must conform to the skill named in <binding_skill/> — its rules constrain every line of the plan.');
    expect(out).not.toContain('<project_writing_skill/>');
  });

  it('[entity:szablon-available-skills] the example subfile of the channel rule is workflows/patch.md', () => {
    const out = build({ contextType: 'chat', availableSkills: [] });
    expect(out).toContain('load_skill_file("some-skill", "workflows/patch.md")');
    expect(out).not.toContain('"workflows/brief.md")');
  });
});

describe('the binding skill is no row of the listing of the same turn (M37, 2.1.121)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-binding-prompt-')));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-skill-wskazany-jako-wiazacy-w-bloku-b] the skill named in <binding_skill> is not a <skill> row of <available_skills> in the same prompt', () => {
    // 2.1.122 (M37 `fgehgc8h`): the one host entry is M21's `brief-authoring`.
    const registry = SkillRegistry.load([]);
    registerBriefAuthoringSkill(registry);
    // 2.1.151 (M74 `t6h0l0p3`): the `codebase_chat` row declares no binding skill, so the
    // host entry IS a listing row of that value …
    const plain = new SkillResolver(registry, dir).resolveForContext('codebase_chat');
    expect(plain.bindingSkill).toBeNull();
    expect(plain.listing.map((e) => e.slug)).toContain(BRIEF_AUTHORING_SKILL_SLUG);
    // … and once a row names it as binding (rig), a prompt carrying the binding
    // block (the default composition — `codebase_chat` has no such position) points
    // at it and does not list it.
    const resolver = new SkillResolver(registry, dir, undefined, () => ({ kind: 'host-skill', slug: BRIEF_AUTHORING_SKILL_SLUG }));
    const { listing, bindingSkill } = resolver.resolveForContext('codebase_chat');
    const out = build({ contextType: 'chat', availableSkills: listing, bindingSkill });
    expect(out).toContain(`<binding_skill slug="${BRIEF_AUTHORING_SKILL_SLUG}"`);
    expect(out).toContain(`title="${BRIEF_AUTHORING_SKILL.title}"`);
    const listingBlock = /<available_skills>[\s\S]*?<\/available_skills>/.exec(out)?.[0] ?? '';
    expect(listingBlock).not.toContain(`<skill slug="${BRIEF_AUTHORING_SKILL_SLUG}"`);
  });

  it('[ac:ac-przy-config-writingstyle-null-blok-pr] with config.writingStyle === null no value of the registry gets a <binding_skill> naming a writing style', () => {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ writingStyle: null }));
    const resolver = new SkillResolver(SkillRegistry.load([]), dir);
    for (const row of CONTEXT_TYPE_ROWS) {
      const { listing, bindingSkill } = resolver.resolveForContext(row.value);
      expect(bindingSkill, row.value).toBeNull();
      const out = build({ contextType: row.value, brief: null, patch: null, availableSkills: listing, bindingSkill });
      expect(out, row.value).not.toContain('<binding_skill');
    }
  });
});
