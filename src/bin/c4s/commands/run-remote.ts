import { optionalString, repeatedStrings, type ParsedArgs } from '../args.js';
import { delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 * `c4s run-remote` — 2.1.193, M55 (Remote Runs), CLI (L14 `uvihvstj`),
 * cli-command `run-remote`: the `cli` channel of the catalog operation
 * `run_remote` (M55 `7afo6tc0`). The surface of an operator in a terminal and
 * of an external coding agent; the mount rule of the agent's channel (`7bo43wak`)
 * does not apply to it.
 *
 *   c4s run-remote --workflow <id> --artifact <artefakt> [--set <klucz>=<wartość>]... [--new]
 *                  [--host <id>] [--timeout <min>]
 *   c4s run-remote --from-run <runId> [--instruction <tekst>] [--host <id>] [--timeout <min>]
 *
 * One `POST /api/projects/:id/runs` (endpoint `post-api-runs`) in the project
 * of the command (`--project`): a first order, or a continuation of the Remote
 * Run `--from-run` — whose parent must belong to that project
 * (`RUN_PARENT_NOT_FOUND`). Without `--host` the server picks the one connected
 * host with `runs` (a first order) or the parent's host (a continuation). An
 * answer (`--instruction`) goes to the child's argv with `--answered-by user`.
 * Prints `{ runId, host, warnings?, unconfirmed? }` and returns before the
 * Remote Run ends.
 *
 * Argv the command can judge alone is refused locally with
 * `RUN_REMOTE_ARGS_CONFLICT`, before the server is addressed: `--from-run`
 * with `--workflow`, `--artifact`, `--set` or `--new`; `--instruction` without
 * `--from-run`; neither `--from-run` nor `--workflow`. Every other refusal is
 * the server's, passed through 1:1.
 */
export const RUN_REMOTE_ARGS_CONFLICT = 'RUN_REMOTE_ARGS_CONFLICT' as const;

const FIX =
  'give `--workflow` with `--artifact` for a first order or `--from-run <runId>` for a continuation, not both; `--instruction` only with `--from-run`';

/** The body of `POST /api/runs` (dto `remote-run-request`) from argv, judged locally first. */
export function runRemoteBody(args: ParsedArgs): Record<string, unknown> {
  const fromRun = optionalString(args, 'from-run');
  const workflow = optionalString(args, 'workflow');
  const artifact = optionalString(args, 'artifact');
  const sets = repeatedStrings(args, 'set');
  const isNew = args.flags.get('new') === true;
  const instruction = optionalString(args, 'instruction');
  const host = optionalString(args, 'host');
  const timeoutRaw = optionalString(args, 'timeout');

  if (fromRun !== undefined) {
    const extra = [
      workflow !== undefined ? '--workflow' : null,
      artifact !== undefined ? '--artifact' : null,
      sets !== undefined ? '--set' : null,
      isNew ? '--new' : null,
    ].filter((f): f is string => f !== null);
    if (extra.length > 0) {
      throw new CliError(RUN_REMOTE_ARGS_CONFLICT, `${extra.join(', ')} ${extra.length > 1 ? 'do' : 'does'} not go with --from-run`, FIX);
    }
  } else {
    if (instruction !== undefined) throw new CliError(RUN_REMOTE_ARGS_CONFLICT, '--instruction goes only with --from-run', FIX);
    if (workflow === undefined) throw new CliError(RUN_REMOTE_ARGS_CONFLICT, 'give --workflow <id> or --from-run <runId>', FIX);
  }

  let timeoutMinutes: number | undefined;
  if (timeoutRaw !== undefined) {
    const n = Number(timeoutRaw);
    if (!/^\d+(\.\d+)?$/.test(timeoutRaw.trim()) || !Number.isFinite(n)) {
      throw new CliError('INVALID_ARGS', `--timeout must be a number of minutes, got '${timeoutRaw}'`);
    }
    timeoutMinutes = n;
  }

  let settings: Record<string, string> | undefined;
  if (sets !== undefined) {
    settings = {};
    for (const entry of sets) {
      const eq = entry.indexOf('=');
      if (eq <= 0) throw new CliError('INVALID_ARGS', `--set takes <key>=<value>, got '${entry}'`);
      const key = entry.slice(0, eq);
      if (Object.hasOwn(settings, key)) throw new CliError('INVALID_ARGS', `--set gives the key '${key}' twice`);
      settings[key] = entry.slice(eq + 1);
    }
  }

  return {
    ...(fromRun !== undefined ? { fromRunId: fromRun } : {}),
    ...(instruction !== undefined ? { instruction } : {}),
    // Without `--from-run` the server judges a missing artifact (`INVALID_ARGS`).
    ...(workflow !== undefined ? { workflow } : {}),
    ...(artifact !== undefined ? { artifact } : {}),
    ...(settings !== undefined ? { settings } : {}),
    ...(isNew ? { new: true } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
  };
}

export async function runRunRemote(args: ParsedArgs): Promise<void> {
  if (args.positional.length > 0) {
    throw new CliError('INVALID_ARGS', `run-remote takes no positional argument, got: ${args.positional.join(' ')}`, FIX);
  }
  const body = runRemoteBody(args);
  const started = ((await delegatePost(args, '/runs', body)) ?? {}) as Record<string, unknown>;
  writeOutput(
    {
      runId: started.runId,
      host: started.host,
      ...(started.warnings !== undefined ? { warnings: started.warnings } : {}),
      ...(started.unconfirmed === true ? { unconfirmed: true } : {}),
    },
    args,
  );
}

export const runRemoteCommand: CliCommandContribution = {
  name: 'run-remote',
  executionMode: 'server-delegating',
  operation: 'run_remote',
  output: { unit: 'one Remote Run ordered on a runner host', fields: ['runId', 'host', 'warnings', 'unconfirmed'] },
  flags: ['workflow', 'artifact', 'set', 'new', 'from-run', 'instruction', 'host', 'timeout'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', RUN_REMOTE_ARGS_CONFLICT],
  handler: (args) => runRunRemote(args),
};
