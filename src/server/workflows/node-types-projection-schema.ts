/**
 * 2.1.149 (M66 `vk0kul02`, `t7abl151`, spec-operation
 * `list-workflow-node-types`) — the catalog constants of
 * `list_workflow_node_types`, kept apart from the owning core
 * (`./node-types-projection.ts`) so the catalog registration imports no
 * service.
 */

/** The error codes of `list_workflow_node_types`: none — the read has no refusal (`n/d`). */
export const LIST_WORKFLOW_NODE_TYPES_ERROR_CODES: readonly string[] = [];

export const LIST_WORKFLOW_NODE_TYPES_SUMMARY =
  'Zwraca projekcję rejestru typów węzłów: rodzaj, pole ciała i fragment Pola każdego typu oraz wspólne definicje koperty opisu.';
