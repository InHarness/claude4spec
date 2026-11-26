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
 * `VALIDATION` (no `ref`), `GIT_UNAVAILABLE` (git off or no repository — never
 * an empty delta and never the SQLite track), `SHADOW_NOT_FOUND` (no such ref,
 * no common ancestor with HEAD, or already an ancestor of HEAD).
 */

import nodePath from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import matter from 'gray-matter';
import type { ShadowDiffResponse } from '../../shared/entities.js';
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
import { recordPlanProposals, runIdOfShadow } from '../runs/run-record-proposals.js';
import { hashContent } from './artifact-content.js';
import { runInputLocator } from '../runs/remote-run-registry.js';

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
   * unwired — the entry plan's flag is exempted only for a plan of this
   * project (`entryPlanFlagPaths`).
   */
  projectId: string | null;
  /**
   * 2.1.106 (M56 `watspjml`): project id → the ABSOLUTE, realpath'd plans
   * directory of that workspace project — where the base of an `update` plan
   * proposal is read. A project without an entry has no readable base.
   */
  workspacePlanDirs: ReadonlyMap<string, string>;
}

/** 2.1.106 (dto `shadow-diff-response`, field `planProposals`): one item of the answer. */
export type ShadowPlanProposal = NonNullable<ShadowDiffResponse['planProposals']>[number];

/**
 * 2.1.64 (M17 L2 `nemiv2qh`, `rnwev4kg`): the exemption of the record directory
 * of the shadow's OWN Run. A shadow whose id has the form `<runId>/work`, in a
 * workspace with a home directory, may change `<home>/.claude4spec/runs/<runId>/`
 * (both record files) without those paths counting as `outsideSpecFiles`. The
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
 * The entry plan a Run record `text` names — project and path of its `input`
 * by the rule the Run registry rebuilds its row with (M55 `runInputLocator`),
 * only with a plan-screen slug (no `/`, ends in `.md`) and a project of the
 * workspace (M56 `1kvkuthm`); `null` otherwise, also for an unreadable record.
 */
function recordPlan(
  text: string | null,
  workspaceProjectIds: ReadonlySet<string>,
): { projectId: string; path: string } | null {
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as { input?: unknown } | null;
    if (!record || typeof record !== 'object') return null;
    const { projectId, planPath } = runInputLocator(record.input);
    if (projectId === null || planPath === null) return null;
    if (planPath.includes('/') || !planPath.endsWith('.md')) return null;
    if (!workspaceProjectIds.has(projectId)) return null;
    return { projectId, path: planPath };
  } catch {
    return null;
  }
}

/**
 * 2.1.100 (M56, dto `shadow-diff-response` `plan`): the entry plan of the Run
 * that produced the shadow. Only a `<runId>/work` shadow whose runId matches
 * the runner's pattern (`RUN_ID_PATTERN`); the Run record is read IN THE
 * SHADOW TIP (`<home>/.claude4spec/runs/<runId>/run.json`), never from the
 * local Run registry — so a Run ordered from another installation, whose
 * shadow came in by `git fetch`, gets its plan too, and the same tip always
 * gives the same `plan`. Project and path come from the record's `input` by
 * the rule the Run registry rebuilds its row with (M55 `runInputLocator`).
 * `null` — never an error — when the shadow is not a Run's, the Run started
 * from a prompt, the path has a `/` or does not end in `.md` (no plan-screen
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
 * both `plan` and (2.1.106) `planProposals`.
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
 * 2.1.106 (M56 `zp99d7b2`, `watspjml`; dto `shadow-diff-response`
 * `planProposals`): the plan proposals of the handoff of the own Run's record
 * `recordText`, after the rules of omission, with the base values of an
 * `update` computed here (the handoff does not carry them):
 *   - an item whose `projectId` is not a project of the workspace is left out;
 *   - an `update` whose project and `path` are those of the entry plan `plan`
 *     is left out — the only change of the entry plan a Run brings is its flag;
 *     `plan` is the chain's entry plan (`chainEntryPlan`: the own record's, or
 *     the nearest ancestor's when the own record carries none), the one whose
 *     flag `entryPlanFlagPaths` exempts;
 *   - an `update` gets `baseContent` (the plan file at the merge-base),
 *     `baseHash` (sha256 of that file by the plan write-path's `expectedHash`
 *     algorithm, `hashContent`) and `stale` (`true` when the file at HEAD
 *     differs from the one at the merge-base, a file gone at HEAD included).
 *     ASSUMPTION:dev-1063 — an `update` whose `path`
 *     is not a plan file name (has `/`, does not end in `.md`) or whose file
 *     cannot be read at the merge-base (also: its project's plans lie outside
 *     this repository) has no base to apply against and is left out.
 * The ancestors' records are not read: a continuation's record carries the
 * full list. `undefined` — never an error — when no item is left (also for a
 * missing or unreadable record, or one without the field). The proposals are
 * record data, not file changes: nothing here touches `outsideSpecFiles`.
 */
export async function shadowPlanProposals(
  git: Pick<GitService, 'showFile'>,
  recordText: string | null,
  plan: { projectId: string; path: string } | null,
  shadow: { baseSha: string; headSha: string },
  scope: Pick<ShadowDiffScope, 'workspaceProjectIds' | 'workspacePlanDirs'>,
  repo: GitRepoRoot & { rootPath: string },
): Promise<ShadowPlanProposal[] | undefined> {
  const proposals = recordPlanProposals(recordText);
  if (!proposals) return undefined;
  const out: ShadowPlanProposal[] = [];
  for (const p of proposals) {
    if (!scope.workspaceProjectIds.has(p.projectId)) continue;
    if (p.kind === 'create') {
      out.push({ projectId: p.projectId, kind: 'create', title: p.title, content: p.content, reason: p.reason });
      continue;
    }
    const planPath = p.path!;
    if (planPath.includes('/') || planPath.includes('\\') || !planPath.endsWith('.md')) continue;
    if (plan && plan.projectId === p.projectId && plan.path === planPath) continue;
    const dir = scope.workspacePlanDirs.get(p.projectId);
    if (dir === undefined) continue;
    const abs = nodePath.join(dir, planPath);
    let baseContent: string | null;
    let headContent: string | null;
    try {
      [baseContent, headContent] = await Promise.all([
        git.showFile(shadow.baseSha, abs, repo),
        git.showFile(shadow.headSha, abs, repo),
      ]);
    } catch {
      continue;
    }
    if (baseContent === null) continue;
    out.push({
      projectId: p.projectId,
      kind: 'update',
      path: planPath,
      title: p.title,
      content: p.content,
      reason: p.reason,
      baseContent,
      baseHash: hashContent(baseContent),
      stale: headContent !== baseContent,
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 2.1.106 (M56 `88o6tt2w`): the entry plan of a Run shadow's CHAIN — the
 * `plan` of the comparison (`shadowRunPlan`, the Run ending the chain) or,
 * when its record carries none (e.g. a `prompt` input), the plan of the
 * nearest ancestor whose record carries one. The chain is the one of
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
 * 2.1.106 (M56 `88o6tt2w`): is the change `before → after` of a plan file
 * limited to its flag of execution? Both versions exist; the parsed headers
 * are equal by meaning (key order and quoting do not matter) except for
 * `applied`, which goes to `true` from `false` or from no key; the bodies are
 * equal byte for byte.
 */
export function isAppliedFlagOnlyChange(before: string | null, after: string | null): boolean {
  if (before === null || after === null) return false;
  const a = splitHeader(before);
  const b = splitHeader(after);
  if (!a || !b || a.body !== b.body) return false;
  if (b.header.applied !== true) return false;
  if ('applied' in a.header && a.header.applied !== false) return false;
  const { applied: _a, ...restBefore } = a.header;
  const { applied: _b, ...restAfter } = b.header;
  return isDeepStrictEqual(restBefore, restAfter);
}

/**
 * 2.1.106 (M56 `88o6tt2w`, `n8q4uesw` (6)): the ABSOLUTE plan paths a Run
 * shadow may change without them counting as `outsideSpecFiles` — at most
 * the entry plan's file, and only when every condition holds at once: the
 * chain carries an entry plan (`chainEntryPlan`); its `projectId` is the
 * current project; the path is its `path` in a root of kind `plans` (by the
 * KIND, never by an id or a dir); between merge-base and tip the change is
 * limited to `applied` going to `true` (`isAppliedFlagOnlyChange`). Any other
 * change of the file (its body, an injected anchor, `title`, `applied: false`,
 * a deletion, a move), any other plan file and every plan file of a chain
 * without an entry plan stay in `outsideSpecFiles`.
 */
export async function entryPlanFlagPaths(
  git: Pick<GitService, 'workspaceHomePath' | 'showFile'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId'>,
  repo: GitRepoRoot & { rootPath: string },
  changedPaths: readonly string[],
): Promise<string[]> {
  if (scope.projectId === null) return [];
  const plan = await chainEntryPlan(git, shadow, scope.workspaceHome, repo, scope.workspaceProjectIds);
  if (!plan || plan.projectId !== scope.projectId) return [];
  const changed = new Set(changedPaths);
  const exempt: string[] = [];
  for (const root of scope.registryRoots) {
    if (root.kind !== 'plans') continue;
    const abs = nodePath.join(root.dir, plan.path);
    if (!changed.has(abs)) continue;
    const [before, after] = await Promise.all([
      git.showFile(shadow.baseSha, abs, repo),
      git.showFile(shadow.tipSha, abs, repo),
    ]);
    if (isAppliedFlagOnlyChange(before, after)) exempt.push(abs);
  }
  return exempt;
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
 * `entryPlanFlagPaths`) — the entry plan's file when its change is limited to
 * its flag of execution.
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
 * entry plan's flag of execution, `entryPlanFlagPaths`). Shared by the
 * comparison and (2.1.106, M56 `upfhq49v`) by the preview of a file outside
 * the specification, which refuses a path outside the `outsideSpecFiles`
 * computed here at the moment of its read. A failed `git diff` is a server
 * fault (`Error`).
 */
export async function shadowContentFlags(
  git: Pick<GitService, 'diffRefs' | 'workspaceHomePath' | 'showFile' | 'commitBySubjectPrefix' | 'treeEntrySha'>,
  shadow: { id: string; tipSha: string; baseSha: string },
  scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId'>,
  rootPath: string,
): Promise<{ outsideSpecFiles: string[]; touchesReleases: boolean }> {
  const repo = { detected: true, rootPath } as const;
  const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [rootPath], repo);
  if (!shadowFiles) throw gitFailed('the files of the shadow could not be read');
  const changedPaths = shadowFiles.files.map((f) => f.path);
  const exemptDirs = await exemptRecordDirs(git, shadow, scope.workspaceHome, repo);
  // 2.1.106 (`88o6tt2w`): the entry plan's flag of execution is exempted too.
  const exemptPaths = await entryPlanFlagPaths(git, shadow, scope, repo, changedPaths);
  return acceptanceFlags(changedPaths, scope.registryRoots, rootPath, exemptDirs, exemptPaths);
}

/** `GIT_UNAVAILABLE` (400) — also raised by the release service when no git service is wired. */
export function gitUnavailable(): DomainError {
  return new DomainError(
    'GIT_UNAVAILABLE',
    'The shadow comparison is computed from git only, and git is disabled or no repository was detected.',
    'Enable git in the project settings and make sure the specification lives in a git repository.',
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

  // ONE read of the own Run's record in the tip, for `plan` and (2.1.106, M56 `zp99d7b2`) `planProposals`.
  const runRepo = { detected: true, rootPath } as const;
  const record = await shadowRunRecord(deps.git, shadow, scope.workspaceHome, runRepo);
  const plan = recordPlan(record, scope.workspaceProjectIds);
  // The `update` aimed at the entry plan is left out against the CHAIN's entry plan (as the flag
  // exemption reads it): the own record's, or — for a continuation without one (a `prompt`
  // input) — the nearest ancestor's. The ancestors are read only when the own record has none.
  const entryPlan = plan ?? (await chainEntryPlan(deps.git, shadow, scope.workspaceHome, runRepo, scope.workspaceProjectIds));
  const planProposals = await shadowPlanProposals(deps.git, record, entryPlan, shadow, scope, runRepo);
  const { outsideSpecFiles, touchesReleases } = flags;

  return {
    mode,
    shadow: { id: shadow.id, tipSha },
    ...(shadow.supersededBy ? { supersededBy: shadow.supersededBy } : {}),
    ...(!shadow.supersededBy && shadow.rejectSet ? { rejectSet: shadow.rejectSet } : {}),
    ...(plan ? { plan } : {}),
    ...(planProposals ? { planProposals } : {}),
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
