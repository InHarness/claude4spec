/**
 * 2.1.106 (M56 `pxj5amp1`, spec-operation `shadow-file-diff`) — the preview of
 * a file outside the specification: one path of the `outsideSpecFiles` of the
 * shadow comparison computed at the moment of the read (`nemiv2qh`), shown as
 * its diff between the shadow's merge-base and its tip.
 *
 * The answer carries the file's status (`added`, `modified`, `deleted`,
 * `renamed` — with the source path for a rename), the hunks with context lines
 * on the rules of the conflict preview (`m3ygqn8g`: up to 3 lines before and
 * after, a gap shorter than 6 lines goes once into the previous hunk's
 * context), the base side (merge-base) and the shadow side (tip); a binary file
 * carries `binary: true` instead of hunks. It also names the workspace project
 * whose directory holds the path, by the project's record in the committed
 * workspace description (M31 `t97gncju`) — none when the path lies in no
 * project's directory.
 *
 * Read-only, like the comparison: no repository lock, nothing touches HEAD, the
 * index or the working tree. Refusals, all raised before any file content is
 * read and never replaced by an empty result (`22u3o5bx`, `upfhq49v`):
 * `VALIDATION` (no or empty `ref`, no or empty `path`), `GIT_UNAVAILABLE`,
 * `SHADOW_NOT_FOUND`, `SHADOW_FILE_NOT_FOUND` (the path is not in
 * `outsideSpecFiles` — every path when the list is empty). Not reproducible
 * (`856sq0nw`): the answer carries the tip and HEAD SHAs it was computed on.
 * No budget and no truncation: its one channel renders the whole preview.
 *
 * 2.1.110 (M56 `upfhq49v`, endpoint `get-api-shadow-file-diff`): the path may
 * also be one of the comparison's `planFiles` (the plan files the plan
 * exemptions cover, set E and the entry plan's flag) — the preview of a plan
 * file is the same diff `merge-base..tip`. `SHADOW_FILE_NOT_FOUND` is then a
 * path outside both `outsideSpecFiles` and `planFiles`.
 *
 * 2.1.121 (M56 `upfhq49v`, `pxj5amp1`): the list is `outsideProjectFiles` —
 * the paths outside the roots of the repository's projects — and `planFiles`
 * holds every plan file the shadow changes (no exemptions). The shadow is
 * addressed by the repository (`repoRoot`, resolved by the process-level
 * route) and its id; the project of a path is read off the workspace's
 * project records (M31 `ox9sja1n`).
 *
 * 2.1.139 (M56 `upfhq49v`, `pxj5amp1`, dto `shadow-file-diff-response`): the
 * path may also be one of the `projects[].files` of a group of a project with
 * a root of kind `sources` (a code group of the comparison). Its sides are
 * those of the delta the group is computed on (`0xvhubti`): in `merge` mode
 * HEAD and the trial-merge tree (`left: 'head'`), in `shadow-only` mode the
 * merge-base and the tip. The paths of `outsideProjectFiles` and `planFiles`
 * keep `merge-base..tip` (`left: 'merge-base'`). Any other path — a page or
 * an entity of a spec group included — is `SHADOW_FILE_NOT_FOUND`, refused
 * before any content is read.
 *
 * 2.1.149 (M56 `upfhq49v`, `pxj5amp1`, dto `shadow-file-diff-response`): the
 * path may also be one of the comparison's `artifactFiles` — a patch or brief
 * file the shadow changes (`pd86miv4`). That list is a function of
 * `merge-base..tip`, like `outsideProjectFiles` and `planFiles`, so its
 * preview has the same sides (`left: 'merge-base'`). `SHADOW_FILE_NOT_FOUND`
 * is a path outside all four lists (every path when all four are empty).
 */

import nodePath from 'node:path';
import type { ShadowFileDiffHunk, ShadowFileDiffResponse } from '../../shared/entities.js';
import type { GitRepoRoot, GitService } from './git.js';
import { CONFLICT_CONTEXT_LINES, splitLines, twoWayRegions } from './release-shadow-conflict.js';
import {
  filesOfDelta,
  gitUnavailable,
  requireShadowRef,
  shadowContentFlags,
  shadowPathOwner,
  type ShadowDiffScope,
} from './release-shadow-diff.js';
import { DomainError } from './tags.js';

export interface ShadowFileDiffDeps {
  git: Pick<
    GitService,
    | 'probeRepo'
    | 'resolveShadow'
    | 'mergeTree'
    | 'diffRefs'
    | 'showFile'
    | 'shadowFileChange'
    | 'workspaceHomePath'
    | 'commitBySubjectPrefix'
    | 'treeEntrySha'
  >;
  /** The scope of the comparison — the same roots and exemptions its `outsideProjectFiles` is computed with. */
  scope: () => Pick<ShadowDiffScope, 'workspaceHome' | 'workspaceProjectIds' | 'workspaceProjectNames' | 'projects'>;
  /**
   * The workspace project whose directory holds the ABSOLUTE path — its id
   * and name — or `null` when the path lies in no project's directory.
   */
  projectOf: (absPath: string) => { id: string; name: string } | null;
}

/** `VALIDATION` (400) unless `path` is a non-empty string — checked before anything touches git. */
export function requireOutsideSpecPath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || path.length === 0) {
    throw new DomainError(
      'VALIDATION',
      "Query parameter 'path' is required: the path of a file outside the roots of the repository's projects, of a plan file, of a patch or brief file or of a file of a code root, as in the comparison's outsideProjectFiles, planFiles, artifactFiles or projects[].files.",
    );
  }
}

function fileNotFound(ref: string, path: string): DomainError {
  return new DomainError(
    'SHADOW_FILE_NOT_FOUND',
    `'${path}' is not a file the shadow '${ref}' changes outside the roots of the repository's projects, one of its plan files, one of its patch or brief files nor a file of a code root (it is in none of the comparison's outsideProjectFiles, planFiles, artifactFiles and projects[].files of the groups with a code root). Pages and entities are viewed through the comparison, not the file preview.`,
    'Read the current outsideProjectFiles, planFiles, artifactFiles and projects[].files with GET /api/shadow-diff.',
  );
}

/**
 * The hunks of a file's diff between the merge-base (`base`) and the shadow's
 * tip (`tip`); `null` for a side that does not exist (`added` → no base,
 * `deleted` → no tip), and that side's first-line number is then `null`.
 * Context is read off the base side (outside a hunk both sides are equal); a
 * gap between two hunks shorter than twice the context goes once, whole, into
 * the previous hunk's `contextAfter` — the rules of the conflict preview.
 */
export function fileDiffHunks(base: string | null, tip: string | null): ShadowFileDiffHunk[] {
  const b = base === null ? [] : splitLines(base);
  const t = tip === null ? [] : splitLines(tip);
  const regions = twoWayRegions(b, t);
  const C = CONFLICT_CONTEXT_LINES;
  return regions.map((r, n) => {
    const prev = regions[n - 1];
    const next = regions[n + 1];
    const [bStart, bEnd] = r.ours;
    const gapBefore = prev ? bStart - prev.ours[1] : Infinity;
    const beforeFrom = gapBefore < 2 * C ? bStart : Math.max(0, bStart - C, prev ? prev.ours[1] : 0);
    const gapAfter = next ? next.ours[0] - bEnd : Infinity;
    const afterTo = gapAfter < 2 * C ? next!.ours[0] : Math.min(b.length, bEnd + C);
    return {
      start: { base: base === null ? null : bStart + 1, theirs: tip === null ? null : r.theirs[0] + 1 },
      contextBefore: b.slice(beforeFrom, bStart),
      base: b.slice(bStart, bEnd),
      theirs: t.slice(r.theirs[0], r.theirs[1]),
      contextAfter: b.slice(bEnd, afterTo),
    };
  });
}

/**
 * 2.1.139 (M56 `pxj5amp1`, `0xvhubti`): the sides of a code group's path —
 * those of the comparison's delta: HEAD and the trial-merge tree when the
 * trial merge is clean (`merge`), the merge-base and the tip otherwise
 * (`shadow-only`, also without a git >= 2.38) — or `null` when `relPath` is
 * not in the `files` of the group of the project with a code root holding it.
 * Only a path inside a code root of a project the shadow changes reaches the
 * trial merge. No file content is read here.
 */
async function codeGroupSides(
  deps: ShadowFileDiffDeps,
  shadow: { tipSha: string; baseSha: string; headSha: string },
  scope: Pick<ShadowDiffScope, 'projects'>,
  touchedProjectIds: readonly string[],
  rootPath: string,
  repo: GitRepoRoot,
  relPath: string,
): Promise<{ from: string; to: string; left: ShadowFileDiffResponse['left'] } | null> {
  const owner = shadowPathOwner(scope.projects, nodePath.join(rootPath, ...relPath.split('/')));
  if (!owner || owner.project.kind !== 'files' || !touchedProjectIds.includes(owner.project.projectId)) return null;

  const merged = await deps.git.mergeTree(shadow.headSha, shadow.tipSha, repo);
  if (!merged) throw gitUnavailable();
  // As the comparison (ASSUMPTION:dev-4601): a failing trial merge on a supported git is a server fault.
  if (merged.status === 'error') throw new Error('The file preview failed: the trial merge (git merge-tree) failed.');
  const sides =
    merged.status === 'clean'
      ? { from: shadow.headSha, to: merged.tree, left: 'head' as const }
      : { from: shadow.baseSha, to: shadow.tipSha, left: 'merge-base' as const };

  const delta = await owner.project.delta(sides.from, sides.to, repo, {});
  if (!delta) throw new Error(`The file preview failed: the file list of the delta of the project '${owner.project.projectId}' could not be read.`);
  return filesOfDelta(owner.project, delta.files, rootPath).some((f) => f.path === relPath) ? sides : null;
}

/**
 * The preview of the file `path` (repository-relative, as in the comparison's
 * `outsideProjectFiles`, `planFiles`, — 2.1.149 — `artifactFiles` or — 2.1.139 —
 * `projects[].files` of a code group) of the shadow `ref`. Throws the refusals above as
 * `DomainError`s; a git failure under a detected repository is a plain
 * `Error` (500).
 */
export async function computeShadowFileDiff(
  deps: ShadowFileDiffDeps,
  ref: unknown,
  path: unknown,
): Promise<ShadowFileDiffResponse> {
  requireShadowRef(ref);
  requireOutsideSpecPath(path);

  const repo = await deps.git.probeRepo();
  if (!repo?.rootPath) throw gitUnavailable();
  const rootPath = repo.rootPath;

  const shadow = await deps.git.resolveShadow(ref, repo);
  if (!shadow) {
    throw new DomainError(
      'SHADOW_NOT_FOUND',
      `No shadow '${ref}': the ref does not exist under refs/runs/, has no common ancestor with HEAD, or is already contained in HEAD (accepted).`,
      'List the shadows with GET /api/git/shadows.',
    );
  }
  const { tipSha, baseSha, headSha } = shadow;

  // `outsideProjectFiles`, (2.1.110) `planFiles`, (2.1.149) `artifactFiles` and (2.1.139) `projects[].files`
  // of the code groups of the comparison at the moment of the read — refused before any content is read.
  const scope = deps.scope();
  const { outsideProjectFiles, planFiles, artifactFiles, touchedProjectIds } = await shadowContentFlags(
    deps.git,
    shadow,
    scope,
    rootPath,
  );
  let sides: { from: string; to: string; left: ShadowFileDiffResponse['left'] };
  if (
    outsideProjectFiles.includes(path) ||
    planFiles.some((p) => p.path === path) ||
    artifactFiles.some((a) => a.path === path)
  ) {
    // Those lists are functions of `merge-base..tip`: so are the sides of their preview.
    sides = { from: baseSha, to: tipSha, left: 'merge-base' };
  } else {
    const code = await codeGroupSides(deps, shadow, scope, touchedProjectIds, rootPath, repo, path);
    if (!code) throw fileNotFound(ref, path);
    sides = code;
  }
  const { from, to, left } = sides;

  const change = await deps.git.shadowFileChange(from, to, path, repo);
  if (change === null) throw new Error('The file preview failed: the change of the file could not be read.');
  // ASSUMPTION:dev-1061 — a listed path without a change of its own under rename detection cannot occur (each list is read off the diff of the same sides); answered as a server fault, never as an empty result.
  if (change === 'unchanged') throw new Error(`The file preview failed: '${path}' does not change between the sides of the preview.`);

  // ASSUMPTION:dev-1062 — `outsideProjectFiles` lists both sides of a rename (the comparison flattens a move into a deletion and an addition); either side previews the same rename, `path` being its target and `oldPath` its source.
  const basePath = change.status === 'renamed' ? change.oldPath! : change.path;
  let hunks: ShadowFileDiffHunk[] = [];
  if (!change.binary) {
    const read = async (sha: string, rel: string): Promise<string> => {
      const text = await deps.git.showFile(sha, nodePath.join(rootPath, ...rel.split('/')), repo);
      if (text === null) throw new Error(`The file preview failed: '${rel}' could not be read at ${sha}.`);
      return text;
    };
    const [base, tip] = await Promise.all([
      change.status === 'added' ? null : read(from, basePath),
      change.status === 'deleted' ? null : read(to, change.path),
    ]);
    hunks = fileDiffHunks(base, tip);
  }

  const project = deps.projectOf(nodePath.join(rootPath, ...change.path.split('/')));
  return {
    path: change.path,
    ...(change.status === 'renamed' ? { oldPath: change.oldPath! } : {}),
    status: change.status,
    left,
    binary: change.binary,
    ...(project ? { projectId: project.id, projectName: project.name } : {}),
    hunks,
    shadow: { id: shadow.id, tipSha },
    head: { sha: headSha },
  };
}
