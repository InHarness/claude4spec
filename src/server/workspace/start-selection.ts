import fs from 'node:fs';
import path from 'node:path';
import { ensureHomeGitignore, homeConfigDir, workspaceFilePath } from './home-workspace.js';
import { writeJsonAtomic } from './advisory-lock.js';

/**
 * 2.1.58 / 2.1.112 (M31 `m31wsel01`, `qglsgonq`): the inputs and the refusals
 * of the start's workspace selection rule. The explicit selectors (step 1
 * `--workspace` / `--global`, step 2 `--cwd`) and the entry a bare command
 * resolved to (steps 3–5) are applied under the registry lock in
 * `WorkspaceRegistry.selectOrCreateEntry`; the steps of a bare command that
 * need git and the start's questions run before it, in `start-rule.ts`. This
 * module holds the parts that need neither: the walk-ups, the default port
 * and name of a new entry, the description of a new home, the refusal type.
 */

/** What the start selects its workspace by — the start flags, plus what the rule resolved. */
export interface WorkspaceSelection {
  /** `--workspace <name>`. */
  name?: string;
  /** `--global`: the same as `--workspace default`; refused together with `--workspace` or `--cwd`. */
  global?: boolean;
  /** `--cwd <dir>` (absolute): the workspace HOME directory, never a project directory. */
  cwd?: string;
  /**
   * 2.1.112: the home a BARE command resolved to — the directory the walk-up
   * found `workspace.json` in (step 3), or the place a new workspace is founded
   * in (step 5). Its entry is selected, or created with that home; none of the
   * `--cwd` refusals apply (opening an existing workspace is never refused).
   */
  home?: string;
  /**
   * 2.1.112 (`qglsgonq`): with `--cwd` only — the home of a workspace the
   * walk-up from the `--cwd` directory to its repository root finds ABOVE it.
   * A `--cwd` under it is refused `CWD_INSIDE_HOME`, like one under an entry's `home`.
   */
  enclosingHome?: string;
  /**
   * `--port <n>`: never a selector (2.1.112). It overrides and persists the
   * `defaultPort` of the entry the rule selected, or seeds a new one; another
   * entry's `defaultPort` is refused `PORT_TAKEN_BY_WORKSPACE`.
   */
  port?: number;
  /** `--mode`: seeds `mode` of a NEW entry only; an existing entry keeps its own. */
  mode?: 'dev' | 'prod';
  /** The directory the command was run in — the start of a bare command's walk-ups. */
  launchDir?: string;
  /** `$HOME` (default `os.homedir()`): `--cwd $HOME` selects workspace `default`. */
  userHome?: string;
  /**
   * 2.1.69 (M31 `m31cli01`, `whxy8m3r`): whether the selection OPENS the
   * workspace (default `true`, the start). A registry-write CLI command selects
   * without opening (`false`): `lastOpened` is not stamped on the selected
   * entry, and an entry it creates has none — it was never opened.
   */
  open?: boolean;
}

export type WorkspaceSelectionErrorCode =
  | 'CWD_IS_PROJECT'
  | 'CWD_INSIDE_HOME'
  | 'WORKSPACE_HOME_MISMATCH'
  | 'PORT_TAKEN_BY_WORKSPACE'
  // 2.1.112 (M31 `m31wsel01`, `qglsgonq`, `sgthrajg`; M01 `r7ozfsa9`)
  | 'GLOBAL_FLAG_CONFLICT'
  | 'HOME_DIR_NOT_ALLOWED'
  | 'WORKSPACE_NESTED'
  | 'AMBIGUOUS_WORKSPACE'
  | 'TTY_REQUIRED'
  | 'GIT_REPO_REQUIRED'
  | 'GIT_IDENTITY_MISSING';

/**
 * A refusal of the selection rule or of the flag combination table (M31
 * `m31wsel01`, `qglsgonq`). Raised before the registry, the home directory or
 * `workspace.json` is written, so a refused start leaves everything as it was.
 * `hint` names the directory or flag that would be accepted.
 */
export class WorkspaceSelectionError extends Error {
  readonly code: WorkspaceSelectionErrorCode;
  readonly hint: string;

  constructor(code: WorkspaceSelectionErrorCode, message: string, hint: string) {
    super(message);
    this.name = 'WorkspaceSelectionError';
    this.code = code;
    this.hint = hint;
  }
}

/** The real path of `dir` (or of its nearest existing ancestor, the rest appended), for comparisons only. */
function realDir(dir: string): string {
  const abs = path.resolve(dir);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** True when `a` and `b` name one directory (symlinks resolved — git prints real paths). */
export function sameDirectory(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b) || realDir(a) === realDir(b);
}

/**
 * `dir` and its ancestors, nearest first. With `stopAt` the walk ends at the
 * ancestor that is that directory (compared by real path, so a repository
 * root git printed as `/private/var/…` bounds a `/var/…` launch directory);
 * paths keep the form `dir` was given in.
 */
export function ancestorsUpTo(dir: string, stopAt?: string): string[] {
  const out: string[] = [];
  let cur = path.resolve(dir);
  for (;;) {
    out.push(cur);
    if (stopAt !== undefined && sameDirectory(cur, stopAt)) return out;
    const parent = path.dirname(cur);
    if (parent === cur) return out;
    cur = parent;
  }
}

/**
 * The form of `root` as an ancestor of `dir` (`dir`'s own spelling), or
 * `root` itself when no ancestor of `dir` is it.
 */
export function ancestorNamed(dir: string, root: string): string {
  return ancestorsUpTo(dir).find((a) => sameDirectory(a, root)) ?? path.resolve(root);
}

/**
 * Step 3 of the rule: from `dir` upwards to the first directory whose
 * `.claude4spec/` carries `workspace.json` — in a git repository no further
 * than its root (`stopAt`), outside one without that bound. Existence probes
 * only — the file is read once, by the view (`openView`), after the selection.
 */
export function findWorkspaceHomeUp(dir: string, stopAt?: string): string | null {
  return ancestorsUpTo(dir, stopAt).find((d) => fs.existsSync(workspaceFilePath(d))) ?? null;
}

/**
 * Step 4 of the rule: from `dir` upwards to the first project directory (its
 * `.claude4spec/` carries `config.json`), no further than `stopAt`.
 */
export function findProjectDirUp(dir: string, stopAt?: string): string | null {
  return ancestorsUpTo(dir, stopAt).find((d) => isProjectDirectory(d)) ?? null;
}

/** True when the directory is a project: its `.claude4spec/` carries `config.json`. */
export function isProjectDirectory(dir: string): boolean {
  return fs.existsSync(path.join(homeConfigDir(dir), 'config.json'));
}

/**
 * The default port of a new entry created without `--port`: the first free
 * from `from` (the registry's 4500) among the entries' `defaultPort`.
 */
export function firstFreePort(entries: ReadonlyArray<{ defaultPort: number }>, from: number): number {
  const taken = new Set(entries.map((e) => e.defaultPort));
  let port = from;
  while (taken.has(port)) port++;
  return port;
}

/**
 * The name of a new entry created from a home without `--workspace`: the
 * directory name, `-2`, `-3`… on a collision. ASSUMPTION:dev-0502 — characters
 * a workspace name cannot carry become `-`, the name is cut to 36 characters
 * (room for the suffix), and a name left empty is `workspace`.
 */
export function homeEntryName(dir: string, taken: ReadonlySet<string>): string {
  const base =
    path
      .basename(path.resolve(dir))
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[.-]+|-+$/g, '')
      .slice(0, 36) || 'workspace';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * 2.1.112 (M31 `ifqochdk`): a new entry with a home — the directory is created
 * when absent, and at once its description: `.claude4spec/workspace.json` with
 * an empty `projects[]` and `.claude4spec/.gitignore` (`local/`), so the view
 * opens and a later bare command finds it by the walk-up. An existing file (a
 * cloned team repository) is kept as it is. ASSUMPTION:dev-0503.
 */
export function ensureHomeDescription(home: string): void {
  fs.mkdirSync(homeConfigDir(home), { recursive: true });
  if (!fs.existsSync(workspaceFilePath(home))) {
    writeJsonAtomic(workspaceFilePath(home), { projects: [], plugins: [] });
  }
  ensureHomeGitignore(home);
}
