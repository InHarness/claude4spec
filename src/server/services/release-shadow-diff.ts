/**
 * 2.1.46 (M17 L2 `jssreefn`, spec-operation `shadow-diff`) — the shadow
 * comparison: what the master's specification becomes once a shadow (someone
 * else's not-yet-accepted version, a ref under `refs/runs/`) is accepted.
 *
 * Computed from git alone, by the two-state delta core (`0jsqpl74`), in one of
 * two modes — the trial merge decides which:
 *   - `merge` (`pu2g4dms`, the default): the trial merge of HEAD with the tip is
 *     clean; the delta is the core on `HEAD → result tree`. Master changes made
 *     after the shadow branched are in the result tree, so they do not read as a
 *     revert; uncommitted master changes stay out, because the left side is HEAD.
 *   - `shadow-only` (`ce8plh8i`): the trial merge conflicted, or cannot run on a
 *     git older than 2.38 (`mergePreview: false`); the delta is the core on
 *     `merge-base..tip` plus the conflicted paths. A conflicted tree carries
 *     conflict markers and is never rendered.
 *
 * The left side of the delta is the source of the "before" state of the deleted
 * entities (`0xvhubti`); the acceptance flags (`nemiv2qh`) are computed on
 * `merge-base..tip` in both modes. The result is not reproducible (`856sq0nw`) —
 * it carries the tip and HEAD SHAs it was computed on.
 *
 * Read-only: no repository lock, nothing touches HEAD, the index, the working
 * tree or a ref — the trial merge writes objects only. Refusals (`22u3o5bx`):
 * `VALIDATION` (no `ref`), `GIT_UNAVAILABLE` (no repository detected — never
 * an empty delta and never the SQLite track), `SHADOW_NOT_FOUND` (no such ref,
 * no common ancestor with HEAD, or already an ancestor of HEAD).
 */

import nodePath from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import matter from 'gray-matter';
import type { ShadowDiffResponse } from '../../shared/entities.js';
import type { GitRefDiff } from '../../shared/git.js';
import type { RootKind } from '../../shared/root-kinds.js';
import type { GitRepoRoot, GitService } from './git.js';
import {
  computeTwoStateDelta,
  type DeletedEntityPayloads,
  type DeltaDeps,
  type DeltaRoots,
} from './git-two-state-delta.js';
import { DomainError } from './tags.js';
import { isPathWithin } from '../workspace/registry.js';
import { homeRunsDir } from '../workspace/home-workspace.js';
import { RUN_RECORD_FILE } from '../runs/run-read.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { runIdOfShadow } from '../runs/run-record-proposals.js';
import { readRemoteRunTask } from '../runs/remote-run-registry.js';

/** Where the comparison looks — resolved by the release service from the root registry. */
export interface ShadowDiffScope {
  /**
   * The roots of the delta (the release-flag roots, the `releases` root excluded) — the same as the release diff's.
   * Its unfiltered `pathspecs` — the dir of every root whose kind has the `release` flag plus the
   * `releases` root — is the one set with two consumers (2.1.52): the release's git diff and the
   * strict pending-changes test of the shadow acceptance, which checks it whole.
   */
  roots: DeltaRoots;
  /**
   * EVERY registry root, with its kind and its absolute, realpath'd dir: a
   * changed path outside all of them is `outsideSpecFiles`; one inside a root of
   * kind `releases` sets `touchesReleases` — gated by the KIND (L13), never by a dir.
   */
  registryRoots: ReadonlyArray<{ kind: RootKind; dir: string }>;
  /**
   * 2.1.64 (`nemiv2qh`): the home directory of the project's workspace, `null`
   * when the workspace has none — the precondition of the exemption of the own
   * Run's record directory (`ownRunRecordDir`).
   */
  workspaceHome: string | null;
  /**
   * 2.1.100 (M56 → M31): the ids of the projects of this instance's workspace
   * — the projects a shadow's `plan` may point at.
   */
  workspaceProjectIds: ReadonlySet<string>;
  /**
   * 2.1.106 (M56 `88o6tt2w`): the id of the CURRENT project, `null` when
   * unwired — the entry plan is exempted only for a plan of this project
   * (`entryPlanPaths`).
   */
  projectId: string | null;
  /**
   * 2.1.110 (M56 `vtilrlp4`, L13 set E `n8q4uesw`): the roots of kind `plans`
   * of the workspace's projects (the current one included) — each with its
   * project, its root id and its ABSOLUTE realpath'd dir. The set E of a Run
   * shadow is read off it (`runPlanFiles`): the roots of the Run's project and
   * of the workspace's projects, those whose dir lies in the Run's repository
   * (2.1.111: no `git.enabled` qualifier — the repository alone). A Codebase
   * project has no plans root, so it has no entry.
   */
  planRoots: ReadonlyArray<ShadowPlanRoot>;
}

/** 2.1.110 (M56 `vtilrlp4`): one root of kind `plans` of a workspace project — a candidate of the set E. */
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
 * of the shadow's OWN Run. A shadow whose id has the form `<runId>/work`, in a
 * workspace with a home directory, may change `<home>/.claude4spec/runs/<runId>/`
 * (2.1.116: the directory holds only the record file `run.json`) without those
 * paths counting as `outsideSpecFiles`. The
 * home's place in the repository is computed by M28 (`workspaceHomePath`,
 * `tmrix8ji`); a home outside the repository has no path a shadow could change.
 * Returns the ABSOLUTE exempted directory under `rootPath`, or `null` when the
 * exemption does not apply. The record directory of another `runId` and the
 * roots of another project of the workspace are never exempted.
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
 * 2.1.68 (M17 L2 `nemiv2qh`, `rnwev4kg`): the record directories a shadow may
 * change without them counting as `outsideSpecFiles` — the own Run's
 * (`ownRunRecordDir`) and, for the shadow of a CONTINUATION Run, its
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
 * without a readable `parentRunId` stay in `outsideSpecFiles`. ABSOLUTE
 * directories, the own one first; `[]` when the own exemption does not apply
 * (no `<runId>/work` id, no home, home outside the repository).
 *
 * 2.1.69 (`cd3mxjn7`): the subject `run <runId>: ` is reserved for a Run's
 * record commit. In an older chain the history may hold several matching
 * commits — the NEWEST is the ancestor's tip; an ancestor with no such commit
 * is not exempted; a repeated `parentRunId` ends the chain.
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
 * record that is no JSON object, and a record without a readable `task`
 * (absent, no object, a version this master does not know). Older record
 * shapes (the `input` of a Run before 2.1.116) are not read.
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

/**
 * The entry plan a Remote Run record `text` names (2.1.116, M56 `1kvkuthm`):
 * the artifact of its `task` (`recordTask`) of kind `plan` in the Remote
 * Run's project — the plan's project and path are the artifact's — only with
 * a plan-screen slug (no `/`, ends in `.md`) and a project of the workspace;
 * `null` otherwise: an artifact of another kind (e.g. `brief`), an artifact of
 * another project than the Remote Run's, a missing field, an unreadable record.
 */
function recordPlan(
  text: string | null,
  workspaceProjectIds: ReadonlySet<string>,
): { projectId: string; path: string } | null {
  const task = recordTask(text);
  if (!task || task.artifactKind !== 'plan') return null;
  const { projectId, artifactProjectId, artifactPath } = task;
  if (projectId === null || artifactProjectId !== projectId || artifactPath === null) return null;
  if (artifactPath.includes('/') || !artifactPath.endsWith('.md')) return null;
  if (!workspaceProjectIds.has(projectId)) return null;
  return { projectId, path: artifactPath };
}

/**
 * 2.1.100 (M56, dto `shadow-diff-response` `plan`): the entry plan of the Run
 * that produced the shadow. Only a `<runId>/work` shadow whose runId matches
 * the runner's pattern (`RUN_ID_PATTERN`); the Run record is read IN THE
 * SHADOW TIP (`<home>/.claude4spec/runs/<runId>/run.json`), never from the
 * local Run registry — so a Run ordered from another installation, whose
 * shadow came in by `git fetch`, gets its plan too, and the same tip always
 * gives the same `plan`. 2.1.116: project and path are those of the artifact
 * of kind `plan` of the record's `task`, read by the one rule of M55
 * `j8svkkoq` (`recordPlan`). `null` — never an error — when the shadow is not
 * a Remote Run's, its artifact has another kind or another project than the
 * Remote Run's, the path has a `/` or does not end in `.md` (no plan-screen
 * slug), the project is outside the workspace, the workspace has no home (or
 * it lies outside the repository), or the record is missing / unreadable.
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
 * The raw text of the own Run's record in the shadow tip
 * (`<home>/.claude4spec/runs/<runId>/run.json`), read on the conditions of the
 * entry plan (M56 `1kvkuthm`): a `<runId>/work` id with a runId of the
 * runner's pattern, a workspace home inside the repository. `null` — never an
 * error — otherwise, and for a missing record. Read once by the comparison for
 * `plan`; (2.1.110, M56 `qiujabss`) also the gate of the set E
 * (`runPlanFiles`) and of the plan admission of the shadow list.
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
 * 2.1.106 (M56 `88o6tt2w`): the entry plan of a Run shadow's CHAIN — the
 * `plan` of the comparison (`shadowRunPlan`, the Run ending the chain) or,
 * when the `task` of its record carries no artifact of kind `plan`, the plan
 * of the nearest ancestor whose record carries one. The chain is the one of
 * `exemptRecordDirs` (`cd3mxjn7`): `parentRunId` of the own record, then of
 * each ancestor's record, all read in the shadow's tip; a record without a
 * readable `parentRunId`, or a repeated one, ends it. `null` when no Run of the
 * chain carries a plan.
 */
export async function chainEntryPlan(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string },
  workspaceHome: string | null,
  repo: GitRepoRoot & { rootPath: string },
  workspaceProjectIds: ReadonlySet<string>,
): Promise<{ projectId: string; path: string } | null> {
  const match = /^([^/]+)\/work$/.exec(shadow.id);
  if (!match || !RUN_ID_PATTERN.test(match[1]!)) return null;
  const own = await ownRunRecordDir(git, shadow.id, workspaceHome, repo.rootPath);
  if (own === null) return null;
  const runsDir = nodePath.dirname(own);
  const seen = new Set<string>();
  let current: string | null = nodePath.basename(own);
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const text = await git.showFile(shadow.tipSha, nodePath.join(runsDir, current, RUN_RECORD_FILE), repo);
    const plan = recordPlan(text, workspaceProjectIds);
    if (plan) return plan;
    current = parentRunIdOf(text);
  }
  return null;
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
 * 2.1.113 (M56 `88o6tt2w`, `n8q4uesw` (6)): is the change `before → after` of
 * the entry plan's file one the acceptance admits? Both versions exist (the
 * change is `modified` — an addition, a deletion and a move have a missing
 * side); in the parsed headers (compared by meaning: key order and quoting do
 * not matter) `applied` keeps its value — both sides without the key
 * included — or goes to `true` from `false` or from no key, and every other
 * key except `title` is equal. The body — injected anchors included — and
 * `title` may change. `null` when the change is not admitted (`applied:
 * false`, another header key changed, an unreadable header); otherwise
 * `appliedToTrue` — does the change carry the transition of `applied` to
 * `true` (the `entryPlanFlag` of `planFiles`)?
 */
export function entryPlanChange(before: string | null, after: string | null): { appliedToTrue: boolean } | null {
  if (before === null || after === null) return null;
  const a = splitHeader(before);
  const b = splitHeader(after);
  if (!a || !b) return null;
  const hadKey = 'applied' in a.header;
  const hasKey = 'applied' in b.header;
  const kept = hadKey === hasKey && isDeepStrictEqual(a.header.applied, b.header.applied);
  const appliedToTrue = b.header.applied === true && (!hadKey || a.header.applied === false);
  if (!kept && !appliedToTrue) return null;
  const { applied: _a, title: _ta, ...restBefore } = a.header;
  const { applied: _b, title: _tb, ...restAfter } = b.header;
  if (!isDeepStrictEqual(restBefore, restAfter)) return null;
  return { appliedToTrue };
}

/** 2.1.113 (M56 `88o6tt2w`): the entry plan's file the acceptance admits — its ABSOLUTE path and whether `applied` goes to `true`. */
export interface EntryPlanPath {
  abs: string;
  appliedToTrue: boolean;
}

/**
 * 2.1.106 (M56 `88o6tt2w`, `n8q4uesw` (6)): the plan paths a Run shadow may
 * change without them counting as `outsideSpecFiles` — at most the entry
 * plan's file, and only when every condition holds at once: the chain carries
 * an entry plan (`chainEntryPlan`); its `projectId` is the current project;
 * the path is its `path` in a root of kind `plans` (by the KIND, never by an
 * id or a dir); between merge-base and tip the change is admitted
 * (`entryPlanChange`). 2.1.113: the body (injected anchors included) and
 * `title` may change, `applied` stays or goes to `true`; `applied: false`, a
 * change of another header key, a deletion and a move stay in
 * `outsideSpecFiles` — the exemption covers the plan's content, not its
 * identity (the `task` of a Remote Run record and a workflow run file point
 * at the plan by path).
 * Another plan file is exempted only by the set E (2.1.110, `runPlanFiles`).
 * `knownPlan` — the chain's entry plan when the caller has already read it
 * (`undefined`: read here).
 */
export async function entryPlanPaths(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId'>,
  repo: GitRepoRoot & { rootPath: string },
  changedPaths: readonly string[],
  knownPlan?: { projectId: string; path: string } | null,
): Promise<EntryPlanPath[]> {
  if (scope.projectId === null) return [];
  const plan =
    knownPlan !== undefined
      ? knownPlan
      : await chainEntryPlan(git, shadow, scope.workspaceHome, repo, scope.workspaceProjectIds);
  if (!plan || plan.projectId !== scope.projectId) return [];
  const changed = new Set(changedPaths);
  const exempt: EntryPlanPath[] = [];
  for (const root of scope.registryRoots) {
    if (root.kind !== 'plans') continue;
    const abs = nodePath.join(root.dir, plan.path);
    if (!changed.has(abs)) continue;
    const [before, after] = await Promise.all([
      git.showFile(shadow.baseSha, abs, repo),
      git.showFile(shadow.tipSha, abs, repo),
    ]);
    const change = entryPlanChange(before, after);
    if (change) exempt.push({ abs, appliedToTrue: change.appliedToTrue });
  }
  return exempt;
}

/**
 * 2.1.116 (M56 `qiujabss`, M28 `88mvpxhp`): the project of the Remote Run
 * whose own record is `text`, when its `task` (read by the one rule of M55
 * `j8svkkoq`, `recordTask`) carries an artifact of kind `plan`:
 * `{ projectId }` — the task's project, `null` when the task names none.
 * `null` for an artifact of another kind (e.g. `brief`), a task without an
 * artifact and a missing or unreadable record — the gate of the set E and of
 * the plan admission of the shadow list. The workflow is no condition.
 */
function planTaskRun(text: string | null): { projectId: string | null } | null {
  const task = recordTask(text);
  if (!task || task.artifactKind !== 'plan') return null;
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

/**
 * 2.1.110 (M56 `vtilrlp4`, L13 set E): the roots of kind `plans` of the set E
 * of a Run shadow — `[]` unless the shadow id has the form `<runId>/work` and
 * the `task` of the own Remote Run's record in the tip carries an artifact of
 * kind `plan` (2.1.116, `planTaskRun`); else the roots of `scope.planRoots` of
 * the Run's project or of another workspace project, whose realpath'd
 * dir lies in the Run's repository (2.1.111: no `git.enabled` qualifier). Read by `runPlanFiles` and by the strict
 * pending-changes test of the acceptance (`ACCEPT_DIRTY` on a pending path of
 * E colliding with a shadow path, M56 `1v6myis5`).
 */
export async function runPlanRoots(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string },
  scope: Pick<ShadowDiffScope, 'workspaceHome' | 'planRoots'>,
  repo: GitRepoRoot & { rootPath: string },
): Promise<ShadowPlanRoot[]> {
  const run = planTaskRun(await shadowRunRecord(git, shadow, scope.workspaceHome, repo));
  if (!run) return [];
  return scope.planRoots.filter((root) => isPathWithin(repo.rootPath, root.dir));
}

/** 2.1.110: one plan file of a Run shadow exempted by the set E — its ABSOLUTE path and its item of `planFiles`. */
export interface RunPlanFile {
  abs: string;
  projectId: string;
  rootId: string;
  status: 'added' | 'modified';
  title: string;
}

/**
 * 2.1.110 (M56 `qiujabss`, `vtilrlp4`; L13 set E, gated behavior (7)): the
 * plan files of a Run shadow exempted from `outsideSpecFiles` by the set E.
 * A changed path is exempted only when every condition holds at once:
 *   - the shadow id has the form `<runId>/work` and the `task` of the own
 *     Remote Run's record in the tip carries an artifact of kind `plan`
 *     (2.1.116, `planTaskRun`, read as for the entry plan; the workflow is no
 *     condition);
 *   - the path lies in E: a root of kind `plans` (`scope.planRoots`, by the
 *     KIND) of the Run's project (the record's `projectId`) or of a workspace
 *     project, whose realpath'd dir lies in the Run's repository;
 *   - its change between merge-base and tip is `added` or `modified`;
 *   - it is not the entry plan's file (`entryPlan`, the chain's — in any
 *     project);
 *   - the parsed header keeps `applied` equal by meaning on both sides, and
 *     an added file has `applied: false` or no key.
 * A deletion, a move, a change of `applied`, every path outside E and every
 * plan file of a shadow with an artifact of another kind (or no readable record) stay
 * in `outsideSpecFiles`. ASSUMPTION:dev-1101 — a plan file is a `.md` file;
 * another file in a plans root is no plan and stays outside. `knownSetE` — the
 * set E already read by the caller (`runPlanRoots`), so it is not read twice.
 */
export async function runPlanFiles(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'workspaceHome' | 'planRoots'>,
  repo: GitRepoRoot & { rootPath: string },
  changed: GitRefDiff['files'],
  entryPlan: { projectId: string; path: string } | null,
  knownSetE?: readonly ShadowPlanRoot[],
): Promise<RunPlanFile[]> {
  const setE = knownSetE ?? (await runPlanRoots(git, shadow, scope, repo));
  if (setE.length === 0) return [];
  const entryPaths = entryPlan
    ? scope.planRoots.filter((root) => root.projectId === entryPlan.projectId).map((root) => nodePath.join(root.dir, entryPlan.path))
    : [];
  const out: RunPlanFile[] = [];
  for (const file of changed) {
    if (file.status !== 'A' && file.status !== 'M') continue;
    if (!file.path.endsWith('.md') || entryPaths.includes(file.path)) continue;
    // The deepest plans root holding the path (roots are never nested — a guard, not a rule).
    let owner: ShadowPlanRoot | null = null;
    for (const root of setE) {
      if (isPathWithin(root.dir, file.path) && (!owner || root.dir.length > owner.dir.length)) owner = root;
    }
    if (!owner) continue;
    const [before, after] = await Promise.all([
      file.status === 'A' ? Promise.resolve(null) : git.showFile(shadow.baseSha, file.path, repo),
      git.showFile(shadow.tipSha, file.path, repo),
    ]);
    if (after === null) continue;
    const appliedAfter = appliedOf(after);
    if (file.status === 'A') {
      if (appliedAfter !== undefined && appliedAfter !== false) continue;
    } else {
      if (before === null || !isDeepStrictEqual(appliedOf(before), appliedAfter)) continue;
    }
    out.push({
      abs: file.path,
      projectId: owner.projectId,
      rootId: owner.rootId,
      status: file.status === 'A' ? 'added' : 'modified',
      title: planTitle(after, file.path),
    });
  }
  return out;
}

/**
 * 2.1.110 (M28 `dadc3w49`, `m28l13rt` gated behavior (5)): the plan admission
 * of the shadow list — is `shadow`, whose diff `merge-base..tip` does not touch
 * the release-flag roots, still listed because it carries plan files the
 * acceptance brings in with it (the items of the comparison's `planFiles`,
 * M56 `zafy2bde`)? `true` only when every condition holds at once:
 *   - it is a Remote Run shadow: a `<runId>/work` id whose own Remote Run's
 *     record in the tip (`shadowRunRecord`, read as for the entry plan, M56
 *     `1kvkuthm`) has a `task` (2.1.116, read by the one rule of M55
 *     `j8svkkoq`, `planTaskRun`) carrying an artifact of kind `plan` — an
 *     artifact of another kind and a missing or unreadable record (no readable
 *     `task`) are no admission. 2.1.121 (M28 `88mvpxhp`): the list is one per
 *     repository, so the task's project is no condition any more — a shadow
 *     whose only change is a plan is on the list every project of the
 *     repository reads;
 *   - its diff touches an admitted plan file in a root of kind `plans` of a
 *     project of the repository (`scope.planRoots` lying in `rootPath`, M56
 *     `vtilrlp4`): the entry plan (2.1.113: its admitted change,
 *     `entryPlanChange`, M56 `88o6tt2w`, in the plans root of the entry
 *     plan's project) or a plan of the set E (`runPlanFiles`, M56 `qiujabss`).
 * The record directory alone admits nothing. A failed `git diff` → `false`.
 */
export async function shadowAdmittedByPlans(
  git: Pick<GitService, 'diffRefs' | 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId' | 'planRoots'>,
  rootPath: string,
): Promise<boolean> {
  const repo = { detected: true, rootPath } as const;
  const run = planTaskRun(await shadowRunRecord(git, shadow, scope.workspaceHome, repo));
  if (!run) return false;
  const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [rootPath], repo);
  if (!shadowFiles || shadowFiles.files.length === 0) return false;
  const entryPlan = await chainEntryPlan(git, shadow, scope.workspaceHome, repo, scope.workspaceProjectIds);
  if (entryPlan) {
    // The entry plan in the plans root of ITS project — any project of the repository.
    const changed = new Set(shadowFiles.files.map((f) => f.path));
    for (const root of scope.planRoots) {
      if (root.projectId !== entryPlan.projectId || !isPathWithin(rootPath, root.dir)) continue;
      const abs = nodePath.join(root.dir, entryPlan.path);
      if (!changed.has(abs)) continue;
      const [before, after] = await Promise.all([git.showFile(shadow.baseSha, abs, repo), git.showFile(shadow.tipSha, abs, repo)]);
      if (entryPlanChange(before, after)) return true;
    }
  }
  return (await runPlanFiles(git, shadow, scope, repo, shadowFiles.files, entryPlan)).length > 0;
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
  pageSerializer: DeltaDeps['pageSerializer'];
  host: DeltaDeps['host'];
  scope: () => ShadowDiffScope;
}

/**
 * The two content flags of the acceptance (`nemiv2qh`) over the ABSOLUTE paths
 * a shadow changes (`merge-base..tip`): `outsideSpecFiles` — the paths outside
 * the set B, repository-relative and sorted; `touchesReleases` — a path
 * inside a root of kind `releases`. Shared by the comparison and by the
 * acceptance's guards, so both read the same flags off the same paths.
 * 2.1.106 (M56 `n8q4uesw`): B is every registry root minus the roots of kind
 * `plans` (by the KIND) — a path in a plans root is outside B.
 * `exemptDirs` (2.1.64 `ownRunRecordDir`; 2.1.68 `exemptRecordDirs`) — the
 * own Run's record directory and those of its continuation ancestors: a path
 * inside one of them is not `outsideSpecFiles`. `exemptPaths` (2.1.106
 * `entryPlanPaths`) — the entry plan's file when the acceptance admits its
 * change (2.1.113: body, `title`, `applied` kept or set to `true`); (2.1.110
 * `runPlanFiles`) the plan files of a Run shadow in the set E.
 */
export function acceptanceFlags(
  absPaths: readonly string[],
  registryRoots: ShadowDiffScope['registryRoots'],
  rootPath: string,
  exemptDirs: readonly string[] = [],
  exemptPaths: readonly string[] = [],
): { outsideSpecFiles: string[]; touchesReleases: boolean } {
  const outside = new Set<string>();
  let touchesReleases = false;
  const setB = registryRoots.filter((root) => root.kind !== 'plans');
  for (const abs of absPaths) {
    if (exemptDirs.some((dir) => isPathWithin(dir, abs))) continue;
    if (exemptPaths.includes(abs)) continue;
    const owners = setB.filter((root) => isPathWithin(root.dir, abs));
    if (owners.length === 0) outside.add(nodePath.relative(rootPath, abs).split(nodePath.sep).join('/'));
    else if (owners.some((root) => root.kind === 'releases')) touchesReleases = true;
  }
  return { outsideSpecFiles: [...outside].sort(), touchesReleases };
}

/**
 * The content flags of the acceptance (`nemiv2qh`) of the shadow `shadow`,
 * read off its own change `merge-base..tip` over the whole repository, with
 * the exemptions (the Run record directories, `exemptRecordDirs`; 2.1.106 the
 * entry plan, `entryPlanPaths`; 2.1.110 the plans of
 * a Run shadow in the set E, `runPlanFiles`). Shared by the comparison and
 * (2.1.106, M56 `upfhq49v`) by the preview of a file outside the
 * specification, which refuses a path outside the `outsideSpecFiles` (and,
 * 2.1.110, the `planFiles`) computed here at the moment of its read. A failed
 * `git diff` is a server fault (`Error`).
 *
 * 2.1.110 (M56 `zafy2bde`, dto `shadow-diff-response` `planFiles`): also
 * the plan files the plan exemptions cover — the entry plan (2.1.113:
 * `entryPlan: true`, plus `entryPlanFlag: true` when its change sets
 * `applied` to `true`) and the plans of the set E — sorted by `path`
 * (repository-relative, the form of `outsideSpecFiles`); `[]` for a shadow
 * without such a change. A function of `merge-base..tip`, as the flags.
 */
export async function shadowContentFlags(
  git: Pick<GitService, 'diffRefs' | 'workspaceHomePath' | 'showFile' | 'commitBySubjectPrefix' | 'treeEntrySha'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId' | 'planRoots'>,
  rootPath: string,
): Promise<{ outsideSpecFiles: string[]; touchesReleases: boolean; planFiles: ShadowPlanFile[] }> {
  const repo = { detected: true, rootPath } as const;
  const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [rootPath], repo);
  if (!shadowFiles) throw gitFailed('the files of the shadow could not be read');
  const changedPaths = shadowFiles.files.map((f) => f.path);
  const exemptDirs = await exemptRecordDirs(git, shadow, scope.workspaceHome, repo);
  // The chain's entry plan, read once for both plan exemptions.
  const entryPlan = await chainEntryPlan(git, shadow, scope.workspaceHome, repo, scope.workspaceProjectIds);
  // 2.1.106 (`88o6tt2w`): the entry plan is exempted too (2.1.113: its body and `title` as well).
  const entryPaths = await entryPlanPaths(git, shadow, scope, repo, changedPaths, entryPlan);
  // 2.1.110 (`qiujabss`): and the plan files of a Run shadow in the set E.
  const runPlans = await runPlanFiles(git, shadow, scope, repo, shadowFiles.files, entryPlan);
  const flags = acceptanceFlags(changedPaths, scope.registryRoots, rootPath, exemptDirs, [
    ...entryPaths.map((p) => p.abs),
    ...runPlans.map((p) => p.abs),
  ]);
  const rel = (abs: string): string => nodePath.relative(rootPath, abs).split(nodePath.sep).join('/');
  const planFiles: ShadowPlanFile[] = [];
  for (const { abs, appliedToTrue } of entryPaths) {
    const root = scope.planRoots.find((r) => r.projectId === scope.projectId && isPathWithin(r.dir, abs));
    planFiles.push({
      projectId: scope.projectId!,
      // ASSUMPTION:dev-1102 — the entry plan's plans root is a system root (`id = kind`) when the scope lists none for it.
      rootId: root?.rootId ?? 'plans',
      path: rel(abs),
      title: planTitle(await git.showFile(shadow.tipSha, abs, repo), abs),
      status: 'modified',
      // 2.1.113 (`zafy2bde`): every entry plan item is marked; the flag only on `applied` going to `true`.
      entryPlan: true,
      ...(appliedToTrue ? { entryPlanFlag: true } : {}),
    });
  }
  for (const p of runPlans) {
    planFiles.push({ projectId: p.projectId, rootId: p.rootId, path: rel(p.abs), title: p.title, status: p.status });
  }
  planFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { ...flags, planFiles };
}

/** `GIT_UNAVAILABLE` (400) — also raised by the release service when no git service is wired. */
export function gitUnavailable(): DomainError {
  return new DomainError(
    'GIT_UNAVAILABLE',
    'The shadow comparison is computed from git only, and no repository was detected.',
    'Make sure the specification lives in a git repository.',
  );
}

/** `VALIDATION` (400) unless `ref` is a non-empty string — checked before anything touches git. */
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
  // `rejectSet` — read off the same supersession of the project's shadow list
  // (the cost of the list, about n+1 git calls, M28 `ng0h4t5o`). Nothing is
  // deleted here: the rejection recomputes the set under the lock (u3).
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
  // ASSUMPTION:dev-4601 — the model names two causes of `shadow-only` (a conflict,
  // git < 2.38); a trial merge that FAILS on a supported git is neither, so it is a
  // server fault (500), not a silent fall to `shadow-only`.
  if (merged.status === 'error') throw gitFailed('the trial merge (git merge-tree) failed');

  const mode: ShadowDiffResponse['mode'] = merged.status === 'clean' ? 'merge' : 'shadow-only';
  const [left, right] = merged.status === 'clean' ? [headSha, merged.tree] : [baseSha, tipSha];
  const scope = deps.scope();
  const before: DeletedEntityPayloads = {};

  const [delta, flags, commits] = await Promise.all([
    computeTwoStateDelta(deps, left, right, scope.roots, { repo, deletedBefore: before }),
    // The flags read the shadow's own change, `merge-base..tip`, over the whole repository.
    shadowContentFlags(deps.git, shadow, scope, rootPath),
    deps.git.listCommits(baseSha, tipSha, repo),
  ]);
  if (!delta) throw gitFailed('the file list of the delta could not be read');
  if (!commits) throw gitFailed('the commits of the shadow could not be read');

  // The own Remote Run's record in the tip, for `plan` (2.1.116: from its `task`).
  const runRepo = { detected: true, rootPath } as const;
  const plan = await shadowRunPlan(deps.git, shadow, scope.workspaceHome, runRepo, scope.workspaceProjectIds);
  const { outsideSpecFiles, touchesReleases, planFiles } = flags;

  return {
    mode,
    shadow: { id: shadow.id, tipSha },
    ...(shadow.supersededBy ? { supersededBy: shadow.supersededBy } : {}),
    ...(!shadow.supersededBy && shadow.rejectSet ? { rejectSet: shadow.rejectSet } : {}),
    ...(plan ? { plan } : {}),
    planFiles,
    head: { sha: headSha },
    base: { sha: baseSha },
    masterAhead,
    conflicts: merged.status === 'conflicts' ? merged.files.map((f) => f.path) : [],
    mergePreview: merged.status !== 'unsupported',
    outsideSpecFiles,
    touchesReleases,
    commits,
    entities: delta.entities,
    pages: delta.pages,
    before: before as ShadowDiffResponse['before'],
  };
}
