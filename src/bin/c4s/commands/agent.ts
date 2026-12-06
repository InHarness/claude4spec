import type { ParsedArgs } from '../args.js';
import { optionalString, optionalStringList } from '../args.js';
import { CliError, type CliErrorCode } from '../errors.js';
import {
  AgentError,
  runAgent,
  type AgentContextType,
  type AgentMessage,
} from '../../../core/agent/run-agent.js';
import { parseEffortFlag, parseModelFlag } from '../model-flag.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 * `c4s agent` — generic synchronous agent turn over any thread context (M11).
 *
 * The verbose, developer-facing surface: defaults to `output: 'full'`, so it
 * prints every message of the turn (assistant text + reasoning + tool rows)
 * before the final answer. Cienki wrapper nad `runAgent(...)`; warstwa CLI to
 * parsowanie flag, mapowanie kodow bledow na `CliError`, formatowanie outputu.
 *
 *   c4s agent "<msg>"                          # a fresh thread of the default value (`Wejście: domyślny`)
 *   c4s agent "<msg>" --plan <planPath>        # new executor thread on an existing plan, only in a project with plans (—ct not needed)
 *   c4s agent "<msg>" --ct patch --patch <path>  # new patch thread on an existing patch (2.1.74)
 *   c4s agent "<msg>" --ct ask                 # an `ask` thread opened directly (not a consultation)
 *   c4s agent "<msg>" --ct <value>             # any value of the project's context-type registry
 *   c4s agent "<msg>" --ct brief --brief <path>       # attach-mode
 *   c4s agent "<msg>" --ct brief                      # create-mode, a brief without origin
 *   c4s agent "<msg>" --ct brief --spec <id> [--from <r>] --to <r> [--roots <r1,r2>]
 *                                                     # create-mode, origin in a window of that specification
 *   c4s agent "<msg>" --thread <id>            # continue (—ct not needed)
 *
 * The terse peer-consult shorthand lives in `ask.ts` (no `--ct`: the peer picks
 * its consultation value; output: 'final').
 */
export async function runAgentCmd(args: ParsedArgs): Promise<void> {
  const message = args.positional[0];
  if (!message || !message.trim()) {
    throw new CliError('INVALID_ARGS', 'message is required: c4s agent "<msg>"');
  }

  const threadId = optionalString(args, 'thread');
  const ct = optionalString(args, 'ct');
  if (args.flags.has('ct') && ct === undefined) {
    throw new CliError('INVALID_ARGS', '--ct needs a value of the project registry (got an empty value)');
  }
  const briefPath = optionalString(args, 'brief');
  // The mode predicate is now a single condition (`--brief` present → attach),
  // so an EMPTY `--brief` would silently fall through to create-mode and mint a
  // brief nobody asked for — exactly what `--brief "$UNSET_VAR"` produces in a
  // script. Presence with no value is an argument error, not a create request.
  if (args.flags.has('brief') && briefPath === undefined) {
    throw new CliError('INVALID_ARGS', '--brief needs a path (got an empty value)');
  }
  const planPath = optionalString(args, 'plan');
  if (args.flags.has('plan') && planPath === undefined) {
    throw new CliError('INVALID_ARGS', '--plan needs a path (got an empty value)');
  }
  const patchPath = optionalString(args, 'patch');
  if (args.flags.has('patch') && patchPath === undefined) {
    throw new CliError('INVALID_ARGS', '--patch needs a path (got an empty value)', 'pass --patch <path>');
  }
  const server = optionalString(args, 'server');
  // Absent `--effort` / `--model` → no field in the request; the server decides.
  const effort = parseEffortFlag(args);
  const model = parseModelFlag(args);
  const project = args.project;
  const workspace = args.workspace;

  // Create-mode flags (only meaningful for --ct brief); forwarded verbatim.
  // 2.1.121: `--spec` gives the brief an origin; `--from`/`--to`/`--roots`
  // belong to it (runAgent refuses them without `--spec`, and `--spec` without `--to`).
  const specFlag = optionalString(args, 'spec');
  const fromFlag = optionalString(args, 'from');
  const toFlag = optionalString(args, 'to');
  const rootsFlag = optionalStringList(args, 'roots');
  const suffixFlag = optionalString(args, 'suffix');

  if (patchPath !== undefined) {
    // 2.1.74 — `--patch` founds a NEW patch thread on an existing patch: it is
    // one of four mutually exclusive ways to pick the thread, and needs
    // `--ct patch` (the project's default value does not do). `runAgent` re-checks.
    const others = [
      threadId ? '--thread' : null,
      briefPath !== undefined ? '--brief' : null,
      planPath !== undefined ? '--plan' : null,
    ].filter((x): x is string => x !== null);
    if (others.length > 0) {
      throw new CliError(
        'INVALID_ARGS',
        `--patch does not go with ${others.join(', ')}`,
        'pass only one of --patch, --thread, --brief, --plan',
      );
    }
    if (ct !== 'patch') {
      throw new CliError(
        'INVALID_ARGS',
        `--patch opens a patch thread; it needs --ct patch (got ${ct !== undefined ? `--ct ${ct}` : 'the default value'})`,
        'pass --ct patch',
      );
    }
  } else if (planPath !== undefined) {
    // Plan mode always creates a NEW thread of the default value, so
    // continuation, a brief or another context make no sense with it. `runAgent`
    // re-checks the same (it is the shared library); here only for the
    // CLI-worded messages.
    // 2.1.89 (M11 `vmyqprmc`, cli-command `agent`): `--plan` works only in a
    // project with plans. The CLI reads no project type: a project without
    // plans answers the attach with no route and no plan, `NOT_FOUND`. The value
    // `--plan` founds is `Wejście: domyślny` of a project with plans, `chat` in
    // every such registry (`PlanService.attachThreadToPlan` founds it). This is
    // also the one `--ct` that goes with `--plan`.
    if (threadId) {
      throw new CliError(
        'INVALID_ARGS',
        '--plan does not go with --thread; continue a plan thread with c4s agent "<msg>" --thread <id>',
      );
    }
    if (briefPath !== undefined) {
      throw new CliError('INVALID_ARGS', '--plan does not go with --brief');
    }
    if (ct !== undefined && ct !== 'chat') {
      throw new CliError(
        'INVALID_ARGS',
        `--plan opens a thread of the default value (chat); --ct ${ct} does not go with it`,
      );
    }
  } else if (!threadId) {
    // Early CLI-level validation (livelier hints) ograniczona do samego `--ct`.
    // Predykat trybu (attach vs create) ORAZ mapowanie flag okna na cialo
    // requestu naleza do `runAgent` — wspolnej biblioteki obu transportow —
    // wiec CLI ich nie duplikuje.
    // 2.1.88 (M11 `m11dcore`): `--ct` takes any value of the project's
    // registry, which lives on the server — no closed enumeration here; a value
    // outside it is refused there and comes back as INVALID_ARGS. Omitted =
    // the project's `Wejście: domyślny` value.
    if (ct === 'patch') {
      throw new CliError(
        'INVALID_ARGS',
        '--ct patch needs --patch <path> (a patch thread is founded only on an existing patch) or --thread <id> to continue one',
        'pass --patch <path>',
      );
    }
  }

  let result: { threadId: string; answer: string; briefPath?: string; messages?: AgentMessage[] };
  try {
    result = await runAgent({
      message,
      project,
      workspace,
      server,
      contextType: ct as AgentContextType | undefined,
      threadId,
      briefPath,
      planPath,
      patchPath,
      // Create-payload przekazywany plasko, dokladnie tak jak `effort`.
      specProjectId: specFlag,
      fromReleaseName: fromFlag,
      toReleaseName: toFlag,
      roots: rootsFlag,
      suffix: suffixFlag,
      effort,
      model,
      output: 'full',
    });
  } catch (err) {
    if (err instanceof AgentError) {
      throw new CliError(err.code as CliErrorCode, err.message, err.hint, err.details);
    }
    throw err;
  }

  // --- output --------------------------------------------------------------
  if (args.format === 'text') {
    // Verbose: every message of the turn (text + reasoning + tool rows), then
    // the final answer; threadId hint on stderr.
    for (const m of result.messages ?? []) {
      process.stdout.write(formatMessage(m) + '\n');
    }
    process.stdout.write('\n' + result.answer + '\n');
    if (result.briefPath) {
      process.stdout.write(`brief: ${result.briefPath}\n`);
    }
    process.stderr.write(
      `thread: ${result.threadId} (continue: c4s agent "..." --thread ${result.threadId})\n`,
    );
  } else {
    process.stdout.write(
      JSON.stringify(
        {
          threadId: result.threadId,
          answer: result.answer,
          briefPath: result.briefPath,
          messages: result.messages ?? [],
        },
        null,
        2,
      ) + '\n',
    );
  }
}

/** Render one turn message for the verbose text output. */
function formatMessage(m: AgentMessage): string {
  const label = m.toolName ? `${m.role}/${m.toolName}` : m.role;
  const prefix = m.subagentTaskId ? `[${label} · sub]` : `[${label}]`;
  return `${prefix} ${extractText(m.content)}`;
}

/**
 * Reasoning + some tool rows persist `content` as `JSON.stringify({ text, ... })`.
 * Unwrap the `text` field for display; fall back to the raw string otherwise.
 */
function extractText(content: string): string {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
      return parsed.thinking ? `(reasoning) ${parsed.text}` : parsed.text;
    }
  } catch {
    /* not JSON — raw content below */
  }
  return content;
}

export const agentCommand: CliCommandContribution = {
  name: 'agent',
  executionMode: 'server-delegating',
  flags: ['ct', 'brief', 'plan', 'patch', 'thread', 'effort', 'model', 'spec', 'from', 'to', 'roots', 'suffix'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    // 2.1.26 (M11 `g24dkd8t`) — the turn family's 409 for a `--thread`
    // continuation with a changed session config.
    'RESUME_CONFIG_LOCKED',
    'INVALID_ARGS',
    'VALIDATION',
    'BRIEF_NOT_FOUND',
    'BRIEF_SAME_RELEASE',
    'BRIEF_WINDOW_REVERSED',
    'SPEC_PROJECT_NOT_DECLARED',
    'SPEC_PROJECT_UNAVAILABLE',
    'RELEASE_NOT_FOUND',
    // 2.1.74 — `--plan` / `--patch` on an artifact that does not exist.
    'NOT_FOUND',
  ],
  handler: runAgentCmd,
};
