/**
 * 2.1.46 (M17 L2 `0jsqpl74`) — the two-state delta: the shared core of the git
 * track.
 *
 * It computes the structural delta of entities and pages between two states of
 * the repository — each a commit or a tree — over the pathspecs of the release
 * roots. Every use of the git track goes through it: the release diff
 * (`ReleaseService.getReleaseDiff`, on the trees of the two releases' markers) and the shadow
 * comparison (M17 shadow diff). Which two states to compare, which side is which
 * and what they mean to the user is the CALLER's knowledge alone: this module
 * knows nothing of releases or SQLite and takes neither a release row nor a
 * database.
 *
 * Input (`22vm79i8`): two states plus the root pathspecs. The list of files that
 * differ between the states and a file's content in a state are read through the
 * M28 primitives (`GitService.diffRefs` / `GitService.showFile`, M28 `eu1rffp6`);
 * the core never reads the working tree or the index.
 *
 * Classification (`87eua06x`): a differing file enters the delta by the root it
 * belongs to — a release-flag `pages` root → the M02 page diff on the file's
 * content on both sides; the `entities` root → the host entity diff on both
 * sides' payloads; the `releases` root → not delta content. A file that differs
 * only in system fields yields no entry (M13 `m68m7s0o`).
 *
 * 2.1.121 (M17 `87eua06x`): a release-flag root whose kind is neither `pages`
 * nor `entities` (the code root, for instance) → the `files` dimension: one
 * entry per file with a line diff, or both sides' sizes for a binary file. The
 * branch is chosen by the release flag and the kind alone (the caller hands the
 * roots in `fileRoots`), never by a root's id; the exclusions inside such a root
 * are its namespace's (`excludes`), applied here as the registry states them.
 *
 * Result (`x2dmbhhk`): the entity, page and file lists, in the shape of the
 * `entities`, `pages` and `files` fields of `RawDelta`.
 *
 * The classification and the two per-file diffs are exported on their own as
 * well: the unreleased-diff track (`:to = current`) compares a state with the
 * working tree — which is not a state, so it is not this core — and reuses them
 * with a working-tree reader on its new side.
 */

import nodePath from 'node:path';
import { diffLines } from 'diff';
import type { LineDiffLite, RawDeltaEntityChange, RawDeltaFileChange } from '../../shared/entities.js';
import type { GitRefDiff } from '../../shared/git.js';
import { hasDotSegment } from '../../shared/page-files.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import { toRawDeltaEntityChange } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { FileDiff, FileSerializer } from './file-serializer.js';
import { mapBounded, type GitRepoRoot, type GitService } from './git.js';
import {
  entitySideKey,
  readEntityFile,
  rejectedMarkerOf,
  ReleaseReadLog,
  type EntityFileRead,
  type ReleaseReadSides,
} from './release-read.js';

/** A commit-ish or a tree SHA — anything `git diff <a> <b>` and `git show <state>:<path>` accept. */
export type RepoState = string;

/**
 * At most this many changed files are read (each read = up to two `git show`
 * subprocesses) at once. A release diff can touch hundreds of files — the boot
 * backfill commit alone marks every entity file modified — and an unbounded
 * fan-out would put one process per file in flight on a single request.
 */
export const DELTA_READ_CONCURRENCY = 8;

/** `diffRefs` flattens renames (R) into a D(old) + A(new) pair; `R` stays mapped for safety. */
const STATUS_TO_PAGE_OP: Record<'A' | 'M' | 'D' | 'R', 'created' | 'modified' | 'deleted'> = {
  A: 'created',
  M: 'modified',
  D: 'deleted',
  R: 'created',
};

/** The same statuses in the ENTITY vocabulary (`EntityDiff`'s `updated`, not M02's `modified`). */
const STATUS_TO_ENTITY_OP: Record<'A' | 'M' | 'D' | 'R', 'created' | 'updated' | 'deleted'> = {
  A: 'created',
  M: 'updated',
  D: 'deleted',
  R: 'created',
};

/** The same statuses in the vocabulary of the `files` dimension (`RawDelta.files[].op`). */
const STATUS_TO_FILE_OP: Record<'A' | 'M' | 'D' | 'R', RawDeltaFileChange['op']> = {
  A: 'create',
  M: 'update',
  D: 'delete',
  R: 'create',
};

type FileStatus = GitRefDiff['files'][number]['status'];

/**
 * 2.1.121 (M17 `9vwvitnu`) — one root of the file branch: a release-flag root
 * whose kind is neither `pages` nor `entities`. `dir` absolute and realpath'd;
 * `excludes` is the root's namespace (its kind's exclusions, the root's
 * `.gitignore`), asked with the path relative to `dir`.
 */
export interface DeltaFileRoot {
  rootId: string;
  dir: string;
  excludes?: (relPath: string) => boolean;
}

/**
 * The roots the delta is computed over, resolved by the caller. All dirs are
 * absolute and realpath'd: the M28 primitives answer with paths under the
 * symlink-resolved repo top level.
 */
export interface DeltaRoots {
  /** Everything handed to `diffRefs` after `--`. */
  pathspecs: string[];
  /** The release-flag `pages` roots in scope, `rootId → dir`, in attribution order. */
  pageRoots: ReadonlyMap<string, string>;
  /** The `entities` root: its dir, and the parser that tells an entity file from any other path under it. */
  entities: { dir: string; parseRelPath(relPath: string): { type: string; slug: string } | null };
  /** Dirs whose files are never delta content: the `releases` root (and the briefs/patches system roots). */
  excluded: readonly string[];
  /** Narrowing to exact pages (`paths` filter): a pathspec is a prefix match for git. Absent = every page. */
  acceptsPage?: (rootId: string, relPath: string) => boolean;
  /**
   * 2.1.121 — the roots of the `files` dimension in scope. Absent or empty = no
   * file enters that dimension (a snapshot, a read without `'files'`).
   */
  fileRoots?: readonly DeltaFileRoot[];
}

export interface DeltaDeps {
  git: Pick<GitService, 'probeRepo' | 'diffRefs' | 'showFile'> & Partial<Pick<GitService, 'openBlobReader'>>;
  pageSerializer: Pick<FileSerializer, 'snapshotFromContent' | 'diff'>;
  host: Pick<PluginHost, 'diff' | 'getEntity'>;
}

/** The three lists of `RawDelta` — no `from`/`to`: what the sides are is the caller's to say. */
export interface TwoStateDelta {
  entities: RawDeltaEntityChange[];
  pages: FileDiff[];
  /** 2.1.121 — `[]` when `roots.fileRoots` names no root. */
  files: RawDeltaFileChange[];
}

/**
 * The "before" state of the entities a delta deletes, read off its LEFT side —
 * `type → slug → payload` (envelope stripped, brought to the type's current
 * shape, exactly what the entity diff compared). A commit has no SQLite snapshot,
 * so a caller comparing commits gets a deleted entity's last content here.
 */
export type DeletedEntityPayloads = Record<string, Record<string, SnapshotData>>;

export interface TwoStateDeltaOptions {
  /** An already-taken `probeRepo()` — the core then probes nothing itself. */
  repo?: GitRepoRoot;
  /**
   * Collect the left-side payload of every deleted entity into this map while the
   * entity diff reads it — the same `git show`, no second read.
   */
  deletedBefore?: DeletedEntityPayloads;
  /**
   * 2.1.118 (M17 `87eua06x`) — collect both sides' states while the diffs read
   * them: a caller projecting the delta takes its rows from here instead of
   * reading the states a second time.
   */
  sides?: ReleaseReadSides;
  /**
   * 2.1.118 — the read's log: refusals are collected here and the CALLER
   * flushes it once per call. Absent → the core keeps its own and flushes it
   * when the entity diff ends.
   */
  log?: ReleaseReadLog;
}

/** What the per-file diffs take besides the files: where to collect sides and refusals. */
export interface DiffReadOptions {
  sides?: ReleaseReadSides;
  log?: ReleaseReadLog;
}

export interface EntityCandidate {
  type: string;
  slug: string;
  absPath: string;
  status: FileStatus;
}

export interface PageCandidate {
  rootId: string;
  relPath: string;
  absPath: string;
  status: FileStatus;
}

/** 2.1.121 — a changed file of the `files` dimension. */
export type FileCandidate = PageCandidate;

/** Reads one side of a changed file; `null` = absent in that state, or unreadable. */
export type SideReader = (absPath: string) => Promise<string | null>;

/** 2.1.121 — reads one side of a changed file as bytes (a binary file has no text); `null` = absent. */
export type BytesReader = (absPath: string) => Promise<Buffer | null>;

function isInside(parent: string, child: string): boolean {
  const rel = nodePath.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !nodePath.isAbsolute(rel);
}

/**
 * Splits the changed files by root (`87eua06x`); files of the excluded roots and
 * of no root in scope fall out. A file a page root claims is a page; only a file
 * no page root claims reaches the file roots (2.1.121), and there it must lie
 * inside the root's namespace.
 */
export function classifyChangedFiles(
  files: GitRefDiff['files'],
  roots: DeltaRoots,
): { entities: EntityCandidate[]; pages: PageCandidate[]; files: FileCandidate[] } {
  const entities: EntityCandidate[] = [];
  const pages: PageCandidate[] = [];
  const fileCandidates: FileCandidate[] = [];

  for (const file of files) {
    if (roots.excluded.some((dir) => isInside(dir, file.path))) continue;

    if (isInside(roots.entities.dir, file.path)) {
      const relPath = nodePath.relative(roots.entities.dir, file.path).replaceAll(nodePath.sep, '/');
      const parsed = roots.entities.parseRelPath(relPath);
      if (parsed) entities.push({ type: parsed.type, slug: parsed.slug, absPath: file.path, status: file.status });
      continue;
    }

    let claimed = false;
    for (const [rootId, dir] of roots.pageRoots) {
      if (!isInside(dir, file.path)) continue;
      const relPath = nodePath.relative(dir, file.path).replaceAll(nodePath.sep, '/');
      // Any non-page file under a dot-dir (`.claude4spec/config.json`, …) — the
      // page walker's convention. `continue`, not `break`: a MORE specific root
      // (e.g. one at `.docs`) may legitimately own that subtree.
      if (hasDotSegment(relPath)) continue;
      claimed = true;
      if (roots.acceptsPage && !roots.acceptsPage(rootId, relPath)) break;
      pages.push({ rootId, relPath, absPath: file.path, status: file.status });
      break;
    }
    if (claimed) continue;

    for (const root of roots.fileRoots ?? []) {
      if (!isInside(root.dir, file.path)) continue;
      const relPath = nodePath.relative(root.dir, file.path).replaceAll(nodePath.sep, '/');
      // Outside the root's namespace (its kind's exclusions, its `.gitignore`):
      // the registry's rule, not a list kept here.
      if (root.excludes?.(relPath)) continue;
      fileCandidates.push({ rootId: root.rootId, relPath, absPath: file.path, status: file.status });
      break;
    }
  }
  return { entities, pages, files: fileCandidates };
}

/** How many leading bytes are probed for a NUL — git's own binary heuristic. */
const BINARY_PROBE_BYTES = 8000;

/** `true` when `bytes` is not text: a NUL in its head, or bytes that are not UTF-8. */
export function isBinaryContent(bytes: Buffer): boolean {
  if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/**
 * 2.1.121 (M17 `87eua06x`) — the line diff of a file of the `files` dimension,
 * through the line-diff dictionary (`diff`'s `diffLines`): every line of both
 * sides as `keep` / `added` / `removed`, in order. Unlike the page diff there is
 * no noise filter — in code a blank line or an anchor-shaped comment is content.
 */
export function fileLineDiff(a: string, b: string): LineDiffLite {
  const lines: LineDiffLite['lines'] = [];
  for (const part of diffLines(a, b)) {
    const op = part.added ? 'added' : part.removed ? 'removed' : 'keep';
    const partLines = part.value.split('\n');
    // A block ending in `\n` splits into a trailing empty string — not a line.
    if (partLines.length > 0 && partLines[partLines.length - 1] === '') partLines.pop();
    for (const content of partLines) lines.push({ op, content });
  }
  return { lines };
}

/**
 * 2.1.121 (M17 `87eua06x`, dto `raw-delta`) — one entry of the `files`
 * dimension per changed file: `op` follows git's status; a text file carries
 * `line_diff`, a binary one (either side) carries the byte sizes of both sides
 * instead (`null` on the side where the file is absent). Content identical on
 * both sides (a mode change) yields no entry. A side that should exist but
 * cannot be read keeps the entry, with no detail — reporting a change is the
 * safe direction, hiding one is not.
 */
export async function diffChangedFiles(
  candidates: readonly FileCandidate[],
  readOld: BytesReader,
  readNew: BytesReader,
): Promise<RawDeltaFileChange[]> {
  const changes = await mapBounded(candidates, DELTA_READ_CONCURRENCY, async (c): Promise<RawDeltaFileChange | null> => {
    const op = STATUS_TO_FILE_OP[c.status];
    const base: RawDeltaFileChange = { rootId: c.rootId, path: c.relPath, op };
    const wantOld = op !== 'create';
    const wantNew = op !== 'delete';
    try {
      const [a, b] = await Promise.all([
        wantOld ? readOld(c.absPath) : Promise.resolve(null),
        wantNew ? readNew(c.absPath) : Promise.resolve(null),
      ]);
      if ((wantOld && a === null) || (wantNew && b === null)) {
        console.error(`[release] files: could not read '${c.rootId}/${c.relPath}' (status ${c.status}) — entry without detail`);
        return base;
      }
      if (a && b && a.equals(b)) return null;
      if ((a && isBinaryContent(a)) || (b && isBinaryContent(b))) {
        return { ...base, binary: { fromSize: a ? a.length : null, toSize: b ? b.length : null } };
      }
      return { ...base, line_diff: fileLineDiff(a ? a.toString('utf8') : '', b ? b.toString('utf8') : '') };
    } catch (err) {
      console.error(
        `[release] files: failed to diff '${c.rootId}/${c.relPath}' — entry without detail:`,
        err instanceof Error ? err.message : String(err),
      );
      return base;
    }
  });
  return changes.filter((c): c is RawDeltaFileChange => c !== null);
}

/**
 * The M02 page diff of each changed page on both sides' content.
 *
 * `op` follows git's status, never content presence: a side that should exist
 * but reads back `null`, or content that fails to parse (malformed historical
 * frontmatter), degrades that one page to file-level detail rather than
 * relabelling a modification as a creation or failing the whole delta.
 */
export async function diffChangedPages(
  candidates: readonly PageCandidate[],
  readOld: SideReader,
  readNew: SideReader,
  pageSerializer: DeltaDeps['pageSerializer'],
  logLabel: string,
  read: DiffReadOptions = {},
): Promise<FileDiff[]> {
  const degraded = (c: PageCandidate, op: FileDiff['op']): FileDiff => ({
    rootId: c.rootId,
    path: c.relPath,
    op,
    added_sections: [],
    removed_sections: [],
    modified_sections: [],
    moved_sections: [],
    frontmatter_diff: null,
    xml_refs_diff: null,
  });

  const diffs = await mapBounded(candidates, DELTA_READ_CONCURRENCY, async (c): Promise<FileDiff | null> => {
    const op = STATUS_TO_PAGE_OP[c.status];
    const wantOld = op !== 'created';
    const wantNew = op !== 'deleted';
    try {
      const [oldContent, newContent] = await Promise.all([
        wantOld ? readOld(c.absPath) : Promise.resolve(null),
        wantNew ? readNew(c.absPath) : Promise.resolve(null),
      ]);
      // Each side is parsed on its own and collected right after its parse,
      // the way entities are: a side that reads back and parses keeps its row
      // in `read.sides` even when the other side cannot be read or parsed.
      let failure: { err: unknown } | null = null;
      const snap = (content: string | null, side: 'from' | 'to') => {
        if (content == null) return null;
        try {
          const snapshot = pageSerializer.snapshotFromContent(c.relPath, content);
          read.sides?.pages[side].set(c.relPath, snapshot);
          return snapshot;
        } catch (err) {
          failure ??= { err };
          return null;
        }
      };
      const a = snap(oldContent, 'from');
      const b = snap(newContent, 'to');
      if ((wantOld && oldContent == null) || (wantNew && newContent == null)) {
        console.error(
          `[release] ${logLabel}: could not read content for page '${c.relPath}' (status ${c.status}) — degrading to file-level status only`,
        );
        return degraded(c, op);
      }
      if (failure !== null) throw (failure as { err: unknown }).err;
      const diff = pageSerializer.diff(a, b, c.relPath, c.rootId);
      return diff.op === 'noop' ? null : diff;
    } catch (err) {
      console.error(
        `[release] ${logLabel}: failed to diff page '${c.relPath}' — degrading to file-level status only:`,
        err instanceof Error ? err.message : String(err),
      );
      return degraded(c, op);
    }
  });
  return diffs.filter((d): d is FileDiff => d !== null);
}

/**
 * The host entity diff of each changed entity on both sides' payloads.
 *
 * Each side's file is parsed and brought to the type's current shape ONCE
 * (`readEntityFile`), exactly as the SQLite track does with a capture; the
 * envelope (`createdAt`/`updatedAt` and the `payloadVersion` marker — system
 * fields, not content) is left out of what the host diffs. A change in system
 * fields alone is therefore a `noop` and yields no entry. A side that should
 * exist but cannot be read or parsed keeps the change, file-level
 * (`changes: []`): reporting a change that turns out cosmetic is the safe
 * direction, hiding one is not.
 *
 * 2.1.118 (M17 `87eua06x`) — a side whose upgrade chain REFUSES a step is
 * neither skipped nor an exception: the diff runs on that side's payload in the
 * shape of the file and the row carries `rejected` (the right side's refusal
 * when both refuse). The refusal goes to `read.log`, which writes at most one
 * line per type (the core's own log, flushed here, when the caller gives none).
 * `read.sides` collects each side's snapshot row from the same parse.
 */
export async function diffChangedEntities(
  candidates: readonly EntityCandidate[],
  readOld: SideReader,
  readNew: SideReader,
  host: DeltaDeps['host'],
  deletedBefore?: DeletedEntityPayloads,
  read: DiffReadOptions = {},
): Promise<RawDeltaEntityChange[]> {
  const log = read.log ?? new ReleaseReadLog();
  const sideOf = (c: EntityCandidate, text: string): EntityFileRead => {
    const side = readEntityFile(host.getEntity(c.type), text);
    log.record(c.type, c.slug, side);
    return side;
  };

  const changes = await mapBounded(candidates, DELTA_READ_CONCURRENCY, async (c): Promise<RawDeltaEntityChange | null> => {
    const fileLevel: RawDeltaEntityChange = { type: c.type, slug: c.slug, op: STATUS_TO_ENTITY_OP[c.status], changes: [] };
    const wantOld = c.status !== 'A' && c.status !== 'R';
    const wantNew = c.status !== 'D';
    const [oldText, newText] = await Promise.all([
      wantOld ? readOld(c.absPath) : Promise.resolve(null),
      wantNew ? readNew(c.absPath) : Promise.resolve(null),
    ]);
    // Each side is parsed and upgraded once, on its own: a side that reads
    // back is collected even when the other one does not.
    const parse = (text: string | null): EntityFileRead | null | undefined => {
      if (text === null) return null;
      try {
        return sideOf(c, text);
      } catch {
        return undefined; // does not parse
      }
    };
    const a = parse(oldText);
    const b = parse(newText);
    if (read.sides) {
      const key = entitySideKey(c.type, c.slug);
      if (a) read.sides.entities.from.set(key, a.snapshot);
      if (b) read.sides.entities.to.set(key, b.snapshot);
    }
    // ASSUMPTION:dev-0021 — both sides refused: the marker is the right side's
    // refusal (the state the window ends in); its versions are the chain's
    // `from` → `to` (the file's version → the type's), not the refused step.
    const refusal = b?.refusal ?? a?.refusal;
    const marked = (change: RawDeltaEntityChange): RawDeltaEntityChange =>
      refusal ? { ...change, rejected: rejectedMarkerOf(refusal) } : change;
    // Unreadable or unparseable on a side that should exist — report the change
    // rather than hide it.
    if ((wantOld && !a) || (wantNew && !b)) return marked(fileLevel);
    try {
      const diff = host.diff(c.type, a?.payload ?? null, b?.payload ?? null);
      if (diff.op === 'noop') return null;
      if (deletedBefore && diff.op === 'deleted' && a) (deletedBefore[c.type] ??= {})[c.slug] = a.payload;
      const mismatch =
        a && b && a.version !== b.version ? { type: c.type, from: String(a.version), to: String(b.version) } : null;
      return marked(toRawDeltaEntityChange(c.type, c.slug, diff, mismatch));
    } catch {
      return marked(fileLevel);
    }
  });
  if (!read.log) log.flush('entity diff');
  return changes.filter((c): c is RawDeltaEntityChange => c !== null);
}

/**
 * The two-state delta between `stateA` (the left side) and `stateB` (the right
 * side) over `roots`. `null` when the M28 file list is unavailable (git off, no
 * repository, a failed `git diff`) — the caller decides what that means.
 * `opts.repo` hands in a probe the caller already took; `opts.deletedBefore`
 * collects the left-side payloads of the deleted entities (`DeletedEntityPayloads`).
 */
export async function computeTwoStateDelta(
  deps: DeltaDeps,
  stateA: RepoState,
  stateB: RepoState,
  roots: DeltaRoots,
  opts: TwoStateDeltaOptions = {},
): Promise<TwoStateDelta | null> {
  // ONE repository probe (a single `rev-parse`, nothing when git is off) shared
  // by the file list and every `showFile` below — each would otherwise run its
  // own full `detect()`, several git subprocesses and a working-tree scan.
  const repo = opts.repo ?? (await deps.git.probeRepo());
  if (!repo) return null;
  const changed = await deps.git.diffRefs(stateA, stateB, roots.pathspecs, repo);
  if (!changed) return null;

  const { entities, pages, files } = classifyChangedFiles(changed.files, roots);
  // Both sides through ONE `git cat-file --batch` process when the service
  // offers it — a delta can touch thousands of files, and a process per file
  // kept the server busy for minutes. `showFile` per file otherwise.
  const reader = deps.git.openBlobReader?.(repo) ?? null;
  const readA: SideReader = reader
    ? (absPath) => reader.read(stateA, absPath)
    : (absPath) => deps.git.showFile(stateA, absPath, repo);
  const readB: SideReader = reader
    ? (absPath) => reader.read(stateB, absPath)
    : (absPath) => deps.git.showFile(stateB, absPath, repo);
  // A file of the `files` dimension is read as bytes: a binary one has no text.
  const readBytes = reader?.readBytes?.bind(reader);
  const bytesOf = (state: RepoState, text: SideReader): BytesReader =>
    readBytes
      ? (absPath) => readBytes(state, absPath)
      : async (absPath) => {
          const t = await text(absPath);
          return t === null ? null : Buffer.from(t, 'utf8');
        };
  try {
    // One after the other, not side by side: each is bounded on its own, and in
    // parallel the two bounds would add up.
    const read: DiffReadOptions = { sides: opts.sides, log: opts.log };
    const entityChanges = await diffChangedEntities(entities, readA, readB, deps.host, opts.deletedBefore, read);
    const pageChanges = await diffChangedPages(pages, readA, readB, deps.pageSerializer, 'two-state delta', read);
    const fileChanges = files.length > 0 ? await diffChangedFiles(files, bytesOf(stateA, readA), bytesOf(stateB, readB)) : [];
    return { entities: entityChanges, pages: pageChanges, files: fileChanges };
  } finally {
    reader?.close();
  }
}
