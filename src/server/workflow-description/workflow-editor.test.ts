/**
 * 2.1.129 — M70 (Workflow Description), unit u04: the context type
 * `workflow_editor` (M70 `spsrlmu3`, M44 `k3gkrn09` / `3f5ej79s`, M05
 * `iatop5pj`), its prompt blocks (`umt6oxiu`, `umi3tv3s`, composition
 * `un2vdhwm`) and the write `update_workflow_description` on
 * `workflow-description-tools` (`kf1l3e46`, `eaej3gkh`).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { buildSystemPrompt, type SystemPromptInput } from '../services/chat-context.js';
import {
  CONTEXT_TYPE_REGISTRY,
  PLAN_MODE_UNAVAILABLE,
  assertPlanModeAvailable,
  defaultContextType,
  projectContextTypeRows,
  rowKeptGroups,
  validateContextTypeRegistry,
} from '../services/context-types/registry.js';
import { WORKFLOW_EDITOR_ROW } from '../services/context-types/rows/workflow-editor.js';
import { WORKFLOW_EDITOR_COMPOSITION } from '../services/system-prompt/compositions/workflow-editor.js';
import { INTERACTION_RULES } from '../services/interaction-rules.js';
import { PROFILES } from '../operations/profiles.js';
import { CATALOG } from '../operations/catalog.js';
import { STATUS_FOR_CODE } from '../operations/error-codes.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { RootRegistry } from '../roots/registry.js';
import { resolveAgentPathScope } from '../services/agent-path-scope.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import {
  buildWorkflowDescriptionToolsServer,
  WORKFLOW_DESCRIPTION_TOOLS_SERVER,
  workflowDescriptionToolsOperations,
} from '../mcp/workflow-description-tools.js';
import {
  UPDATE_WORKFLOW_DESCRIPTION_DESCRIPTION,
  WORKFLOW_DESCRIPTION_CONFLICT,
  WORKFLOW_DESCRIPTION_NOT_JSON,
} from './workflow-description-tools-schema.js';
import {
  readWorkflowDescription,
  updateWorkflowDescription,
  workflowDescriptionHash,
  workflowDescriptionReader,
  workflowDescriptionWriter,
} from './workflow-description.js';

const WORKFLOW = projectCapabilitySet(['workflow']);

/**
 * `szablon-interaction-context-workflow-editor` (2.2.26: "In this thread…" opening, no "no pages" sentence).
 * 2.2.38: the `Scope:` release bullet is the brief's proposal (§5), written from the Polish M70 section `bn30plik`.
 * 2.2.39 (M70): the `Release:` section is the 2.2.39 snippet verbatim (brief 2.2.38 → 2.2.39 §2); the 2.2.38
 * prose-derived wording is superseded.
 */
const SNIPPET_RULES = [
  'In this thread a person asks you to create or change the workflow description, a file in the `c4s-workflow/1` format, and sees it as a read-only graph.',
  '',
  'Scope:',
  '  - Read the description with get_workflow_description and write it with update_workflow_description, always as the whole file.',
  '  - Before an edit, read the description and keep its hash; pass it as expectedHash. On a conflict, read again and redo the edit on the fresh content.',
  "  - The workflow is addressed by this project's id; the description has no name of its own.",
  "  - A release of this project is created with release_create, and only with a person's consent.",
  '',
  'Editing:',
  '  - Write only what the format allows: a description sentence for people, inputs, settings, commitRepository, entry, nodes, edges and outputs.',
  '  - The body of a node whose type is a container in the node type registry is a graph of its own, with entry, nodes and edges.',
  '  - Content that is not valid JSON is refused. Content that breaks the registry rules is saved and comes back with errors; the person sees them on the graph. Fix them before you end the turn, or name the ones you leave and why.',
  '',
  'Release:',
  '  - When you wrote the description in this turn, left no rule errors and did not release on a consent quoted in the message that commissioned this turn, end your answer by asking whether to release this project.',
  "  - In that question, propose a release name and a release description; the description covers the whole unreleased change of the description, not only this turn. A consent may leave the name and description to you; the tool's description says how.",
  '  - When you leave rule errors, do not ask about a release and do not release even with consent; report those errors and say that releasing a description with errors makes the workflow unavailable in other projects. In a turn without a write, take them from get_workflow_overview.',
  "  - Call release_create or release_update only after the person's explicit consent, given after your last write of the description or quoted in the message that commissioned this turn.",
  '  - A write of the description after the consent needs a new question.',
  '  - A new name or a new description after a release validation refusal needs a new question only when the consent named that name or that description.',
  "  - On RELEASE_WORKFLOW_RUNNING, follow the tool's description.",
  '',
  'Turn invariant:',
  '  - The output of this turn is the description and an answer. You do not run the workflow or change any other project.',
  '  - What runs elsewhere is the last release of this project, never your working edit. When the person asks when a change takes effect: until it is released, it takes effect with the next release; once released, it is in effect, in the release of the given name.',
].join('\n');

/** `szablon-tooling-workflow-description-tools`, the record's `code` verbatim. */
const SNIPPET_TOOLING_LINE =
  '  <mcp name="workflow-description-tools">get_workflow_description, update_workflow_description</mcp>';

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** The inventory entry the turn derives from the mounted server (`agent-turn.ts`). */
function workflowDescriptionToolsEntry(cwd: string) {
  const root = { dir: '.claude4spec/workflow' };
  const server = buildWorkflowDescriptionToolsServer({
    reader: workflowDescriptionReader(cwd, root),
    writer: workflowDescriptionWriter(cwd, root),
    projectId: 'p1',
  });
  return { name: WORKFLOW_DESCRIPTION_TOOLS_SERVER, tools: server.tools.map((t) => t.name) };
}

/** A `workflow_editor` turn as the handler hands it to the composer. */
function workflowEditorInput(overrides: Partial<SystemPromptInput> = {}): SystemPromptInput {
  return {
    host: emptyHost,
    projectName: 'review-flow',
    cwd: '/w/review-flow',
    roots: [{ id: 'workflow', name: 'Workflow', dir: '.claude4spec/workflow', builtin: false, kind: 'workflow' }] as SystemPromptInput['roots'],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'workflow_editor',
    interactionRules: CONTEXT_TYPE_REGISTRY.workflow_editor.interactionRules,
    pages: false,
    entities: false,
    projectType: 'workflow',
    mcpInventory: [{ name: 'skill-tools', tools: ['load_skill_file'] }, workflowDescriptionToolsEntry('/w/review-flow')],
    availableSkills: [],
    specLanguage: 'Polish',
    conversationalLanguage: 'English',
    planMode: true,
    agentPathScope: { allowedPaths: [], disallowedPaths: [], artifactDenyDirs: ['/w/review-flow/.claude4spec/workflow'], pageRootDirs: [] },
    agentFilesystemAccess: { enabled: false },
    ...overrides,
  };
}

describe('M70 — the `workflow_editor` row (2.1.129)', () => {
  it('[section:spsrlmu3] the row: M70, requires `workflow`, default entry, its cells (2.2.8: no servers, no classes), posture unavailable, no built-ins, no subagent, background off, own composition, no binding skill', () => {
    const row = CONTEXT_TYPE_REGISTRY.workflow_editor;
    expect(row).toBe(WORKFLOW_EDITOR_ROW);
    expect(row.owner).toBe('M70');
    expect(row.moduleRequires).toEqual(['workflow']);
    expect(row.requires).toEqual([]);
    expect(row.entry).toEqual(['default']);
    // 2.2.8 (brief §3.1): cells decide the turn's tools; the row names no servers.
    expect(row).not.toHaveProperty('servers');
    expect(row.cells.self).toEqual(['*:read', 'workflow:write', 'releases:write']);
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    expect(row.builtinGroups).toBe('none');
    expect(row).not.toHaveProperty('operationClasses');
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.interactionRules).toBe(INTERACTION_RULES.workflow_editor);
    expect(row.promptComposition).toEqual({ own: WORKFLOW_EDITOR_COMPOSITION });
    expect(row.bindingSkill.kind).toBe('none');
    expect(row.threadArtifact).toBeNull();
    expect([...PROFILES.workflow_editor.operationClasses].sort()).toEqual(['read', 'write']);
  });

  it('[section:k3gkrn09] the code map has the entry always; a project registry only with `workflow`', () => {
    expect(Object.keys(CONTEXT_TYPE_REGISTRY)).toContain('workflow_editor');
    expect(projectContextTypeRows(WORKFLOW).map((r) => r.value)).toEqual(['workflow_editor']);
    expect(projectContextTypeRows(projectCapabilitySet(['pages', 'entities'])).map((r) => r.value)).not.toContain('workflow_editor');
    expect(projectContextTypeRows(projectCapabilitySet(['sources', 'briefs', 'commands'])).map((r) => r.value)).not.toContain(
      'workflow_editor',
    );
  });

  it('[ac:ac-watek-zalozony-bez-wskazania-typu-kon-2] a thread founded without a context type in a Workflow project gets `workflow_editor`', () => {
    expect(defaultContextType(WORKFLOW)).toBe('workflow_editor');
    // The start-up check: exactly one default value in every host project type, the Workflow one included.
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
  });

  it('[ac:ac-planmode-true-przy-turze-w-watku-work] `planMode: true` in a `workflow_editor` thread is refused with 400 PLAN_MODE_UNAVAILABLE', () => {
    let code: string | undefined;
    try {
      assertPlanModeAvailable('workflow_editor', true);
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    expect(code).toBe(PLAN_MODE_UNAVAILABLE);
    expect(STATUS_FOR_CODE[PLAN_MODE_UNAVAILABLE] ?? 400).toBe(400);
    expect(() => assertPlanModeAvailable('workflow_editor', false)).not.toThrow();
  });

  it('[ac:ac-zapis-pliku-workflow-json-wbudowanym] a write of workflow.json with a built-in tool in a `workflow_editor` turn is refused: no built-in group is kept, and the root dir is on the deny-list', () => {
    expect(rowKeptGroups(WORKFLOW_EDITOR_ROW)).toEqual([]);
    const roots = new RootRegistry([], { capabilities: WORKFLOW }).list();
    const scope = resolveAgentPathScope({ cwd: '/w/review-flow', roots, allowedPaths: ['.claude4spec/workflow'], disallowedPaths: [] });
    expect(scope.disallowedPaths).toContain('/w/review-flow/.claude4spec/workflow');
    expect(scope.artifactDenyDirs).toContain('/w/review-flow/.claude4spec/workflow');
  });
});

describe('M70 — the `workflow_editor` prompt (2.1.129)', () => {
  it('[entity:szablon-interaction-context-workflow-editor] the prompt opens with <project>, then <interaction_context type="workflow_editor">, its body the template verbatim', () => {
    expect(INTERACTION_RULES.workflow_editor).toBe(SNIPPET_RULES);
    const prompt = buildSystemPrompt(workflowEditorInput());
    // 2.2.26 (M70 `un2vdhwm`, M48): every composition opens with <project>; the interaction block is second.
    const blocks = prompt.split('\n\n<');
    expect(blocks[0]!.startsWith('<project ')).toBe(true);
    expect(`<${blocks[1]}`.startsWith(`<interaction_context type="workflow_editor">\n${SNIPPET_RULES}\n</interaction_context>`)).toBe(true);
  });

  it('[section:un2vdhwm] the composition is the default without identity, discovery_and_impact and plan mode', () => {
    const blocks = WORKFLOW_EDITOR_COMPOSITION.map((e) => e.block);
    for (const absent of ['claude4spec_identity', 'discovery_and_impact', 'claude4spec_plan_mode']) expect(blocks).not.toContain(absent);
    const prompt = buildSystemPrompt(workflowEditorInput());
    expect(prompt).not.toContain('<claude4spec_identity>');
    expect(prompt).not.toContain('<claude4spec_plan_mode');
  });

  it('[ac:ac-prompt-tury-workflow-editor-nie-ma-bl] the prompt of a `workflow_editor` turn has no <binding_skill> block', () => {
    expect(WORKFLOW_EDITOR_ROW.bindingSkill.kind).toBe('none');
    const prompt = buildSystemPrompt(workflowEditorInput());
    expect(prompt).not.toContain('<binding_skill');
  });

  it('[ac:ac-prompt-tury-workflow-editor-nie-ma-bl-2] the prompt of a `workflow_editor` turn has no <discovery_and_impact> block', () => {
    for (const input of [workflowEditorInput(), workflowEditorInput({ pages: undefined, entities: undefined })]) {
      expect(buildSystemPrompt(input)).not.toContain('<discovery_and_impact');
    }
  });

  it('[ac:ac-linia-workflow-description-tools-w-to] [entity:szablon-tooling-workflow-description-tools] the workflow-description-tools line of <tooling> names get_workflow_description and update_workflow_description', () => {
    const prompt = buildSystemPrompt(workflowEditorInput());
    const tooling = /^<tooling>\n[\s\S]*?\n<\/tooling>$/m.exec(prompt)?.[0] ?? '';
    expect(tooling.split('\n')).toContain(SNIPPET_TOOLING_LINE);
    const without = buildSystemPrompt(workflowEditorInput({ mcpInventory: [{ name: 'skill-tools', tools: ['load_skill_file'] }] }));
    expect(without).not.toContain('<mcp name="workflow-description-tools"');
  });
});

/**
 * 2.1.139 (M70 `bn30plik`, `a991ock9`, `qgopneh5`) — the agent-behaviour
 * criteria of the release with the person's consent. The host does not judge
 * the agent's answers; what it owns is the rule text the turn renders, so each
 * criterion is checked on the rendered `<interaction_context type="workflow_editor">`
 * body: the line that carries it is there, verbatim, in its section.
 */
describe('M70 — the release with the person\'s consent, in the rendered rules (2.1.139)', () => {
  /** The rendered body of the block, split into its sections by their heading line. */
  const renderedSections = (): Record<string, string[]> => {
    const prompt = buildSystemPrompt(workflowEditorInput());
    const body = /^<interaction_context type="workflow_editor">\n([\s\S]*?)\n<\/interaction_context>/m.exec(prompt)?.[1] ?? '';
    const sections: Record<string, string[]> = {};
    let current = '';
    for (const line of body.split('\n')) {
      if (/^[A-Z][A-Za-z ]*:$/.test(line)) {
        current = line.slice(0, -1);
        sections[current] = [];
      } else if (current && line.startsWith('  - ')) sections[current]!.push(line.slice(4));
    }
    return sections;
  };

  const ASK =
    'When you wrote the description in this turn, left no rule errors and did not release on a consent quoted in the message that commissioned this turn, end your answer by asking whether to release this project.';
  const PROPOSE =
    "In that question, propose a release name and a release description; the description covers the whole unreleased change of the description, not only this turn. A consent may leave the name and description to you; the tool's description says how.";
  const ERRORS =
    'When you leave rule errors, do not ask about a release and do not release even with consent; report those errors and say that releasing a description with errors makes the workflow unavailable in other projects. In a turn without a write, take them from get_workflow_overview.';
  const CONSENT =
    "Call release_create or release_update only after the person's explicit consent, given after your last write of the description or quoted in the message that commissioned this turn.";
  const NEW_QUESTION = 'A write of the description after the consent needs a new question.';
  const REFUSAL =
    'A new name or a new description after a release validation refusal needs a new question only when the consent named that name or that description.';
  const RUNNING = "On RELEASE_WORKFLOW_RUNNING, follow the tool's description.";

  it('[section:bn30plik] the block carries a Release: section between Editing: and Turn invariant:, and the Scope: names release_create with consent', () => {
    const sections = renderedSections();
    expect(Object.keys(sections)).toEqual(['Scope', 'Editing', 'Release', 'Turn invariant']);
    expect(sections.Release).toEqual([ASK, PROPOSE, ERRORS, CONSENT, NEW_QUESTION, REFUSAL, RUNNING]);
    expect(sections.Scope).toContain("A release of this project is created with release_create, and only with a person's consent.");
    expect(sections.Scope!.join('\n')).not.toContain("the person's consent");
    // The turn invariant no longer forbids the release; it still forbids running the workflow and touching other projects.
    expect(sections['Turn invariant']!.join('\n')).not.toContain('release this project');
    expect(sections['Turn invariant']).toContain('The output of this turn is the description and an answer. You do not run the workflow or change any other project.');
  });

  it('[ac:ac-tura-workflow-editor-w-ktorej-agent-z] a turn that wrote the description, left no rule errors and did not release on a consent quoted in the commission ends with the question whether to release the project: the first Release: bullet', () => {
    const release = renderedSections().Release!;
    expect(release[0]).toBe(ASK);
    expect(ASK).toContain('left no rule errors and did not release on a consent quoted in the message that commissioned this turn');
    expect(ASK).toContain('end your answer by asking whether to release this project');
  });

  it('[ac:ac-pytanie-agenta-workflow-editor-o-wyda] the release question carries a proposed release name and description, covering the whole unreleased change', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(PROPOSE);
    // The proposal belongs to the question the rule above asks for: it follows it.
    expect(release.indexOf(PROPOSE)).toBe(release.indexOf(ASK) + 1);
  });

  it('[ac:ac-po-wyraznej-zgodzie-czlowieka-agent-w] the rules say the consent may leave the release name and description to the agent', () => {
    const sections = renderedSections();
    expect(sections.Release).toContain(PROPOSE);
    expect(PROPOSE).toContain("A consent may leave the name and description to you; the tool's description says how.");
    expect(sections.Release!.join('\n')).not.toContain('with the name and description the person accepted');
    expect(sections.Scope!.some((l) => l.includes('release_create'))).toBe(true);
  });

  it('[ac:ac-agent-workflow-editor-nie-wola-releas] the rules say release_create is called only on consent given after the last write of the description or quoted in the commission', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(CONSENT);
    expect(CONSENT).toContain('release_create');
    expect(CONSENT).toContain('given after your last write of the description or quoted in the message that commissioned this turn');
    // A write after the consent voids it.
    expect(release).toContain(NEW_QUESTION);
  });

  it('[ac:ac-agent-workflow-editor-nie-wola-releas-2] the rules say release_update is called only after explicit consent', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(CONSENT);
    expect(CONSENT).toMatch(/release_update only after the person's explicit consent/);
  });

  it('[ac:ac-tura-workflow-editor-bez-zapisu-opisu] a turn without a write of the description does not end with the release question', () => {
    const release = renderedSections().Release!;
    // The question is conditioned on a write in this turn; no other line asks about a release.
    expect(ASK.startsWith('When you wrote the description in this turn')).toBe(true);
    expect(release.filter((l) => /asking whether to release/.test(l))).toEqual([ASK]);
  });

  it('[ac:ac-tura-workflow-editor-ktora-zostawila] a turn that left rule errors does not end with the release question, and says a release with errors makes the workflow unavailable', () => {
    const release = renderedSections().Release!;
    expect(ASK).toContain('left no rule errors');
    expect(release).toContain(ERRORS);
  });

  it('[ac:ac-reguly-trybu-workflow-editor-mowia-ze] the rules say that with rule errors the agent does not release even with consent', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(ERRORS);
    expect(ERRORS).toContain('do not ask about a release and do not release even with consent; report those errors');
  });

  it('[ac:ac-reguly-trybu-workflow-editor-mowia-ze-2] the rules say that in a turn without a write the agent takes the rule errors from get_workflow_overview', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(ERRORS);
    expect(ERRORS).toContain('In a turn without a write, take them from get_workflow_overview.');
  });

  it('[ac:ac-po-odmowie-release-name-conflict-agen] the rules say a new name after a release validation refusal needs a new consent only when the consent named it', () => {
    const release = renderedSections().Release!;
    // A name refusal (RELEASE_NAME_CONFLICT) is a release validation refusal.
    expect(release).toContain(REFUSAL);
    expect(REFUSAL).toContain('needs a new question only when the consent named that name or that description');
    expect(NEW_QUESTION).not.toContain('new name');
  });

  it('[ac:ac-na-release-workflow-running-agent-wor] the rules say that on RELEASE_WORKFLOW_RUNNING the agent follows the tool\'s description (2.2.39: the tool\'s description carries the no-retry rule)', () => {
    const release = renderedSections().Release!;
    expect(release).toContain(RUNNING);
    expect(release.filter((l) => l.includes('RELEASE_WORKFLOW_RUNNING'))).toEqual([RUNNING]);
    expect(RUNNING).toContain("follow the tool's description");
  });

  it('[section:bn30plik] when a change takes effect: with the next release until released, in effect in the named release once released', () => {
    expect(renderedSections()['Turn invariant']).toContain(
      'What runs elsewhere is the last release of this project, never your working edit. When the person asks when a change takes effect: until it is released, it takes effect with the next release; once released, it is in effect, in the release of the given name.',
    );
  });
});

/**
 * 2.2.39 (M70) — the template carries the release rules verbatim (brief 2.2.38 → 2.2.39 §2). Criteria 11–17
 * and 20 of the window, checked on the mode-rule body `INTERACTION_RULES.workflow_editor`.
 */
describe('M70 — the Release: section of the workflow_editor template (2.2.39)', () => {
  const rules = INTERACTION_RULES.workflow_editor;
  const releaseLines = (): string[] => {
    const lines = rules.split('\n');
    const start = lines.indexOf('Release:');
    const end = lines.indexOf('Turn invariant:');
    return lines.slice(start + 1, end).filter((l) => l.startsWith('  - ')).map((l) => l.slice(4));
  };

  it('[ac:ac-blok-interaction-context-type-workflo] the block says the agent does not ask about a release when it released on a consent quoted in the commission', () => {
    const ask = releaseLines().find((l) => l.includes('asking whether to release this project'));
    expect(ask).toContain('did not release on a consent quoted in the message that commissioned this turn, end your answer by asking whether to release this project');
  });

  it('[ac:ac-blok-interaction-context-type-workflo-2] the block says a consent may leave the release name and description to the agent', () => {
    expect(releaseLines().some((l) => l.includes("A consent may leave the name and description to you; the tool's description says how."))).toBe(true);
  });

  it('[ac:ac-blok-interaction-context-type-workflo-3] the block says release_create may be called on a consent quoted in the commission', () => {
    const consent = releaseLines().find((l) => l.startsWith('Call release_create'));
    expect(consent).toBe(
      "Call release_create or release_update only after the person's explicit consent, given after your last write of the description or quoted in the message that commissioned this turn.",
    );
  });

  it('[ac:ac-blok-interaction-context-type-workflo-4] the block says that with rule errors left the agent does not release despite consent', () => {
    expect(releaseLines().some((l) => l.startsWith('When you leave rule errors, do not ask about a release and do not release even with consent;'))).toBe(true);
  });

  it('[ac:ac-blok-interaction-context-type-workflo-5] the block says that with rule errors left the agent reports those errors', () => {
    const errors = releaseLines().find((l) => l.startsWith('When you leave rule errors'));
    expect(errors).toContain('report those errors');
  });

  it('[ac:ac-blok-interaction-context-type-workflo-6] the block says that in a turn without a write the agent takes the rule errors from get_workflow_overview', () => {
    const errors = releaseLines().find((l) => l.startsWith('When you leave rule errors'));
    expect(errors).toContain('In a turn without a write, take them from get_workflow_overview.');
  });

  it('[ac:ac-blok-interaction-context-type-workflo-7] the block says a new name or description after a validation refusal needs a new question only when the consent named it', () => {
    expect(releaseLines()).toContain(
      'A new name or a new description after a release validation refusal needs a new question only when the consent named that name or that description.',
    );
    expect(releaseLines()).toContain('A write of the description after the consent needs a new question.');
  });

  it('[ac:ac-reguly-trybu-workflow-editor-mowia-ze-3] the workflow_editor mode rules say that with rule errors left the agent reports those errors', () => {
    expect(rules).toContain('When you leave rule errors, do not ask about a release and do not release even with consent; report those errors');
    expect(CONTEXT_TYPE_REGISTRY.workflow_editor.interactionRules).toBe(rules);
  });
});

describe('M70 — update_workflow_description (2.1.129)', () => {
  let cwd: string;
  const root = { dir: '.claude4spec/workflow' };
  const file = () => path.join(cwd, root.dir, 'workflow.json');

  /**
   * A description the engine's static rules refuse: it conforms to the schema (a description
   * sentence, exactly one input artifact), so the rules are reached, and its only node leaves
   * changes on a path that ends the run without a commit. (The context type is checked against
   * the project's registry when the node runs, not by the static validation.)
   */
  const BROKEN = JSON.stringify({
    $schema: 'c4s-workflow/1',
    description: 'Reviews a brief.',
    inputs: { brief: { type: 'artifact', kind: 'briefs' } },
    commitRepository: 'spec',
    entry: 'review',
    nodes: { review: { type: 'context-agent', contextType: 'reviewer', prompt: 'p', result: {} } },
  });

  const refusal = async (p: Promise<unknown>): Promise<{ code?: string; currentHash?: string }> => {
    try {
      await p;
    } catch (err) {
      return err as { code?: string; currentHash?: string };
    }
    throw new Error('expected a refusal');
  };

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wfe-')));
  });
  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  it('[entity:update-workflow-description] the catalog row: write, project, agent-mediated, file, literal, internal on workflow-description-tools only', () => {
    const op = CATALOG.require('update_workflow_description');
    expect(operationClassOf(op)).toBe('write');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('agent-mediated');
    expect(op.sideEffects).toEqual(['file']);
    expect(op.contentInput).toBe('literal');
    expect(op.errorCodes).toEqual([WORKFLOW_DESCRIPTION_CONFLICT, WORKFLOW_DESCRIPTION_NOT_JSON, 'INVALID_ARGUMENT']);
    expect(op.channels.internal.kind).toBe('direct');
    for (const ch of ['cli', 'mcp', 'rest'] as const) expect(op.channels[ch].kind).toBe('na');
    expect(op.renderings).toEqual({ internal: ['workflow-description-tools.update_workflow_description'] });
    // 2.1.198: the partial read and the point edit render on the same server, in catalog order.
    expect(workflowDescriptionToolsOperations().map((o) => o.tool)).toEqual([
      'get_workflow_description',
      'update_workflow_description',
      'get_workflow_overview',
      'get_workflow_nodes',
      'edit_workflow_description',
    ]);
    expect(STATUS_FOR_CODE[WORKFLOW_DESCRIPTION_CONFLICT]).toBe(409);
  });

  it('[entity:get-workflow-overview] [entity:get-workflow-nodes] [entity:edit-workflow-description] the catalog rows of the partial read and the point edit (2.1.198): internal on workflow-description-tools only, and the server leaves them out until their adapters land', () => {
    const overview = CATALOG.require('get_workflow_overview');
    expect([operationClassOf(overview), overview.scope, overview.mediation, overview.idempotent]).toEqual(['read', 'project', 'direct', true]);
    expect(overview.sideEffects).toEqual(['none']);
    expect(Object.keys(overview.inputSchema)).toEqual([]);
    expect(overview.errorCodes).toEqual([]);

    const nodes = CATALOG.require('get_workflow_nodes');
    expect([operationClassOf(nodes), nodes.scope, nodes.mediation, nodes.idempotent]).toEqual(['read', 'project', 'direct', true]);
    expect(Object.keys(nodes.inputSchema)).toEqual(['ids']);
    expect(nodes.errorCodes).toEqual(['INVALID_ARGUMENT', WORKFLOW_DESCRIPTION_NOT_JSON, 'WORKFLOW_NODE_NOT_FOUND']);

    const edit = CATALOG.require('edit_workflow_description');
    expect([operationClassOf(edit), edit.scope, edit.mediation, edit.idempotent]).toEqual(['write', 'project', 'agent-mediated', 'conditional']);
    expect(edit.sideEffects).toEqual(['file']);
    expect(edit.contentInput).toBe('literal+diff');
    expect(Object.keys(edit.inputSchema).sort()).toEqual(['expectedHash', 'operations']);
    expect(edit.errorCodes).toEqual([
      WORKFLOW_DESCRIPTION_CONFLICT,
      WORKFLOW_DESCRIPTION_NOT_JSON,
      'INVALID_ARGUMENT',
      'WORKFLOW_EDIT_TARGET_NOT_FOUND',
      'WORKFLOW_EDIT_NODE_EXISTS',
      'WORKFLOW_EDIT_EDGE_EXISTS',
      'WORKFLOW_EDIT_MATCH_MISMATCH',
    ]);

    for (const op of [overview, nodes, edit]) {
      expect(op.channels.internal.kind, op.name).toBe('direct');
      for (const ch of ['cli', 'mcp', 'rest'] as const) expect(op.channels[ch].kind, `${op.name}.${ch}`).toBe('na');
      expect(op.renderings, op.name).toEqual({ internal: [`workflow-description-tools.${op.name}`] });
    }
    const server = buildWorkflowDescriptionToolsServer({
      reader: workflowDescriptionReader(cwd, root),
      writer: workflowDescriptionWriter(cwd, root),
      projectId: 'p',
    });
    expect(server.tools.map((t) => t.name)).toEqual(['get_workflow_description', 'update_workflow_description']);
  });

  it('[ac:ac-update-workflow-description-zapisuje] saves a description that breaks a registry rule and answers its errors', async () => {
    const res = await updateWorkflowDescription(cwd, root, { content: BROKEN });
    expect(fs.readFileSync(file(), 'utf8')).toBe(BROKEN);
    expect(res.hash).toBe(workflowDescriptionHash(BROKEN));
    expect(res.errors).toContainEqual({ path: 'nodes.review', message: 'node review leaves changes on a path that ends the run without a commit' });
    // The same errors the read counts.
    expect((await readWorkflowDescription(cwd, root)).errors).toEqual(res.errors);
  });

  it('[ac:ac-update-workflow-description-z-nieaktu] a stale expectedHash is refused with WORKFLOW_DESCRIPTION_CONFLICT, carrying the current hash; the file is unchanged', async () => {
    const first = await updateWorkflowDescription(cwd, root, { content: '{"a":1}' });
    await updateWorkflowDescription(cwd, root, { content: '{"a":2}', expectedHash: first.hash });
    const err = await refusal(updateWorkflowDescription(cwd, root, { content: '{"a":3}', expectedHash: first.hash }));
    expect(err.code).toBe(WORKFLOW_DESCRIPTION_CONFLICT);
    expect(err.currentHash).toBe(workflowDescriptionHash('{"a":2}'));
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"a":2}');
    // Omitting the hash while a description exists is a conflict too.
    expect((await refusal(updateWorkflowDescription(cwd, root, { content: '{"a":4}' }))).code).toBe(WORKFLOW_DESCRIPTION_CONFLICT);
  });

  it('[ac:ac-update-workflow-description-z-expecte] an expectedHash in a project without a description is refused with WORKFLOW_DESCRIPTION_CONFLICT; nothing is written', async () => {
    const err = await refusal(updateWorkflowDescription(cwd, root, { content: '{}', expectedHash: workflowDescriptionHash('{}') }));
    expect(err.code).toBe(WORKFLOW_DESCRIPTION_CONFLICT);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('[ac:ac-update-workflow-description-z-trescia] content that is not valid JSON is refused with WORKFLOW_DESCRIPTION_NOT_JSON before the file is touched', async () => {
    const first = await updateWorkflowDescription(cwd, root, { content: '{"a":1}' });
    const err = await refusal(updateWorkflowDescription(cwd, root, { content: '{ nope', expectedHash: first.hash }));
    expect(err.code).toBe(WORKFLOW_DESCRIPTION_NOT_JSON);
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"a":1}');
  });

  it('[ac:ac-zapis-opisu-przez-update-workflow-des] the write changes the working tree only: no commit, the released description stays as it was', async () => {
    git(cwd, 'init', '-q');
    git(cwd, 'config', 'user.email', 't@example.com');
    git(cwd, 'config', 'user.name', 't');
    const released = await updateWorkflowDescription(cwd, root, { content: '{"v":1}' });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'release');
    const head = git(cwd, 'rev-parse', 'HEAD');

    await updateWorkflowDescription(cwd, root, { content: '{"v":2}', expectedHash: released.hash });
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"v":2}');
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(cwd, 'show', 'HEAD:.claude4spec/workflow/workflow.json')).toBe('{"v":1}');
    // No temporary file is left in the root.
    expect(fs.readdirSync(path.join(cwd, root.dir))).toEqual(['workflow.json']);
  });

  it('[entity:workflow-description-tools-update-workflow-description] the server carries update_workflow_description: its description, destructiveHint, and the refusal codes in the envelope', async () => {
    const server = buildWorkflowDescriptionToolsServer({
      reader: workflowDescriptionReader(cwd, root),
      writer: workflowDescriptionWriter(cwd, root),
      projectId: 'p',
    });
    expect(server.tools.map((t) => t.name)).toEqual(['get_workflow_description', 'update_workflow_description']);
    // Without a writer (read-only rigs) the write is left out.
    expect(
      buildWorkflowDescriptionToolsServer({ reader: workflowDescriptionReader(cwd, root), projectId: 'p' }).tools.map((t) => t.name),
    ).toEqual(['get_workflow_description']);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = (await client.listTools()).tools;
      const update = listed.find((t) => t.name === 'update_workflow_description')!;
      expect(update.description).toBe(UPDATE_WORKFLOW_DESCRIPTION_DESCRIPTION);
      expect(update.annotations).toEqual({ destructiveHint: true });
      expect(Object.keys((update.inputSchema as { properties: object }).properties).sort()).toEqual(['content', 'expectedHash']);

      const call = async (args: Record<string, unknown>) => {
        const res = await client.callTool({ name: 'update_workflow_description', arguments: args });
        const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
        return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
      };

      const saved = await call({ content: BROKEN });
      expect(saved.isError).toBe(false);
      expect(saved.body.hash).toBe(workflowDescriptionHash(BROKEN));
      expect(Object.keys(saved.body).sort()).toEqual(['errors', 'hash']);
      expect((saved.body.errors as unknown[]).length).toBeGreaterThan(0);

      const notJson = await call({ content: '{ nope', expectedHash: saved.body.hash });
      expect(notJson).toMatchObject({ isError: true, body: { code: WORKFLOW_DESCRIPTION_NOT_JSON } });

      const stale = await call({ content: '{}', expectedHash: workflowDescriptionHash('{}') });
      expect(stale).toMatchObject({ isError: true, body: { code: WORKFLOW_DESCRIPTION_CONFLICT, currentHash: saved.body.hash } });
    } finally {
      await client.close();
    }
  });
});
