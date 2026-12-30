import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectCommandParam } from '../../shared/project-commands.js';
import { ParamValueError, buildRun, type ParamValues } from './substitution.js';
import { removeRetainedOutputs, retainedOutputStore, type RetainedOutputStore, type RetainedOutputWriter } from './output-store.js';

/**
 * 2.1.117 — M68 `Domain > Wykonanie` (`0gigzc06`): the project command
 * executor — the one place a command of the project runs, the same for every
 * caller (the workflow engine's checks, the agent's tool).
 *
 *  - The command runs in the project directory (which may be a subdirectory of
 *    the repository), through `sh -c`, non-interactively.
 *  - Every execution has a time limit; past it the executor kills the command's
 *    WHOLE process tree and the result carries `timedOut: true`.
 *  - An abort of the caller (its {@link ExecuteCommandOptions.signal}) and the
 *    end of the server process kill the process tree of the running command:
 *    a child of the host process would outlive the caller otherwise.
 *  - The output (stdout and stderr, interleaved as they arrive) is cut to a
 *    fixed limit, head and tail; a cut means `truncated: true`.
 *
 * 2.2.47 — M68 `3jem3087`, `0gigzc06`, `ek6cb95o`:
 *  - Before anything starts the executor resolves the caller's values
 *    ({@link ExecuteCommandOptions.args}) against the command's `params` and
 *    inserts them into `run` as single-quoted shell words
 *    (`./substitution.ts`). A refusal — `INVALID_ARGUMENT`
 *    ({@link ParamValueError}) or `COMMAND_SHELL_UNAVAILABLE`
 *    ({@link CommandShellUnavailableError}) — rejects the call before spawn;
 *    it is never a result.
 *  - A command with non-empty `params` runs only through `sh -c`: on a
 *    platform without `sh` every call of it is refused before start, even with
 *    no values (the defaults are inserted by quoting too). A command without
 *    `params` runs as before (`shell: true` on win32).
 *  - The result is `{ run, exitCode, timedOut, timeoutCause, output,
 *    truncated, lines, durationMs, executionId? }`, the same for every caller;
 *    the meaning of the exit code is the caller's.
 *  - The effective limit is the command's `timeoutSeconds` for a caller
 *    without a deadline; a caller whose work has a deadline
 *    ({@link ExecuteCommandOptions.deadline}) gets the shorter of
 *    `timeoutSeconds` and the time to the deadline minus the fixed reserve
 *    {@link COMMAND_DEADLINE_RESERVE_SECONDS}: a command killed together with
 *    the turn returns no result, and the turn needs time to read it. With no
 *    more than the reserve left the command does not start (a not-started
 *    result, `timeoutCause: "deadline"`).
 *  - A caller that asks to retain the output
 *    ({@link ExecuteCommandOptions.retain}) gets its whole stream kept in the
 *    per-thread temp store (`./output-store.ts`, M68 `nr8w64oi`), an
 *    `executionId` in the result and a SHORT fragment
 *    ({@link ShortOutputClip}); a not-started execution gets an id too, with
 *    empty retained output. A caller that does not retain gets the longer
 *    fragment ({@link COMMAND_OUTPUT_LIMIT}).
 */

/** The fixed limit of a command's output kept in the result, in characters. */
export const COMMAND_OUTPUT_LIMIT = 16_000;

/** Lines of the head of a retained execution's short fragment. */
export const RETAINED_FRAGMENT_HEAD_LINES = 20;

/** Lines of the tail of a retained execution's short fragment. */
export const RETAINED_FRAGMENT_TAIL_LINES = 40;

/** The character limit of a retained execution's short fragment (head plus tail). */
export const RETAINED_FRAGMENT_CHAR_LIMIT = 6_000;

/**
 * Exit code of a command the shell did not find — and the code the executor
 * reports when it could not start the shell at all: there is no program to run.
 */
export const COMMAND_NOT_FOUND_EXIT_CODE = 127;

/** The refusal code of a command with params on a platform without POSIX `sh` (M68 `0gigzc06`). */
export const COMMAND_SHELL_UNAVAILABLE = 'COMMAND_SHELL_UNAVAILABLE';

/** The message of {@link COMMAND_SHELL_UNAVAILABLE} (M68 `0gigzc06`). */
export const COMMAND_SHELL_UNAVAILABLE_MESSAGE =
  'a command with params needs POSIX sh, which this platform lacks; run it on a machine with sh or use a command without params';

/**
 * The fixed reserve kept before the caller's deadline, in seconds (M68
 * `0gigzc06`): the effective limit is at most the time to the deadline minus
 * this, and with no more than this left the command does not start.
 */
export const COMMAND_DEADLINE_RESERVE_SECONDS = 120;

/** {@link COMMAND_DEADLINE_RESERVE_SECONDS} in milliseconds. */
export const COMMAND_DEADLINE_RESERVE_MS = COMMAND_DEADLINE_RESERVE_SECONDS * 1000;

/** How long the executor waits for the streams to close after killing the tree. */
const KILL_GRACE_MS = 5_000;

/** What runs: the command line, its time limit and the params its markers point at. */
export interface ExecutableCommand {
  run: string;
  timeoutSeconds: number;
  /** The command's call params; absent or empty means a command without params. */
  params?: readonly ProjectCommandParam[];
}

export interface ExecuteCommandOptions {
  /** The project directory — the command's working directory. */
  cwd: string;
  /**
   * The caller's values of the command's params, by name. Absent: the caller
   * passes none, and the defaults are inserted (a caller without a model).
   */
  args?: ParamValues;
  /** Output limit; tests pass a small one. Default {@link COMMAND_OUTPUT_LIMIT}. */
  outputLimit?: number;
  /** Environment of the command. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * The caller's abort (a Stop of the turn, the idle timer, a closed sub-thread,
   * a stop of a workflow run): aborting it kills the command's whole process
   * tree at once; the result then has `exitCode: null` and `timedOut: false`.
   */
  signal?: AbortSignal;
  /**
   * Whether POSIX `sh` is available on this platform; tests inject it.
   * Default {@link isShAvailable}.
   */
  shAvailable?: () => boolean;
  /**
   * The caller's deadline, as absolute epoch milliseconds (the agent tool
   * passes its turn deadline). Absent: the caller has no deadline (the
   * `checks` node) and the limit is the command's `timeoutSeconds`.
   */
  deadline?: number;
  /** The clock the deadline is measured against; tests inject it. Default `Date.now`. */
  now?: () => number;
  /**
   * Retain the whole output for the thread `threadId` (the agent tool always
   * does; the `checks` node never). The result then carries `executionId`
   * and a short fragment. `store` is for tests; default the process's store.
   */
  retain?: {
    threadId: string;
    store?: RetainedOutputStore;
    /** The id of the command, kept with the output for the header of `get_command_output` (2.2.47). */
    commandId?: string;
  };
}

/** The limit an execution runs under and which of the two limits binds it. */
export interface EffectiveLimit {
  /** Milliseconds the command may run; always > 0 (no time left means no start). */
  limitMs: number;
  /** The limit that binds: the command's own `timeoutSeconds` or the caller's deadline. */
  cause: TimeoutCause;
}

/**
 * The effective limit of an execution (M68 `0gigzc06`): `timeoutSeconds` with
 * no deadline; otherwise `min(timeoutSeconds, timeToDeadline − reserve)`.
 * `null` when no more than the reserve is left before the deadline: the
 * command does not start. A tie binds the command's own limit.
 */
export function effectiveLimit(timeoutSeconds: number, deadline: number | undefined, now: number): EffectiveLimit | null {
  const ownMs = timeoutSeconds * 1000;
  if (deadline === undefined) return { limitMs: ownMs, cause: 'command' };
  const leftMs = deadline - now;
  if (leftMs <= COMMAND_DEADLINE_RESERVE_MS) return null;
  const deadlineMs = leftMs - COMMAND_DEADLINE_RESERVE_MS;
  return deadlineMs < ownMs ? { limitMs: deadlineMs, cause: 'deadline' } : { limitMs: ownMs, cause: 'command' };
}

/** Which limit stopped the command: its own `timeoutSeconds`, or the caller's deadline. */
export type TimeoutCause = 'command' | 'deadline';

/** The executor's result (M68 `ek6cb95o`), the same for every caller. */
export interface ProjectCommandResult {
  /**
   * The exact string passed to `sh -c`: values inserted in quoting, words of
   * optional params without a value removed, BEFORE shell expansion — an
   * environment reference stays unexpanded.
   */
  run: string;
  /**
   * The command's exit code. A command killed by a signal the executor did not
   * send reports `128 + n` (the shell convention); a shell that could not be
   * started reports {@link COMMAND_NOT_FOUND_EXIT_CODE}. `null` when the
   * executor killed the tree — past the time limit or on the caller's abort.
   */
  exitCode: number | null;
  /** `true` when a limit passed and the executor killed the tree. */
  timedOut: boolean;
  /** Which limit killed the command; `null` when `timedOut` is `false`. Always present. */
  timeoutCause: TimeoutCause | null;
  /** Output cut to the limit (head and tail). */
  output: string;
  /** `true` when {@link output} is cut. */
  truncated: boolean;
  /** The line count of the WHOLE output, not of the cut {@link output}. */
  lines: number;
  durationMs: number;
  /** Present when the caller asked to retain the output; points at it. */
  executionId?: string;
}

/**
 * The refusal of a command with params on a platform without POSIX `sh`
 * (M68 `0gigzc06`): the command does not start.
 */
export class CommandShellUnavailableError extends Error {
  readonly code = COMMAND_SHELL_UNAVAILABLE;

  constructor(message: string = COMMAND_SHELL_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'CommandShellUnavailableError';
  }
}

/** A refusal before start: the command never ran, there is no result. */
export type ProjectCommandRefusal = ParamValueError | CommandShellUnavailableError;

export function isProjectCommandRefusal(err: unknown): err is ProjectCommandRefusal {
  return err instanceof ParamValueError || err instanceof CommandShellUnavailableError;
}

/**
 * Keeps the first `limit / 2` and the last `limit / 2` characters of a stream
 * of text, never more in memory; between them, when anything was cut, a marker
 * with the number of cut characters. Counts the lines of the whole stream as it
 * passes.
 */
export class OutputClip {
  private head = '';
  private tail = '';
  private total = 0;
  private newlines = 0;
  private lastChar = '';
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(private readonly limit: number = COMMAND_OUTPUT_LIMIT) {
    this.headMax = Math.ceil(limit / 2);
    this.tailMax = Math.floor(limit / 2);
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.total += chunk.length;
    for (let i = chunk.indexOf('\n'); i !== -1; i = chunk.indexOf('\n', i + 1)) this.newlines++;
    this.lastChar = chunk[chunk.length - 1]!;
    let rest = chunk;
    if (this.head.length < this.headMax) {
      const take = this.headMax - this.head.length;
      this.head += rest.slice(0, take);
      rest = rest.slice(take);
    }
    if (rest) {
      const joined = this.tail + rest;
      this.tail = this.tailMax > 0 ? joined.slice(-this.tailMax) : '';
    }
  }

  get truncated(): boolean {
    return this.total > this.limit;
  }

  /** The line count of everything pushed: a last line without a newline counts too. */
  get lines(): number {
    if (this.total === 0) return 0;
    return this.newlines + (this.lastChar === '\n' ? 0 : 1);
  }

  text(): string {
    if (!this.truncated) return this.head + this.tail;
    const cut = this.total - this.head.length - this.tail.length;
    return `${this.head}\n… [${cut} characters cut] …\n${this.tail}`;
  }
}

/** What the executor needs of a fragment builder. */
interface OutputFragment {
  push(chunk: string): void;
  readonly truncated: boolean;
  readonly lines: number;
  text(): string;
}

/** The text after the last `n` lines of `text` (a last line without a newline counts). */
function lastLines(text: string, n: number): string {
  let end = text.endsWith('\n') ? text.length - 1 : text.length;
  for (let k = 0; k < n; k++) {
    const i = text.lastIndexOf('\n', end - 1);
    if (i === -1) return text;
    end = i;
  }
  return text.slice(end + 1);
}

/** The first `n` lines of `text`, newlines included. */
function firstLines(text: string, n: number): string {
  let at = -1;
  for (let k = 0; k < n; k++) {
    at = text.indexOf('\n', at + 1);
    if (at === -1) return text;
  }
  return text.slice(0, at + 1);
}

/**
 * The short fragment of a retained execution (M68 `ek6cb95o`): a head of about
 * {@link RETAINED_FRAGMENT_HEAD_LINES} lines and a tail of about
 * {@link RETAINED_FRAGMENT_TAIL_LINES}, together within
 * {@link RETAINED_FRAGMENT_CHAR_LIMIT} characters — the rest can be read from
 * the retained output. Keeps a bounded amount in memory and counts the lines
 * of the whole stream as it passes.
 */
export class ShortOutputClip implements OutputFragment {
  private head = '';
  private tail = '';
  private total = 0;
  private newlines = 0;
  private lastChar = '';
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(
    private readonly headLines: number = RETAINED_FRAGMENT_HEAD_LINES,
    private readonly tailLines: number = RETAINED_FRAGMENT_TAIL_LINES,
    private readonly charLimit: number = RETAINED_FRAGMENT_CHAR_LIMIT,
  ) {
    this.headMax = Math.ceil(charLimit / 3);
    this.tailMax = charLimit - this.headMax;
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.total += chunk.length;
    for (let i = chunk.indexOf('\n'); i !== -1; i = chunk.indexOf('\n', i + 1)) this.newlines++;
    this.lastChar = chunk[chunk.length - 1]!;
    let rest = chunk;
    if (this.head.length < this.headMax) {
      const take = this.headMax - this.head.length;
      this.head += rest.slice(0, take);
      rest = rest.slice(take);
    }
    if (rest) this.tail = (this.tail + rest).slice(-this.tailMax);
  }

  get lines(): number {
    if (this.total === 0) return 0;
    return this.newlines + (this.lastChar === '\n' ? 0 : 1);
  }

  private whole(): string | null {
    return this.total === this.head.length + this.tail.length ? this.head + this.tail : null;
  }

  get truncated(): boolean {
    const whole = this.whole();
    return whole === null || this.lines > this.headLines + this.tailLines || whole.length > this.charLimit;
  }

  text(): string {
    const whole = this.whole();
    if (!this.truncated && whole !== null) return whole;
    const source = whole ?? this.head;
    const headPart = firstLines(source, this.headLines).slice(0, this.headMax);
    const tailSource = whole ?? this.tail;
    const tailPart = lastLines(tailSource, this.tailLines).slice(-this.tailMax);
    const shown = (headPart.endsWith('\n') || !headPart ? '' : '\n') + `… [output cut: ${this.lines} lines, ${this.total} characters in all] …\n`;
    return `${headPart}${shown}${tailPart}`;
  }
}

/** Cuts a whole text the same way the executor cuts a command's output. */
export function clipOutput(text: string, limit: number = COMMAND_OUTPUT_LIMIT): { output: string; truncated: boolean } {
  const clip = new OutputClip(limit);
  clip.push(text);
  return { output: clip.text(), truncated: clip.truncated };
}

const shCache = new Map<string, boolean>();

/**
 * Whether POSIX `sh` is available: never on win32, otherwise an executable
 * `sh` on the `PATH` (of `env`, default `process.env`). Cached per `PATH`.
 */
export function isShAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform === 'win32') return false;
  const pathVar = env.PATH ?? '';
  const cached = shCache.get(pathVar);
  if (cached !== undefined) return cached;
  let found = false;
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, 'sh'), fs.constants.X_OK);
      found = true;
      break;
    } catch {
      // not here
    }
  }
  shCache.set(pathVar, found);
  return found;
}

/** Kills the command's whole process tree: its process group on POSIX, `taskkill /T` on Windows. */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      child.kill('SIGKILL');
    }
    return;
  }
  try {
    // `detached: true` made the shell the leader of its own process group, so
    // the negative pid reaches every process the command started.
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** The commands running now — killed when the server process ends. */
const running = new Set<ChildProcess>();
let exitHookInstalled = false;

/**
 * Kills the process tree of every command still running. Called on the end of
 * the server process; exported for the server's own shutdown path.
 */
export function killRunningCommands(): void {
  for (const child of running) killTree(child);
  running.clear();
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // `exit` runs synchronously on every end of the process, signals included
  // once the server's own handlers call `process.exit`.
  process.once('exit', killRunningCommands);
  // M68 `edzces61`: every retained output goes with the process.
  process.once('exit', removeRetainedOutputs);
}

/** The number of a signal by name (`SIGTERM` → 15); 0 when unknown. */
function signalNumber(signal: NodeJS.Signals): number {
  return (os.constants.signals as Record<string, number | undefined>)[signal] ?? 0;
}

function spawnShell(run: string, withParams: boolean, opts: ExecuteCommandOptions): ChildProcess {
  const common = {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  };
  // A command without params keeps the platform's shell on win32 (M68 `0gigzc06`).
  if (!withParams && process.platform === 'win32') return spawn(run, { ...common, shell: true });
  // `sh -c`, as the leader of its own process group so the whole tree can be killed.
  return spawn('sh', ['-c', run], { ...common, detached: true });
}

/**
 * Runs one command of the project through `sh -c` in `cwd`, with its time
 * limit, and resolves with its exit code and cut output.
 *
 * Rejects only with a refusal before start ({@link ProjectCommandRefusal}):
 * `INVALID_ARGUMENT` for values that do not match the command's params,
 * `COMMAND_SHELL_UNAVAILABLE` for a command with params on a platform without
 * `sh`. Once the command is past them, every outcome is a result.
 */
export async function executeProjectCommand(command: ExecutableCommand, opts: ExecuteCommandOptions): Promise<ProjectCommandResult> {
  const withParams = (command.params?.length ?? 0) > 0;
  if (withParams) {
    const shAvailable = opts.shAvailable ?? (() => isShAvailable(opts.env ?? process.env));
    if (!shAvailable()) throw new CommandShellUnavailableError();
  }
  // Throws ParamValueError (INVALID_ARGUMENT) before anything starts.
  const run = withParams || opts.args !== undefined ? buildRun(command, opts.args) : command.run;
  const now = opts.now ?? Date.now;
  const limit = effectiveLimit(command.timeoutSeconds, opts.deadline, now());
  // Past the refusals: a retaining caller gets its executionId whatever happens next.
  const writer = opts.retain ? (opts.retain.store ?? retainedOutputStore()).begin(opts.retain.threadId, opts.retain.commandId) : undefined;
  if (writer) installExitHook();
  if (!limit) {
    // No more than the reserve left before the caller's deadline: the command
    // does not start; a retained output stays empty.
    writer?.end();
    return {
      run,
      exitCode: null,
      timedOut: true,
      timeoutCause: 'deadline',
      output: '',
      truncated: false,
      lines: 0,
      durationMs: 0,
      ...(writer ? { executionId: writer.executionId } : {}),
    };
  }
  return spawnAndWait(run, withParams, limit, opts, writer);
}

function spawnAndWait(
  run: string,
  withParams: boolean,
  limit: EffectiveLimit,
  opts: ExecuteCommandOptions,
  writer: RetainedOutputWriter | undefined,
): Promise<ProjectCommandResult> {
  const started = Date.now();
  const fragment: OutputFragment = writer ? new ShortOutputClip() : new OutputClip(opts.outputLimit ?? COMMAND_OUTPUT_LIMIT);
  const clip = {
    push(chunk: string) {
      fragment.push(chunk);
      writer?.push(chunk);
    },
  };
  return new Promise<ProjectCommandResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let killed = false;
    let child: ChildProcess | undefined;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
      if (child) running.delete(child);
      // The retained output is immutable from here on.
      writer?.end();
      resolve({
        run,
        exitCode: killed ? null : exitCode,
        timedOut,
        timeoutCause: timedOut ? limit.cause : null,
        output: fragment.text(),
        truncated: fragment.truncated,
        lines: fragment.lines,
        durationMs: Date.now() - started,
        ...(writer ? { executionId: writer.executionId } : {}),
      });
    };

    if (opts.signal?.aborted) {
      // Aborted before it started: nothing runs.
      killed = true;
      finish(null);
      return;
    }

    try {
      child = spawnShell(run, withParams, opts);
    } catch (err) {
      clip.push(`failed to start the command: ${(err as Error).message}\n`);
      finish(COMMAND_NOT_FOUND_EXIT_CODE);
      return;
    }
    const proc = child;
    running.add(proc);
    installExitHook();

    for (const stream of [proc.stdout, proc.stderr]) {
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk: string) => clip.push(chunk));
    }

    proc.on('error', (err) => {
      // The shell itself could not be spawned (or the cwd is missing): there is
      // no program to run — the same as a command the shell does not find.
      clip.push(`failed to start the command: ${err.message}\n`);
      finish(COMMAND_NOT_FOUND_EXIT_CODE);
    });

    proc.on('close', (code, signal) => {
      if (code !== null) return finish(code);
      // A signal the executor did not send (a killed tree finishes with null above).
      finish(signal ? 128 + signalNumber(signal) : 1);
    });

    const killAndFinish = () => {
      if (killed || settled) return;
      killed = true;
      if (timer) clearTimeout(timer);
      killTree(proc);
      // A process that escaped the group may hold the pipes open: do not wait for it forever.
      grace = setTimeout(() => {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        finish(null);
      }, KILL_GRACE_MS);
    };

    timer = setTimeout(() => {
      if (killed) return;
      timedOut = true;
      killAndFinish();
    }, limit.limitMs);

    if (opts.signal) {
      onAbort = () => killAndFinish();
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
