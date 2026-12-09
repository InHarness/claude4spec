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
