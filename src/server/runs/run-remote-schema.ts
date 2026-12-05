import { z } from 'zod';

/**
 * mcp-tool `run-tools-run-remote` — the wire contract of `run_remote`: its
 * parameters, verbatim from the record. The master computes `repo`, `home`,
 * `baseSha`, `command`, `task` and `private`, so none of them is a parameter.
 * Shared by the catalog row (`core-operations.ts`) and the `run-tools` server.
 *
 * 2.1.116 (M55 `ffb3rhrs`, `7afo6tc0`): a Remote Run executes only a workflow
 * run — the first order names the workflow and its input artifact (with the
 * artifact's project when the workflow's `Wejście` needs one) and may ask for a
 * fresh run with `new`; `prompt`, `planPath`, `agent`, `notes` and `model` are
 * no parameters any more, and the operation refuses `prompt`, `planPath` and
 * `agent` with `INVALID_ARGS`.
 */
export const RUN_REMOTE_INPUT_SCHEMA = {
  workflow: z
    .string()
    .optional()
    .describe('Name of the workflow to run, from the workflow registry. Required without `fromRunId`; not together with it.'),
  artifact: z
    .string()
    .optional()
    .describe(
      'Input artifact of the workflow, as its input declaration expects — e.g. the plan file name for `plan-execution`. Required without `fromRunId`; not together with it.',
    ),
  projectId: z.string().optional().describe('Project of the Remote Run. Defaults to the current project. Not together with `fromRunId`.'),
  inputProjectId: z
    .string()
    .optional()
    .describe("Project of the artifact, when the workflow's input declaration needs one. Not together with `fromRunId`."),
  fromRunId: z
    .string()
    .optional()
    .describe(
      'Id of a finished Remote Run to continue; resumes its workflow run from its result. Not together with `workflow`, `artifact`, `projectId`, `inputProjectId` or `new`.',
    ),
  instruction: z
    .string()
    .optional()
    .describe(
      "The human's answer to the question the parent's workflow run is waiting on; omit to resume without an answer. Only with `fromRunId`.",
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
  'Starts a Remote Run on a runner host: a run of the named workflow over its input artifact, executed on a remote machine the same way `c4s run-workflow` runs it locally. Use it when the user asks to execute a workflow remotely (Remote execution) — for the plan attached to the thread that is the `plan-execution` workflow with that plan\'s file name as `artifact` — or when the user asks to continue a Remote Run whose workflow run is waiting or did not finish. Remote Run executes workflows only: the tool does not accept `prompt`, `planPath` or `agent`, and a call with any of them is refused. The call returns as soon as the host accepts the Remote Run; it does not wait for it to finish. In a project with a `pages` root the result reaches the master as a shadow that a human accepts in Releases → Shadows. Use get_run later to report its state.';

export const RUN_REMOTE_SUMMARY =
  'Zleca Remote Run: przebieg wskazanego workflowu na hoście runnera, wykonany tak samo jak lokalnie, i wraca, zanim Remote Run się skończy.';
