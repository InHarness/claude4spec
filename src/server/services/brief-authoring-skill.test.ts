import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostSkillSource, SkillRegistry, SkillResolver } from './skill-registry.js';
import { loadSkillFile } from './skill-operations.js';
import { BRIEF_AUTHORING_SKILL, BRIEF_AUTHORING_SKILL_SLUG, registerBriefAuthoringSkill } from './brief-authoring-skill.js';
import { CONTEXT_TYPE_REGISTRY, projectContextTypeRows, rowOperationClasses } from './context-types/registry.js';
import { rowRequiredCapabilities } from './context-types/row.js';

/**
 * 2.1.121 — unit `watek-brief-w-codebase`, part `rejestr-i-skill-hosta`: the
 * `brief` row of the context-type registry (M21 `m21ctxreg`) and the host skill
 * `brief-authoring` that carries the one brief methodology (M21 `r3fozhs4`,
 * `um2xnt25`; M37 `fgehgc8h`).
 */
describe('the brief row of the context-type registry (M21 m21ctxreg, 2.1.121)', () => {
  const row = CONTEXT_TYPE_REGISTRY.brief;

  it('[section:m21ctxreg] servers code-tools + brief-tools, no release-tools', () => {
    expect(row.servers).toEqual(['code-tools', 'brief-tools']);
    expect(row.servers).not.toContain('release-tools');
  });

  it('[section:m21ctxreg] operation classes read and brief only', () => {
    expect([...rowOperationClasses(row)].sort()).toEqual(['brief', 'read']);
  });

  it('[section:m21ctxreg] requires code-root on top of briefs: the value exists only in a code project with briefs', () => {
    expect(rowRequiredCapabilities(row)).toEqual(expect.arrayContaining(['briefs', 'code-root']));
    const values = (caps: string[]) => projectContextTypeRows(new Set(caps)).map((r) => r.value);
    expect(values(['code-root', 'briefs'])).toContain('brief');
    expect(values(['pages', 'entities', 'briefs'])).not.toContain('brief');
    expect(values(['code-root'])).not.toContain('brief');
  });

  it('[section:m21ctxreg] binding skill: the host skill brief-authoring; subagent diff-explore kept with delegation', () => {
    expect(row.bindingSkill).toEqual({ kind: 'host-skill', slug: BRIEF_AUTHORING_SKILL_SLUG });
    expect(row.subagent).toBe('diff-explore');
    // 2.1.128: the row keeps only `delegation`.
    expect(row.builtinGroups).toEqual(['delegation']);
  });
});

describe('the host skill brief-authoring (M21 r3fozhs4, M37 fgehgc8h)', () => {
  let dir: string;
  let registry: SkillRegistry;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-brief-authoring-')));
    registry = SkillRegistry.load([{ dir: path.join(dir, '.claude', 'skills'), source: 'user' }], { rescanTtlMs: 0 });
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

  it('[section:7do85jgj] is the binding skill of a brief turn, whatever the writing style, and is not listed there', () => {
    registerBriefAuthoringSkill(registry);
    const resolver = new SkillResolver(registry, dir);
    for (const style of [null, 'house-style']) {
      const { bindingSkill, listing } = resolver.resolveForContext('brief', { writingStyle: style });
      expect(bindingSkill).toEqual({ slug: BRIEF_AUTHORING_SKILL_SLUG, title: BRIEF_AUTHORING_SKILL.title, source: 'host-skill' });
      expect(listing.map((e) => e.slug)).not.toContain(BRIEF_AUTHORING_SKILL_SLUG);
    }
    // Not the binding skill of any other value.
    expect(resolver.resolveForContext('chat', { writingStyle: null }).bindingSkill).toBeNull();
  });

  it('[section:7do85jgj] without the package registered, a brief turn has no binding skill', () => {
    const resolver = new SkillResolver(registry, dir);
    expect(resolver.resolveForContext('brief', { writingStyle: null }).bindingSkill).toBeNull();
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
    // One kind of brief: no workflow brief genre, no style's layout.
    expect(body).not.toMatch(/workflow brief|brief-workflow|layered-vertical-slices|c4s-workflow-implementer/);
    expect(body).not.toMatch(/\bL\d+\b|modules\//);
    // Entities are written in, never embedded.
    expect(body).toContain('Entities are never embedded');
  });
});
