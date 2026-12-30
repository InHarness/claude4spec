import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 2.2.47 — M68 `Zachowane wyjście` (`nr8w64oi`), `Project Scoping (L10)`
 * (`edzces61`): the retained output of command executions.
 *
 *  - The caller decides at the call whether the output is retained (the agent
 *    tool always, the `checks` node never). A retained execution writes its
 *    WHOLE stream (stdout and stderr in arrival order) into one file, with a
 *    fixed size cap {@link RETAINED_OUTPUT_MAX_CHARS}.
 *  - The file lives in a per-process directory under `os.tmpdir()`, outside
 *    the repository: it is never committed, never changes the project's
 *    working tree and raises no file-change event there. Once the command
 *    ends the file is closed and never written again.
 *  - `executionId` is assigned here, opaque and unguessable (`cx_` plus
 *    random hex), and lives as long as the file.
 *  - Scope `process`, keyed by `threadId`, created on first request. Beyond
 *    the per-thread limit ({@link RETAINED_OUTPUTS_PER_THREAD}) the oldest
 *    output of that thread is evicted (its file removed). A lookup by
 *    `(threadId, executionId)` finds nothing for another thread's id — the
 *    caller cannot tell it from an id that never existed.
 *  - All outputs are removed when the process ends; directories orphaned by
 *    dead processes are removed at process start (and when the store first
 *    creates its directory).
 *  - The read accessor ({@link RetainedOutputStore.read}) gives the whole text
 *    and its line count — what `get_command_output` windows over.
 */

/** Prefix of every store directory under the temp directory: `<prefix><pid>-<random>`. */
export const RETAINED_OUTPUT_DIR_PREFIX = 'c4s-cmd-output-';

/** The fixed size cap of one retained output, in characters. */
export const RETAINED_OUTPUT_MAX_CHARS = 8 * 1024 * 1024;

/** How many outputs one thread keeps; beyond it the oldest is evicted. */
export const RETAINED_OUTPUTS_PER_THREAD = 20;

/** Prefix of every `executionId`. */
export const EXECUTION_ID_PREFIX = 'cx_';

const DIR_NAME_RE = new RegExp(`^${RETAINED_OUTPUT_DIR_PREFIX}(\\d+)-`);

/** The line count of a text: a last line without a newline counts too. */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let newlines = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) newlines++;
  return newlines + (text.endsWith('\n') ? 0 : 1);
}

/** A new opaque, unguessable execution id. */
export function newExecutionId(): string {
  return `${EXECUTION_ID_PREFIX}${randomBytes(12).toString('hex')}`;
}

/** Whether a process with this pid is alive (a process of another user counts as alive). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes the store directories under `baseDir` left by processes that no
 * longer run. Directories of this process and of live processes stay.
 * Returns the removed directory names. Never throws.
 */
export function cleanOrphanedOutputDirs(
  baseDir: string = os.tmpdir(),
  isAlive: (pid: number) => boolean = isProcessAlive,
): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(baseDir);
  } catch {
    return removed;
  }
  for (const name of names) {
    const m = DIR_NAME_RE.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid || isAlive(pid)) continue;
    try {
      fs.rmSync(path.join(baseDir, name), { recursive: true, force: true });
      removed.push(name);
    } catch {
      // another cleaner got there first, or it is not ours to remove
    }
  }
  return removed;
}

/** The whole retained output of one execution. */
export interface RetainedOutput {
  executionId: string;
  /** The id of the command that produced it, when the caller named one (2.2.47: the `id` of `get_command_output`). */
  commandId: string | null;
  /** The whole stored stream (cut at the size cap, with a marker). */
  text: string;
  /** The line count of {@link text}. */
  lines: number;
  /** The character count of {@link text}. */
  chars: number;
}

/** The writing side of one retained execution; it ends with {@link end}. */
export interface RetainedOutputWriter {
  readonly executionId: string;
  /** Appends a chunk of the stream; past the size cap the rest is dropped. */
  push(chunk: string): void;
  /** Closes the file: from now on the output never changes. Idempotent. */
  end(): void;
}

interface Entry {
  threadId: string;
  commandId: string | null;
  file: string;
  fd: number | null;
  written: number;
  capped: boolean;
  evicted: boolean;
}

export interface RetainedOutputStoreOptions {
  /** Where the store directory goes. Default `os.tmpdir()`. */
  baseDir?: string;
  /** Outputs kept per thread. Default {@link RETAINED_OUTPUTS_PER_THREAD}. */
  perThreadLimit?: number;
  /** Size cap of one output, in characters. Default {@link RETAINED_OUTPUT_MAX_CHARS}. */
  maxChars?: number;
  /** Liveness check for the orphan cleanup; tests inject it. */
  isAlive?: (pid: number) => boolean;
}

/** The retained outputs of one process, keyed by thread. */
export class RetainedOutputStore {
  private readonly baseDir: string;
  private readonly perThreadLimit: number;
  private readonly maxChars: number;
  private readonly isAlive: (pid: number) => boolean;
  private dirPath: string | null = null;
  private readonly entries = new Map<string, Entry>();
  /** Per thread, its execution ids from the oldest. */
  private readonly threads = new Map<string, string[]>();

  constructor(opts: RetainedOutputStoreOptions = {}) {
    this.baseDir = opts.baseDir ?? os.tmpdir();
    this.perThreadLimit = Math.max(1, opts.perThreadLimit ?? RETAINED_OUTPUTS_PER_THREAD);
    this.maxChars = Math.max(0, opts.maxChars ?? RETAINED_OUTPUT_MAX_CHARS);
    this.isAlive = opts.isAlive ?? isProcessAlive;
  }

  /** The store directory, once created; `null` before the first retained execution. */
  get dir(): string | null {
    return this.dirPath;
  }

  private ensureDir(): string {
    if (this.dirPath && fs.existsSync(this.dirPath)) return this.dirPath;
    if (!this.dirPath) cleanOrphanedOutputDirs(this.baseDir, this.isAlive);
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.dirPath = fs.mkdtempSync(path.join(this.baseDir, `${RETAINED_OUTPUT_DIR_PREFIX}${process.pid}-`));
    return this.dirPath;
  }

  /**
   * Starts the retained output of one execution of `threadId`: assigns its
   * `executionId`, creates its file and evicts the oldest outputs of that
   * thread beyond the limit. Never throws: when the file cannot be created
   * the execution still gets an id, and the id reads as unknown. `commandId`
   * names the command, read back with the output.
   */
  begin(threadId: string, commandId?: string): RetainedOutputWriter {
    const executionId = newExecutionId();
    let entry: Entry | null = null;
    try {
      const file = path.join(this.ensureDir(), `${executionId}.log`);
      const fd = fs.openSync(file, 'wx', 0o600);
      entry = { threadId, commandId: commandId ?? null, file, fd, written: 0, capped: false, evicted: false };
      this.entries.set(executionId, entry);
      const ids = this.threads.get(threadId) ?? [];
      ids.push(executionId);
      this.threads.set(threadId, ids);
      while (ids.length > this.perThreadLimit) this.evict(ids.shift()!);
    } catch {
      entry = null;
    }
    const maxChars = this.maxChars;
    return {
      executionId,
      push(chunk: string) {
        if (!entry || entry.fd === null || entry.capped || !chunk) return;
        let text = chunk;
        const room = maxChars - entry.written;
        if (text.length > room) {
          text = `${text.slice(0, Math.max(0, room))}\n… [retained output cut at ${maxChars} characters] …\n`;
          entry.capped = true;
        }
        try {
          fs.writeSync(entry.fd, text);
          entry.written += text.length;
        } catch {
          entry.capped = true;
        }
      },
      end() {
        if (!entry || entry.fd === null) return;
        try {
          fs.closeSync(entry.fd);
        } catch {
          // already closed
        }
        entry.fd = null;
      },
    };
  }

  private evict(executionId: string): void {
    const entry = this.entries.get(executionId);
    if (!entry) return;
    this.entries.delete(executionId);
    entry.evicted = true;
    if (entry.fd !== null) {
      try {
        fs.closeSync(entry.fd);
      } catch {
        // already closed
      }
      entry.fd = null;
    }
    try {
      fs.rmSync(entry.file, { force: true });
    } catch {
      // gone already
    }
  }

  /**
   * The whole retained output of `executionId` when it belongs to `threadId`
   * and is still kept; `null` otherwise — an evicted id, an id from before a
   * restart and another thread's id all read the same.
   */
  read(threadId: string, executionId: string): RetainedOutput | null {
    const entry = this.entries.get(executionId);
    if (!entry || entry.threadId !== threadId) return null;
    let text: string;
    try {
      text = fs.readFileSync(entry.file, 'utf8');
    } catch {
      return null;
    }
    return { executionId, commandId: entry.commandId, text, lines: countLines(text), chars: text.length };
  }

  /** The execution ids `threadId` keeps now, from the oldest. */
  executionIds(threadId: string): string[] {
    return [...(this.threads.get(threadId) ?? [])].filter((id) => this.entries.has(id));
  }

  /** Removes every output and the store directory. Synchronous: safe in an `exit` handler. */
  clear(): void {
    for (const entry of this.entries.values()) {
      if (entry.fd !== null) {
        try {
          fs.closeSync(entry.fd);
        } catch {
          // already closed
        }
        entry.fd = null;
      }
    }
    this.entries.clear();
    this.threads.clear();
    if (this.dirPath) {
      try {
        fs.rmSync(this.dirPath, { recursive: true, force: true });
      } catch {
        // nothing left to remove
      }
      this.dirPath = null;
    }
  }
}

let processStore: RetainedOutputStore | null = null;

/** The process's store, created on first request. */
export function retainedOutputStore(): RetainedOutputStore {
  processStore ??= new RetainedOutputStore();
  return processStore;
}

/**
 * The read accessor of `get_command_output`: the whole retained output of
 * `executionId` for `threadId`, or `null` when unknown to that thread.
 */
export function readRetainedOutput(threadId: string, executionId: string): RetainedOutput | null {
  return processStore?.read(threadId, executionId) ?? null;
}

/** Removes every retained output of this process — on the end of the process. */
export function removeRetainedOutputs(): void {
  processStore?.clear();
}
