/**
 * 2.1.98 (M56 `m3ygqn8g`, spec-operation `shadow-conflict`) — the conflict
 * preview: one file from the conflict list of a `shadow-only` comparison,
 * split into conflict hunks.
 *
 * The preview computes the trial merge of HEAD with the shadow's tip at the
 * moment of the read (M28 `ng0h4t5o`) and reads the three versions of the
 * file — base (stage 1), master (`ours`, stage 2) and shadow (`theirs`,
 * stage 3) — by their object SHAs, never the file with conflict markers: a
 * content line equal to a marker does not move a hunk's bounds. A conflict
 * hunk is a region where master and shadow changed the content differently
 * (a three-way split over the line matchings base↔ours and base↔theirs). An
 * add/add conflict has no base: its regions are the places where ours and
 * theirs differ, with an empty base side and `start.base: null`. A conflict
 * that is not a content conflict carries its kind alone, no hunks.
 *
 * A file inside a root of kind `entities` (set D, M56 `n8q4uesw`) carries the
 * entity's type and slug, derived from M29's entity-file layout (`cqfxh2rs`)
 * by the caller-supplied `entityOf` — never from a directory name here. Without
 * the capability `entities` set D is empty (`heqel0ut`).
 *
 * Read-only: no repository lock, nothing touches HEAD, the index, the working
 * tree or a ref — the trial merge writes objects only. Refusals, all raised
 * before any file content is read and never replaced by an empty result
 * (`22u3o5bx`, `u4sqkp7d`): `VALIDATION` (no or empty `ref`, no or empty
 * `path`), `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`, `SHADOW_CONFLICT_NOT_FOUND`
 * (the path is not a conflicted file of the trial merge — every path when the
 * merge is clean or unavailable). Not reproducible (`856sq0nw`): the answer
 * carries the tip and HEAD SHAs it was computed on.
 */

import nodePath from 'node:path';
import { diffArrays } from 'diff';
import type { ShadowConflictHunk, ShadowConflictResponse } from '../../shared/entities.js';
import type { GitService } from './git.js';
import { gitUnavailable, requireShadowRef } from './release-shadow-diff.js';
import { DomainError } from './tags.js';

/** Up to this many lines of context before and after a hunk. */
export const CONFLICT_CONTEXT_LINES = 3;

export interface ShadowConflictDeps {
  git: Pick<GitService, 'probeRepo' | 'resolveShadow' | 'mergeTree' | 'showFile'>;
  /**
   * The entity a conflicted file is the file of — `{ type, slug }` for the file
   * of one entity inside a root of kind `entities`, `null` for any other path
   * (another file of that root, a path outside it, or a project without the
   * capability `entities`). Gets the ABSOLUTE path under the repository root.
   */
  entityOf: (absPath: string) => { type: string; slug: string } | null;
}

/** `VALIDATION` (400) unless `path` is a non-empty string — checked before anything touches git. */
export function requireConflictPath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || path.length === 0) {
    throw new DomainError(
      'VALIDATION',
      "Query parameter 'path' is required: the path of a conflicted file, as in the comparison's conflicts.",
    );
  }
}

function conflictNotFound(ref: string, path: string): DomainError {
  return new DomainError(
    'SHADOW_CONFLICT_NOT_FOUND',
    `'${path}' is not a conflicted file of the trial merge of the shadow '${ref}' with HEAD (the merge may be clean, unavailable, or the master may have moved).`,
    'Read the current conflicts with GET /api/shadow-diff.',
  );
}

/** The lines of a text: `''` → `[]`; a trailing newline ends the last line, it does not open a new one. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** For every line of `a`, the index of the line of `b` it is matched with in a line diff, or -1. */
function matchLines(a: string[], b: string[]): Int32Array {
  const m = new Int32Array(a.length).fill(-1);
  let ai = 0;
  let bi = 0;
  for (const part of diffArrays(a, b)) {
    const count = part.count ?? part.value.length;
    if (part.added) bi += count;
    else if (part.removed) ai += count;
    else {
      for (let t = 0; t < count; t++) m[ai + t] = bi + t;
      ai += count;
      bi += count;
    }
  }
  return m;
}

const sameLines = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((line, i) => line === b[i]);

/** A conflict region in 0-based, end-exclusive line ranges of each side. */
export interface Region {
  base: [number, number] | null;
  ours: [number, number];
  theirs: [number, number];
}

/** The regions where both sides changed the base differently — a three-way split over two line matchings. */
function threeWayRegions(base: string[], ours: string[], theirs: string[]): Region[] {
  const mo = matchLines(base, ours);
  const mt = matchLines(base, theirs);
  const regions: Region[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < base.length || j < ours.length || k < theirs.length) {
    if (i < base.length && mo[i] === j && mt[i] === k) {
      i++;
      j++;
      k++;
      continue;
    }
    // The next line of the base matched on both sides closes the unstable chunk.
    let x = i;
    while (x < base.length && !(mo[x]! >= 0 && mt[x]! >= 0)) x++;
    const jEnd = x < base.length ? mo[x]! : ours.length;
    const kEnd = x < base.length ? mt[x]! : theirs.length;
    const b = base.slice(i, x);
    const o = ours.slice(j, jEnd);
    const t = theirs.slice(k, kEnd);
    if (!sameLines(b, o) && !sameLines(b, t) && !sameLines(o, t)) {
      regions.push({ base: [i, x], ours: [j, jEnd], theirs: [k, kEnd] });
    }
    i = x;
    j = jEnd;
    k = kEnd;
  }
  return regions;
}

/**
 * add/add — no base: every place where ours and theirs differ is a conflict region.
 * 2.1.106: also the regions of a two-sided file diff (`release-shadow-file-diff.ts`).
 */
export function twoWayRegions(ours: string[], theirs: string[]): Region[] {
  const m = matchLines(ours, theirs);
  const regions: Region[] = [];
  let j = 0;
  let k = 0;
  while (j < ours.length || k < theirs.length) {
    if (j < ours.length && m[j] === k) {
      j++;
      k++;
      continue;
    }
    let x = j;
    while (x < ours.length && m[x]! < 0) x++;
    const kEnd = x < ours.length ? m[x]! : theirs.length;
    regions.push({ base: null, ours: [j, x], theirs: [k, kEnd] });
    j = x;
    k = kEnd;
  }
  return regions;
}

/**
 * The conflict hunks of one file from its three versions (`base: null` when
 * the file has no base — add/add). Context is read off the master's version
 * (`ours`); a gap between two hunks shorter than twice the context goes once,
 * whole, into the previous hunk's `contextAfter`, and the next hunk's
 * `contextBefore` is empty.
 * ASSUMPTION:dev-0907 — context lines are taken from the master's version (`ours`), and a gap shorter than 6 lines goes whole into the previous hunk's contextAfter (which may then hold up to 5 lines).
 * When the split finds no region although git classified the file as a
 * content conflict (`3k0yvmrn`), the answer is one hunk spanning the whole
 * three versions — never an empty list for `kind: 'content'`; that fallback
 * is the caller's (`shadowConflictHunks`).
 */
export function conflictHunks(base: string | null, ours: string, theirs: string): ShadowConflictHunk[] {
  const b = base === null ? [] : splitLines(base);
  const o = splitLines(ours);
  const t = splitLines(theirs);
  const regions = base === null ? twoWayRegions(o, t) : threeWayRegions(b, o, t);
  const C = CONFLICT_CONTEXT_LINES;
  return regions.map((r, n) => {
    const prev = regions[n - 1];
    const next = regions[n + 1];
    const [oStart, oEnd] = r.ours;
    // Before: nothing when the gap to the previous hunk already went into its contextAfter.
    const gapBefore = prev ? oStart - prev.ours[1] : Infinity;
    const beforeFrom = gapBefore < 2 * C ? oStart : Math.max(0, oStart - C, prev ? prev.ours[1] : 0);
    const gapAfter = next ? next.ours[0] - oEnd : Infinity;
    const afterTo = gapAfter < 2 * C ? next!.ours[0] : Math.min(o.length, oEnd + C);
    return {
      start: { ours: oStart + 1, base: r.base ? r.base[0] + 1 : null, theirs: r.theirs[0] + 1 },
      contextBefore: o.slice(beforeFrom, oStart),
      ours: o.slice(oStart, oEnd),
      base: r.base ? b.slice(r.base[0], r.base[1]) : [],
      theirs: t.slice(r.theirs[0], r.theirs[1]),
      contextAfter: o.slice(oEnd, afterTo),
    };
  });
}

/** {@link conflictHunks}, never empty: no region found → one hunk spanning the three whole versions. */
export function shadowConflictHunks(base: string | null, ours: string, theirs: string): ShadowConflictHunk[] {
  const hunks = conflictHunks(base, ours, theirs);
  if (hunks.length > 0) return hunks;
  return [
    {
      start: { ours: 1, base: base === null ? null : 1, theirs: 1 },
      contextBefore: [],
      ours: splitLines(ours),
      base: base === null ? [] : splitLines(base),
      theirs: splitLines(theirs),
      contextAfter: [],
    },
  ];
}

/**
 * The conflict preview of the file `path` (repository-relative, as in the
 * comparison's `conflicts`) of the shadow `ref`. Throws the refusals above as
 * `DomainError`s; a git failure under a detected repository is a plain
 * `Error` (500).
 */
export async function computeShadowConflict(
  deps: ShadowConflictDeps,
  ref: unknown,
  path: unknown,
): Promise<ShadowConflictResponse> {
  requireShadowRef(ref);
  requireConflictPath(path);

  const repo = await deps.git.probeRepo();
  if (!repo?.rootPath) throw gitUnavailable();

  const shadow = await deps.git.resolveShadow(ref, repo);
  if (!shadow) {
    throw new DomainError(
      'SHADOW_NOT_FOUND',
      `No shadow '${ref}': the ref does not exist under refs/runs/, has no common ancestor with HEAD, or is already contained in HEAD (accepted).`,
      'List the shadows with GET /api/git/shadows.',
    );
  }
  const { tipSha, headSha } = shadow;

  // The trial merge at the moment of the read — on the current SHAs.
  const merged = await deps.git.mergeTree(headSha, tipSha, repo);
  if (!merged) throw gitUnavailable();
  // As in the comparison (ASSUMPTION:dev-4601): a failing trial merge on a supported git is a server fault.
  if (merged.status === 'error') throw new Error('The conflict preview failed: the trial merge (git merge-tree) failed.');
  // Clean or unavailable: no path is a conflicted file. Refused before any content is read.
  const file = merged.status === 'conflicts' ? merged.files.find((f) => f.path === path) : undefined;
  if (!file) throw conflictNotFound(ref, path);

  let hunks: ShadowConflictHunk[] = [];
  if (file.kind === 'content') {
    const read = async (sha: string | undefined): Promise<string | null> => {
      if (sha === undefined) return null;
      const text = await deps.git.showFile(sha, undefined, repo);
      if (text === null) throw new Error(`The conflict preview failed: the object ${sha} of '${path}' could not be read.`);
      return text;
    };
    const [base, ours, theirs] = await Promise.all([read(file.versions.base), read(file.versions.ours), read(file.versions.theirs)]);
    hunks = shadowConflictHunks(base, ours ?? '', theirs ?? '');
  }

  const entity = deps.entityOf(nodePath.join(repo.rootPath, ...path.split('/')));
  return {
    path: file.path,
    kind: file.kind,
    hunks,
    ...(entity ? { entity: { type: entity.type, slug: entity.slug } } : {}),
    shadow: { id: shadow.id, tipSha },
    head: { sha: headSha },
  };
}
