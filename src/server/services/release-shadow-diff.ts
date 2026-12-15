/**
 * 2.1.46 (M17 L2 `jssreefn`, spec-operation `shadow-diff`) — the shadow
 * comparison: what the projects of the repository become once a shadow
 * (a not-yet-accepted result of a Remote Run, a ref under `refs/runs/`) is
 * accepted.
 *
 * Computed from git alone, by the two-state delta core (`0jsqpl74`), in one of
 * two modes — the trial merge decides which, for the whole merge at once (not
 * per project):
 *   - `merge` (`pu2g4dms`, the default): the trial merge of HEAD with the tip is
 *     clean; the delta is the core on `HEAD → result tree`. Master changes made
 *     after the shadow branched are in the result tree, so they do not read as a
 *     revert; uncommitted master changes stay out, because the left side is HEAD.
 *   - `shadow-only` (`ce8plh8i`): the trial merge conflicted, or cannot run on a
 *     git older than 2.38 (`mergePreview: false`); the delta is the core on
 *     `merge-base..tip` plus the conflicted paths. A conflicted tree carries
 *     conflict markers and is never rendered.
 *
 * 2.1.121 (M56 `jssreefn`, `nemiv2qh`, L13 `n8q4uesw`): the subject is the
 * REPOSITORY. The delta is grouped by the projects of the repository the
 * shadow changes (`projects`) — a project with page and entity roots gets the
 * page and entity delta, a project with a root of kind `sources` the list of
 * its files with a difference. The membership of a path in a project is read
 * off the root registries of the repository's projects (the set R). The flags:
 * `outsideProjectFiles` (outside R and the record directories of the own
 * Remote Run and its ancestors), `releaseProjects` (the projects whose
 * release-flag roots the shadow changes — or the Remote Run's project as a
 * stand-in without content changes), `touchesReleases`, `planFiles` (every
 * plan file the shadow changes in the plans roots of R — a description of the
 * preview, never a gate). The set E and the plan exemptions are gone.
 * 2.1.149 (M56 `pd86miv4`, L13 set T): `artifactFiles` — every patch and
 * brief file the shadow changes in the roots of kinds `patches` and `briefs`
 * of R, computed like `planFiles`; a description of the preview, never a gate.
 *
 * The left side of the delta is the source of the "before" state of the deleted
 * entities (`0xvhubti`); the acceptance flags are computed on `merge-base..tip`
 * in both modes. The result is not reproducible (`856sq0nw`) — it carries the
 * tip and HEAD SHAs it was computed on.
 *
 * Read-only: no repository lock, nothing touches HEAD, the index, the working
 * tree or a ref — the trial merge writes objects only. Refusals (`22u3o5bx`):
 * `VALIDATION` (no `ref`), `GIT_UNAVAILABLE` (no repository detected — never
 * an empty delta and never the SQLite track), `SHADOW_NOT_FOUND` (no such ref,
 * no common ancestor with HEAD, or already an ancestor of HEAD). The
 * repository itself (`repoRoot`) is resolved by the process-level routes
 * (`routes/shadow-repo.ts`) before anything here runs.
 */

import nodePath from 'node:path';
import matter from 'gray-matter';
import type {
  RawDeltaFileChange,
  ShadowArtifactFile,
  ShadowDiffFile,
  ShadowDiffProject,
  ShadowDiffResponse,
  ShadowReleaseProject,
} from '../../shared/entities.js';
import type { GitRefDiff } from '../../shared/git.js';
import type { RootKind } from '../../shared/root-kinds.js';
import type { GitRepoRoot, GitService } from './git.js';
import type { DeletedEntityPayloads, DeltaRoots, TwoStateDelta } from './git-two-state-delta.js';
import { DomainError } from './tags.js';
import { isPathWithin } from '../workspace/registry.js';
import { homeRunsDir } from '../workspace/home-workspace.js';
import { RUN_RECORD_FILE, viewOf } from '../runs/run-read.js';
import { runIdOfShadow } from '../runs/run-record-proposals.js';
import { readRemoteRunTask } from '../runs/remote-run-registry.js';
import { isPlanArtifactKind } from '../../shared/runs.js';

/**
 * 2.1.121 (M56 L13 `n8q4uesw`): one root of a project's registry, as the
 * comparison reads it — by its KIND, never by an id or a dir. `dir` is
 * ABSOLUTE and realpath'd; `release` — does the root's kind carry the
 * `release` flag (the `releases` root itself does not count); `excludes` —
 * the root's namespace (a root of kind `sources` at `.` excludes
 * `.claude4spec`, `.git`, …), asked with the path relative to `dir`.
 */
export interface ShadowScopeRoot {
  rootId: string;
  kind: RootKind;
  dir: string;
  release: boolean;
  excludes?: (relPath: string) => boolean;
}

/**
 * 2.1.121 (M56 `jssreefn`, `n8q4uesw`): one project of the repository — the
 * set R is the union of their roots. `kind: 'files'` for a project with a root
 * of kind `sources` (its group is the list of files with a difference),
 * `'spec'` otherwise. `delta` — the project's two-state delta between two
 * states of the repository, over its own release roots (the same roots its
 * release diff reads), collecting the "before" payloads of the deleted
 * entities into `before`; `null` when git cannot list the files.
 */
export interface ShadowScopeProject {
  projectId: string;
  projectName: string;
  kind: 'spec' | 'files';
  roots: readonly ShadowScopeRoot[];
  delta(left: string, right: string, repo: GitRepoRoot, before: DeletedEntityPayloads): Promise<TwoStateDelta | null>;
}

/** Where the comparison looks — resolved by the release service from the root registries. */
export interface ShadowDiffScope {
  /**
   * The roots of THIS project's release delta (the release-flag roots plus the
   * `releases` root as pathspecs) — read by the strict pending-changes test of
   * the acceptance.
   */
  roots: DeltaRoots;
  /** EVERY registry root of THIS project, with its kind and its absolute, realpath'd dir — read by the acceptance. */
  registryRoots: ReadonlyArray<{ kind: RootKind; dir: string }>;
  /**
   * 2.1.64 (`nemiv2qh`): the home directory of the workspace, `null` when the
   * workspace has none — the precondition of the exemption of the own Remote
   * Run's record directory (`ownRunRecordDir`).
   */
  workspaceHome: string | null;
  /** 2.1.100 (M56 → M31): the ids of the projects of this instance's workspace — the projects a shadow's `plan` may point at. */
  workspaceProjectIds: ReadonlySet<string>;
  /** 2.1.121: the display names of the workspace's projects, by id — the name of the stand-in release project. */
  workspaceProjectNames: ReadonlyMap<string, string>;
  /** The id of the project whose service built the scope, `null` when unwired. */
  projectId: string | null;
  /**
   * 2.1.110 (M28 `88mvpxhp`): the roots of kind `plans` of the workspace's
   * projects — each with its project, its root id and its ABSOLUTE realpath'd
   * dir; also those of projects whose context is not built. Read by the plan
   * admission of the shadow list (`shadowAdmittedByPlans`), restricted to the
   * repository.
   */
  planRoots: ReadonlyArray<ShadowPlanRoot>;
  /**
   * 2.1.121 (M56 L13 `n8q4uesw`): the projects of the repository whose roots
   * make the set R — the built projects of the workspace (a project whose
   * context is not built yet is not in it).
   */
  projects: ReadonlyArray<ShadowScopeProject>;
}

/** 2.1.110: one root of kind `plans` of a workspace project. */
export interface ShadowPlanRoot {
  projectId: string;
  rootId: string;
  /** ABSOLUTE, realpath'd. */
  dir: string;
}

/** 2.1.110 (dto `shadow-diff-response`, field `planFiles`): one item of the answer. */
export type ShadowPlanFile = ShadowDiffResponse['planFiles'][number];

/**
 * 2.1.64 (M17 L2 `nemiv2qh`, `rnwev4kg`): the exemption of the record directory
 * of the shadow's OWN Remote Run. A shadow whose id has the form `<runId>/work`, in a
 * workspace with a home directory, may change `<home>/.claude4spec/runs/<runId>/`
 * (2.1.116: the directory holds only the record file `run.json`) without those
 * paths counting as `outsideProjectFiles`. The
 * home's place in the repository is computed by M28 (`workspaceHomePath`,
 * `tmrix8ji`); a home outside the repository has no path a shadow could change.
 * Returns the ABSOLUTE exempted directory under `rootPath`, or `null` when the
 * exemption does not apply. The record directory of another `runId` is never
 * exempted.
 */
export async function ownRunRecordDir(
  git: Pick<GitService, 'workspaceHomePath'>,
  shadowId: string,
  workspaceHome: string | null,
  rootPath: string,
): Promise<string | null> {
  const match = /^([^/]+)\/work$/.exec(shadowId);
  if (!match || workspaceHome === null) return null;
  const runId = match[1]!;
  if (runId === '.' || runId === '..') return null;
  const homeRel = await git.workspaceHomePath(workspaceHome);
  if (homeRel === null) return null;
  return nodePath.join(homeRunsDir(nodePath.join(rootPath, homeRel)), runId);
}

/**
 * A runId usable as one directory name under `runs/` — never a path. Deliberately
 * NOT `RUN_ID_PATTERN` (M55 `run-id.ts`): that is the rule for a runId this master
 * mints and sends, while this guard reads a `parentRunId` from a record written by
 * the runner and only has to keep it a single path segment (see decisions.md,
 * u3 rev-0001).
 */
const isRecordDirName = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id !== '.' && id !== '..' && !/[/\\\0]/.test(id);

/** `parentRunId` of the Run record `text`, or `null` when the record has no readable one. */
function parentRunIdOf(text: string | null): string | null {
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as { parentRunId?: unknown } | null;
    const parent = record && typeof record === 'object' ? record.parentRunId : undefined;
    return isRecordDirName(parent) ? parent : null;
  } catch {
    return null;
  }
}

/**
 * 2.1.68 (M56 `arybnj78`, `cd3mxjn7`): the record directories a shadow may
 * change without them counting as `outsideProjectFiles` — the own Remote
 * Run's (`ownRunRecordDir`) and, for the shadow of a CONTINUATION Run, its
 * ancestors'. The chain of ancestors is read in the shadow's tip: the
 * `parentRunId` of the own Run's record, then the `parentRunId` of each
 * ancestor's record, in the same tip (`c4s-runner` dto `run-record`); it ends
 * at a record without a readable `parentRunId` (or at a cycle). An ancestor's
 * directory is exempted only when it is IDENTICAL in the shadow's tip and in
 * the ancestor's tip — the newest commit of the shadow's history whose
 * subject is `run <ancestor runId>: <outcome>` (`c4s-runner`
 * `modules/M07-run-execution.md` #6srvj765), so the rule holds after the
 * ancestor's ref is gone. An ancestor's directory changed after its tip, one
 * whose tip is not in the history, a Run outside the chain and a record
 * without a readable `parentRunId` stay in `outsideProjectFiles`. ABSOLUTE
 * directories, the own one first; `[]` when the own exemption does not apply
 * (no `<runId>/work` id, no home, home outside the repository).
 */
export async function exemptRecordDirs(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile' | 'commitBySubjectPrefix' | 'treeEntrySha'>,
  shadow: { id: string; tipSha: string },
  workspaceHome: string | null,
  repo: GitRepoRoot & { rootPath: string },
): Promise<string[]> {
  const own = await ownRunRecordDir(git, shadow.id, workspaceHome, repo.rootPath);
  if (own === null) return [];
  const runsDir = nodePath.dirname(own);
  const dirs = [own];
  const seen = new Set([nodePath.basename(own)]);
  let current = nodePath.basename(own);
  for (;;) {
    const parent = parentRunIdOf(await git.showFile(shadow.tipSha, nodePath.join(runsDir, current, RUN_RECORD_FILE), repo));
    if (parent === null || seen.has(parent)) break;
    seen.add(parent);
    const dir = nodePath.join(runsDir, parent);
    const parentTip = await git.commitBySubjectPrefix(shadow.tipSha, `run ${parent}: `, repo);
    if (parentTip !== null) {
      const [inShadow, inParent] = await Promise.all([
        git.treeEntrySha(shadow.tipSha, dir, repo),
        git.treeEntrySha(parentTip, dir, repo),
      ]);
      if (inShadow !== null && inShadow === inParent) dirs.push(dir);
    }
    current = parent;
  }
  return dirs;
}

/**
 * 2.1.116 (M55 `j8svkkoq`): the `task` of a Remote Run record `text`, read by
 * THE one reading rule (`readRemoteRunTask`) — `null` for a missing record, a
 * record that is no JSON object, and a record without a readable `task`.
 */
function recordTask(text: string | null): NonNullable<ReturnType<typeof readRemoteRunTask>> | null {
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as unknown;
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return null;
    return readRemoteRunTask((record as { task?: unknown }).task);
  } catch {
    return null;
  }
}

/** The states of the workflow run at the loop's exit the comparison reports (dto `shadow-diff-response` `runState`). */
const SHADOW_RUN_STATES: ReadonlySet<string> = new Set(['waiting', 'interrupted', 'done']);
/** The stop signals the comparison reports (dto `shadow-diff-response` `stopSignal`). */
const SHADOW_STOP_SIGNALS: ReadonlySet<string> = new Set(['deadline', 'cancel']);

/**
 * 2.1.176 (M56 `7mnfazxx`, M55 `j8svkkoq`): the state of the Remote Run's
 * workflow run read off its record `text` in the shadow tip, by THE reading
 * rule of a Run record (`viewOf`, as `get_run` answers from a record):
 * `runState` — the handoff's state at the loop's exit (`waiting`,
 * `interrupted`, `done`), only when the record carries a handoff giving one;
 * `stopSignal` — `deadline` or `cancel`, only when the record carries it. A
 * missing or unreadable record gives neither — never an error.
 * ASSUMPTION:dev-5601 — a value outside the DTO's union is left out, not reported verbatim.
 */
function recordRunState(text: string | null): {
  runState?: NonNullable<ShadowDiffResponse['runState']>;
  stopSignal?: NonNullable<ShadowDiffResponse['stopSignal']>;
} {
  if (text === null) return {};
  try {
    const record = JSON.parse(text) as unknown;
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return {};
    const view = viewOf('', 'record', record as Record<string, unknown>, 'finished');
    const out: ReturnType<typeof recordRunState> = {};
    const runState = view.handoff?.runState;
    if (runState !== undefined && SHADOW_RUN_STATES.has(runState)) {
      out.runState = runState as NonNullable<ShadowDiffResponse['runState']>;
    }
    if (view.stopSignal !== undefined && SHADOW_STOP_SIGNALS.has(view.stopSignal)) {
      out.stopSignal = view.stopSignal as NonNullable<ShadowDiffResponse['stopSignal']>;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The entry plan a Remote Run record `text` names (2.1.116, M56 `1kvkuthm`):
 * the artifact of its `task` of kind `plan` in the Remote Run's project, only
 * with a plan-screen slug (no `/`, ends in `.md`) and a project of the
 * workspace; `null` otherwise.
 */
function recordPlan(
  text: string | null,
  workspaceProjectIds: ReadonlySet<string>,
): { projectId: string; path: string } | null {
  const task = recordTask(text);
  if (!task || !isPlanArtifactKind(task.artifactKind)) return null;
  const { projectId, artifactProjectId, artifactPath } = task;
  if (projectId === null || artifactProjectId !== projectId || artifactPath === null) return null;
  if (artifactPath.includes('/') || !artifactPath.endsWith('.md')) return null;
  if (!workspaceProjectIds.has(projectId)) return null;
  return { projectId, path: artifactPath };
}

/**
 * 2.1.100 (M56 `1kvkuthm`, dto `shadow-diff-response` `plan`): the entry plan
 * of the Remote Run that produced the shadow, read IN THE SHADOW TIP — never
 * from the local Run registry. `null` — never an error — when the shadow is
 * not a Remote Run's or its record names no plan (`recordPlan`).
 */
export async function shadowRunPlan(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string },
  workspaceHome: string | null,
  repo: GitRepoRoot & { rootPath: string },
  workspaceProjectIds: ReadonlySet<string>,
): Promise<{ projectId: string; path: string } | null> {
  return recordPlan(await shadowRunRecord(git, shadow, workspaceHome, repo), workspaceProjectIds);
}

/**
 * The raw text of the own Remote Run's record in the shadow tip
 * (`<home>/.claude4spec/runs/<runId>/run.json`), read on the conditions of the
 * entry plan (M56 `1kvkuthm`): a `<runId>/work` id with a runId of the
 * runner's pattern, a workspace home inside the repository. `null` — never an
 * error — otherwise, and for a missing record.
 */
export async function shadowRunRecord(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string },
  workspaceHome: string | null,
  repo: GitRepoRoot & { rootPath: string },
): Promise<string | null> {
  try {
    if (runIdOfShadow(shadow.id) === null) return null;
    const dir = await ownRunRecordDir(git, shadow.id, workspaceHome, repo.rootPath);
    if (dir === null) return null;
    return await git.showFile(shadow.tipSha, nodePath.join(dir, RUN_RECORD_FILE), repo);
  } catch {
    return null;
  }
}

/**
 * The parsed header and the raw body of a markdown file: the header is the
 * leading `---` block parsed as YAML (an object, or `null` when there is no
 * block or it does not parse to one); the body is everything after the
 * closing fence, byte for byte.
 */
function splitHeader(text: string): { header: Record<string, unknown>; body: string } | null {
  const m = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return null;
  try {
    // `{}` as options bypasses gray-matter's string-keyed cache (shared mutable objects).
    const data = matter(`---\n${m[1] ?? ''}\n---\n`, {}).data as unknown;
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    return { header: { ...(data as Record<string, unknown>) }, body: text.slice(m[0].length) };
  } catch {
    return null;
  }
}

/**
 * 2.1.116 (M28 `88mvpxhp`): the project of the Remote Run whose own record is
 * `text`, when its `task` carries an artifact of kind `plan`; `null` for an
 * artifact of another kind (e.g. `brief`), a task without an artifact and a
 * missing or unreadable record — the gate of the plan admission of the
 * shadow list.
 */
function planTaskRun(text: string | null): { projectId: string | null } | null {
  const task = recordTask(text);
  if (!task || !isPlanArtifactKind(task.artifactKind)) return null;
  return { projectId: task.projectId };
}

/** The value of `applied` in the parsed header of a plan file — `undefined` without the key (or without a readable header). */
function appliedOf(text: string): unknown {
  const parsed = splitHeader(text);
  return parsed && 'applied' in parsed.header ? parsed.header.applied : undefined;
}

/** The title of a plan file: its header's `title`, else its file name without `.md`. */
function planTitle(text: string | null, abs: string): string {
  const title = text === null ? undefined : splitHeader(text)?.header.title;
  return typeof title === 'string' && title.length > 0 ? title : nodePath.basename(abs, '.md');
}

/** Does `root` hold the ABSOLUTE path `abs` — inside its dir and inside its namespace? */
function rootHolds(root: ShadowScopeRoot, abs: string): boolean {
  if (!isPathWithin(root.dir, abs)) return false;
  if (!root.excludes) return true;
  const rel = nodePath.relative(root.dir, abs).split(nodePath.sep).join('/');
  return rel === '' || !root.excludes(rel);
}

/**
 * 2.1.121 (M56 L13 set R): the project and the root of the repository's
 * projects holding the ABSOLUTE path `abs` — the deepest root holding it
 * (roots are never nested inside one project but a code root at `.` contains
 * the dirs of the others; its namespace excludes them) — or `null` outside R.
 */
export function shadowPathOwner(
  projects: ReadonlyArray<ShadowScopeProject>,
  abs: string,
): { project: ShadowScopeProject; root: ShadowScopeRoot } | null {
  let best: { project: ShadowScopeProject; root: ShadowScopeRoot } | null = null;
  for (const project of projects) {
    for (const root of project.roots) {
      if (!rootHolds(root, abs)) continue;
      if (!best || root.dir.length > best.root.dir.length) best = { project, root };
    }
  }
  return best;
}

/** `abs` relative to `rootPath`, with `/` separators — the form of `outsideProjectFiles` and `planFiles`. */
function repoRelative(rootPath: string, abs: string): string {
  return nodePath.relative(rootPath, abs).split(nodePath.sep).join('/');
}

/**
 * 2.1.110 (M28 `dadc3w49`, `88mvpxhp`): the plan admission of the shadow
 * list — is `shadow`, whose diff `merge-base..tip` does not touch the
 * release-flag roots of any project of the repository, still listed because
 * it carries plan files the acceptance brings in with it (the items of the
 * comparison's `planFiles`, M56 `zafy2bde`)? 2.1.121 (M28 `88mvpxhp`):
 * `true` only when both hold:
 *   - it is a Remote Run shadow: a `<runId>/work` id whose own Remote Run's
 *     record in the tip has a `task` carrying an artifact of kind `plan` — an
 *     artifact of another kind and a missing or unreadable record are no
 *     admission;
 *   - its diff touches a plan file in a root of kind `plans` of a project of
 *     the repository (`scope.planRoots` lying in `rootPath`, and the plans
 *     roots of `scope.projects`). No exemption, no set E: any change of a plan
 *     file — an addition, a modification, a deletion — admits it.
 * The record directory alone admits nothing. A failed `git diff` → `false`.
 * ASSUMPTION:dev-1101 — a plan file is a `.md` file.
 */
export async function shadowAdmittedByPlans(
  git: Pick<GitService, 'diffRefs' | 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'workspaceHome' | 'planRoots'> & Partial<Pick<ShadowDiffScope, 'projects'>>,
  rootPath: string,
): Promise<boolean> {
  const repo = { detected: true, rootPath } as const;
  const run = planTaskRun(await shadowRunRecord(git, shadow, scope.workspaceHome, repo));
  if (!run) return false;
  const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [rootPath], repo);
  if (!shadowFiles || shadowFiles.files.length === 0) return false;
  const planDirs = [
    ...scope.planRoots.map((root) => root.dir),
    ...(scope.projects ?? []).flatMap((p) => p.roots.filter((r) => r.kind === 'plans').map((r) => r.dir)),
  ].filter((dir) => isPathWithin(rootPath, dir));
  return shadowFiles.files.some((f) => f.path.endsWith('.md') && planDirs.some((dir) => isPathWithin(dir, f.path)));
}

export interface ShadowDiffDeps {
  git: Pick<
    GitService,
    | 'probeRepo'
    | 'resolveShadow'
    | 'mergeTree'
    | 'listCommits'
    | 'diffRefs'
    | 'showFile'
    | 'workspaceHomePath'
    | 'commitBySubjectPrefix'
    | 'treeEntrySha'
  >;
  scope: () => ShadowDiffScope;
}

/**
 * 2.1.121 (M56 `nemiv2qh`, L13 `n8q4uesw` gated behavior (3), (4)): the two
 * content flags of the acceptance over the ABSOLUTE paths a shadow changes
 * (`merge-base..tip`): `outsideProjectFiles` — the paths outside the set R
 * (every root of the repository's projects), repository-relative and sorted;
 * `touchesReleases` — a path inside a root of kind `releases` of any project
 * of R. `exemptDirs` (`exemptRecordDirs`) — the record directories of the own
 * Remote Run and its ancestors: a path inside one of them is not outside.
 * Shared by the comparison and by the acceptance's guards, so both read the
 * same flags off the same paths.
 */
export function acceptanceFlags(
  absPaths: readonly string[],
  projects: ReadonlyArray<ShadowScopeProject>,
  rootPath: string,
  exemptDirs: readonly string[] = [],
): { outsideProjectFiles: string[]; touchesReleases: boolean } {
  const outside = new Set<string>();
  let touchesReleases = false;
  for (const abs of absPaths) {
    if (exemptDirs.some((dir) => isPathWithin(dir, abs))) continue;
    const owner = shadowPathOwner(projects, abs);
    if (!owner) outside.add(repoRelative(rootPath, abs));
    else if (owner.root.kind === 'releases') touchesReleases = true;
  }
  return { outsideProjectFiles: [...outside].sort(), touchesReleases };
}

/** git's status letter → the `status` of `planFiles` / `files`. */
const FILE_STATUS: Record<GitRefDiff['files'][number]['status'], ShadowDiffFile['status']> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
};

/**
 * 2.1.121 (M56 `zafy2bde`, dto `shadow-diff-response` `planFiles`): every
 * plan file the shadow adds, modifies, deletes or moves in a root of kind
 * `plans` of a project of R (the deepest root holding the path, by the KIND).
 * `entryPlan: true` on the entry plan's file (`plan`, M56 `1kvkuthm`: the
 * file `path` in a plans root of the plan's project); `entryPlanFlag: true`
 * when its change sets `applied` to `true` (from `false`, from no key, or on
 * an addition). The title off the tip side, the base side for `deleted`.
 * Sorted by `path`. ASSUMPTION:dev-1101 — a plan file is a `.md` file.
 */
async function shadowPlanFiles(
  git: Pick<GitService, 'showFile'>,
  shadow: { tipSha: string; baseSha: string },
  projects: ReadonlyArray<ShadowScopeProject>,
  repo: GitRepoRoot & { rootPath: string },
  changed: GitRefDiff['files'],
  plan: { projectId: string; path: string } | null,
): Promise<ShadowPlanFile[]> {
  const out: ShadowPlanFile[] = [];
  for (const file of changed) {
    if (!file.path.endsWith('.md')) continue;
    const owner = shadowPathOwner(projects, file.path);
    if (!owner || owner.root.kind !== 'plans') continue;
    const status = FILE_STATUS[file.status];
    const [before, after] = await Promise.all([
      status === 'added' ? Promise.resolve(null) : git.showFile(shadow.baseSha, file.path, repo),
      status === 'deleted' ? Promise.resolve(null) : git.showFile(shadow.tipSha, file.path, repo),
    ]);
    const entryPlan =
      plan !== null && plan.projectId === owner.project.projectId && file.path === nodePath.join(owner.root.dir, plan.path);
    const flag = entryPlan && after !== null && appliedOf(after) === true && (before === null || appliedOf(before) !== true);
    out.push({
      projectId: owner.project.projectId,
      rootId: owner.root.rootId,
      path: repoRelative(repo.rootPath, file.path),
      title: planTitle(after ?? before, file.path),
      status,
      ...(entryPlan ? { entryPlan: true } : {}),
      ...(flag ? { entryPlanFlag: true } : {}),
    });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * 2.1.149 (M56 `pd86miv4`, L13 set T, dto `shadow-diff-response`
 * `artifactFiles`): every patch and brief file the shadow adds, modifies,
 * deletes or moves in a root of kind `patches` or `briefs` of a project of R
 * (the deepest root holding the path, recognised by its KIND — never by an id
 * or a dir). T ⊂ C, so none of them is in `outsideProjectFiles`. A move
 * carries no source path (the file preview gives it). Sorted by `path`.
 */
function shadowArtifactFiles(
  projects: ReadonlyArray<ShadowScopeProject>,
  rootPath: string,
  changed: GitRefDiff['files'],
): ShadowArtifactFile[] {
  const out: ShadowArtifactFile[] = [];
  for (const file of changed) {
    const owner = shadowPathOwner(projects, file.path);
    if (!owner) continue;
    const rootKind = owner.root.kind;
    if (rootKind !== 'patches' && rootKind !== 'briefs') continue;
    out.push({
      projectId: owner.project.projectId,
      rootId: owner.root.rootId,
      rootKind,
      path: repoRelative(rootPath, file.path),
      status: FILE_STATUS[file.status],
    });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/** What `shadowContentFlags` reads off `merge-base..tip`. */
export interface ShadowContentFlags {
  outsideProjectFiles: string[];
  touchesReleases: boolean;
  planFiles: ShadowPlanFile[];
  /** 2.1.149 (M56 `pd86miv4`): the patch and brief files the shadow changes. */
  artifactFiles: ShadowArtifactFile[];
  releaseProjects: ShadowReleaseProject[];
  /** The ids of the projects of R the shadow changes, in the order of `scope.projects`. */
  touchedProjectIds: string[];
  /** The entry plan of the Remote Run (`plan`, M56 `1kvkuthm`), `null` without one. */
  plan: { projectId: string; path: string } | null;
  /** 2.1.176 (M56 `7mnfazxx`): the workflow run's state off the record's handoff; absent without one. */
  runState?: NonNullable<ShadowDiffResponse['runState']>;
  /** 2.1.176 (M56 `7mnfazxx`): the record's stop signal; absent when none went. */
  stopSignal?: NonNullable<ShadowDiffResponse['stopSignal']>;
}

/**
 * The content flags of the acceptance (`nemiv2qh`) of the shadow `shadow`,
 * read off its own change `merge-base..tip` over the whole repository, with
 * the exemption of the record directories of the own Remote Run and its
 * ancestors (`exemptRecordDirs`). Shared by the comparison and (M56
 * `upfhq49v`) by the file preview, which refuses a path outside the
 * `outsideProjectFiles` and the `planFiles` computed here at the moment of its
 * read. A failed `git diff` is a server fault (`Error`).
 *
 * 2.1.121 (M56 `nemiv2qh`): also `releaseProjects` — the projects of R whose
 * release-flag roots (the `releases` root is none) the shadow changes; with
 * none, the Remote Run's project (the `projectId` of the `task` of the own
 * record in the tip, a project of the workspace) with `noContentChanges`; with
 * no readable record, `[]`. And `touchedProjectIds` — the projects of R
 * holding a changed path: the groups of the comparison.
 */
export async function shadowContentFlags(
  git: Pick<GitService, 'diffRefs' | 'workspaceHomePath' | 'showFile' | 'commitBySubjectPrefix' | 'treeEntrySha'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'workspaceHome' | 'workspaceProjectIds' | 'workspaceProjectNames' | 'projects'>,
  rootPath: string,
): Promise<ShadowContentFlags> {
  const repo = { detected: true, rootPath } as const;
  const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [rootPath], repo);
  if (!shadowFiles) throw gitFailed('the files of the shadow could not be read');
  const changedPaths = shadowFiles.files.map((f) => f.path);
  const exemptDirs = await exemptRecordDirs(git, shadow, scope.workspaceHome, repo);
  const flags = acceptanceFlags(changedPaths, scope.projects, rootPath, exemptDirs);

  const touched = new Set<string>();
  const releasing = new Set<string>();
  for (const abs of changedPaths) {
    if (exemptDirs.some((dir) => isPathWithin(dir, abs))) continue;
    const owner = shadowPathOwner(scope.projects, abs);
    if (!owner) continue;
    touched.add(owner.project.projectId);
    if (owner.root.release && owner.root.kind !== 'releases') releasing.add(owner.project.projectId);
  }

  const record = await shadowRunRecord(git, shadow, scope.workspaceHome, repo);
  const plan = recordPlan(record, scope.workspaceProjectIds);
  const planFiles = await shadowPlanFiles(git, shadow, scope.projects, repo, shadowFiles.files, plan);
  const artifactFiles = shadowArtifactFiles(scope.projects, rootPath, shadowFiles.files);

  let releaseProjects: ShadowReleaseProject[] = scope.projects
    .filter((p) => releasing.has(p.projectId))
    .map((p) => ({ projectId: p.projectId, projectName: p.projectName }));
  if (releaseProjects.length === 0) {
    // The stand-in: the Remote Run's project, so an acceptance always ends with a release.
    const runProjectId = recordTask(record)?.projectId ?? null;
    if (runProjectId !== null && scope.workspaceProjectIds.has(runProjectId)) {
      const name =
        scope.projects.find((p) => p.projectId === runProjectId)?.projectName ??
        scope.workspaceProjectNames.get(runProjectId) ??
        runProjectId;
      releaseProjects = [{ projectId: runProjectId, projectName: name, noContentChanges: true }];
    }
  }

  return {
    ...flags,
    planFiles,
    artifactFiles,
    releaseProjects,
    touchedProjectIds: scope.projects.filter((p) => touched.has(p.projectId)).map((p) => p.projectId),
    plan,
    // 2.1.176 (M56 `7mnfazxx`): from the same record in the tip as the entry plan.
    ...recordRunState(record),
  };
}

/** `GIT_UNAVAILABLE` (400) — also raised when no git service is wired, or no repository lies under `repoRoot`. */
export function gitUnavailable(): DomainError {
  return new DomainError(
    'GIT_UNAVAILABLE',
    'The shadow comparison is computed from git only, and no repository was detected.',
    'Make sure the projects live in a git repository and name its root in repoRoot.',
  );
}

/** `VALIDATION` unless `ref` is a non-empty string — checked before anything touches git. */
export function requireShadowRef(ref: unknown): asserts ref is string {
  if (typeof ref !== 'string' || ref.length === 0) {
    throw new DomainError(
      'VALIDATION',
      "Query parameter 'ref' is required: the shadow id (the ref name without the refs/runs/ prefix).",
    );
  }
}

/** A git command failed under a detected repository — a server fault, not a refusal of the request. */
function gitFailed(what: string): Error {
  return new Error(`The shadow comparison failed: ${what}.`);
}

/**
 * The `files` group of a project with a code root: its delta's `files` dimension, repository-relative.
 * 2.1.139 (M56 `pxj5amp1`): also read by the file preview, which accepts the paths of these groups.
 */
export function filesOfDelta(project: ShadowScopeProject, files: readonly RawDeltaFileChange[], rootPath: string): ShadowDiffFile[] {
  const out: ShadowDiffFile[] = [];
  for (const change of files) {
    const root = project.roots.find((r) => r.rootId === change.rootId);
    const abs = root ? nodePath.join(root.dir, change.path) : nodePath.join(rootPath, change.path);
    const status: ShadowDiffFile['status'] = change.op === 'create' ? 'added' : change.op === 'delete' ? 'deleted' : 'modified';
    out.push({ path: repoRelative(rootPath, abs), status });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * The shadow comparison of the shadow `ref` (its ref name without `refs/runs/`)
 * with the master. Throws the refusals above as `DomainError`s; a git failure
 * under a detected repository is a plain `Error` (500).
 */
export async function computeShadowDiff(deps: ShadowDiffDeps, ref: unknown): Promise<ShadowDiffResponse> {
  requireShadowRef(ref);

  // ONE repository probe, handed to every primitive below (and to the core).
  const repo = await deps.git.probeRepo();
  if (!repo?.rootPath) throw gitUnavailable();
  const rootPath = repo.rootPath;

  // 2.1.68: with the supersession (M28 `dadc3w49`) — a superseded shadow is
  // compared like any other, and the answer carries its `supersededBy`.
  // 2.1.97 (M56 `r1eeccsx`): a shadow without `supersededBy` carries its
  // `rejectSet` — read off the same supersession of the repository's shadow
  // list (the cost of the list, about n+1 git calls, M28 `ng0h4t5o`).
  const shadow = await deps.git.resolveShadow(ref, repo, { supersession: true, rejectSet: true });
  if (!shadow) {
    throw new DomainError(
      'SHADOW_NOT_FOUND',
      `No shadow '${ref}' to compare: the ref does not exist under refs/runs/, has no common ancestor with HEAD, or is already contained in HEAD (accepted).`,
      'List the shadows with GET /api/git/shadows.',
    );
  }
  const { tipSha, baseSha, headSha, masterAhead } = shadow;

  const merged = await deps.git.mergeTree(headSha, tipSha, repo);
  if (!merged) throw gitUnavailable();
  // ASSUMPTION:dev-4601 — a trial merge that FAILS on a supported git is a
  // server fault (500), not a silent fall to `shadow-only`.
  if (merged.status === 'error') throw gitFailed('the trial merge (git merge-tree) failed');

  const mode: ShadowDiffResponse['mode'] = merged.status === 'clean' ? 'merge' : 'shadow-only';
  const [left, right] = merged.status === 'clean' ? [headSha, merged.tree] : [baseSha, tipSha];
  const scope = deps.scope();

  const [flags, commits] = await Promise.all([
    // The flags read the shadow's own change, `merge-base..tip`, over the whole repository.
    shadowContentFlags(deps.git, shadow, scope, rootPath),
    deps.git.listCommits(baseSha, tipSha, repo),
  ]);
  if (!commits) throw gitFailed('the commits of the shadow could not be read');

  // The conflicted paths of the trial merge (repository-relative); `[]` in `merge` mode.
  const conflicts = merged.status === 'conflicts' ? merged.files.map((f) => f.path) : [];
  // 2.1.139 (M56 `jssreefn`): each conflicted path goes to the group of the
  // project whose roots hold it (the deepest root, as for the groups); a path
  // outside every project stays only in the top-level list.
  const conflictsByProject = new Map<string, string[]>();
  for (const rel of conflicts) {
    const owner = shadowPathOwner(scope.projects, nodePath.join(rootPath, rel));
    if (!owner) continue;
    const list = conflictsByProject.get(owner.project.projectId) ?? [];
    list.push(rel);
    conflictsByProject.set(owner.project.projectId, list);
  }

  // The groups: one per project of R the shadow changes, each over its own roots.
  const touched = new Set(flags.touchedProjectIds);
  const projects: ShadowDiffProject[] = [];
  for (const project of scope.projects) {
    if (!touched.has(project.projectId)) continue;
    const before: DeletedEntityPayloads = {};
    const delta = await project.delta(left, right, repo, before);
    if (!delta) throw gitFailed(`the file list of the delta of the project '${project.projectId}' could not be read`);
    const projectConflicts = conflictsByProject.get(project.projectId) ?? [];
    if (project.kind === 'files') {
      projects.push({
        projectId: project.projectId,
        projectName: project.projectName,
        kind: 'files',
        conflicts: projectConflicts,
        files: filesOfDelta(project, delta.files, rootPath),
      });
    } else {
      projects.push({
        projectId: project.projectId,
        projectName: project.projectName,
        kind: 'spec',
        conflicts: projectConflicts,
        entities: delta.entities,
        pages: delta.pages,
        before: before as NonNullable<ShadowDiffProject['before']>,
      });
    }
  }

  const { outsideProjectFiles, touchesReleases, planFiles, artifactFiles, releaseProjects, plan, runState, stopSignal } = flags;
  return {
    mode,
    shadow: { id: shadow.id, tipSha },
    ...(shadow.supersededBy ? { supersededBy: shadow.supersededBy } : {}),
    ...(!shadow.supersededBy && shadow.rejectSet ? { rejectSet: shadow.rejectSet } : {}),
    ...(plan ? { plan } : {}),
    ...(runState ? { runState } : {}),
    ...(stopSignal ? { stopSignal } : {}),
    planFiles,
    artifactFiles,
    head: { sha: headSha },
    base: { sha: baseSha },
    masterAhead,
    conflicts,
    mergePreview: merged.status !== 'unsupported',
    outsideProjectFiles,
    releaseProjects,
    touchesReleases,
    commits,
    projects,
  };
}
