/**
 * 2.1.114 — M66 (Workflow Runs), Spec Operations (L3 `vk0kul02`): the module is
 * the owning core of the start and the stop of a workflow run — a series of
 * agent turns over specification or code-root content, ordered as an
 * operation (M43 `l3admit0`). Both operations are shared by every workflow: a
 * workflow brings no start or stop operation of its own.
 *
 *  - `run_workflow` (record `run-workflow`) — a new run over an input, the
 *    next run of the same input (`new`), a resume by the run's id, or a resume
 *    with the answer to its `waiting`; returns before the loop's first step.
 *    Rendered on `rest` (`POST /api/workflow-runs`) and `cli` (`c4s
 *    run-workflow`).
 *  - `stop_workflow` (record `stop-workflow`) — sets the stop marker of the
 *    run's loop and aborts the turn of its sub-thread in progress; a run
 *    without a loop in process (`waiting`, `interrupted`, `done`,
 *    `not-started`) comes back unchanged. 2.2.43 (M66 `ewp8o2w6`): a run in
 *    the start queue whose dequeue has not begun is cancelled (`cancelled:
 *    true`); a head past its decided start gets `cancelTooLate: true`. Rendered on `rest`
 *    (`POST /api/workflow-runs/:id/stop`) and `cli` (`c4s stop-workflow`).
 *
 * The declarations of both live here so that every rendering takes the same
 * summary, input shape and codes.
 */
import { z } from 'zod';

export const RUN_WORKFLOW_SUMMARY =
  'Starts a new workflow run over an input or resumes an existing one, also with the answer to its `waiting`, and returns before the loop runs its first step.';

export const STOP_WORKFLOW_SUMMARY =
  'Stops a running workflow run at the next checkpoint of its loop, or cancels a run in the start queue (`cancelled: true`; a queue head past its decided start gives `cancelTooLate: true`); a run without a loop in process (`waiting`, `interrupted`, `done`, `not-started`) comes back unchanged.';

/**
 * `run_workflow`: the Workflow project id (`workflowProject`) with its input,
 * settings and description version (a new run, `new` for the next run of the
 * same input), or the run's id (a resume), with `answer` for the answer to its
 * `waiting`. Exactly one of `workflowProject` and `id`.
 */
export const RUN_WORKFLOW_INPUT_SCHEMA = {
  workflowProject: z
    .string()
    .min(1)
    .optional()
    .describe('2.1.129: the id of the Workflow project whose description the new run executes, over `input`. Not together with `id`.'),
  input: z
    .object({
      kind: z
        .string()
        .min(1)
        .optional()
        .describe('The kind of the input artifact; omitted, the kind of the `artifact` input of the description.'),
      projectId: z.string().min(1).describe('The project of the input artifact.'),
      path: z.string().min(1).describe('The input artifact\'s path in its root.'),
    })
    .optional()
    .describe('The run\'s input; required with `workflowProject`.'),
  settings: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('With `workflowProject`: the values of the description\'s `settings` keys; a key not given takes its `default`.'),
  draft: z.boolean().optional().describe('With `workflowProject`: a draft run from the Workflow project\'s working tree. Not together with `releaseSha`.'),
  releaseSha: z
    .string()
    .min(1)
    .optional()
    .describe('With `workflowProject`: the marker SHA of a release to read the description from, instead of the latest release.'),
  new: z.boolean().optional().describe('With `workflowProject`: start the next run of the same input, with a suffixed id.'),
  id: z.string().min(1).optional().describe('The run\'s id — resumes it. Not together with `workflowProject`.'),
  answer: z.string().min(1).optional().describe('With `id`: the answer to the run\'s current `waiting`.'),
};

/** `stop_workflow`: the run's id. */
export const STOP_WORKFLOW_INPUT_SCHEMA = {
  id: z.string().min(1).describe('The workflow run\'s id.'),
};

/** The codes of `run_workflow`, as its record lists them. */
export const RUN_WORKFLOW_ERROR_CODES = [
  'WORKFLOW_RUNNING',
  // 2.2.43 (M66 `yevhwzus`): a run with a live entry in the start queue, declared right after `WORKFLOW_RUNNING`.
  'WORKFLOW_RUN_DEFERRED',
  'WORKFLOW_DONE',
  'WORKFLOW_DIR_IGNORED',
  'WORKFLOW_HEAD_MOVED',
  'WORKFLOW_NOT_FOUND',
  // 2.1.129 (M66 `1rjdg8u6`): the registry's availability reasons, the settings and the file version.
  'WORKFLOW_NOT_RELEASED',
  'RELEASE_CONTENT_UNAVAILABLE',
  'WORKFLOW_DESCRIPTION_INVALID',
  'WORKFLOW_SETTING_INVALID',
  'WORKFLOW_RUN_UNSUPPORTED',
  'WORKFLOW_INPUT_NOT_FOUND',
  'ANSWER_REQUIRED',
  'ANSWER_NOT_EXPECTED',
  'WORKFLOW_RUN_NOT_FOUND',
  // 2.1.193 (M66 `drq85i8v`): the agent's channel (`dispatch-tools`) on a run not dispatched from the turn's project.
  // `PROJECT_NOT_READY` of the record is a project-addressing code, declared once in `error-codes.ts`.
  'WORKFLOW_RUN_NOT_DISPATCHED',
  // 2.2.18 (M44 `sf7rtxwi`): no `PLAN_MODE_DELEGATION_DENIED` — the plan-mode turn modifier
  // takes the tool off a turn in effective plan mode, so the operation has no plan-mode refusal.
] as const;

/** The codes of `stop_workflow`, as its record lists them (2.1.193: and the agent channel's refusal). */
export const STOP_WORKFLOW_ERROR_CODES = ['WORKFLOW_RUN_NOT_FOUND', 'WORKFLOW_RUN_NOT_DISPATCHED'] as const;

/**
 * 2.1.198 (M66 `vk0kul02`) — the two reads of a workflow run, records
 * `get-run-overview` and `get-run-diff`, class `read`. Their summaries are the
 * records' `podsumowanie`, verbatim.
 */
export const GET_RUN_OVERVIEW_SUMMARY =
  'Zwraca przegląd przebiegu workflow: spis instancji węzłów ze statusami i rozmiarem, ich wyniki w zakresie ścieżki i jawne ucięcie ponad budżet.';

export const GET_RUN_DIFF_SUMMARY =
  'Zwraca różnicę, którą przebieg workflow wniósł do repozytorium commitów, w całości albo dla jednej instancji węzła.';

/** The `scope` parameter's text of `get_run_overview`, verbatim from the record. */
export const GET_RUN_OVERVIEW_SCOPE_DESCRIPTION =
  'Instance path prefix, or a list of them, e.g. `waves[0]/units[2]`. An instance is in scope when its path equals the prefix or continues it with `/` or `[`, so `stages[1]` does not cover `stages[10]` and `review` does not cover `reviewOn`. Returns the instances in scope of any prefix, with the run header cut down to `id`, `state` and `cursor`. The list holds at most `MAX_ANCHORS_PER_CALL` prefixes; an empty list or a longer one is refused with `INVALID_ARGUMENT`, whose message states the limit. Omit for the whole run.';

/**
 * `get_run_overview`: the shape `workflow-tools.get_run_overview` takes — the
 * tool passes this very object, so the row and the tool share one schema. The
 * run is no argument here — in `internal` it comes from the thread's step pin,
 * on `rest` / `cli` from the route / the positional argument.
 */
export const GET_RUN_OVERVIEW_INPUT_SCHEMA = {
  scope: z.union([z.string(), z.array(z.string())]).optional().describe(GET_RUN_OVERVIEW_SCOPE_DESCRIPTION),
  stat: z
    .boolean()
    .optional()
    .default(false)
    .describe('Return only the instance rows (`path`, `status`, `size`, counters) without their content.'),
};

/**
 * `get_run_diff`: the shape `workflow-tools.get_run_diff` takes — the tool
 * passes this very object; the run as for `get_run_overview`.
 */
export const GET_RUN_DIFF_INPUT_SCHEMA = {
  scope: z
    .string()
    .optional()
    .describe(
      'Instance path prefix, e.g. `waves[0]/units[2]`. Limits the diff to the run\'s commits made inside that instance and, while the run is still inside it, the uncommitted changes. Omit for the whole run.',
    ),
  stat: z.boolean().optional().default(false).describe('Return only `files[]` with line counts, without the diff text.'),
  fromPath: z.string().optional().describe('Continue a truncated diff from this file — the `nextPath` of the previous answer.'),
};

/**
 * 2.2.10 (mcp-tool `workflow-tools-get-run-input`, M36 `9ughe5kw`) — the
 * shape `workflow-tools.get_run_input` takes: the seven parameters of the
 * artifact read contract, each with the record's description verbatim. The
 * catalog row of `get_run_input` takes this very object, so the row and the
 * tool share one schema. The run and its input are no argument: they come
 * from the thread's step pin.
 *
 * The bounds are NOT in the schema: a bad window, an empty or too long list,
 * a bad `offset` and `stat` together with a pattern are the contract's
 * `INVALID_ARGUMENT` (`readArtifact`), not the transport's input-validation
 * error.
 */
const GET_RUN_INPUT_WINDOW = z.object({ start: z.number(), end: z.number(), offset: z.number().optional() });

export const GET_RUN_INPUT_INPUT_SCHEMA = {
  range: z
    .union([GET_RUN_INPUT_WINDOW, z.array(GET_RUN_INPUT_WINDOW)])
    .optional()
    .describe(
      'Scope: one window { start, end, offset? } or a list of windows, 1-based and inclusive, counted over the whole file including frontmatter. It narrows every view — content, outline and hits. Overlapping windows are merged. Take `offset` only from `truncationHint`. A start past the end of the file is refused with the file size.',
    ),
  stat: z
    .boolean()
    .optional()
    .describe('Return the outline of the scope instead of its content. Not together with `query` or `regex`.'),
  query: z.string().optional().describe('Case-insensitive phrase; returns hits instead of content.'),
  regex: z
    .string()
    .optional()
    .describe(
      'Regular expression matched per line, case-insensitively; returns hits instead of content. A pattern that can only match across lines is refused.',
    ),
  limit: z.number().optional().describe('Page size of the hit list.'),
  offset: z.number().optional().describe('Position in the hit list; take the next one from `truncationHint`.'),
  hash: z
    .string()
    .optional()
    .describe('`hash` from an earlier response. If the content differs, the call is refused with CONTENT_CHANGED carrying the current hash.'),
};

/**
 * The codes of `get_run_overview`, as its record lists them: every code of any
 * channel — `WORKFLOW_RUN_NOT_DISPATCHED` and `PROJECT_NOT_READY` are the
 * `dispatch-tools` rendering's (explicit run and `project`).
 */
export const GET_RUN_OVERVIEW_ERROR_CODES = [
  'WORKFLOW_RUN_NOT_FOUND',
  'WORKFLOW_RUN_NOT_DISPATCHED',
  'SCOPE_NOT_FOUND',
  'INVALID_ARGUMENT',
  'PROJECT_NOT_READY',
] as const;

/** The codes of `get_run_diff`, as its record lists them. */
export const GET_RUN_DIFF_ERROR_CODES = ['WORKFLOW_RUN_NOT_FOUND', 'SCOPE_NOT_FOUND'] as const;

/**
 * 2.2.10 (spec-operation `get-run-input`, M66 `vk0kul02`) — the read of a
 * run's input artifact, class `read`. The summary is the record's
 * `podsumowanie`, verbatim.
 */
export const GET_RUN_INPUT_SUMMARY =
  'Zwraca węzłowi nagłówek artefaktu wejścia jego przebiegu i — według kontraktu odczytu artefaktu — jego treść, konspekt albo trafienia.';

/**
 * The codes of `get_run_input`, as its record lists them: `INPUT_NOT_FOUND`
 * (the artifact is absent from the run's start commit) and the artifact read
 * contract's `INVALID_ARGUMENT` and `CONTENT_CHANGED` (M36 `0htz88vj`).
 */
export const GET_RUN_INPUT_ERROR_CODES = ['INPUT_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED'] as const;

/**
 * 2.2.10 (spec-operation `get-my-step`, M66 `vk0kul02`) — the node's read of
 * its own instance, class `read`. The summary is the record's `podsumowanie`,
 * verbatim.
 */
export const GET_MY_STEP_SUMMARY =
  'Zwraca węzłowi jego instancję: ścieżkę, węzeł, elementy obejmujących list `forEach`, rundę pętli i ostatni przyjęty wynik.';

/**
 * The codes of `get_my_step`: none — the record's `kodyBledow` is `n/d`. The
 * run and the instance come from the thread's step pin, and a thread without
 * the pin has no such tool in its turn (M66 `8icfbtzp`), so the operation has
 * no state in which it refuses.
 */
export const GET_MY_STEP_ERROR_CODES: readonly string[] = [];

/**
 * 2.2.10 (spec-operation `submit-result`, M66 `vk0kul02`) — the node's hand-over
 * of its instance's result, which the run's loop writes into the run file. The
 * summary is the record's `podsumowanie`, verbatim.
 */
export const SUBMIT_RESULT_SUMMARY =
  'Oddaje silnikowi wynik instancji węzła, który pętla przebiegu zapisuje w pliku przebiegu.';

/**
 * `submit_result`'s input: the result, `status` plus the fields of the node's
 * result schema. The instance and its schema come from the thread's step pin
 * (rule `explicit-addressing` excluded), so no address is a parameter.
 */
export const SUBMIT_RESULT_INPUT_SCHEMA = {
  result: z
    .object({})
    .passthrough()
    .describe(
      "Your node's result: `status` (`finished` | `stopped-early`) plus the fields of the result schema from your first message.",
    ),
};

/**
 * The codes of `submit_result`, as its record lists them: a second valid
 * result in the same turn is `RESULT_ALREADY_SUBMITTED`, and the result
 * accepted before stays as it was. A result against the schema is no refusal:
 * it answers `{ accepted: false, problems }` (M66 `4wjznbrz`).
 */
export const SUBMIT_RESULT_ERROR_CODES = ['RESULT_ALREADY_SUBMITTED'] as const;

/**
 * 2.2.10 (spec-operation `validate-result`, M66 `vk0kul02`) — the node's check
 * of a draft result against the schema `submit_result` uses, without handing
 * it over. The summary is the record's `podsumowanie`, verbatim.
 */
export const VALIDATE_RESULT_SUMMARY =
  'Sprawdza szkic wyniku węzła wobec schematu, którego użyje oddanie wyniku, bez oddawania go.';

/**
 * `validate_result`'s input: the draft, in the shape `submit_result` takes. The
 * schema comes from the instance's step pin, so no address is a parameter.
 */
export const VALIDATE_RESULT_INPUT_SCHEMA = {
  result: z
    .object({})
    .passthrough()
    .describe('Draft result, in the same shape you would pass to submit_result.'),
};

/**
 * The codes of `validate_result`: none — the record's `kodyBledow` is `n/d`. A
 * draft against the schema is the operation's result (every problem at once),
 * not a refusal, and a thread without the pin has no such tool in its turn
 * (M66 `8icfbtzp`), so the operation has no state in which it refuses.
 */
export const VALIDATE_RESULT_ERROR_CODES: readonly string[] = [];
