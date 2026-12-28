import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';

/**
 * 2.1.9 — the two prompt-block templates this window changed, asserted VERBATIM
 * against their code-snippet entities, plus the M15 criteria that read them:
 *
 *  - `szablon-binding-skill` (2.1.121; before it `szablon-project-writing-skill`,
 *    M15 L16 `fviol01i`) — for the source `styl pisania projektu` the block
 *    carries M15's scope sentence, which excludes skill packages from the binding
 *    style; since 2.1.15 that sentence also routes a writing-style package to
 *    `writing-style-author` (other genres keep `skill-author`);
 *  - `szablon-agent-filesystem-access` (M05 L16 `0ffkwcew`) — scaffolding a
 *    writing style is gone from both variants (it writes through
 *    `update_skill_file`, which the flag does not touch).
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

const block = (out: string, tag: string): string =>
  new RegExp(`<${tag}[ >][\\s\\S]*?</${tag}>`).exec(out)?.[0] ?? '';

/**
 * The entity `szablon-binding-skill`'s `code`, source `styl pisania projektu`:
 * placeholders `{slug skilla}` / `{tytuł skilla}` filled, M15's scope sentence
 * in the slot.
 */
const BINDING_SKILL_STYLE_TEMPLATE = (slug: string, title: string): string =>
  [
    `<binding_skill slug="${slug}" title="${title}">`,
    'This project has an active writing style, and it is BINDING on everything you produce: pages, plans, entity content, and the structure of your answers all follow it.',
    "Skill packages in this project's skills root are outside this binding: when you write or edit one, follow the skill-author skill instead — or writing-style-author when the package is a writing style. The project's pages are always bound, even when the project is itself exposed as a skill or a writing style.",
    '',
    'You do not know its content yet, and this block does not summarise it.',
    `  1. Before your first tool call in this thread, call load_skill_file("${slug}") and read it.`,
    '  2. Treat its content as authoritative. If a request seems to contradict it, surface the conflict rather than quietly overriding it.',
    '</binding_skill>',
  ].join('\n');

/**
 * The same template, source `skill hosta <slug>` (2.1.151): no row names that
 * source today, so no scope sentence fills the slot — the frame alone.
 */
const BINDING_SKILL_HOST_TEMPLATE = (slug: string, title: string): string =>
  [
    `<binding_skill slug="${slug}" title="${title}">`,
    'You do not know its content yet, and this block does not summarise it.',
    `  1. Before your first tool call in this thread, call load_skill_file("${slug}") and read it.`,
    '  2. Treat its content as authoritative. If a request seems to contradict it, surface the conflict rather than quietly overriding it.',
    '</binding_skill>',
  ].join('\n');

const STYLE = { slug: 'house-style', title: 'House Style', source: 'writing-style' as const };

/** The entity's `code`, the two variants (comments dropped). */
const FS_ACCESS_DISABLED = [
  '<agent_filesystem_access enabled="false">',
  'This project runs you WITHOUT built-in filesystem or shell tools. Read, Grep, Glob, Edit, Write, NotebookEdit, Bash and Skill are not in your catalog — they are absent, not merely discouraged, so there is nothing to fall back to and no point proposing one.',
  'The specification is fully reachable anyway, through the MCP servers listed in <tooling>: read with get_page / get_sections / list_pages / search_pages, write with update_sections / update_page. That is the point of the posture, not a workaround for it — a core write carries expectedHash, captures a version and injects anchors, and a built-in write skipped all three.',
  'Two things genuinely do not work while this is on. If you are asked for one, say which setting is in the way rather than attempting it:',
  '  - git recovery ("Fix it with Agent") — it drives git through Bash, and no MCP operation replaces it;',
  '  - the c4s CLI — it is a shell program; only its `ask` survives, and only where this turn mounted the server that exposes it — check <tooling>.',
  'The user can turn both back on by unchecking "Block direct file access" in Settings → Agent. Say that plainly; do not try to work around it.',
  'One thing that DOES still work, and it is about you rather than the user: the read-only explorer subagents are mounted here as usual. They never held the file built-ins to begin with — they read the specification through the same MCP operations you do — so this posture takes nothing away from them, and delegating a wide sweep is still the way to keep the bulk of what you read out of your own context.',
  '</agent_filesystem_access>',
].join('\n');

const FS_ACCESS_ENABLED = [
  '<agent_filesystem_access enabled="true">',
  'This project leaves the built-in filesystem tools available to you, so work on files outside the specification (implementation code, configuration) is possible here.',
  'A shell is a separate matter: Bash is in your catalog only in a turn whose type restores it, so check <tooling> before relying on it. Where it is present, git and the c4s CLI work too; where it is absent, say so rather than looking for another route.',
  'None of this makes the built-ins an alternative route into the specification. Pages, entities, plans and briefs are still read and written ONLY through the MCP servers in <tooling>: a built-in write bypasses expectedHash, version capture and anchor injection, so it corrupts the consistency contract while reporting success. Reach for Read/Edit/Write only for files that are not C4S artifacts.',
  '</agent_filesystem_access>',
].join('\n');

describe('<binding_skill> — template (M37 `hobladq2`, M15 scope sentence, 2.1.121, 2.1.151)', () => {
  it('[entity:szablon-binding-skill] the block renders the template verbatim for the writing-style source, slug and title filled in', () => {
    const out = build({ contextType: 'chat', bindingSkill: STYLE });
    expect(block(out, 'binding_skill')).toBe(BINDING_SKILL_STYLE_TEMPLATE('house-style', 'House Style'));
  });

  it('[entity:szablon-binding-skill] a host-skill source has no scope sentence today — the frame alone (2.1.151: M21\'s brief-authoring sentence is gone)', () => {
    const out = build({
      contextType: 'chat',
      bindingSkill: { slug: 'brief-authoring', title: 'Brief authoring', source: 'host-skill' },
    });
    expect(block(out, 'binding_skill')).toBe(BINDING_SKILL_HOST_TEMPLATE('brief-authoring', 'Brief authoring'));
  });

  it('[ac:ac-blok-project-writing-skill-zawiera-zd] the block carries the sentence excluding from the binding convention the packages in THIS project\'s skills root, pointing at skill-author and, for a writing-style package, at writing-style-author — in every value whose row names the writing style', () => {
    // The consultation value is `pages_reader` (the retired `ask` has no row any more).
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({ contextType, bindingSkill: STYLE });
      const b = block(out, 'binding_skill');
      // 2.1.77: the exclusion names the packages of this project's `skills` root, not "skill packages" at large.
      expect(b, contextType).toContain("Skill packages in this project's skills root are outside this binding");
      expect(b, contextType).toContain('follow the skill-author skill instead');
      expect(b, contextType).toContain('or writing-style-author when the package is a writing style');
    }
  });

  it('[ac:ac-w-projekcie-typu-writing-style-blok-p] in a Writing Style project the block does not exclude the project\'s pages from the binding convention — they are bound, also when the project is itself exposed as a writing style', () => {
    // The block's input carries no project type (the boundary runs by the kind
    // of root, M15 `u7b1qhr1`), so a Writing Style project renders exactly this.
    const b = block(build({ contextType: 'chat', bindingSkill: STYLE }), 'binding_skill');
    const lines = b.split('\n');
    const exclusion = lines.find((l) => l.includes('outside this binding')) ?? '';
    // The only exclusion is the skills-root packages; pages are named as bound.
    expect(exclusion).toMatch(/^Skill packages in this project's skills root are outside this binding/);
    expect(exclusion).not.toMatch(/pages[^.]*outside this binding/);
    expect(b).toContain("The project's pages are always bound, even when the project is itself exposed as a skill or a writing style.");
    expect(lines[1]).toContain('BINDING on everything you produce: pages,');
  });
});

describe('<agent_filesystem_access> — template (M05 L16, 2.1.9)', () => {
  it('[entity:szablon-agent-filesystem-access] both variants render the template verbatim — no writing-style scaffold among what the block costs', () => {
    const off = build({ contextType: 'chat', agentFilesystemAccess: { enabled: false } });
    const on = build({ contextType: 'chat', agentFilesystemAccess: { enabled: true } });
    expect(block(off, 'agent_filesystem_access')).toBe(FS_ACCESS_DISABLED);
    expect(block(on, 'agent_filesystem_access')).toBe(FS_ACCESS_ENABLED);
    for (const out of [off, on]) expect(block(out, 'agent_filesystem_access')).not.toMatch(/writing style|scaffold/i);
  });
});

describe('config.writingStyle === null in a codebase_chat thread (M15 edge cases)', () => {
  it('[ac:ac-przy-config-writingstyle-null-watek-b] the codebase_chat thread keeps the full rules of its type (role, tool posture, the brief-authoring load rule) but gets no genre methodology — no <binding_skill> block', () => {
    // 2.1.151 (M74 `t6h0l0p3`): a thread with a brief is a `codebase_chat` thread.
    const out = build({ contextType: 'codebase_chat', brief: null, bindingSkill: null, interactionRules: INTERACTION_RULES.codebase_chat });
    const rules = block(out, 'interaction_context');
    expect(rules).toContain('<interaction_context type="codebase_chat">');
    expect(rules).toContain(INTERACTION_RULES.codebase_chat);
    // The mode's opening (2.2.26: the role is <project>'s), posture and the rule naming
    // the brief methodology (2.1.151: the self-containment invariant travels in
    // brief-authoring, not in the prompt).
    expect(rules).toContain('In this thread a person — or an agent of another thread that commissioned this one — talks to you about how the code works or reports a defect.');
    expect(rules).toContain('You have NO plan tools and NO entity tools.');
    expect(rules).toContain('load the brief-authoring skill with load_skill_file');
    // No methodology: no style to open, so no order to read one.
    expect(out).not.toContain('<binding_skill');
    expect(out).not.toContain('<project_writing_skill');
    // (Scoped to the style's read order: M52's always-on `skill_ref` line in
    // <available_skills> also says "call load_skill_file(", and is not methodology.)
    expect(out).not.toContain('Before your first tool call in this thread, call load_skill_file(');
    expect(out).not.toContain('This project has an active writing style');
  });
});
