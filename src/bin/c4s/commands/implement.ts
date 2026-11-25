import { optionalString, type ParsedArgs } from '../args.js';
import { delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 * `c4s implement` — 2.1.103, M65 (Brief Implementation), CLI (L14 `w10lobd7`),
 * cli-command `implement`.
 *
 *   c4s implement <brief> --spec-project <id> [--new]
 *   c4s implement --resume <implementationId> [--answer <text>]
 *
 * Orders the code project's server to start or resume the implementation of a
 * brief, and ends without waiting for the result: one `POST /api/implementations`
 * on the code project's server (`--project`, default the walk-up from the code
 * repository), which answers `202` before the loop's first step. Prints the
 * implementation's `id` and its `state` at the moment of the order.
 *
 * It is an HTTP client and nothing else (M11 `m11dcore`, "Tura spoza silnika"):
 * the loop runs its role turns in the server through M05's server function, so
 * this command does not use the turn engine of `ask` / `agent`, opens no thread,
 * runs no turn and waits for none — the engine's wait limit does not apply.
 *
 * The argv combinations are checked here, before the server is addressed
 * (`IMPLEMENT_ARGS_CONFLICT`); every other refusal is the server's
 * (`IMPLEMENTATION_RUNNING`, `SPEC_PROJECT_NOT_CONFIRMED`, …), passed through.
 * Mode `server-delegating` without a catalog operation: M65 owns none
 * (`NON_CATALOG_DELEGATING`).
 */
export const IMPLEMENT_ARGS_CONFLICT = 'IMPLEMENT_ARGS_CONFLICT' as const;

const FIX = 'give a brief with --spec-project (`c4s implement <brief> --spec-project <id>`) or --resume <id> (`c4s implement --resume <id> [--answer <text>]`)';

export async function runImplement(args: ParsedArgs): Promise<void> {
  const body = implementRequest(args);
  const result = (await delegatePost(args, '/implementations', body)) as { id?: unknown; state?: unknown };
  writeOutput({ id: result.id, state: result.state }, args);
}

/** The body of `POST /api/implementations` from argv; refuses a conflicting combination locally. */
export function implementRequest(
  args: ParsedArgs,
): { brief: { projectId: string; path: string }; new?: true } | { id: string; answer?: string } {
  if (args.positional.length > 1) {
    throw new CliError('INVALID_ARGS', `implement takes one brief path, got ${args.positional.length}: ${args.positional.join(' ')}`, FIX);
  }
  const brief = args.positional[0];
  const resume = optionalString(args, 'resume');
  const answer = optionalString(args, 'answer');
  const specProject = optionalString(args, 'spec-project');
  const isNew = args.flags.get('new') === true;

  if (brief !== undefined && resume !== undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'a brief and --resume are mutually exclusive', FIX);
  }
  if (answer !== undefined && resume === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, '--answer goes only with --resume', FIX);
  }
  if (resume !== undefined) {
    // ASSUMPTION:implement-resume-flags — the record ties `--spec-project` to the
    // brief and `--new` to a new implementation; with --resume they would be
    // ignored, so they are refused under the record's one conflict code.
    if (specProject !== undefined || isNew) {
      throw new CliError(IMPLEMENT_ARGS_CONFLICT, '--spec-project and --new go with a brief, not with --resume', FIX);
    }
    return { id: resume, ...(answer !== undefined ? { answer } : {}) };
  }
  if (brief === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'give a brief or --resume <id>', FIX);
  }
  if (specProject === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'a brief requires --spec-project <id>', FIX);
  }
  return { brief: { projectId: specProject, path: brief }, ...(isNew ? { new: true as const } : {}) };
}

export const implementCommand: CliCommandContribution = {
  name: 'implement',
  executionMode: 'server-delegating',
  output: { unit: 'one ordered implementation', fields: ['id', 'state'] },
  flags: ['spec-project', 'resume', 'answer', 'new'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'IMPLEMENT_ARGS_CONFLICT',
    'IMPLEMENTATION_RUNNING',
    'IMPLEMENTATION_DONE',
    'IMPLEMENTATION_NOT_FOUND',
    'IMPLEMENTATIONS_DIR_IGNORED',
    'WORKTREE_NOT_CLEAN',
    'HEAD_MOVED',
    'SPEC_PROJECT_NOT_CONFIRMED',
    'ANSWER_NOT_EXPECTED',
    'ANSWER_REQUIRED',
    'BRIEF_NOT_FOUND',
    'BRIEF_FILE_NAME_INVALID',
  ],
  handler: runImplement,
};
