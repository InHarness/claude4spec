import type { ParsedArgs } from '../args.js';
import { optionalRawString } from '../args.js';
import { delegateGet } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import { booleanFlag, runIdOf } from './run-overview.js';

/**
 * `c4s run-diff` — 2.1.134, M66 (Workflow Runs), CLI, cli-command `run-diff`:
 * the `cli` channel of the diff of a workflow run.
 *
 *   c4s run-diff <id> [--scope <instance path>] [--stat] [--from-path <file>]
 *
 * One `GET /api/workflow-runs/:id/diff`. Without `--scope` the diff of the
 * whole run; with it, of the instances in scope. An instance is in scope when
 * its path equals the prefix or continues it with `/` or `[` — so
 * `--scope 'waves[0]'` covers `waves[0]/units[2]`, `--scope 'stages[1]'` does
 * NOT cover `stages[10]`, and `--scope review` does NOT cover `reviewOn`.
 * `--stat` prints only `files[]` with line counts; `--from-path` continues a
 * cut answer from its `nextPath`. The payload — `diff?`, `files[]`,
 * `truncated`, `nextPath?` — is printed as the server answered it.
 */
export async function runRunDiff(args: ParsedArgs): Promise<void> {
  const id = runIdOf(args, 'run-diff');
  for (const flag of ['scope', 'from-path']) {
    if ((args.multi.get(flag)?.length ?? 0) > 1) {
      throw new CliError(
        'INVALID_ARGUMENT',
        `run-diff: --${flag} given more than once — the diff takes one ${flag === 'scope' ? 'instance path prefix' : 'path'}`,
        flag === 'scope' ? 'pass --scope once; to read several instances, call run-diff once per prefix' : 'pass --from-path once',
      );
    }
  }
  const data = await delegateGet(args, `/workflow-runs/${encodeURIComponent(id)}/diff`, {
    scope: optionalRawString(args, 'scope'),
    stat: booleanFlag(args, 'stat'),
    fromPath: optionalRawString(args, 'from-path'),
  });
  writeOutput(data ?? {}, args);
}

export const runDiffCommand: CliCommandContribution = {
  name: 'run-diff',
  executionMode: 'server-delegating',
  // 2.1.198 (M66 `vk0kul02`): the `cli` channel of the catalog operation `get_run_diff`.
  operation: 'get_run_diff',
  output: {
    unit: 'the diff of one workflow run, or of its instances in scope',
    fields: ['diff', 'files', 'truncated', 'nextPath'],
  },
  flags: ['scope', 'stat', 'from-path'],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'INVALID_ARGUMENT', 'VALIDATION', 'WORKFLOW_RUN_NOT_FOUND', 'WORKFLOW_NOT_FOUND', 'SCOPE_NOT_FOUND'],
  handler: (args) => runRunDiff(args),
};
