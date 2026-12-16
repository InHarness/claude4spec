import { z } from 'zod';

/**
 * mcp-tool `run-tools-run-remote` — the wire contract of `run_remote`: its
 * parameters, verbatim from the record. The master computes `repo`, `home`,
 * `baseSha`, `command`, `task` and `private`, so none of them is a parameter.
 * Shared by the catalog row (`core-operations.ts`) and the `run-tools` server.
 *
 * 2.1.116 (M55 `ffb3rhrs`, `7afo6tc0`): a Remote Run executes only a workflow
 * run — the first order names the workflow and its input artifact and may ask
 * for a fresh run with `new`; `prompt`, `planPath`, `agent`, `notes` and `model` are
 * no parameters any more, and the operation refuses `prompt`, `planPath` and
 * `agent` with `INVALID_ARGS`.
 *
 * 2.1.121 (M55 `ffb3rhrs`, `7afo6tc0`): `inputProjectId` is gone — the
 * artifact's project is always the Remote Run's project (`projectId`).
 *
 * 2.1.129 (M55 `gwi3zty5`, `e9ce6072`): `workflow` is the id of a Workflow
 * project, run in the version of its latest release, whose marker the master
 * resolves (so no parameter names it); `settings` carries the values of the
 * description's settings. `draft` and `releaseSha` are no parameters, and the
 * operation refuses them with `INVALID_ARGS`.
 *
 * 2.1.149 (M55 `yckf19t3`): `instruction` only for a parent whose handoff
 * `runState` is `waiting`; the operation refuses the other cases before the
 * registry row (`WORKFLOW_DONE`, `ANSWER_REQUIRED`, `ANSWER_NOT_EXPECTED`).
 *
 * 2.1.193 (M55 `a7zq1uuk`): `fromRunId` only of a chain dispatched from this
 * project (`RUN_NOT_DISPATCHED` otherwise); `instruction` is the answer, not
 * necessarily the human's.
 */
export const RUN_REMOTE_INPUT_SCHEMA = {
  workflow: z
    .string()
    .optional()
    .describe('Id of the Workflow project whose workflow to run, from the workflow registry. Required without `fromRunId`; not together with it.'),
  artifact: z
    .string()
    .optional()
    .describe(
      'Input artifact of the workflow, as its input declaration expects — e.g. the plan file name for a plan-execution workflow. Required without `fromRunId`; not together with it.',
    ),
  // The values are judged by the operation (a string each, no result-file marker), not by the schema.
  settings: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Values of the workflow's declared settings, as an object of setting key to value, e.g. { \"maxRounds\": \"3\" }. Pass only values the user asks for; an omitted key takes the workflow's default. Not together with `fromRunId`: a continuation keeps the settings of its parent.",
    ),
  projectId: z.string().optional().describe('Project of the Remote Run. Defaults to the current project. Not together with `fromRunId`.'),
  fromRunId: z
    .string()
    .optional()
    .describe(
      'Id of a finished Remote Run to continue; resumes its workflow run from its result. Only a run whose chain was dispatched from this project. Not together with `workflow`, `artifact`, `settings`, `projectId` or `new`.',
    ),
  instruction: z
    .string()
    .optional()
    .describe(
      "The answer to the question the parent's workflow run is waiting on. Only when the parent's `handoff.runState` is `waiting`; omit it for an interrupted run, which resumes without an answer. Only with `fromRunId`.",
    ),
  new: z
    .boolean()
    .optional()
    .describe(
      'Start a new workflow run for this input instead of resuming the one recorded for it. Pass it only when the user asks for a fresh run. Not together with `fromRunId`.',
    ),
  host: z
    .string()
    .optional()
    .describe(
      "Local id of the runner host. Omit when exactly one connected host offers Remote Runs; with several, the call is refused with the list of hosts to choose from. With `fromRunId`, omit to use the parent's host.",
    ),
  timeoutMinutes: z
    .number()
    .optional()
    .describe(
      'Remote Run time limit in minutes. Omit to use the host default; pass it only when the user names a limit. The host enforces its own upper bound.',
    ),
};

export const RUN_REMOTE_DESCRIPTION =
  "Starts a Remote Run on a runner host: a run of the workflow of the named Workflow project, in the version of that project's latest release, over its input artifact, executed on a remote machine the same way `c4s run-workflow` runs it locally. Use it when the user asks to execute a workflow remotely (Remote Run) — for the plan attached to this thread, that is the plan-execution workflow whose Workflow project the user names, with that plan's file name as `artifact` — or when the user asks to continue a Remote Run whose workflow run is waiting or did not finish. Remote Run executes released workflows only: the tool does not accept `prompt`, `planPath`, `agent`, `draft` or `releaseSha`, and a call with any of them is refused. A Workflow project without a release is refused; tell the user it has to be released first. The call returns as soon as the host accepts the Remote Run; it does not wait for it to finish. The result reaches the master as a shadow of the workspace, which a human reviews and accepts on the Shadows screen. Use get_run later to report its state.";

export const RUN_REMOTE_SUMMARY =
  'Zleca Remote Run: przebieg workflowu projektu Workflow z jego najnowszego wydania na hoście runnera, tak samo jak lokalnie; wraca przed końcem Remote Runu.';
