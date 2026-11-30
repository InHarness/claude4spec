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
import { IMPLEMENTATION_ROLES, type ImplementationPin, type ImplementationRole } from '../../../../shared/implementations.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION, BRIEF_IMPLEMENTATION_SKILL_SLUG } from './brief-implementation.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.103 — unit `role-context`: the `brief_implementation` value's own
 * composition (M65 `8042q158`), its rules body (`rcs4dsha`, from `mn0svltc`)
 * and its `<tooling>` line (`217rn60s`). The L16 section `2zbutmzh` (M65's
 * System Prompt Contribution, first posture) is these two contributions.
 * 2.1.106 (unit u9): the role-dependent write rule, the new tools in the line,
 * and no path scope or filesystem-access block for any role.
 */

/** `szablon-interaction-context-brief-implementation`, the record's `code` verbatim (2.1.109). */
const SNIPPET_RULES = "You are the {role} of ONE step of a brief implementation run by c4s. The implementation loop, not you, decides what happens next, writes the implementation file and commits.\n\nYour step:\n  - Start with load_skill_file(\"brief-implementation\", \"modes/{role}.md\") and follow it.\n  - Read what your step is about with the implementation-tools listed in <tooling>; you never pass paths or ids, the pin of this thread decides them.\n  - Read the specification only where your unit's `read` points.\n  - {role_check_rule, by the role of the pin: builder → \"Findings from: check are the output of a check command for you to fix, also when the error was already there at the base.\"; verifier → \"A fix of a check error outside the unit's goal is not a deviation from the goal.\"; planner, reviewer → no line}\n\nYour result:\n  - End the turn by calling submit_result exactly once with your role's result. A result that fails validation is fixed and submitted again in this same turn.\n  - A turn without an accepted submit_result is a failed step.\n\nTurn invariant:\n  - You never commit, amend, reset, checkout or stash, and never edit .claude4spec/implementations/.\n  - {role_write_rule, by the role of the pin: builder → \"Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need.\"; planner, verifier, reviewer → \"You change no file.\"}\n  - Leave the working tree as it is when you finish; never revert changes you did not make.";

/** `szablon-tooling-implementation-tools`, the record's `code` verbatim (2.1.106). */
const SNIPPET_TOOLING = "  <mcp name=\"implementation-tools\">{tool names the role mounts, from: get_my_unit, get_dependencies, get_implementation_overview, get_unit_diff, get_brief, validate_plan, submit_result, write_code_file, smart_replace, move_code_file, delete_code_file}</mcp>";

/** The slot of the role write rule in the snippet, and its two variants, verbatim. */
const WRITE_RULE_SLOT = /\{role_write_rule, by the role of the pin: [^\n]*\}/.exec(SNIPPET_RULES)![0];
const BUILDER_RULE = /builder → "([^"]+)"/.exec(WRITE_RULE_SLOT)![1]!;
const OTHER_ROLES_RULE = /planner, verifier, reviewer → "([^"]+)"/.exec(WRITE_RULE_SLOT)![1]!;

/** The slot of the role check rule (2.1.109) and its variants, verbatim; planner and reviewer have no line. */
const CHECK_RULE_SLOT = /\{role_check_rule, by the role of the pin: [^\n]*\}/.exec(SNIPPET_RULES)![0];
const BUILDER_CHECK_RULE = /builder → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;
const VERIFIER_CHECK_RULE = /verifier → "([^"]+)"/.exec(CHECK_RULE_SLOT)![1]!;

/** The snippet filled for one role, the way the spec reads it. */
function fillSnippet(role: ImplementationRole): string {
  const writeRule = role === 'builder' ? BUILDER_RULE : OTHER_ROLES_RULE;
  const checkRule = role === 'builder' ? BUILDER_CHECK_RULE : role === 'verifier' ? VERIFIER_CHECK_RULE : null;
  const withCheck = checkRule === null ? SNIPPET_RULES.replace(`  - ${CHECK_RULE_SLOT}\n`, '') : SNIPPET_RULES.replace(CHECK_RULE_SLOT, checkRule);
  return withCheck.replaceAll(WRITE_RULE_SLOT, writeRule).replaceAll('{role}', role);
}

/** The tool list the template draws from, in its order. */
const TEMPLATE_TOOLS = /\{tool names the role mounts, from: ([^}]+)\}/.exec(SNIPPET_TOOLING)![1]!.split(', ');

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

const pinOf = (role: ImplementationRole): ImplementationPin => ({
  implementationPath: 'v1-to-v2.json',
  role,
  ...(role === 'planner' ? {} : { unitId: 'u1' }),
});

function implementationToolsEntry(role: ImplementationRole) {
  const server = buildImplementationToolsServer({
    threadId: 't1',
    pin: pinOf(role),
    codeRoot: '/w/shop-backend',
    implementations: { rootId: 'implementations', dir: '/w/shop-backend/.claude4spec/implementations' },
    projectId: 'p1',
    sources: { readBrief: async () => ({ body: '' }), planReads: () => ({}) as never },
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
    implementationPin: pin,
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
      'Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need.',
    );
    expect(OTHER_ROLES_RULE).toBe('You change no file.');
    for (const role of IMPLEMENTATION_ROLES) {
      const variant = role === 'builder' ? BUILDER_RULE : OTHER_ROLES_RULE;
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role], role).toBe(variant);
      const filled = fillSnippet(role);
      expect(briefImplementationRules(role), role).toBe(filled);
      const prompt = buildSystemPrompt(roleInput(role));
      expect(prompt.startsWith(`<interaction_context type="brief_implementation">\n${filled}\n</interaction_context>`), role).toBe(true);
    }
  });

  it('[section:rcs4dsha] the body is emitted in a turn of a pinned thread: {role} and the variant of the role write rule — the builder\'s or the other roles\' — come from the pin\'s role', () => {
    const builder = buildSystemPrompt(roleInput('builder'));
    expect(builder).toContain('You are the builder of ONE step of a brief implementation run by c4s.');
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

  it('[section:mn0svltc] the role check rule (2.1.109): the builder fixes findings from: check, also from the base; the verifier does not count such a fix as a deviation; planner and reviewer have no line', () => {
    expect(BUILDER_CHECK_RULE).toBe(
      'Findings from: check are the output of a check command for you to fix, also when the error was already there at the base.',
    );
    expect(VERIFIER_CHECK_RULE).toBe("A fix of a check error outside the unit's goal is not a deviation from the goal.");
    expect(BRIEF_IMPLEMENTATION_ROLE_CHECK_RULES).toEqual({
      planner: null,
      builder: BUILDER_CHECK_RULE,
      verifier: VERIFIER_CHECK_RULE,
      reviewer: null,
    });
    expect(briefImplementationRules('builder')).toContain(`  - ${BUILDER_CHECK_RULE}\n`);
    expect(briefImplementationRules('verifier')).toContain(`  - ${VERIFIER_CHECK_RULE}\n`);
    for (const role of ['planner', 'reviewer'] as const) {
      const rules = briefImplementationRules(role);
      expect(rules, role).not.toContain(BUILDER_CHECK_RULE);
      expect(rules, role).not.toContain(VERIFIER_CHECK_RULE);
      expect(rules, role).not.toContain('role_check_rule');
      // The line is gone whole: `Your step:` ends with the `read` line.
      expect(rules, role).toContain("  - Read the specification only where your unit's `read` points.\n\nYour result:");
    }
  });

  it('[section:mn0svltc] the role rules: only the builder changes code, with the server\'s code-write tools; every other role changes no file; no role commits or touches the implementation file', () => {
    for (const tool of ['smart_replace', 'write_code_file', 'move_code_file', 'delete_code_file']) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.builder).toContain(tool);
    }
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role], role).toBe('You change no file.');
    }
    for (const role of IMPLEMENTATION_ROLES) {
      const rules = briefImplementationRules(role);
      expect(rules, role).toContain('You never commit, amend, reset, checkout or stash, and never edit .claude4spec/implementations/.');
      expect(rules, role).toContain('Leave the working tree as it is when you finish; never revert changes you did not make.');
      expect(rules, role).toContain('End the turn by calling submit_result exactly once');
    }
  });

  it('[entity:szablon-tooling-implementation-tools] the implementation-tools line of <tooling> names the tools the pin\'s role mounts, in the template\'s order', () => {
    expect(TEMPLATE_TOOLS).toEqual([
      'get_my_unit',
      'get_dependencies',
      'get_implementation_overview',
      'get_unit_diff',
      'get_brief',
      'validate_plan',
      'submit_result',
      'write_code_file',
      'smart_replace',
      'move_code_file',
      'delete_code_file',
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
    const chat = buildSystemPrompt(roleInput('verifier', { contextType: 'chat', interactionRules: '', pages: true, implementationPin: null }));
    expect(chat).toContain('<claude4spec_identity>');
    expect(chat).toContain('c4s-spec-reader');
    expect(chat).toContain('<agent_path_scope>');
    expect(chat).toContain('<agent_filesystem_access');
  });
});
