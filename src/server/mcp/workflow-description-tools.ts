/**
 * `workflow-description-tools` — M70's in-process MCP server: the agent's
 * surface over the project's one workflow description (the file of the root of
 * kind `workflow`).
 *
 * 2.1.129 (M70 `eaej3gkh`): the host builds the server from every catalog
 * record whose `internal` rendering is a `workflow-description-tools-…` tool —
 * a rendering `workflow-description-tools.<tool>` in the catalog
 * ({@link workflowDescriptionToolsOperations}). It is registered OUTSIDE the
 * pool, as a position of the `workflow_editor` row (M70 `spsrlmu3`), and the
 * registration exists only in a project with the `workflow` capability
 * ({@link workflowDescriptionToolsMountCondition}; the project context builds
 * the factory only when the registry has a root of kind `workflow`).
 *
 * The rendering is a pure adapter: each tool maps its wire arguments onto the
 * one function of its operation and its result or refusal back.
 */

import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolFailure, toolSuccess } from '../operations/envelope.js';
import { CATALOG, type OperationDeclaration } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import type {
  WorkflowDescriptionReader,
  WorkflowDescriptionWriter,
} from '../workflow-description/workflow-description.js';
import {
  GET_WORKFLOW_DESCRIPTION_DESCRIPTION,
  UPDATE_WORKFLOW_DESCRIPTION_DESCRIPTION,
  WORKFLOW_DESCRIPTION_TOOLS_SERVER,
} from '../workflow-description/workflow-description-tools-schema.js';
import { DomainError } from '../services/tags.js';
import { WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';

registerCoreOperations();

export { WORKFLOW_DESCRIPTION_TOOLS_SERVER };

export interface WorkflowDescriptionToolsOptions {
  reader: WorkflowDescriptionReader;
  /**
   * 2.1.129 (spec-operation `update-workflow-description`) — the write over the
   * same root. Absent (read-only rigs) ⇒ `update_workflow_description` is left out.
   */
  writer?: WorkflowDescriptionWriter;
  projectId: string | null;
}

const PREFIX = `${WORKFLOW_DESCRIPTION_TOOLS_SERVER}.`;

/**
 * The catalog records the server is built from: every operation with an
 * `internal` rendering on `workflow-description-tools`, each with the tool name
 * of that rendering, in catalog order.
 */
export function workflowDescriptionToolsOperations(): Array<{ operation: OperationDeclaration; tool: string }> {
  const out: Array<{ operation: OperationDeclaration; tool: string }> = [];
  for (const operation of CATALOG.list()) {
    for (const rendering of operation.renderings?.internal ?? []) {
      if (rendering.startsWith(PREFIX)) out.push({ operation, tool: rendering.slice(PREFIX.length) });
    }
  }
  return out;
}

/** One tool's adapter: its record's description, hints and the call of its operation's one function. */
interface WorkflowDescriptionToolAdapter {
  description: string;
  hints: { readOnlyHint?: boolean; destructiveHint?: boolean };
  /** Whether the server can carry the tool with these options. */
  available?: (opts: WorkflowDescriptionToolsOptions) => boolean;
  call: (opts: WorkflowDescriptionToolsOptions, args: Record<string, unknown>) => Promise<unknown>;
}

// The wire arguments are already validated against the tool's schema.
const ADAPTERS: Record<string, WorkflowDescriptionToolAdapter> = {
  get_workflow_description: {
    description: GET_WORKFLOW_DESCRIPTION_DESCRIPTION,
    hints: { readOnlyHint: true },
    call: (o) => o.reader.read(),
  },
  update_workflow_description: {
    description: UPDATE_WORKFLOW_DESCRIPTION_DESCRIPTION,
    hints: { destructiveHint: true },
    available: (o) => o.writer !== undefined,
    call: (o, args) => {
      if (!o.writer) throw new DomainError('INTERNAL', 'the workflow description write is not available');
      return o.writer.update({
        content: args.content as string,
        ...(typeof args.expectedHash === 'string' ? { expectedHash: args.expectedHash } : {}),
      });
    },
  },
};

export function buildWorkflowDescriptionToolsServer(opts: WorkflowDescriptionToolsOptions): CapturedMcpServer {
  const tools = workflowDescriptionToolsOperations().flatMap(({ operation, tool }) => {
    const adapter = ADAPTERS[tool];
    // A rendering whose adapter another unit brings is left out until it lands.
    if (!adapter) return [];
    if (adapter.available && !adapter.available(opts)) return [];
    return [
      mcpTool(
        tool,
        adapter.description,
        operation.inputSchema,
        async (args: Record<string, unknown>) => {
          try {
            const result = await adapter.call(opts, args);
            return toolSuccess(result, { operation: operation.name, channel: 'internal', project: opts.projectId });
          } catch (err) {
            return toolFailure(err);
          }
        },
        adapter.hints,
      ),
    ];
  });
  return createMcpServer({ name: WORKFLOW_DESCRIPTION_TOOLS_SERVER, tools });
}

/**
 * M70 `eaej3gkh`, `oo6ingwv` — the mount condition of
 * `workflow-description-tools`, held by its owner: the server exists only in a
 * project with the `workflow` capability. A turn without a capability set
 * (hand-built rigs) mounts it.
 */
export function workflowDescriptionToolsMountCondition(turn: { capabilities?: ReadonlySet<string> }): boolean {
  return turn.capabilities === undefined || turn.capabilities.has(WORKFLOW_CAPABILITY_NAME);
}

/** What a project context hands the turn: a fresh `workflow-description-tools` server per query. */
export interface WorkflowDescriptionToolsFactory {
  build(): CapturedMcpServer;
}
