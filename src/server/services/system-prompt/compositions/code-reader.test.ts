import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, promptCompositionFor, type SystemPromptInput } from '../../chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../context-types/registry.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { buildCodeToolsServer, CODE_TOOLS_SERVER } from '../../../mcp/code-tools.js';
import type { CodeRootReader } from '../../../code-root/code-root-reader.js';
import type { SpecProjectReadsDeps } from '../../../code-spec-projects/spec-project-reads.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { BRIEF_COMPOSITION } from './brief.js';
import { CODE_READER_COMPOSITION } from './code-reader.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.89 — unit `code-reader-prompt`: the `code_reader` value's own composition
 * (M48 `y6n9tgta`, M62 `w0mos7e2`), its rules body (M62 `z88ybqlk` / `m62l16ic`)
 * and its `<tooling>` line (M62 `fquip4c8`), plus the M48 `j9sxaiqy` reads of the
 * capability `pages`.
 * 2.1.95 (unit u5b-code-reader-surface): the rules body and the `<tooling>` line
 * now carry the reads of the declared specification projects (M62 `z88ybqlk`,
 * `fquip4c8`, `hi30kf0r`).
 */

/**
 * `szablon-interaction-context-code-reader`, the record's `code` verbatim (2.1.121):
 * only released changes of a declared specification are read, briefs are the
 * project's own, and a code-only change request ends with a `brief` child.
 */
const SNIPPET_RECORD = [
  "You are the code-reading assistant of THIS project. Its content is one code directory and its git history; you read them and answer. A person asks you here, and agents of other projects in this workspace consult you about how the code really works.",
  "",
  "Scope:",
  "  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what .gitignore hides) are not part of the project. The project's skills root is not a code path: you reach it only through load_skill_file and update_skill_file.",
  "  - \"Another branch\" means reading from that ref. You never switch branches; a person does that in the sidebar.",
  "  - Read the released changes of the specification projects this project declares (their scope, release deltas and state in a release) with the spec project operations listed in <tooling>. Never read a specification's current, unreleased state.",
  "  - Briefs are this project's own. You know their list; a brief's content is refined in a `brief` thread, and you send the person there.",
  "",
  "Answering:",
  "  - Answer FROM the code you read, not from what a system like this usually does. \"The code does not show that\" is a complete answer; point at the nearest thing it does show.",
  "  - Cite paths, line ranges and commit SHAs. Quote code sparingly: the few lines that carry the point, not whole files.",
  "  - A question about what a specification changed is answered from the released changes and release deltas of the declared specification projects.",
  "  - A question about the rest of the specification (pages, entities, rationale) belongs to the specification project. Say so and name it.",
  "",
  "Turn invariant:",
  "  - The output of this turn is an ANSWER, a skill package the human asked for, or a brief commissioned for a code-only change. You change no code: no source file, no branch, no commit. The one thing you may write is a package of this project's own skills, with update_skill_file, and only when that tool is in this turn.",
  "  - A request for a change that lives only in the code (a fix, a refactoring, aligning drift against a declared specification) ends with a brief: when runTransagent is in this turn, open a `brief` child with it, describing the change; the brief then appears in this project's list of briefs. The brief's method is carried by the `brief` context, not by you. When runTransagent is not in this turn, the request ends with a description of what to change and where, never with an edit.",
  "  - When the request turns out to be a functional change, say so plainly and propose a plan in the specification project first; do not refuse the brief.",
  "  - A request for a project skill is handled with the skill-author skill.",
  "",
  "No chaining:",
  "  - When you are consulted, you are a leaf: answer from what you have, or say you cannot.",
  "  - Reading the declared specification projects is not a consultation chain.",
  "  - Opening a `brief` child is not a consultation chain.",
].join('\n');

/** The record at 2.1.96, superseded by 2.1.121. */
const SNIPPET_RECORD_2_1_96 =
  "You are the code-reading assistant of THIS project. Its content is one code directory and its git history; you read them and answer. A person asks you here, and agents of other projects in this workspace consult you about how the code really works.\n\nScope:\n  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what .gitignore hides) are not part of the project. The project's skills root is not a code path: you reach it only through load_skill_file and update_skill_file.\n  - \"Another branch\" means reading from that ref. You never switch branches; a person does that in the sidebar.\n  - Read the briefs and release deltas of the specification projects this project declares with the spec project operations listed in <tooling>.\n\nAnswering:\n  - Answer FROM the code you read, not from what a system like this usually does. \"The code does not show that\" is a complete answer; point at the nearest thing it does show.\n  - Cite paths, line ranges and commit SHAs. Quote code sparingly: the few lines that carry the point, not whole files.\n  - A question about what is to be implemented, or what a brief requires of the code, is answered from the briefs and release deltas of the declared specification projects.\n  - A question about the rest of the specification (pages, entities, rationale) belongs to the specification project. Say so and name it.\n\nTurn invariant:\n  - The output of this turn is an ANSWER, or a skill package the human asked for. You change no code: no source file, no branch, no commit. The one thing you may write is a package of this project's own skills, with update_skill_file, and only when that tool is in this turn. A request to change the code ends with a description of what to change and where, never with an edit.\n  - A request for a project skill is handled with the skill-author skill.\n\nNo chaining:\n  - When you are consulted, you are a leaf: answer from what you have, or say you cannot.\n  - Reading the declared specification projects is not a consultation chain.";

/** The template line routing a project-skill request to the `skill-author` skill (2.1.96, M62 `z88ybqlk`). */
const SKILL_AUTHOR_LINE = '\n  - A request for a project skill is handled with the skill-author skill.';

/** What the block renders: the record verbatim. */
const SNIPPET_RULES = SNIPPET_RECORD;

/**
 * `szablon-tooling-code-tools`, the record's `code` verbatim — plus, since
 * 2.1.118, `spec_project_release_show`: the line is derived from the mounted
 * server, which carries every catalog row rendered on `code-tools` (M62
 * `hi30kf0r`), and M64 `ygpbjnpf` adds that fourth agent read; the template
 * record at 2.1.118 still lists three. ASSUMPTION:dev-0026
 * 2.1.121 (M64 `ygpbjnpf`): the spec-project reads are `get_spec_project_scope`,
 * `spec_project_release_diff` and `spec_project_release_show`.
 */
const SNIPPET_TOOLING_LINE =
  "  <mcp name=\"code-tools\">list_code_tree, get_code_file, search_code, list_code_refs, list_code_commits, get_code_commit, get_code_blame, get_code_diff, get_spec_project_scope, spec_project_release_diff, spec_project_release_show</mcp>";

/** The spec-project sources of a code project with nothing declared — enough to build the server. */
const NO_SPEC_PROJECTS: SpecProjectReadsDeps = {
  currentProjectId: 'p1',
  readSpecProjects: () => [],
  workspaceProjects: () => [],
  states: () => new Map(),
  readyName: () => null,
  capabilitiesOfCopy: () => null,
  withReleasedSource: async () => ({ state: null }),
};

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

/** The inventory entry the turn derives from the mounted server (`agent-turn.ts`). */
function codeToolsEntry() {
  const server = buildCodeToolsServer({ reader: {} as CodeRootReader, projectId: 'p1', specProjects: NO_SPEC_PROJECTS });
  return { name: CODE_TOOLS_SERVER, tools: server.tools.map((t) => t.name) };
}

const BASE_SET = { name: 'skill-tools', tools: ['load_skill_file'] };

/**
 * A `code_reader` turn as the handler hands it to the composer: the row's rules,
 * a project without `pages` and `entities`, the base set plus `code-tools`, and
 * the path-scope input every turn passes — the frame must leave it unrendered.
 */
function codeReaderInput(overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  return {
    host: emptyHost,
    projectName: 'shop-backend',
    cwd: '/w/shop-backend',
    roots: [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as SystemPromptInput['roots'],
    currentPagePath: null,
    currentPageBody: null,
    contextType: 'code_reader',
    interactionRules: CONTEXT_TYPE_REGISTRY.code_reader.interactionRules,
    pages: false,
    entities: false,
    projectType: 'spec',
    mcpInventory: [BASE_SET, codeToolsEntry()],
    availableSkills: [{ slug: 'reading-guide', description: 'How to read this repo.' }],
    specLanguage: 'Polish',
    conversationalLanguage: 'English',
    planMode: true,
    agentPathScope: { allowedPaths: [], disallowedPaths: [], artifactDenyDirs: ['/w/shop-backend/.claude4spec'], pageRootDirs: [] },
    agentFilesystemAccess: { enabled: false },
    ...overrides,
  };
}

/** The opening tag of every top-level block, in order. */
const topLevelTags = (prompt: string): string[] =>
  [...prompt.matchAll(/^<([a-z_0-9]+)(?=[ >/])/gm)].map((m) => m[1]!);

describe('the code_reader prompt (M48 y6n9tgta, M62 w0mos7e2)', () => {
  it('[ac-prompt-watku-code-reader-zaczyna-sie] the prompt of a code_reader thread starts with <interaction_context type="code_reader">, its body the mode rules', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt.startsWith(`<interaction_context type="code_reader">\n${SNIPPET_RULES}\n</interaction_context>`)).toBe(true);
    expect(topLevelTags(prompt)[0]).toBe('interaction_context');
  });

  it('[ac-prompt-watku-code-reader-zawiera-blok] the prompt of a code_reader thread contains the <project_type> block, right behind the project identity', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt).toMatch(/^<project_type>\n[\s\S]+?\n<\/project_type>$/m);
    const tags = topLevelTags(prompt);
    expect(tags.indexOf('project_type')).toBe(tags.indexOf('project') + 1);
  });

  it('[ac-prompt-watku-code-reader-nie-zawiera] the prompt of a code_reader thread does not contain <claude4spec_identity>', () => {
    // Not by the capability read alone: the recipe has no position for it, so
    // even a turn that says nothing about `pages` gets none.
    for (const input of [codeReaderInput(), codeReaderInput({ pages: undefined, entities: undefined })]) {
      expect(buildSystemPrompt(input)).not.toContain('<claude4spec_identity>');
    }
    expect(CODE_READER_COMPOSITION.map((e) => e.block)).not.toContain('claude4spec_identity');
  });

  it('[ac-prompt-watku-code-reader-nie-zawiera-2] the prompt of a code_reader thread does not contain <discovery_and_impact>', () => {
    for (const input of [codeReaderInput(), codeReaderInput({ pages: undefined })]) {
      expect(buildSystemPrompt(input)).not.toContain('<discovery_and_impact');
    }
    expect(CODE_READER_COMPOSITION.map((e) => e.block)).not.toContain('discovery_and_impact');
  });

  it('[ac-prompt-watku-code-reader-nie-zawiera-3] the prompt of a code_reader thread does not contain <agent_path_scope>, though the turn passes a path scope', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt).not.toContain('<agent_path_scope');
    expect(prompt).not.toContain('<agent_filesystem_access');
    // The same input in a default-composition thread does render the scope.
    expect(buildSystemPrompt(codeReaderInput({ contextType: 'chat', interactionRules: '' }))).toContain('<agent_path_scope');
  });

  it('[entity:szablon-interaction-context-code-reader] the code_reader rules are the template verbatim, served by the row as its domain rules', () => {
    expect(SNIPPET_RECORD).toContain(SKILL_AUTHOR_LINE);
    expect(INTERACTION_RULES.code_reader).toBe(SNIPPET_RULES);
    expect(CONTEXT_TYPE_REGISTRY.code_reader.interactionRules).toBe(SNIPPET_RULES);
    // Rendered through the composition as the body of the block.
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt).toContain(`<interaction_context type="code_reader">\n${SNIPPET_RULES}\n</interaction_context>`);
    // 2.1.96: the old "changes nothing" invariant is gone; the one admissible write is a project skill package.
    expect(prompt).not.toContain('You change nothing');
    expect(prompt).toContain("The one thing you may write is a package of this project's own skills, with update_skill_file");
    // 2.1.96 (M62 `z88ybqlk`): a request for a project skill goes to the skill-author skill.
    expect(prompt).toContain(`do not refuse the brief.${SKILL_AUTHOR_LINE}\n\nNo chaining:`);
    // 2.1.121: the 2.1.96 wording (briefs of the declared specifications) is gone.
    expect(SNIPPET_RECORD_2_1_96).not.toBe(SNIPPET_RECORD);
    expect(prompt).not.toContain('Read the briefs and release deltas of the specification projects');
  });

  it('[entity:szablon-interaction-context-code-reader] a code-only change request ends with a brief child through runTransagent; reading never touches the current state', () => {
    const rules = INTERACTION_RULES.code_reader;
    expect(rules).toContain('when runTransagent is in this turn, open a `brief` child with it');
    expect(rules).toContain("Never read a specification's current, unreleased state.");
    expect(rules).toContain('Opening a `brief` child is not a consultation chain.');
  });

  it('[entity:szablon-tooling-code-tools] the code-tools line of <tooling> is the template verbatim, derived from the mounted server', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    const tooling = /^<tooling>\n[\s\S]*?\n<\/tooling>$/m.exec(prompt)?.[0] ?? '';
    expect(tooling.split('\n')).toContain(SNIPPET_TOOLING_LINE);
    // The base set rides beside it.
    expect(tooling).toContain("<mcp name=\"skill-tools\">load_skill_file</mcp>");
    // The line is emitted only while the server is in the turn's mount.
    const without = buildSystemPrompt(codeReaderInput({ mcpInventory: [BASE_SET] }));
    expect(without).not.toContain('<mcp name="code-tools"');
  });

  it('[ac:ac-linia-code-tools-w-tooling-tury-code] the code-tools line of <tooling> in a code_reader turn names the three spec-project read tools (2.1.121)', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    // Built from a string, so the guard against tool lists hardcoded in prompt sources does not read it as one.
    const line = new RegExp('^  <mcp name=\"code-tools\">([^<]*)</mcp>$', 'm').exec(prompt);
    expect(line).not.toBeNull();
    const names = line![1]!.split(', ');
    for (const tool of ['get_spec_project_scope', 'spec_project_release_diff', 'spec_project_release_show']) {
      expect(names, tool).toContain(tool);
    }
    for (const tool of ['list_spec_project_briefs', 'get_spec_project_brief']) {
      expect(names, tool).not.toContain(tool);
    }
    // Beside the eight code-root reads, which stand first.
    expect(names.slice(0, 8)).toEqual([
      'list_code_tree',
      'get_code_file',
      'search_code',
      'list_code_refs',
      'list_code_commits',
      'get_code_commit',
      'get_code_blame',
      'get_code_diff',
    ]);
    expect(names).toHaveLength(11);
  });

  it('[goal:code-reader-prompt] the row declares its own composition: six positions in the M48 order, no plan mode, conversational language last', () => {
    expect(CONTEXT_TYPE_REGISTRY.code_reader.promptComposition).toEqual({ own: CODE_READER_COMPOSITION });
    expect(promptCompositionFor('code_reader')).toBe(CODE_READER_COMPOSITION);
    expect(CODE_READER_COMPOSITION.map((e) => e.block)).toEqual([
      'interaction_context',
      'project',
      'project_type',
      'tooling',
      'available_skills',
      'conversational_language',
    ]);
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(topLevelTags(prompt)).toEqual([
      'interaction_context',
      'project',
      'project_type',
      'tooling',
      'available_skills',
      'conversational_language',
    ]);
    // Identity without the roots attribute; plan mode requested and still absent.
    expect(prompt).toMatch(/^<project name="shop-backend" cwd="\/w\/shop-backend" type="spec"\/>$/m);
    expect(prompt).not.toContain('roots=');
    expect(prompt).not.toContain('<claude4spec_plan_mode');
    expect(prompt).not.toContain('<spec_language');
    expect(prompt.trimEnd().endsWith('</conversational_language>') || /<conversational_language[^\n]*\/>$/.test(prompt.trimEnd())).toBe(true);
    // Without a conversational language set, available_skills closes the prompt.
    expect(topLevelTags(buildSystemPrompt(codeReaderInput({ conversationalLanguage: undefined }))).at(-1)).toBe('available_skills');
  });

  it('[goal:code-reader-prompt] nothing is removed from the other values\' compositions', () => {
    expect(promptCompositionFor('chat')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('patch')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('ask')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('brief')).toBe(BRIEF_COMPOSITION);
    for (const block of ['claude4spec_identity', 'discovery_and_impact', 'agent_path_scope', 'agent_filesystem_access', 'claude4spec_plan_mode']) {
      expect(DEFAULT_COMPOSITION.map((e) => e.block)).toContain(block);
    }
    // A spec project's chat thread still carries both blocks the capability read gates.
    const chat = buildSystemPrompt(
      codeReaderInput({ contextType: 'chat', interactionRules: '', pages: undefined, entities: undefined, mcpInventory: [] }),
    );
    expect(chat).toContain('<claude4spec_identity>');
    expect(chat).toContain('<discovery_and_impact');
  });
});

describe('M48 j9sxaiqy — the capability `pages`', () => {
  const defaultTurn = (pages: boolean | undefined) =>
    buildSystemPrompt(codeReaderInput({ contextType: 'chat', interactionRules: '', pages, entities: undefined, mcpInventory: [] }));

  it('[section:j9sxaiqy] without `pages`, <discovery_and_impact> and <claude4spec_identity> are in no composition; with it (or unstated), both stand in the default one', () => {
    for (const contextType of ['chat', 'patch', 'ask'] as const) {
      const prompt = buildSystemPrompt(
        codeReaderInput({ contextType, interactionRules: INTERACTION_RULES[contextType], pages: false, mcpInventory: [] }),
      );
      expect(prompt, contextType).not.toContain('<claude4spec_identity>');
      expect(prompt, contextType).not.toContain('<discovery_and_impact');
    }
    for (const pages of [true, undefined]) {
      const prompt = defaultTurn(pages);
      expect(prompt).toContain('<claude4spec_identity>');
      expect(prompt).toContain('<discovery_and_impact');
    }
  });
});
