/**
 * 2.1.129 — M69 (Project Type: Workflow): the catalog constants of the two
 * operations of the template catalog — `list_workflow_templates`
 * (spec-operation `list-workflow-templates`) and `import_workflow_template`
 * (spec-operation `import-workflow-template`) — declared once, kept apart from
 * the owning core (`./workflow-templates.ts`) so the catalog registration
 * imports no service.
 */
import { z } from 'zod';

/** spec-operation `list-workflow-templates` — `podsumowanie`, verbatim. */
export const LIST_WORKFLOW_TEMPLATES_SUMMARY =
  'Wydaje szablony workflowu z katalogu szablonów silnika, każdy z opisem i rodzajem wejścia, do wyboru przy imporcie.';

/** `kodyBledow: n/d` — the list answers with no code of its own. */
export const LIST_WORKFLOW_TEMPLATES_ERROR_CODES: readonly string[] = [];

/** spec-operation `import-workflow-template` — `podsumowanie`, verbatim. */
export const IMPORT_WORKFLOW_TEMPLATE_SUMMARY =
  'Zapisuje kopię wybranego szablonu albo pusty opis jako opis workflowu projektu, bez tworzenia wydania.';

/** The value of `template` that imports the empty description instead of a template. */
export const EMPTY_WORKFLOW_TEMPLATE = 'empty';

/** DTO `import-workflow-template-request`. */
export const IMPORT_WORKFLOW_TEMPLATE_INPUT_SCHEMA: z.ZodRawShape = {
  template: z.string().describe('Slug szablonu z katalogu szablonów albo `empty` dla pustego opisu.'),
};

/** The project already has a `workflow.json`; it is not overwritten. */
export const WORKFLOW_DESCRIPTION_EXISTS = 'WORKFLOW_DESCRIPTION_EXISTS';
/** `template` names no template of the catalog (and is not `empty`). */
export const WORKFLOW_TEMPLATE_NOT_FOUND = 'WORKFLOW_TEMPLATE_NOT_FOUND';
/** The project has no root of kind `workflow`. */
export const WORKFLOW_ROOT_MISSING = 'WORKFLOW_ROOT_MISSING';

/** spec-operation `import-workflow-template` — `kodyBledow`. */
export const IMPORT_WORKFLOW_TEMPLATE_ERROR_CODES: readonly string[] = [
  WORKFLOW_DESCRIPTION_EXISTS,
  WORKFLOW_TEMPLATE_NOT_FOUND,
  WORKFLOW_ROOT_MISSING,
  'INVALID_ARGUMENT',
];
