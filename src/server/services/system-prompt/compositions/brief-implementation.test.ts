import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, promptCompositionFor, type SystemPromptInput } from '../../chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../context-types/registry.js';
import { BRIEF_IMPLEMENTATION_RULES_TEMPLATE, INTERACTION_RULES, interactionRulesForTurn } from '../../interaction-rules.js';
import { buildImplementationToolsServer, IMPLEMENTATION_TOOLS, IMPLEMENTATION_TOOLS_SERVER } from '../../../mcp/implementation-tools.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { IMPLEMENTATION_ROLES, type ImplementationRole } from '../../../../shared/implementations.js';
import type { WorkflowStepPin } from '../../../../shared/workflow-runs.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION } from './brief-implementation.js';
import { DEFAULT_COMPOSITION } from './default.js';
import { projectTypePromptBody } from '../blocks/m57-project-types.js';

/**
 * 2.1.122 — the `brief_implementation` value's prompt (M65 `2zbutmzh`: the L16
 * contribution `rcs4dsha` + `217rn60s`; the own composition `8042q158`):
 *
 *  - the body of `<interaction_context type="brief_implementation">` is the
 *    rules of the TYPE, one variant for every node — nothing is filled from the
 *    thread's pin (the 2.1.106–2.1.121 role template is gone);
 *  - the `implementation-tools` line of `<tooling>` is a constant list: the
 *    server's whole set, the same in every thread of the value;
 *  - the composition attaches no skill (`<available_skills>` is absent).
 *
 * The server carries the command tools (`list_commands`, `run_command`,
 * 2.2.47: `get_command_output`), so the
 * rules' write line and the tooling line are the snippets verbatim.
 */

/** `szablon-interaction-context-brief-implementation` (2.2.26: "In this turn you act as…", roots in `<project_roots>`), verbatim. */
const SNIPPET_RULES =
  "In this turn you act as one node of a brief-implementation workflow run by c4s: a context agent the workflow engine opened. The engine, not you, decides what happens next, writes the run file and commits.\n\nYour node:\n  - Your first message says what this node does; follow it.\n  - Read the specification only in released versions, and only where your first message points; never read its current state.\n  - When you cannot do what your first message asks, ask your question instead of submitting a result.\n\nYour result:\n  - End the turn by calling submit_result exactly once, in the shape your first message gives. A result that fails validation is fixed and submitted again in this same turn.\n  - A turn without an accepted submit_result is a failed node.\n\nTurn invariant:\n  - Change code only with the code-write tools listed in <tooling>; you have no shell, and you run only the project's commands, with run_command. Read a refusal before retrying: it carries what you need.\n  - Code roots and their directories are listed in <project_roots>. Every code operation on a file, read or write, needs its rootId and a path relative to that root. A file moves only within its own root.\n  - You never commit, amend, reset, checkout or stash, and never edit .claude4spec/workflow-runs/.\n  - Leave the working tree as it is when you finish; never revert changes you did not make.";

/** `szablon-tooling-implementation-tools` (2.2.47: `get_command_output` next to the command tools), verbatim. */
const SNIPPET_TOOLING =
  '  <mcp name="implementation-tools">get_dependencies, write_code_file, smart_replace, move_code_file, delete_code_file, list_commands, run_command, get_command_output, create_patch, mark_brief_implemented</mcp>';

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
    sources: {},
  });
  return { name: IMPLEMENTATION_TOOLS_SERVER, tools: server.tools.map((t) => t.name) };
}

const BASE_SET = { name: 'skill-tools', tools: ['load_skill_file'] };

/** A node's turn as the handler hands it to the composer (`agent-turn.ts`). */
function nodeInput(role: ImplementationRole, overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  return {
    host: emptyHost,
    projectName: 'shop-backend',
    cwd: '/w/shop-backend',
    roots: [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as unknown as SystemPromptInput['roots'],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'brief_implementation',
    interactionRules: interactionRulesForTurn('brief_implementation'),
    pages: false,
    entities: false,
    projectType: 'spec',
    mcpInventory: [BASE_SET, implementationToolsEntry(role)],
    availableSkills: [
      { slug: 'brief-implementation', description: 'Role instructions.', origin: 'host' },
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

describe('the brief_implementation prompt (M65 2zbutmzh: rcs4dsha, 217rn60s; 8042q158; 2.1.122)', () => {
  it('[entity:szablon-interaction-context-brief-implementation] [section:rcs4dsha] the rules of the type are the snippet verbatim, served by the row, one body for every node', () => {
    expect(BRIEF_IMPLEMENTATION_RULES_TEMPLATE).toBe(SNIPPET_RULES);
    expect(INTERACTION_RULES.brief_implementation).toBe(SNIPPET_RULES);
    expect(CONTEXT_TYPE_REGISTRY.brief_implementation.interactionRules).toBe(SNIPPET_RULES);
    expect(interactionRulesForTurn('brief_implementation')).toBe(SNIPPET_RULES);
    // No variant by node: nothing to fill, every node's prompt carries the same block, right behind <project>.
    expect(SNIPPET_RULES).not.toMatch(/\{role/);
    for (const role of IMPLEMENTATION_ROLES) {
      const prompt = buildSystemPrompt(nodeInput(role));
      const afterProject = prompt.indexOf('</project>\n\n') + '</project>\n\n'.length;
      expect(prompt.slice(afterProject).startsWith(`<interaction_context type="brief_implementation">\n${SNIPPET_RULES}\n</interaction_context>`), role).toBe(true);
    }
    // Another value's rules stay its own.
    expect(interactionRulesForTurn('code_reader')).toBe(INTERACTION_RULES.code_reader);
  });

  it('[section:mn0svltc] the rules of the type: the first message says what the node does; the result is submitted once; code changes only with the code-write tools; no commit, no run file, the tree left as it is', () => {
    expect(SNIPPET_RULES).toContain("  - Your first message says what this node does; follow it.\n");
    expect(SNIPPET_RULES).toContain('  - When you cannot do what your first message asks, ask your question instead of submitting a result.\n');
    expect(SNIPPET_RULES).toContain('End the turn by calling submit_result exactly once, in the shape your first message gives.');
    expect(SNIPPET_RULES).toContain('Change code only with the code-write tools listed in <tooling>');
    expect(SNIPPET_RULES).toContain('Every code operation on a file, read or write, needs its rootId and a path relative to that root.');
    expect(SNIPPET_RULES).toContain('You never commit, amend, reset, checkout or stash, and never edit .claude4spec/workflow-runs/.');
    expect(SNIPPET_RULES).toContain('Leave the working tree as it is when you finish; never revert changes you did not make.');
    // Nothing of the former role template: no skill, no mode file, no role rule.
    expect(SNIPPET_RULES).not.toContain('load_skill_file');
    expect(SNIPPET_RULES).not.toContain('modes/');
    expect(SNIPPET_RULES).not.toContain('step pin');
  });

  it('[entity:szablon-tooling-implementation-tools] [section:217rn60s] the implementation-tools line of <tooling> is a constant list: the whole set, the same for every node', () => {
    const listed = /<mcp name="implementation-tools">([^<]+)<\/mcp>/.exec(SNIPPET_TOOLING)![1]!.split(', ');
    expect([...IMPLEMENTATION_TOOLS]).toEqual(listed);
    for (const role of IMPLEMENTATION_ROLES) {
      const prompt = buildSystemPrompt(nodeInput(role));
      const tooling = /^<tooling>\n[\s\S]*?\n<\/tooling>$/m.exec(prompt)?.[0] ?? '';
      expect(tooling.split('\n'), role).toContain(SNIPPET_TOOLING);
    }
  });

  it('[section:217rn60s] the line is emitted only while implementation-tools is registered in the turn', () => {
    const without = buildSystemPrompt(nodeInput('builder', { mcpInventory: [BASE_SET] }));
    expect(without).not.toContain(`<mcp name="${IMPLEMENTATION_TOOLS_SERVER}"`);
    const withIt = buildSystemPrompt(nodeInput('verifier'));
    expect(withIt).toContain(SNIPPET_TOOLING);
  });

  it('[section:8042q158] the own composition: the default minus discovery, plan mode, the skill listing, the path scope and the filesystem-access block — no skill is attached', () => {
    expect(CONTEXT_TYPE_REGISTRY.brief_implementation.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    expect(promptCompositionFor('brief_implementation')).toBe(BRIEF_IMPLEMENTATION_COMPOSITION);
    // The default's order, with five positions removed (2.2.26: `claude4spec_identity` is in no composition).
    const removed = [
      'discovery_and_impact',
      'claude4spec_plan_mode',
      'available_skills',
      'agent_path_scope',
      'agent_filesystem_access',
    ];
    expect(BRIEF_IMPLEMENTATION_COMPOSITION.map((e) => e.block)).toEqual(DEFAULT_COMPOSITION.map((e) => e.block).filter((b) => !removed.includes(b)));
    for (const role of IMPLEMENTATION_ROLES) {
      // Not by the capability read alone: even a turn saying nothing about `pages` gets neither block.
      for (const prompt of [buildSystemPrompt(nodeInput(role)), buildSystemPrompt(nodeInput(role, { pages: undefined }))]) {
        expect(prompt, role).not.toContain('<discovery_and_impact');
        // Plan mode requested, and still absent: the posture is `niedostępna`.
        expect(prompt, role).not.toContain('<claude4spec_plan_mode');
      }
      // Skills handed to the composer, and still no listing: the value has no skill.
      const prompt = buildSystemPrompt(nodeInput(role));
      expect(prompt, role).not.toContain('<available_skills');
      expect(prompt, role).not.toContain('brief-implementation"');
      expect(prompt, role).not.toContain('c4s-spec-reader');
      expect(topLevelTags(prompt).slice(0, 3), role).toEqual(['project', 'interaction_context', 'project_roots']);
    }
    // No turn of this value holds built-in tools, so neither block is there — whatever the turn hands the composer.
    for (const role of IMPLEMENTATION_ROLES) {
      for (const enabled of [true, false]) {
        const prompt = buildSystemPrompt(nodeInput(role, { agentFilesystemAccess: { enabled } }));
        expect(prompt, role).not.toContain('<agent_path_scope');
        expect(prompt, role).not.toContain('<agent_filesystem_access');
      }
    }
    // The same inputs in a default-composition thread keep the project block and the whole skill listing.
    const chat = buildSystemPrompt(nodeInput('verifier', { contextType: 'chat', interactionRules: '', pages: true }));
    expect(chat).toContain('<project ');
    expect(chat).toContain('<available_skills');
    expect(chat).toContain('c4s-spec-reader');
    expect(chat).toContain('<agent_path_scope>');
    expect(chat).toContain('<agent_filesystem_access');
  });

  it('[ac:ac-prompt-watku-brief-implementation-zaw] [section:8042q158] the prompt opens with <project> carrying the type description, then the mode, then <project_roots> narrowed to `sources`', () => {
    expect(BRIEF_IMPLEMENTATION_COMPOSITION.slice(0, 3).map((e) => e.block)).toEqual(['project', 'interaction_context', 'project_roots']);
    expect(BRIEF_IMPLEMENTATION_COMPOSITION[2]?.options).toEqual({ kind: 'sources' });
    const description = projectTypePromptBody('codebase');
    expect(description).not.toBeNull();
    for (const role of IMPLEMENTATION_ROLES) {
      const prompt = buildSystemPrompt(
        nodeInput(role, {
          projectType: 'codebase',
          roots: [
            { id: 'pages', name: 'pages', dir: 'pages', builtin: true, kind: 'pages' },
            { id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' },
          ] as unknown as SystemPromptInput['roots'],
        }),
      );
      expect(prompt.startsWith(`<project name="shop-backend" cwd="/w/shop-backend" type="codebase">\n${description}\n</project>`), role).toBe(true);
      expect(topLevelTags(prompt).slice(0, 3), role).toEqual(['project', 'interaction_context', 'project_roots']);
      const roots = /^<project_roots[\s\S]*?^<\/project_roots>$/m.exec(prompt)?.[0] ?? '';
      expect(roots, role).toContain('<root id="self" kind="sources"');
      expect(roots, role).not.toContain('id="pages"');
    }
  });
});
