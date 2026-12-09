/**
 * 2.1.129 — M70 (Workflow Description): the names, summaries and input shapes
 * of the description operations, declared once — the catalog row
 * (`operations/core-operations.ts`), the `internal` rendering
 * (`mcp/workflow-description-tools.ts`) and the `rest` rendering
 * (`routes/workflow-description.ts`) all read them.
 */
import type { z } from 'zod';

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
