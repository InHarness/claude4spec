/**
 * M28 Git Sync — best-effort mirroring of claude4spec actions into the user's
 * git repository. This service OWNS every `git` subprocess call (the only git
 * shell-out in the server). All methods are best-effort: a missing/broken git,
 * a missing repo, or a failed command never throws to the caller — it resolves
 * to a non-throwing result shape.
 *
 * `detect()` answers "is any root of kind `pages` — or, read from the
 * project's subjects `sources` and `workflow`, a root of kind `sources` or
 * `workflow` — inside a worktree, and what does it look like". `commit()` / `push()` perform the two sync actions. `commitOnRelease()`
 * / `pushOnRelease()` are the gated entry points the release channel calls: they
 * read the (hot-reloaded) config switches and either act or return `null`
 * (gate not met). 2.1.55 (M28 sw1u84nn): `pushOnRelease(commit)` takes the
 * release commit's result and pushes the branch the commit landed on — no
 * HEAD-based branch resolution. 2.1.125 (M28): there is no pull commit — a
 * commit without a marker file (the project commit, a workflow turn, a
 * terminal commit) changes the state of no release. The read-only diff
 * primitives are `diffRefs()` (two states) and `diffRefToWorkingTree()` (a
 * state against the working tree).
 *
 * Spec: brief 0-1-37-to-0-1-38.md (M28); 0-1-123-to-0-1-124.md (error
 * recovery); 2-1-124-to-2-1-125.md (pull commit removed).
 */

import { KIND_DECLARATIONS, SYSTEM_ROOTS, USER_ROOT_KINDS, codeRootsFor, type RootKind } from '../../shared/root-kinds.js';
import { GITIGNORE_EXCLUSION as GITIGNORE_EXCLUSION_VALUE } from '../roots/namespace.js';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configPath } from '../config.js';
import { canonicalDirPath, isPathWithin } from '../workspace/registry.js';
import type {
  GitAbortMergeResult,
  GitShadowDeleteResult,
  GitMergeIntoIndexResult,
  GitMergePrimitiveRefusal,
  GitPendingChangesResult,
  GitChangedFile,
  GitChangeState,
  GitChangesResult,
  GitChangesGroup,
  GitAheadBehindStatus,
  GitCommitResult,
  GitErrorRecovery,
  GitFetchResponse,
  GitMergeTreeResult,
  GitConflictFile,
  GitConflictKind,
  GitConflictVersions,
  GitShadow,
  GitSyncResponse,
  GitPushResult,
  GitPublishResult,
  GitRefDiff,
  GitRepoInfo,
  GitUpstreamPathResult,
  GitBlameResult,
  GitCommitSummary,
  GitDiffTextResult,
  GitFileAtRefResult,
  GitHistoryFile,
  GitLogResult,
  GitRefNotFound,
  GitRefs,
  GitShowCommitResult,
} from '../../shared/git.js';
import { emitToRepoRooms, type WsEmitter } from '../ws/project-emitter.js';
import { openBlobReader, type BlobReader } from './git-blob-reader.js';

const pexec = promisify(execFile);

/**
 * 2.1.10 (M28 h8tvjbdd): limit for a network git operation (`fetch`, `push`,
 * `sync`; 2.1.97: `deleteShadowRefs`) — missing credentials, a rejected auth
 * or a hung remote end as `status: 'error'` instead of a request that never
 * returns.
 */
export const GIT_NETWORK_TIMEOUT_MS = 60_000;

/**
 * 2.1.10 (M28 ezudoqef): ONE lock per repository over every operation of this
 * module that writes to `.git` — release commit, project commit, push,
 * fetch and sync. Release-driven operations WAIT (`run`); sidebar
 * operations (`fetch`, `sync`) REFUSE with `busy` when it is taken
 * (`tryRun`). Status reads never take it. The hand-off in `release()` keeps
 * the lock held while a waiter exists, so a `tryRun` can never slip in between
 * one holder and the next queued one.
 *
 * 2.1.47 (M28 ezudoqef): taking the lock hands out a HANDLE (`GitLockHandle`),
 * passed to `fn`. The lock is not reentrant — an operation that holds it can
 * never take it a second time — so the holder passes its handle on, and a
 * primitive called with the live handle runs under the held lock instead of
 * waiting for it (which would hang forever). A handle is live only while its
 * holder runs: after the release it no longer opens anything.
 *
 * 2.1.97 (M28 ezudoqef): the deletion of shadow refs on a rejection
 * (`deleteShadowRefs`) is covered too — only ever under the caller's handle.
 */
export class GitRepoLock {
  private locked = false;
  private holder: GitLockHandle | null = null;
  private readonly waiters: Array<(handle: GitLockHandle) => void> = [];

  get isHeld(): boolean {
    return this.locked;
  }

  /** Is `handle` the live handle of this lock's current holder? */
  holds(handle: GitLockHandle | undefined): boolean {
    return handle !== undefined && handle === this.holder;
  }

  private grant(): GitLockHandle {
    const handle: GitLockHandle = Object.freeze({ [LOCK_HANDLE]: true as const });
    this.holder = handle;
    return handle;
  }

  private release(): void {
    this.holder = null;
    // Hand-off: a waiter inherits the lock without it ever reading as free.
    const next = this.waiters.shift();
    if (next) next(this.grant());
    else this.locked = false;
  }

  /** Run `fn` with the lock already held through `handle`; release when it settles. */
  private async runHeld<T>(handle: GitLockHandle, fn: (handle: GitLockHandle) => Promise<T>): Promise<T> {
    try {
      return await fn(handle);
    } finally {
      this.release();
    }
  }

  /**
   * Wait for the lock, run `fn`, release. A free lock is taken and `fn` started
   * in the same tick (like `tryRun`) — no microtask gap before the holder runs.
   */
  run<T>(fn: (handle: GitLockHandle) => Promise<T>): Promise<T> {
    if (!this.locked) {
      this.locked = true;
      return this.runHeld(this.grant(), fn);
    }
    return new Promise<GitLockHandle>((resolve) => this.waiters.push(resolve)).then((handle) =>
      this.runHeld(handle, fn),
    );
  }

  /** Run `fn` under the lock if it is free right now; `null` (no call) when it is taken. */
  tryRun<T>(fn: (handle: GitLockHandle) => Promise<T>): Promise<T> | null {
    if (this.locked) return null;
    this.locked = true;
    return this.runHeld(this.grant(), fn);
  }
}

const LOCK_HANDLE: unique symbol = Symbol('git-lock-handle');

/**
 * 2.1.47 (M28 ezudoqef): the handle of a taken repository lock — opaque; the
 * only way to work under a lock that is already taken. Obtained from
 * `GitService.tryWithRepoLock` (or `GitRepoLock.run`/`tryRun`).
 */
export interface GitLockHandle {
  readonly [LOCK_HANDLE]: true;
}

/**
 * 2.1.47: a repository whose merge-primitive gate the caller already read
 * under the lock it holds — its root and the lock's live handle. The merge
 * primitives take it to skip their own gate (root and branch cannot change
 * while the lock is held); a handle that is no longer live is ignored.
 */
export interface GitHeldRepo {
  root: string;
  lock: GitLockHandle;
}

/** 2.1.97: one shadow ref of a rejection — its id, full ref name and expected tip SHA. */
interface ShadowRefDeletion {
  id: string;
  ref: string;
  sha: string;
}

/** Locks keyed by repository (worktree root) — several projects in one repo share one. */
const repoLocks = new Map<string, GitRepoLock>();

function lockForKey(key: string): GitRepoLock {
  let lock = repoLocks.get(key);
  if (!lock) {
    lock = new GitRepoLock();
    repoLocks.set(key, lock);
  }
  return lock;
}

/**
 * 2.1.158 (M28 `awf7h6j1`): the freshness threshold of the non-blocking
 * fetch — within it since the start of the last fetch, a non-blocking call
 * does not fetch (unless the caller forces it).
 */
export const FETCH_FRESHNESS_MS = 60_000;

/**
 * 2.1.158 (M28 `awf7h6j1`): the result of `GitService.fetchNonBlocking` —
 * returned at once, it never carries the fetch's own result (that reaches the
 * callers by `git:status-changed` after `fetched`). `joined` — a fetch of the
 * repository was already in flight; `fresh` — within the freshness threshold;
 * `started` — a fetch started in the background.
 */
export type GitNonBlockingFetchResult =
  | { status: 'skipped' }
  | { status: 'no-upstream' }
  | { status: 'joined' }
  | { status: 'fresh' }
  | { status: 'busy' }
  | { status: 'started' };

/**
 * 2.1.158 (M28 `awf7h6j1`): the fetch markers of a repository — ISO times of
 * the start of the last fetch that began and of the end of the last fetch
 * that ended `fetched`; `null` when none in this process.
 */
export interface GitFetchMarkers {
  lastStartedAt: string | null;
  lastFetchedAt: string | null;
}

/** 2.1.158 (M28 `awf7h6j1`): the key of a repository in the process maps below — its realpath'd root. */
function repoKey(root: string): string {
  return realpathOfNearestAncestor(root) ?? path.resolve(root);
}

/** 2.1.158 (M28 `awf7h6j1`): fetches in flight, keyed by repository root — a non-blocking call joins one. */
const fetchesInFlight = new Map<string, Promise<GitFetchResponse>>();

/** 2.1.158 (M28 `awf7h6j1`): fetch markers (epoch ms), keyed by repository root; process memory only. */
const fetchMarkerStore = new Map<string, { startedAt: number | null; fetchedAt: number | null }>();

/**
 * 2.1.64 (M28 xp56ebqc, "Oczyszczony remote"): a remote address without
 * credentials. `http(s)`: the whole userinfo goes. SSH (`ssh://` or the
 * scp-like `user@host:path`): the user stays, the password goes. Anything
 * else (a local path, `file://`) is returned as it is.
 */
export function sanitizeRemoteUrl(url: string): string {
  const trimmed = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (scheme) {
    const proto = scheme[1]!.toLowerCase();
    const rest = trimmed.slice(scheme[0].length);
    const slash = rest.indexOf('/');
    const authority = slash === -1 ? rest : rest.slice(0, slash);
    const tail = slash === -1 ? '' : rest.slice(slash);
    const at = authority.lastIndexOf('@');
    if (at === -1) return trimmed;
    const userinfo = authority.slice(0, at);
    const host = authority.slice(at + 1);
    if (proto === 'http' || proto === 'https') return `${scheme[0]}${host}${tail}`;
    if (proto === 'ssh' || proto === 'git+ssh' || proto === 'ssh+git') {
      const user = userinfo.split(':')[0] ?? '';
      return `${scheme[0]}${user ? `${user}@` : ''}${host}${tail}`;
    }
    return trimmed;
  }
  // scp-like SSH: `[user[:password]@]host:path` (no scheme, a colon before any slash).
  const scp = /^([^@/]+)@([^/:]+:.*)$/.exec(trimmed);
  if (scp) {
    const user = scp[1]!.split(':')[0] ?? '';
    return user ? `${user}@${scp[2]}` : scp[2]!;
  }
  return trimmed;
}

/**
 * A path relative to the repository root, `/`-separated, without `./` — or
 * `null` when it is absolute, empty or climbs out of the root.
 */
function normalizeRepoRelPath(p: string): string | null {
  const unified = p.replace(/\\/g, '/');
  if (!unified || path.posix.isAbsolute(unified) || path.win32.isAbsolute(p)) return null;
  const norm = path.posix.normalize(unified).replace(/\/+$/, '');
  if (norm === '.' || norm === '..' || norm.startsWith('../')) return null;
  return norm;
}

/**
 * 2.1.46 (M28 eu1rffp6 / dadc3w49 / 5eyq89gb): the shadow-ref namespace —
 * someone else's not-yet-accepted versions of the specification. Excluded from
 * the release-marker search, fetched by its own forced refspec, listed by
 * `listShadows()`.
 */
const SHADOW_REF_PREFIX = 'refs/runs/';
/**
 * A glob for the refspec and `--exclude` only — both match `*` across `/`, so
 * it covers `refs/runs/<id>/work`. `for-each-ref` matches globs per path
 * component (WM_PATHNAME): there, pass `SHADOW_REF_PREFIX` instead.
 */
const SHADOW_REF_PATTERN = `${SHADOW_REF_PREFIX}*`;
/** Bound on `resolveReleaseCommit`'s marker cache (cleared whole when reached). */
const RELEASE_MARKER_CACHE_MAX = 2048;
/** Forced (`+`) — a shadow is rewritten now and then; `--prune` with it touches only this namespace. */
const SHADOW_REFSPEC = `+${SHADOW_REF_PATTERN}:${SHADOW_REF_PATTERN}`;

/**
 * 2.1.46 (M28 dadc3w49, review rev-0001): at most this many shadow refs are
 * checked at once by `listShadows()` (each check = up to two git
 * subprocesses), so a namespace with hundreds of shadows never fans out into
 * hundreds of concurrent spawns.
 */
export const SHADOW_SCAN_CONCURRENCY = 4;

/** `fn` over `items` with at most `limit` calls in flight; results in input order. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * 2.1.46 (tech-stack row Git): the trial merge `git merge-tree --write-tree`
 * needs git ≥ 2.38. Older git → `mergeTree()` answers `unsupported` and the
 * shadow preview falls back to `shadow-only`.
 */
const TRIAL_MERGE_MIN_GIT_VERSION = { major: 2, minor: 38 } as const;

/**
 * Does the git that printed `versionOutput` (`git --version`, e.g.
 * `git version 2.39.3 (Apple Git-145)`) support the trial merge? An unreadable
 * version is not a supported one. Pure — the version is injected.
 */
export function supportsTrialMerge(versionOutput: string): boolean {
  const m = versionOutput.match(/(\d+)\.(\d+)/);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const min = TRIAL_MERGE_MIN_GIT_VERSION;
  return major > min.major || (major === min.major && minor >= min.minor);
}

/** `git --version` output, read once per process (the binary does not change under a running server). */
let gitVersionOutput: Promise<string | null> | null = null;

/**
 * 2.1.111 (M28 mm4bidri, code-snippet `git-service-contract`): the base
 * predicate — does `dir` lie in the worktree of some git repository
 * (`git rev-parse --show-toplevel` run in it)? No requirement on a project's
 * roots. Called by project activation and registration (a dir outside any
 * repository ends in an error with its cause) and by `detect()`. Never
 * throws: a failing command, a missing directory or a missing `git` binary
 * read as `false` — the missing binary is the server start's check, not
 * this predicate's.
 */
export async function isInsideWorktree(dir: string): Promise<boolean> {
  // 2.1.112 (M28 a43bhnvu): the projection of `repoRoot` — true only for `root`.
  return (await projectlessGit.repoRoot(dir)).status === 'root';
}

/* ------------------------------------------------------------------------ */
/* 2.1.112 (M28 52pqopcf, code-snippet `git-service-projectless-contract`):   */
/* the operations without a project context.                                 */
/* ------------------------------------------------------------------------ */

/** An author identity given to `initRepo` — written to that repository's config only. */
export type GitIdentity = { name: string; email: string };

/** One move of `movePaths`, both paths relative to the repository root given. */
export type GitMove = { from: string; to: string };

export type GitRepoRootResult =
  | { status: 'root'; root: string }
  | { status: 'not-a-repo' }
  | { status: 'error'; message: string };

export type GitFindFilesResult = { status: 'ok'; paths: string[] } | { status: 'error'; message: string };

export type GitMovePathsResult =
  | { status: 'moved'; moves: GitMove[] }
  | { status: 'error'; message: string; moved: GitMove[] };

export type GitInitRepoResult =
  | { status: 'initialized'; root: string; sha: string; branch: 'main' }
  | { status: 'identity-missing' }
  | { status: 'error'; message: string };

/** 2.1.113 (M28 xa4mrhx3): what `commitPaths` commits and with which message. */
export type GitCommitPathsOptions = {
  /** Relative to the root given; only these paths enter the commit. */
  paths: string[];
  /** The first line of the message. */
  subject: string;
  body?: string;
  /** E.g. `{ 'C4s-Step': 'plan' }` — written last, one `Key: value` line each. */
  trailers: Record<string, string>;
  /**
   * 2.1.116 (M66 `0funew1v`): paths relative to the root that never enter the
   * commit, even under one of `paths` (`.` included) — e.g. the directory of
   * the Remote Run records.
   */
  exclude?: string[];
};

/** 2.1.113 (M28 xa4mrhx3): no push and no git hooks, whatever the result. */
export type GitCommitPathsResult =
  | { status: 'committed'; sha: string }
  | { status: 'nothing-to-commit' }
  | { status: 'error'; message: string };

/**
 * 2.1.199 (M28 `j679fh8k`, code-snippet `git-service-projectless-contract`):
 * the result of `commitWorkspaceComposition` — the statuses of the release
 * family, without `recovery` (no repair window follows a composition change).
 * `gitPush` is `null` whenever `gitSync` is not `committed`.
 */
export type GitWorkspaceCompositionResult = {
  gitSync:
    | { status: 'committed'; sha: string; branch: string }
    | { status: 'nothing-to-commit' }
    | { status: 'skipped' }
    | { status: 'error'; message: string };
  gitPush:
    | { status: 'pushed' }
    | { status: 'nothing-to-push' }
    | { status: 'skipped' }
    | { status: 'no-upstream' }
    | { status: 'error'; message: string }
    | null;
};

/**
 * 2.1.112 (M28 52pqopcf): the second part of the `gitService` contract. Every
 * operation takes a directory or a repository root as a parameter, reads no
 * project `cwd`, has no `detect()` gate and never throws — a git failure is an
 * `error` result carrying git's message.
 */
export interface GitServiceProjectless {
  repoRoot(dir: string): Promise<GitRepoRootResult>;
  findFiles(root: string, pattern: string): Promise<GitFindFilesResult>;
  movePaths(root: string, moves: GitMove[]): Promise<GitMovePathsResult>;
  commitPaths(root: string, opts: GitCommitPathsOptions): Promise<GitCommitPathsResult>;
  initRepo(dir: string, identity?: GitIdentity): Promise<GitInitRepoResult>;
  /**
   * 2.1.199 (M28 `j679fh8k`): commit and push of the workspace composition —
   * a gate without the "at least one project" condition, no `busy` refusal
   * on a turn or a run, no recovery; never throws.
   */
  commitWorkspaceComposition(root: string, opts: GitCommitPathsOptions): Promise<GitWorkspaceCompositionResult>;
}

/** The branch `initRepo` creates and the subject of its single empty commit. */
const INIT_BRANCH = 'main' as const;
const INIT_COMMIT_SUBJECT = 'Initial commit';

/**
 * git's answer that a directory lies in no repository at all — `fatal: not a
 * git repository (or any of the parent directories): .git`, or `(or any parent
 * up to mount point …)` at a filesystem boundary. A `.git` pointing nowhere
 * (`fatal: not a git repository: /x`), "dubious ownership" and the like do not
 * match: those are errors, not "no repository".
 */
const NOT_A_REPO_MESSAGE = /not a git repository \(or any (?:of the )?parent/i;

/** git's messages untranslated, so `NOT_A_REPO_MESSAGE` reads them under any locale. */
function untranslatedGitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' };
}

function runGitIn(dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return pexec('git', args, { cwd: dir, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
}

/** A non-empty value of `key` from the git config seen in `dir` (repository, global, system); `''` when unset. */
async function gitConfigValue(dir: string, key: string): Promise<string> {
  try {
    const { stdout } = await runGitIn(dir, ['config', '--get', key]);
    return stdout.trim();
  } catch {
    return '';
  }
}

/**
 * 2.1.112 (M28 a43bhnvu): the absolute worktree root for `dir` —
 * `git rev-parse --show-toplevel` run in it. `not-a-repo` only when git says
 * the directory lies in no repository; every other failure (dubious
 * ownership, a missing binary, a broken `.git`, a missing directory) is
 * `error`.
 */
async function repoRootOf(dir: string): Promise<GitRepoRootResult> {
  const where = await worktreeTopOf(dir);
  return where.status === 'root' ? { status: 'root', root: path.resolve(where.root) } : where;
}

/**
 * `repoRootOf` without the normalisation: `root` is git's own `--show-toplevel`
 * output, trimmed — the exact form `probeRoot()` returns and the project
 * operations key `repoLocks` with (on Windows git prints `C:/x/repo`, which
 * `path.resolve` would turn into `C:\x\repo`, a different key).
 */
async function worktreeTopOf(dir: string): Promise<GitRepoRootResult> {
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
  try {
    const { stdout } = await runGitIn(real, ['rev-parse', '--show-toplevel'], untranslatedGitEnv());
    const top = stdout.trim();
    if (!top) return { status: 'error', message: `git printed no worktree root for ${real}` };
    return { status: 'root', root: top };
  } catch (err) {
    const message = errMessage(err);
    if (NOT_A_REPO_MESSAGE.test(message)) return { status: 'not-a-repo' };
    return { status: 'error', message };
  }
}

/**
 * 2.1.112 (M28 iaghoyxl): the paths, relative to `root`, of the files matching
 * `pattern` — tracked ones and untracked ones that are not ignored
 * (`git ls-files --cached --others --exclude-standard`). An ignored file is
 * never listed. `pattern` is a git glob pathspec relative to `root`
 * (`**\/workspace.json` matches at any depth); a pattern starting with `:`
 * is passed as it is (own pathspec magic). Reads only, no lock.
 */
async function findFilesIn(root: string, pattern: string): Promise<GitFindFilesResult> {
  if (!pattern) return { status: 'error', message: 'findFiles: empty pattern' };
  const pathspec = pattern.startsWith(':') ? pattern : `:(glob)${pattern}`;
  try {
    const { stdout } = await runGitIn(root, [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      pathspec,
    ]);
    return { status: 'ok', paths: [...new Set(splitNul(stdout))].sort() };
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
}

/**
 * Remove `dir` and its ancestors up to and including `top` while each is an
 * empty directory — undoing a `mkdirSync(recursive)` whose first created
 * directory was `top`. Best effort: a failure stops quietly.
 */
function removeEmptyDirsUpTo(dir: string, top: string): void {
  const stop = path.resolve(top);
  let current = path.resolve(dir);
  for (;;) {
    const rel = path.relative(stop, current);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return;
    try {
      if (fs.readdirSync(current).length > 0) return;
      fs.rmdirSync(current);
    } catch {
      return;
    }
    if (current === stop) return;
    current = path.dirname(current);
  }
}

/**
 * 2.1.112 (M28 l4jdpvxu, q7kn7w0w): move each pair with `git mv`, under the
 * repository lock keyed by the repository root of `root` (the same
 * `repoLocks` key the project operations use), WAITING for it like the
 * release-driven operations. Nothing is committed. On the first failing pair:
 * `error` with the pairs moved before it — rolling them back is the caller's.
 * A missing parent directory of `to` is created first; when that pair's
 * `git mv` fails, the directories created for it are removed again (only if
 * still empty), so a failure leaves no trace of its own on disk.
 */
async function movePathsIn(root: string, moves: GitMove[]): Promise<GitMovePathsResult> {
  // The raw show-toplevel output — the same lock key probeRoot() yields.
  const where = await worktreeTopOf(root);
  if (where.status !== 'root') {
    return {
      status: 'error',
      message: where.status === 'error' ? where.message : `${root} does not lie in a git repository`,
      moved: [],
    };
  }
  let real: string;
  try {
    real = fs.realpathSync(root);
  } catch (err) {
    return { status: 'error', message: errMessage(err), moved: [] };
  }
  try {
    return await lockForKey(where.root).run(async (): Promise<GitMovePathsResult> => {
      const moved: GitMove[] = [];
      for (const move of moves) {
        let createdTop: string | undefined;
        try {
          const parent = path.dirname(path.resolve(real, move.to));
          if (!fs.existsSync(parent)) createdTop = fs.mkdirSync(parent, { recursive: true });
          await runGitIn(real, ['mv', '--', move.from, move.to]);
          moved.push({ from: move.from, to: move.to });
        } catch (err) {
          if (createdTop) removeEmptyDirsUpTo(path.dirname(path.resolve(real, move.to)), createdTop);
          return { status: 'error', message: errMessage(err), moved };
        }
      }
      return { status: 'moved', moves: moved };
    });
  } catch (err) {
    return { status: 'error', message: errMessage(err), moved: [] };
  }
}

/** A trailer key git reads as one: letters, digits and `-`, starting with a letter or digit. */
const TRAILER_KEY = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** The message of a `commitPaths` commit: subject, optional body, trailers last — or what makes the input invalid. */
function commitPathsMessage(opts: GitCommitPathsOptions): { message: string } | { error: string } {
  const subject = opts.subject.trim();
  if (!subject) return { error: 'commitPaths: empty subject' };
  if (/[\r\n]/.test(subject)) return { error: 'commitPaths: the subject must be a single line' };
  const parts = [subject];
  const body = (opts.body ?? '').replace(/\r\n/g, '\n').trim();
  if (body) parts.push(body);
  const trailerLines: string[] = [];
  for (const [key, value] of Object.entries(opts.trailers ?? {})) {
    if (!TRAILER_KEY.test(key)) return { error: `commitPaths: invalid trailer key "${key}"` };
    const v = String(value).trim();
    if (!v || /[\r\n]/.test(v)) return { error: `commitPaths: the trailer "${key}" needs a non-empty single-line value` };
    trailerLines.push(`${key}: ${v}`);
  }
  if (trailerLines.length > 0) parts.push(trailerLines.join('\n'));
  return { message: `${parts.join('\n\n')}\n` };
}

/**
 * 2.1.113 (M28 xa4mrhx3, q7kn7w0w, dj6r1sam): commit ONLY `opts.paths` of the
 * repository at `root` — changes in tracked files and untracked files that
 * are not ignored, as they are in the working tree — with `opts.subject`, the
 * optional `opts.body` and `opts.trailers`. Every other change in the index
 * and the working tree stays untouched and out of the commit.
 *
 * How: the tree is built in a SCRATCH index (`GIT_INDEX_FILE`) — HEAD's tree
 * plus the given paths from the working tree — and committed with
 * `commit-tree` + `update-ref HEAD` (the branch HEAD points at moves; no
 * branch is switched, nothing is pushed). Afterwards the real index is reset
 * to the new commit for the committed files only, so they do not read as
 * staged changes. No git hook runs — neither the repository's nor a global
 * one: every command gets `core.hooksPath` pointing at an empty directory of
 * its own (`commit-tree` runs no commit hooks anyway; this also silences
 * `reference-transaction`).
 *
 * Under the repository lock keyed by the repository root of `root` (the same
 * `repoLocks` key the project operations use), WAITING for it like the
 * release-driven operations. A commit of this operation is never a release:
 * it goes through no release entry point (`commitOnRelease`) and records nothing in the release store — its consumer is
 * the workflow loop (M66 g7e2ozoz). Which paths to pass is the caller's. A
 * dir outside any repository is `error`.
 */
async function commitPathsIn(root: string, opts: GitCommitPathsOptions): Promise<GitCommitPathsResult> {
  const msg = commitPathsMessage(opts);
  if ('error' in msg) return { status: 'error', message: msg.error };
  const rels: string[] = [];
  for (const p of opts.paths ?? []) {
    // `.` is the whole tree (a `whole-tree` commit scope, M66) — the root itself
    // is inside the root; `normalizeRepoRelPath` rejects it for file paths only.
    const unified = p.replace(/\\/g, '/');
    if (unified && path.posix.normalize(unified).replace(/\/+$/, '') === '.') {
      rels.push('.');
      continue;
    }
    const rel = normalizeRepoRelPath(p);
    if (rel === null) return { status: 'error', message: `commitPaths: ${JSON.stringify(p)} is not a path inside the root` };
    rels.push(rel);
  }
  // The raw show-toplevel output — the same lock key probeRoot() yields.
  const where = await worktreeTopOf(root);
  if (where.status !== 'root') {
    return {
      status: 'error',
      message: where.status === 'error' ? where.message : `${root} does not lie in a git repository`,
    };
  }
  if (rels.length === 0) return { status: 'nothing-to-commit' };
  let real: string;
  try {
    real = fs.realpathSync(root);
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
  try {
    return await lockForKey(where.root).run(async (): Promise<GitCommitPathsResult> => {
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-commit-paths-'));
      try {
        const hooksDir = path.join(scratch, 'no-hooks');
        fs.mkdirSync(hooksDir);
        const noHooks = ['-c', `core.hooksPath=${hooksDir}`];
        const scratchEnv: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
        const run = (args: string[], env?: NodeJS.ProcessEnv) => runGitIn(real, [...noHooks, ...args], env);

        const parent = await run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
          .then((r) => r.stdout.trim())
          .catch(() => '');
        if (parent) await run(['read-tree', parent], scratchEnv);
        else await run(['read-tree', '--empty'], scratchEnv);

        // The files under the given paths: tracked in HEAD (also deleted ones)
        // and untracked, not ignored. A path matching nothing lists nothing.
        const listed = await run(
          ['--literal-pathspecs', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...rels],
          scratchEnv,
        );
        const excluded = (opts.exclude ?? [])
          .map((p) => normalizeRepoRelPath(p))
          .filter((p): p is string => p !== null && p !== '.');
        const files = [...new Set(splitNul(listed.stdout))].filter(
          (f) => !excluded.some((e) => f === e || f.startsWith(`${e}/`)),
        );
        if (files.length === 0) return { status: 'nothing-to-commit' };

        // The list goes through a file, not argv: a whole-tree scope names every
        // file of the repository, far past the OS argument limit (spawn E2BIG).
        const pathspecFile = path.join(scratch, 'pathspec');
        fs.writeFileSync(pathspecFile, files.join('\0'));
        const fromFile = [`--pathspec-from-file=${pathspecFile}`, '--pathspec-file-nul'];
        // `-f`: a TRACKED file matching .gitignore is still tracked, and naming it
        // makes `add` refuse without it. The list holds no untracked ignored file
        // (`--exclude-standard` above) and the pathspecs are literal, so nothing
        // beyond the list is added.
        await run(['--literal-pathspecs', 'add', '-A', '-f', ...fromFile], scratchEnv);
        const tree = (await run(['write-tree'], scratchEnv)).stdout.trim();
        if (parent) {
          const parentTree = (await run(['rev-parse', `${parent}^{tree}`])).stdout.trim();
          if (tree === parentTree) return { status: 'nothing-to-commit' };
        }

        const messageFile = path.join(scratch, 'message');
        fs.writeFileSync(messageFile, msg.message);
        const sha = (await run(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', messageFile])).stdout.trim();
        // Follows the symbolic HEAD: the current branch moves; old value guards a race.
        await run(['update-ref', '-m', `commit: ${opts.subject.trim()}`, 'HEAD', sha, parent]);

        // The committed files leave the real index's staged changes.
        try {
          await run(['--literal-pathspecs', 'reset', '-q', sha, ...fromFile]);
        } catch (err) {
          console.warn('[git] commitPaths: resetting the index of the committed paths failed:', errMessage(err));
        }
        return { status: 'committed', sha };
      } catch (err) {
        return { status: 'error', message: errMessage(err) };
      } finally {
        try {
          fs.rmSync(scratch, { recursive: true, force: true });
        } catch {
          // best-effort
        }
      }
    });
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
}

/**
 * 2.1.112 (M28 wkbql4d1): create a repository in `dir` — branch `main`,
 * exactly one initial commit with an empty tree (no user file is staged, they
 * stay untracked), no remote. A given identity goes to THIS repository's
 * config only, never the global one; with none given and none in the git
 * config, `identity-missing` before anything is created. A `dir` already in a
 * repository (or one git cannot read) is `error` with no change on disk. Runs
 * outside any lock — there is no repository root to key it by yet. A failure
 * after `git init` removes the `.git` it created, so no repository without a
 * commit is left behind.
 */
async function initRepoIn(dir: string, identity?: GitIdentity): Promise<GitInitRepoResult> {
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
  if (!isDirectoryOnDisk(real)) return { status: 'error', message: `${real} is not a directory` };

  const where = await repoRootOf(real);
  if (where.status === 'root') {
    return { status: 'error', message: `${real} already lies in the git repository at ${where.root}` };
  }
  if (where.status === 'error') return { status: 'error', message: where.message };

  if (identity) {
    if (!identity.name.trim() || !identity.email.trim()) {
      return { status: 'error', message: 'initRepo: the identity needs a non-empty name and email' };
    }
  } else {
    const [name, email] = await Promise.all([gitConfigValue(real, 'user.name'), gitConfigValue(real, 'user.email')]);
    if (!name || !email) return { status: 'identity-missing' };
  }

  const gitDir = path.join(real, '.git');
  const gitDirExisted = fs.existsSync(gitDir);
  try {
    await runGitIn(real, ['init', '--quiet']);
    // Independent of `init.defaultBranch` and of git's age (`init -b` needs 2.28).
    await runGitIn(real, ['symbolic-ref', 'HEAD', `refs/heads/${INIT_BRANCH}`]);
    if (identity) {
      await runGitIn(real, ['config', '--local', 'user.name', identity.name.trim()]);
      await runGitIn(real, ['config', '--local', 'user.email', identity.email.trim()]);
    }
    // The index is empty — the commit's tree is the empty tree.
    await runGitIn(real, ['commit', '--allow-empty', '--no-verify', '--quiet', '-m', INIT_COMMIT_SUBJECT]);
    const sha = (await runGitIn(real, ['rev-parse', 'HEAD'])).stdout.trim();
    const top = (await runGitIn(real, ['rev-parse', '--show-toplevel'])).stdout.trim();
    return { status: 'initialized', root: top ? path.resolve(top) : real, sha, branch: INIT_BRANCH };
  } catch (err) {
    if (!gitDirExisted) {
      try {
        fs.rmSync(gitDir, { recursive: true, force: true });
      } catch {
        // best-effort: the error below is what the caller acts on
      }
    }
    return { status: 'error', message: errMessage(err) };
  }
}

/**
 * 2.1.112 (M28 52pqopcf): the operations without a project context, usable
 * before any project context exists (the process start, turning a project
 * into a workspace). `GitService` exposes the same methods.
 */
export const projectlessGit: GitServiceProjectless = {
  repoRoot: repoRootOf,
  findFiles: findFilesIn,
  movePaths: movePathsIn,
  commitPaths: commitPathsIn,
  initRepo: initRepoIn,
  commitWorkspaceComposition: commitWorkspaceCompositionIn,
};

/**
 * 2.1.199 (M28 `7y1m7skv`, M49 `7xmafzkd`): the git services of the
 * workspace's built projects, read per call — the rooms
 * `commitWorkspaceComposition` sends `git:status-changed` to (the same routing
 * as fetch, sync and the GIT page's push: every project whose repository root
 * is the operation's). Wired by the process; unwired: no room is told.
 */
let workspaceGitServices: () => readonly GitService[] = () => [];

/** 2.1.199: wire the git services of the workspace's built projects (see `workspaceGitServices`). */
export function setWorkspaceGitServices(services: () => readonly GitService[]): void {
  workspaceGitServices = services;
}

/** 2.2.40 (M28 dlxy98m9): one project record of the workspace registry as `listChanges` groups by it. */
export interface WorkspaceRepoProject {
  id: string;
  /** The name the workspace list shows (`readPeerConfigSummary(cwd).name ?? id`). */
  name: string;
  /** The project's directory (`ProjectRecord.cwd`). */
  cwd: string;
}

/**
 * 2.2.40 (M28 dlxy98m9): EVERY project of the workspace registry (built or
 * not), read per call — `listChanges` picks the ones whose directory has the
 * repository's root and groups the entries by their directories. Wired by the
 * process; unwired: no project, every entry lies outside the projects.
 */
let workspaceRepoProjects: () => readonly WorkspaceRepoProject[] = () => [];

/** 2.2.40: wire the workspace's project records (see `workspaceRepoProjects`). */
export function setWorkspaceRepoProjects(projects: () => readonly WorkspaceRepoProject[]): void {
  workspaceRepoProjects = projects;
}

/**
 * 2.2.20 (M28 `88mvpxhp`, M31 `bblc0pf2`): the registry roots of the
 * workspace's projects as the shadow list reads them (`setRepoProjectRoots`).
 * The system roots (kinds with source `code`) of EVERY project record, built or
 * not: the subjects of the record's type copy (`capabilitiesOfCopy`, read from
 * the project type registry, no context built) give the roots present in it
 * (`codeRootsFor`), each at the project's directory plus the kind's fixed dir;
 * an unknown copy (`null`) gives no system root. The user roots (source
 * `config`) come, as before, from the built projects' git services. Roots
 * outside the repository are left out by the list itself.
 */
export function workspaceRepoProjectRoots(input: {
  projects: ReadonlyArray<{ cwd: string; projectType?: string | null }>;
  capabilitiesOfCopy: (copyType: string | undefined) => ReadonlySet<string> | null;
  liveGitServices: readonly GitService[];
}): Array<{ dir: string; kind: RootKind }> {
  const userKinds = new Set<RootKind>(USER_ROOT_KINDS);
  const userRoots = input.liveGitServices.flatMap((git) => git.projectRegistryRoots().filter((r) => userKinds.has(r.kind)));
  const systemRoots = input.projects.flatMap((p) => {
    const capabilities = input.capabilitiesOfCopy(p.projectType ?? undefined);
    if (!capabilities) return [];
    return codeRootsFor(capabilities).map((r) => ({ dir: path.resolve(p.cwd, r.dir), kind: r.kind as RootKind }));
  });
  return [...userRoots, ...systemRoots];
}

/**
 * 2.1.199 (M49 `7xmafzkd`): `git:status-changed { headChanged }` once to the
 * room of every built project lying in the repository at `root` (compared by
 * realpath). Never throws.
 */
async function fanOutStatusChangedToRepo(root: string, headChanged: boolean): Promise<void> {
  try {
    const services = [...new Set(workspaceGitServices())];
    const probed = await Promise.all(services.map((svc) => svc.probeRepo().catch(() => null)));
    const inRepo = services.filter((_, i) => {
      const rootPath = probed[i]?.rootPath;
      return !!rootPath && sameRealDir(rootPath, root);
    });
    GitService.emitStatusChangedToRepo(inRepo, headChanged);
  } catch (err) {
    console.warn('[git] git:status-changed fan-out failed:', errMessage(err));
  }
}

/**
 * 2.1.10 (M28 h8tvjbdd): run a NETWORK git command (`fetch`, `push`,
 * `ls-remote`) non-interactively with a time limit — no terminal prompt
 * (`GIT_TERMINAL_PROMPT=0`), no askpass helper (`GIT_ASKPASS`/`SSH_ASKPASS`
 * empty), no interactive credential manager (`GCM_INTERACTIVE=never`), SSH in
 * batch mode (`-o BatchMode=yes` appended to the user's own ssh command).
 * Non-interactive credential helpers (keychain, store) keep working. A
 * timeout rejects with a git-style message in `stderr`. The single copy of
 * these rules: `GitService.gitNetwork` and the projectless composition push
 * both run through it.
 */
async function runGitNetworkIn(args: string[], dir: string): Promise<{ stdout: string; stderr: string }> {
  const configuredSsh = await runGitIn(dir, ['config', '--get', 'core.sshCommand'])
    .then((r) => r.stdout.trim())
    .catch(() => '');
  const sshBase = process.env.GIT_SSH_COMMAND || configuredSsh || 'ssh';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_SSH_COMMAND: `${sshBase} -o BatchMode=yes`,
  };
  try {
    return await pexec('git', args, { cwd: dir, env, timeout: GIT_NETWORK_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    const e = err as { killed?: boolean; signal?: string | null; stderr?: string };
    if (e && (e.killed || e.signal === 'SIGTERM')) {
      const partial = (e.stderr ?? '').trim();
      const timeoutMsg = `git ${args[0]} timed out after ${GIT_NETWORK_TIMEOUT_MS / 1000} s`;
      throw Object.assign(new Error(timeoutMsg), {
        stderr: partial ? `${partial}\n${timeoutMsg}` : timeoutMsg,
        timedOut: true,
      });
    }
    throw err;
  }
}

/**
 * The upstream of `branch` in the repository at `root`: its remote
 * (`branch.<b>.remote`) and the remote ref it merges (`branch.<b>.merge`,
 * e.g. `refs/heads/main`) — `null` when either is unset. Read from config
 * rather than `@{upstream}`, which fails until the remote-tracking ref has
 * been fetched once.
 */
async function branchUpstreamIn(root: string, branch: string): Promise<{ remote: string; merge: string } | null> {
  const get = (key: string) =>
    runGitIn(root, ['config', '--get', key])
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
  const [remote, merge] = await Promise.all([get(`branch.${branch}.remote`), get(`branch.${branch}.merge`)]);
  return remote && merge ? { remote, merge } : null;
}

/**
 * (M28 sw1u84nn, h8tvjbdd): the push core shared by `GitService.push` and
 * the projectless composition push — pushes `branch` of the repository at
 * `root` to its upstream (`git push <remote> refs/heads/<branch>:<merge>`),
 * non-interactively. No upstream → `no-upstream`; git's "Everything
 * up-to-date" → `nothing-to-push`. Takes no lock. THROWS on a network
 * failure or a rejection — the caller maps the error.
 */
async function pushBranchToUpstreamIn(
  root: string,
  branch: string,
): Promise<{ status: 'no-upstream' } | { status: 'nothing-to-push' } | { status: 'pushed' }> {
  const upstream = await branchUpstreamIn(root, branch);
  if (!upstream) return { status: 'no-upstream' };
  const { stdout, stderr } = await runGitNetworkIn(
    ['push', upstream.remote, `refs/heads/${branch}:${upstream.merge}`],
    root,
  );
  if (/Everything up-to-date/i.test(`${stdout}\n${stderr}`)) return { status: 'nothing-to-push' };
  return { status: 'pushed' };
}

/**
 * 2.1.199 (M28 `7y1m7skv`, `sw1u84nn`): push `branch` of the repository at
 * `dir` to its upstream, under a FRESH repository lock keyed by `lockKey`,
 * waiting for it. No upstream → the silent `no-upstream`; a failure → `error`
 * with git's message and no recovery. Never throws.
 */
async function pushCompositionBranch(
  lockKey: string,
  dir: string,
  branch: string,
): Promise<NonNullable<GitWorkspaceCompositionResult['gitPush']>> {
  try {
    return await lockForKey(lockKey).run(() => pushBranchToUpstreamIn(dir, branch));
  } catch (err) {
    return { status: 'error', message: errMessage(err) };
  }
}

/**
 * 2.1.199 (M28 `j679fh8k`, `1w5c8rak`, `7y1m7skv`, `p668uh3f`): commit the
 * workspace composition files in the workspace's repository and push the
 * current branch.
 *
 * Gate: `root` is the root of a repository (by realpath) and HEAD is on a
 * named branch — no "at least one project of the workspace" condition, since
 * the first added and the last detached project change the composition too.
 * Not met (also an unborn or detached HEAD) → `skipped`, `gitPush: null`.
 *
 * The commit is `commitPaths` (waits for the lock, no hooks, other changes
 * untouched). After `committed`: the push of the commit's branch under a fresh
 * lock, then `git:status-changed { headChanged: false }` to every project room
 * of the repository, whatever the push's result. No `busy` refusal on an agent
 * turn or a workflow run, no `recovery`. Never throws.
 */
async function commitWorkspaceCompositionIn(
  root: string,
  opts: GitCommitPathsOptions,
): Promise<GitWorkspaceCompositionResult> {
  try {
    const where = await worktreeTopOf(root);
    if (where.status !== 'root' || !sameRealDir(root, where.root)) {
      return { gitSync: { status: 'skipped' }, gitPush: null };
    }
    let real: string;
    try {
      real = fs.realpathSync(root);
    } catch {
      return { gitSync: { status: 'skipped' }, gitPush: null };
    }
    const branch = await runGitIn(real, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
    const hasCommit = await runGitIn(real, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
      .then((r) => r.stdout.trim() !== '')
      .catch(() => false);
    if (!branch || !hasCommit) return { gitSync: { status: 'skipped' }, gitPush: null };

    const commit = await commitPathsIn(real, opts);
    if (commit.status !== 'committed') return { gitSync: commit, gitPush: null };

    const gitPush = await pushCompositionBranch(where.root, real, branch);
    await fanOutStatusChangedToRepo(real, false);
    return { gitSync: { status: 'committed', sha: commit.sha, branch }, gitPush };
  } catch (err) {
    return { gitSync: { status: 'error', message: errMessage(err) }, gitPush: null };
  }
}

/**
 * 2.1.46: the part of a `detect()` result the read-only primitives below
 * (`diffRefs`, `diffRefToWorkingTree`, `showFile`) actually use — `probeRepo()`
 * returns exactly this, and a full `detect()` result satisfies it too.
 */
export type GitRepoRoot = Pick<GitRepoInfo, 'detected' | 'rootPath'>;

/**
 * 2.1.158 (M28 `ux3u0yhz`, code-snippet `git-service-contract`, type
 * `GitStatus`): the status of a repository named by its root — ahead/behind
 * against the upstream and the time of the last fetch (`null` when the
 * repository never fetched).
 */
export type GitRepoStatus = GitAheadBehindStatus & { lastFetchedAt: string | null };

/**
 * 2.1.121 (M28 `svbcdiz8`): one member of the staging set — the realpath'd dir
 * of a root (or `config.json`) and the `:(exclude,glob)` pathspecs of its
 * kind's exclusions, relative to the repository root.
 */
type StagingTarget = { path: string; excludes: string[] };

const NOT_DETECTED: GitRepoInfo = {
  detected: false,
  rootPath: null,
  remoteUrl: null,
  branch: null,
  isDirty: false,
};

/**
 * 2.1.89 (M28 mm4bidri / q0ez9vkq): what of the project's root registry and
 * subjects the service reads beyond the page roots. 2.2.8 (M28 `9k88kd4v`):
 * the `sources` and `workflow` branches of `detect()` are readings of the
 * subjects `sources` and `workflow` — the caller passes their root dirs only
 * when the project has the subject.
 */
export interface GitServiceScope {
  /**
   * Dirs of the roots of kind `sources` (M62, only with the subject `sources`) — probed
   * by `detect()` together with the page roots. 2.1.121 (M28 `svbcdiz8`): a
   * member of the staging set like every registry root, decided by the flags
   * of its kind alone (`sources` has `release` = tak), with its exclusions.
   */
  sourceRootDirs?: string[];
  /**
   * 2.1.129 (M28 `mm4bidri`, `m28l13rt`, `9k88kd4v`): dirs of the root of kind
   * `workflow` (M70, only with the subject `workflow`) — probed by
   * `detect()` beside the page roots and the `sources` roots, so a Workflow project
   * (no `pages`) detects its repository by its description root. A member of
   * the staging set by its kind's flags (`zapis` and `release` = tak).
   */
  workflowRootDirs?: string[];
  /**
   * 2.2.20 (M28 `jzw2t6pc`, `4uptz1fz`, M01 `dklcl4nf`): the system roots (kinds
   * with source `code`) PRESENT in the project's root registry — dir (absolute
   * or cwd-relative) and kind — without the root of kind `workflow`, which comes
   * through {@link workflowRootDirs}. The staging set of the release commit and
   * the project commit reads its system part from here, so a fixed directory of
   * a `code` kind whose subject the project lacks (a leftover
   * `.claude4spec/plans` in a Codebase project) is never staged. The project
   * context passes `rootRegistry.codeRoots()`. Omitted (a call without a
   * project: tools, tests) — the `SYSTEM_ROOTS`, the set such callers have
   * always seen (no Capability Model is assumed).
   */
  systemRoots?: ReadonlyArray<{ dir: string; kind: RootKind }>;
  /**
   * Does the project have the subject `pages`? 2.1.111 (M28): no gate of
   * the service reads it — every gate is a detected repository, with or
   * without pages. 2.1.121 (M28 `88mvpxhp`): the shadow list does not read it
   * either — the list is one per repository, whatever the project's type.
   * Kept so existing call sites stay valid; read by nothing.
   */
  hasPages?: boolean;
}

export class GitService {
  /** Dirs of the roots of kind `pages` resolved to absolute paths — `detect()`'s probe locations, and the user part of the staging set. */
  private readonly pageRootDirs: string[];

  /**
   * 2.1.89 (M28 mm4bidri): `detect()`'s probe locations — the roots of kind
   * `pages`, then the roots of kind `sources` (subject `sources`), then the
   * root of kind `workflow` (subject `workflow`), in that order (the first
   * root inside a worktree wins).
   */
  private readonly detectRootDirs: string[];

  /**
   * 2.1.121 (M28 `svbcdiz8`, `m28l13rt`): the roots of THIS project's registry
   * as the service knows them — the page roots, the system roots and the code
   * root — each with its kind. The staging set is the members whose kind
   * carries `zapis` or `release`; no root is recognised by its kind beyond
   * reading that kind's flags and exclusions.
   */
  private readonly registryRoots: ReadonlyArray<{ dir: string; kind: RootKind }>;

  /**
   * 2.1.110 (M28 `dadc3w49`, `m28l13rt`): the plan admission of the shadow
   * list — does `shadow` (a ref whose diff `merge-base..tip` does not touch
   * the release-flag roots) still go on the list, because it is a Remote Run
   * shadow (2.1.121, M28 `88mvpxhp`: of any project of the repository) whose `task` (2.1.116, read by M55 `j8svkkoq`)
   * carries an artifact of kind `plan` and whose diff touches a plan file the
   * acceptance admits (the entry plan — 2.1.113: its
   * body, `title` or flag, M56 `88o6tt2w` — or a plan of the set E, M56 `qiujabss` / `vtilrlp4`)? The
   * rule and the roots of kind `plans` (read in the registries of the
   * workspace's projects) live with the shadow comparison (M56), so the
   * project context wires it in (`ReleaseService.shadowListAdmitsByPlans`).
   * Unwired: no shadow is admitted by its plans. A rejection reads as `false`.
   */
  private shadowPlanAdmission: (shadow: { id: string; tipSha: string; baseSha: string }, rootPath: string) => Promise<boolean> =
    async () => false;
  setShadowPlanAdmission(
    admits: (shadow: { id: string; tipSha: string; baseSha: string }, rootPath: string) => Promise<boolean>,
  ): void {
    this.shadowPlanAdmission = admits;
  }

  /**
   * 2.1.121 (M28 `dadc3w49`, `88mvpxhp`, `m28l13rt`): the registry roots of the
   * workspace's projects, each with its kind — the shadow list's pathspecs are
   * the release-flag roots of EVERY project of the repository, not of this one
   * alone, so every project of one repository sees the same list. Roots outside
   * the repository are left out by the list itself. Wired by the process
   * (`setRepoProjectRoots`); unwired: this project's roots only.
   * 2.2.20 (M28 `88mvpxhp`): the process wires `workspaceRepoProjectRoots` —
   * the system roots of every project record from its type copy's subjects
   * (built or not), the user roots from the built projects.
   */
  private repoProjectRoots: () => ReadonlyArray<{ dir: string; kind: RootKind }> = () => [];
  setRepoProjectRoots(roots: () => ReadonlyArray<{ dir: string; kind: RootKind }>): void {
    this.repoProjectRoots = roots;
  }

  /**
   * 2.1.158 (M28 `bd8ffw6w`, `qq85qs6g`, `ux3u0yhz`): the git services of the
   * workspace's built projects — read per call. The operations of the GIT page
   * concern a repository, not a project: `git:status-changed` goes to the room
   * of every project lying in the repository (`fanOutStatusChanged`), and the
   * turn guard of the GIT page covers an agent turn of any of them
   * (`repoTurnActive`). Wired by the process (`setRepoPeers`); unwired: this
   * project alone.
   */
  private repoPeers: () => readonly GitService[] = () => [];
  setRepoPeers(peers: () => readonly GitService[]): void {
    this.repoPeers = peers;
  }

  /**
   * 2.1.121 (M28 `m28l13rt`): this project's registry roots as the service
   * knows them (absolute dirs, each with its kind) — what another project of
   * the same repository reads for the pathspecs of the shadow list.
   */
  projectRegistryRoots(): ReadonlyArray<{ dir: string; kind: RootKind }> {
    return this.registryRoots;
  }

  /**
   * @param cwd               project root (holds `.claude4spec/config.json`).
   * @param pageRootDirs       2.1.8: dirs of the roots of KIND `pages` (absolute
   *                           or cwd-relative) — the probe locations for repo
   *                           detection (a page root may live in a sub-worktree)
   *                           and, with the system roots, the staging set.
   * @param hasInFlightTurn    0.1.123: reports whether an agent turn is
   *                           currently mutating disk — `sync()` and the shadow
   *                           acceptance refuse `busy` on this (moving HEAD
   *                           would race live writes).
   *                           Defaults to "never busy" so every existing
   *                           `new GitService(cwd, dirs)` call site keeps working.
   * @param ws                 2.1.10 (M49 7xmafzkd): the project's room emitter —
   *                           `git:status-changed` goes out through it after every
   *                           operation that changed refs or HEAD. `null` = no
   *                           emission (tests, tools without a room).
   * @param markHeadChangeOrigin 2.1.10 (M40 j37qjvvh): labels — as caused by the
   *                           server — every ABSOLUTE path a HEAD change made
   *                           from the app (sync) is about to rewrite,
   *                           on the CURRENT context instance, before HEAD moves.
   *                           `null` = no labelling (tests, tools without mounts).
   */
  constructor(
    private cwd: string,
    pageRootDirs: string[],
    private hasInFlightTurn: () => boolean = () => false,
    private ws: WsEmitter | null = null,
    private markHeadChangeOrigin: ((absPaths: string[]) => void) | null = null,
    scope: GitServiceScope = {},
  ) {
    this.pageRootDirs = pageRootDirs.map((d) => path.resolve(cwd, d));
    const sourceRootDirs = (scope.sourceRootDirs ?? []).map((d) => path.resolve(cwd, d));
    const workflowRootDirs = (scope.workflowRootDirs ?? []).map((d) => path.resolve(cwd, d));
    this.detectRootDirs = [...new Set([...this.pageRootDirs, ...sourceRootDirs, ...workflowRootDirs])];
    this.registryRoots = [
      ...this.pageRootDirs.map((dir) => ({ dir, kind: 'pages' as RootKind })),
      ...(scope.systemRoots ?? SYSTEM_ROOTS).map((r) => ({ dir: path.resolve(cwd, r.dir), kind: r.kind as RootKind })),
      ...sourceRootDirs.map((dir) => ({ dir, kind: 'sources' as RootKind })),
      ...workflowRootDirs.map((dir) => ({ dir, kind: 'workflow' as RootKind })),
    ];
  }

  /**
   * Run `git <args>` in `dir`. Throws on non-zero exit or a missing binary.
   * Optional `env` override (e.g. the non-interactive network environment).
   * Optional `maxBuffer` for bulk reads whose output may exceed Node's 1 MiB
   * default (e.g. `listChanges`' full status).
   */
  private async git(
    args: string[],
    dir: string,
    env?: NodeJS.ProcessEnv,
    timeoutMs?: number,
    maxBuffer?: number,
  ): Promise<{ stdout: string; stderr: string }> {
    return pexec('git', args, {
      cwd: dir,
      ...(env ? { env } : {}),
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
      ...(maxBuffer ? { maxBuffer } : {}),
    });
  }

  /**
   * 2.1.10 (M28 h8tvjbdd): a NETWORK git command, non-interactive and
   * time-limited — see {@link runGitNetworkIn}, the single copy of the rules.
   */
  private async gitNetwork(args: string[], dir: string): Promise<{ stdout: string; stderr: string }> {
    return runGitNetworkIn(args, dir);
  }

  /** 2.1.10: the lock of the repository this service's page roots live in (keyed by worktree root). */
  private async repoLock(): Promise<GitRepoLock> {
    const root = await this.probeRoot();
    return lockForKey(root ?? `cwd:${path.resolve(this.cwd)}`);
  }

  /**
   * 2.1.47 (M28 ezudoqef): take this repository's lock if it is free right now
   * and run `fn` with its handle — the handle `fn` passes on to the primitives
   * it calls (`pendingChanges`, `mergeIntoIndex`, `abortMerge`, `commit`,
   * `commitOnRelease`), which then run under the held lock instead of waiting
   * for it. `null` (no call) when the lock is taken. The lock lives in the
   * process, keyed by the repository root, so it outlives a rebuild of the
   * project context.
   */
  async tryWithRepoLock<T>(fn: (lock: GitLockHandle) => Promise<T>): Promise<T | null> {
    const run = (await this.repoLock()).tryRun(fn);
    return run === null ? null : run;
  }

  /**
   * 2.1.47: run `fn` under the repository lock of `root` for a merge
   * primitive — directly when `handle` is the lock's live handle (the caller
   * holds it), else only if the lock is free right now; `null` when it is taken.
   */
  private underRepoLock<T>(
    root: string,
    handle: GitLockHandle | undefined,
    fn: (handle: GitLockHandle) => Promise<T>,
  ): Promise<T> | null {
    const lock = lockForKey(root);
    if (handle && lock.holds(handle)) return fn(handle);
    return lock.tryRun(fn);
  }

  /**
   * 2.1.47 (M28 ezudoqef): is an agent turn mutating the disk right now? The
   * shadow acceptance refuses `busy` on it, like `sync()`.
   */
  agentTurnActive(): boolean {
    return this.hasInFlightTurn();
  }

  /**
   * 2.1.47 (M49 7xmafzkd): `git:status-changed` for an operation that drives
   * the primitives itself — the shadow acceptance, after its rollback
   * (`headChanged: false`) or after a merge commit that did not land.
   */
  notifyStatusChanged(headChanged: boolean): void {
    this.emitStatusChanged(headChanged);
  }

  /**
   * 2.1.10 (M49 7xmafzkd): `git:status-changed` to the project's room.
   * `threadId` — the agent thread whose turn made the change (a plan
   * publication by `run_remote`), so the tab showing that thread does not
   * reload under its own running turn.
   */
  private emitStatusChanged(headChanged: boolean, threadId?: string | null): void {
    try {
      this.ws?.broadcast({ kind: 'git:status-changed', headChanged, ...(threadId ? { threadId } : {}) });
    } catch (err) {
      console.warn('[git] git:status-changed broadcast failed:', errMessage(err));
    }
  }

  /**
   * M49 (`7xmafzkd`, `l4wsroom`): `git:status-changed { headChanged }` after a
   * REPOSITORY operation to the rooms of the projects of `services` (already
   * resolved to the operation's repository) — the rooms come from the event
   * registry's scope for the repository origin (`pokoje projektów
   * repozytorium`), one copy per room. Never throws.
   */
  static emitStatusChangedToRepo(services: readonly GitService[], headChanged: boolean): void {
    try {
      emitToRepoRooms(
        services.map((svc) => svc.ws),
        { kind: 'git:status-changed', headChanged },
      );
    } catch (err) {
      console.warn('[git] git:status-changed broadcast failed:', errMessage(err));
    }
  }

  /**
   * 2.1.158 (M28 `bd8ffw6w`, `ux3u0yhz`, M49 `7xmafzkd`): the services of the
   * built projects lying in the repository at `root` (compared by realpath) —
   * this one first, each once. Never throws: a peer whose probe fails is left out.
   */
  private async peersInRepo(root: string): Promise<GitService[]> {
    const others = [...new Set(this.repoPeers())].filter((peer) => peer !== this);
    const roots = await Promise.all(others.map((peer) => peer.probeRoot().catch(() => null)));
    return [this, ...others.filter((_, i) => roots[i] !== null && sameRealDir(roots[i]!, root))];
  }

  /**
   * 2.1.158 (M28 `bd8ffw6w`, `ux3u0yhz`, M49 `7xmafzkd`): `git:status-changed`
   * to the room of EVERY project lying in the repository at `root` — the
   * operations of the GIT page change the state of the repository, which all
   * of its projects share. `exceptSelf`: this project's room already got the
   * event (e.g. from `push()`). Never throws.
   */
  private async fanOutStatusChanged(root: string, headChanged: boolean, opts: { exceptSelf?: boolean } = {}): Promise<void> {
    try {
      const peers = (await this.peersInRepo(root)).filter((peer) => !(opts.exceptSelf && peer === this));
      GitService.emitStatusChangedToRepo(peers, headChanged);
    } catch (err) {
      console.warn('[git] git:status-changed fan-out failed:', errMessage(err));
    }
  }

  /**
   * 2.1.158 (M28 `qq85qs6g`, `e5l1zqxa`): is an agent turn mutating the disk in
   * any built project lying in the repository at `root` — this one included?
   * Never throws (a failed read counts as no turn of that peer).
   */
  private async repoTurnActive(root: string): Promise<boolean> {
    try {
      return (await this.peersInRepo(root)).some((peer) => {
        try {
          return peer.hasInFlightTurn();
        } catch {
          return false;
        }
      });
    } catch {
      return this.hasInFlightTurn();
    }
  }

  /**
   * 2.1.158 (M28 `bd8ffw6w`, `mm4bidri`): the gate of the GIT page — the same
   * as the shadow list's (`listShadows`): `repoRoot` is the root of the
   * detected repository this project lies in (compared by realpath). Returns
   * the worktree root, or `null` when the gate is not met. Never throws.
   */
  private async gitPageRoot(repoRoot: string): Promise<string | null> {
    try {
      const root = await this.shadowLayerRoot();
      if (!root) return null;
      return sameRealDir(repoRoot, root) ? root : null;
    } catch {
      return null;
    }
  }

  /**
   * Probe the roots of kind `pages`, (2.1.89, M28 mm4bidri) the root of kind
   * `sources` and (2.1.129) the root of kind `workflow` for a git worktree root path. Detected when ANY of them is inside
   * a worktree; the first such root wins. Never
   * throws — git missing (ENOENT), no repo, or a root outside any worktree
   * (exit 128) all resolve to `null`. Shared by `detect()` and every
   * lighter-weight caller that only needs the root, not the full
   * `remote get-url`/`status --porcelain` probe.
   */
  private async probeRoot(): Promise<string | null> {
    // 2.1.111 (M28 mm4bidri): the project dir itself must lie in a worktree.
    if (!(await isInsideWorktree(this.cwd))) return null;
    for (const dir of this.detectRootDirs) {
      let real: string;
      try {
        real = fs.realpathSync(dir);
      } catch {
        continue; // missing path — cannot probe from it
      }
      try {
        const { stdout } = await this.git(['rev-parse', '--show-toplevel'], real);
        const top = stdout.trim();
        if (top) return top;
      } catch {
        // not inside a worktree (or git missing) — try the next root
      }
    }
    return null;
  }

  /** Current branch at an already-probed `rootPath`; `null` on detached HEAD. */
  private async currentBranch(rootPath: string): Promise<string | null> {
    return this.git(['rev-parse', '--abbrev-ref', 'HEAD'], rootPath)
      .then((r) => {
        const b = r.stdout.trim();
        // Detached HEAD reports the literal "HEAD" — surface as no branch.
        return b && b !== 'HEAD' ? b : null;
      })
      .catch(() => null);
  }

  /**
   * 2.1.46 read-only: the repository probe for a caller that reads many files
   * at two states (the M17 two-state delta, the unreleased diff) — ONE
   * `rev-parse --show-toplevel` (plus the project-dir predicate), instead of `detect()`'s full probe (remote, branch and a
   * `status --porcelain` scan of the whole working tree) that none of those
   * reads need. Pass the result as `precomputedStatus` to `diffRefs` /
   * `diffRefToWorkingTree` / `showFile`. `null` when no repository is
   * detected. Never throws.
   */
  async probeRepo(): Promise<GitRepoRoot | null> {
    const rootPath = await this.probeRoot();
    return rootPath ? { detected: true, rootPath } : null;
  }

  /**
   * 2.1.111 (M28 mm4bidri, code-snippet `git-service-contract`): the base
   * predicate — does `dir` lie in the worktree of some git repository? No
   * requirement on the project's roots. Never throws: a failing command, a
   * missing directory or a missing `git` binary all read as `false`.
   */
  isInsideWorktree(dir: string): Promise<boolean> {
    return isInsideWorktree(dir);
  }

  /** 2.1.112 (M28 a43bhnvu): see `projectlessGit.repoRoot` — no project context, no `detect()` gate. */
  repoRoot(dir: string): Promise<GitRepoRootResult> {
    return projectlessGit.repoRoot(dir);
  }

  /** 2.1.112 (M28 iaghoyxl): see `projectlessGit.findFiles`. */
  findFiles(root: string, pattern: string): Promise<GitFindFilesResult> {
    return projectlessGit.findFiles(root, pattern);
  }

  /** 2.1.112 (M28 l4jdpvxu): see `projectlessGit.movePaths` — waits for the lock of `root`'s repository. */
  movePaths(root: string, moves: GitMove[]): Promise<GitMovePathsResult> {
    return projectlessGit.movePaths(root, moves);
  }

  /** 2.1.113 (M28 xa4mrhx3): see `projectlessGit.commitPaths` — waits for the lock of `root`'s repository; never a release. */
  commitPaths(root: string, opts: GitCommitPathsOptions): Promise<GitCommitPathsResult> {
    return projectlessGit.commitPaths(root, opts);
  }

  /** 2.1.112 (M28 wkbql4d1): see `projectlessGit.initRepo`. */
  initRepo(dir: string, identity?: GitIdentity): Promise<GitInitRepoResult> {
    return projectlessGit.initRepo(dir, identity);
  }

  /**
   * Probe the roots of kind `pages` and the root of kind `sources` (2.1.89,
   * M28 mm4bidri — the sum of two Root iteration forms) for a git worktree.
   * 2.1.111: `isInsideWorktree` on the project dir first — a project dir
   * outside any repository is no repository, whatever its roots say.
   * Never throws — git missing, no repo, or none of these roots inside a
   * worktree all map to `detected: false`.
   */
  async detect(): Promise<GitRepoInfo> {
    const rootPath = await this.probeRoot();
    if (!rootPath) return NOT_DETECTED;

    // Inside a worktree — the remaining probes are individually best-effort.
    const remoteUrl = await this.git(['remote', 'get-url', 'origin'], rootPath)
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);

    const branch = await this.currentBranch(rootPath);

    // 2.1.10 (M28 ezudoqef): a status read takes no lock and no OPTIONAL git
    // lock either (`status` would otherwise refresh the index under index.lock)
    // — a refetch on window focus must never collide with a running write.
    const isDirty = await this.git(['--no-optional-locks', 'status', '--porcelain'], rootPath)
      .then((r) => r.stdout.trim().length > 0)
      .catch(() => false);

    return { detected: true, rootPath, remoteUrl, branch, isDirty };
  }

  /**
   * Canonicalize the staging targets shared by `commit()` and `commitProject()`:
   * the dir of every registry root whose kind has `zapis = tak` or `release = tak`,
   * plus `config.json`, realpath'd
   * (each root on its own) and filtered to those actually inside `root`. Root dirs / configPath may be reached through a symlink
   * (e.g. `.claude/skills/specyfikacja` → another repo's worktree). `git add`
   * matches pathspecs lexically against the real worktree root, so an
   * unresolved symlink path reads as "outside repository" — resolve to real
   * paths first.
   *
   * 2.2.20 (M28 `jzw2t6pc`, `m28l13rt`; M17 `5vn4m7z2`, `p7tegdd8`): the
   * staging set is the dir of every root of this project's registry whose KIND
   * carries the `zapis` or the `release` flag, plus `config.json` — membership
   * is read from the two flags alone, never from a list of kinds or dirs, in
   * every project type; a kind the project lacks has no registry root, so its
   * leftover dir is not staged. One rule for the release commit and the
   * project commit (`commitProject`). Each root enters with the exclusions of
   * its kind, so a root at the whole project directory takes nothing from
   * outside itself (`.claude4spec`, `node_modules`, …); `.gitignore` among the
   * exclusions is git's own ignore rule, which `git add` already applies. Only
   * this project's roots are staged — an uncommitted file in a root of another
   * project of the repository stays out. Roots of a kind with `zapis` and
   * without the `release` flag ride along in the commit, outside the
   * `release_diff` dimension. A path the repository ignores is a harmless no-op
   * here (`git add` on an ignored path adds nothing).
   */
  private resolveStagingTargets(root: string): StagingTarget[] {
    // 2.1.121 (M28 svbcdiz8, m28l13rt, L13 `zapis`/`release`): the staging set
    // is derived from the ROOT REGISTRY — the dir of every root whose kind has
    // `zapis = tak` or `release = tak` plus `config.json`; membership is decided
    // by the two flags alone, never by recognising a kind. No user root is
    // skipped, whatever a legacy `releasable: false` once said. `registryRoots`
    // is this project's registry as the service was built with it (page roots
    // with the `--pages` override applied, the `code` roots present in the
    // registry, the `sources` and `workflow` roots of their subjects); which of
    // them are staged is read here from the flags of their kinds only.
    const staged = this.registryRoots.filter((r) => {
      const flags = KIND_DECLARATIONS[r.kind].flags;
      return flags.zapis || flags.release;
    });
    const candidates: Array<{ dir: string; exclusions: readonly string[] }> = [
      ...staged.map((r) => ({ dir: r.dir, exclusions: KIND_DECLARATIONS[r.kind].exclusions ?? [] })),
      { dir: configPath(this.cwd), exclusions: [] },
    ];
    const targets: StagingTarget[] = [];
    const seen = new Set<string>();
    // Canonicalized per root of that set (and `config.json`), each on its own.
    for (const { dir: p, exclusions } of candidates) {
      let real: string;
      try {
        real = fs.realpathSync(p);
      } catch {
        continue; // missing path — nothing to stage from it
      }
      if (seen.has(real)) continue;
      const rel = path.relative(root, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        console.warn(`[git] ${p} lies outside the repository at ${root} — not staged`);
        continue;
      }
      seen.add(real);
      const prefix = rel.split(path.sep).join('/');
      const excludes = exclusions
        .filter((pattern) => pattern !== GITIGNORE_EXCLUSION_VALUE)
        .map((pattern) => `:(exclude,glob)${prefix ? `${prefix}/` : ''}${pattern}`);
      targets.push({ path: real, excludes });
    }
    return targets;
  }

  /**
   * 2.1.121: `git add` of the staging targets — one command per target, because
   * an `:(exclude)` pathspec applies to the whole command: the exclusions of one
   * root's kind (e.g. `**\/.claude4spec/**`) must not drop another flagged root
   * of the staging set that lies under them.
   */
  private async addStagingTargets(root: string, targets: StagingTarget[], env?: NodeJS.ProcessEnv): Promise<void> {
    for (const t of targets) {
      await this.git(['add', '--', t.path, ...t.excludes], root, env);
    }
  }

  /**
   * Stage `resolveStagingTargets()` and commit with `message`. Assumes a repo
   * is detected (callers gate via `commitOnRelease`/`commitProject`). Returns
   * `'skipped'` on detached HEAD, `'nothing-to-commit'` when nothing is
   * staged, `'error'` (with `recovery`) on any git failure. `failureKind`
   * (2.1.47: `merge-open` while a merge is open) classifies that failure.
   * `opts.noHooks` (2.1.121, `commitProject`): no git hook runs — neither the
   * repository's nor a global one (`core.hooksPath` at an empty directory).
   */
  private async stageAndCommit(
    status: GitRepoInfo,
    message: string,
    operation: GitErrorRecovery['operation'],
    failureKind?: GitErrorRecovery['kind'],
    opts: { noHooks?: boolean; alsoStage?: readonly string[] } = {},
  ): Promise<GitCommitResult> {
    if (!status.detected || !status.rootPath) return { status: 'skipped' };
    if (!status.branch) return { status: 'skipped', message: 'detached HEAD' };
    const root = status.rootPath;

    const targets = this.resolveStagingTargets(root);
    // 2.1.121: extra dirs staged whole beside the staging set — only those inside the repository.
    for (const p of opts.alsoStage ?? []) {
      let real: string;
      try {
        real = fs.realpathSync(p);
      } catch {
        continue;
      }
      const rel = path.relative(root, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (targets.some((t) => t.path === real)) continue;
      targets.push({ path: real, excludes: [] });
    }
    if (targets.length === 0) {
      return {
        status: 'skipped',
        message: 'page roots / config.json are outside the detected repository',
      };
    }

    try {
      await this.addStagingTargets(root, targets);
    } catch (err) {
      return { status: 'error', message: errMessage(err), recovery: this.buildRecovery(operation, err, root, failureKind, { commitMessage: message }) };
    }

    // `git diff --cached --quiet` exits 0 when nothing is staged, 1 otherwise.
    try {
      await this.git(['diff', '--cached', '--quiet'], root);
      return { status: 'nothing-to-commit' };
    } catch {
      // non-zero ⇒ there are staged changes; fall through to commit.
    }

    let hooksDir: string | null = null;
    try {
      const hookArgs: string[] = [];
      if (opts.noHooks) {
        hooksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-no-hooks-'));
        hookArgs.push('-c', `core.hooksPath=${hooksDir}`);
      }
      await this.git([...hookArgs, 'commit', '-m', message], root);
    } catch (err) {
      return { status: 'error', message: errMessage(err), recovery: this.buildRecovery(operation, err, root, failureKind, { commitMessage: message }) };
    } finally {
      if (hooksDir) {
        try {
          fs.rmSync(hooksDir, { recursive: true, force: true });
        } catch {
          // best-effort
        }
      }
    }
    // 2.1.55 (M28 contract): a committed result names its commit and the branch
    // it landed on — the current one — so `pushOnRelease` can push it.
    const sha = (await this.git(['rev-parse', 'HEAD'], root).catch(() => null))?.stdout.trim();
    return { status: 'committed', ...(sha ? { sha } : {}), branch: status.branch };
  }

  /**
   * The release commit EXECUTION — reads no config switch of the gate
   * (`enabled`); `commitOnRelease()` is the gated entry that calls it (tests
   * call it directly). Stages the staging set (`resolveStagingTargets`: the dir
   * of every root of this project's registry whose kind carries `zapis` or
   * `release` — decided by those two flags alone — with its kind's exclusions) + `config.json`
   * through the real index and commits on the current HEAD with
   * `{name}\n\n{description}` (2.1.131, M28 `33dtpmme` / `8iig9o0i`: the release
   * commit always lands on the current branch — no commit target, no switch).
   * Never throws. `'skipped'` on detached HEAD or when the staging targets all
   * lie outside the repository; `'nothing-to-commit'` when nothing is staged;
   * `'error'` (with `recovery`) on any git failure.
   *
   * 2.1.47 (M28 hx3ecmcl / ezudoqef): with an open merge (`MERGE_HEAD`, the
   * shadow acceptance) the commit is a merge commit with two parents (see
   * `commitUnlocked`). Called with the live handle of the
   * repository lock (`lockHandle`) the commit does not wait for the lock: it
   * runs under the one its caller holds.
   */
  async commit(
    opts: { name: string; description: string },
    lockHandle?: GitLockHandle,
    extra: { alsoStage?: readonly string[] } = {},
  ): Promise<GitCommitResult> {
    // 2.1.10 (M28 ezudoqef): a release commit WAITS for the repository lock —
    // a release never loses to a sidebar click.
    const lock = await this.repoLock();
    const body = async () => this.commitUnlocked(opts, await this.detect(), extra.alsoStage ?? []);
    const result = lock.holds(lockHandle) ? await body() : await lock.run(body);
    // The commit always lands on the current HEAD, so a committed result moved it.
    if (result.status === 'committed') this.emitStatusChanged(true);
    return result;
  }

  private async commitUnlocked(
    opts: { name: string; description: string },
    status: GitRepoInfo,
    alsoStage: readonly string[] = [],
  ): Promise<GitCommitResult> {
    // 2.1.14 (M28 8iig9o0i): the message, computed once here —
    // `{name}\n\n{description}`, no `Release ` prefix; a bare `{name}` for an
    // empty description (defensive — createRelease refuses an empty one).
    const message = opts.description ? `${opts.name}\n\n${opts.description}` : opts.name;

    // 2.1.47 (M28 hx3ecmcl): an open merge (the shadow acceptance) — `git
    // commit` without pathspecs concludes the merge as a commit with two
    // parents (HEAD + the merged shadow tip); a failure is `merge-open`.
    // 2.1.121 (M17 `wh8x023p`): `alsoStage` — the `releases` roots of the other
    // projects the acceptance released in; their files ride in this one merge commit.
    if (status.detected && status.rootPath && (await this.mergeHeadOpen(status.rootPath))) {
      return this.stageAndCommit(status, message, 'commit-on-release', 'merge-open', { alsoStage });
    }
    return this.stageAndCommit(status, message, 'commit-on-release');
  }

  /**
   * 2.1.121 (M28 `av612dpe`, `33dtpmme`): the commit of the scope "the whole
   * project" on the current HEAD — the same staging set as the release commit
   * (`resolveStagingTargets`: this project's registry roots whose kind carries
   * `zapis` or `release` — the flags alone decide — with their kind's
   * exclusions, + `config.json`; nothing of another
   * project of the repository) — with `opts.subject`, the optional `opts.body`
   * and `opts.trailers` last. No marker file is written, so it is no release.
   * No push, no git hook (neither the
   * repository's nor a global one), no branch switch.
   *
   * Gate: a detected repository with a named HEAD; otherwise `skipped`. Under
   * the repository lock (M28 `ezudoqef`): with the caller's live handle it runs
   * under the held lock; a taken lock without a handle is `busy`, no waiting.
   * Nothing to commit in the staging set → `nothing-to-commit` (no empty
   * commit). A git failure → `error` with `recovery`. Never throws. Its
   * consumer is the start commit of a workflow run (M66 `g7e2ozoz`).
   */
  async commitProject(
    opts: { subject: string; body?: string; trailers: Record<string, string> },
    lockHandle?: GitLockHandle,
  ): Promise<GitCommitResult | { status: 'busy' }> {
    try {
      const pre = await this.detect();
      if (!pre.detected || !pre.rootPath || !pre.branch) return { status: 'skipped' };
      const body = async (): Promise<GitCommitResult> => {
        const status = await this.detect();
        if (!status.detected || !status.rootPath || !status.branch) return { status: 'skipped' };
        const msg = commitPathsMessage({ paths: [], subject: opts.subject, body: opts.body, trailers: opts.trailers });
        if ('error' in msg) {
          const err = new Error(msg.error.replace(/^commitPaths:/, 'commitProject:'));
          return { status: 'error', message: err.message, recovery: this.buildRecovery('commit-on-release', err, status.rootPath) };
        }
        return this.stageAndCommit(status, msg.message, 'commit-on-release', undefined, { noHooks: true });
      };
      const lock = await this.repoLock();
      let result: GitCommitResult;
      if (lock.holds(lockHandle)) {
        result = await body();
      } else {
        const run = lock.tryRun(() => body());
        if (run === null) return { status: 'busy' };
        result = await run;
      }
      if (result.status === 'committed') this.emitStatusChanged(true);
      return result;
    } catch (err) {
      const message = errMessage(err);
      return { status: 'error', message, recovery: this.buildRecovery('commit-on-release', err, this.cwd) };
    }
  }

  /**
   * Gated commit ENTRY (2.1.131, M28 pbpp4cxm). `null` — never `'skipped'` —
   * when the gate is not met: no repo is detected, or HEAD is detached/unborn
   * (`detect().branch === null`); otherwise the `commit()` result, passed by
   * createRelease verbatim as `gitSync`. No config switch — a detected
   * repository with a named HEAD is the gate.
   */
  async commitOnRelease(
    release: { name: string; description: string },
    lockHandle?: GitLockHandle,
    opts: { alsoStage?: readonly string[] } = {},
  ): Promise<GitCommitResult | null> {
    const status = await this.detect();
    if (!status.detected || !status.branch) return null;
    // 2.1.47 (M28 ezudoqef): with the caller's live lock handle the commit runs
    // under the held lock instead of waiting for it.
    return this.commit(release, lockHandle, opts);
  }

  /**
   * The push EXECUTION — reads no config switch (`pushOnRelease()` is the gated
   * entry). Pushes `branch` (default: the current branch) to its upstream —
   * `git push <remote> refs/heads/<branch>:<upstream ref>`, so a branch other
   * than HEAD is pushed where it tracks, never blindly the current HEAD
   * (2.1.55, M28 sw1u84nn). Waits for the repository lock. Never throws:
   * `'nothing-to-push'` when git reports "Everything up-to-date", `'skipped'`
   * with no repository or on detached HEAD without an explicit `branch`,
   * `'no-upstream'` — silent, without `recovery`, nothing pushed — when the
   * branch has no upstream (2.1.158, M28 sw1u84nn), `'error'` (with
   * `recovery`, operation `push`) on a network failure or a rejection —
   * `recovery.kind: 'non-fast-forward'` when the remote has commits the
   * branch lacks.
   */
  async push(
    branch?: string,
    opts?: { recoveryOperation?: GitErrorRecovery['operation'] },
  ): Promise<GitPushResult> {
    // 2.1.10 (M28 ezudoqef): a push driven by a release WAITS for the lock.
    // `recoveryOperation` (internal, default `'push'`): the operation a failed
    // push's recovery reports — `publishBranch()` passes `'publish'` so the
    // recovery's prompt describes the publication (M28 qq85qs6g).
    const recoveryOperation = opts?.recoveryOperation ?? 'push';
    let result: GitPushResult;
    try {
      const lock = await this.repoLock();
      result = await lock.run(() => this.pushUnlocked(branch, recoveryOperation));
    } catch (err) {
      // Never throws (M28 sw1u84nn): an unexpected failure is an `'error'` result.
      return { status: 'error', ...(branch ? { branch } : {}), message: errMessage(err) };
    }
    // A push moves only remote-tracking refs — never HEAD.
    if (result.status === 'pushed') this.emitStatusChanged(false);
    return result;
  }

  private async pushUnlocked(
    branch: string | undefined,
    recoveryOperation: GitErrorRecovery['operation'] = 'push',
  ): Promise<GitPushResult> {
    // The root and (without an explicit branch) the current branch only — not
    // `detect()`'s remote probe and working-tree scan, which a push never reads.
    const root = await this.probeRoot();
    if (!root) return { status: 'skipped' };
    const target = branch ?? (await this.currentBranch(root));
    if (!target) return { status: 'skipped', message: 'detached HEAD' };

    try {
      // 2.1.158 (M28 sw1u84nn): a branch without an upstream ends the push
      // with the silent `no-upstream` result — no recovery, no window.
      // 2.1.10 (M28 h8tvjbdd): the push itself is non-interactive, time-limited.
      const pushed = await pushBranchToUpstreamIn(root, target);
      if (pushed.status === 'no-upstream') return pushed;
      return { status: pushed.status, branch: target };
    } catch (err) {
      // 2.1.10 (M28 sw1u84nn): a non-fast-forward rejection is told apart from
      // other push failures — the recovery window offers `sync()` for it.
      const kind = isNonFastForwardRejection(err) ? 'non-fast-forward' : undefined;
      return {
        status: 'error',
        branch: target,
        message: errMessage(err),
        recovery: this.buildRecovery(recoveryOperation, err, root, kind),
      };
    }
  }

  /**
   * Gated push ENTRY (2.1.55, M28 sw1u84nn). `null` — never `'skipped'` — when
   * the release commit `commit` is not `committed` (`nothing-to-commit`,
   * `skipped`, `error`, or `null` — no commit ran); createRelease passes it on
   * verbatim as `gitPush`. A named HEAD is not a condition: the branch comes
   * from the commit (`commit.branch`), never from HEAD. Otherwise the `push()`
   * result for `commit.branch`. 2.1.158 (M28): no config switch — the push
   * follows every committed release commit. Called by the release channel after
   * the release commit has released the repository lock — never under it.
   * 2.1.91 (M28 ezudoqef): also for the merge commit of the shadow
   * acceptance — after the acceptance's sequence, not as part of it: the push
   * takes the lock anew and waits for it like any release-driven operation.
   */
  async pushOnRelease(commit: GitCommitResult | null): Promise<GitPushResult | null> {
    if (commit?.status !== 'committed') return null;
    return this.push(commit.branch);
  }

  // --- 2.1.47 (M28 es9w55mr): merging into the index for the shadow acceptance ---
  // No REST routes: called only by the M17 shadow acceptance, each with the
  // handle of the repository lock it holds (`tryWithRepoLock`). Without a live
  // handle a primitive runs only if the lock is free right now (`busy`
  // otherwise). Results never throw. Content guards (files outside the
  // specification, changes in the `releases` root) and the order of all the
  // acceptance's guards belong to the acceptance, not here.

  /**
   * Gate of the merge primitives: a detected
   * repository (else `skipped`), HEAD on a named branch (else `no-branch`).
   * Public for the acceptance, whose first two guards (git unavailable, no
   * branch) are exactly this gate, read once under its lock.
   */
  async mergePrimitiveRoot(): Promise<{ root: string } | { refusal: GitMergePrimitiveRefusal }> {
    const root = await this.probeRoot();
    if (!root) return { refusal: { status: 'skipped' } };
    if (!(await this.currentBranch(root))) return { refusal: { status: 'no-branch' } };
    return { root };
  }

  /**
   * The root a merge primitive works in: `held.root` when the caller holds
   * this repository's lock with `held.lock` — it read the gate under that lock
   * (the acceptance does, as its first guards), and root and branch cannot
   * change while the lock is held — else {@link mergePrimitiveRoot}.
   */
  private async primitiveRoot(held?: GitHeldRepo): Promise<{ root: string } | { refusal: GitMergePrimitiveRefusal }> {
    if (held && lockForKey(held.root).holds(held.lock)) return { root: held.root };
    return this.mergePrimitiveRoot();
  }

  /** Is a merge open (`MERGE_HEAD` present) in the repository at `root`? Never throws. */
  private async mergeHeadOpen(root: string): Promise<boolean> {
    return this.git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], root)
      .then(() => true)
      .catch(() => false);
  }

  /**
   * M28 es9w55mr — the strict test for pending changes before the acceptance:
   * the pending paths (a modified tracked file, a staged change, a new
   * untracked file) that collide with `pathspecs`, plus the paths staged
   * ANYWHERE in the repository. 2.1.52: a pathspec is a root's dir or a single
   * ABSOLUTE path, chosen by the caller, any number of them; a pending path
   * collides with one when it is equal to it, its descendant or its ancestor
   * (an untracked file `plans/x` collides with `plans/x/a.md`) — counted by
   * path segments, never by string prefix. The staged rule stays because the
   * three-way merge strategy does not start while the index differs from HEAD,
   * and if it did, the merge commit would take the whole index — someone
   * else's staged file would ride in the acceptance commit. No tolerance: an
   * untracked file alone makes the result dirty. One `git status` for both
   * sets. Paths are repository-relative, sorted. Non-empty → `dirty { paths }`,
   * empty → `clean`.
   */
  async pendingChanges(pathspecs: string[], held?: GitHeldRepo): Promise<GitPendingChangesResult> {
    const gate = await this.primitiveRoot(held);
    if ('refusal' in gate) return gate.refusal;
    const { root } = gate;
    const run = this.underRepoLock(root, held?.lock, async (): Promise<GitPendingChangesResult> => {
      let stdout: string;
      try {
        ({ stdout } = await this.git(
          ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'],
          root,
        ));
      } catch (err) {
        return { status: 'error', message: errMessage(err) };
      }
      // A pathspec `s` itself and every proper ancestor of it: a pending path
      // equal to or under `s` has `s` among its ancestors-or-self; one above
      // `s` is among its proper ancestors. Two set lookups per segment.
      const scopes = new Set<string>();
      const scopeAncestors = new Set<string>();
      for (const abs of this.resolveDiffTargets(root, pathspecs)) {
        const s = path.relative(root, abs).split(path.sep).join('/');
        scopes.add(s);
        for (let i = s.indexOf('/'); i !== -1; i = s.indexOf('/', i + 1)) scopeAncestors.add(s.slice(0, i));
      }
      const inScope = (p: string): boolean => {
        // A directory entry (`dir/`) of the porcelain listing compares by its path.
        const q = p.endsWith('/') ? p.slice(0, -1) : p;
        if (scopes.has('') || scopes.has(q) || scopeAncestors.has(q)) return true;
        for (let i = q.indexOf('/'); i !== -1; i = q.indexOf('/', i + 1)) {
          if (scopes.has(q.slice(0, i))) return true;
        }
        return false;
      };
      const paths = new Set<string>();
      for (const entry of splitNul(stdout)) {
        // `XY <path>`: X = index status (' ' unstaged, '?' untracked), Y = working tree.
        const staged = entry[0] !== ' ' && entry[0] !== '?';
        const p = entry.slice(3);
        if (staged || inScope(p)) paths.add(p);
      }
      return paths.size === 0 ? { status: 'clean' } : { status: 'dirty', paths: [...paths].sort() };
    });
    return run ?? { status: 'busy' };
  }

  /**
   * 2.1.47 (M17 aae2vgem): the files a shadow changes, `merge-base..tip`,
   * without rename detection (a move is a deletion and an addition) — the
   * same set `mergeIntoIndex` reports as `changedPaths`, known BEFORE the
   * merge so the acceptance can suppress their events and read its content
   * guards from it. ABSOLUTE paths; `null` when `git diff` fails. Read-only.
   */
  async shadowChangedPaths(baseSha: string, tipSha: string, repo: GitRepoRoot): Promise<string[] | null> {
    if (!repo.rootPath) return null;
    const root = repo.rootPath;
    try {
      const { stdout } = await this.git(['diff', '--name-only', '-z', '--no-renames', baseSha, tipSha], root);
      return splitNul(stdout).map((p) => path.join(root, p));
    } catch (err) {
      console.warn('[git] shadowChangedPaths failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 2.1.106 (M56 `pxj5amp1`): the change of ONE file between the shadow's
   * merge-base and its tip, with rename detection (`-M`, git's default
   * threshold) — `relPath` (repository-relative) may be either side of a
   * rename. `status` is the file's change, `path` the target path (the
   * destination of a rename), `oldPath` the source of a rename only; `binary`
   * is git's own verdict (`--numstat` answers `-\t-` for a binary file,
   * `.gitattributes` included). `'unchanged'` when the file does not change on
   * `base..tip`; `null` when a git command fails. Read-only: `git diff` between
   * two commits touches neither HEAD, the index nor the working tree.
   */
  async shadowFileChange(
    baseSha: string,
    tipSha: string,
    relPath: string,
    repo: GitRepoRoot,
  ): Promise<
    | { status: 'added' | 'modified' | 'deleted' | 'renamed'; path: string; oldPath?: string; binary: boolean }
    | 'unchanged'
    | null
  > {
    if (!repo.rootPath) return null;
    const root = repo.rootPath;
    try {
      const { stdout } = await this.git(['-c', 'core.quotePath=false', 'diff', '--name-status', '-z', '-M', baseSha, tipSha], root);
      const tokens = stdout.split('\0');
      let found: { status: 'added' | 'modified' | 'deleted' | 'renamed'; path: string; oldPath?: string } | null = null;
      for (let i = 0; i < tokens.length; ) {
        const code = tokens[i++];
        if (!code) continue;
        const letter = code[0];
        // `-M` alone detects renames, never copies: the only two-path entry is `R`.
        if (letter === 'R') {
          const from = tokens[i++] ?? '';
          const to = tokens[i++] ?? '';
          if (from === relPath || to === relPath) found = { status: 'renamed', path: to, oldPath: from };
        } else {
          const p = tokens[i++] ?? '';
          if (p !== relPath) continue;
          found = { status: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified', path: p };
        }
        if (found) break;
      }
      if (!found) return 'unchanged';
      const sides = found.oldPath !== undefined ? [found.oldPath, found.path] : [found.path];
      const numstat = await this.git(['--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '--no-renames', baseSha, tipSha, '--', ...sides], root);
      const binary = splitNul(numstat.stdout).some((entry) => entry.startsWith('-\t-\t'));
      return { ...found, binary };
    } catch (err) {
      console.warn('[git] shadowFileChange failed:', errMessage(err));
      return null;
    }
  }

  /**
   * M28 es9w55mr — `git merge --no-commit --no-ff <tipSha>`: merge into the
   * index and the working tree without a commit, `MERGE_HEAD` left open.
   * A conflict of the real merge → the merge is aborted here and
   * `conflicts { files }` is returned (2.1.98: `{ path, kind, versions }`,
   * repository-relative, from the index's unmerged entries). Success →
   * `merged { changedPaths }`: the files differing between the merge base and
   * the tip, without rename detection (a move is a deletion and an addition),
   * as ABSOLUTE paths — what the acceptance hands to its watcher suppression.
   * Labels nothing itself. A tip already contained in HEAD leaves no merge
   * open → `error`. A conflict whose own abort fails → `error` with the
   * repair context `recovery.kind: 'merge-abort-failed'` (the merge stays open).
   *
   * 2.1.52: git refusing to START the merge over local changes it would
   * overwrite → `dirty { paths }` with the paths of git's refusal
   * (repository-relative, sorted); the repository is untouched. The safety net
   * for collisions the caller's `pendingChanges` cannot see ahead (case
   * differences on the file system, writes during the sequence).
   *
   * `changedPaths` is an input: the caller reads the set BEFORE the merge with
   * `shadowChangedPaths` (the acceptance needs it to suppress their events), so
   * the primitive answers with it instead of re-deriving the same answer.
   */
  async mergeIntoIndex(
    tipSha: string,
    changedPaths: readonly string[],
    held?: GitHeldRepo,
  ): Promise<GitMergeIntoIndexResult> {
    const gate = await this.primitiveRoot(held);
    if ('refusal' in gate) return gate.refusal;
    const { root } = gate;
    const run = this.underRepoLock(root, held?.lock, async (): Promise<GitMergeIntoIndexResult> => {
      try {
        await this.git(['merge', '--no-commit', '--no-ff', tipSha], root, { ...process.env, LC_ALL: 'C', LANG: 'C' });
      } catch (err) {
        if (!(await this.mergeHeadOpen(root))) {
          const blocked = await this.mergeRefusalPaths(err, root);
          return blocked.length > 0
            ? { status: 'dirty', paths: blocked.sort() }
            : { status: 'error', message: errMessage(err) };
        }
        // 2.1.98: the conflicted files in the trial-merge shape, read off the
        // index's unmerged entries (stages 1–3) before the abort drops them.
        const conflicted = await this.git(['ls-files', '-u', '-z'], root)
          .then((r) => unmergedIndexFiles(r.stdout))
          .catch(() => []);
        try {
          await this.git(['merge', '--abort'], root);
        } catch (abortErr) {
          // The conflicted merge stays open (MERGE_HEAD, conflict markers):
          // the repair context the acceptance forwards.
          return {
            status: 'error',
            message: errMessage(abortErr),
            recovery: await this.mergeAbortFailedRecovery(abortErr, root, changedPaths),
          };
        }
        return conflicted.length > 0
          ? { status: 'conflicts', files: conflicted }
          : { status: 'error', message: errMessage(err) };
      }
      if (!(await this.mergeHeadOpen(root))) {
        return { status: 'error', message: `Nothing to merge: ${tipSha} is already contained in HEAD.` };
      }
      return { status: 'merged', changedPaths: [...changedPaths] };
    });
    return run ?? { status: 'busy' };
  }

  /**
   * The paths of git's refusal to START a merge over local changes. The
   * tab-indented lists of the working-tree refusals are parsed; a refusal over
   * a staged change (the index differs from HEAD) names the staged files on
   * one space-separated line instead, so those are read off the index.
   */
  private async mergeRefusalPaths(err: unknown, root: string): Promise<string[]> {
    const listed = gitRefusalPaths(err);
    if (listed.length > 0) return listed;
    if (!/Your local changes to the following files would be overwritten/.test(rawStderr(err))) return [];
    return this.git(['diff', '--cached', '--name-only', '-z', 'HEAD'], root)
      .then((r) => splitNul(r.stdout))
      .catch(() => []);
  }

  /**
   * M28 es9w55mr — only with `MERGE_HEAD` present: stage `paths`, then
   * `git merge --abort`. Staging comes first, because changes written after
   * the merge (e.g. anchors) would block `merge --abort`. Staging is
   * `update-index --add --remove`, not `add -A`: a path the shadow deleted is
   * in neither the merged index nor the working tree, and `add -A -- <path>`
   * refuses such a pathspec ("did not match any files", every git version),
   * which used to fail every rollback of a shadow deleting a file;
   * `update-index` treats it as already staged. 2.1.52: nothing outside
   * `paths` is staged, so the abort leaves the files the merge did not touch
   * alone — an unstaged change of a tracked file stays unstaged with the same
   * content, an untracked (not ignored) file stays untracked — provided
   * `paths` collided with no path pending before the merge (the caller's
   * guarantee). A target that is a directory
   * on disk is skipped: `update-index` refuses it ("is a directory - add
   * individual files instead"), and a shadow turning file `p/x` into
   * directory `p/x` lists the files inside (`p/x/y`) as paths of their own.
   * The reverse (directory → file) needs nothing: `p/x/y` under the file
   * `p/x` reads as missing and is staged as removed. No merge open →
   * nothing to undo → `aborted`. A failure → `error` with the repair context
   * `recovery.kind: 'merge-abort-failed'` (the merge stays open, no release).
   */
  async abortMerge(paths: string[], held?: GitHeldRepo): Promise<GitAbortMergeResult> {
    const gate = await this.primitiveRoot(held);
    if ('refusal' in gate) return gate.refusal;
    const { root } = gate;
    const run = this.underRepoLock(root, held?.lock, async (): Promise<GitAbortMergeResult> => {
      if (!(await this.mergeHeadOpen(root))) return { status: 'aborted' };
      try {
        const targets = this.resolveDiffTargets(root, paths).filter((t) => !isDirectoryOnDisk(t));
        if (targets.length > 0) await this.git(['update-index', '--add', '--remove', '--', ...targets], root);
        await this.git(['merge', '--abort'], root);
        return { status: 'aborted' };
      } catch (err) {
        return {
          status: 'error',
          message: errMessage(err),
          recovery: await this.mergeAbortFailedRecovery(err, root, paths),
        };
      }
    });
    return run ?? { status: 'busy' };
  }

  /**
   * 2.1.97 (M28 kbmq3tvb): remove the refs of shadows a human rejected — on
   * the remote and locally. No REST route; called only by the shadow
   * rejection (M56) and only under the repository lock its caller holds
   * (`held`, M28 ezudoqef) — there is no variant taking its own lock, so no
   * `busy`. The input is the (shadow id, expected tip SHA) pairs; the
   * rejection set and its guards are the caller's. Independent of
   * the push after a release. Gate and guards in this order (first match wins):
   *
   *   1. gate — a detected repository, else `skipped`;
   *   2. HEAD without a named branch → `no-branch`;
   *   3. no upstream → the local refs only, one transaction → `local-only`;
   *   4. the pairs' refs on the upstream's remote (the one `fetch()` pulls the
   *      shadow namespace from): absent counts as already deleted, a different
   *      SHA → `stale { ids }` (those pairs) — nothing pushed, nothing deleted;
   *   5. ONE atomic push of the deletions, each conditioned on its expected
   *      SHA (`--force-with-lease`); a remote without atomic push, a refusal,
   *      network, auth or timeout → `error { message }` — no non-atomic
   *      fallback, local refs untouched; on a timeout the message says the
   *      remote state is unknown;
   *   6. the local refs in one transaction (all or nothing) → `deleted`; a
   *      local failure after the remote one landed → `remote-only { message }`
   *      (the next Fetch prunes them).
   *
   * Network rules of M28 h8tvjbdd (non-interactive, 60 s). After `deleted`,
   * `local-only` or `remote-only`: `git:status-changed { headChanged: false }`
   * (M49 7xmafzkd). Never throws.
   */
  async deleteShadowRefs(pairs: { id: string; tipSha: string }[], held: GitHeldRepo): Promise<GitShadowDeleteResult> {
    let result: GitShadowDeleteResult;
    try {
      result = await this.deleteShadowRefsGuarded(pairs, held);
    } catch (err) {
      return { status: 'error', message: errMessage(err) };
    }
    if (result.status === 'deleted' || result.status === 'local-only' || result.status === 'remote-only') {
      this.emitStatusChanged(false);
    }
    return result;
  }

  private async deleteShadowRefsGuarded(
    pairs: { id: string; tipSha: string }[],
    held: GitHeldRepo,
  ): Promise<GitShadowDeleteResult> {
    // 1. gate — a detected repository
    const root = await this.probeRoot();
    if (!root) return { status: 'skipped' };
    // 2. no-branch
    const branch = await this.currentBranch(root);
    if (!branch) return { status: 'no-branch' };
    // Only under the caller's lock: a handle that does not hold this repository's lock opens nothing.
    if (!lockForKey(root).holds(held?.lock)) {
      return { status: 'error', message: 'deleteShadowRefs runs only under the repository lock held by its caller.' };
    }
    const refs: ShadowRefDeletion[] = [];
    for (const { id, tipSha } of pairs) {
      const ref = `${SHADOW_REF_PREFIX}${id}`;
      const sha = tipSha.trim().toLowerCase();
      if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) {
        return { status: 'error', message: `Not a full commit SHA for shadow ${id}: ${tipSha}` };
      }
      const valid = await this.git(['check-ref-format', ref], root)
        .then(() => true)
        .catch(() => false);
      if (!valid || id.startsWith('-')) return { status: 'error', message: `Not a shadow ref name: ${ref}` };
      refs.push({ id, ref, sha });
    }
    const ids = refs.map((r) => r.id);

    // 3. no upstream → local refs only
    const upstream = await this.branchUpstream(root, branch);
    if (!upstream) {
      const failure = await this.deleteLocalShadowRefs(root, refs);
      return failure === null ? { status: 'local-only', ids } : { status: 'error', message: failure };
    }

    // 4. the pairs' refs on the upstream's remote
    let onRemote: Map<string, string>;
    try {
      const { stdout } = await this.gitNetwork(['ls-remote', upstream.remote, SHADOW_REF_PATTERN], root);
      onRemote = new Map();
      for (const line of stdout.split('\n')) {
        const [sha, name] = line.trim().split(/\s+/);
        if (sha && name) onRemote.set(name, sha.toLowerCase());
      }
    } catch (err) {
      return { status: 'error', message: errMessage(err) };
    }
    const stale = refs.filter((r) => onRemote.has(r.ref) && onRemote.get(r.ref) !== r.sha);
    if (stale.length > 0) return { status: 'stale', ids: stale.map((r) => r.id) };
    const toPush = refs.filter((r) => onRemote.has(r.ref));

    // 5. one atomic, SHA-conditioned push of the deletions
    if (toPush.length > 0) {
      try {
        await this.gitNetwork(
          [
            'push',
            '--atomic',
            ...toPush.map((r) => `--force-with-lease=${r.ref}:${r.sha}`),
            upstream.remote,
            ...toPush.map((r) => `:${r.ref}`),
          ],
          root,
        );
      } catch (err) {
        const message = errMessage(err);
        return {
          status: 'error',
          message: (err as { timedOut?: boolean })?.timedOut
            ? `${message}\nThe state of the shadow refs on the remote is unknown.`
            : message,
        };
      }
    }

    // 6. the local refs, one transaction
    const failure = await this.deleteLocalShadowRefs(root, refs);
    return failure === null ? { status: 'deleted', ids } : { status: 'remote-only', ids, message: failure };
  }

  /**
   * Delete the local shadow refs of `refs` that exist, in ONE `update-ref`
   * transaction (all or nothing), each conditioned on its expected SHA.
   * `null` on success (also when none exists locally), git's message on failure.
   */
  private async deleteLocalShadowRefs(root: string, refs: readonly ShadowRefDeletion[]): Promise<string | null> {
    try {
      const { stdout } = await this.git(['for-each-ref', '--format=%(refname)', SHADOW_REF_PREFIX], root);
      const local = new Set(stdout.split('\n').map((l) => l.trim()).filter(Boolean));
      const present = refs.filter((r) => local.has(r.ref));
      if (present.length === 0) return null;
      const input = ['start', ...present.map((r) => `delete ${r.ref} ${r.sha}`), 'prepare', 'commit', ''].join('\n');
      const run = pexec('git', ['update-ref', '--stdin'], { cwd: root });
      run.child.stdin?.end(input);
      await run;
      return null;
    } catch (err) {
      return errMessage(err);
    }
  }

  /**
   * 2.1.52 (M28 eu1rffp6): the repair context of a merge the acceptance could
   * not abort — the shadow's paths (ABSOLUTE) named in the prompt, sorted by
   * what the shadow did to them: added (not in HEAD), deleted (in HEAD, not in
   * MERGE_HEAD), modified (the rest); a path in neither tree is not named.
   * Read off the trees, never off the working tree; a failed read counts a
   * path as modified (restored to HEAD).
   */
  private async mergeAbortFailedRecovery(
    err: unknown,
    root: string,
    absPaths: readonly string[],
  ): Promise<GitErrorRecovery> {
    const rels = [
      ...new Set(
        this.resolveDiffTargets(root, [...absPaths]).map((abs) => path.relative(root, abs).split(path.sep).join('/')),
      ),
    ].sort();
    const inTree = async (ref: string): Promise<Set<string> | null> =>
      rels.length === 0
        ? new Set()
        : this.git(['ls-tree', '-r', '--name-only', '-z', ref, '--', ...rels], root)
            .then((r) => new Set(splitNul(r.stdout)))
            .catch(() => null);
    const [inHead, inTip] = await Promise.all([inTree('HEAD'), inTree('MERGE_HEAD')]);
    const shadowPaths: ShadowPathsByChange = { added: [], modified: [], deleted: [] };
    for (const rel of rels) {
      const head = inHead?.has(rel);
      const tip = inTip?.has(rel);
      // In neither tree (the master deleted it too): the merge left nothing to undo there.
      if (head === false && tip === false) continue;
      if (head === false) shadowPaths.added.push(rel);
      else if (head && tip === false) shadowPaths.deleted.push(rel);
      else shadowPaths.modified.push(rel);
    }
    return this.buildRecovery('commit-on-release', err, root, 'merge-abort-failed', { shadowPaths });
  }

  /**
   * 0.1.124: compose the `GitErrorRecovery` payload for a failed git
   * operation — `reason` (short human summary, via `errMessage`) + raw
   * `gitStderr` + a backend-composed `intentPrompt` for `startSeededThread`.
   * The prompt instructs the agent to use only safe, non-destructive git
   * operations (`status`/`stash`/`commit`) via its built-in Bash tool — never
   * `--force`/`reset --hard`/anything that could discard work.
   *
   * Optional `kind` — narrows WHY (`non-fast-forward`, `merge-open`,
   * `merge-abort-failed`). Omitted for ordinary git failures.
   */
  private buildRecovery(
    operation: GitErrorRecovery['operation'],
    err: unknown,
    rootPath: string,
    kind?: GitErrorRecovery['kind'],
    context?: { shadowPaths?: ShadowPathsByChange; commitMessage?: string },
  ): GitErrorRecovery {
    const gitStderr = rawStderr(err);
    if (kind === 'non-fast-forward') {
      // 2.1.10 (M28 u5vl07ch): the window offers Sync, not the agent; the
      // prompt stays populated (the payload's contract) and says the same.
      const intentPrompt = [
        `claude4spec's git sync could not push to the remote, in the repository at ${rootPath}: ` +
          'the remote has commits that the local branch does not have yet (non-fast-forward).',
        '',
        `Git error:\n${gitStderr || errMessage(err)}`,
        '',
        'Please bring the remote commits in safely (`git fetch`, then a fast-forward or a merge — never ' +
          '`--force`, `reset --hard`, or a rebase of published commits), then push again. Report back ' +
          'what you found and what you did.',
      ].join('\n');
      return {
        operation,
        reason: 'the remote rejected the push (non-fast-forward)',
        gitStderr,
        intentPrompt,
        kind,
      };
    }
    if (kind === 'merge-open' || kind === 'merge-abort-failed') {
      // 2.1.47 (M28 eu1rffp6): the shadow acceptance left a merge open
      // (`MERGE_HEAD`). `merge-open`: the release exists, only its merge
      // commit failed — conclude the merge. `merge-abort-failed`: the
      // acceptance was rolled back, no release exists — abort the merge.
      const state =
        kind === 'merge-open'
          ? 'the release was created, but committing it — the merge commit accepting a shadow — failed, ' +
            'so the merge is still open (MERGE_HEAD).'
          : 'accepting a shadow failed and undoing its merge failed too, so the merge is still open ' +
            '(MERGE_HEAD) and no release was created.';
      // 2.1.52: `merge-open` — the staging set may already have put the pending
      // files of the roots without the `release` flag into the index before the
      // commit failed; they stay there. `merge-abort-failed` — only the shadow's
      // paths are undone, by name; every other working-tree change is left alone.
      const shadowPaths = context?.shadowPaths;
      const commitMessage = context?.commitMessage;
      const ask =
        kind === 'merge-open'
          ? [
              'Please finish the merge safely: fix what blocked the commit, then conclude it with ONE `git commit` ' +
                'of everything staged (the index already holds the merge and the release file, and may hold other ' +
                'files staged before the failed commit — keep them staged, do not unstage them), with the release ' +
                `message${commitMessage ? ' quoted below' : ''}. Never run \`git merge --abort\` or any reset.`,
              ...(commitMessage ? ['The release message:', '```', commitMessage, '```'] : []),
            ].join('\n')
          : [
              'Please end the merge safely, touching only the paths the shadow changed:',
              ...shadowPathLines('Delete the files the shadow added', shadowPaths?.added),
              ...shadowPathLines('Restore to their state in HEAD the files the shadow modified', shadowPaths?.modified),
              ...shadowPathLines('Restore to their state in HEAD the files the shadow deleted', shadowPaths?.deleted),
              'Undo them in the index as well as in the working tree, path by path (e.g. `git rm -f -- <added path>`, ' +
                '`git checkout HEAD -- <modified or deleted path>`), so nothing of the shadow stays staged.',
              'Then close the merge without a commit (remove MERGE_HEAD, e.g. `git merge --quit`, which keeps the ' +
                'index as it is). Leave every other change of the working tree untouched. Do not commit.',
            ].join('\n');
      const intentPrompt = [
        `claude4spec's git sync left a merge open in the repository at ${rootPath}: ${state}`,
        '',
        `Git error:\n${gitStderr || errMessage(err)}`,
        '',
        `${ask}\nNever use \`--force\`, \`reset --hard\`, or anything else that could discard work. ` +
          'Report back what you found and what you did.',
      ].join('\n');
      return { operation, reason: errMessage(err), gitStderr, intentPrompt, kind };
    }
    const reason = errMessage(err);
    const opLabel =
      operation === 'commit-on-release'
        ? 'committing the spec on release'
        : operation === 'publish'
          ? 'pushing the current branch to its upstream'
          : 'pushing the release branch to its remote';
    const intentPrompt = [
      `claude4spec's git sync failed while ${opLabel}, in the repository at ${rootPath}.`,
      '',
      `Git error:\n${gitStderr || reason}`,
      '',
      'Please investigate and fix this safely. Only use non-destructive git operations ' +
        '(e.g. `git status`, `git stash`, `git commit`) via your Bash tool — never `--force`, ' +
        '`reset --hard`, or anything else that could discard uncommitted work. Report back what ' +
        'you found and what you did.',
    ].join('\n');
    return { operation, reason, gitStderr, intentPrompt, ...(kind ? { kind } : {}) };
  }

  /**
   * 0.1.118 read-only: SHA of the commit that first ADDED `absPath` — this is
   * a release's "marker" commit (0.1.124 terminology; previously "anchor").
   * `null` when no repo is detected, `absPath` is outside
   * the repo, or the file has never been added (e.g. `git.enabled` was off
   * when it was created — B3, a known open edge). Never throws.
   *
   * 2.1.125: the release's state is the tree of this marker commit
   * (`ReleaseService.resolveReleaseState`) — no look-ahead to the next
   * release's marker and no `HEAD` for the latest release.
   *
   * Deliberately NOT `git log --diff-filter=A -1 --format=%H` — `git log`
   * without `--reverse` walks history newest-first, so a bare `-1` returns
   * the MOST RECENT add, not the first. That matters because a release's
   * identity file can be deleted then re-created at the exact same path
   * (rename away, then later rename back to a name that slugifies the same)
   * — fetch every add and take the oldest so this always resolves to the
   * ORIGINAL creation commit, matching the documented contract.
   *
   * 0.1.125: a marker commit may not be reachable from the current HEAD (e.g.
   * a release committed on another branch that was later not merged, or a
   * branch switched away from afterwards), so the marker must be findable
   * regardless of which branch it's actually reachable from now. So: try the
   * narrow, HEAD-scoped search FIRST (unambiguous for any marker still
   * reachable from HEAD) — only widen when that comes up empty (a marker
   * not reachable from the current HEAD).
   *
   * 2.1.46 (M28 eu1rffp6 / aqys9dje / m28aug01): the widened search covers
   * every ref EXCEPT the shadow namespace `refs/runs/*` —
   * `git log --exclude='refs/runs/*' --all …` (the exclusion must precede
   * `--all`). Shadow refs carry other people's not-yet-accepted commits; a
   * marker must never point at a commit nobody accepted, so a marker that
   * exists only in a shadow ref resolves to `null` and M17 falls back to the
   * SQLite version tables. There is no unrestricted all-refs search any more.
   */
  async resolveReleaseCommit(absPath: string): Promise<string | null> {
    // Only the repository root is needed — not `detect()`'s remote, branch and
    // whole-worktree `status --porcelain`, which made every marker lookup scan
    // the working tree (a release diff resolves up to four markers).
    const rootPath = await this.probeRoot();
    if (!rootPath) return null;
    let real: string;
    try {
      real = fs.realpathSync(absPath);
    } catch {
      return null;
    }
    const rel = path.relative(rootPath, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    // The first introduction in HEAD's history is a function of HEAD's commit
    // alone, so it is cached under HEAD's SHA: a commit, checkout or sync moves
    // HEAD and so the key. Only a found marker is cached — the widened
    // all-refs search below depends on every ref and is not.
    const head = await this.git(['rev-parse', '--verify', '--quiet', 'HEAD'], rootPath)
      .then((r) => r.stdout.trim())
      .catch(() => '');
    const cacheKey = head ? `${head}\0${real}` : null;
    const cached = cacheKey ? this.releaseMarkerCache.get(cacheKey) : undefined;
    if (cached) return cached;
    const onHead = await this.findFirstAdd(rootPath, real, []);
    if (onHead) {
      if (cacheKey) {
        if (this.releaseMarkerCache.size >= RELEASE_MARKER_CACHE_MAX) this.releaseMarkerCache.clear();
        this.releaseMarkerCache.set(cacheKey, onHead);
      }
      return onHead;
    }
    return this.findFirstAdd(rootPath, real, [`--exclude=${SHADOW_REF_PATTERN}`, '--all']);
  }

  /** `resolveReleaseCommit`'s HEAD-history markers, keyed by `<HEAD sha>\0<real path>`. */
  private readonly releaseMarkerCache = new Map<string, string>();

  /**
   * A reader of many files at given states through ONE `git cat-file --batch`
   * process (`git-blob-reader.ts`) — for callers that would otherwise call
   * `showFile` once per file (release snapshots, two-state deltas). Same
   * contract as `showFile(state, absPath, repo)`; falls back to it if the batch
   * process fails. The caller closes it when done.
   */
  openBlobReader(repo: GitRepoRoot): BlobReader {
    const rootPath = repo.rootPath;
    if (!repo.detected || !rootPath) {
      return { read: () => Promise.resolve(null), close: () => {} };
    }
    return openBlobReader(rootPath, (state, absPath) => this.showFile(state, absPath, repo));
  }

  /**
   * The commit SHA a revision expression (`HEAD`, `<sha>~1`, a branch) names
   * right now, or `null` (no repository, unknown revision, not a commit). One
   * `rev-parse`; never throws.
   */
  async resolveCommitSha(rev: string, repo: GitRepoRoot): Promise<string | null> {
    if (!repo.detected || !repo.rootPath || rev.startsWith('-')) return null;
    return this.git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], repo.rootPath)
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
  }

  /**
   * `git log [<refs>] --topo-order --diff-merges=first-parent --diff-filter=A
   * --no-patch -- <absPath>`, oldest introduction wins (see `resolveReleaseCommit`'s doc
   * comment for why NOT `-1` without `--reverse`). `refs` empty = HEAD's
   * history. `null` on any failure (missing repo, git error, no add found).
   *
   * 2.1.47 (M28 eu1rffp6 / aqys9dje): a merge commit counts against its FIRST
   * parent (`--diff-merges=first-parent`), so the shadow acceptance's merge
   * commit — where the release file enters only in the merge itself — is
   * found. "Oldest" means ancestor before descendant regardless of commit
   * dates (`--topo-order` lists every child before its parents): a `sync()`
   * merge commit also introduces the file against its first parent, but the
   * real marker — the upstream commit, or the acceptance commit on a second
   * clone — is its ancestor and wins.
   */
  private async findFirstAdd(rootPath: string, absPath: string, refs: string[]): Promise<string | null> {
    try {
      const { stdout } = await this.git(
        [
          'log',
          ...refs,
          '--topo-order',
          '--diff-merges=first-parent',
          '--diff-filter=A',
          // `--diff-merges` turns the patch output on; the filter works without it.
          '--no-patch',
          '--format=%H',
          '--',
          absPath,
        ],
        rootPath,
      );
      const shas = stdout
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      // Children come before their parents; the LAST line is the oldest — the first introduction.
      return shas.length > 0 ? shas[shas.length - 1]! : null;
    } catch {
      return null;
    }
  }

  /**
   * Canonicalize `pathspecs` to realpaths inside `root` — shared by `diffRefs`/
   * `diffRefToWorkingTree`.
   *
   * 0.2.102: a pathspec that does not exist on disk is NOT dropped any more — a
   * single-page pathspec (from `release_diff`'s `paths` filter) legitimately
   * names a file deleted in the working tree or on one side of the diff. The
   * nearest existing ancestor is realpath'd and the missing tail re-appended; git
   * accepts a pathspec for a path absent from the working tree.
   */
  private resolveDiffTargets(root: string, pathspecs: string[]): string[] {
    const targets: string[] = [];
    const realDirs = new Map<string, string | null>();
    for (const p of pathspecs) {
      const real = realpathViaParent(p, realDirs);
      if (real === null) continue;
      const rel = path.relative(root, real);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) targets.push(real);
    }
    return targets;
  }

  /**
   * Parse `git diff --name-status` output into `{path, status}` pairs,
   * resolved to absolute paths under `root`. Shared by `diffRefs`/
   * `diffRefToWorkingTree`. Renames/copies are flattened into a
   * delete(old)+create(new) pair to keep the existing create/update/delete
   * vocabulary intact downstream.
   */
  private parseNameStatus(stdout: string, root: string): GitRefDiff['files'] {
    const files: GitRefDiff['files'] = [];
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split('\t');
      const code = parts[0]!;
      const letter = code[0];
      if (letter === 'R' || letter === 'C') {
        // Rename/copy: two paths on one line — flatten to delete(old)+create(new).
        const oldPath = parts[1];
        const newPath = parts[2];
        // `git diff --name-status` reports paths relative to the repo ROOT
        // (which may sit above `cwd` in a monorepo) — resolve to absolute so
        // callers never have to re-derive `status.rootPath` themselves.
        if (oldPath) files.push({ path: path.join(root, oldPath), status: 'D' });
        if (newPath) files.push({ path: path.join(root, newPath), status: 'A' });
      } else if (letter === 'A' || letter === 'M' || letter === 'D') {
        const filePath = parts[1];
        if (filePath) files.push({ path: path.join(root, filePath), status: letter });
      } else if (parts[1]) {
        // Any other single-letter status git may emit (T type-change, U
        // unmerged, X unknown, …) — surface as a modification rather than
        // silently dropping the file from the diff entirely.
        files.push({ path: path.join(root, parts[1]), status: 'M' });
      }
    }
    return files;
  }

  /**
   * 0.1.118 read-only: file-level diff between two commits (or, more
   * generally, two git revision expressions — a bare SHA, `HEAD`, or a
   * relative form like `<sha>~1`, all valid here), scoped to `pathspecs` —
   * what goes to `git diff` after `--`, where a directory and a file are one
   * category (release-flag root dirs + the `releases` root, or single page
   * files, per the caller). Uses
   * `--name-status` (not the brief's literal `git diff <a>..<b>`, which
   * alone does not produce a parseable `{path, status}` shape). 2.1.46 (M28
   * eu1rffp6): the two sides go as two arguments (`git diff <a> <b>`, the same
   * diff as the `<a>..<b>` range for two commits), so the right side may also
   * be a TREE SHA — a `mergeTree()` result — which a range does not accept. Never throws
   * — `null` when no repo is detected; an empty
   * `{files: []}` when none of `pathspecs` resolve inside the repo.
   * `precomputedStatus` (2.1.46): an already-taken probe (`probeRepo()`), so a
   * caller that also reads files does not pay for a second one.
   * 2.1.118 (M17 `y6gh55n5`): the pathspecs are read literally
   * (`--literal-pathspecs`) — they carry caller filters (entity types, slugs,
   * page paths), and a glob character in one must not widen the read.
   */
  async diffRefs(
    shaA: string,
    shaB: string,
    pathspecs: string[],
    precomputedStatus?: GitRepoRoot,
  ): Promise<GitRefDiff | null> {
    const status = precomputedStatus ?? (await this.detect());
    if (!status.detected || !status.rootPath) return null;
    const root = status.rootPath;

    const targets = this.resolveDiffTargets(root, pathspecs);
    if (targets.length === 0) return { files: [] };

    try {
      // `-c core.quotePath=false`: without it, git quotes+octal-escapes any
      // path containing non-ASCII bytes (e.g. `"pages/Wydajno\305\233\304\207.md"`
      // for an accented filename) — a real risk here, this codebase's own
      // comments are in Polish. The naive tab-split below needs raw UTF-8
      // paths to produce a usable `{path, status}` pair.
      const { stdout } = await this.git(
        ['--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--name-status', shaA, shaB, '--', ...targets],
        root,
      );
      return { files: this.parseNameStatus(stdout, root) };
    } catch (err) {
      console.error('[git] diffRefs failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 0.1.124 read-only: file-level diff between a commit/revision and the
   * CURRENT working tree (`git diff --name-status <sha> -- <pathspecs>`, no
   * second ref — includes both staged and unstaged changes to TRACKED
   * paths), PLUS untracked new files under `pathspecs` surfaced as `'A'`. Used
   * by the `getUnreleasedDiff` git-anchored fast path (`:to='current'`),
   * from the tree of the latest release's marker.
   *
   * `git diff <ref>` alone never reports untracked files — that's a git
   * quirk (diff only compares tracked/staged content), not a bug — so a page
   * created in the editor but never `git add`ed would otherwise silently
   * vanish from a "current" diff. Rather than mutate the index (`git add -N`)
   * to make plain `diff` see it — invasive for a read-only method — run a
   * separate `git ls-files --others --exclude-standard` and merge its
   * results in as `'A'` entries; no overlap with the tracked diff is
   * possible by construction (an untracked path can never also appear in
   * `git diff`'s tracked-only output). Same scoping/parsing/never-throws
   * contract as `diffRefs` otherwise, `precomputedStatus` and the literal
   * pathspecs included.
   */
  async diffRefToWorkingTree(
    sha: string,
    pathspecs: string[],
    precomputedStatus?: GitRepoRoot,
  ): Promise<GitRefDiff | null> {
    const status = precomputedStatus ?? (await this.detect());
    if (!status.detected || !status.rootPath) return null;
    const root = status.rootPath;

    const targets = this.resolveDiffTargets(root, pathspecs);
    if (targets.length === 0) return { files: [] };

    try {
      const [trackedResult, untrackedResult] = await Promise.all([
        this.git(['--literal-pathspecs', '-c', 'core.quotePath=false', 'diff', '--name-status', sha, '--', ...targets], root),
        this.git(
          ['--literal-pathspecs', '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '--', ...targets],
          root,
        ),
      ]);
      const files = this.parseNameStatus(trackedResult.stdout, root);
      for (const line of untrackedResult.stdout.split('\n')) {
        const relPath = line.trim();
        if (relPath) files.push({ path: path.join(root, relPath), status: 'A' });
      }
      return { files };
    } catch (err) {
      console.error('[git] diffRefToWorkingTree failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 0.1.124 read-only: is `sha` an ancestor of (or equal to) the current
   * branch's HEAD (`git merge-base --is-ancestor <sha> HEAD`)? Used by the
   * workflow-run read (`run-read.ts`) to tell an accepted run's tip from one
   * still outside HEAD. Gated on a detected repository; never throws — any failure (no repo, `sha` doesn't exist, `sha` genuinely isn't an
   * ancestor) all resolve to `false`, the conservative "don't trust it"
   * answer.
   *
   * `precomputedStatus` (as in `showFile`): an already-taken `probeRepo()` /
   * `detect()` result, so a caller asking about many shas (e.g. a list of
   * workflow runs) doesn't pay for a `detect()` probe per call. Only its
   * `detected` and `rootPath` are used.
   */
  async isAncestorOfHead(sha: string, precomputedStatus?: GitRepoRoot): Promise<boolean> {
    let status: GitRepoRoot;
    try {
      status = precomputedStatus ?? (await this.detect());
    } catch {
      return false;
    }
    if (!status.detected || !status.rootPath) return false;
    try {
      await this.git(['merge-base', '--is-ancestor', sha, 'HEAD'], status.rootPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 2.1.129 (M55 `co15xdon` step 4) read-only: is `ancestor` an ancestor of (or
   * equal to) `descendant` (`git merge-base --is-ancestor`)? A Remote Run's
   * master asks it of the Workflow project's release marker against the base
   * sha. Never throws — no repository, an unknown sha, or no ancestry all
   * resolve to `false`.
   */
  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const status = await this.detect();
    if (!status.detected || !status.rootPath) return false;
    try {
      await this.git(['merge-base', '--is-ancestor', ancestor, descendant], status.rootPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 0.1.124 read-only: a file's content at a specific commit (`git show
   * <sha>:<path>`; 2.1.46: `sha` may also be a tree SHA, e.g. a `mergeTree()` result;
   * 2.1.98: with no `absPath`, `sha` is a file's object SHA — a `versions` entry of a
   * `mergeTree()` conflict — and its content is answered). `status.rootPath` (from `detect()`, via `git rev-parse
   * --show-toplevel`) is always symlink-resolved, so `absPath` is realpath'd
   * first — same reasoning as `diffRefs`'s own per-target realpath loop —
   * tolerating a missing file (it may not exist in the CURRENT working tree
   * at all, e.g. deleted since; the as-given path is still usable for the
   * relative-to-root split in that case). Returns `null` when the file
   * doesn't exist at that commit (e.g. the created/deleted boundary of a
   * change), the path falls outside the repo, or git/repo detection fails —
   * never throws (class-wide contract, see file header — a malformed
   * config.json mid-run degrades to "can't tell", same as `statusAheadBehind`).
   *
   * `precomputedStatus` (0.1.124, same idea as `statusAheadBehind`'s): pass an
   * already-fetched `detect()` / `probeRepo()` result so a caller reading many files at the
   * same two commits (e.g. the M17 two-state delta diffing every changed page in
   * a release) doesn't pay for a repeated `detect()` probe — several git
   * subprocesses — per file.
   */
  async showFile(
    sha: string,
    absPath?: string,
    precomputedStatus?: GitRepoRoot,
  ): Promise<string | null> {
    const status = precomputedStatus ?? (await this.detect());
    if (!status.detected || !status.rootPath) return null;
    if (absPath === undefined) {
      // 2.1.98 (M28 ng0h4t5o): a file's object SHA, no path — how the
      // `versions` of a `mergeTree()` conflict are read. A SHA that is not a
      // blob (a commit, a tree) or is unknown → `null`. Only a bare object id
      // reaches git: a revision expression (`HEAD:x`, `main~3:x`) or an
      // option-looking value is not "a blob by its SHA" → `null`.
      if (!OBJECT_ID.test(sha)) return null;
      try {
        const { stdout } = await this.git(['cat-file', 'blob', sha], status.rootPath);
        return stdout;
      } catch {
        return null;
      }
    }
    let real: string;
    try {
      real = fs.realpathSync(absPath);
    } catch {
      real = absPath;
    }
    const rel = path.relative(status.rootPath, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    try {
      const { stdout } = await this.git(['show', `${sha}:${rel}`], status.rootPath);
      return stdout;
    } catch {
      return null;
    }
  }

  /**
   * 0.1.118 read-only: HEAD status vs. upstream. Reuses `detect()`'s
   * branch/dirty rather than re-probing. `null` ONLY when no repo is detected (2.1.49 M28
   * m28aug01). A detached HEAD is a repository with no branch:
   * `branch: null` with `ahead`/`behind` `null` (nothing to compare against).
   * A non-null result with `ahead`/`behind` both `null` and a branch means no
   * upstream is configured — distinct from "no repo at all".
   *
   * `precomputedStatus` (0.1.119): pass an already-fetched `detect()` result
   * (e.g. from the `/api/git/status` route, which now merges this in) so a
   * single request doesn't pay for two full `detect()` probe rounds.
   *
   * 2.1.158 (M28 `bd8ffw6w`, `ux3u0yhz`): with a repository root (a string)
   * the read concerns that repository behind the GIT page's gate (the shadow
   * list's) and carries `lastFetchedAt` (`repoStatusAt`). Without it — the
   * quiet form — the project's own repository, as before.
   */
  statusAheadBehind(repoRoot: string): Promise<GitRepoStatus | null>;
  statusAheadBehind(precomputedStatus?: GitRepoInfo): Promise<GitAheadBehindStatus | null>;
  async statusAheadBehind(arg?: string | GitRepoInfo): Promise<GitRepoStatus | GitAheadBehindStatus | null> {
    if (typeof arg === 'string') return this.repoStatusAt(arg);
    // Class-wide contract (see file header): never throw to the caller — a
    // malformed config.json mid-run degrades to "can't tell" (`null`).
    const status = arg ?? (await this.detect());
    if (!status.detected || !status.rootPath) return null;
    if (!status.branch) return { branch: null, isDirty: status.isDirty, ahead: null, behind: null };
    const { ahead, behind } = await this.aheadBehindAt(status.rootPath, status.branch);
    // `null`/`null` = no upstream configured (or another failure) — repo and
    // branch are known, but no ahead/behind comparison is possible.
    return { branch: status.branch, isDirty: status.isDirty, ahead, behind };
  }

  /**
   * `git rev-list --left-right --count <branch>...@{upstream}` — counted
   * locally against the last fetched remote refs. Both `null` without an
   * upstream (or on any failure). Never throws.
   */
  private async aheadBehindAt(
    rootPath: string,
    branch: string,
  ): Promise<{ ahead: number | null; behind: number | null }> {
    try {
      const { stdout } = await this.git(
        ['rev-list', '--left-right', '--count', `${branch}...${branch}@{upstream}`],
        rootPath,
      );
      const [aheadStr, behindStr] = stdout.trim().split(/\s+/);
      const ahead = aheadStr !== undefined ? Number(aheadStr) : NaN;
      const behind = behindStr !== undefined ? Number(behindStr) : NaN;
      return {
        ahead: Number.isFinite(ahead) ? ahead : null,
        behind: Number.isFinite(behind) ? behind : null,
      };
    } catch {
      return { ahead: null, behind: null };
    }
  }

  /**
   * 2.1.10 (M28 m28aug01, dto `git-status-response`): ISO time of the last
   * fetch from a remote — the mtime of `FETCH_HEAD`, which git rewrites on
   * every fetch (ours or one run outside the app). `null` when the repository
   * never fetched or no repo is detected. A local read: no lock. Never throws.
   */
  async lastFetchedAt(precomputedStatus?: GitRepoInfo): Promise<string | null> {
    const status = precomputedStatus ?? (await this.detect());
    if (!status.detected || !status.rootPath) return null;
    return this.lastFetchedAtIn(status.rootPath);
  }

  /** The mtime of `FETCH_HEAD` in the repository at `root` (see `lastFetchedAt`); `null` when it never fetched. Never throws. */
  private async lastFetchedAtIn(root: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(['rev-parse', '--git-path', 'FETCH_HEAD'], root);
      const fetchHead = path.resolve(root, stdout.trim());
      return fs.statSync(fetchHead).mtime.toISOString();
    } catch {
      return null;
    }
  }

  /**
   * 2.1.158 (M28 `bd8ffw6w`, `ux3u0yhz`, code-snippet `git-service-contract`):
   * the status of the repository at `repoRoot` — behind the GIT page's gate
   * (`gitPageRoot`, the shadow list's), else `null`. Always carries
   * ahead/behind (`null` without an upstream or a named branch) and the time
   * of the last fetch (`null` when the repository never fetched). A local
   * read: no repository lock, no optional git lock. Never throws.
   */
  private async repoStatusAt(repoRoot: string): Promise<GitRepoStatus | null> {
    try {
      const root = await this.gitPageRoot(repoRoot);
      if (!root) return null;
      const [branch, isDirty, lastFetchedAt] = await Promise.all([
        this.currentBranch(root),
        this.git(['--no-optional-locks', 'status', '--porcelain'], root)
          .then((r) => r.stdout.trim().length > 0)
          .catch(() => false),
        this.lastFetchedAtIn(root),
      ]);
      if (!branch) return { branch: null, isDirty, ahead: null, behind: null, lastFetchedAt };
      const { ahead, behind } = await this.aheadBehindAt(root, branch);
      return { branch, isDirty, ahead, behind, lastFetchedAt };
    } catch {
      return null;
    }
  }

  /**
   * 2.2.40 (M28 3xgx7q48, code-snippet `git-changes-result`): the uncommitted
   * files of the repository at `repoRoot` — behind the GIT page's gate
   * (`gitPageRoot`), else `null`. One status read (porcelain v2, NUL-separated,
   * every untracked file listed, renames detected, ignored files absent),
   * without the repository lock and without git's optional locks (M28
   * ezudoqef), so it answers while a release commit, sync or shadow
   * acceptance holds the lock. Entries ascending by path (UTF-16), cut to
   * {@link GIT_CHANGES_MAX}; `total` counts all of them. A failed read after
   * the gate → `error` with git's message. Read-only; never throws.
   */
  async listChanges(repoRoot: string): Promise<GitChangesResult | null> {
    const root = await this.gitPageRoot(repoRoot);
    if (!root) return null;
    try {
      const { stdout } = await this.git(
        ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all'],
        root,
        undefined,
        undefined,
        // A large status (tens of thousands of entries) exceeds Node's 1 MiB
        // default; the 1000-entry cut with total/truncated must still answer.
        GIT_CHANGES_STATUS_MAX_BUFFER,
      );
      const all = parsePorcelainV2Changes(stdout).sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
      const total = all.length;
      const kept = all.slice(0, GIT_CHANGES_MAX);
      const { groups, outsideProjects } = await groupChangesByProject(root, kept, workspaceRepoProjects());
      return { status: 'ok', groups, outsideProjects, total, truncated: total > GIT_CHANGES_MAX };
    } catch (err) {
      return { status: 'error', message: errMessage(err).trim() || GIT_CHANGES_READ_FAILED };
    }
  }

  /**
   * 2.1.10 (M28 5eyq89gb, endpoint `post-api-git-fetch`): fetch the refs of
   * the remote the current branch tracks, without touching HEAD or the
   * working tree. Guard chain, first match wins:
   *   1. gate — a detected repo and a NAMED branch;
   *      otherwise `skipped` (also detached/unborn HEAD).
   *   2. `no-upstream` — the current branch has no upstream.
   *   3. `busy` — the repository lock is taken by another git operation.
   *   4. `git fetch <remote>` (non-interactive, time-limited), then the
   *      shadow namespace (`fetchShadows`) → `fetched` with ahead/behind; a
   *      failure of either → `error` with git's message.
   * An agent turn or modified files do NOT block it: a fetch changes neither
   * HEAD nor the working tree, so it never triggers the reload contract. After
   * `fetched`, `git:status-changed { headChanged: false }`. Never throws.
   *
   * 2.1.158 (M28 `5eyq89gb`, `bd8ffw6w`, code-snippet `git-service-contract`):
   * with `repoRoot` — the GIT page's form — the gate is the GIT page's (the
   * shadow list's, `gitPageRoot`) and a named branch; omitted — the quiet
   * form of the server's own readers — the project's repository. After
   * `fetched` the event reaches the room of every project lying in the
   * repository. The fetch is registered in flight (a non-blocking call joins
   * it, `fetchNonBlocking`) and sets the fetch markers (`fetchMarkers`).
   */
  async fetch(repoRoot?: string): Promise<GitFetchResponse> {
    const skipped: GitFetchResponse = { status: 'skipped', ahead: null, behind: null, message: null };
    try {
      const gate = await this.fetchGate(repoRoot);
      if ('refusal' in gate) {
        return gate.refusal === 'skipped' ? skipped : { status: 'no-upstream', ahead: null, behind: null, message: null };
      }
      const run = this.startFetch(gate.root, gate.branch, gate.remote);
      // dto git-fetch-response: `message` carries git's text on `error` only — `busy` is `null`.
      if (!run) return { status: 'busy', ahead: null, behind: null, message: null };
      return await run;
    } catch (err) {
      return { status: 'error', ahead: null, behind: null, message: errMessage(err) };
    }
  }

  /**
   * 2.1.158 (M28 `awf7h6j1`): the non-blocking variant of `fetch()`, for reads
   * that cannot wait for the network — it returns at once and a fetch, if one
   * starts, runs in the background. Guards, first match wins:
   *   1. gate and `no-upstream` — the same as `fetch()`, local reads only;
   *   2. `joined` — a fetch of this repository is in flight (this variant's or
   *      a blocking `fetch()`'s): no second one starts. Before `busy`, because
   *      the fetch in flight holds the repository lock itself;
   *   3. `fresh` — less than `FETCH_FRESHNESS_MS` since the start of the last
   *      fetch; `force` skips this guard;
   *   4. `busy` — the repository lock is taken; no retry;
   *   5. `started` — the sequence of `fetch()` step 4 in the background (the
   *      shadow namespace only after a successful upstream fetch).
   * `joined`, `fresh` and `started` carry no fetch result: it reaches the
   * callers by the event `fetch()` emits after `fetched`. Never throws.
   */
  async fetchNonBlocking(opts: { repoRoot?: string; force?: boolean } = {}): Promise<GitNonBlockingFetchResult> {
    try {
      const gate = await this.fetchGate(opts.repoRoot);
      if ('refusal' in gate) return { status: gate.refusal };
      const key = repoKey(gate.root);
      if (fetchesInFlight.has(key)) return { status: 'joined' };
      const startedAt = fetchMarkerStore.get(key)?.startedAt ?? null;
      if (!opts.force && startedAt !== null && Date.now() - startedAt < FETCH_FRESHNESS_MS) {
        return { status: 'fresh' };
      }
      const run = this.startFetch(gate.root, gate.branch, gate.remote);
      if (!run) return { status: 'busy' };
      run.catch(() => undefined);
      return { status: 'started' };
    } catch {
      return { status: 'skipped' };
    }
  }

  /**
   * 2.1.158 (M28 `awf7h6j1`): the fetch markers of a repository — the start of
   * the last fetch that began (`busy` does not set it, `error` does) and the
   * end of the last fetch that ended `fetched`; ISO times, `null` when none
   * happened in this process. Set by every fetch, the blocking `fetch()` and
   * `sync()`'s included. With `repoRoot` that repository (the GIT page's
   * gate is not applied — a read of process state); omitted, the project's.
   * Never throws.
   */
  async fetchMarkers(repoRoot?: string): Promise<GitFetchMarkers> {
    try {
      const root = repoRoot !== undefined ? repoRoot : await this.probeRoot();
      if (!root) return { lastStartedAt: null, lastFetchedAt: null };
      const marks = fetchMarkerStore.get(repoKey(root));
      return {
        lastStartedAt: marks?.startedAt != null ? new Date(marks.startedAt).toISOString() : null,
        lastFetchedAt: marks?.fetchedAt != null ? new Date(marks.fetchedAt).toISOString() : null,
      };
    } catch {
      return { lastStartedAt: null, lastFetchedAt: null };
    }
  }

  /**
   * The gate of `fetch()`, `sync()` and `fetchNonBlocking`: the repository
   * (with `repoRoot` the GIT page's gate, else the project's), a named branch
   * (else `skipped`), then the branch's upstream remote (else `no-upstream`).
   */
  private async fetchGate(
    repoRoot: string | undefined,
  ): Promise<{ root: string; branch: string; remote: string } | { refusal: 'skipped' | 'no-upstream' }> {
    const root = repoRoot !== undefined ? await this.gitPageRoot(repoRoot) : await this.probeRoot();
    if (!root) return { refusal: 'skipped' };
    const branch = await this.currentBranch(root);
    if (!branch) return { refusal: 'skipped' };
    const remote = await this.upstreamRemote(root, branch);
    if (!remote) return { refusal: 'no-upstream' };
    return { root, branch, remote };
  }

  /**
   * Start the fetch of `fetch()` step 4 under the repository lock — `null`
   * (nothing started) when the lock is taken. The fetch is registered in
   * flight until it ends, sets the fetch markers and, after `fetched`, sends
   * `git:status-changed { headChanged: false }` to every project room of the
   * repository. The returned promise never rejects.
   */
  private startFetch(root: string, branch: string, remote: string): Promise<GitFetchResponse> | null {
    const key = repoKey(root);
    const run = lockForKey(root).tryRun(async (): Promise<GitFetchResponse> => {
      try {
        await this.fetchUpstreamAndShadows(root, remote);
      } catch (err) {
        return { status: 'error', ahead: null, behind: null, message: errMessage(err) };
      }
      const { ahead, behind } = await this.aheadBehindAt(root, branch);
      return { status: 'fetched', ahead, behind, message: null };
    });
    if (!run) return null;
    const tracked: Promise<GitFetchResponse> = run
      .catch((err): GitFetchResponse => ({ status: 'error', ahead: null, behind: null, message: errMessage(err) }))
      .then(async (result) => {
        if (result.status === 'fetched') await this.fanOutStatusChanged(root, false);
        return result;
      })
      .finally(() => {
        if (fetchesInFlight.get(key) === tracked) fetchesInFlight.delete(key);
      });
    fetchesInFlight.set(key, tracked);
    return tracked;
  }

  /**
   * The network part of a fetch, under the repository lock the caller holds:
   * the upstream's remote, then — only after it succeeded — the shadow
   * namespace. Sets the fetch markers: the start before the network, the end
   * after both succeeded. Throws on failure (callers map it to `error`).
   */
  private async fetchUpstreamAndShadows(root: string, remote: string): Promise<void> {
    const key = repoKey(root);
    const marks = fetchMarkerStore.get(key) ?? { startedAt: null, fetchedAt: null };
    marks.startedAt = Date.now();
    fetchMarkerStore.set(key, marks);
    await this.gitNetwork(['fetch', remote], root);
    await this.fetchShadows(root, remote);
    marks.fetchedAt = Date.now();
  }

  /**
   * 2.1.46 (M28 5eyq89gb): the SEPARATE fetch of the shadow namespace from the
   * upstream's remote — `git fetch --prune <remote> +refs/runs/*:refs/runs/*`.
   * Forced, because a shadow is rewritten now and then; pruned, so a
   * `refs/runs/*` ref deleted on the remote disappears locally. Separate,
   * because a refspec given on the command line replaces the configured ones
   * and `--prune` acts on the command-line refspec only — so no ref outside
   * `refs/runs/` is ever pruned. Throws on failure (callers map it to `error`).
   * 2.1.68 (M28 5eyq89gb / dadc3w49): a pruned ref that superseded another
   * shadow takes that relation with it — `supersededBy` is computed from the
   * local refs on every read, so the superseded shadow loses the field (a
   * reflection of the remote, not retention; nothing else is deleted).
   */
  private async fetchShadows(root: string, remote: string): Promise<void> {
    await this.gitNetwork(['fetch', '--prune', remote, SHADOW_REFSPEC], root);
  }

  /**
   * The remote the branch tracks — see {@link branchUpstream}.
   */
  private async upstreamRemote(root: string, branch: string): Promise<string | null> {
    return (await this.branchUpstream(root, branch))?.remote ?? null;
  }

  /**
   * The upstream of `branch`: its remote (`branch.<b>.remote`) and the remote
   * ref it merges (`branch.<b>.merge`, e.g. `refs/heads/main`) — `null` when
   * either is unset. Read from config rather than `@{upstream}`, which fails
   * until the remote-tracking ref has been fetched once.
   */
  private async branchUpstream(root: string, branch: string): Promise<{ remote: string; merge: string } | null> {
    return branchUpstreamIn(root, branch);
  }

  // --- 2.1.64 (M28): handing work to another machine — a path on the upstream,
  // the push of the branch, the workspace home relative to the repository root ---

  /**
   * The gate shared by `checkPathOnUpstream` and `publishBranch`:
   * a detected repository and a named branch (else
   * `skipped`), then the branch's upstream (else `no-upstream`). Never throws.
   */
  private async upstreamGate(): Promise<
    | { root: string; branch: string; upstream: { remote: string; merge: string } }
    | { refusal: 'skipped' | 'no-upstream' }
  > {
    const root = await this.probeRoot();
    if (!root) return { refusal: 'skipped' };
    return this.upstreamGateAt(root);
  }

  /** `upstreamGate` past the repository probe: a named branch at `root`, then its upstream. Never throws. */
  private async upstreamGateAt(root: string): Promise<
    | { root: string; branch: string; upstream: { remote: string; merge: string } }
    | { refusal: 'skipped' | 'no-upstream' }
  > {
    const branch = await this.currentBranch(root);
    if (!branch) return { refusal: 'skipped' };
    const upstream = await this.branchUpstream(root, branch);
    if (!upstream) return { refusal: 'no-upstream' };
    return { root, branch, upstream };
  }

  /** Blob sha of `relPath` at `rev`, `null` when the file is not there. */
  private async blobAt(root: string, rev: string, relPath: string): Promise<string | null> {
    return this.git(['rev-parse', '--verify', '--quiet', `${rev}:${relPath}`], root)
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
  }

  /** `git status --porcelain` for one path (untracked included): changed against HEAD in the index or the working tree. */
  private async pathChanged(root: string, relPath: string): Promise<boolean> {
    const { stdout } = await this.git(
      ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', `:(literal)${relPath}`],
      root,
    );
    return stdout.trim().length > 0;
  }

  /**
   * 2.1.64 (M28 xp56ebqc): is the file at `relPath` (relative to `rootPath`)
   * on the current branch's upstream in the same form as on HEAD? Guards, first
   * match wins: gate (as `fetch()`) → `skipped`; `no-upstream`; `busy` (the
   * repository lock is taken — an agent turn does not block it); fetch of the
   * upstream's remote, without the shadow namespace (failure → `error`);
   * `path-dirty` (changed in the working tree or the index against HEAD, or
   * untracked); `path-differs` (the blob at HEAD differs from the blob at the
   * upstream tip, or the file is missing on either side); else `on-upstream`
   * with the upstream's remote cleared of credentials, the branch on the remote
   * and the full tip sha. One blob is compared, never the whole tree. The raw
   * `remoteUrl` of `detect()` is left as it is. Never throws.
   */
  async checkPathOnUpstream(relPath: string): Promise<GitUpstreamPathResult> {
    try {
      const gate = await this.upstreamGate();
      if ('refusal' in gate) return { status: gate.refusal };
      const { root, branch, upstream } = gate;
      const rel = normalizeRepoRelPath(relPath);
      if (rel === null) return { status: 'error', message: `path '${relPath}' is not inside the repository` };

      const run = lockForKey(root).tryRun(async (): Promise<GitUpstreamPathResult> => {
        try {
          await this.gitNetwork(['fetch', upstream.remote], root);
        } catch (err) {
          return { status: 'error', message: errMessage(err) };
        }
        // The fetch moved remote-tracking refs — never HEAD.
        this.emitStatusChanged(false);
        try {
          if (await this.pathChanged(root, rel)) return { status: 'path-dirty' };
          const tipSha = (await this.git(['rev-parse', '--verify', `${branch}@{upstream}`], root)).stdout.trim();
          const [headBlob, tipBlob] = await Promise.all([this.blobAt(root, 'HEAD', rel), this.blobAt(root, tipSha, rel)]);
          if (!headBlob || !tipBlob || headBlob !== tipBlob) return { status: 'path-differs' };
          const remoteUrl = await this.git(['remote', 'get-url', upstream.remote], root)
            .then((r) => r.stdout.trim() || upstream.remote)
            .catch(() => upstream.remote);
          return {
            status: 'on-upstream',
            remote: sanitizeRemoteUrl(remoteUrl),
            branch: upstream.merge.replace(/^refs\/heads\//, ''),
            tipSha,
          };
        } catch (err) {
          return { status: 'error', message: errMessage(err) };
        }
      });
      if (!run) return { status: 'busy' };
      return await run;
    } catch (err) {
      return { status: 'error', message: errMessage(err) };
    }
  }

  /**
   * 2.1.68 (M55 `fdu51xri` / `ffb3rhrs`): the remote of the current branch's
   * upstream as `checkPathOnUpstream` reports it on `on-upstream` — the URL of
   * `git remote get-url`, cleared of credentials — without fetching and
   * without checking any path. A continuation Run takes its base from the
   * parent's result ref, so it skips the path check but still needs the
   * order's `repo`. Gate as `checkPathOnUpstream` (`skipped`, `no-upstream`).
   * Read-only, no lock, never throws.
   */
  async upstreamRemoteUrl(): Promise<{ status: 'ok'; remote: string } | { status: 'skipped' } | { status: 'no-upstream' }> {
    try {
      const gate = await this.upstreamGate();
      if ('refusal' in gate) return { status: gate.refusal };
      const { root, upstream } = gate;
      const remoteUrl = await this.git(['remote', 'get-url', upstream.remote], root)
        .then((r) => r.stdout.trim() || upstream.remote)
        .catch(() => upstream.remote);
      return { status: 'ok', remote: sanitizeRemoteUrl(remoteUrl) };
    } catch {
      return { status: 'skipped' };
    }
  }

  /**
   * 2.1.111 (M55 `co15xdon` step 4): the current branch's upstream as the
   * local remote-tracking ref holds it — the remote cleared of credentials and
   * the full tip sha — without a fetch and without checking any path. A Run
   * of a plan or a brief takes its base from here when `checkPathOnUpstream`
   * (which fetched just before) reports the published file as `path-dirty`
   * or `path-differs`: for those inputs the path check is no refusal. Gate as
   * `checkPathOnUpstream` (`skipped`, `no-upstream`); a failed read is
   * `error`. Read-only, no lock, never throws.
   */
  async upstreamTip(): Promise<
    { status: 'ok'; remote: string; tipSha: string } | { status: 'skipped' } | { status: 'no-upstream' } | { status: 'error'; message: string }
  > {
    try {
      const gate = await this.upstreamGate();
      if ('refusal' in gate) return { status: gate.refusal };
      const { root, branch, upstream } = gate;
      const tipSha = (await this.git(['rev-parse', '--verify', `${branch}@{upstream}`], root)).stdout.trim();
      const remoteUrl = await this.git(['remote', 'get-url', upstream.remote], root)
        .then((r) => r.stdout.trim() || upstream.remote)
        .catch(() => upstream.remote);
      return { status: 'ok', remote: sanitizeRemoteUrl(remoteUrl), tipSha };
    } catch (err) {
      return { status: 'error', message: errMessage(err) };
    }
  }

  /**
   * 2.1.109 (M28 qq85qs6g): push the current branch to its upstream WITHOUT a
   * commit — so work on another machine sees the same HEAD as here. The index
   * and the working tree are never touched: uncommitted changes do not reach
   * the upstream. Gate: the release commit's gate (a detected repository with
   * a named HEAD), no push switches → otherwise `skipped`; no upstream → `no-upstream`.
   * The branch and its state against the upstream are read under the
   * repository lock; a taken lock → `busy` without waiting (an agent turn does
   * not block it — the turn itself calls it). A branch not ahead of its
   * upstream → `nothing-to-publish`. The push runs after the lock is released,
   * non-interactive and time-limited (as `push()`). Success → `published`
   * with the pushed HEAD's `sha` and the branch. A failed push —
   * non-fast-forward rejection (`recovery.kind: 'non-fast-forward'`), missing
   * credentials, network — is `error`; no `sync()` follows, the local commits
   * stay ahead of the upstream. Never throws.
   *
   * 2.1.158 (M28 `qq85qs6g`, `bd8ffw6w`, `mm4bidri`): with `repoRoot` — the
   * `Push ↑N` action of the GIT page — the gate is the GIT page's (the shadow
   * list's, `gitPageRoot`) and a named branch; an agent turn mutating the disk
   * in ANY built project lying in that repository refuses `busy`; after
   * `published`, `git:status-changed { headChanged: false }` reaches the room
   * of every project of the repository. Without it — the quiet form, called
   * by a Remote Run turn — the project's repository, and a turn does not
   * refuse (the turn itself calls it). Every `error` reports
   * `recovery.operation: 'publish'`.
   */
  async publishBranch(repoRoot?: string): Promise<GitPublishResult> {
    const fromGitPage = repoRoot !== undefined;
    let recoveryRoot = this.cwd;
    try {
      let gate:
        | { root: string; branch: string; upstream: { remote: string; merge: string } }
        | { refusal: 'skipped' | 'no-upstream' };
      if (fromGitPage) {
        const pageRoot = await this.gitPageRoot(repoRoot);
        if (!pageRoot) return { status: 'skipped' };
        recoveryRoot = pageRoot;
        gate = await this.upstreamGateAt(pageRoot);
      } else {
        gate = await this.upstreamGate();
      }
      if ('refusal' in gate) return { status: gate.refusal };
      const { root } = gate;
      recoveryRoot = root;
      // The GIT page's call refuses on a disk-mutating turn of any project of the repository.
      if (fromGitPage && (await this.repoTurnActive(root))) return { status: 'busy' };

      type ReadStep =
        | { branch: string; sha: string; ahead: number | null }
        | { refusal: 'skipped' | 'no-upstream' }
        | { error: GitPublishResult };
      const run = lockForKey(root).tryRun(async (): Promise<ReadStep> => {
        try {
          // Read again under the lock: the branch may have moved since the gate.
          const branch = await this.currentBranch(root);
          if (!branch) return { refusal: 'skipped' };
          if (!(await this.branchUpstream(root, branch))) return { refusal: 'no-upstream' };
          const sha = (await this.git(['rev-parse', '--verify', `refs/heads/${branch}`], root)).stdout.trim();
          const { ahead } = await this.aheadBehindAt(root, branch);
          return { branch, sha, ahead };
        } catch (err) {
          return { error: { status: 'error', message: errMessage(err), recovery: this.publishRecovery(err, root) } };
        }
      });
      if (!run) return { status: 'busy' };
      const step = await run;
      if ('error' in step) return step.error;
      if ('refusal' in step) return { status: step.refusal };
      const { branch, sha: readSha } = step;
      // `ahead` is null when the remote-tracking ref was never fetched: the
      // push itself then tells whether there was anything to send.
      if (step.ahead === 0) return { status: 'nothing-to-publish' };

      // After the lock is released — `push()` takes it again, waiting like the
      // push after a release commit. Never followed by `sync()`.
      // The push builds its recovery as `'publish'` from the start, so the
      // recovery's prompt describes the publication, not a release push.
      const pushed = await this.push(branch, { recoveryOperation: 'publish' });
      if (pushed.status === 'error') {
        return {
          status: 'error',
          message: pushed.message ?? 'git push failed',
          recovery: pushed.recovery ?? this.publishRecovery(new Error(pushed.message ?? 'git push failed'), root),
        };
      }
      if (pushed.status === 'skipped') return { status: 'skipped' };
      if (pushed.status === 'no-upstream') return { status: 'no-upstream' };
      if (pushed.status === 'nothing-to-push') return { status: 'nothing-to-publish' };
      // The pushed HEAD: the branch tip `git push` sent (it may have moved
      // between the read and the push; the push sends the tip at that moment).
      const sha = await this.git(['rev-parse', '--verify', `refs/heads/${branch}`], root)
        .then((r) => r.stdout.trim() || readSha)
        .catch(() => readSha);
      // `push()` already told this project's room; the GIT page's call tells every project of the repository.
      if (fromGitPage) await this.fanOutStatusChanged(root, false, { exceptSelf: true });
      return { status: 'published', sha, branch };
    } catch (err) {
      const message = errMessage(err);
      return { status: 'error', message, recovery: this.publishRecovery(err, recoveryRoot) };
    }
  }

  /** 2.1.158 (M28 `qq85qs6g`): a failed publication reports `operation: 'publish'`. */
  private publishRecovery(err: unknown, root: string): GitErrorRecovery {
    return this.buildRecovery('publish', err, root);
  }

  /**
   * 2.1.64 (M28 tmrix8ji): the workspace home directory relative to
   * `rootPath` — `"."` when both are the same directory, `null` when the home
   * lies outside the repository or there is no repository. Touches git through
   * `detect()` only; takes no lock. Never throws.
   *
   * `precomputedStatus` (as in `showFile`): an already-taken `probeRepo()` /
   * `detect()` result — then git is not touched at all. Only its `detected`
   * and `rootPath` are used.
   */
  async workspaceHomePath(home: string, precomputedStatus?: GitRepoRoot): Promise<string | null> {
    try {
      const info = precomputedStatus ?? (await this.detect());
      if (!info.detected || !info.rootPath) return null;
      const realRoot = realpathOfNearestAncestor(info.rootPath);
      const realHome = realpathOfNearestAncestor(path.resolve(this.cwd, home));
      if (!realRoot || !realHome) return null;
      const rel = path.relative(realRoot, realHome);
      if (rel === '') return '.';
      if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
      return rel.split(path.sep).join('/');
    } catch {
      return null;
    }
  }

  /**
   * 2.1.10 (M28 9j5dmxyp / e5l1zqxa, endpoint `post-api-git-sync`): pull the
   * upstream's commits into HEAD — by a fast-forward or by a conflict-free
   * merge commit — or change nothing and say why. Never a rebase, never a
   * conflict resolution, never an intermediate repository state. Guard chain,
   * first match wins:
   *   1. gate (as `fetch()`) → `skipped` (also detached/unborn HEAD);
   *   2. `no-upstream`;
   *   3. `busy` — the repository lock is taken;
   *   4. fetch of the upstream's remote (non-interactive, time-limited),
   *      together with the separate fetch of the shadow namespace
   *      (`fetchShadows`) — a failure → `error` with git's message;
   *   5. `behind = 0` → `up-to-date`, also when `ahead > 0` (sending is push's job);
   *   6. `busy` — an agent turn mutating disk, checked right before HEAD moves;
   *   7. `ahead = 0` → fast-forward; 8. otherwise → merge on divergence.
   * After `fast-forwarded`/`merged`: the changed paths are labelled
   * `origin: 'server'` (M40) BEFORE HEAD moves, then HEAD moves, then
   * `git:status-changed { headChanged: true }`; the caller then runs the M31
   * reload contract. Every other result except `skipped` and `no-upstream`
   * emits `headChanged: false` (the fetch moved remote refs). Never throws.
   *
   * 2.1.158 (M28 `9j5dmxyp`, `e5l1zqxa`, `wyfi1e4o`, code-snippet
   * `git-service-contract`): with `repoRoot` — the GIT page's form — the gate
   * is the GIT page's (the shadow list's); omitted, the project's repository.
   * The turn guard (step 6) covers a disk-mutating turn of ANY built project
   * lying in the repository, the M40 labelling labels every such project, and
   * the event goes to the room of each of them. The fetch of step 4 sets the
   * fetch markers.
   */
  async sync(repoRoot?: string): Promise<GitSyncResponse> {
    let gate: { root: string; branch: string; remote: string } | { refusal: 'skipped' | 'no-upstream' };
    try {
      gate = await this.fetchGate(repoRoot);
    } catch (err) {
      return syncResult('error', { message: errMessage(err) });
    }
    if ('refusal' in gate) return syncResult(gate.refusal);
    const { root, branch, remote } = gate;

    const run = lockForKey(root).tryRun(() => this.syncLocked(root, branch, remote));
    if (!run) {
      await this.fanOutStatusChanged(root, false);
      return syncResult('busy');
    }
    let outcome: { response: GitSyncResponse; headChanged: boolean };
    try {
      outcome = await run;
    } catch (err) {
      outcome = { response: syncResult('error', { message: errMessage(err) }), headChanged: false };
    }
    await this.fanOutStatusChanged(root, outcome.headChanged);
    return outcome.response;
  }

  /** `sync()` from step 4 on, under the repository lock. */
  private async syncLocked(
    root: string,
    branch: string,
    remote: string,
  ): Promise<{ response: GitSyncResponse; headChanged: boolean }> {
    const unchanged = (response: GitSyncResponse) => ({ response, headChanged: false });
    try {
      await this.fetchUpstreamAndShadows(root, remote);
    } catch (err) {
      return unchanged(syncResult('error', { message: errMessage(err) }));
    }

    let headSha: string;
    let upstreamSha: string;
    let upstreamName: string;
    try {
      headSha = (await this.git(['rev-parse', '--verify', 'HEAD'], root)).stdout.trim();
      upstreamSha = (await this.git(['rev-parse', '--verify', `${branch}@{upstream}`], root)).stdout.trim();
      upstreamName = (await this.git(['rev-parse', '--abbrev-ref', `${branch}@{upstream}`], root)).stdout.trim();
    } catch (err) {
      return unchanged(syncResult('error', { message: errMessage(err) }));
    }

    const { ahead, behind } = await this.aheadBehindAt(root, branch);
    if (ahead === null || behind === null) {
      return unchanged(syncResult('error', { message: 'Could not compare the branch with its upstream.' }));
    }
    if (behind === 0) return unchanged(syncResult('up-to-date'));

    // 2.1.158 (M28 `e5l1zqxa`): a disk-mutating turn in any project of the repository.
    if (await this.repoTurnActive(root)) return unchanged(syncResult('busy'));

    if (ahead === 0) return this.syncFastForward(root, headSha, upstreamSha);
    return this.syncMerge(root, branch, headSha, upstreamSha, upstreamName);
  }

  /**
   * M28 hu0spaq8 — no separate dirty-tree block: local changes to files the
   * incoming commits do not touch stay as they are; only a collision with an
   * incoming change refuses (a tracked change or an untracked file) →
   * `dirty-blocked` with those paths, nothing changed.
   */
  private async syncFastForward(
    root: string,
    headSha: string,
    upstreamSha: string,
  ): Promise<{ response: GitSyncResponse; headChanged: boolean }> {
    const incoming = await this.changedPaths(root, headSha, upstreamSha);
    const local = new Set([...(await this.trackedChanges(root)), ...(await this.untrackedFiles(root))]);
    const collisions = incoming.filter((p) => local.has(p));
    if (collisions.length > 0) {
      return { response: syncResult('dirty-blocked', { paths: collisions }), headChanged: false };
    }
    return this.moveHeadTo(root, upstreamSha, incoming, 'fast-forwarded');
  }

  /**
   * M28 5vgl0yhy — merge on divergence, each refusal leaving the repository
   * untouched: modified tracked files → `dirty-blocked` (a merge commit needs a
   * clean tree); new files in the `releases` root on both sides since the
   * merge base → `diverged` / `releases-on-both-sides` (release markers keep
   * a linear order only with new markers on at most one side); a content
   * conflict → `diverged` / `conflicts` (decided by `git merge-tree` in memory:
   * no merge in progress, no conflict markers on disk). Otherwise the merge
   * commit `Merge <upstream> into <branch>` is built off-tree and HEAD is
   * fast-forwarded onto it → `merged`.
   */
  private async syncMerge(
    root: string,
    branch: string,
    headSha: string,
    upstreamSha: string,
    upstreamName: string,
  ): Promise<{ response: GitSyncResponse; headChanged: boolean }> {
    const unchanged = (response: GitSyncResponse) => ({ response, headChanged: false });

    const tracked = await this.trackedChanges(root);
    if (tracked.length > 0) return unchanged(syncResult('dirty-blocked', { paths: tracked }));

    let mergeBase: string;
    try {
      mergeBase = (await this.git(['merge-base', headSha, upstreamSha], root)).stdout.trim();
    } catch (err) {
      return unchanged(syncResult('error', { message: errMessage(err) }));
    }
    const releasesSpec = this.releasesPathspec(root);
    if (releasesSpec !== null) {
      const [localNew, remoteNew] = await Promise.all([
        this.changedPaths(root, mergeBase, headSha, ['--diff-filter=A'], releasesSpec),
        this.changedPaths(root, mergeBase, upstreamSha, ['--diff-filter=A'], releasesSpec),
      ]);
      if (localNew.length > 0 && remoteNew.length > 0) {
        return unchanged(syncResult('diverged', { reason: 'releases-on-both-sides' }));
      }
    }

    const merged = await this.trialMerge(root, headSha, upstreamSha);
    if (merged.status === 'conflicts') {
      return unchanged(syncResult('diverged', { reason: 'conflicts', paths: merged.files.map((f) => f.path) }));
    }
    if (merged.status === 'error') return unchanged(syncResult('error', { message: merged.message }));
    const tree = merged.tree;

    let mergeSha: string;
    try {
      const message = `Merge ${upstreamName} into ${branch}`;
      mergeSha = (
        await this.git(['commit-tree', tree, '-p', headSha, '-p', upstreamSha, '-m', message], root)
      ).stdout.trim();
    } catch (err) {
      return unchanged(syncResult('error', { message: errMessage(err) }));
    }
    const incoming = await this.changedPaths(root, headSha, mergeSha);
    return this.moveHeadTo(root, mergeSha, incoming, 'merged');
  }

  /**
   * The HEAD change of a sync, in the M40 order: label the paths that differ
   * between the old and the new HEAD (`origin: 'server'`) on the current
   * context instance → move HEAD (`git merge --ff-only`, which refuses before
   * touching anything when it would overwrite a local change or an untracked
   * file — mapped to `dirty-blocked`) → re-label, so the provider's
   * late-arriving events still find a live label.
   */
  private async moveHeadTo(
    root: string,
    target: string,
    changed: string[],
    okStatus: 'fast-forwarded' | 'merged',
  ): Promise<{ response: GitSyncResponse; headChanged: boolean }> {
    // 2.1.158 (M28 `wyfi1e4o`): every built project of the repository gets the labels.
    const peers = await this.peersInRepo(root).catch((): GitService[] => [this]);
    const label = () => {
      for (const peer of peers) peer.labelHeadChange(root, changed);
    };
    label();
    try {
      await this.git(['merge', '--ff-only', '--no-edit', target], root);
    } catch (err) {
      const blocked = gitRefusalPaths(err);
      if (blocked.length > 0) {
        return { response: syncResult('dirty-blocked', { paths: blocked }), headChanged: false };
      }
      return { response: syncResult('error', { message: errMessage(err) }), headChanged: false };
    }
    label();
    return { response: syncResult(okStatus), headChanged: true };
  }

  /** M40 j37qjvvh: hand the repository-relative `relPaths` to the origin marker as absolute paths. */
  private labelHeadChange(root: string, relPaths: string[]): void {
    if (!this.markHeadChangeOrigin || relPaths.length === 0) return;
    try {
      this.markHeadChangeOrigin(relPaths.map((p) => path.join(root, p)));
    } catch (err) {
      console.warn('[git] origin labelling before a HEAD change failed:', errMessage(err));
    }
  }

  /** Repository-relative paths differing between two commits (`git diff --name-only`). Never throws (→ `[]`). */
  private async changedPaths(
    root: string,
    from: string,
    to: string,
    extra: string[] = [],
    pathspec?: string,
  ): Promise<string[]> {
    const args = ['diff', '--name-only', '-z', '--no-renames', ...extra, from, to];
    if (pathspec !== undefined) args.push('--', pathspec);
    return this.git(args, root)
      .then((r) => splitNul(r.stdout))
      .catch(() => []);
  }

  /** Tracked files modified or staged against HEAD (repository-relative). Never throws. */
  private async trackedChanges(root: string): Promise<string[]> {
    return this.git(['--no-optional-locks', 'diff', '--name-only', '-z', '--no-renames', 'HEAD'], root)
      .then((r) => splitNul(r.stdout))
      .catch(() => []);
  }

  /** Untracked, not-ignored files (repository-relative — run at the root). Never throws. */
  private async untrackedFiles(root: string): Promise<string[]> {
    return this.git(['ls-files', '--others', '--exclude-standard', '-z'], root)
      .then((r) => splitNul(r.stdout))
      .catch(() => []);
  }

  /**
   * The `releases` root as a repository-relative pathspec; `null` when it lies
   * outside the worktree. 2.2.20: read from this project's registry roots (the
   * subject `releases` is in every type, so the root is always there; absent →
   * `null`).
   */
  private releasesPathspec(root: string): string | null {
    const releasesRoot = this.registryRoots.find((r) => r.kind === 'releases');
    if (!releasesRoot) return null;
    const real = realpathOfNearestAncestor(releasesRoot.dir);
    if (!real) return null;
    const rel = path.relative(root, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel === '' ? '.' : rel.split(path.sep).join('/');
  }

  /**
   * `git merge-tree --write-tree <ours> <theirs>` — the in-memory merge shared
   * by `sync()` and `mergeTree()`. Writes objects to the object database only:
   * no working tree, no index, no HEAD, no ref, no merge in progress.
   * `clean` with the result tree; `conflicts` with the conflicted files (exit
   * 1, the structured `-z` output parsed by `parseMergeTreeConflicts`: each
   * file's kind from the stable conflict types, its stage object SHAs from the
   * conflicted file info — 2.1.98, M28 ng0h4t5o); `error` with git's message
   * otherwise.
   */
  private async trialMerge(
    root: string,
    ours: string,
    theirs: string,
  ): Promise<{ status: 'clean'; tree: string } | { status: 'conflicts'; files: GitConflictFile[] } | { status: 'error'; message: string }> {
    try {
      const { stdout } = await this.git(['merge-tree', '--write-tree', '-z', ours, theirs], root);
      const tree = splitNul(stdout)[0] ?? '';
      if (!tree) return { status: 'error', message: 'git merge-tree returned no tree.' };
      return { status: 'clean', tree };
    } catch (err) {
      const e = err as { code?: unknown; stdout?: string };
      // Exit 1 is a conflict only when stdout opens with the result tree's OID:
      // some git versions (2.39) also exit 1 on an unresolvable revision, with
      // no tree in stdout — that is an error, not a conflict with no paths.
      if (e.code === 1 && typeof e.stdout === 'string') {
        const files = parseMergeTreeConflicts(e.stdout);
        if (files !== null) return { status: 'conflicts', files };
      }
      return { status: 'error', message: errMessage(err) };
    }
  }

  /**
   * 2.1.46: the gate of the shadow layer — a detected
   * repository; the worktree root, or `null`. Lighter than `detect()` (no
   * remote/status probe). Never throws.
   */
  private async shadowLayerRoot(): Promise<string | null> {
    return (await this.probeRepo())?.rootPath ?? null;
  }

  /**
   * `git merge-base <a> <b>` at `root`; `null` ONLY for a genuine "no common
   * ancestor" (git's exit 1). Any other failure (a bad revision, a spawn error
   * such as EAGAIN/EMFILE, a timeout) rejects — the callers tell the two apart.
   */
  private async mergeBaseAt(root: string, a: string, b: string): Promise<string | null> {
    try {
      return (await this.git(['merge-base', a, b], root)).stdout.trim() || null;
    } catch (err) {
      if ((err as { code?: unknown }).code === 1) return null;
      throw err;
    }
  }

  /** `git --version`, read once per process; `null` when it cannot be read (not cached, so a later call retries). */
  private gitVersion(): Promise<string | null> {
    gitVersionOutput ??= pexec('git', ['--version'])
      .then((r) => r.stdout.trim())
      .catch(() => {
        gitVersionOutput = null;
        return null;
      });
    return gitVersionOutput;
  }

  /**
   * 2.1.46 (M28 dadc3w49): the shadow filter's pathspecs, repository-relative —
   * the dirs of the roots whose KIND carries the `release` flag (read from the
   * kind declarations), minus the `releases` roots (`:(exclude)` pathspecs, for
   * a root that encloses one). 2.1.121 (M28 `88mvpxhp`, `m28l13rt`): the roots
   * of EVERY project of the repository (`repoProjectRoots`, this project's own
   * included) — the project's type plays no part, so the code root `sources`
   * (flag `release`) lets a shadow in like any other. A root whose kind
   * declares exclusions (`sources`: `.git`, `.claude4spec`, `node_modules`)
   * gets its own group with its `:(exclude,glob)` pathspecs, because an
   * exclusion applies to the whole command and must not drop the system roots
   * under `.claude4spec` of the other group. Roots outside the worktree are
   * left out; `[]` when none is inside. A shadow touches the release content
   * when ANY group reports a change.
   */
  private shadowPathspecGroups(root: string): string[][] {
    const roots = [...this.registryRoots, ...this.repoProjectRoots()];
    const relOf = (dir: string): string | null => {
      const real = realpathOfNearestAncestor(dir);
      if (!real) return null;
      const rel = path.relative(root, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      return rel === '' ? '.' : rel.split(path.sep).join('/');
    };
    const releasesExcludes = new Set<string>();
    for (const r of roots) {
      if (r.kind !== 'releases') continue;
      const rel = relOf(r.dir);
      if (rel !== null) releasesExcludes.add(`:(exclude)${rel}`);
    }
    const plain = new Set<string>();
    const withExclusions = new Map<string, string[]>();
    for (const r of roots) {
      const declaration = KIND_DECLARATIONS[r.kind];
      if (!declaration?.flags.release) continue;
      const rel = relOf(r.dir);
      if (rel === null) continue;
      const exclusions = (declaration.exclusions ?? []).filter((pattern) => pattern !== GITIGNORE_EXCLUSION_VALUE);
      if (exclusions.length === 0) {
        plain.add(rel);
        continue;
      }
      if (withExclusions.has(rel)) continue;
      const prefix = rel === '.' ? '' : `${rel}/`;
      withExclusions.set(rel, [rel, ...exclusions.map((pattern) => `:(exclude,glob)${prefix}${pattern}`), ...releasesExcludes]);
    }
    const groups: string[][] = [];
    if (plain.size > 0) groups.push([...plain, ...releasesExcludes]);
    groups.push(...withExclusions.values());
    return groups;
  }

  /**
   * 2.1.46 (M28 dadc3w49, endpoint `get-api-git-shadows`): read-only list of
   * the shadows — the local `refs/runs/*` refs (fetched by `fetch()`/`sync()`
   * or created locally) that pass all three filter conditions:
   *   - a common ancestor with HEAD (otherwise skipped, with a log line);
   *   - not an ancestor of HEAD (merge-base === tip — already contained in HEAD);
   *   - `git diff <merge-base> <tip>` touches the release-flag roots, the
   *     `releases` roots excluded (`shadowPathspecGroups`) — 2.1.110: OR the shadow
   *     is a Remote Run shadow whose `task` (2.1.116, M55
   *     `j8svkkoq`) carries an artifact of kind `plan` and whose diff touches
   *     a plan file admitted by the acceptance (`shadowPlanAdmission`, wired
   *     from M56); a missing record or one without a readable `task` does not
   *     let the shadow in.
   * No rejection or hiding beyond that; no `current` field.
   *
   * 2.1.121 (M28 `dadc3w49`, `88mvpxhp`, endpoint `get-api-git-shadows`): ONE
   * list per repository. `repoRoot` is the absolute root of the repository (the
   * `rootPath` of `detect()`), not a project context: the release-flag roots
   * and the plans roots read are those of every workspace project of that
   * repository (`repoProjectRoots`, the plan admission's scope), and the
   * project's type plays no part — the 2.1.116 rule "no `pages` root, no
   * shadow" is gone. Gate: `repoRoot` is the root of the repository this
   * project lies in (compared by realpath), else `null`; omitted — an
   * in-process caller that already stands in its own repository — the
   * repository of this project. No repository lock (a read, like the status
   * read). Never throws. One `for-each-ref
   * --no-merged=<HEAD>` for the namespace (drops the ancestors of HEAD in the
   * same subprocess), then — per remaining ref, at most
   * `SHADOW_SCAN_CONCURRENCY` at a time — one `merge-base` and one
   * `diff --quiet`. A ref whose git command FAILED (as opposed to a genuine
   * "no common ancestor") is left out with a warning naming the failure.
   * 2.1.68: a superseded entry carries `supersededBy` (`shadowSupersession`,
   * computed over the listed shadows); the filter itself is unchanged — a
   * superseded shadow stays on the list.
   *
   * `precomputedStatus` (as in `showFile`): an already-taken `probeRepo()` /
   * `detect()` of this repository; with it the list does not probe the
   * repository again (`list_runs` probes once per call). `repoRoot`, when
   * also given, is still compared with its `rootPath`.
   */
  async listShadows(repoRoot?: string, precomputedStatus?: GitRepoRoot): Promise<GitShadow[] | null> {
    const root = precomputedStatus ? precomputedStatus.rootPath : await this.shadowLayerRoot();
    if (!root) return null;
    if (repoRoot !== undefined && !sameRealDir(repoRoot, root)) return null;
    const headSha = await this.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], root)
      .then((r) => r.stdout.trim())
      .catch(() => '');
    if (!headSha) return []; // unborn HEAD — no ref can share an ancestor with it
    const listed = await this.filteredShadowsAt(root, headSha);
    const superseded = await this.shadowSupersession(root, listed);
    return listed.map((s) => {
      const supersededBy = superseded.get(s.id);
      return supersededBy ? { ...s, supersededBy } : s;
    });
  }

  /**
   * The shadows that pass the three conditions of the list filter (see
   * `listShadows()`), against an already-read HEAD — without the supersession
   * field. Never throws.
   */
  private async filteredShadowsAt(root: string, headSha: string): Promise<GitShadow[]> {
    const pathspecGroups = this.shadowPathspecGroups(root);
    const refs = await this.shadowRefs(root, SHADOW_REF_PREFIX, headSha);
    if (refs.length === 0) return [];
    const kept = await mapBounded(refs, SHADOW_SCAN_CONCURRENCY, async (shadow): Promise<GitShadow | null> => {
      let base: string | null;
      try {
        base = await this.mergeBaseAt(root, headSha, shadow.tipSha);
      } catch (err) {
        console.warn(`[git] shadow ${shadow.id}: merge-base failed — not listed:`, errMessage(err));
        return null;
      }
      if (!base) {
        console.warn(`[git] shadow ${shadow.id} has no common ancestor with HEAD — not listed`);
        return null;
      }
      for (const pathspecs of pathspecGroups) {
        if (await this.diffTouches(root, base, shadow.tipSha, pathspecs, shadow.id)) return shadow;
      }
      // 2.1.110 (M28 dadc3w49): a shadow that changes no release content is still listed when it is a
      // Remote Run shadow carrying plan files of a plans root of a project of the repository
      // (2.1.121, M28 `88mvpxhp`: of any project of the repository, not of this one alone).
      return (await this.shadowAdmittedByPlans(root, { ...shadow, baseSha: base })) ? shadow : null;
    });
    return kept.filter((s): s is GitShadow => s !== null);
  }

  /**
   * 2.1.110 (M28 `dadc3w49`): the plan admission of a shadow that changes no
   * release content (`setShadowPlanAdmission`). Any failure → `false`, with a
   * warning. Never throws.
   */
  private async shadowAdmittedByPlans(root: string, shadow: GitShadow & { baseSha: string }): Promise<boolean> {
    try {
      return await this.shadowPlanAdmission({ id: shadow.id, tipSha: shadow.tipSha, baseSha: shadow.baseSha }, root);
    } catch (err) {
      console.warn(`[git] shadow ${shadow.id}: the plan admission failed — not listed by its plans:`, errMessage(err));
      return false;
    }
  }

  /**
   * 2.1.68 (M28 dadc3w49, dto `git-shadows-response`): supersession among
   * `shadows`, from the commit graph only (no Runs, parents or records). A
   * shadow A is superseded when another shadow B of `shadows` has A's tip as
   * an ancestor of its own tip; its `supersededBy` = the ids of the TERMINAL
   * shadows — those whose tips descend from A's tip and which are not
   * superseded themselves (a chain grandparent → parent → child gives both
   * grandparent and parent `[child]`; two children of one parent give the
   * parent two ids), in `shadows` order. The map holds only superseded ids.
   * Never throws.
   *
   * Cost (review rev-0001): about n+1 git calls for n distinct tips, not one
   * ancestor check per ordered pair. One `git merge-base --independent <tips…>`
   * names the terminal tips (those no other tip descends from — exactly the
   * not-superseded ones); then, per NON-terminal tip, at most
   * `SHADOW_SCAN_CONCURRENCY` at once, one `git for-each-ref --contains <tip>`
   * over the shadow namespace gives the tips that descend from it, of which the
   * terminal ones are its `supersededBy`. A failed `--independent` → no
   * supersession at all, a failed `--contains` → that shadow not superseded;
   * each with a warning (as a failed ancestor check counts as "not an
   * ancestor").
   *
   * 2.1.69 (M28 dadc3w49): B supersedes A only when B's tip DIFFERS from A's
   * tip — two shadows with the same tip do not supersede each other and both
   * may be terminal. Tips are deduplicated before the graph is asked, and a
   * tip never counts as its own descendant. The list always computes the
   * relation, for every entry.
   */
  private async shadowSupersession(root: string, shadows: readonly GitShadow[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    const tips = [...new Set(shadows.map((s) => s.tipSha))];
    if (tips.length < 2) return result;
    let terminal: Set<string>;
    try {
      const { stdout } = await this.git(['merge-base', '--independent', ...tips], root);
      terminal = new Set(stdout.split('\n').map((l) => l.trim()).filter(Boolean));
    } catch (err) {
      console.warn('[git] shadow supersession: merge-base --independent failed — no shadow marked superseded:', errMessage(err));
      return result;
    }
    const inner = tips.filter((t) => !terminal.has(t));
    if (inner.length === 0) return result;
    const above = await mapBounded(inner, SHADOW_SCAN_CONCURRENCY, (tip) => this.terminalTipsContaining(root, tip, terminal));
    /** non-terminal tip → the terminal tips that descend from it. */
    const terminalsAbove = new Map(inner.map((tip, i) => [tip, above[i]!] as const));
    for (const shadow of shadows) {
      const over = terminalsAbove.get(shadow.tipSha);
      if (!over || over.size === 0) continue;
      const ids = shadows.filter((o) => over.has(o.tipSha)).map((o) => o.id);
      if (ids.length > 0) result.set(shadow.id, ids);
    }
    return result;
  }

  /**
   * The tips of `terminal` that descend strictly from `tip`: one
   * `git for-each-ref --contains <tip>` over the shadow namespace (every listed
   * shadow is a ref there), kept to the terminal tips. A failure → empty, with
   * a warning. Never throws.
   */
  private async terminalTipsContaining(root: string, tip: string, terminal: ReadonlySet<string>): Promise<Set<string>> {
    try {
      // The prefix, not SHADOW_REF_PATTERN: for-each-ref matches a glob with
      // WM_PATHNAME, so `refs/runs/*` never reaches the nested
      // `refs/runs/<id>/work` — a trailing-slash prefix matches every ref below.
      const { stdout } = await this.git(['for-each-ref', '--format=%(objectname)', `--contains=${tip}`, SHADOW_REF_PREFIX], root);
      return new Set(stdout.split('\n').map((l) => l.trim()).filter((sha) => sha !== tip && terminal.has(sha)));
    } catch (err) {
      console.warn(`[git] shadow supersession: for-each-ref --contains ${tip} failed — treated as not superseded:`, errMessage(err));
      return new Set();
    }
  }

  /**
   * The commit-pointing refs `for-each-ref` matches with `pattern` (the whole
   * namespace, or one `refs/runs/<id>` and the refs below it), in refname
   * order; with `noMergedInto`, only those whose tip is NOT reachable from it.
   * Never throws (a failure → `[]`, with a warning).
   */
  private async shadowRefs(root: string, pattern: string, noMergedInto?: string): Promise<GitShadow[]> {
    const format = '%(objecttype)%00%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(subject)';
    const args = ['for-each-ref', `--format=${format}`, ...(noMergedInto ? [`--no-merged=${noMergedInto}`] : []), pattern];
    const stdout = await this.git(args, root)
      .then((r) => r.stdout)
      .catch((err) => {
        console.warn('[git] shadow ref listing failed:', errMessage(err));
        return '';
      });
    const shadows: GitShadow[] = [];
    for (const line of stdout.split('\n')) {
      const [type, refname, tipSha, tipCommittedAt, tipSubject] = line.split('\0');
      if (type !== 'commit' || !refname?.startsWith(SHADOW_REF_PREFIX) || !tipSha) continue;
      shadows.push({
        id: refname.slice(SHADOW_REF_PREFIX.length),
        tipSha,
        tipCommittedAt: tipCommittedAt ?? '',
        tipSubject: tipSubject ?? '',
      });
    }
    return shadows;
  }

  /**
   * Does `git diff <from> <to> -- <pathspecs>` report any change? A failed
   * command (anything but exit 0/1) → `false`, with a warning that names the
   * shadow and the failure — never mistaken for "no change" silently.
   */
  private async diffTouches(root: string, from: string, to: string, pathspecs: string[], id: string): Promise<boolean> {
    try {
      await this.git(['diff', '--quiet', '--no-ext-diff', from, to, '--', ...pathspecs], root);
      return false; // exit 0 — no difference
    } catch (err) {
      if ((err as { code?: unknown }).code === 1) return true; // exit 1 — differences
      console.warn(`[git] shadow ${id}: diff failed — not listed:`, errMessage(err));
      return false;
    }
  }

  /**
   * 2.1.46 (M28 eu1rffp6): resolve one shadow by id (the ref name without the
   * `refs/runs/` prefix). `baseSha` = merge-base(HEAD, tip), `masterAhead` =
   * commits in `base..HEAD`, `headSha` = the HEAD commit both were computed on
   * (HEAD is read once, so the three answers belong to the same HEAD even if it
   * moves meanwhile). `null` when the ref does not exist, has no common
   * ancestor with HEAD or is already an ancestor of HEAD; also no
   * repository / an unborn HEAD. Read-only, no lock, never throws. The id names
   * a ref EXACTLY: it is never interpolated into a revision expression, so
   * `run-1/spec~1`, `run-1/spec@{1}` or `run-1/spec^` (no ref has such a name)
   * resolve to `null`, never to a commit that is not a shadow's tip. A git
   * failure → `null` with a warning. `precomputedStatus`: an already-taken
   * `probeRepo()` (a caller that goes on reading the repository does not probe
   * twice).
   *
   * 2.1.69 (M28 ng0h4t5o): `supersededBy` on a superseded shadow — only when
   * the caller asks for it (`opts.supersession: true`). The default answer
   * carries no `supersededBy` and pays for no list scan; the opt-in path
   * computes it against the list without a new git-contract method: one
   * `merge-base --independent` plus one `for-each-ref --contains` per
   * non-terminal shadow (`shadowSupersession`).
   *
   * 2.1.97 (M56 `r1eeccsx`, dto `shadow-diff-response`): with
   * `opts.rejectSet: true` (which implies the supersession) a shadow WITHOUT
   * `supersededBy` also carries `rejectSet` — the (id, tipSha) pairs of the
   * shadows that would vanish with it on a rejection: itself first, then every
   * shadow of the same set (the list, plus this shadow) whose `supersededBy`
   * consists of this id alone, in list order. `supersededBy` holds the ENDS of
   * the chain, so ancestors on every level qualify; an ancestor with another
   * end (two children, or two shadows with the same tip) and an ancestor not
   * on the list (filtered by HEAD or the release-root filter) stay out. A
   * superseded shadow never carries `rejectSet`. No extra git call: it is read
   * off the same supersession map.
   */
  async resolveShadow(
    id: string,
    precomputedStatus?: GitRepoRoot,
    opts: { supersession?: boolean; rejectSet?: boolean } = {},
  ): Promise<{
    id: string;
    tipSha: string;
    baseSha: string;
    masterAhead: number;
    headSha: string;
    supersededBy?: string[];
    rejectSet?: Array<{ id: string; tipSha: string }>;
  } | null> {
    const root = precomputedStatus ? precomputedStatus.rootPath : await this.shadowLayerRoot();
    if (!root) return null;
    const [refs, headSha] = await Promise.all([
      this.shadowRefs(root, `${SHADOW_REF_PREFIX}${id}`),
      this.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], root)
        .then((r) => r.stdout.trim())
        .catch(() => ''),
    ]);
    const tipSha = refs.find((s) => s.id === id)?.tipSha;
    if (!tipSha || !headSha) return null;
    let baseSha: string | null;
    try {
      baseSha = await this.mergeBaseAt(root, headSha, tipSha);
    } catch (err) {
      console.warn(`[git] resolveShadow ${id}: merge-base failed:`, errMessage(err));
      return null;
    }
    if (!baseSha || baseSha === tipSha) return null;
    const masterAhead = await this.git(['rev-list', '--count', `${baseSha}..${headSha}`], root)
      .then((r) => Number(r.stdout.trim()))
      .catch(() => NaN);
    if (!Number.isFinite(masterAhead)) return null;
    if (!opts.supersession && !opts.rejectSet) return { id, tipSha, baseSha, masterAhead, headSha };
    // 2.1.68 (M28 dadc3w49 / ng0h4t5o): supersession against the shadows of
    // the list (the same filter, the same HEAD); this shadow joins the set
    // when the list leaves it out — it can then only be superseded, never
    // supersede a listed one in its own answer.
    const listed = await this.filteredShadowsAt(root, headSha);
    const self: GitShadow = refs.find((s) => s.id === id)!;
    const set = listed.some((s) => s.id === id) ? listed : [...listed, self];
    const superseded = await this.shadowSupersession(root, set);
    const supersededBy = superseded.get(id);
    if (supersededBy) return { id, tipSha, baseSha, masterAhead, headSha, supersededBy };
    if (!opts.rejectSet) return { id, tipSha, baseSha, masterAhead, headSha };
    const rejectSet = [
      { id, tipSha },
      ...set
        .filter((s) => s.id !== id && superseded.get(s.id)?.length === 1 && superseded.get(s.id)![0] === id)
        .map((s) => ({ id: s.id, tipSha: s.tipSha })),
    ];
    return { id, tipSha, baseSha, masterAhead, headSha, rejectSet };
  }

  /**
   * 2.1.68 (M55 `fdu51xri`): the tip sha of the LOCAL shadow ref
   * `refs/runs/<id>` — whatever HEAD is, also when the shadow is already
   * accepted (its tip an ancestor of HEAD), which `resolveShadow` reports as
   * `null`. The id names the ref exactly (`--verify`, `^{commit}`), never a
   * revision expression. `null` when there is no such ref, git is off or no
   * repository is detected. Read-only, no lock, never throws.
   */
  async shadowTip(id: string, precomputedStatus?: GitRepoRoot): Promise<string | null> {
    const root = precomputedStatus ? precomputedStatus.rootPath : await this.shadowLayerRoot();
    if (!root || id.length === 0 || /[\s~^:?*[\\]|@\{|\.\./.test(id)) return null;
    return this.git(['rev-parse', '--verify', '--quiet', `${SHADOW_REF_PREFIX}${id}^{commit}`], root)
      .then((r) => r.stdout.trim() || null)
      .catch(() => null);
  }

  /**
   * 2.1.46 (M17 nemiv2qh): the commits of `from..to` (`git log`, newest first) —
   * sha, subject and body (the body trimmed; `''` when the message has none).
   * Read-only, no lock, never throws: `null` when git is off, no repository is
   * detected or `git log` fails. `precomputedStatus` as in `resolveShadow`.
   */
  async listCommits(
    from: string,
    to: string,
    precomputedStatus?: GitRepoRoot,
  ): Promise<Array<{ sha: string; subject: string; body: string }> | null> {
    const root = precomputedStatus ? precomputedStatus.rootPath : await this.shadowLayerRoot();
    if (!root) return null;
    try {
      // NUL between the fields, RS (0x1e) after each commit — neither occurs in a commit message.
      const { stdout } = await this.git(['log', '--format=%H%x00%s%x00%b%x1e', `${from}..${to}`], root);
      const commits: Array<{ sha: string; subject: string; body: string }> = [];
      for (const record of stdout.split('\x1e')) {
        const [sha, subject, body] = record.replace(/^\n+/, '').split('\0');
        if (sha) commits.push({ sha, subject: subject ?? '', body: (body ?? '').trim() });
      }
      return commits;
    } catch (err) {
      console.warn('[git] listCommits failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 2.1.68 (M17 `nemiv2qh`): the newest commit in the history of `tip`
   * (`git log <tip>`, `tip` included) whose SUBJECT starts with `prefix` —
   * e.g. a Run's own commit `run <runId>: <outcome>`, which stays in the
   * history of its continuation's shadow after the Run's ref is gone. The
   * prefix is matched literally (never as a pattern). Read-only, no lock,
   * never throws: `null` when there is no such commit or git fails.
   */
  async commitBySubjectPrefix(tip: string, prefix: string, precomputedStatus: GitRepoRoot): Promise<string | null> {
    const root = precomputedStatus.rootPath;
    if (!root || prefix.length === 0) return null;
    try {
      // `-F --grep` narrows git's walk literally; the subject check below is the exact rule.
      const { stdout } = await this.git(['log', '--format=%H%x00%s', '-F', `--grep=${prefix}`, tip], root);
      for (const line of stdout.split('\n')) {
        const [sha, subject] = line.split('\0');
        if (sha && subject !== undefined && subject.startsWith(prefix)) return sha;
      }
      return null;
    } catch (err) {
      console.warn('[git] commitBySubjectPrefix failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 2.1.68 (M17 `nemiv2qh`): the object id of the tree entry at the ABSOLUTE
   * `absPath` in `commit` (`git rev-parse <commit>:<rel>`) — for a directory
   * its tree SHA, so two commits hold an identical directory exactly when the
   * ids are equal. `null` when the path is absent there, lies outside the
   * repository, or git fails. Read-only, no lock, never throws.
   */
  async treeEntrySha(commit: string, absPath: string, precomputedStatus: GitRepoRoot): Promise<string | null> {
    const root = precomputedStatus.rootPath;
    if (!root) return null;
    const rel = path.relative(root, absPath);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    try {
      const { stdout } = await this.git(['rev-parse', '--verify', '--quiet', `${commit}:${rel.split(path.sep).join('/')}`], root);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * 2.1.46 (M28 eu1rffp6, tech-stack row Git): trial merge —
   * `git merge-tree --write-tree <ours> <theirs>`. Touches neither the working
   * tree, HEAD, the index nor any ref; writes objects only (ordinary `gc`
   * reclaims them). `unsupported` follows from reading git's version (< 2.38,
   * `supportsTrialMerge`), not from a failing command; another failure (also an
   * unreadable version) → `error`. `null` when git is off or no repository.
   * No lock, never throws. `precomputedStatus` as in `resolveShadow`.
   */
  async mergeTree(ours: string, theirs: string, precomputedStatus?: GitRepoRoot): Promise<GitMergeTreeResult | null> {
    const root = precomputedStatus ? precomputedStatus.rootPath : await this.shadowLayerRoot();
    if (!root) return null;
    const version = await this.gitVersion();
    if (version === null) return { status: 'error' };
    if (!supportsTrialMerge(version)) return { status: 'unsupported' };
    const merged = await this.trialMerge(root, ours, theirs);
    if (merged.status === 'error') {
      console.warn('[git] mergeTree failed:', merged.message);
      return { status: 'error' };
    }
    return merged;
  }

  // --- 2.1.89 (M28 dj6r1sam / 43k2laa1): history reads --------------------
  //
  // No gate but a detected repository
  // (`probeRoot()` over the page roots and the `sources` root). No repository
  // lock, and `--no-optional-locks` on every command, so none of them touches
  // the index, the working tree, HEAD or a ref. No repository → `null`; an
  // unknown ref or SHA → `ref-not-found`. Never throw — a failing command
  // reads as `null`. Paths are relative to the worktree root.
  // ASSUMPTION:dev-0897 — paths relative to rootPath; showCommit/diffText
  // budgets in characters; blame lines 1-based inclusive; a rename keeps its new path.

  /** `ref` resolves to a commit in `root`. */
  private async refExists(root: string, ref: string): Promise<boolean> {
    if (ref.startsWith('-')) return false;
    return this.history(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], root)
      .then(() => true)
      .catch(() => false);
  }

  /** The first side of a range (`a..b`, `a...b`) or a single ref that does not resolve; `null` when all do. */
  private async missingRef(root: string, refs: string[]): Promise<GitRefNotFound | null> {
    for (const ref of refs) {
      if (!(await this.refExists(root, ref))) return { status: 'ref-not-found', ref };
    }
    return null;
  }

  /** A read-only git command: no optional locks, raw UTF-8 paths. */
  private history(args: string[], root: string): Promise<{ stdout: string; stderr: string }> {
    return pexec('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  /** `path` exists at `ref` (blob or tree). */
  private async pathAtRef(root: string, ref: string, relPath: string): Promise<boolean> {
    return this.history(['cat-file', '-e', `${ref}:${relPath}`], root)
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Commits from the newest; `range` `null` = the history of HEAD, `path`
   * `null` = the whole repository. `hasMore` — older commits exist past `limit`.
   * 2.1.158 (M28 `bd8ffw6w`, code-snippet `git-service-contract`): with
   * `repoRoot` the history of that repository, behind the GIT page's gate (the
   * shadow list's) — `null` outside it; omitted, the project's repository.
   */
  async log(range: string | null, relPath: string | null, limit: number, repoRoot?: string): Promise<GitLogResult | null> {
    const root = repoRoot !== undefined ? await this.gitPageRoot(repoRoot) : await this.probeRoot();
    if (!root) return null;
    try {
      if (range !== null) {
        const sides = range.split(/\.{2,3}/).filter((r) => r.length > 0);
        const missing = await this.missingRef(root, sides.length > 0 ? sides : [range]);
        if (missing) return missing;
      } else if (!(await this.refExists(root, 'HEAD'))) {
        return { status: 'ok', commits: [], hasMore: false }; // unborn branch — no history yet
      }
      const n = Math.max(0, Math.floor(limit));
      const { stdout } = await this.history(
        [
          'log',
          `--format=%H%x1f%an%x1f%aI%x1f%s%x1e`,
          `--max-count=${n + 1}`,
          ...(range !== null ? ['--end-of-options', range] : []),
          '--',
          ...(relPath !== null ? [relPath] : []),
        ],
        root,
      );
      const commits = parseCommitRecords(stdout);
      return { status: 'ok', commits: commits.slice(0, n), hasMore: commits.length > n };
    } catch (err) {
      console.warn('[git] log failed:', errMessage(err));
      return null;
    }
  }

  /** A commit's metadata and its text diff, cut to `budget` characters. */
  async showCommit(sha: string, budget: number): Promise<GitShowCommitResult | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      const missing = await this.missingRef(root, [sha]);
      if (missing) return missing;
      const { stdout: meta } = await this.history(
        ['show', '-s', '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%P%x1f%b', '--end-of-options', sha],
        root,
      );
      const [full = '', authorName = '', authoredAt = '', subject = '', parents = '', ...bodyParts] = meta.split('\x1f');
      const parentShas = parents.trim() ? parents.trim().split(/\s+/) : [];
      // A merge commit is read against its first parent, for the file list and
      // the diff alike: `diff-tree -r` lists no files for a merge while `show
      // --patch` prints the combined diff, so the two would disagree.
      const { stdout: names } =
        parentShas.length > 1
          ? await this.history(['diff', '-M', '--name-status', parentShas[0]!, full.trim()], root)
          : await this.history(
              ['diff-tree', '--no-commit-id', '-r', '-M', '--root', '--name-status', '--end-of-options', sha],
              root,
            );
      const { stdout: patch } =
        parentShas.length > 1
          ? await this.history(['diff', '-M', parentShas[0]!, full.trim()], root)
          : await this.history(['show', '--format=', '--patch', '-M', '--end-of-options', sha], root);
      const cut = cutToBudget(patch.replace(/^\n+/, ''), budget);
      return {
        status: 'ok',
        commit: {
          sha: full.trim(),
          authorName,
          authoredAt,
          subject,
          body: bodyParts.join('\x1f').replace(/\n+$/, ''),
          parents: parentShas,
        },
        files: parseHistoryNameStatus(names),
        diff: cut.text,
        truncated: cut.truncated,
      };
    } catch (err) {
      console.warn('[git] showCommit failed:', errMessage(err));
      return null;
    }
  }

  /** Author and commit of every line of `lines` (1-based, inclusive) of `path` at `ref`. */
  async blame(relPath: string, ref: string, lines: { from: number; to: number }): Promise<GitBlameResult | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      const missing = await this.missingRef(root, [ref]);
      if (missing) return missing;
      if (!(await this.pathAtRef(root, ref, relPath))) return { status: 'path-not-found' };
      // The range is checked here, so a bad range never reads as `null` (the
      // value reserved for "no repository"): a range with no line in the file
      // (empty, before line 1, starting past the end) has no lines; an end
      // past the last line is cut by git itself.
      const from = Number.isFinite(lines.from) ? Math.max(1, Math.ceil(lines.from)) : NaN;
      const to = Number.isFinite(lines.to) ? Math.floor(lines.to) : NaN;
      if (Number.isNaN(from) || Number.isNaN(to) || to < from) return { status: 'ok', lines: [] };
      const out = await this.history(['blame', '--porcelain', '-L', `${from},${to}`, ref, '--', relPath], root).catch(
        (err: unknown) => {
          if (/has only \d+ lines?/.test(String((err as { stderr?: unknown }).stderr ?? ''))) return null;
          throw err;
        },
      );
      if (out === null) return { status: 'ok', lines: [] };
      return { status: 'ok', lines: parseBlamePorcelain(out.stdout) };
    } catch (err) {
      console.warn('[git] blame failed:', errMessage(err));
      return null;
    }
  }

  /**
   * Text diff of two refs, optionally limited to `path`, cut to `budget` characters.
   * 2.2.38 (M28 `43k2laa1`, code-snippet `git-service-contract`): `to` `null`
   * = the working tree — the tracked files from `git diff <from>` (no
   * `--cached`: committed and uncommitted work against `from`), plus the
   * untracked files git does not ignore (`ls-files --others
   * --exclude-standard`) as `A`, each with its whole content as a `new file`
   * patch; the two parts are cut to the budget together. No `add -N`, no
   * write to the index or HEAD: every command goes through `history()`.
   */
  async diffText(from: string, to: string | null, relPath: string | null, budget: number): Promise<GitDiffTextResult | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      const missing = await this.missingRef(root, to === null ? [from] : [from, to]);
      if (missing) return missing;
      const scope = ['--', ...(relPath !== null ? [relPath] : [])];
      const sides = to === null ? [from] : [from, to];
      const { stdout: names } = await this.history(['diff', '-M', '--name-status', ...sides, ...scope], root);
      const { stdout: patch } = await this.history(['diff', '-M', ...sides, ...scope], root);
      const files = parseHistoryNameStatus(names);
      let text = patch;
      let skipped = false;
      if (to === null) {
        const max = Math.max(0, Math.floor(budget));
        const { stdout: others } = await this.history(['ls-files', '-z', '--others', '--exclude-standard', ...scope], root);
        for (const file of others.split('\0').filter((f) => f.length > 0)) {
          // An entry ending in `/` is an untracked nested repository (a
          // directory, not a file): left out on purpose, never given to
          // `--no-index`.
          if (file.endsWith('/')) continue;
          // The list stays complete; the patches stop once the budget is
          // spent — everything past it would be cut anyway.
          files.push({ path: file, status: 'A' });
          if (text.length >= max) {
            skipped = true;
            continue;
          }
          if (text.length > 0 && !text.endsWith('\n')) text += '\n';
          text += await this.untrackedPatch(root, file);
        }
      }
      const cut = cutToBudget(text, budget);
      return { status: 'ok', files, diff: cut.text, truncated: cut.truncated || skipped };
    } catch (err) {
      console.warn('[git] diffText failed:', errMessage(err));
      return null;
    }
  }

  /**
   * The `new file` patch of an untracked file — `git diff --no-index` against
   * `/dev/null`, whose exit code 1 means "differs", not a failure. A file
   * whose patch cannot be built (too large, unreadable, …) gets a one-line
   * marker instead, so one stray file never hides the rest of the diff.
   */
  private async untrackedPatch(root: string, relPath: string): Promise<string> {
    try {
      const { stdout } = await this.history(['diff', '--no-index', '--', '/dev/null', relPath], root);
      return stdout;
    } catch (err) {
      const e = err as { code?: unknown; stdout?: unknown };
      if (e.code === 1 && typeof e.stdout === 'string') return e.stdout;
      console.warn('[git] untracked patch failed:', relPath, errMessage(err));
      return `# new file ${relPath}: patch unavailable\n`;
    }
  }

  /** The content of `path` at `ref`, cut to `limit` bytes. */
  async readFileAtRef(ref: string, relPath: string, limit: number): Promise<GitFileAtRefResult | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      const missing = await this.missingRef(root, [ref]);
      if (missing) return missing;
      const type = await this.history(['cat-file', '-t', `${ref}:${relPath}`], root)
        .then((r) => r.stdout.trim())
        .catch(() => null);
      if (type !== 'blob') return { status: 'path-not-found' };
      // The blob's size first, then only the bytes needed: the `limit` and the
      // 8000-byte binary probe — a large blob never costs its full size.
      const size = Number((await this.history(['cat-file', '-s', `${ref}:${relPath}`], root)).stdout.trim());
      const max = Math.max(0, Math.floor(limit));
      const buf = await readHead(['--no-optional-locks', 'cat-file', 'blob', `${ref}:${relPath}`], root, Math.max(max, 8000));
      if (buf.subarray(0, 8000).includes(0)) return { status: 'binary' };
      const truncated = size > max;
      let slice = buf.length > max ? buf.subarray(0, max) : buf;
      // Do not split a UTF-8 sequence at the cut.
      if (truncated) {
        let end = slice.length;
        let back = 0;
        while (end - back - 1 >= 0 && back < 4 && (slice[end - back - 1]! & 0xc0) === 0x80) back += 1;
        const lead = slice[end - back - 1];
        if (lead !== undefined && lead >= 0xc0) {
          const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
          if (back + 1 < need) slice = slice.subarray(0, end - back - 1);
        }
      }
      // Bytes that are not UTF-8 are binary too, as in the working-tree reads.
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(slice);
      } catch {
        return { status: 'binary' };
      }
      return { status: 'ok', content: slice.toString('utf8'), truncated };
    } catch (err) {
      console.warn('[git] readFileAtRef failed:', errMessage(err));
      return null;
    }
  }

  /**
   * 2.1.106 (`get_code_file` hash) — sha256 (hex) of the whole blob of `path`
   * at `ref`, streamed from `git cat-file` (no lock, nothing written, never
   * held in memory at once). `null` when there is no repository or the read
   * fails, as the other history reads.
   */
  async hashFileAtRef(ref: string, relPath: string): Promise<string | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      return await hashOutput(['--no-optional-locks', 'cat-file', 'blob', `${ref}:${relPath}`], root);
    } catch (err) {
      console.warn('[git] hashFileAtRef failed:', errMessage(err));
      return null;
    }
  }

  /** Local and remote branches, tags and HEAD. */
  async listRefs(): Promise<GitRefs | null> {
    const root = await this.probeRoot();
    if (!root) return null;
    try {
      const { stdout } = await this.history(
        ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'],
        root,
      );
      const localBranches: string[] = [];
      const remoteBranches: string[] = [];
      const tags: string[] = [];
      for (const ref of stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
        if (ref.startsWith('refs/heads/')) localBranches.push(ref.slice('refs/heads/'.length));
        else if (ref.startsWith('refs/tags/')) tags.push(ref.slice('refs/tags/'.length));
        else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
          remoteBranches.push(ref.slice('refs/remotes/'.length));
        }
      }
      const sha = await this.history(['rev-parse', '--verify', '--quiet', 'HEAD'], root)
        .then((r) => r.stdout.trim() || null)
        .catch(() => null);
      const branch = sha ? await this.currentBranch(root) : null;
      return { head: { branch, sha }, localBranches, remoteBranches, tags };
    } catch (err) {
      console.warn('[git] listRefs failed:', errMessage(err));
      return null;
    }
  }
}

/** 2.1.89: `%H%x1f%an%x1f%aI%x1f%s%x1e` records of `git log`. */
function parseCommitRecords(stdout: string): GitCommitSummary[] {
  const commits: GitCommitSummary[] = [];
  for (const record of stdout.split('\x1e')) {
    const trimmed = record.replace(/^\n+/, '');
    if (!trimmed) continue;
    const [sha = '', authorName = '', authoredAt = '', subject = ''] = trimmed.split('\x1f');
    if (sha) commits.push({ sha, authorName, authoredAt, subject: subject.replace(/\n+$/, '') });
  }
  return commits;
}

/** 2.1.89: `--name-status` lines as repository-relative `{ path, status }` (a rename keeps its new path, `R`). */
function parseHistoryNameStatus(stdout: string): GitHistoryFile[] {
  const files: GitHistoryFile[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const letter = parts[0]?.[0];
    if (letter === 'R') {
      if (parts[2]) files.push({ path: parts[2], status: 'R' });
    } else if (letter === 'C') {
      if (parts[2]) files.push({ path: parts[2], status: 'A' });
    } else if (letter === 'A' || letter === 'M' || letter === 'D') {
      if (parts[1]) files.push({ path: parts[1], status: letter });
    } else if (parts[1]) {
      files.push({ path: parts[1], status: 'M' });
    }
  }
  return files;
}

/** 2.1.89: `text` cut to `budget` characters. */
function cutToBudget(text: string, budget: number): { text: string; truncated: boolean } {
  const max = Math.max(0, Math.floor(budget));
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}

/** 2.1.89: `git blame --porcelain` → one entry per line, in line order. */
function parseBlamePorcelain(
  stdout: string,
): Array<{ line: number; sha: string; authorName: string; authoredAt: string; text: string }> {
  const meta = new Map<string, { authorName: string; authorTime: number; authorTz: string }>();
  const out: Array<{ line: number; sha: string; authorName: string; authoredAt: string; text: string }> = [];
  const rows = stdout.split('\n');
  let i = 0;
  while (i < rows.length) {
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/.exec(rows[i] ?? '');
    if (!header) {
      i += 1;
      continue;
    }
    const sha = header[1]!;
    const line = Number(header[2]);
    const m = meta.get(sha) ?? { authorName: '', authorTime: 0, authorTz: '+0000' };
    i += 1;
    while (i < rows.length && !(rows[i] ?? '').startsWith('\t')) {
      const row = rows[i]!;
      if (row.startsWith('author ')) m.authorName = row.slice('author '.length);
      else if (row.startsWith('author-time ')) m.authorTime = Number(row.slice('author-time '.length));
      else if (row.startsWith('author-tz ')) m.authorTz = row.slice('author-tz '.length);
      i += 1;
    }
    meta.set(sha, m);
    const text = (rows[i] ?? '').slice(1);
    i += 1;
    out.push({ line, sha, authorName: m.authorName, authoredAt: new Date(m.authorTime * 1000).toISOString(), text });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** 2.1.10: a `GitSyncResponse` with every field present (`null` unless given). */
function syncResult(
  status: GitSyncResponse['status'],
  extra: Partial<Omit<GitSyncResponse, 'status'>> = {},
): GitSyncResponse {
  return { status, paths: null, reason: null, message: null, ...extra };
}

/** 2.1.52: the shadow's paths (repository-relative) by what the shadow did to them — the `merge-abort-failed` prompt. */
interface ShadowPathsByChange {
  added: string[];
  modified: string[];
  deleted: string[];
}

/** `heading:` and one `- path` line per path; nothing when there are none. */
function shadowPathLines(heading: string, paths: readonly string[] | undefined): string[] {
  return paths && paths.length > 0 ? [`${heading}:`, ...paths.map((p) => `  - ${p}`)] : [];
}

/** A full object id (SHA-1 or SHA-256). */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * 2.1.98: one `<mode> <object> <stage>\t<path>` entry — the conflicted file
 * info of `merge-tree -z` and the unmerged entries of `ls-files -u -z` —
 * folded into `versions` by stage (1 base, 2 ours, 3 theirs). `false` when
 * the entry is not of that shape.
 */
function addStageEntry(byPath: Map<string, GitConflictVersions>, entry: string): boolean {
  const m = /^[0-7]+ ([0-9a-f]+) ([123])\t(.+)$/s.exec(entry);
  if (!m) return false;
  const [, sha, stage, filePath] = m as unknown as [string, string, '1' | '2' | '3', string];
  const versions = byPath.get(filePath) ?? {};
  versions[stage === '1' ? 'base' : stage === '2' ? 'ours' : 'theirs'] = sha;
  byPath.set(filePath, versions);
  return true;
}

/**
 * 2.1.98 (M28 ng0h4t5o): the kind of one conflict type of `merge-tree`'s
 * informational messages — the stable `CONFLICT (<type>)` strings, never the
 * message text. Non-conflict types (`Auto-merging`, …) → `null`.
 */
function conflictTypeKind(type: string): GitConflictKind | null {
  if (!type.startsWith('CONFLICT')) return null;
  if (type === 'CONFLICT (contents)') return 'content';
  if (type === 'CONFLICT (binary)') return 'binary';
  if (type === 'CONFLICT (modify/delete)') return 'modify-delete';
  if (/rename/.test(type)) return 'rename';
  return 'other';
}

/**
 * 2.1.98 (M28 ng0h4t5o): a file's kind from its conflicts, in order. `content`
 * when a content conflict (add/add included — git reports both as
 * `CONFLICT (contents)`) is among them, otherwise the first one's kind; none
 * recognised → `other`.
 * ASSUMPTION:dev-0905 — git reports a binary file's failed merge as
 * `CONFLICT (binary)` followed by `CONFLICT (contents)` for the same file; the
 * pair is one binary conflict, so `binary` wins over the `content` it carries.
 */
function conflictFileKind(kinds: readonly GitConflictKind[]): GitConflictKind {
  if (kinds.includes('binary')) return 'binary';
  if (kinds.includes('content')) return 'content';
  return kinds[0] ?? 'other';
}

/**
 * 2.1.98 (M28 ng0h4t5o): the conflicted files of `git merge-tree --write-tree
 * -z` (exit 1) — `<tree>\0`, the conflicted file info (`<mode> <object>
 * <stage>\t<path>\0` each), `\0`, then the informational messages
 * (`<n>\0<path1>\0…<pathN>\0<type>\0<message>\0` each). `versions` from the
 * stages, `kind` from the messages' conflict types; files in path order of
 * first appearance. `null` when stdout does not open with a tree's OID (some
 * git versions exit 1 on an unresolvable revision with no tree — an error).
 */
export function parseMergeTreeConflicts(stdout: string): GitConflictFile[] | null {
  const tokens = stdout.split('\0');
  if (!OBJECT_ID.test(tokens[0] ?? '')) return null;
  const byPath = new Map<string, GitConflictVersions>();
  let i = 1;
  for (; i < tokens.length && tokens[i] !== ''; i++) addStageEntry(byPath, tokens[i]!);
  i++; // the empty token ending the conflicted file info
  const kinds = new Map<string, GitConflictKind[]>();
  while (i < tokens.length) {
    const n = Number.parseInt(tokens[i] ?? '', 10);
    if (!Number.isInteger(n) || n < 0) break;
    const paths = tokens.slice(i + 1, i + 1 + n);
    const kind = conflictTypeKind(tokens[i + 1 + n] ?? '');
    i += n + 3;
    if (kind === null) continue;
    for (const p of paths) kinds.set(p, [...(kinds.get(p) ?? []), kind]);
  }
  return [...byPath].map(([filePath, versions]) => ({
    path: filePath,
    kind: conflictFileKind(kinds.get(filePath) ?? []),
    versions,
  }));
}

/**
 * 2.1.98: the conflicted files of a REAL merge, from the index's unmerged
 * entries (`git ls-files -u -z`) — there is no `merge-tree` output to read
 * conflict types from (the path taken when git < 2.38).
 * ASSUMPTION:dev-0906 — the kind follows the stages present: `ours` and
 * `theirs` both → `content`; one of them missing beside a `base` →
 * `modify-delete`; anything else → `other`.
 */
export function unmergedIndexFiles(stdout: string): GitConflictFile[] {
  const byPath = new Map<string, GitConflictVersions>();
  for (const entry of splitNul(stdout)) addStageEntry(byPath, entry);
  return [...byPath].map(([filePath, versions]) => ({
    path: filePath,
    kind:
      versions.ours !== undefined && versions.theirs !== undefined
        ? 'content'
        : versions.base !== undefined && (versions.ours !== undefined || versions.theirs !== undefined)
          ? 'modify-delete'
          : 'other',
    versions,
  }));
}

/** Entries of a `-z` (NUL-terminated) git listing. */
function splitNul(stdout: string): string[] {
  return stdout.split('\0').filter((s) => s.length > 0);
}

/** 2.2.40 (M28 b53lglev): the most entries `listChanges` returns. */
export const GIT_CHANGES_MAX = 1000;

/** Output buffer of `listChanges`' status read (the bulk-read size used across this module). */
const GIT_CHANGES_STATUS_MAX_BUFFER = 64 * 1024 * 1024;

/** Fallback `listChanges` error text when git's message is empty (the result's `message` is never empty). */
const GIT_CHANGES_READ_FAILED = 'Could not read the repository status.';

/**
 * 2.2.40 (M28 dlxy98m9, iws4jep8, xruwzcmx, 4j4o409v): the kept `listChanges`
 * entries cut into the directories of the repository's projects. A project of
 * the repository is one whose directory has the same repository root as
 * `root`, compared canonically (`canonicalDirPath`, as M31's nesting test —
 * symlinks resolved, the file system's letter case); a directory that does not
 * resolve, or lies in a nested repository or submodule, has another root (or
 * none) and gets no group. An entry belongs to the project whose canonical
 * directory contains `root/<path>` (segment-wise `isPathWithin`; a rename by
 * its target path), else it lies outside the projects. The boundary is the
 * directory, not the project's roots. Directories and root are canonicalised
 * once per call; file paths are not (a deleted file no longer exists). Groups
 * only for projects with ≥1 entry, entries kept in path order, groups
 * ascending by name then id (UTF-16).
 */
async function groupChangesByProject(
  root: string,
  entries: readonly GitChangedFile[],
  projects: readonly WorkspaceRepoProject[],
): Promise<{ groups: GitChangesGroup[]; outsideProjects: GitChangedFile[] }> {
  const canonicalRoot = canonicalDirPath(root);
  const found = await Promise.all(
    projects.map(async (p) => {
      try {
        const where = await projectlessGit.repoRoot(p.cwd);
        if (where.status !== 'root' || canonicalDirPath(where.root) !== canonicalRoot) return null;
        return { project: p, dir: canonicalDirPath(p.cwd), files: [] as GitChangedFile[] };
      } catch {
        return null;
      }
    }),
  );
  const repoProjects = found.filter((x): x is NonNullable<typeof x> => x !== null);
  const outsideProjects: GitChangedFile[] = [];
  for (const entry of entries) {
    const abs = path.join(canonicalRoot, entry.path);
    const owner = repoProjects.find((rp) => isPathWithin(rp.dir, abs));
    if (owner) owner.files.push(entry);
    else outsideProjects.push(entry);
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const groups: GitChangesGroup[] = repoProjects
    .filter((rp) => rp.files.length > 0)
    .map((rp) => ({ projectId: rp.project.id, projectName: rp.project.name, files: rp.files }))
    .sort((a, b) => cmp(a.projectName, b.projectName) || cmp(a.projectId, b.projectId));
  return { groups, outsideProjects };
}

/**
 * 2.2.40 (M28 bvjfzs53): one status code of `git status` (index or working
 * tree) as a `GitChangeState`. A type change is `modified`; a copy is
 * `added` (its source stays in place).
 */
function changeStateOf(code: string): GitChangeState {
  switch (code) {
    case 'M':
    case 'T':
      return 'modified';
    case 'A':
    case 'C':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'U':
      return 'unmerged';
    default:
      return 'unmodified';
  }
}

/** The path of a porcelain v2 record: everything after its first `fields` space-separated fields (a path may hold spaces). */
function porcelainV2Path(record: string, fields: number): string {
  let at = 0;
  for (let i = 0; i < fields; i++) {
    at = record.indexOf(' ', at);
    if (at < 0) return '';
    at += 1;
  }
  return record.slice(at);
}

/**
 * 2.2.40 (M28 3xgx7q48): the entries of `git status --porcelain=v2 -z`.
 * Record kinds: `1` ordinary change, `2` rename/copy (its source path in the
 * next NUL field), `u` merge conflict (`unmerged` on both sides, whatever
 * the conflict pair), `?` untracked; headers (`#`) and ignored (`!`) records
 * are skipped. `origPath` only on a `renamed` entry.
 */
export function parsePorcelainV2Changes(stdout: string): GitChangedFile[] {
  const fields = stdout.split('\0');
  const out: GitChangedFile[] = [];
  for (let i = 0; i < fields.length; i++) {
    const record = fields[i]!;
    if (record.length === 0) continue;
    const kind = record[0];
    if (kind === '?') {
      out.push({ path: record.slice(2), index: 'unmodified', worktree: 'untracked' });
      continue;
    }
    if (kind === 'u') {
      const p = porcelainV2Path(record, 10);
      if (p) out.push({ path: p, index: 'unmerged', worktree: 'unmerged' });
      continue;
    }
    if (kind !== '1' && kind !== '2') continue;
    const xy = record.slice(2, 4);
    const index = changeStateOf(xy[0] ?? '.');
    const worktree = changeStateOf(xy[1] ?? '.');
    if (kind === '1') {
      const p = porcelainV2Path(record, 8);
      if (p) out.push({ path: p, index, worktree });
      continue;
    }
    // `2`: the source path rides the next NUL field.
    const p = porcelainV2Path(record, 9);
    const orig = fields[i + 1] ?? '';
    i += 1;
    if (!p) continue;
    const entry: GitChangedFile = { path: p, index, worktree };
    if ((index === 'renamed' || worktree === 'renamed') && orig) entry.origPath = orig;
    out.push(entry);
  }
  return out;
}

/**
 * The paths git lists when it refuses a merge/checkout because it would
 * overwrite local changes or untracked files ("…would be overwritten by
 * merge:", "…would be removed by merge:" or "…would lose untracked files in them:", followed by
 * tab-indented paths).
 */
function overwrittenPaths(output: string): string[] {
  const paths: string[] = [];
  let inList = false;
  for (const line of output.split('\n')) {
    if (/would be (?:overwritten|removed) by|would lose untracked files/.test(line)) {
      inList = true;
      continue;
    }
    if (inList && /^\t/.test(line)) {
      const p = line.trim();
      if (p) paths.push(p);
      continue;
    }
    inList = false;
  }
  return [...new Set(paths)];
}

/** `overwrittenPaths` over a failed git command's stderr and stdout. */
function gitRefusalPaths(err: unknown): string[] {
  return overwrittenPaths(`${rawStderr(err)}\n${(err as { stdout?: string })?.stdout ?? ''}`);
}

function errMessage(err: unknown): string {
  // execFile rejections carry the combined stderr; prefer it over the generic
  // "Command failed" wrapper for a useful warning toast.
  const stderr = rawStderr(err);
  if (stderr) return stderr;
  return err instanceof Error ? err.message : String(err);
}

/**
 * 2.1.10 (M28 sw1u84nn): git refused the push because the remote branch is not
 * an ancestor of the pushed one — `! [rejected] … (non-fast-forward)` when the
 * remote commits are known locally, `(fetch first)` when they are not. A hook
 * refusal (`[remote rejected]`) or a tag clash (`(already exists)`) is not one.
 */
function isNonFastForwardRejection(err: unknown): boolean {
  const text = `${rawStderr(err)}\n${err instanceof Error ? err.message : ''}`;
  return /!\s*\[rejected\][^\n]*\((?:non-fast-forward|fetch first)\)/.test(text);
}

/** Raw stderr from an `execFile` rejection, or `''` when the failure carries none. */
function rawStderr(err: unknown): string {
  return (err as { stderr?: string })?.stderr?.trim() ?? '';
}

/** `lstat` says directory; a missing path (or one under a file) is not one. */
function isDirectoryOnDisk(p: string): boolean {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `realpath` of `p`, tolerating a missing tail: walks up to the nearest existing
 * ancestor, realpaths it and re-appends the missing segments. `null` only when
 * nothing up to the filesystem root resolves.
 */
/**
 * `realpathOfNearestAncestor` with the parent directory's realpath memoized in
 * `realDirs`: a shadow's thousands of files in a few directories cost one
 * `lstat` each instead of a realpath walk each. A symlink in the last segment
 * still resolves through it.
 */
function realpathViaParent(p: string, realDirs: Map<string, string | null>): string | null {
  const abs = path.resolve(p);
  const dir = path.dirname(abs);
  if (dir === abs) return realpathOfNearestAncestor(abs);
  try {
    if (fs.lstatSync(abs).isSymbolicLink()) return realpathOfNearestAncestor(abs);
  } catch {
    // Missing: the nearest existing ancestor resolves it, as below.
  }
  let realDir = realDirs.get(dir);
  if (realDir === undefined) {
    realDir = realpathOfNearestAncestor(dir);
    realDirs.set(dir, realDir);
  }
  return realDir === null ? null : path.join(realDir, path.basename(abs));
}

function realpathOfNearestAncestor(p: string): string | null {
  const tail: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * 2.1.121 (M28 `dadc3w49`): do `a` and `b` name the same directory? Compared
 * by realpath (a missing path by its nearest existing ancestor), so a symlinked
 * temp dir and git's `--show-toplevel` answer agree. Never throws.
 */
function sameRealDir(a: string, b: string): boolean {
  if (!a || !path.isAbsolute(a)) return false;
  const ra = realpathOfNearestAncestor(a);
  const rb = realpathOfNearestAncestor(b);
  return ra !== null && rb !== null && path.resolve(ra) === path.resolve(rb);
}

/** sha256 (hex) of a git command's whole stdout, streamed. */
function hashOutput(args: string[], cwd: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => h.update(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(h.digest('hex'));
      else reject(new Error(`git ${args.join(' ')} exited ${code}: ${stderr.trim()}`));
    });
  });
}

/**
 * The first `max` bytes of a git command's stdout; the process is stopped once
 * they are read, so a large output never lands in memory whole.
 */
function readHead(args: string[], cwd: string, max: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let length = 0;
    let done = false;
    let stderr = '';
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, length).subarray(0, max));
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (done) return;
      chunks.push(chunk);
      length += chunk.length;
      if (length >= max) {
        finish();
        child.kill();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (done) return;
      if (code !== 0) {
        done = true;
        reject(new Error(`git ${args.join(' ')} exited ${code}: ${stderr.trim()}`));
        return;
      }
      finish();
    });
  });
}
