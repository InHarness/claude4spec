/**
 * 2.1.113 — M66 (Workflow Runs) — the commit scope and the base posture
 * (M66 `0funew1v`, `surkms5e`).
 *
 * 2.1.121 (M66 `0funew1v`, `g7e2ozoz`): what a run commits is no longer the
 * declaration's — the start commit takes the whole project, a step commit the
 * files changed in its turn. The scope below names the run file and the
 * records directory every read leaves out; its `paths` (the whole tree, or
 * the roots of a declaration that still names `Ścieżki`) only narrow the
 * reading of `get_run_diff`. The roots come from the registry's answers,
 * never from a list of directories (no-hardcode assert).
 *
 * 2.1.116 (M66 `0funew1v`): the directory of the Remote Run records (M31
 * `t97gncju`) lies outside the commit scope and outside the cleanliness check
 * of every workflow, also with `całe drzewo bez ignorowanych` — its path comes
 * from the description of the home directory (`WorkflowStartContext.remoteRunRecordsDir`).
 *
 * The base posture:
 *  - precondition of a step: HEAD is the run's last commit or a descendant of
 *    it whose commits since then touch none of the run's files (2.1.116, a
 *    general rule, {@link headFollowsRun}; 2.1.121: the run's files are the run
 *    file and the files the run's commits changed since `baseSha`, the start
 *    commit aside, {@link runFilesPaths}). 2.1.121 (M66 `surkms5e`):
 *    the cleanliness of the tree is the precondition of no step — the start
 *    commit takes the project's changes, and the changes of the other
 *    projects of the repository stay uncommitted;
 *  - after a role: a change of a file in the tree (ignored files and the
 *    Remote Run records directory aside) after the planning role or a step's
 *    assessing role, or a new commit after ANY role, is `waiting:
 *    unclear-state`; a change after the whole assessment belongs to its turn
 *    and enters the next commit of the run (2.1.121, M66 `g7e2ozoz`);
 *  - the workflow adds conditions and exceptions in its `Postura` field;
 *  - the engine never undoes anything.
 *
 * 2.1.121 (M66 `vhzwphy5`, `g7e2ozoz`) — the tree snapshot: every path of the
 * repository changed against HEAD and every untracked, not ignored one, each
 * with a fingerprint of its content, the run file and the records directory
 * left out ({@link takeTreeSnapshot}). The files changed in a turn are the
 * difference of the tree against the snapshot taken before the turn
 * ({@link filesChangedSince}), in any project of the repository.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import { STEP_BASE, STEP_START, WORKFLOW_RUNS_KIND, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { RootKind } from '../../shared/root-kinds.js';
import type { WorkflowDeclaration, WorkflowRoleKind, WorkflowStartContext } from './declaration.js';
import { commitsChangedPaths, headFollows, headSha, lastRunCommit, repoRelative, runCommits, workflowTree, type WorkflowTreeReader } from './run-git.js';
import { workflowRunRelPath } from './run-file.js';

/** The commit scope of one run, as repository-relative POSIX paths. */
export interface WorkflowCommitScopePaths {
  /** The paths of the scope (`.` for the whole tree). */
  paths: string[];
  /** The run file, repository-relative. */
  runFile: string;
  /**
   * 2.1.116 (M66 `0funew1v`): repository-relative paths under the scope that
   * never belong to it — the directory of the Remote Run records.
   */
  excluded: string[];
}

/**
 * The scope of a run of `decl` in the project: the run file, the records
 * directory left out of every read, and the paths — the whole tree, or (a
 * declaration that still names `Ścieżki`) its roots plus the `workflow-runs`
 * roots. A root outside the repository is left out. 2.1.121: no commit is
 * made of `paths`; they narrow only the reading of `get_run_diff`.
 *
 * 2.1.129 (M66 `g7e2ozoz`): a run of a workflow description has no
 * declaration — `decl` `null` (or omitted) is the whole tree, the run file and
 * the records directory left out.
 */
export function commitScopePaths(
  decl: Pick<WorkflowDeclaration, 'commitScope'> | null | undefined,
  ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'repoRoot' | 'remoteRunRecordsDir'>,
  runId: string,
): WorkflowCommitScopePaths {
  const runsRoots = ctx.roots.byKind(WORKFLOW_RUNS_KIND);
  const runsRoot = runsRoots[0];
  if (!runsRoot) throw new Error(`workflow engine: the project has no root of kind '${WORKFLOW_RUNS_KIND}'`);
  const runsDir = rootDirAbs(ctx.projectDir, runsRoot);
  const runFile = repoRelative(ctx.repoRoot, path.join(runsDir, workflowRunRelPath(runId)));
  if (runFile === null) throw new Error('workflow engine: the runs root lies outside the commit repository');

  const recordsRel = ctx.remoteRunRecordsDir ? repoRelative(ctx.repoRoot, ctx.remoteRunRecordsDir) : null;
  const excluded = recordsRel !== null && recordsRel !== '.' ? [recordsRel] : [];

  const scope = decl?.commitScope.paths;
  // 2.1.121: a declaration without `Ścieżki` reads the whole tree.
  if (!scope || scope.kind === 'whole-tree') return { paths: ['.'], runFile, excluded };
  const selected = [...scope.select(ctx.roots as Pick<RootRegistry, 'byKind' | 'list'>), ...runsRoots];
  const rels = selected
    .map((r) => repoRelative(ctx.repoRoot, rootDirAbs(ctx.projectDir, r)))
    .filter((p): p is string => p !== null)
    // A root that is the records directory itself, or lies inside it, is no part of the scope.
    .filter((p) => !excluded.some((e) => under(p, e)));
  return { paths: [...new Set(rels)].sort(), runFile, excluded };
}

/**
 * 2.1.121 (M66 `surkms5e`): the run's files — the run file and the files the
 * run's commits changed since its `baseSha`, i.e. every commit of the run but
 * the start commit `baseSha` stands on (and the base commit of a run before
 * 2.1.121). Repository-relative, sorted.
 */
export async function runFilesPaths(
  scope: Pick<WorkflowCommitScopePaths, 'runFile' | 'excluded'>,
  repoRoot: string,
  runId: string,
): Promise<string[]> {
  const commits = (await runCommits(repoRoot, runId)).filter((c) => c.step !== STEP_START && c.step !== STEP_BASE);
  const changed = await commitsChangedPaths(
    repoRoot,
    commits.map((c) => c.sha),
  );
  const excluded = scope.excluded ?? [];
  return [...new Set([scope.runFile, ...changed.filter((p) => !excluded.some((e) => under(p, e)))])].sort();
}

/**
 * 2.1.116 (M66 `surkms5e`): whether HEAD satisfies the HEAD rule against
 * `expected` — equal to it, or its descendant whose commits since then touch
 * none of the run's files (2.1.121, {@link runFilesPaths}): a commit above the
 * run that changes only files the run never committed — a Remote Run record,
 * a file of another project, a file the start commit brought in — does not
 * move the run's HEAD.
 */
export async function headFollowsRun(scope: WorkflowCommitScopePaths, repoRoot: string, expected: string, runId: string): Promise<boolean> {
  const runFiles = await runFilesPaths(scope, repoRoot, runId);
  return headFollows(repoRoot, expected, runFiles, scope.excluded);
}

/** `true` when the repository-relative `p` is `scopePath` or lies under it. */
function under(p: string, scopePath: string): boolean {
  return scopePath === '.' || p === scopePath || p.startsWith(`${scopePath}/`);
}

/**
 * 2.1.121 (M66 `vhzwphy5`): the paths of the whole repository tree changed
 * against HEAD and the untracked, not ignored ones, as `changedPaths` names
 * them — the run file and the records directory (`scope.excluded`) left out.
 */
export async function changedTreePaths(
  scope: Pick<WorkflowCommitScopePaths, 'runFile' | 'excluded'>,
  opts: { repoRoot: string; git?: WorkflowTreeReader },
): Promise<{ ok: true; paths: string[] } | { ok: false; message: string }> {
  const git = opts.git ?? workflowTree;
  const result = await git.changedPaths(opts.repoRoot, ['.']);
  if (result.status === 'error') return { ok: false, message: result.message };
  if (result.status === 'clean') return { ok: true, paths: [] };
  const excluded = [scope.runFile, ...(scope.excluded ?? [])];
  return { ok: true, paths: result.paths.filter((p) => !excluded.some((e) => under(p, e))) };
}

/** The changed paths of the scope (as `changedPaths` names them), the run file and the exceptions left out. */
export async function dirtyScopePaths(
  scope: WorkflowCommitScopePaths,
  opts: { exclude?: readonly string[]; git?: WorkflowTreeReader } & { repoRoot: string },
): Promise<{ ok: true; paths: string[] } | { ok: false; message: string }> {
  const git = opts.git ?? workflowTree;
  const result = await git.changedPaths(opts.repoRoot, scope.paths);
  if (result.status === 'error') return { ok: false, message: result.message };
  if (result.status === 'clean') return { ok: true, paths: [] };
  const excluded = new Set([scope.runFile, ...(scope.excluded ?? []), ...(opts.exclude ?? [])]);
  return {
    ok: true,
    paths: result.paths.filter((p) => scope.paths.some((s) => under(p, s)) && ![...excluded].some((e) => under(p, e))),
  };
}

/** The paths the workflow's `Postura` exceptions leave out of the base comparison. */
async function postureExceptions(
  decl: Pick<WorkflowDeclaration, 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  changed: readonly string[],
): Promise<string[]> {
  const out: string[] = [];
  for (const rule of decl.posture) {
    if (rule.kind !== 'exception') continue;
    const r = await rule.check(ctx, file, changed);
    if (Array.isArray(r)) out.push(...r);
  }
  return out;
}

/** The messages of the workflow's `Postura` conditions that hold (each one makes the state unclear). */
async function postureConditions(
  decl: Pick<WorkflowDeclaration, 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  changed: readonly string[],
): Promise<string[]> {
  const out: string[] = [];
  for (const rule of decl.posture) {
    if (rule.kind !== 'condition') continue;
    const r = await rule.check(ctx, file, changed);
    if (typeof r === 'string' && r.length > 0) out.push(r);
  }
  return out;
}

/** The verdict of a posture check: fine, or the question of `waiting: unclear-state`. */
export type PostureVerdict = { ok: true } | { ok: false; reason: 'unclear-state'; question: string };

/**
 * The precondition of a step (M66 `surkms5e`): HEAD equals the run's last
 * commit or is its descendant whose commits leave the run's files untouched
 * ({@link runFilesPaths}). A run without a commit yet compares HEAD with the file's
 * `baseSha`. 2.1.121: the cleanliness of the tree is no precondition; the
 * workflow's `Postura` conditions still read the paths changed in the tree.
 */
export async function stepPrecondition(
  decl: Pick<WorkflowDeclaration, 'commitScope' | 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  git?: WorkflowTreeReader,
): Promise<PostureVerdict> {
  const scope = commitScopePaths(decl, ctx, file.id);
  const changed = await changedTreePaths(scope, { repoRoot: ctx.repoRoot, ...(git ? { git } : {}) });
  if (!changed.ok) return unclear(`The tree could not be read: ${changed.message}`);
  const expected = (await lastRunCommit(ctx.repoRoot, file.id))?.sha ?? file.baseSha;
  if (!(await headFollowsRun(scope, ctx.repoRoot, expected, file.id))) {
    const head = await headSha(ctx.repoRoot);
    return unclear(
      `HEAD is ${head ?? 'unborn'}, but the last commit of the run is ${expected}, and HEAD is not a descendant of it whose commits leave the run's files untouched.`,
    );
  }
  const conditions = await postureConditions(decl, ctx, file, changed.paths);
  return conditions.length > 0 ? unclear(conditions.join(' ')) : { ok: true };
}

/**
 * What a role left behind is compared against: HEAD and the content of every
 * path of the tree changed against HEAD (2.1.121: the whole repository tree,
 * the run file and the records directory left out).
 */
export interface ScopeSnapshot {
  head: string | null;
  /** Repository-relative path → content hash (`deleted` for a missing file). */
  files: Record<string, string>;
}

/** 2.1.121 (M66 `vhzwphy5`): the `treeSnapshot` of the run file — path → fingerprint of its content. */
export type WorkflowTreeSnapshot = Record<string, string>;

function contentHash(abs: string): string {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
  } catch {
    return 'deleted';
  }
}

/**
 * 2.1.121 (M66 `vhzwphy5`): the snapshot of the tree — every path changed
 * against HEAD and every untracked, not ignored one, in any project of the
 * repository, with the fingerprint of its content; the run file and the
 * records directory left out.
 */
export async function takeTreeSnapshot(
  scope: Pick<WorkflowCommitScopePaths, 'runFile' | 'excluded'>,
  repoRoot: string,
  git?: WorkflowTreeReader,
): Promise<{ ok: true; snapshot: WorkflowTreeSnapshot } | { ok: false; message: string }> {
  const changed = await changedTreePaths(scope, { repoRoot, ...(git ? { git } : {}) });
  if (!changed.ok) return changed;
  const snapshot: WorkflowTreeSnapshot = {};
  for (const p of [...changed.paths].sort()) snapshot[p] = contentHash(path.join(repoRoot, p));
  return { ok: true, snapshot };
}

/**
 * 2.1.121 (M66 `g7e2ozoz`): the files changed in a turn — the paths whose
 * content differs between `snapshot` (taken before the turn) and the tree now,
 * in any project of the repository; ignored files, the run file and the
 * records directory never. A file the turn did not change is not among them,
 * also when it was changed before the run started.
 */
export async function filesChangedSince(
  snapshot: WorkflowTreeSnapshot,
  scope: Pick<WorkflowCommitScopePaths, 'runFile' | 'excluded'>,
  repoRoot: string,
  git?: WorkflowTreeReader,
): Promise<{ ok: true; paths: string[] } | { ok: false; message: string }> {
  const now = await takeTreeSnapshot(scope, repoRoot, git);
  if (!now.ok) return now;
  const excluded = [scope.runFile, ...(scope.excluded ?? [])];
  const paths = snapshotChanges({ head: null, files: snapshot }, { head: null, files: now.snapshot }).filter(
    (p) => !excluded.some((e) => under(p, e)),
  );
  return { ok: true, paths };
}

/**
 * 2.1.129 (M66 `g7e2ozoz`): the repository-relative directories of the
 * project's roots of the kinds in `exceptKinds` — the roots a commit node
 * leaves out. The roots come from the registry's answers by kind; a root
 * outside the repository is left out.
 */
export function exceptKindsPaths(
  ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'repoRoot'>,
  exceptKinds: readonly string[] = [],
): string[] {
  const rels = exceptKinds.flatMap((kind) =>
    ctx.roots
      // A kind no root declares matches no root: the description validates only its kebab form.
      .byKind(kind as RootKind)
      .map((r) => repoRelative(ctx.repoRoot, rootDirAbs(ctx.projectDir, r)))
      .filter((p): p is string => p !== null),
  );
  return [...new Set(rels)].sort();
}

/** 2.1.129 (M66 `g7e2ozoz`): `paths` without those lying under a root of a kind in `exceptKinds`. */
export function withoutExceptKinds(
  paths: readonly string[],
  ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'repoRoot'>,
  exceptKinds: readonly string[] = [],
): string[] {
  const excepted = exceptKindsPaths(ctx, exceptKinds);
  return paths.filter((p) => !excepted.some((e) => under(p, e)));
}

/**
 * 2.1.129 (M66 `g7e2ozoz`): the files to commit — the tree's difference
 * against `snapshot` (taken at the run's last commit), in any project of the
 * commit repository; ignored files, the run file, the records directory and
 * the roots of the kinds in `exceptKinds` never. What is excepted stays in the
 * tree.
 */
export async function filesToCommitSince(
  snapshot: WorkflowTreeSnapshot,
  scope: Pick<WorkflowCommitScopePaths, 'runFile' | 'excluded'>,
  ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'repoRoot'>,
  exceptKinds: readonly string[] = [],
  git?: WorkflowTreeReader,
): Promise<{ ok: true; paths: string[] } | { ok: false; message: string }> {
  const changed = await filesChangedSince(snapshot, scope, ctx.repoRoot, git);
  if (!changed.ok) return changed;
  return { ok: true, paths: withoutExceptKinds(changed.paths, ctx, exceptKinds) };
}

/** A snapshot of the tree before a role (the run file and the records directory left out). */
export async function scopeSnapshot(
  scope: WorkflowCommitScopePaths,
  repoRoot: string,
  git?: WorkflowTreeReader,
): Promise<ScopeSnapshot> {
  const taken = await takeTreeSnapshot(scope, repoRoot, git);
  return { head: await headSha(repoRoot), files: taken.ok ? taken.snapshot : {} };
}

/** The repository-relative paths whose content differs between two snapshots. */
export function snapshotChanges(before: ScopeSnapshot, after: ScopeSnapshot): string[] {
  const keys = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  return [...keys].filter((k) => before.files[k] !== after.files[k]).sort();
}

/**
 * The base posture after a role (M66 `surkms5e`): a new commit after any role,
 * or a change of a file in the tree after the planning role or a step's
 * assessing role, gives `waiting: unclear-state`; the workflow's `Postura`
 * adds conditions and exceptions. A writing role's changes — a person's edit
 * during its turn included — are the step's to commit; 2.1.121 (M66
 * `g7e2ozoz`): the changes of the whole assessment's turn (`wholeAssessment`)
 * are no discrepancy either — they enter the next commit of the run.
 */
export async function postureAfterRole(
  decl: Pick<WorkflowDeclaration, 'commitScope' | 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  roleKind: WorkflowRoleKind,
  before: ScopeSnapshot,
  git?: WorkflowTreeReader,
  opts: { wholeAssessment?: boolean } = {},
): Promise<PostureVerdict> {
  const scope = commitScopePaths(decl, ctx, file.id);
  const after = await scopeSnapshot(scope, ctx.repoRoot, git);
  if (after.head !== before.head) {
    return unclear(`A new commit appeared during the role's turn: HEAD moved from ${before.head ?? 'unborn'} to ${after.head ?? 'unborn'}.`);
  }
  const changes = snapshotChanges(before, after);
  const exceptions = await postureExceptions(decl, ctx, file, changes);
  const relevant = changes.filter((p) => !exceptions.some((e) => under(p, e)));
  if (roleKind !== 'writing' && opts.wholeAssessment !== true && relevant.length > 0) {
    return unclear(`The tree changed during a role that does not write: ${relevant.join(', ')}.`);
  }
  const conditions = await postureConditions(decl, ctx, file, changes);
  return conditions.length > 0 ? unclear(conditions.join(' ')) : { ok: true };
}

function unclear(question: string): PostureVerdict {
  return { ok: false, reason: 'unclear-state', question };
}
