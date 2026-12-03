import { spawn, type ChildProcess } from 'node:child_process';
import type { ImplementationCheck } from '../../shared/implementations.js';

/**
 * 2.1.109 — M65 `Domain > Pętla` (`ao0op0lo`): the runner of ONE check.
 * 2.1.115 — the M66 engine's (`wkck84tf`): moved here from the brief
 * implementation module, whose own loop is gone.
 *
 * The loop runs from the tree only the commands of the workflow's checks, in the
 * code root, one after another. Each runs with its `timeoutSeconds`; past the
 * limit the WHOLE process tree of the command is killed. The command's output
 * (stdout and stderr, interleaved as they arrive) is cut to a fixed limit —
 * head and tail. Locally and in a Run it works the same way.
 *
 * This module runs one check and reports what happened; what the loop does
 * with the result (finding `from: check`, `waiting` on `127`, commit message)
 * belongs to the loop.
 */

/** The fixed limit of a check's output kept for the finding, in characters. */
export const CHECK_OUTPUT_LIMIT = 16_000;

/** Exit code of a command the shell did not find (M65 `sxj0oq1u`: `unclear-state`). */
export const CHECK_COMMAND_NOT_FOUND = 127;

/** How long the runner waits for the streams to close after killing the tree. */
const KILL_GRACE_MS = 5_000;

export interface CheckRunResult {
  name: string;
  /**
   * The command's exit code. A command killed by a signal it was not sent by
   * the runner reports `128 + n` (the shell convention); a command that could
   * not be spawned at all reports {@link CHECK_COMMAND_NOT_FOUND}. `null` only
   * when the limit was exceeded and the tree was killed.
   */
  exitCode: number | null;
  /** `true` when `timeoutSeconds` passed and the runner killed the tree. */
  timedOut: boolean;
  /**
   * 2.1.115 (M66 `wkck84tf`): `true` when the caller's {@link RunCheckOptions.signal}
   * aborted the check and the runner killed the tree; `exitCode` is `null` then.
   * Absent — the check was not aborted.
   */
  aborted?: boolean;
  /** Output cut to {@link CHECK_OUTPUT_LIMIT} (head and tail). */
  output: string;
  /** `true` when {@link output} is cut. */
  truncated: boolean;
  durationMs: number;
}

export interface RunCheckOptions {
  /** The code root — the command's working directory. */
  cwd: string;
  /** Output limit; tests pass a small one. Default {@link CHECK_OUTPUT_LIMIT}. */
  outputLimit?: number;
  /** Environment of the command. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * 2.1.115 (M66 `wkck84tf`): aborting it kills the command's whole process
   * tree at once, as the time limit does — a stop of the run, or its workflow
   * thread gone, in the middle of a check.
   */
  signal?: AbortSignal;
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

  constructor(private readonly limit: number = CHECK_OUTPUT_LIMIT) {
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

/** Cuts a whole text the same way the runner cuts a command's output. */
export function clipOutput(text: string, limit: number = CHECK_OUTPUT_LIMIT): { output: string; truncated: boolean } {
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

const SIGNAL_NUMBERS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGSEGV: 11, SIGPIPE: 13, SIGTERM: 15 };

/**
 * Runs one check through the system shell in `cwd`, with its time limit, and
 * resolves with its exit code and cut output. Never rejects.
 */
export function runCheck(check: ImplementationCheck, opts: RunCheckOptions): Promise<CheckRunResult> {
  const started = Date.now();
  const clip = new OutputClip(opts.outputLimit ?? CHECK_OUTPUT_LIMIT);
  return new Promise<CheckRunResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        name: check.name,
        exitCode: timedOut || aborted ? null : exitCode,
        timedOut,
        ...(aborted ? { aborted: true } : {}),
        output: clip.text(),
        truncated: clip.truncated,
        durationMs: Date.now() - started,
      });
    };

    let child: ChildProcess;
    try {
      child = spawn(check.run, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (err) {
      clip.push(`failed to start the check: ${(err as Error).message}\n`);
      finish(CHECK_COMMAND_NOT_FOUND);
      return;
    }

    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk: string) => clip.push(chunk));
    }

    child.on('error', (err) => {
      // The shell itself could not be spawned (or the cwd is missing): there is
      // no command to run — the same as a command the shell does not find.
      clip.push(`failed to start the check: ${err.message}\n`);
      finish(CHECK_COMMAND_NOT_FOUND);
    });

    child.on('close', (code, signal) => {
      if (code !== null) return finish(code);
      finish(signal ? 128 + (SIGNAL_NUMBERS[signal] ?? 0) : 1);
    });

    const killAndFinish = () => {
      killTree(child);
      // A process that escaped the group may hold the pipes open: do not wait for it forever.
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(null);
      }, KILL_GRACE_MS);
    };

    timer = setTimeout(() => {
      if (aborted) return;
      timedOut = true;
      killAndFinish();
    }, check.timeoutSeconds * 1000);

    if (opts.signal) {
      onAbort = () => {
        if (settled || timedOut || aborted) return;
        aborted = true;
        if (timer) clearTimeout(timer);
        killAndFinish();
      };
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
