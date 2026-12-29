import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostSkillSource, SkillRegistry, SkillResolver } from './skill-registry.js';
import { loadSkillFile } from './skill-operations.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';
import { BRIEF_AUTHORING_SKILL, BRIEF_AUTHORING_SKILL_SLUG, registerBriefAuthoringSkill } from './brief-authoring-skill.js';
import { CONTEXT_TYPE_REGISTRY, projectContextTypeRows } from './context-types/registry.js';
import { rowRequires } from './context-types/row.js';

/**
 * 2.1.121 — unit `watek-brief-w-codebase`, part `rejestr-i-skill-hosta`; 2.1.151
 * (M74 `t6h0l0p3`, M21 `m21ctxreg`): the value `brief` is retired, a thread with a
 * brief is a `codebase_chat` thread with `brief_path` set. The host skill
 * `brief-authoring` carries the one brief methodology (M21 `r3fozhs4`,
 * `um2xnt25`; M37 `fgehgc8h`) and is an entry of the skill catalog of a
 * `codebase_chat` turn, loaded by a rule of the mode — not a binding skill.
 */
describe('the codebase_chat row of the context-type registry (M74 t6h0l0p3, 2.1.151)', () => {
  const row = CONTEXT_TYPE_REGISTRY.codebase_chat;

  it('[section:t6h0l0p3] the retired value brief is not a key of the registry', () => {
    expect(Object.keys(CONTEXT_TYPE_REGISTRY)).not.toContain('brief');
  });

  it('[section:t6h0l0p3] 2.2.8: cells instead of servers and classes — reads, briefs and skills written, consultation and release reads toward others, no `threads:dispatch`; since 2.2.38 also `releases:write` in self', () => {
    expect(row).not.toHaveProperty('servers');
    expect(row).not.toHaveProperty('operationClasses');
    // 2.2.38 (M74 `t6h0l0p3`): `releases:write` in self — the own project's release after consent.
    expect(row.cells.self).toEqual(['*:read', 'briefs:write', 'releases:write', 'skills:write']);
    expect(row.cells.others).toEqual(['consultations:dispatch', 'releases:read']);
    expect([...row.cells.self, ...row.cells.others]).not.toContain('threads:dispatch');
  });

  it('[section:b5gyjl4w] requires the subjects `sources` and `briefs`: the value exists only in a code project with briefs', () => {
    expect(rowRequires(row)).toEqual(expect.arrayContaining(['briefs', 'sources']));
    const values = (caps: string[]) => projectContextTypeRows(new Set(caps)).map((r) => r.value);
    expect(values(['sources', 'briefs'])).toContain('codebase_chat');
    expect(values(['sources', 'briefs'])).not.toContain('brief');
    expect(values(['pages', 'entities', 'briefs'])).not.toContain('codebase_chat');
    expect(values(['sources'])).not.toContain('codebase_chat');
  });

  it('[section:t6h0l0p3] no binding skill; subagent diff-explore kept with delegation', () => {
    expect(row.bindingSkill.kind).toBe('none');
    expect(row.subagent).toBe('diff-explore');
    expect(row.builtinGroups).toEqual(['delegation']);
  });

  it('[section:t6h0l0p3] the rules of the mode send the agent to brief-authoring in the skill catalog, not to <binding_skill>', () => {
    expect(row.interactionRules).toContain('brief-authoring');
    expect(row.interactionRules).toContain('load_skill_file');
    expect(row.interactionRules).not.toContain('<binding_skill>');
  });
});

describe('the host skill brief-authoring (M21 r3fozhs4, M37 fgehgc8h)', () => {
  let dir: string;
  let registry: SkillRegistry;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-brief-authoring-')));
    registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.registerSource(new ProjectRootedSkillSource(path.join(dir, 'skills')));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:fgehgc8h] lives in the host source and is loadable, read-only', () => {
    const source = registerBriefAuthoringSkill(registry);
    expect(source).toBeInstanceOf(HostSkillSource);
    expect(registry.winnerOf(BRIEF_AUTHORING_SKILL_SLUG)?.source).toBe('host');
    const opened = loadSkillFile(registry, BRIEF_AUTHORING_SKILL_SLUG);
    expect(opened.source).toBe('host');
    expect(opened.hash).toBeUndefined();
    expect(opened.content).toBe(BRIEF_AUTHORING_SKILL.content.trimStart());
    expect(registry.listSelectable().map((m) => m.slug)).not.toContain(BRIEF_AUTHORING_SKILL_SLUG);
  });

  /**
   * 2.1.122 (M37 `zscui1qz`, `fgehgc8h`): the `host` registration and its
   * entries are brought by the modules of the processes the skills serve; M65
   * brings none any more, so `brief-authoring` is the one host entry, and a
   * module registering the source alone gets the same one registration.
   */
  it('[section:zscui1qz] brought by the process module itself: the one host entry, one registration shared by later packages', () => {
    const a = registerBriefAuthoringSkill(registry);
    const hostSlugs = registry.list().filter((m) => m.source === 'host').map((m) => m.slug);
    expect(hostSlugs).toEqual([BRIEF_AUTHORING_SKILL_SLUG]);
    expect(registry.list().some((m) => m.slug === 'brief-implementation')).toBe(false);

    // A later module's package joins the same registration instead of a second source.
    const b = registry.registerHostPackages([
      { slug: 'other-process', title: 'Other', description: 'other', language: 'en', contextTypes: ['chat'], content: 'other', files: {} },
    ]);
    expect(b).toBe(a);
    expect(registry.list().filter((m) => m.source === 'host')).toHaveLength(2);
    // The same package twice is refused.
    expect(() => registerBriefAuthoringSkill(registry)).toThrow(/already registered/);
  });

  it('[section:t6h0l0p3] is declared for codebase_chat, never for the retired value brief', () => {
    expect(BRIEF_AUTHORING_SKILL.contextTypes).toEqual(['codebase_chat']);
  });

  it('[section:t6h0l0p3] is an entry of the skill catalog of a codebase_chat turn, whatever the writing style, and is no binding skill', () => {
    registerBriefAuthoringSkill(registry);
    const resolver = new SkillResolver(registry, dir);
    for (const style of [null, 'house-style']) {
      const { bindingSkill, listing } = resolver.resolveForContext('codebase_chat', { writingStyle: style });
      expect(bindingSkill).toBeNull();
      expect(listing.map((e) => e.slug)).toContain(BRIEF_AUTHORING_SKILL_SLUG);
    }
    // Not listed in a value it is not declared for.
    expect(resolver.resolveForContext('chat', { writingStyle: null }).listing.map((e) => e.slug)).not.toContain(BRIEF_AUTHORING_SKILL_SLUG);
    expect(resolver.resolveForContext('chat', { writingStyle: null }).bindingSkill).toBeNull();
  });

  it('[section:t6h0l0p3] without the package registered, a codebase_chat turn has no binding skill and no brief-authoring entry', () => {
    const resolver = new SkillResolver(registry, dir);
    const resolved = resolver.resolveForContext('codebase_chat', { writingStyle: null });
    expect(resolved.bindingSkill).toBeNull();
    expect(resolved.listing.map((e) => e.slug)).not.toContain(BRIEF_AUTHORING_SKILL_SLUG);
  });

  it('[section:um2xnt25] [section:r3fozhs4] carries the substance-versus-format rule and the completeness rule, with no style names and no branches by genre', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('never becomes a unit of work');
    expect(body).toContain('System substance enters the brief');
    expect(body).toContain('Specification format drops out');
    expect(body).toContain('can a coding agent, given only this brief and the code, do something concrete');
    expect(body).toContain('specification housekeeping only, no change of system behaviour');
    expect(body).toContain('Every acceptance criterion and every entity that changes in the window');
    expect(body).toContain('implementation planner');
    expect(body).toContain('<interaction_context type="codebase_chat">');
    // One kind of brief: no workflow brief genre, no style's layout.
    expect(body).not.toMatch(/workflow brief|brief-workflow|layered-vertical-slices|c4s-workflow-implementer/);
    expect(body).not.toMatch(/\bL\d+\b|modules\//);
    // Entities are written in, never embedded.
    expect(body).toContain('Entities are never embedded');
  });

  it('[ac:ac-regula-self-containment-briefu-jest-o] [section:p0k5nej7] the self-containment invariant is content of the skill, the same whatever the writing style', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('The self-containment invariant (binding on every brief write)');
    expect(body).toContain('EXISTS in this repository');
    expect(body).toContain('Do not embed specification entities');
    expect(body).toContain('Describe the SYSTEM, not the edits of the specification');
    expect(body).toContain('It is not a ban on delegation');
    // No style is named: the skill is the same with any style or none.
    expect(body).not.toMatch(/layered-vertical-slices|writingStyle/);
  });

  it('[section:qiy6lsmf] [section:r3fozhs4] discourages the current state for a brief with an origin and orders it marked', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('The current state of the specification is discouraged for a brief with an `origin`.');
    expect(body).toContain('Mark in the brief, explicitly, every piece of content taken from the current state');
  });

  it('[ac:ac-brief-z-origin-ktory-uzyl-tresci-ze-s] [section:qiy6lsmf] content of a brief with an origin taken from the current state is marked as such', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('only by asking the specification project with `ask`');
    expect(body).toContain('Mark in the brief, explicitly, every piece of content taken from the current state rather than from the window');
  });

  it('[ac:ac-mapa-diffu-w-watku-context-type-brief] [ac:ac-watek-brief-dla-briefu-z-origin-nie-w] [section:qiy6lsmf] the map comes from spec_project_release_diff with summaryOnly, never from spec_project_release_show', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('Your source of the specification is the delta tool `spec_project_release_diff`');
    expect(body).toContain('To compose the brief you never call `spec_project_release_show`');
    expect(body).toContain('the map comes from a delta read with `summaryOnly`, never from that state, which knows no `from` and loses deletions');
  });

  it('[ac:ac-rodzic-w-watku-context-type-brief-ope] [section:b1ocwro0] [section:1tgi2fnw] the bulk goes to diff-explore slices covering the whole map, with open degradation', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('is read by the `diff-explore` subagents, not by you');
    expect(body).toContain('never the current state of the specification');
    expect(body).toContain('up to `total.sections`');
    expect(body).toContain('it never justifies skipping a page');
    expect(body).toContain('`truncated: true`');
    expect(body).toContain('`truncationHint`');
    // 2.1.193: the bulk is entity hunks and section content
    expect(body).toContain('entity `hunks` and section `content` — is read by the `diff-explore` subagents');
    expect(body).toContain("The view `entityView: 'full'` is a subagent's way to the full states of one entity, not the default mode of a slice.");
  });

  it('[ac:ac-zmiane-encji-op-update-brief-opisuje] [section:e9xhznyp] an updated entity is described from the hunks of the delta, never from the current state', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain("describe the change from the `hunks` of the delta, as for a section: take the place in the entity from `path`");
    expect(body).toContain("ask for `entityView: 'full'` for that one entity, narrowing the read with `entityTypes` + `slugs`");
    expect(body).toContain('never read the current state of the specification to fill it in');
    expect(body).not.toContain('by your own comparison');
  });

  it('[ac:ac-watek-context-type-brief-konsumuje-mc] [section:e9xhznyp] reads the delta in the projection of the operation: section content with inline markers and entity hunks', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain('<before_change>old</before_change>');
    expect(body).toContain('<after_change>new</after_change>');
    expect(body).toContain('not a structural `line_diff`');
    expect(body).toContain('`moved: true` and no `content`');
    expect(body).toContain('from the `<before_change>` / `<after_change>` tags');
    expect(body).not.toContain('between its `before` and `after` snapshots');
    expect(body).toContain('(fragment — unchanged fields omitted)');
    expect(body).toContain('An entity with `truncated: true` in the `changes` view is partial');
  });

  it('[ac:ac-w-initial-generation-pierwsza-tura-wa] [ac:ac-w-trybie-editorial-nowy-watek-przeciw] initial generation is one update_brief replace; editorial mode reads get_brief, the delta and the history and edits incrementally', () => {
    const body = BRIEF_AUTHORING_SKILL.content;
    expect(body).toContain("ONE `update_brief({ action: 'replace', content })`");
    expect(body).toContain('(`get_brief`)');
    expect(body).toContain('(`spec_project_release_diff`, when the brief has an `origin`)');
    expect(body).toContain('(`list_brief_versions` / `get_brief_version`)');
    expect(body).toContain('(`replace` / `append` / `insert_after_section`, or `textEdits`)');
  });
});
