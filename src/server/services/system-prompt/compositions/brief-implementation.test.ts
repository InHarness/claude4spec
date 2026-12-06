import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, promptCompositionFor, type SystemPromptInput } from '../../chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../context-types/registry.js';
import {
  BRIEF_IMPLEMENTATION_ROLE_CHECK_RULES,
  BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES,
  BRIEF_IMPLEMENTATION_RULES_TEMPLATE,
  briefImplementationRules,
  INTERACTION_RULES,
  interactionRulesForTurn,
} from '../../interaction-rules.js';
import { buildImplementationToolsServer, IMPLEMENTATION_TOOLS_BY_ROLE, IMPLEMENTATION_TOOLS_SERVER } from '../../../mcp/implementation-tools.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { IMPLEMENTATION_ROLES, type ImplementationRole } from '../../../../shared/implementations.js';
import type { WorkflowStepPin } from '../../../../shared/workflow-runs.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION, BRIEF_IMPLEMENTATION_SKILL_SLUG } from './brief-implementation.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.103 — unit `role-context`: the `brief_implementation` value's own
 * composition (M65 `8042q158`), its rules body (`rcs4dsha`, from `mn0svltc`)
 * and its `<tooling>` line (`217rn60s`). The L16 section `2zbutmzh` (M65's
 * System Prompt Contribution, first posture) is these two contributions.
 * 2.1.106 (unit u9): the role-dependent write rule, the new tools in the line,
 * and no path scope or filesystem-access block for any role.
 * 2.1.115 (M65 `u8q0d4zj`): a role is a sub-thread pinned by the engine's step
 * pin; the server keeps get_dependencies, get_brief and the code changes.
 * 2.1.121 (M65 `mn0svltc`, `1zgve19j`): the auditor's rules, the planner's
 * check rule, `create_patch` for the builder and `mark_brief_implemented` for
 * the auditor; the specification is read only in released versions. As
 * before, the builder runs nothing in this codebase (no `list_commands` /
 * `run_command`), so its rules keep that sentence.
 */

/** `szablon-interaction-context-brief-implementation`, as this codebase serves it (2.1.121). */
const SNIPPET_RULES = "You are the {role} of ONE step of the brief-implementation workflow run by c4s. The workflow engine, not you, decides what happens next, writes the run file and commits.\n\nYour step:\n  - Start with load_skill_file(\"brief-implementation\", \"modes/{role}.md\") and follow it.\n  - Read what your step is about with the workflow-tools and implementation-tools listed in <tooling>; you never pass paths or ids, the step pin of this thread decides them.\n  - Read the specification only in released versions, and only where the brief or your unit's `read` points; never read its current state.\n  - {role_check_rule, by the role of the step pin: builder → \"Findings from: check are the output of a check command for you to fix, also when the error was already there at the base. Report every deviation from the brief with create_patch in this same turn, naming the spec project and the release you read when you found it, and put the patch path in your result; if filing fails, keep your code work and report the deviation in your result without a path.\"; verifier → \"A fix of a check error outside the unit's goal is not a deviation from the goal.\"; planner → \"Give every criterion and entity the brief names to exactly one unit. Every `read` entry names a spec project and one of its releases; take release names from get_spec_project_scope. If the brief has no content, ask a role question with reason brief-empty; if it points at a release that does not exist or at a spec that is not ready, ask with reason spec-unreadable — before you submit a plan.\"; auditor → \"After the last step, compare the brief (get_brief) with the diff of the whole run and the step reports. If the brief is realised in full, call mark_brief_implemented and submit complete; otherwise do not call it, submit incomplete and say in findings what is missing.\"; reviewer → no line}\n\nYour result:\n  - End the turn by calling submit_result exactly once with your role's result. A result that fails validation is fixed and submitted again in this same turn.\n  - A turn without an accepted submit_result is a failed step.\n\nTurn invariant:\n  - You never commit, amend, reset, checkout or stash, and never edit .claude4spec/workflow-runs/.\n  - {role_write_rule, by the role of the step pin: builder → \"Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need. Besides code you write only patches, with create_patch.\"; auditor → \"You change no file; the only thing you write is the brief's flag, with mark_brief_implemented.\"; planner, verifier, reviewer → \"You change no file.\"}\n  - Leave the working tree as it is when you finish; never revert changes you did not make.";

/** `szablon-tooling-implementation-tools`, as this codebase serves it (2.1.121: without the command tools). */
const SNIPPET_TOOLING = "  <mcp name=\"implementation-tools\">{tool names the role mounts, from: get_dependencies, get_brief, write_code_file, smart_replace, move_code_file, delete_code_file, create_patch, mark_brief_implemented}</mcp>";

/** The slot of the role write rule in the snippet, and its three variants, verbatim. */
const WRITE_RULE_SLOT = /\{role_write_rule, by the role of the step pin: [^\n]*\}/.exec(SNIPPET_RULES)![0];
const BUILDER_RULE = /builder → "([^"]+)"/.exec(WRITE_RULE_SLOT)![1]!;
const AUDITOR_RULE = /auditor → "([^"]+)"/.exec(WRITE_RULE_SLOT)![1]!;
const OTHER_ROLES_RULE = /planner, verifier, reviewer → "([^"]+)"/.exec(WRITE_RULE_SLOT)![1]!;

/** The slot of the role check rule (2.1.109) and its variants, verbatim; the reviewer has no line. */
const CHECK_RULE_SLOT = /\{role_check_rule, by the role of the step pin: [^\n]*\}/.exec(SNIPPET_RULES)![0];
const BUILDER_CHECK_RULE = /builder → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;
const VERIFIER_CHECK_RULE = /verifier → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;
const PLANNER_CHECK_RULE = /planner → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;
const AUDITOR_CHECK_RULE = /auditor → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;

const CHECK_RULE_OF: Record<ImplementationRole, string | null> = {
  planner: PLANNER_CHECK_RULE,
  builder: BUILDER_CHECK_RULE,
  verifier: VERIFIER_CHECK_RULE,
  reviewer: null,
  auditor: AUDITOR_CHECK_RULE,
};
const WRITE_RULE_OF = (role: ImplementationRole): string => (role === 'builder' ? BUILDER_RULE : role === 'auditor' ? AUDITOR_RULE : OTHER_ROLES_RULE);

/** The snippet filled for one role, the way the spec reads it. */
function fillSnippet(role: ImplementationRole): string {
  const writeRule = WRITE_RULE_OF(role);
  const checkRule = CHECK_RULE_OF[role];
  const withCheck = checkRule === null ? SNIPPET_RULES.replace(`  - ${CHECK_RULE_SLOT}\n`, '') : SNIPPET_RULES.replace(CHECK_RULE_SLOT, checkRule);
  return withCheck.replaceAll(WRITE_RULE_SLOT, writeRule).replaceAll('{role}', role);
}

/** The tool list the template draws from, in its order. */
const TEMPLATE_TOOLS = /\{tool names the role mounts, from: ([^}]+)\}/.exec(SNIPPET_TOOLING)![1]!.split(', ');

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

const pinOf = (role: ImplementationRole): WorkflowStepPin => ({
  runPath: 'v1-to-v2.json',
  role,
  ...(role === 'planner' || role === 'auditor' ? {} : { stepId: 'u1' }),
});

function implementationToolsEntry(role: ImplementationRole) {
  const server = buildImplementationToolsServer({
    threadId: 't1',
    pin: pinOf(role),
    codeRoot: '/w/shop-backend',
    projectDir: '/w/shop-backend',
    roots: { byKind: () => [], list: () => [] } as never,
    projectId: 'p1',
    sources: { readBrief: async () => ({ body: '', origin: null }) },
  });
  return { name: IMPLEMENTATION_TOOLS_SERVER, tools: server.tools.map((t) => t.name) };
}

const BASE_SET = { name: 'skill-tools', tools: ['load_skill_file'] };

/** A role turn as the handler hands it to the composer (`agent-turn.ts`). */
function roleInput(role: ImplementationRole, overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  const pin = pinOf(role);
  return {
    host: emptyHost,
    projectName: 'shop-backend',
    cwd: '/w/shop-backend',
    roots: [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as unknown as SystemPromptInput['roots'],
    currentPagePath: null,
    currentPageBody: null,
    contextType: 'brief_implementation',
    interactionRules: interactionRulesForTurn('brief_implementation', pin),
    pages: false,
    entities: false,
    projectType: 'spec',
    mcpInventory: [BASE_SET, implementationToolsEntry(role)],
    availableSkills: [
      { slug: BRIEF_IMPLEMENTATION_SKILL_SLUG, description: 'Role instructions.', origin: 'host' },
      { slug: 'c4s-spec-reader', description: 'An external CLI skill.', origin: 'project-rooted' },
    ],
    conversationalLanguage: 'English',
    planMode: true,
    agentPathScope: { allowedPaths: [], disallowedPaths: [], artifactDenyDirs: ['/w/shop-backend/.claude4spec'], pageRootDirs: [] },
    agentFilesystemAccess: { enabled: role === 'builder' },
    ...overrides,
  };
}

const topLevelTags = (prompt: string): string[] => [...prompt.matchAll(/^<([a-z_0-9]+)(?=[ >/])/gm)].map((m) => m[1]!);

describe('the brief_implementation prompt (M65 2zbutmzh: rcs4dsha, 217rn60s; 8042q158)', () => {
  it('[entity:szablon-interaction-context-brief-implementation] the rules template is the snippet verbatim, served by the row, and rendered filled from the pin', () => {
    expect(BRIEF_IMPLEMENTATION_RULES_TEMPLATE).toBe(SNIPPET_RULES);
    expect(INTERACTION_RULES.brief_implementation).toBe(SNIPPET_RULES);
    expect(CONTEXT_TYPE_REGISTRY.brief_implementation.interactionRules).toBe(SNIPPET_RULES);
    expect(BUILDER_RULE).toBe(
      'Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need. Besides code you write only patches, with create_patch.',
    );
    expect(AUDITOR_RULE).toBe("You change no file; the only thing you write is the brief's flag, with mark_brief_implemented.");
    expect(OTHER_ROLES_RULE).toBe('You change no file.');
    for (const role of IMPLEMENTATION_ROLES) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role], role).toBe(WRITE_RULE_OF(role));
      const filled = fillSnippet(role);
      expect(briefImplementationRules(role), role).toBe(filled);
      const prompt = buildSystemPrompt(roleInput(role));
      expect(prompt.startsWith(`<interaction_context type="brief_implementation">\n${filled}\n</interaction_context>`), role).toBe(true);
    }
  });

  it('[section:rcs4dsha] the body is emitted in a turn of a pinned thread: {role} and the variant of the role write rule — the builder\'s or the other roles\' — come from the pin\'s role', () => {
    const builder = buildSystemPrompt(roleInput('builder'));
    expect(builder).toContain('You are the builder of ONE step of the brief-implementation workflow run by c4s.');
    expect(builder).toContain('load_skill_file("brief-implementation", "modes/builder.md")');
    expect(builder).toContain(`  - ${BUILDER_RULE}\n`);
    expect(builder).not.toContain(OTHER_ROLES_RULE);
    expect(builder).not.toMatch(/\{role(_write_rule|_check_rule)?[},]/);
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      const prompt = buildSystemPrompt(roleInput(role));
      expect(prompt, role).toContain(`  - ${OTHER_ROLES_RULE}\n`);
      expect(prompt, role).not.toContain(BUILDER_RULE);
    }
    // Without a pin nothing is filled: the template stays as the row serves it.
    expect(interactionRulesForTurn('brief_implementation', null)).toBe(SNIPPET_RULES);
    // Another value's rules do not depend on a pin.
    expect(interactionRulesForTurn('code_reader', pinOf('builder'))).toBe(INTERACTION_RULES.code_reader);
  });

  it('[section:mn0svltc] the role check rule: the builder fixes findings from: check and files deviations with create_patch; the verifier does not count such a fix as a deviation; the planner gives every criterion to one unit and raises brief-empty / spec-unreadable; the auditor marks the brief at complete; the reviewer has no line', () => {
    expect(BUILDER_CHECK_RULE).toContain('Findings from: check are the output of a check command for you to fix, also when the error was already there at the base.');
    expect(BUILDER_CHECK_RULE).toContain('Report every deviation from the brief with create_patch in this same turn');
    expect(VERIFIER_CHECK_RULE).toBe("A fix of a check error outside the unit's goal is not a deviation from the goal.");
    expect(PLANNER_CHECK_RULE).toContain('brief-empty');
    expect(PLANNER_CHECK_RULE).toContain('spec-unreadable');
    expect(AUDITOR_CHECK_RULE).toContain('mark_brief_implemented');
    expect(BRIEF_IMPLEMENTATION_ROLE_CHECK_RULES).toEqual(CHECK_RULE_OF);
    for (const role of ['planner', 'builder', 'verifier', 'auditor'] as const) {
      expect(briefImplementationRules(role), role).toContain(`  - ${CHECK_RULE_OF[role]}\n`);
    }
    const rules = briefImplementationRules('reviewer');
    for (const rule of Object.values(CHECK_RULE_OF)) if (rule) expect(rules).not.toContain(rule);
    expect(rules).not.toContain('role_check_rule');
    // The line is gone whole: `Your step:` ends with the `read` line.
    expect(rules).toContain("never read its current state.\n\nYour result:");
  });

  it('[section:mn0svltc] the role rules: only the builder changes code, with the server\'s code-write tools; every other role changes no file; no role commits or touches the implementation file', () => {
    for (const tool of ['smart_replace', 'write_code_file', 'move_code_file', 'delete_code_file']) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.builder).toContain(tool);
    }
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role], role).toBe('You change no file.');
    }
    // 2.1.121: the auditor writes only the brief's flag.
    expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.auditor).toContain('mark_brief_implemented');
    for (const role of IMPLEMENTATION_ROLES) {
      const rules = briefImplementationRules(role);
      expect(rules, role).toContain('You never commit, amend, reset, checkout or stash, and never edit .claude4spec/workflow-runs/.');
      expect(rules, role).toContain('Leave the working tree as it is when you finish; never revert changes you did not make.');
      expect(rules, role).toContain('End the turn by calling submit_result exactly once');
    }
  });

  it('[entity:szablon-tooling-implementation-tools] the implementation-tools line of <tooling> names the tools the pin\'s role mounts, in the template\'s order', () => {
    expect(TEMPLATE_TOOLS).toEqual([
      'get_dependencies',
      'get_brief',
      'write_code_file',
      'smart_replace',
      'move_code_file',
      'delete_code_file',
      'create_patch',
      'mark_brief_implemented',
    ]);
    const [prefix, suffix] = SNIPPET_TOOLING.split(/\{[^}]+\}/);
    // Every tool of the server stands in the template, and every role mounts a subset of it.
    expect(new Set(IMPLEMENTATION_ROLES.flatMap((r) => IMPLEMENTATION_TOOLS_BY_ROLE[r]))).toEqual(new Set(TEMPLATE_TOOLS));
    for (const role of IMPLEMENTATION_ROLES) {
      const mounted = IMPLEMENTATION_TOOLS_BY_ROLE[role];
      // A subset of the template's list, in its order.
      expect(mounted.every((t) => TEMPLATE_TOOLS.includes(t)), role).toBe(true);
      expect([...mounted].sort((a, b) => TEMPLATE_TOOLS.indexOf(a) - TEMPLATE_TOOLS.indexOf(b)), role).toEqual([...mounted]);
      const prompt = buildSystemPrompt(roleInput(role));
      const tooling = /^<tooling>\n[\s\S]*?\n<\/tooling>$/m.exec(prompt)?.[0] ?? '';
      expect(tooling.split('\n'), role).toContain(`${prefix}${mounted.join(', ')}${suffix}`);
    }
  });

  it('[section:217rn60s] the line is emitted only while implementation-tools is registered in the turn', () => {
    const without = buildSystemPrompt(roleInput('builder', { mcpInventory: [BASE_SET] }));
    expect(without).not.toContain(`<mcp name="${IMPLEMENTATION_TOOLS_SERVER}"`);
    const withIt = buildSystemPrompt(roleInput('verifier'));
    expect(withIt).toContain(`<mcp name="${IMPLEMENTATION_TOOLS_SERVER}">${IMPLEMENTATION_TOOLS_BY_ROLE.verifier.join(', ')}</mcp>`);
  });

  it('[section:8042q158] the own composition: the default minus identity, discovery, plan mode, the path scope and the filesystem-access block; the skill listing holds brief-implementation alone', () => {
    expect(CONTEXT_TYPE_REGISTRY.brief_implementation.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    expect(promptCompositionFor('brief_implementation')).toBe(BRIEF_IMPLEMENTATION_COMPOSITION);
    // The default's order, with five positions removed.
    const removed = ['claude4spec_identity', 'discovery_and_impact', 'claude4spec_plan_mode', 'agent_path_scope', 'agent_filesystem_access'];
    expect(BRIEF_IMPLEMENTATION_COMPOSITION.map((e) => e.block)).toEqual(DEFAULT_COMPOSITION.map((e) => e.block).filter((b) => !removed.includes(b)));
    for (const role of IMPLEMENTATION_ROLES) {
      // Not by the capability read alone: even a turn saying nothing about `pages` gets neither block.
      for (const prompt of [buildSystemPrompt(roleInput(role)), buildSystemPrompt(roleInput(role, { pages: undefined }))]) {
        expect(prompt, role).not.toContain('<claude4spec_identity>');
        expect(prompt, role).not.toContain('<discovery_and_impact');
        // Plan mode requested, and still absent: the posture is `niedostępna`.
        expect(prompt, role).not.toContain('<claude4spec_plan_mode');
      }
      const prompt = buildSystemPrompt(roleInput(role));
      const skills = /^<available_skills>\n[\s\S]*?\n<\/available_skills>$/m.exec(prompt)?.[0] ?? '';
      expect(skills, role).toContain(`slug="${BRIEF_IMPLEMENTATION_SKILL_SLUG}"`);
      expect(skills, role).not.toContain('c4s-spec-reader');
      expect(topLevelTags(prompt)[0], role).toBe('interaction_context');
    }
    // No role's turn holds built-in tools, so neither block is there — whatever the turn hands the composer.
    for (const role of IMPLEMENTATION_ROLES) {
      for (const enabled of [true, false]) {
        const prompt = buildSystemPrompt(roleInput(role, { agentFilesystemAccess: { enabled } }));
        expect(prompt, role).not.toContain('<agent_path_scope');
        expect(prompt, role).not.toContain('<agent_filesystem_access');
      }
    }
    // The same inputs in a default-composition thread keep the identity and the whole skill listing.
    const chat = buildSystemPrompt(roleInput('verifier', { contextType: 'chat', interactionRules: '', pages: true }));
    expect(chat).toContain('<claude4spec_identity>');
    expect(chat).toContain('c4s-spec-reader');
    expect(chat).toContain('<agent_path_scope>');
    expect(chat).toContain('<agent_filesystem_access');
  });
});
