/**
 * 2.1.129 — M70 (Workflow Description): the names, summaries and input shapes
 * of the description operations, declared once — the catalog row
 * (`operations/core-operations.ts`), the `internal` rendering
 * (`mcp/workflow-description-tools.ts`) and the `rest` rendering
 * (`routes/workflow-description.ts`) all read them.
 */
import { z } from 'zod';

/** M70 `eaej3gkh` — the server built from the `workflow-description-tools.…` renderings of the catalog. */
export const WORKFLOW_DESCRIPTION_TOOLS_SERVER = 'workflow-description-tools';

/** spec-operation `get-workflow-description` — `podsumowanie`, verbatim. */
export const GET_WORKFLOW_DESCRIPTION_SUMMARY =
  'Wydaje opis workflowu projektu ze stanu roboczego, z jego hashem i błędami reguł rejestru workflowów.';

/** mcp-tool `workflow-description-tools-get-workflow-description` — `description`, verbatim. */
export const GET_WORKFLOW_DESCRIPTION_DESCRIPTION =
  "Read this project's workflow description — the single JSON file the workflow graph is drawn from. Returns its full text, its hash (pass it as `expectedHash` to update_workflow_description) and the errors the workflow registry rules find in it. Call it before every edit: an edit always replaces the whole file.";

/** No parameters: the project has one description. */
export const GET_WORKFLOW_DESCRIPTION_INPUT_SCHEMA: z.ZodRawShape = {};

/** `kodyBledow: n/d` — the read answers with no code of its own. */
export const GET_WORKFLOW_DESCRIPTION_ERROR_CODES: readonly string[] = [];

/** spec-operation `update-workflow-description` — `podsumowanie`, verbatim. */
export const UPDATE_WORKFLOW_DESCRIPTION_SUMMARY =
  'Zastępuje cały opis workflowu projektu nową treścią na rzecz agenta edytującego workflow.';

/** mcp-tool `workflow-description-tools-update-workflow-description` — `description`, verbatim. */
export const UPDATE_WORKFLOW_DESCRIPTION_DESCRIPTION =
  "Replace this project's workflow description with `content` — the whole JSON file, never a fragment. Pass the `hash` from get_workflow_description as `expectedHash`; omit it only when the project has no description yet. Content that is not valid JSON is refused. Content that parses but breaks the workflow registry rules IS saved and comes back with `errors`: fix them, because the author sees them on the graph and the registry will not run such a description.";

/** The params of mcp-tool `workflow-description-tools-update-workflow-description`, descriptions verbatim. */
export const UPDATE_WORKFLOW_DESCRIPTION_INPUT_SCHEMA: z.ZodRawShape = {
  content: z.string().describe('The whole workflow description as JSON text, in the `c4s-workflow/1` format.'),
  expectedHash: z
    .string()
    .optional()
    .describe('The `hash` returned by get_workflow_description. Omit it only when the project has no description yet.'),
};

/** The write's `expectedHash` is not the hash of the file on disk (also: given without a file, omitted with one). */
export const WORKFLOW_DESCRIPTION_CONFLICT = 'WORKFLOW_DESCRIPTION_CONFLICT';
/** The write's content does not parse as JSON; the file is not touched. */
export const WORKFLOW_DESCRIPTION_NOT_JSON = 'WORKFLOW_DESCRIPTION_NOT_JSON';

/** spec-operation `update-workflow-description` — `kodyBledow`. */
export const UPDATE_WORKFLOW_DESCRIPTION_ERROR_CODES: readonly string[] = [
  WORKFLOW_DESCRIPTION_CONFLICT,
  WORKFLOW_DESCRIPTION_NOT_JSON,
  'INVALID_ARGUMENT',
];

/*
 * 2.1.198 (M70 `robuufo2`, `xcty4v13`, `9lmguown`) — the partial read and the
 * point edit: `get_workflow_overview`, `get_workflow_nodes` and
 * `edit_workflow_description`. Their catalog rows and `internal` renderings
 * are declared here; the tools' adapters are not implemented yet, so
 * `buildWorkflowDescriptionToolsServer` leaves the three renderings out.
 */

/** spec-operation `get-workflow-overview` — `podsumowanie`, verbatim. */
export const GET_WORKFLOW_OVERVIEW_SUMMARY =
  'Wydaje kształt opisu workflowu projektu bez treści pól węzłów, z hashem i błędami reguł przypisanymi do węzłów.';

/** No parameters: the project has exactly one description (single-target, record `powody.krotnosc`). */
export const GET_WORKFLOW_OVERVIEW_INPUT_SCHEMA: z.ZodRawShape = {};

/** `kodyBledow: n/d` — the overview answers with no code of its own. */
export const GET_WORKFLOW_OVERVIEW_ERROR_CODES: readonly string[] = [];

/** spec-operation `get-workflow-nodes` — `podsumowanie`, verbatim. */
export const GET_WORKFLOW_NODES_SUMMARY =
  'Wydaje pełną treść wskazanych węzłów opisu workflowu projektu, wraz z hashem pliku.';

/**
 * Batch: the record's `adresowanie` is a list of node ids — a node is addressed
 * by its id alone, also inside a container's `body` (M70 `9lmguown`). An empty
 * list or one longer than the discovery core's input-list bound is the
 * operation's own `INVALID_ARGUMENT` refusal, stating the bound, so the shape
 * does not cut the list itself.
 */
export const GET_WORKFLOW_NODES_INPUT_SCHEMA: z.ZodRawShape = {
  ids: z.array(z.string()).describe('The ids of the nodes to read, unique across the whole description.'),
};

/** A requested node id that is not in the description — returned in its own slot, never a refusal of the whole call. */
export const WORKFLOW_NODE_NOT_FOUND = 'WORKFLOW_NODE_NOT_FOUND';

/** spec-operation `get-workflow-nodes` — `kodyBledow`. */
export const GET_WORKFLOW_NODES_ERROR_CODES: readonly string[] = [
  'INVALID_ARGUMENT',
  WORKFLOW_DESCRIPTION_NOT_JSON,
  WORKFLOW_NODE_NOT_FOUND,
];

/** spec-operation `edit-workflow-description` — `podsumowanie`, verbatim. */
export const EDIT_WORKFLOW_DESCRIPTION_SUMMARY =
  'Zmienia opis workflowu projektu partią operacji adresowanych po węźle, ścieżce pola, kontenerze i krawędzi, bez przepisywania całego pliku.';

/**
 * Batch, guard required: `expectedHash` is the hash of the file on disk (a
 * missing file is a conflict too — a new description arises only from the full
 * write), and `operations` is the transactional batch, each operation
 * addressed by node id, field path, container and edge (M70 `9lmguown`). The
 * shape of one operation is left to the operation's own validation, which
 * answers an unaddressable field or a malformed id with `INVALID_ARGUMENT`.
 */
export const EDIT_WORKFLOW_DESCRIPTION_INPUT_SCHEMA: z.ZodRawShape = {
  expectedHash: z.string().describe('The `hash` of the description file as last read.'),
  operations: z
    .array(z.record(z.string(), z.unknown()))
    .describe('The batch of edits, applied in order to a copy of the description; one refused edit saves nothing.'),
};

/** The node an edit addresses (or its parent, container or edge) does not exist. */
export const WORKFLOW_EDIT_TARGET_NOT_FOUND = 'WORKFLOW_EDIT_TARGET_NOT_FOUND';
/** `addNode` / `renameNode` onto an id already taken. */
export const WORKFLOW_EDIT_NODE_EXISTS = 'WORKFLOW_EDIT_NODE_EXISTS';
/** `addEdge` of an edge that already exists. */
export const WORKFLOW_EDIT_EDGE_EXISTS = 'WORKFLOW_EDIT_EDGE_EXISTS';
/** `textEdit` whose `find` hit a different number of times than expected. */
export const WORKFLOW_EDIT_MATCH_MISMATCH = 'WORKFLOW_EDIT_MATCH_MISMATCH';

/** spec-operation `edit-workflow-description` — `kodyBledow`. */
export const EDIT_WORKFLOW_DESCRIPTION_ERROR_CODES: readonly string[] = [
  WORKFLOW_DESCRIPTION_CONFLICT,
  WORKFLOW_DESCRIPTION_NOT_JSON,
  'INVALID_ARGUMENT',
  WORKFLOW_EDIT_TARGET_NOT_FOUND,
  WORKFLOW_EDIT_NODE_EXISTS,
  WORKFLOW_EDIT_EDGE_EXISTS,
  WORKFLOW_EDIT_MATCH_MISMATCH,
];
