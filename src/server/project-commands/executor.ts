import { spawn, type ChildProcess } from 'node:child_process';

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
 *  - The result is `{ exitCode, timedOut, output, truncated, durationMs }`,
 *    the same for every caller; the meaning of the exit code is the caller's.
 */

/** The fixed limit of a command's output kept in the result, in characters. */
export const COMMAND_OUTPUT_LIMIT = 16_000;

/**
 * Exit code of a command the shell did not find — and the code the executor
 * reports when it could not start the shell at all: there is no program to run.
 */
export const COMMAND_NOT_FOUND_EXIT_CODE = 127;

/** How long the executor waits for the streams to close after killing the tree. */
const KILL_GRACE_MS = 5_000;

/** What runs: the command line and its time limit. */
export interface ExecutableCommand {
  run: string;
  timeoutSeconds: number;
}

export interface ExecuteCommandOptions {
  /** The project directory — the command's working directory. */
  cwd: string;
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
}

/** The executor's result (M68 `0gigzc06`), the same for every caller. */
export interface ProjectCommandResult {
  /**
   * The command's exit code. A command killed by a signal the executor did not
   * send reports `128 + n` (the shell convention); a shell that could not be
   * started reports {@link COMMAND_NOT_FOUND_EXIT_CODE}. `null` when the
   * executor killed the tree — past the time limit or on the caller's abort.
   */
  exitCode: number | null;
  /** `true` when `timeoutSeconds` passed and the executor killed the tree. */
  timedOut: boolean;
  /** Output cut to the limit (head and tail). */
  output: string;
  /** `true` when {@link output} is cut. */
  truncated: boolean;
  durationMs: number;
}

/**
 * Keeps the first `limit / 2` and the last `limit / 2` characters of a stream
 * of text, never more in memory; between them, when anything was cut, a marker
 * with the number of cut characters.
 */
export class OutputClip {
  private head = '';
  private tail = '';
  private total = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(private readonly limit: number = COMMAND_OUTPUT_LIMIT) {
    this.headMax = Math.ceil(limit / 2);
    this.tailMax = Math.floor(limit / 2);
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.total += chunk.length;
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

  text(): string {
    if (!this.truncated) return this.head + this.tail;
    const cut = this.total - this.head.length - this.tail.length;
    return `${this.head}\n… [${cut} characters cut] …\n${this.tail}`;
  }
}

/** Cuts a whole text the same way the executor cuts a command's output. */
export function clipOutput(text: string, limit: number = COMMAND_OUTPUT_LIMIT): { output: string; truncated: boolean } {
  const clip = new OutputClip(limit);
  clip.push(text);
  return { output: clip.text(), truncated: clip.truncated };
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
}

const SIGNAL_NUMBERS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGSEGV: 11, SIGPIPE: 13, SIGTERM: 15 };

function spawnShell(run: string, opts: ExecuteCommandOptions): ChildProcess {
  const common = {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  };
  if (process.platform === 'win32') return spawn(run, { ...common, shell: true });
  // POSIX: `sh -c`, as the leader of its own process group so the whole tree can be killed.
  return spawn('sh', ['-c', run], { ...common, detached: true });
}

/**
 * Runs one command of the project through `sh -c` in `cwd`, with its time
 * limit, and resolves with its exit code and cut output. Never rejects.
 */
export function executeProjectCommand(command: ExecutableCommand, opts: ExecuteCommandOptions): Promise<ProjectCommandResult> {
  const started = Date.now();
  const clip = new OutputClip(opts.outputLimit ?? COMMAND_OUTPUT_LIMIT);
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
      resolve({
        exitCode: killed ? null : exitCode,
        timedOut,
        output: clip.text(),
        truncated: clip.truncated,
        durationMs: Date.now() - started,
      });
    };

    if (opts.signal?.aborted) {
      // Aborted before it started: nothing runs.
      killed = true;
      finish(null);
      return;
    }

    try {
      child = spawnShell(command.run, opts);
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
      finish(signal ? 128 + (SIGNAL_NUMBERS[signal] ?? 0) : 1);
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
    }, command.timeoutSeconds * 1000);

    if (opts.signal) {
      onAbort = () => killAndFinish();
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
