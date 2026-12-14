/**
 * 2.1.122 (M65 `zz8f1kjj`, `y25ecgwj`; L22 `nproes48`) — the first message of
 * every context-agent node of the workflow `brief-implementation` is the
 * `prompt` of its node in the description `./brief-implementation.json`
 * (code-snippet `opis-workflow-brief-implementation`). The prompts carry the
 * duties of the nodes, so no text of the roles lives here. 2.1.129: the graph
 * executor renders a prompt's paths itself (`renderTemplate` in
 * `../workflows/description.ts`); this module only reads a node's prompt.
 */
import type { ImplementationRole } from '../../shared/implementations.js';
import { describedNodes, type WorkflowDescription } from '../workflows/description.js';
import BRIEF_IMPLEMENTATION_DESCRIPTION_FILE from './brief-implementation.json' with { type: 'json' };

const DESCRIPTION = BRIEF_IMPLEMENTATION_DESCRIPTION_FILE as unknown as WorkflowDescription;

/** The context-agent nodes of the description whose prompts the roles carry. */
export type BriefImplementationAgentNode = 'planner' | 'builder' | 'fixer' | 'verifier' | 'reviewer' | 'auditor' | 'remedy' | 'finalize';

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
