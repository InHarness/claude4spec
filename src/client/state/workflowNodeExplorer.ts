import { create } from 'zustand';

/**
 * 2.1.149 — M70 (Workflow Description), UI (L5 `7406yrvs`, „Stan” `o9r2mtj1`):
 * store `workflowNodeExplorer` — the identifier of the node selected on the
 * description graph (M70 `mmago6es`). No persistent fields: the selection is
 * the panel's state, not a place in the app — never in the URL, never in local
 * storage. The graph (`WorkflowGraphView`) writes it, the node explorer in the
 * sidebar's `Panel trasy` (`WorkflowGraphRoutePanel`) reads it. A node id is
 * unique across the whole description (M70 `9lmguown`), bodies included, so
 * the id alone names the node. A change of project reloads the page, and the
 * store with it.
 */
interface WorkflowNodeExplorerState {
  /** Identifier of the selected node, or `null`. */
  selectedNodeId: string | null;
  /** Selects the node with this id; `null` clears the selection. */
  select(id: string | null): void;
}

export const useWorkflowNodeExplorerStore = create<WorkflowNodeExplorerState>((set) => ({
  selectedNodeId: null,
  select: (id) => set({ selectedNodeId: id }),
}));
