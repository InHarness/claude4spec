/**
 * 2.1.122 (M65 `zz8f1kjj`, `y25ecgwj`; L22 `nproes48`) — the first message of
 * every role of the workflow `brief-implementation` is the `prompt` of its
 * node in the description `./brief-implementation.json` (code-snippet
 * `opis-workflow-brief-implementation`). The prompts carry the duties of the
 * nodes — the planner checks the plan's conditions itself, a portion's reading
 * is at most 64 KB, a node asks a question instead of a workflow reason of
 * waiting, a deviation is filed with `create_patch` (a failed filing does not
 * stop the node), no node but `finalize` marks the brief — so no text of the
 * roles lives here any more: this module only picks the node of a role and
 * fills the description's paths for one thread.
 *
 * The engine still runs the declaration's roles (M66), so a role maps onto
 * the description's nodes:
 *  - `planner` → node `planner`;
 *  - `builder` → node `builder` in the first pass of a unit (the engine's
 *    round 1, one thread per portion), node `fixer` in a round of fixes (the
 *    engine's round 2 and on: the whole unit, with the findings of the
 *    previous pass: `from: check`, the verifier's and the reviewer's);
 *  - `verifier`, `reviewer`, `auditor` → the nodes of the same name;
 *  - `finalize` → node `finalize`, the context agent the engine runs at
 *    closing after the verdict `complete` (`./workflow.ts`).
 * `loop.round` is the pass of the description's loop `fixes`: 0 in the first
 * pass, so the engine's round minus one.
 *
 * The paths a prompt reads, filled from the run file and the step:
 * `run.id`, `input.brief` (the brief's path), `unit.title|goal|read`,
 * `portion.id|scope`, `$isLast` (the portion is the unit's last), `$path` (the
 * instance — the unit's id, the `stepId` of `get_run_diff`), `loop.round`,
 * `previous.nodes.<checks|verifier|reviewer>.findings`. `all.nodes.<id>.<field>`
 * is left to the engine (M66 `metjxutm`); any other path stays as it is.
 */
import type { ImplementationRole } from '../../shared/implementations.js';
import type { WorkflowFinding, WorkflowStep } from '../../shared/workflow-runs.js';
import type { WorkflowRoleMessageContext } from '../workflows/declaration.js';
import { describedNodes, renderPathValue, type WorkflowDescription } from '../workflows/description.js';
import BRIEF_IMPLEMENTATION_DESCRIPTION_FILE from './brief-implementation.json' with { type: 'json' };

const DESCRIPTION = BRIEF_IMPLEMENTATION_DESCRIPTION_FILE as unknown as WorkflowDescription;

/** The context-agent nodes of the description whose prompts the roles carry. */
export type BriefImplementationAgentNode = 'planner' | 'builder' | 'fixer' | 'verifier' | 'reviewer' | 'auditor' | 'finalize';

/** The `prompt` of a context-agent node of the description, by node id. */
export function nodePrompt(node: BriefImplementationAgentNode): string {
  const found = describedNodes(DESCRIPTION).find((n) => n.id === node);
  if (!found || found.node.type !== 'context-agent') throw new Error(`brief-implementation: the description has no context-agent node ${node}`);
  return found.node.prompt;
}

/** The role that closes the work: the node `finalize` of the description. */
export const FINALIZE_ROLE = 'finalize';

/** The roles of the workflow: the implementation roles and the closing `finalize`. */
export type BriefImplementationRoleName = ImplementationRole | typeof FINALIZE_ROLE;

/**
 * The pass of the description's loop `fixes` for a step: the engine starts a step's first pass at
 * round 1 (and a fix step of the whole assessment at 0 before it starts), the loop at 0.
 */
export function loopRoundOf(step: Pick<WorkflowStep, 'round'>): number {
  return Math.max(0, step.round - 1);
}

/** The prefix of the steps the engine adds after a whole assessment's `round` (`fix-<n>`). */
const FIX_STEP_PREFIX = 'fix-';

/**
 * The node a role's thread runs as: the builder of a round of fixes (`loop.round > 0`) is the
 * `fixer`, and so is the builder of a step `fix-<n>`, which has no portion and only findings.
 */
export function nodeOfRole(role: BriefImplementationRoleName, step: Pick<WorkflowStep, 'round' | 'id'> | null): BriefImplementationAgentNode {
  if (role === 'builder' && step && (loopRoundOf(step) > 0 || step.id.startsWith(FIX_STEP_PREFIX))) return 'fixer';
  return role;
}

/** The first-message template of every role: the prompt of its node (the builder's first pass). */
export const ROLE_INSTRUCTIONS: Readonly<Record<BriefImplementationRoleName, string>> = {
  planner: nodePrompt('planner'),
  builder: nodePrompt('builder'),
  verifier: nodePrompt('verifier'),
  reviewer: nodePrompt('reviewer'),
  auditor: nodePrompt('auditor'),
  finalize: nodePrompt('finalize'),
};

/** The snippet name a role's template is known by (the declaration's `Źródło instrukcji`). */
export function roleInstructionSnippet(role: BriefImplementationRoleName): string {
  return `opis-workflow-brief-implementation#${role}`;
}

const findingsFrom = (findings: readonly WorkflowFinding[], from: string) =>
  renderPathValue(findings.filter((f) => f.from === from).map((f) => f.text));

/** The value of one path of a node's prompt for this thread; `undefined` — the path stays as it is. */
function pathValue(path: string, m: WorkflowRoleMessageContext): string | undefined {
  const step = m.step;
  const parts = step?.parts ?? [];
  const part = m.partId !== undefined ? parts.find((p) => p.id === m.partId) : undefined;
  switch (path) {
    case 'run.id':
      return m.file.id;
    case 'input.brief':
      return m.file.input.path;
    case 'unit.title':
      return step ? step.title?.trim() || step.id : undefined;
    case 'unit.goal':
      return step ? renderPathValue(step.fields.goal) : undefined;
    case 'unit.read':
      return step ? renderPathValue(step.fields.read) : undefined;
    case 'portion.id':
      return m.partId;
    case 'portion.scope':
      return part ? renderPathValue(part.fields.scope) : undefined;
    case '$isLast':
      if (!step) return undefined;
      return String(parts.length === 0 || m.partId === undefined || parts[parts.length - 1]?.id === m.partId);
    case '$path':
      return step?.id;
    case 'loop.round':
      return step ? String(loopRoundOf(step)) : undefined;
    case 'previous.nodes.checks.findings':
      return step ? findingsFrom(step.findings, 'check') : undefined;
    case 'previous.nodes.verifier.findings':
      return step ? findingsFrom(step.findings, 'verifier') : undefined;
    case 'previous.nodes.reviewer.findings':
      return step ? findingsFrom(step.findings, 'reviewer') : undefined;
    default:
      return undefined;
  }
}

/** Fills the paths of a prompt for one thread; `all.nodes.*` and unknown paths stay for the engine. */
export function renderNodePrompt(template: string, m: WorkflowRoleMessageContext): string {
  return template.replace(/\{\{\s*([^{}#/\s][^{}\s]*)\s*\}\}/g, (whole, path: string) => pathValue(path, m) ?? whole);
}

/** The first message of a role's thread: its node's prompt, filled for the thread. */
export function renderRoleInstructions(role: BriefImplementationRoleName, m: WorkflowRoleMessageContext): string {
  return renderNodePrompt(nodePrompt(nodeOfRole(role, m.step)), m);
}
