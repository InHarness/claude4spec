import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectlessGit, type GitIdentity, type GitServiceProjectless } from '../services/git.js';
import { readFileProjectType } from '../project-types/resolve.js';
import { convertToWorkspace, unregisteredConversionId, type ConvertToWorkspaceOptions } from './convert-to-workspace.js';
import { PROJECT_NOT_IN_REPO_HINT } from './project-repo.js';
import { isPathWithin, type WorkspaceRegistry } from './registry.js';
import {
  ancestorNamed,
  findProjectDirUp,
  findWorkspaceHomeUp,
  sameDirectory,
  WorkspaceSelectionError,
  type WorkspaceSelection,
} from './start-selection.js';

/**
 * 2.1.112 (M31 `m31wsel01`, `ifqochdk`, `sgthrajg`; M01 `r7ozfsa9`): the
 * start's selection rule up to the point where the registry applies it. The
 * explicit selectors (`--workspace`, `--global`, `--cwd`) pass through — a
 * `--cwd` only learns which workspace the walk-up to its repository root finds
 * above it. A bare command is resolved here, first match wins:
 *
 *  3. the walk-up from the launch directory to the first
 *     `.claude4spec/workspace.json` — in a repository no further than its root,
 *     outside one without that bound — opens that home's workspace;
 *  4. in a project directory (its marker found by a walk-up no further than the
 *     repository root; without a repository, the repository question first) the
 *     registry workspaces whose `projects[]` hold it decide: one → opened; several
 *     → the choice of a workspace, else `AMBIGUOUS_WORKSPACE`; none → the
 *     question about a project outside the workspaces;
 *  5. otherwise a workspace is founded: `~`, `/` or a repository rooted at `$HOME`
 *     → `HOME_DIR_NOT_ALLOWED`; no repository → the repository question; the
 *     place is the repository root (the place question when the launch
 *     directory differs); a workspace of the repository below the place →
 *     `WORKSPACE_NESTED`.
 *
 * `--port` takes no part: it only overrides the selected entry's `defaultPort`
 * (`selectOrCreateEntry`). Nothing is written here except a repository the
 * user agreed to; a refusal or a cancel leaves disk and registry unchanged.
 */

/** The answer to the question where a workspace is founded (`sgthrajg`). */
export type FoundingPlaceAnswer = 'root' | 'here' | 'cancel';

/**
 * The answer to the question about a project outside the workspaces: globally
 * (the default), the conversion into a workspace (`udmmamcq`) — offered only
 * when `convertible` — or cancel.
 */
export type OutsideProjectAnswer = 'global' | 'convert' | 'cancel';

/** What the question about a project outside the workspaces knows of the project. */
export interface OutsideProjectContext {
  /** Its repository was created in this very start. */
  freshRepository: boolean;
  /**
   * The conversion into a workspace may be offered: not for a project of type
   * `codebase`, nor for one whose repository was created in this start (its
   * files are untracked), nor for one below the repository root (the
   * conversion moves only a project in the root).
   */
  convertible: boolean;
}

/**
 * The start's questions (M31 `sgthrajg`). This module asks them and acts on
 * the answers; WHEN a question may be asked — a terminal, `--yes`,
 * `--init-repo` — is the asker's concern (M01 `r7ozfsa9`).
 */
export interface StartQuestions {
  /** A directory with no repository: create one? Default "yes". `false` refuses `GIT_REPO_REQUIRED`. */
  repository(dir: string): Promise<boolean>;
  /** Creating the repository found no git identity: the one to write to that repository's config. No default. */
  gitIdentity(dir: string): Promise<GitIdentity>;
  /** Founding in a subdirectory of the repository: the root (default), here, or cancel. */
  foundingPlace(root: string, here: string): Promise<FoundingPlaceAnswer>;
  /**
   * A project directory without a record in any registry workspace: globally
   * (default — registered in `default`), the conversion into a workspace (only
   * when `ctx.convertible`) or cancel.
   */
  outsideProject(projectDir: string, ctx: OutsideProjectContext): Promise<OutsideProjectAnswer>;
  /**
   * The second confirmation of the conversion, where the target directory can
   * be changed: the target relative to the repository root (`defaultTarget` —
   * the project's id — when kept), or `null` to cancel.
   */
  convertTarget(projectDir: string, defaultTarget: string): Promise<string | null>;
  /** The project is in several registry workspaces: one of `candidates`, or `null` when no choice can be made. No default. */
  chooseWorkspace(projectDir: string, candidates: readonly string[]): Promise<string | null>;
}

/** A start the user cancelled at a question: nothing on disk or in the registry changed. */
export class StartCancelledError extends Error {
  constructor(message = 'start cancelled — nothing was changed') {
    super(message);
    this.name = 'StartCancelledError';
  }
}

/** What the start selects, and what it does once the workspace is opened. */
export interface StartPlan {
  /** The selection `WorkspaceRegistry.selectOrCreateEntry` applies. */
  selection: WorkspaceSelection;
  /**
   * The "globally" answer (`bzgfftsf`): this project directory is registered
   * into the selected workspace (`default`) once it is opened.
   */
  registerProject?: string;
  /** The conversion answer (`udmmamcq`): what it did; the selection opens the new home. */
  converted?: Awaited<ReturnType<typeof convertToWorkspace>>;
}

export interface StartRuleDeps {
  questions: StartQuestions;
  /** The git operations without a project context (M28); `projectlessGit` by default. */
  git?: Pick<GitServiceProjectless, 'repoRoot' | 'findFiles' | 'initRepo'>;
  /** The conversion into a workspace (`convertToWorkspace` on this registry by default). */
  convert?: (opts: Pick<ConvertToWorkspaceOptions, 'cwd' | 'to' | 'userHome'>) => ReturnType<typeof convertToWorkspace>;
}

const WORKSPACE_FILE_PATTERN = '**/.claude4spec/workspace.json';

/** The nearest existing directory at or above `dir` (a `--cwd` may name one not created yet). */
function nearestExisting(dir: string): string {
  let cur = path.resolve(dir);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return cur;
}

export async function resolveStartSelection(
  registry: WorkspaceRegistry,
  sel: WorkspaceSelection,
  deps: StartRuleDeps,
): Promise<StartPlan> {
  const git = deps.git ?? projectlessGit;
  const { questions } = deps;
  const userHome = path.resolve(sel.userHome ?? os.homedir());

  // Steps 1–2: the explicit selectors are the registry's (a conflict included).
  if (sel.global === true) return { selection: sel };
  if (sel.cwd !== undefined) return { selection: await withEnclosingHome(git, sel, sel.cwd) };
  if (sel.name != null) return { selection: sel };

  const launchDir = path.resolve(sel.launchDir ?? process.cwd());
  const where = await git.repoRoot(launchDir);
  // A git failure other than "no repository" stops the start with git's message (`ifqochdk`).
  if (where.status === 'error') throw new Error(where.message);
  let root = where.status === 'root' ? ancestorNamed(launchDir, where.root) : undefined;
  const liveHomes = registry
    .listStoredEntries()
    .filter((w) => w.home === undefined || fs.existsSync(w.home));

  // Step 3: the walk-up to a workspace description.
  const home = findWorkspaceHomeUp(launchDir, root);
  if (home !== null) return { selection: { ...sel, home } };

  // Step 4: the bare command in a project directory.
  const projectDir = findProjectDirUp(launchDir, root);
  if (projectDir !== null) {
    let freshRepository = false;
    if (root === undefined) {
      await createRepository(git, questions, projectDir);
      freshRepository = true;
    }
    const candidates = liveHomes
      .filter((w) => w.home === undefined && (w.projects ?? []).some((p) => sameDirectory(p.cwd, projectDir)))
      .map((w) => w.name);
    if (candidates.length === 1) return { selection: { ...sel, name: candidates[0]! } };
    if (candidates.length > 1) {
      const chosen = await questions.chooseWorkspace(projectDir, candidates);
      if (chosen === null) {
        throw new WorkspaceSelectionError(
          'AMBIGUOUS_WORKSPACE',
          `${projectDir} is a project of several workspaces: ${candidates.join(', ')}`,
          `pass --workspace <name> — one of ${candidates.join(', ')}`,
        );
      }
      if (!candidates.includes(chosen)) throw new StartCancelledError();
      return { selection: { ...sel, name: chosen } };
    }
    const convertible =
      !freshRepository && root !== undefined && sameDirectory(root, projectDir) && readFileProjectType(projectDir) !== 'codebase';
    const answer = await questions.outsideProject(projectDir, { freshRepository, convertible });
    if (answer === 'convert' && convertible) {
      // The second confirmation, with the target directory to change (`sgthrajg`).
      const target = await questions.convertTarget(projectDir, unregisteredConversionId(projectDir));
      if (target === null) throw new StartCancelledError();
      const convert = deps.convert ?? ((opts) => convertToWorkspace(registry, opts));
      const converted = await convert({
        cwd: projectDir,
        to: target,
        ...(sel.userHome !== undefined ? { userHome: sel.userHome } : {}),
      });
      return { selection: { ...sel, home: converted.home }, converted };
    }
    if (answer !== 'global') throw new StartCancelledError();
    return { selection: { ...sel, global: true }, registerProject: projectDir };
  }

  // Step 5: found a workspace.
  const atFsRoot = path.dirname(launchDir) === launchDir;
  if (sameDirectory(launchDir, userHome) || atFsRoot || (root !== undefined && sameDirectory(root, userHome))) {
    const what = root !== undefined && !sameDirectory(launchDir, userHome) && !atFsRoot ? `the repository at ${root}` : launchDir;
    throw new WorkspaceSelectionError(
      'HOME_DIR_NOT_ALLOWED',
      `a workspace cannot be founded in ${what} — ~/.claude4spec/ is the registry of this machine`,
      'pass --global to open the global workspace, or start in a repository directory',
    );
  }
  if (root === undefined) {
    await createRepository(git, questions, launchDir);
    root = launchDir;
  }
  let place = root;
  if (!sameDirectory(launchDir, root)) {
    const answer = await questions.foundingPlace(root, launchDir);
    if (answer === 'cancel') throw new StartCancelledError();
    place = answer === 'here' ? launchDir : root;
  }
  const nested = await nestedWorkspaces(git, where.status === 'root' ? where.root : root, root, place, liveHomes);
  if (nested.length > 0) {
    throw new WorkspaceSelectionError(
      'WORKSPACE_NESTED',
      `the repository already holds a workspace below ${place}: ${nested.join(', ')} — a workspace is not founded above another`,
      `start in ${nested[0]} to open it, or pass --cwd <dir> to name the home explicitly`,
    );
  }
  return { selection: { ...sel, home: place } };
}

/** `--cwd`: the workspace the walk-up from above the directory to its repository root finds. */
async function withEnclosingHome(
  git: Pick<GitServiceProjectless, 'repoRoot'>,
  sel: WorkspaceSelection,
  cwd: string,
): Promise<WorkspaceSelection> {
  const dir = path.resolve(cwd);
  const parent = path.dirname(dir);
  if (parent === dir) return sel;
  const where = await git.repoRoot(nearestExisting(parent));
  if (where.status !== 'root') return sel;
  const root = ancestorNamed(parent, where.root);
  if (!isPathWithin(root, parent)) return sel;
  const above = findWorkspaceHomeUp(parent, root);
  return above !== null ? { ...sel, enclosingHome: above } : sel;
}

/**
 * The workspaces of the repository below `place` (`ifqochdk`): a
 * `workspace.json` tracked, or untracked and not ignored (M28 `findFiles`), and
 * an entry whose existing home lies under the repository root and below `place`.
 */
async function nestedWorkspaces(
  git: Pick<GitServiceProjectless, 'findFiles'>,
  gitRoot: string,
  root: string,
  place: string,
  entries: ReadonlyArray<{ home?: string }>,
): Promise<string[]> {
  const below = (dir: string) => isPathWithin(place, dir) && !sameDirectory(place, dir);
  const found = await git.findFiles(gitRoot, WORKSPACE_FILE_PATTERN);
  if (found.status === 'error') throw new Error(found.message);
  const homes = found.paths.map((rel) => path.dirname(path.dirname(path.join(root, rel))));
  for (const w of entries) {
    if (w.home !== undefined && isPathWithin(root, w.home)) homes.push(path.resolve(w.home));
  }
  return [...new Set(homes.filter(below))].sort();
}

/** The repository question, then `initRepo` — with the identity question when git has none. */
async function createRepository(
  git: Pick<GitServiceProjectless, 'initRepo'>,
  questions: StartQuestions,
  dir: string,
): Promise<void> {
  if (!(await questions.repository(dir))) {
    throw new WorkspaceSelectionError(
      'GIT_REPO_REQUIRED',
      `${dir} lies in no git repository, and claude4spec works only on one`,
      `create one (${PROJECT_NOT_IN_REPO_HINT}) or pass --global`,
    );
  }
  let res = await git.initRepo(dir);
  if (res.status === 'identity-missing') res = await git.initRepo(dir, await questions.gitIdentity(dir));
  if (res.status === 'identity-missing') {
    throw new WorkspaceSelectionError(
      'GIT_IDENTITY_MISSING',
      `creating the repository in ${dir} needs a git identity, and none is configured`,
      'git config --global user.name "<name>" && git config --global user.email "<email>"',
    );
  }
  if (res.status === 'error') throw new Error(res.message);
}

/**
 * The questions of a start that cannot ask (no interactive terminal): `--yes`
 * takes each default answer except creating a repository, whose consent is
 * `--init-repo`; a question with no default, or one met without its flag,
 * refuses the start. ASSUMPTION — the wording of the refusals.
 */
export function questionsWithoutTerminal(opts: { yes: boolean; initRepo: boolean }): StartQuestions {
  const ttyRequired = (question: string, flag: string): never => {
    throw new WorkspaceSelectionError(
      'TTY_REQUIRED',
      `the start needs an answer — ${question} — and there is no terminal to ask in`,
      `run it in a terminal, or pass ${flag}`,
    );
  };
  return {
    async repository(dir) {
      if (opts.initRepo) return true;
      if (opts.yes) {
        throw new WorkspaceSelectionError(
          'GIT_REPO_REQUIRED',
          `${dir} lies in no git repository; --yes does not create one`,
          'pass --init-repo to create it, or --global',
        );
      }
      return ttyRequired(`create a git repository in ${dir}?`, '--init-repo');
    },
    async gitIdentity(dir) {
      throw new WorkspaceSelectionError(
        'GIT_IDENTITY_MISSING',
        `creating the repository in ${dir} needs a git identity, and none is configured`,
        'git config --global user.name "<name>" && git config --global user.email "<email>"',
      );
    },
    async foundingPlace(root, here) {
      if (opts.yes) return 'root';
      return ttyRequired(`found the workspace in the repository root ${root} or in ${here}?`, '--yes');
    },
    async outsideProject(projectDir) {
      if (opts.yes) return 'global';
      return ttyRequired(`${projectDir} is in no workspace — open it globally?`, '--yes or --global');
    },
    async convertTarget(projectDir) {
      // Never reached: without a terminal the conversion is never the answer.
      return ttyRequired(`convert ${projectDir} into a workspace?`, '`c4s convert-to-workspace --yes`');
    },
    async chooseWorkspace() {
      return null;
    },
  };
}
