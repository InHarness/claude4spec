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
 *    without a loop in process comes back unchanged. Rendered on `rest`
 *    (`POST /api/workflow-runs/:id/stop`) and `cli` (`c4s stop-workflow`).
 *
 * The declarations of both live here so that every rendering takes the same
 * summary, input shape and codes.
 */
import { z } from 'zod';

export const RUN_WORKFLOW_SUMMARY =
  'Starts a new workflow run over an input or resumes an existing one, also with the answer to its `waiting`, and returns before the loop runs its first step.';

export const STOP_WORKFLOW_SUMMARY =
  'Stops a running workflow run at the next checkpoint of its loop; a run without a loop in process comes back unchanged.';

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
] as const;

/** The codes of `stop_workflow`, as its record lists them (2.1.193: and the agent channel's refusal). */
export const STOP_WORKFLOW_ERROR_CODES = ['WORKFLOW_RUN_NOT_FOUND', 'WORKFLOW_RUN_NOT_DISPATCHED'] as const;
