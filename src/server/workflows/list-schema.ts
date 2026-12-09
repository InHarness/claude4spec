/**
 * 2.1.129 (M66 `j50xaclv`, spec-operation `list-workflows`) — the catalog
 * constants of `list_workflows`, kept apart from the owning core
 * (`./workflow-list.ts`) so the catalog registration imports no service.
 */

/** The error codes of `list_workflows`: a missing kind or one outside the artifact-kind registry. */
export const LIST_WORKFLOWS_ERROR_CODES = ['INVALID_ARGS'] as const;

export const LIST_WORKFLOWS_SUMMARY =
  "Zwraca workflowy workspace'u pasujące do rodzaju artefaktu, każdy z dostępnością w bieżącym projekcie i deklaracjami ustawień.";
