import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, promptCompositionFor, type SystemPromptInput } from '../../chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../context-types/registry.js';
import {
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
 */

/** `szablon-interaction-context-brief-implementation`, the record's `code` verbatim. */
const SNIPPET_RULES = "You are the {role} of ONE step of a brief implementation run by c4s. The implementation loop, not you, decides what happens next, writes the implementation file and commits.\n\nYour step:\n  - Start with load_skill_file(\"brief-implementation\", \"modes/{role}.md\") and follow it.\n  - Read what your step is about with the implementation-tools listed in <tooling>; you never pass paths or ids, the pin of this thread decides them.\n  - Read the specification only where your unit's `read` points.\n\nYour result:\n  - End the turn by calling submit_result exactly once with your role's result. A result that fails validation is fixed and submitted again in this same turn.\n  - A turn without an accepted submit_result is a failed step.\n\nTurn invariant:\n  - You never commit, amend, reset, checkout or stash, and never edit .claude4spec/implementations/.\n  - {role_write_rule}\n  - Leave the working tree as it is when you finish; never revert changes you did not make.";

/** `szablon-tooling-implementation-tools`, the record's `code` verbatim. */
const SNIPPET_TOOLING = "  <mcp name=\"implementation-tools\">{tool names the role mounts, from: get_my_unit, get_dependencies, get_implementation_overview, get_unit_diff, get_brief, validate_plan, submit_result}</mcp>";

/** The tool list the template draws from, in its order. */
const TEMPLATE_TOOLS = /\{tool names the role mounts, from: ([^}]+)\}/.exec(SNIPPET_TOOLING)![1]!.split(', ');

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

const pinOf = (role: ImplementationRole): ImplementationPin => ({
  implementationPath: '.claude4spec/implementations/v1-to-v2.json',
  role,
  ...(role === 'planner' ? {} : { unitId: 'u1' }),
});

function implementationToolsEntry(role: ImplementationRole) {
  const server = buildImplementationToolsServer({
    threadId: 't1',
    pin: pinOf(role),
    codeRoot: '/w/shop-backend',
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
    for (const role of IMPLEMENTATION_ROLES) {
      const filled = SNIPPET_RULES.replaceAll('{role_write_rule}', BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role]).replaceAll('{role}', role);
      expect(briefImplementationRules(role), role).toBe(filled);
      const prompt = buildSystemPrompt(roleInput(role));
      expect(prompt.startsWith(`<interaction_context type="brief_implementation">\n${filled}\n</interaction_context>`), role).toBe(true);
    }
  });

  it('[section:rcs4dsha] the body is emitted in a turn of a pinned thread: {role} and the role write rule come from the pin', () => {
    const builder = buildSystemPrompt(roleInput('builder'));
    expect(builder).toContain('You are the builder of ONE step of a brief implementation run by c4s.');
    expect(builder).toContain('load_skill_file("brief-implementation", "modes/builder.md")');
    expect(builder).toContain(`  - ${BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.builder}\n`);
    expect(builder).not.toMatch(/\{role(_write_rule)?\}/);
    // Without a pin nothing is filled: the template stays as the row serves it.
    expect(interactionRulesForTurn('brief_implementation', null)).toBe(SNIPPET_RULES);
    // Another value's rules do not depend on a pin.
    expect(interactionRulesForTurn('code_reader', pinOf('builder'))).toBe(INTERACTION_RULES.code_reader);
  });

  it('[section:mn0svltc] the role rules: only the builder changes code; every other role writes nothing; no role commits or touches the implementation file', () => {
    expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.builder).toContain('You change the code of your portion only');
    expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES.builder).toContain('in a fix round, the code of the whole unit, by the open findings');
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      expect(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role], role).toMatch(/^You write nothing: no file, no code, no git state\./);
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
    ]);
    const [prefix, suffix] = SNIPPET_TOOLING.split(/\{[^}]+\}/);
    // STUB (.c4s-impl/stubs.json, dependent u5-code-write-tools, provider
    // u9-builder-role-posture, closes in wave 4): the 2.1.103 template does not
    // list the builder's write tools yet (u5's three, u7's smart_replace); u9
    // updates the template record and removes this exclusion.
    const NOT_YET_IN_TEMPLATE = ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file'];
    for (const role of IMPLEMENTATION_ROLES) {
      const mounted = IMPLEMENTATION_TOOLS_BY_ROLE[role];
      const templated = mounted.filter((t) => !NOT_YET_IN_TEMPLATE.includes(t));
      // A subset of the template's list, in its order.
      expect(templated.every((t) => TEMPLATE_TOOLS.includes(t)), role).toBe(true);
      expect([...templated].sort((a, b) => TEMPLATE_TOOLS.indexOf(a) - TEMPLATE_TOOLS.indexOf(b)), role).toEqual([...templated]);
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

  it('[section:8042q158] the own composition: the default minus identity, discovery and plan mode; the skill listing holds brief-implementation alone; the path scope only for the builder', () => {
    expect(CONTEXT_TYPE_REGISTRY.brief_implementation.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    expect(promptCompositionFor('brief_implementation')).toBe(BRIEF_IMPLEMENTATION_COMPOSITION);
    // The default's order, with three positions removed.
    expect(BRIEF_IMPLEMENTATION_COMPOSITION.map((e) => e.block)).toEqual(
      DEFAULT_COMPOSITION.map((e) => e.block).filter((b) => !['claude4spec_identity', 'discovery_and_impact', 'claude4spec_plan_mode'].includes(b)),
    );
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
    const builder = buildSystemPrompt(roleInput('builder'));
    expect(builder).toContain('<agent_path_scope>');
    expect(builder).toContain('ALLOWED (you may read/write here): /w/shop-backend');
    expect(builder).toContain('/w/shop-backend/.claude4spec');
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      expect(buildSystemPrompt(roleInput(role)), role).not.toContain('<agent_path_scope');
    }
    // The same inputs in a default-composition thread keep the identity and the whole skill listing.
    const chat = buildSystemPrompt(roleInput('verifier', { contextType: 'chat', interactionRules: '', pages: true, implementationPin: null }));
    expect(chat).toContain('<claude4spec_identity>');
    expect(chat).toContain('c4s-spec-reader');
    expect(chat).toContain('<agent_path_scope>');
  });
});
