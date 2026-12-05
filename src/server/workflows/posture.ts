/**
 * 2.1.113 — M66 (Workflow Runs) — the commit scope and the base posture
 * (M66 `0funew1v`, `surkms5e`).
 *
 * The commit scope is the set from the declaration's `Ścieżki` (a `Root
 * iteration` form answered by the registry) plus the roots of the
 * `workflow-runs` kind; for `całe drzewo bez ignorowanych` it is the whole
 * repository tree. It is both what a run commit takes and what the
 * cleanliness check reads. It is assembled from the registry's answers, never
 * from a list of directories (no-hardcode assert).
 *
 * 2.1.116 (M66 `0funew1v`): the directory of the Remote Run records (M31
 * `t97gncju`) lies outside the commit scope and outside the cleanliness check
 * of every workflow, also with `całe drzewo bez ignorowanych` — its path comes
 * from the description of the home directory (`WorkflowStartContext.remoteRunRecordsDir`).
 *
 * The base posture:
 *  - precondition of a step: the scope is clean outside the run file
 *    (`pathsClean`) and HEAD is the run's last commit or a descendant of it
 *    whose commits since then touch neither the scope nor the run file
 *    (2.1.116, a general rule, {@link headFollows}); it holds also at the
 *    resume of an `interrupted` run on the same machine (2.1.115): a dirty
 *    scope there — changes the interrupted role left — is `waiting:
 *    unclear-state`, a clean one starts the step anew (`loop.ts`);
 *  - after a role: a change in the scope after a NON-writing role, or a new
 *    commit after ANY role, is `waiting: unclear-state`;
 *  - the workflow adds conditions and exceptions in its `Postura` field;
 *  - the engine never undoes anything.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import { WORKFLOW_RUNS_KIND, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRoleKind, WorkflowStartContext } from './declaration.js';
import { headFollows, headSha, lastRunCommit, repoRelative } from './run-git.js';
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
 * The commit scope of a run of `decl` in the project: the roots of `Ścieżki`
 * plus the `workflow-runs` roots, or the whole tree. A root outside the
 * repository is left out (it cannot enter a commit of it).
 */
export function commitScopePaths(
  decl: Pick<WorkflowDeclaration, 'commitScope'>,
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

  const scope = decl.commitScope.paths;
  if (scope.kind === 'whole-tree') return { paths: ['.'], runFile, excluded };
  const selected = [...scope.select(ctx.roots as Pick<RootRegistry, 'byKind' | 'list'>), ...runsRoots];
  const rels = selected
    .map((r) => repoRelative(ctx.repoRoot, rootDirAbs(ctx.projectDir, r)))
    .filter((p): p is string => p !== null)
    // A root that is the records directory itself, or lies inside it, is no part of the scope.
    .filter((p) => !excluded.some((e) => under(p, e)));
  return { paths: [...new Set(rels)].sort(), runFile, excluded };
}

/**
 * 2.1.116 (M66 `surkms5e`): whether HEAD satisfies the HEAD rule against
 * `expected` — equal to it, or its descendant whose commits since then touch
 * neither the commit scope nor the run file (the records directory excluded).
 */
export function headFollowsRun(scope: WorkflowCommitScopePaths, repoRoot: string, expected: string): Promise<boolean> {
  return headFollows(repoRoot, expected, [...scope.paths, scope.runFile], scope.excluded);
}

/** `true` when the repository-relative `p` is `scopePath` or lies under it. */
function under(p: string, scopePath: string): boolean {
  return scopePath === '.' || p === scopePath || p.startsWith(`${scopePath}/`);
}

/** The changed paths of the scope (as `pathsClean` names them), the run file and the exceptions left out. */
export async function dirtyScopePaths(
  scope: WorkflowCommitScopePaths,
  opts: { exclude?: readonly string[]; git?: Pick<GitServiceProjectless, 'pathsClean'> } & { repoRoot: string },
): Promise<{ ok: true; paths: string[] } | { ok: false; message: string }> {
  const git = opts.git ?? projectlessGit;
  const result = await git.pathsClean(opts.repoRoot, scope.paths);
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
 * The precondition of a step (M66 `surkms5e`): the scope is clean outside the
 * run file and HEAD equals the run's last commit. A run without a commit yet
 * compares HEAD with the file's `baseSha`.
 */
export async function stepPrecondition(
  decl: Pick<WorkflowDeclaration, 'commitScope' | 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  git?: Pick<GitServiceProjectless, 'pathsClean'>,
): Promise<PostureVerdict> {
  const scope = commitScopePaths(decl, ctx, file.id);
  const changed = await dirtyScopePaths(scope, { repoRoot: ctx.repoRoot, ...(git ? { git } : {}) });
  if (!changed.ok) return unclear(`The commit scope could not be read: ${changed.message}`);
  const exceptions = await postureExceptions(decl, ctx, file, changed.paths);
  const dirty = changed.paths.filter((p) => !exceptions.some((e) => under(p, e)));
  if (dirty.length > 0) return unclear(`The commit scope has changes outside the run: ${dirty.join(', ')}.`);
  const expected = (await lastRunCommit(ctx.repoRoot, file.id))?.sha ?? file.baseSha;
  if (!(await headFollowsRun(scope, ctx.repoRoot, expected))) {
    const head = await headSha(ctx.repoRoot);
    return unclear(
      `HEAD is ${head ?? 'unborn'}, but the last commit of the run is ${expected}, and HEAD is not a descendant of it whose commits leave the commit scope and the run file untouched.`,
    );
  }
  const conditions = await postureConditions(decl, ctx, file, changed.paths);
  return conditions.length > 0 ? unclear(conditions.join(' ')) : { ok: true };
}

/** What a role left behind is compared against: HEAD and the content of every changed path of the scope. */
export interface ScopeSnapshot {
  head: string | null;
  /** Repository-relative path → content hash (`deleted` for a missing file). */
  files: Record<string, string>;
}

function contentHash(abs: string): string {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
  } catch {
    return 'deleted';
  }
}

/** A snapshot of the scope before a role (the run file left out). */
export async function scopeSnapshot(
  scope: WorkflowCommitScopePaths,
  repoRoot: string,
  git?: Pick<GitServiceProjectless, 'pathsClean'>,
): Promise<ScopeSnapshot> {
  const changed = await dirtyScopePaths(scope, { repoRoot, ...(git ? { git } : {}) });
  const files: Record<string, string> = {};
  for (const p of changed.ok ? changed.paths : []) files[p] = contentHash(path.join(repoRoot, p));
  return { head: await headSha(repoRoot), files };
}

/** The repository-relative paths whose content differs between two snapshots. */
export function snapshotChanges(before: ScopeSnapshot, after: ScopeSnapshot): string[] {
  const keys = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  return [...keys].filter((k) => before.files[k] !== after.files[k]).sort();
}

/**
 * The base posture after a role (M66 `surkms5e`): a new commit after any role,
 * or a change in the scope after a role that is not `writing`, gives
 * `waiting: unclear-state`; the workflow's `Postura` adds conditions and
 * exceptions. A writing role's changes — a person's edit during its turn
 * included — are the step's to commit.
 */
export async function postureAfterRole(
  decl: Pick<WorkflowDeclaration, 'commitScope' | 'posture'>,
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  roleKind: WorkflowRoleKind,
  before: ScopeSnapshot,
  git?: Pick<GitServiceProjectless, 'pathsClean'>,
): Promise<PostureVerdict> {
  const scope = commitScopePaths(decl, ctx, file.id);
  const after = await scopeSnapshot(scope, ctx.repoRoot, git);
  if (after.head !== before.head) {
    return unclear(`A new commit appeared during the role's turn: HEAD moved from ${before.head ?? 'unborn'} to ${after.head ?? 'unborn'}.`);
  }
  const changes = snapshotChanges(before, after);
  const exceptions = await postureExceptions(decl, ctx, file, changes);
  const relevant = changes.filter((p) => !exceptions.some((e) => under(p, e)));
  if (roleKind !== 'writing' && relevant.length > 0) {
    return unclear(`The commit scope changed during a role that does not write: ${relevant.join(', ')}.`);
  }
  const conditions = await postureConditions(decl, ctx, file, changes);
  return conditions.length > 0 ? unclear(conditions.join(' ')) : { ok: true };
}

function unclear(question: string): PostureVerdict {
  return { ok: false, reason: 'unclear-state', question };
}
