import type { ParsedArgs } from '../args.js';
import { repeatedStrings } from '../args.js';
import { delegateGet } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 * `c4s run-overview` — 2.1.134, M66 (Workflow Runs), CLI, cli-command
 * `run-overview`: the `cli` channel of the overview of a workflow run.
 *
 *   c4s run-overview <id> [--scope <instance path>]... [--stat]
 *
 * One `GET /api/workflow-runs/:id?view=operation` — always with
 * `view=operation`, so the terminal gets the operation's projection with its
 * response budget, never the screen's view. `--scope` repeats (sent as the
 * repeated `scope` key, every value as written: an empty value or a list
 * longer than `MAX_ANCHORS_PER_CALL` is the operation's `INVALID_ARGUMENT`,
 * judged by the server); `--stat` asks for the instance rows alone, with
 * `status` and `size`, without `result`.
 *
 * A prefix covers an instance whose path equals it or continues it with `/` or
 * `[`: `stages[1]` does not cover `stages[10]`, `review` does not cover
 * `reviewOn`.
 *
 * The payload is printed as the server answered it, except the
 * `truncationHint` of a cut answer: the route writes it in the `rest` form
 * (`GET /api/workflow-runs/<id>?view=operation&scope=…`), and this channel
 * rewrites that call into the `c4s run-overview <id> --scope …` it can run.
 */
export async function runRunOverview(args: ParsedArgs): Promise<void> {
  const id = runIdOf(args, 'run-overview');
  const scope = repeatedStrings(args, 'scope');
  const stat = booleanFlag(args, 'stat');
  const data = ((await delegateGet(
    args,
    `/workflow-runs/${encodeURIComponent(id)}`,
    { view: 'operation', scope, stat },
    { lists: 'repeat' },
  )) ?? {}) as { truncationHint?: unknown };
  writeOutput(
    typeof data.truncationHint === 'string' ? { ...data, truncationHint: toCliOverviewHint(data.truncationHint) } : data,
    args,
  );
}

/** The one positional of a run command: the run id. */
export function runIdOf(args: ParsedArgs, command: string): string {
  if (args.positional.length !== 1) {
    throw new CliError(
      'INVALID_ARGS',
      args.positional.length === 0
        ? `${command} takes the run id`
        : `${command} takes one run id, got ${args.positional.length}: ${args.positional.join(' ')}`,
      `run \`c4s ${command} <id>\` — the id is the run file name without \`.json\``,
    );
  }
  return args.positional[0]!;
}

/**
 * A boolean flag: `--stat`, `--stat=true` → `true`; absent or `--stat=false` →
 * `undefined` (the parameter stays absent). Any other value is refused rather
 * than read as one of the two.
 */
export function booleanFlag(args: ParsedArgs, flag: string): true | undefined {
  const v = args.flags.get(flag);
  if (v === undefined || v === 'false') return undefined;
  if (v === true || v === 'true') return true;
  throw new CliError('INVALID_ARGS', `--${flag} takes no value (or =true / =false), got '${String(v)}'`);
}

/**
 * A value as one single-quoted shell word — the form the operation's own `cli`
 * hint uses (`--scope 'waves[0]/units[2]'`), so `[` and `]` never glob.
 */
function shellWord(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The hint of a cut overview, with every `rest` read-on call
 * (`` `GET /api/workflow-runs/<id>?view=operation[&stat=true]&scope=…` ``)
 * rewritten into the `c4s run-overview` call of this channel. Prose and any
 * other code span are left alone.
 */
export function toCliOverviewHint(hint: string): string {
  return hint.replace(/`GET \/api\/workflow-runs\/([^?`]+)\?([^`]*)`/g, (whole, rawId: string, query: string) => {
    let id: string;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      return whole;
    }
    const params = new URLSearchParams(query);
    if (params.get('view') !== 'operation') return whole;
    const stat = params.get('stat') === 'true' ? ' --stat' : '';
    const scope = params
      .getAll('scope')
      .map((s) => ` --scope ${shellWord(s)}`)
      .join('');
    return `\`c4s run-overview ${id}${stat}${scope}\``;
  });
}

export const runOverviewCommand: CliCommandContribution = {
  name: 'run-overview',
  executionMode: 'server-delegating',
  // 2.1.198 (M66 `vk0kul02`): the `cli` channel of the catalog operation `get_run_overview`.
  operation: 'get_run_overview',
  output: {
    unit: 'one workflow run: its header and its node instances in execution order',
    fields: ['id', 'state', 'cursor', 'nodes', 'truncated', 'truncationHint'],
  },
  flags: ['scope', 'stat'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'INVALID_ARGUMENT', 'VALIDATION', 'WORKFLOW_RUN_NOT_FOUND', 'SCOPE_NOT_FOUND'],
  handler: (args) => runRunOverview(args),
};
