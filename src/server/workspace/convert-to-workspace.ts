import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_PROJECT_TYPE, readConfig } from '../config.js';
import { projectlessGit, type GitMove, type GitServiceProjectless } from '../services/git.js';
import { withAdvisoryLock, writeJsonAtomic } from './advisory-lock.js';
import {
  canonicalProjectPath,
  ensureHomeGitignore,
  homeConfigDir,
  homeLocalDir,
  isValidProjectPath,
  workspaceFilePath,
  type WorkspaceFile,
} from './home-workspace.js';
import { mintProjectId } from './project-id.js';
import { byLastOpenedDesc, canonicalDirPath, isPathWithin, type WorkspaceRegistry } from './registry.js';
import { readSlotMarker, SLOT_MARKER_FILE, writeSlotMarker } from './slot-marker.js';
import { isProjectDirectory, sameDirectory } from './start-selection.js';
import type { HomeProjectTrust, ProjectRecord, StoredWorkspaceRecord } from './types.js';

/**
 * 2.1.112 (M31 `udmmamcq`): turning a project that lies in the root of a git
 * repository into a project of a workspace WITH A HOME in that same
 * repository. A non-idempotent registry operation without a server: the
 * start's question about a project outside the workspaces and
 * `c4s convert-to-workspace` call it.
 *
 * Conditions, checked in this order before anything is written (each refusal
 * is a {@link ConvertToWorkspaceError}):
 *  - the repository root is the project directory (`NOT_A_ROOT_PROJECT` —
 *    also the answer to a repeat: after the conversion the root is no project);
 *  - the project's type is not `codebase` (`PROJECT_IS_CODEBASE`);
 *  - the moved paths are clean — no change in tracked files, no untracked and
 *    not ignored file (`WORKTREE_DIRTY`, read by {@link uncleanPaths});
 *  - the target directory (default `<id>/`) does not exist (`CONVERT_TARGET_EXISTS`);
 *  - no server listens at the local address of a registry workspace holding
 *    the project (`SERVER_RUNNING`).
 *
 * Moved: the project's `.claude4spec/` and the directories of its `roots[]` —
 * tracked ones by `git mv` (history kept, under the repository lock, M28
 * `q7kn7w0w`), wholly ignored ones by a plain rename. Everything else of the
 * repository (README, `.github/`, the root's `.gitignore`) stays in the root.
 *
 * Steps: the move → `<root>/.claude4spec/workspace.json` with the project's
 * record under the SAME `id` (nothing is minted for a registered project), under
 * that file's lock → the home's `.gitignore` → the registry entry with the
 * repository root as its home → the project's record unpinned from every
 * registry workspace of this machine → the db slot moved into the new entry's
 * slots directory, its marker naming the new directory (so it is not
 * quarantined, `vzkw903j`). A failure of any step undoes the steps already
 * done, in reverse order. Nothing is committed.
 *
 * Consents (`44viw74p`): the project changes its path and moves into an entry
 * with a home, so its plugin consent (`trustProjectPlugins`) is void: the
 * unpinned registry records take theirs with them, and a consent a pre-existing
 * entry of this home kept for the `id` is dropped.
 *
 * Not a nesting (`c79b10cv`): the operation never runs the `PROJECT_NESTED`
 * test — the project goes to `<root>/<id>/` while its old record under the root
 * is unpinned in the same operation, so the moved project is never compared
 * with itself.
 */

const execFileP = promisify(execFile);

/**
 * The paths under `paths` (relative to `root`) that would lose someone's work
 * when moved: changes in tracked files (working tree or index) and untracked,
 * not ignored files, as `git status` names them (a rename gives both paths).
 * Ignored files never count. No paths → none. A git failure throws.
 */
export async function uncleanPaths(root: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const { GIT_INDEX_FILE: _inherited, ...env } = process.env;
  const { stdout } = await execFileP(
    'git',
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...paths.map((p) => `:(literal)${p}`)],
    { cwd: root, env: { ...env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024 },
  );
  const out: string[] = [];
  const entries = stdout.split('\0').filter((e) => e.length > 0);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const xy = entry.slice(0, 2);
    out.push(entry.slice(3));
    // A rename/copy carries its source path as the next entry.
    if ((xy.includes('R') || xy.includes('C')) && i + 1 < entries.length) out.push(entries[++i]!);
  }
  return [...new Set(out.filter((p) => p.length > 0))];
}

export type ConvertToWorkspaceErrorCode =
  | 'INVALID_ARGS'
  | 'NOT_A_ROOT_PROJECT'
  | 'PROJECT_IS_CODEBASE'
  | 'WORKTREE_DIRTY'
  | 'CONVERT_TARGET_EXISTS'
  | 'SERVER_RUNNING';

/** A refusal of the conversion, raised before anything is written. */
export class ConvertToWorkspaceError extends Error {
  constructor(
    readonly code: ConvertToWorkspaceErrorCode,
    message: string,
    readonly hint?: string,
    /** `WORKTREE_DIRTY`: the paths that break the cleanliness, as git names them. */
    readonly paths?: string[],
  ) {
    super(message);
    this.name = 'ConvertToWorkspaceError';
  }
}

export interface ConvertToWorkspaceOptions {
  /** The project directory — it must be the root of its git repository. */
  cwd: string;
  /** The target directory relative to the repository root (canonical form); default the project's `id`. */
  to?: string;
  /**
   * The registry workspace whose record of the project gives the `id`, the slot
   * and the plugins; default the most recently opened one holding the project.
   */
  workspace?: string;
  /** `$HOME` (default `os.homedir()`), handed to the registration of the home. */
  userHome?: string;
  /** The git operations without a project context (default `projectlessGit`). */
  git?: Pick<GitServiceProjectless, 'repoRoot' | 'findFiles' | 'movePaths'>;
  /** The paths under `paths` that carry changes (default {@link uncleanPaths}). */
  uncleanPaths?: (root: string, paths: string[]) => Promise<string[]>;
  /** Whether a server listens at the local address of a registry entry (default {@link isWorkspaceServerListening}). */
  isServerListening?: (entry: StoredWorkspaceRecord) => Promise<boolean>;
}

export interface ConvertToWorkspaceResult {
  /** The home directory — the repository root. */
  home: string;
  /** The name of the registry entry with that home. */
  workspace: string;
  /** Whether the entry was created by this call (an existing entry of the home is reused). */
  created: boolean;
  /** The project's `id`, the same as before. */
  id: string;
  /** The project's path relative to the home (the target directory). */
  path: string;
  /** Every move made, relative to the repository root. */
  moved: GitMove[];
  /** The new slot directory, or `null` when the project had no slot to move. */
  slot: string | null;
  /** The registry workspaces the project's record was unpinned from. */
  unpinned: string[];
}

const WILDCARD_HOSTS = new Set(['', '0.0.0.0', '::', '[::]']);

/**
 * Whether something accepts TCP connections at the entry's local address:
 * `bindHost` when it is a concrete address, loopback otherwise, on
 * `defaultPort`. A refused or timed-out connection is `false`.
 */
export function isWorkspaceServerListening(
  entry: Pick<StoredWorkspaceRecord, 'defaultPort' | 'bindHost'>,
  timeoutMs = 500,
): Promise<boolean> {
  const host = entry.bindHost !== undefined && !WILDCARD_HOSTS.has(entry.bindHost) ? entry.bindHost : '127.0.0.1';
  return new Promise((resolve) => {
    const sock = net.connect({ host, port: entry.defaultPort });
    const done = (value: boolean) => {
      sock.destroy();
      resolve(value);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function mintedConversionId(dir: string, name: string | undefined): string {
  return mintProjectId(name && name.trim() !== '' ? name : path.basename(dir), new Set());
}

/**
 * The `id` — and so the default target directory — the conversion gives a
 * project that no registry workspace holds: minted from the name in its
 * `config.json`, else from the directory name. The start's question about a
 * project outside the workspaces shows it as the default target (`sgthrajg`).
 */
export function unregisteredConversionId(dir: string): string {
  return mintedConversionId(path.resolve(dir), readConfig(dir).name);
}

/** One undo of the journal, run in reverse order on a failure. */
interface UndoStep {
  step: string;
  run: () => void | Promise<void>;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `dir`'s relative form, `/`-separated, no trailing `/`; `''` for the directory itself. */
function relPosix(dir: string): string {
  return path.normalize(dir).split(path.sep).join('/').replace(/\/+$/, '').replace(/^\.$/, '');
}

/**
 * The paths to move, relative to the project directory: `.claude4spec` and the
 * directories of `roots[]` that exist, without one lying inside another moved
 * path (it travels with its parent). A root at the project directory itself
 * cannot be moved into a subdirectory of it — refused.
 */
function movablePaths(dir: string, rootDirs: readonly string[]): string[] {
  const candidates = ['.claude4spec'];
  for (const raw of rootDirs) {
    const rel = relPosix(raw);
    if (rel === '') {
      throw new ConvertToWorkspaceError(
        'NOT_A_ROOT_PROJECT',
        `a page root of ${dir} is the project directory itself — it cannot be moved into a subdirectory of the repository`,
        'move the page root into a subdirectory first',
      );
    }
    if (!candidates.includes(rel)) candidates.push(rel);
  }
  const existing = candidates.filter((p) => fs.existsSync(path.join(dir, p)));
  return existing.filter(
    (p) => !existing.some((q) => q !== p && isPathWithin(path.join(dir, q), path.join(dir, p))),
  );
}

/** Remove the empty directories of the tree at `top` (bottom-up), then `top`'s ancestors below `stop` while empty. */
function removeEmptyDirs(top: string, stop: string): void {
  const prune = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory()) prune(path.join(dir, e.name));
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
      /* best effort */
    }
  };
  prune(top);
  let cur = path.dirname(top);
  while (cur !== stop && isPathWithin(stop, cur)) {
    try {
      if (fs.readdirSync(cur).length > 0) return;
      fs.rmdirSync(cur);
    } catch {
      return;
    }
    cur = path.dirname(cur);
  }
}

/** Rename a directory; across file systems (`EXDEV`, `~` and the repository on two volumes) copy and remove. */
function moveDir(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

export async function convertToWorkspace(
  registry: WorkspaceRegistry,
  opts: ConvertToWorkspaceOptions,
): Promise<ConvertToWorkspaceResult> {
  const git = opts.git ?? projectlessGit;
  const probe = opts.isServerListening ?? ((entry: StoredWorkspaceRecord) => isWorkspaceServerListening(entry));
  const dir = path.resolve(opts.cwd);

  // ── conditions ────────────────────────────────────────────────────────────
  const where = await git.repoRoot(dir);
  if (where.status === 'error') throw new Error(where.message);
  if (where.status === 'not-a-repo' || !sameDirectory(where.root, dir)) {
    throw new ConvertToWorkspaceError(
      'NOT_A_ROOT_PROJECT',
      where.status === 'not-a-repo'
        ? `${dir} lies in no git repository`
        : `${dir} is not the root of its git repository (${where.root})`,
      'run the conversion in the project that lies in the root of its repository',
    );
  }
  if (!isProjectDirectory(dir)) {
    throw new ConvertToWorkspaceError(
      'NOT_A_ROOT_PROJECT',
      `the repository root ${dir} is not a project (it has no .claude4spec/config.json)`,
      'run the conversion in the project that lies in the root of its repository',
    );
  }

  const self = canonicalDirPath(dir);
  const isSelf = (p: ProjectRecord) => canonicalDirPath(p.cwd) === self;
  const holders = registry
    .listStoredEntries()
    .filter((e) => e.home === undefined && (e.projects ?? []).some(isSelf));
  let source: StoredWorkspaceRecord | undefined;
  if (opts.workspace !== undefined) {
    source = holders.find((e) => e.name === opts.workspace);
    if (!source) {
      throw new ConvertToWorkspaceError(
        'INVALID_ARGS',
        `the project ${dir} is not in registry workspace '${opts.workspace}'`,
        holders.length > 0 ? `pass one of: ${holders.map((h) => h.name).join(', ')}` : 'drop --workspace',
      );
    }
  } else {
    source = byLastOpenedDesc(holders)[0];
  }
  const record = source?.projects?.find(isSelf);

  const config = readConfig(dir);
  const projectType = record?.projectType ?? config.projectType;
  if (projectType === 'codebase') {
    throw new ConvertToWorkspaceError(
      'PROJECT_IS_CODEBASE',
      `${dir} is a project of type codebase — its code is the repository itself and cannot be moved into a subdirectory`,
      'keep the project in its registry workspace',
    );
  }
  const id = record?.id ?? mintedConversionId(dir, config.name);

  const rawTarget = opts.to ?? id;
  if (!isValidProjectPath(rawTarget)) {
    throw new ConvertToWorkspaceError(
      'INVALID_ARGS',
      `--to "${rawTarget}" is not a canonical path relative to the repository root`,
      'pass segments separated by "/", without ".", ".." or an empty segment',
    );
  }
  const target = canonicalProjectPath(rawTarget);
  const targetAbs = path.join(dir, target);

  const moves = movablePaths(dir, config.roots.map((r) => r.dir));
  const dirty = await (opts.uncleanPaths ?? uncleanPaths)(dir, moves);
  if (dirty.length > 0) {
    throw new ConvertToWorkspaceError(
      'WORKTREE_DIRTY',
      `the paths to move carry uncommitted changes or untracked files: ${dirty.join(', ')}`,
      'commit, stash or remove the changes in these paths, then run the conversion again',
      dirty,
    );
  }

  if (fs.existsSync(targetAbs)) {
    throw new ConvertToWorkspaceError(
      'CONVERT_TARGET_EXISTS',
      `the target directory ${targetAbs} already exists`,
      'pass another target directory with --to',
    );
  }
  const inside = moves.find((m) => isPathWithin(path.join(dir, m), targetAbs));
  if (inside !== undefined) {
    throw new ConvertToWorkspaceError(
      'INVALID_ARGS',
      `the target directory ${target} lies inside the moved path ${inside}`,
      'pass a target directory outside .claude4spec/ and the page roots',
    );
  }

  for (const holder of holders) {
    if (await probe(holder)) {
      throw new ConvertToWorkspaceError(
        'SERVER_RUNNING',
        `a server of workspace '${holder.name}' listens on port ${holder.defaultPort}`,
        `stop the server of workspace '${holder.name}', then run the conversion again`,
      );
    }
  }

  // Tracked paths go by `git mv` (history kept); a path without any tracked
  // file (wholly ignored — the paths are clean) by a plain rename.
  const tracked: string[] = [];
  const plain: string[] = [];
  for (const p of moves) {
    const files = await git.findFiles(dir, `:(literal)${p}`);
    if (files.status === 'error') throw new Error(files.message);
    (files.paths.length > 0 ? tracked : plain).push(p);
  }

  // ── steps, with the undo journal ──────────────────────────────────────────
  const undo: UndoStep[] = [];
  const moved: GitMove[] = [];
  try {
    // 1. the move
    undo.push({ step: 'target directory', run: () => removeEmptyDirs(targetAbs, dir) });
    if (tracked.length > 0) {
      const pairs = tracked.map((p) => ({ from: p, to: `${target}/${p}` }));
      const res = await git.movePaths(dir, pairs);
      const done = res.status === 'moved' ? res.moves : res.moved;
      if (done.length > 0) {
        moved.push(...done);
        undo.push({
          step: 'git mv',
          run: async () => {
            const back = await git.movePaths(
              dir,
              [...done].reverse().map((m) => ({ from: m.to, to: m.from })),
            );
            if (back.status === 'error') throw new Error(back.message);
          },
        });
      }
      if (res.status === 'error') throw new Error(`moving into ${target}/ failed: ${res.message}`);
    }
    for (const p of plain) {
      const from = path.join(dir, p);
      const to = path.join(targetAbs, p);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      moved.push({ from: p, to: `${target}/${p}` });
      undo.push({
        step: `move ${p}`,
        run: () => {
          fs.mkdirSync(path.dirname(from), { recursive: true });
          fs.renameSync(to, from);
        },
      });
    }

    // 2. workspace.json with the project's record, same id — 3. the home's .gitignore
    const configDir = homeConfigDir(dir);
    if (fs.existsSync(configDir)) throw new Error(`${configDir} still exists after the move`);
    undo.push({ step: 'workspace description', run: () => fs.rmSync(configDir, { recursive: true, force: true }) });
    const typeCopy = record?.projectType ?? (config.projectType !== DEFAULT_PROJECT_TYPE ? config.projectType : undefined);
    const description: WorkspaceFile = {
      projects: [{ id, path: target, ...(typeCopy !== undefined ? { projectType: typeCopy } : {}) }],
      plugins: [...(source?.plugins ?? [])],
    };
    withAdvisoryLock(path.join(homeLocalDir(dir), 'workspace.json.lock'), () => {
      if (fs.existsSync(workspaceFilePath(dir))) throw new Error(`${workspaceFilePath(dir)} already exists`);
      writeJsonAtomic(workspaceFilePath(dir), description);
    });
    ensureHomeGitignore(dir);

    // 4. the registry entry with the repository root as its home
    const { entry, created } = registry.registerHome(dir, opts.userHome !== undefined ? { userHome: opts.userHome } : {});
    const entryRef = { name: entry.name, home: entry.home };
    if (created) {
      undo.push({ step: 'registry entry', run: () => void registry.removeEntry(entryRef) });
    } else {
      // A consent an existing entry of this home kept for the id does not survive the conversion.
      const kept = registry.updateEntry(entryRef, (e): HomeProjectTrust | undefined => {
        const trust = e.projectTrust?.[id];
        if (trust === undefined) return undefined;
        delete e.projectTrust![id];
        if (Object.keys(e.projectTrust!).length === 0) delete e.projectTrust;
        return trust;
      });
      if (kept !== undefined) {
        undo.push({
          step: 'consents',
          run: () => {
            registry.updateEntry(entryRef, (e) => {
              (e.projectTrust ??= {})[id] = kept;
            });
          },
        });
      }
    }

    // 5. unpinned from every registry workspace of this machine (fresh read)
    const unpinned: string[] = [];
    for (const holder of registry.listStoredEntries()) {
      if (holder.home !== undefined || !(holder.projects ?? []).some(isSelf)) continue;
      const ref = { name: holder.name, home: holder.home };
      const removed = registry.updateEntry(ref, (e) => {
        const out: Array<{ index: number; record: ProjectRecord }> = [];
        const keep: ProjectRecord[] = [];
        (e.projects ?? []).forEach((p, index) => (isSelf(p) ? out.push({ index, record: p }) : keep.push(p)));
        if (out.length > 0) e.projects = keep;
        return out;
      });
      if (removed.length === 0) continue;
      unpinned.push(holder.name);
      undo.push({
        step: `unpin from ${holder.name}`,
        run: () => {
          registry.updateEntry(ref, (e) => {
            const list = (e.projects ??= []);
            for (const { index, record: r } of removed) list.splice(Math.min(index, list.length), 0, r);
          });
        },
      });
    }

    // 6. the db slot, into the new entry's slots directory, with the new directory recorded
    let slot: string | null = null;
    if (source !== undefined && record !== undefined) {
      const from = registry.slotDir(source, record.id);
      if (fs.existsSync(from)) {
        const to = registry.slotDir(entryRef, id);
        if (fs.existsSync(to)) throw new Error(`the slot ${to} already exists`);
        const marker = readSlotMarker(from);
        moveDir(from, to);
        undo.push({
          step: 'slot',
          run: () => {
            moveDir(to, from);
            if (marker !== null) writeSlotMarker(from, marker.cwd);
            else fs.rmSync(path.join(from, SLOT_MARKER_FILE), { force: true });
          },
        });
        writeSlotMarker(to, targetAbs);
        slot = to;
      }
    }

    return { home: dir, workspace: entry.name, created, id, path: target, moved, slot, unpinned };
  } catch (err) {
    const failures: string[] = [];
    for (const u of undo.reverse()) {
      try {
        await u.run();
      } catch (undoErr) {
        failures.push(`${u.step}: ${errMessage(undoErr)}`);
      }
    }
    if (failures.length > 0 && err instanceof Error) {
      err.message = `${err.message} (rollback incomplete — ${failures.join('; ')})`;
    }
    throw err;
  }
}
