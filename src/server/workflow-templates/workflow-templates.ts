/**
 * 2.1.129 — M66 (Workflow Runs) `lp42hwva` and M69 (Project Type: Workflow)
 * `30fesxaa`: the template catalog of the workflow engine and the owning cores
 * of `list_workflow_templates` and `import_workflow_template`.
 *
 * The catalog is the template files of the host package, which the workflow
 * modules contribute with the `### Szablon` field of their workflow-layer
 * section, read once when the process starts: template slug → its
 * `description` and content. Every template is checked with the schema
 * `c4s-workflow/1` and the registry's static rules — not the rules that
 * depend on a project (the `contextType` of a `context-agent` against a
 * project's context-type registry); a template that fails them does not enter
 * the catalog. The catalog is process-wide: it does not depend on a project's
 * capabilities, and a template does not inherit the capability requirement of
 * the module contributing it. A template never runs and is never a candidate
 * of the workflow registry; only the import reads it.
 *
 * The import writes a copy of the template's content, byte for byte, as the
 * project's description — or, for `empty`, an object holding only the schema
 * identifier — through the root of kind `workflow`, only while the project has
 * no description file. It changes the working tree alone: no commit, no
 * release.
 */
import { DomainError } from '../services/tags.js';
import { inputKindOf, type WorkflowDescription } from '../workflows/description.js';
import { validateWorkflowDescription } from '../workflows/description-validation.js';
import { createWorkflowDescription } from '../workflow-description/workflow-description.js';
import type { RegistryRoot } from '../../shared/root-kinds.js';
import {
  EMPTY_WORKFLOW_TEMPLATE,
  WORKFLOW_ROOT_MISSING,
  WORKFLOW_TEMPLATE_NOT_FOUND,
} from './templates-schema.js';
// 2.1.129 (M65 `zz8f1kjj`, M63 `bvz0j1vx`): the template files the workflow modules contribute.
import BRIEF_IMPLEMENTATION_TEMPLATE_FILE from '../implementations/brief-implementation.json' with { type: 'json' };
import PLAN_EXECUTION_TEMPLATE_FILE from '../plan-execution/plan-execution.json' with { type: 'json' };
// 2.1.199 (M75 `p0mu1od9`): the template of the patch-application module.
import PATCH_APPLICATION_TEMPLATE_FILE from '../patch-application/patch-application.json' with { type: 'json' };

/** A template file a workflow module contributes: its slug and its exact text. */
export interface WorkflowTemplateSource {
  /** The template's slug — the value of `template` in the import request. */
  template: string;
  /** The whole text of the template file, `c4s-workflow/1`. */
  content: string;
}

/** One template of the catalog. */
export interface WorkflowTemplate {
  template: string;
  /** The template's `description` field. */
  description: string;
  /** The key of the artifact kind of the template's input (`plans`, `briefs`, `patches`). */
  inputKind: string;
  /** The exact text the import copies. */
  content: string;
}

/** DTO `workflow-template-row`. */
export interface WorkflowTemplateRow {
  template: string;
  description: string;
  inputKind: string;
}

/** DTO `import-workflow-template-response`. */
export interface ImportWorkflowTemplateResponse {
  /** The hash of the saved `workflow.json`. */
  hash: string;
}

/** The read-only view of the catalog the operations work over. */
export interface WorkflowTemplateCatalog {
  /** Every template, in slug order. */
  list(): readonly WorkflowTemplate[];
  get(template: string): WorkflowTemplate | undefined;
}

/** The template slug rule: kebab-case; `empty` is reserved for the empty description. */
const TEMPLATE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The text of a template file of the host package, as the catalog keeps it and
 * the import copies it: the file's JSON, two-space indented, with a final
 * newline. The file is loaded through the module graph (so it ships with the
 * compiled package), not read from disk by a path.
 */
export function templateText(file: unknown): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The template files of the host package. Each workflow module whose
 * workflow-layer section carries `### Szablon` adds its template here:
 *  - `brief-implementation` — M65 `zz8f1kjj` (code-snippet `opis-workflow-brief-implementation`);
 *  - `plan-execution` — M63 `bvz0j1vx` (code-snippet `opis-workflow-plan-execution`; since
 *    2.1.193 its prompts live in the snippets `opis-workflow-plan-execution-prompt-<node>` and the
 *    file inlines each in place of its `@prompt:<slug>` marker, as `brief-implementation` does);
 *  - `patch-application` — M75 `p0mu1od9` (code-snippet `opis-workflow-patch-application`; its
 *    prompts live in the snippets `opis-workflow-patch-application-prompt-<node>` and the file
 *    inlines each in place of its `@prompt:<slug>` marker; the human-decision operations the
 *    `applier` and `fixer` prompts list by name are the keys of `HUMAN_DECISION_OPERATIONS`).
 */
export const WORKFLOW_TEMPLATE_SOURCES: readonly WorkflowTemplateSource[] = [
  { template: 'brief-implementation', content: templateText(BRIEF_IMPLEMENTATION_TEMPLATE_FILE) },
  { template: 'plan-execution', content: templateText(PLAN_EXECUTION_TEMPLATE_FILE) },
  { template: 'patch-application', content: templateText(PATCH_APPLICATION_TEMPLATE_FILE) },
];

/** Every reason `source` cannot enter the catalog; `[]` when it can. */
export function workflowTemplateProblems(source: WorkflowTemplateSource): string[] {
  if (typeof source.template !== 'string' || !TEMPLATE_SLUG_RE.test(source.template)) {
    return [`the slug ${JSON.stringify(source.template)} is not kebab-case`];
  }
  if (source.template === EMPTY_WORKFLOW_TEMPLATE) return [`the slug "${EMPTY_WORKFLOW_TEMPLATE}" is reserved for the empty description`];
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.content);
  } catch (err) {
    return [`the content is not valid JSON: ${(err as Error).message}`];
  }
  return validateWorkflowDescription(parsed).map((e) => (e.path ? `${e.path}: ${e.message}` : e.message));
}

/**
 * Builds the catalog from template sources: a template with problems, or a
 * second one with the same slug, is left out with a warning.
 */
export function buildWorkflowTemplateCatalog(
  sources: readonly WorkflowTemplateSource[],
  warn: (message: string) => void = (m) => console.warn(m),
): WorkflowTemplateCatalog {
  const bySlug = new Map<string, WorkflowTemplate>();
  for (const source of sources) {
    const problems = workflowTemplateProblems(source);
    if (problems.length > 0) {
      warn(`[workflow-templates] template ${source.template} left out of the catalog: ${problems.join('; ')}`);
      continue;
    }
    if (bySlug.has(source.template)) {
      warn(`[workflow-templates] template ${source.template} left out of the catalog: the slug is already in it`);
      continue;
    }
    const desc = JSON.parse(source.content) as WorkflowDescription;
    bySlug.set(source.template, {
      template: source.template,
      description: desc.description ?? '',
      inputKind: inputKindOf(desc) ?? '',
      content: source.content,
    });
  }
  const sorted = [...bySlug.values()].sort((a, b) => (a.template < b.template ? -1 : a.template > b.template ? 1 : 0));
  return { list: () => sorted, get: (template) => bySlug.get(template) };
}

let processCatalog: WorkflowTemplateCatalog | undefined;

/** The process-wide catalog, built once from {@link WORKFLOW_TEMPLATE_SOURCES}. */
export function workflowTemplateCatalog(): WorkflowTemplateCatalog {
  processCatalog ??= buildWorkflowTemplateCatalog(WORKFLOW_TEMPLATE_SOURCES);
  return processCatalog;
}

/** `list_workflow_templates`: every template of the catalog, in slug order. Touches no project. */
export function listWorkflowTemplates(catalog: WorkflowTemplateCatalog = workflowTemplateCatalog()): { data: WorkflowTemplateRow[] } {
  return { data: catalog.list().map(({ template, description, inputKind }) => ({ template, description, inputKind })) };
}

/** The text `empty` writes: an object holding only the schema identifier `c4s-workflow/1`. */
export const EMPTY_WORKFLOW_DESCRIPTION = `${JSON.stringify({ $schema: 'c4s-workflow/1' }, null, 2)}\n`;

/**
 * `import_workflow_template` — writes the template `template` (or the empty
 * description for `empty`) as the description file of the root of kind
 * `workflow`. Refuses, before touching anything: a project without that root
 * (`WORKFLOW_ROOT_MISSING`, before the template is looked up), a `template`
 * that is not a non-empty string (`INVALID_ARGUMENT`), a slug outside the
 * catalog (`WORKFLOW_TEMPLATE_NOT_FOUND`) and a project that already has the
 * file (`WORKFLOW_DESCRIPTION_EXISTS` — the file is left as it is). The write
 * goes through the facade of the root of kind `workflow`
 * ({@link createWorkflowDescription}), in the same per-file queue as the
 * agent's `update_workflow_description`, so a description that appears
 * meanwhile is not overwritten either.
 */
export async function importWorkflowTemplate(
  cwd: string,
  root: Pick<RegistryRoot, 'dir'> | undefined,
  template: unknown,
  catalog: WorkflowTemplateCatalog = workflowTemplateCatalog(),
): Promise<ImportWorkflowTemplateResponse> {
  if (!root) {
    throw new DomainError(
      WORKFLOW_ROOT_MISSING,
      'this project has no root of kind workflow',
      'import a workflow template only into a Workflow project',
    );
  }
  if (typeof template !== 'string' || template.length === 0) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      'template is required',
      `send the slug of a template from GET /api/workflow-templates, or "${EMPTY_WORKFLOW_TEMPLATE}"`,
    );
  }
  let content: string;
  if (template === EMPTY_WORKFLOW_TEMPLATE) {
    content = EMPTY_WORKFLOW_DESCRIPTION;
  } else {
    const found = catalog.get(template);
    if (!found) {
      throw new DomainError(
        WORKFLOW_TEMPLATE_NOT_FOUND,
        `there is no workflow template ${JSON.stringify(template)}`,
        `pick a template from GET /api/workflow-templates, or "${EMPTY_WORKFLOW_TEMPLATE}"`,
      );
    }
    content = found.content;
  }
  return createWorkflowDescription(cwd, root, content);
}

/** What the project context hands the routes: the catalog read and the import over its one root of kind `workflow`. */
export interface WorkflowTemplates {
  list(): { data: WorkflowTemplateRow[] };
  import(template: unknown): Promise<ImportWorkflowTemplateResponse>;
}

export function workflowTemplates(
  cwd: string,
  root: Pick<RegistryRoot, 'dir'> | undefined,
  catalog: WorkflowTemplateCatalog = workflowTemplateCatalog(),
): WorkflowTemplates {
  return {
    list: () => listWorkflowTemplates(catalog),
    import: (template) => importWorkflowTemplate(cwd, root, template, catalog),
  };
}
