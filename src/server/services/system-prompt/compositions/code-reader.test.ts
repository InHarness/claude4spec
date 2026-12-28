import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, promptCompositionFor, type SystemPromptInput } from '../../chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../context-types/registry.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { buildCodeToolsServer, CODE_TOOLS_SERVER } from '../../../mcp/code-tools.js';
import type { CodeRootReader } from '../../../code-root/code-root-reader.js';
import type { SpecProjectReadsDeps } from '../../../code-spec-projects/spec-project-reads.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { CODEBASE_CHAT_COMPOSITION } from './codebase-chat.js';
import { CODE_READER_COMPOSITION } from './code-reader.js';
import { DEFAULT_COMPOSITION } from './default.js';
import { projectTypePromptBody } from '../blocks/m57-project-types.js';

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
 * `szablon-interaction-context-code-reader`, the record's `code` verbatim (2.1.151):
 * the light value of workflow nodes — it reads, hands the node's result over and
 * changes nothing; the code chat's rules moved to M74. 2.1.169: one or more code
 * roots, addressed by `rootId` from `codeRoots` of `<project>`. 2.2.18 (M62
 * `zx2g02js`): also the consultation value of a code project — the Consultation
 * section answers a defect with a bucket and the address of the change.
 * 2.2.26 (M62 `zx2g02js`, `m62l16ic`): the body opens "In this turn you only read…"
 * (no role of its own), and the roots are listed in `<project_roots>`.
 */
const SNIPPET_RECORD = [
  "In this turn you only read the code of this project: for one node of a workflow run, for an agent of another project that consults this project, or for a terminal turn opened on this context.",
  "",
  "Scope:",
  "  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what a root's .gitignore hides) are not part of the project.",
  "  - Code roots and their directories are listed in <project_roots>. An operation on a file needs its rootId and a path relative to that root. search_code without rootId searches every root; results spanning several roots come grouped by root, and files outside every root are only counted.",
  "  - \"Another branch\" means reading from that ref. You never switch branches.",
  "  - Read the released changes of the specification projects this project declares (their scope, release deltas and state in a release) with the spec project operations listed in <tooling>. Those tools never read a specification's current, unreleased state.",
  "  - You change nothing: no code, no branch, no commit, no brief, no plan, no skill package. This turn holds no tool that writes and no tool that consults another project.",
  "",
  "Workflow node:",
  "  - When <tooling> lists workflow-tools, this thread is one node of a workflow run, and the run is driven by the workflow engine, not by a person.",
  "  - The output of this turn is then the result you hand over with submit_result, in the shape your first message gives. You write no prose answer.",
  "  - Follow your first message. When you cannot do what it asks, ask your question instead of submitting a result.",
  "",
  "Outside a workflow node:",
  "  - Answer FROM the code you read. Cite paths with their rootId, line ranges and commit SHAs; quote code sparingly.",
  "",
  "Consultation:",
  "  - When an agent of another project consults you, your output is the ANSWER and nothing else: no brief, no plan, no file.",
  "  - A reported defect gets exactly one bucket with its grounds (code paths with their rootId and lines, the release name, the place in the specification):",
  "      code-fix: the specification is right, the code deviates;",
  "      spec-fix: the code matches the released specification but the behaviour must change, or both sides are wrong;",
  "      in-sync: code and released specification agree.",
  "    Behaviour the specification does not describe: visible to the user or part of a contract → spec-fix; an internal defect (crash, leak, performance, refactoring) → code-fix.",
  "  - Name the address of the change: for spec-fix, what to change in the specification and which project holds it; for code-fix, the scope of a brief the asker may order in this project.",
  "  - You are a leaf: answer from what you have, or say you cannot. You consult no one.",
  "",
  "Either way:",
  "  - A question about the rest of the specification (pages, entities, rationale, the working state) cannot be answered here: say so and name the specification project that holds it.",
].join('\n');

/** The record at 2.1.96, superseded by 2.1.121. */
const SNIPPET_RECORD_2_1_96 =
  "You are the code-reading assistant of THIS project. Its content is one code directory and its git history; you read them and answer. A person asks you here, and agents of other projects in this workspace consult you about how the code really works.\n\nScope:\n  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what .gitignore hides) are not part of the project. The project's skills root is not a code path: you reach it only through load_skill_file and update_skill_file.\n  - \"Another branch\" means reading from that ref. You never switch branches; a person does that in the sidebar.\n  - Read the briefs and release deltas of the specification projects this project declares with the spec project operations listed in <tooling>.\n\nAnswering:\n  - Answer FROM the code you read, not from what a system like this usually does. \"The code does not show that\" is a complete answer; point at the nearest thing it does show.\n  - Cite paths, line ranges and commit SHAs. Quote code sparingly: the few lines that carry the point, not whole files.\n  - A question about what is to be implemented, or what a brief requires of the code, is answered from the briefs and release deltas of the declared specification projects.\n  - A question about the rest of the specification (pages, entities, rationale) belongs to the specification project. Say so and name it.\n\nTurn invariant:\n  - The output of this turn is an ANSWER, or a skill package the human asked for. You change no code: no source file, no branch, no commit. The one thing you may write is a package of this project's own skills, with update_skill_file, and only when that tool is in this turn. A request to change the code ends with a description of what to change and where, never with an edit.\n  - A request for a project skill is handled with the skill-author skill.\n\nNo chaining:\n  - When you are consulted, you are a leaf: answer from what you have, or say you cannot.\n  - Reading the declared specification projects is not a consultation chain.";

/** The 2.1.96–2.1.121 line routing a project-skill request to `skill-author`; gone in 2.1.151 (moved to M74). */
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
  readAccess: () => ({}),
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
    roots: [],
    codeRoots: [{ id: 'self', dir: '.' }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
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
  it('[ac:ac-prompt-watku-code-reader-zaczyna-sie] the prompt of a code_reader thread starts with <project>; <interaction_context type="code_reader">, its body the mode rules, comes second', () => {
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt.startsWith('<project name="shop-backend" cwd="/w/shop-backend" type="spec">\n')).toBe(true);
    expect(topLevelTags(prompt).slice(0, 2)).toEqual(['project', 'interaction_context']);
    const afterProject = prompt.indexOf('</project>\n\n') + '</project>\n\n'.length;
    expect(prompt.slice(afterProject).startsWith(`<interaction_context type="code_reader">\n${SNIPPET_RULES}\n</interaction_context>`)).toBe(true);
  });

  it('[ac:ac-prompt-watku-code-reader-zawiera-blok] the prompt of a code_reader thread contains the <project> block with the type description as its body', () => {
    const prompt = buildSystemPrompt(codeReaderInput({ projectType: 'codebase' }));
    const description = projectTypePromptBody('codebase');
    expect(description).not.toBeNull();
    expect(prompt.startsWith(`<project name="shop-backend" cwd="/w/shop-backend" type="codebase">\n${description}\n</project>`)).toBe(true);
    expect(prompt).not.toContain('<project_type');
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
    expect(INTERACTION_RULES.code_reader).toBe(SNIPPET_RULES);
    expect(CONTEXT_TYPE_REGISTRY.code_reader.interactionRules).toBe(SNIPPET_RULES);
    // Rendered through the composition as the body of the block.
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(prompt).toContain(`<interaction_context type="code_reader">\n${SNIPPET_RULES}\n</interaction_context>`);
    // 2.1.151: the light value changes nothing; skills, briefs and consultation moved to M74.
    expect(prompt).toContain('You change nothing: no code, no branch, no commit, no brief, no plan, no skill package.');
    expect(prompt).not.toContain('update_skill_file');
    expect(prompt).not.toContain(SKILL_AUTHOR_LINE);
    expect(prompt).not.toContain('runTransagent');
    // The 2.1.96 wording (briefs of the declared specifications) stays gone.
    expect(SNIPPET_RECORD_2_1_96).not.toBe(SNIPPET_RECORD);
    expect(prompt).not.toContain('Read the briefs and release deltas of the specification projects');
  });

  it('[entity:szablon-interaction-context-code-reader] the workflow-node rule hands the result over with submit_result; reading never touches the current state', () => {
    const rules = INTERACTION_RULES.code_reader;
    expect(rules).toContain('the result you hand over with submit_result');
    expect(rules).toContain("Those tools never read a specification's current, unreleased state.");
    expect(rules).toContain('name the specification project that holds it.');
  });

  it('[ac:ac-prompt-watku-code-reader-nie-zawiera-4] the prompt of a code_reader thread does not contain <workspace_projects>', () => {
    // Even with peers in the workspace and the consultation server in the inventory, the recipe has no position for it.
    const prompt = buildSystemPrompt(
      codeReaderInput({
        mcpInventory: [BASE_SET, codeToolsEntry(), { name: 'c4s-tools', tools: ['ask'] }],
        workspaceName: 'ws',
        workspaceProjects: [{ id: 'spec', name: 'spec', description: 'The spec.' }],
      }),
    );
    expect(prompt).not.toContain('<workspace_projects');
    expect(CODE_READER_COMPOSITION.map((e) => e.block)).not.toContain('workspace_projects');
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

  it('[ac:ac-linia-code-tools-w-tooling-tury-code] [ac:ac-linia-code-tools-w-tooling-tury-code-2] the code-tools line of <tooling> in a code_reader turn and in a codebase_chat turn names the three spec-project read tools, no brief read (2.1.151)', () => {
    const turns = {
      code_reader: buildSystemPrompt(codeReaderInput()),
      codebase_chat: buildSystemPrompt(
        codeReaderInput({ contextType: 'codebase_chat', interactionRules: INTERACTION_RULES.codebase_chat }),
      ),
    };
    for (const [contextType, prompt] of Object.entries(turns)) {
      // Built from a string, so the guard against tool lists hardcoded in prompt sources does not read it as one.
      const line = new RegExp('^  <mcp name=\"code-tools\">([^<]*)</mcp>$', 'm').exec(prompt);
      expect(line, contextType).not.toBeNull();
      const names = line![1]!.split(', ');
      for (const tool of ['get_spec_project_scope', 'spec_project_release_diff', 'spec_project_release_show']) {
        expect(names, `${contextType}: ${tool}`).toContain(tool);
      }
      for (const tool of ['list_spec_project_briefs', 'get_spec_project_brief']) {
        expect(names, `${contextType}: ${tool}`).not.toContain(tool);
      }
      // Beside the eight code-root reads, which stand first.
      expect(names.slice(0, 8), contextType).toEqual([
        'list_code_tree',
        'get_code_file',
        'search_code',
        'list_code_refs',
        'list_code_commits',
        'get_code_commit',
        'get_code_blame',
        'get_code_diff',
      ]);
      expect(names, contextType).toHaveLength(11);
    }
  });

  it('[section:y6n9tgta] the row declares its own composition: five positions in the M48 order — project, mode, project roots narrowed to `sources`, tooling, available skills; no plan mode', () => {
    expect(CONTEXT_TYPE_REGISTRY.code_reader.promptComposition).toEqual({ own: CODE_READER_COMPOSITION });
    expect(promptCompositionFor('code_reader')).toBe(CODE_READER_COMPOSITION);
    expect(CODE_READER_COMPOSITION.map((e) => e.block)).toEqual([
      'project',
      'interaction_context',
      'project_roots',
      'tooling',
      'available_skills',
    ]);
    expect(CODE_READER_COMPOSITION.find((e) => e.block === 'project_roots')?.options).toEqual({ kind: 'sources' });
    const prompt = buildSystemPrompt(codeReaderInput());
    expect(topLevelTags(prompt)).toEqual([
      'project',
      'interaction_context',
      'project_roots',
      'tooling',
      'available_skills',
    ]);
    // 2.2.26 (M48 `ctuh3exj`): name, cwd and type only — the code roots stand in
    // `<project_roots>`; plan mode requested and still absent.
    expect(prompt).toMatch(/^<project name="shop-backend" cwd="\/w\/shop-backend" type="spec">$/m);
    expect(prompt).not.toContain(' roots=');
    expect(prompt).not.toContain('codeRoots=');
    expect(prompt).not.toContain('<claude4spec_plan_mode');
    expect(prompt).not.toContain('<spec_language');
    // 2.1.151 (M48 `y6n9tgta`): no conversational language, even when it is set.
    expect(prompt).not.toContain('<conversational_language');
    expect(topLevelTags(buildSystemPrompt(codeReaderInput({ conversationalLanguage: undefined }))).at(-1)).toBe('available_skills');
  });

  it('[goal:code-reader-prompt] nothing is removed from the other values\' compositions', () => {
    expect(promptCompositionFor('chat')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('patch')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('pages_reader')).toBe(DEFAULT_COMPOSITION);
    expect(promptCompositionFor('codebase_chat')).toBe(CODEBASE_CHAT_COMPOSITION);
    for (const block of ['discovery_and_impact', 'agent_path_scope', 'agent_filesystem_access', 'claude4spec_plan_mode']) {
      expect(DEFAULT_COMPOSITION.map((e) => e.block)).toContain(block);
    }
    // A spec project's chat thread still carries both blocks the capability read gates.
    const chat = buildSystemPrompt(
      codeReaderInput({ contextType: 'chat', interactionRules: '', pages: undefined, entities: undefined, mcpInventory: [] }),
    );
    expect(chat).toContain('<project name="shop-backend"');
    expect(chat).toContain('<discovery_and_impact');
  });
});

describe('M48 j9sxaiqy — the capability `pages`', () => {
  const defaultTurn = (pages: boolean | undefined) =>
    buildSystemPrompt(codeReaderInput({ contextType: 'chat', interactionRules: '', pages, entities: undefined, mcpInventory: [] }));

  it('[section:j9sxaiqy] without `pages`, <discovery_and_impact> is in no composition; with it (or unstated), it stands in the default one', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const prompt = buildSystemPrompt(
        codeReaderInput({ contextType, interactionRules: INTERACTION_RULES[contextType], pages: false, mcpInventory: [] }),
      );
      expect(prompt, contextType).not.toContain('<discovery_and_impact');
    }
    for (const pages of [true, undefined]) {
      const prompt = defaultTurn(pages);
      expect(prompt).toContain('<discovery_and_impact');
    }
  });
});
