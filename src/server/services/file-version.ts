/**
 * FileVersionService — append-only versioning of markdown files (M17 Phase 4).
 * Parallel to VersionService but for filesystem files (pages, briefs, patches).
 * Each capture produces one row in `file_version` with `release_id = NULL`
 * (assigned by `releaseService.createRelease`).
 */

import type Database from 'better-sqlite3';
import { FileSerializer, fileBodyOf, type FileSnapshotData } from './file-serializer.js';

export { fileBodyOf } from './file-serializer.js';
import { currentOperationId } from '../fs/multi-file-operation.js';
import {
  fileMapEntryOf,
  headerInVersionAxis,
  registryRootKindOf,
  type FileMapEntry,
} from '../../shared/root-kinds.js';

export type FileChangedBy = 'user' | 'agent' | 'filesystem';
export type FileOp = 'create' | 'update' | 'delete';

export interface FileVersionListItem {
  id: number;
  path: string;
  version: number;
  op: FileOp;
  changedBy: FileChangedBy;
  releaseId: number | null;
  serializerVersion: string;
  createdAt: string;
  /**
   * Which root-registry entry this version belongs to: a `pages`-kind root id
   * (`pages` or a user root) or a system root id (`briefs` | `patches` | `plans`,
   * 2.1.8 — migration 057 remapped the old `brief`/`patch`/`plan` markers).
   */
  rootId: string;
  /** Human-readable opis zmiany. Null = brak (filesystem watcher, legacy). */
  changeSummary: string | null;
}

export interface FileVersionDetail extends FileVersionListItem {
  data: FileSnapshotData;
}

interface Row {
  id: number;
  path: string;
  version: number;
  data: string;
  serializer_version: string;
  op: string;
  release_id: number | null;
  changed_by: string;
  created_at: string;
  rootId: string;
  change_summary: string | null;
  /** 2.1.57 — the multi-file operation that wrote this row; NULL = a single-file write. */
  operation_id: string | null;
}

/**
 * Expands a root identifier into the full chain of identifiers the SPACE has
 * answered under: `[currentId, ...formerIds]`. Injected rather than imported so
 * the service stays a pure database facade and tests can pin a chain.
 */
export type RootIdChainResolver = (rootId: string) => readonly string[];

const IDENTITY_CHAIN: RootIdChainResolver = (rootId) => [rootId];

/**
 * 2.1.102 (M02 `m02l13001`) — resolves a file to the WHOLE file-map entry of its
 * root's kind that the path matches (first match wins). The version write takes
 * the file's axis from that entry — never from the root's identifier or kind.
 * Injected like {@link RootIdChainResolver}: the project context passes the root
 * registry's `fileMapEntry`.
 */
export type FileMapEntryResolver = (rootId: string, relPath: string) => FileMapEntry | undefined;

/**
 * Without a project registry (a bare service in a test) the entry is resolved in
 * the registry of the code-source roots — the system roots every project has. An
 * id it does not hold is a user root, i.e. kind `pages`.
 */
const CODE_REGISTRY_ENTRY: FileMapEntryResolver = (rootId, relPath) =>
  fileMapEntryOf(registryRootKindOf(rootId, []) ?? 'pages', relPath);

/**
 * 2.1.102 (M17 `66ad6psh`) — the part of a snapshot the file's axis compares:
 * the whole content on the file axis, only the body on the content axis (an entry
 * with `nagłówek w osi wersji: nie`).
 */
function onAxis(content: string, headerInAxis: boolean): string {
  return headerInAxis ? content : fileBodyOf(content);
}

export class FileVersionService {
  /**
   * 0.2.101: every read filters by the identifier CHAIN, never by one value.
   *
   * A rename changes a space's address but re-stamps nothing: rows written
   * before it keep the retired identifier, because overwriting them would erase
   * the address a version was actually born under. Continuity therefore lives on
   * the read side — `WHERE rootId IN (<chain>)` — and is what keeps a page's
   * version numbering from restarting at the rename boundary. The unique index
   * `(path, rootId, version)` still holds, since the retired and the live
   * identifier differ.
   */
  constructor(
    private db: Database.Database,
    private serializer: FileSerializer,
    private resolveChain: RootIdChainResolver = IDENTITY_CHAIN,
    private resolveEntry: FileMapEntryResolver = CODE_REGISTRY_ENTRY,
  ) {}

  /**
   * 2.1.102 — whether the header of `(rootId, relPath)` is on its version axis,
   * read from the whole matched file-map entry (M02 `m02l13001`).
   */
  headerInAxis(relPath: string, rootId: string): boolean {
    return headerInVersionAxis(this.resolveEntry(rootId, relPath));
  }

  /** The identifier chain of the space `rootId` names today. */
  private chainOf(rootId: string): string[] {
    const chain = this.resolveChain(rootId);
    return chain.length > 0 ? [...chain] : [rootId];
  }

  /** Expands each `pages` root to its chain, de-duplicated. */
  private expandRoots(rootIds: readonly string[]): string[] {
    const out = new Set<string>();
    for (const id of rootIds) for (const link of this.chainOf(id)) out.add(link);
    return [...out];
  }

  /** `' AND rootId IN (?, ?)'` for a chain, `''` when the caller named no root. */
  private rootClause(chain: string[] | null): string {
    return chain === null ? '' : ` AND rootId IN (${chain.map(() => '?').join(', ')})`;
  }

  /**
   * Capture a new version of a file. For `op = 'delete'`, the caller must
   * provide the last-known content (since the file is gone) — used to build
   * a tombstone snapshot.
   *
   * M21 (m02multidir): caller can pass an alternative `serializer` so this
   * single shared `FileVersionService` can capture files from any root. Each
   * `FileSerializer` is bound to a specific `MarkdownFileStore` (= a root dir) at
   * construction time; the `file_version` table is keyed by `(rootId, path)`.
   *
   * 0.1.96: `rootId` is a dynamic string — the id of a registry root: a page
   * root, or one of the system roots `briefs`/`patches`/`plans` (2.1.8, after
   * migration 057; never the old `'brief'`/`'patch'`/`'plan'` markers). 0.2.101: it is the identifier the space
   * carried AT THE MOMENT OF THE WRITE, not necessarily its current one — a
   * rename never re-stamps existing rows, so reads follow the identifier CHAIN.
   */
  async recordVersion(
    relPath: string,
    op: FileOp,
    changedBy: FileChangedBy,
    // 0.2.101: `rootId` is REQUIRED — it used to default to `'pages'`, which in
    // a project whose base root was renamed would file the version under a space
    // that no longer exists. The two params before it stay positional and so
    // must be passed explicitly (as `undefined` where they do not apply).
    fallbackContent: string | undefined,
    serializer: FileSerializer | undefined,
    rootId: string,
    changeSummary?: string | null,
  ): Promise<FileVersionListItem> {
    const ser = serializer ?? this.serializer;
    const data: FileSnapshotData =
      op === 'delete' && fallbackContent !== undefined
        ? ser.snapshotFromContent(relPath, fallbackContent)
        : op === 'delete'
          ? this.synthesizeDeleteFromLastVersion(relPath, rootId)
          : await ser.snapshot(relPath);

    /**
     * 2.1.102 (M17 `66ad6psh`, `cgtacwtx`, `fpcgjowg`) — the comparison with the
     * last row of the file's AXIS belongs here, to the version write, not to the
     * capture reaction: it binds equally the watcher, an in-band write, a chain
     * run by a shadow accept, and an owner of the write calling this directly
     * with the chain switched off.
     *
     * The axis is read from the WHOLE matched file-map entry of the root's kind
     * (M02 `m02l13001`), never from the root's id or kind:
     *  - the file axis (header in the axis, the default — `pages`): the whole
     *    snapshot. `content` is that comparison: `snapshot()` reads it byte for
     *    byte and every other field is derived from it;
     *  - the content axis (`nagłówek w osi wersji: nie` — `plans`, `briefs`,
     *    `patches`): only the body after the frontmatter block ({@link fileBodyOf}).
     *    A change of the header alone is no mutation on that axis.
     *
     * When the body differs, the row's snapshot is FULL — the whole file with the
     * header after the write — so a write changing both body and header makes ONE
     * row, carrying the new header (`zoa27k9r`).
     *
     * `create` and `delete` always record a row, whatever the comparison. A
     * `create` is the first write of a path with no row yet AND the first write
     * after a `delete` row — so an `update` landing on either is recorded as a
     * `create` (a recreated file whose body equals its tombstone's is still a row:
     * otherwise the log's head would read `delete` for a file that exists).
     *
     * Applies regardless of `changedBy`. A write that recorded no row returns the
     * axis's LAST version (the predecessor it compared equal to) — success, not a
     * refusal.
     */
    let effectiveOp: FileOp = op;
    if (op === 'update') {
      const previous = this.getLatestForPath(relPath, undefined, rootId);
      if (!previous || previous.op === 'delete') {
        effectiveOp = 'create';
      } else {
        const headerInAxis = this.headerInAxis(relPath, rootId);
        if (onAxis(previous.data.content, headerInAxis) === onAxis(data.content, headerInAxis)) {
          const { data: _unchanged, ...last } = previous;
          return last;
        }
      }
    }

    const next = this.nextVersionNumber(relPath, rootId);
    const summary = typeof changeSummary === 'string' && changeSummary.length > 0
      ? changeSummary
      : null;
    /**
     * 2.1.57 (M42 `gg7sxih6`) — the one INSERT site stamps the id of the
     * multi-file operation running on this async path, rollback rows included;
     * NULL outside one. Read here rather than passed in, so the capture phase
     * and the artifact services that author their own rows stamp it alike.
     */
    const operationId = currentOperationId() ?? null;
    const info = this.db
      .prepare(
        `INSERT INTO file_version (path, version, data, serializer_version, op, changed_by, rootId, change_summary, operation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(relPath, next, JSON.stringify(data), ser.version, effectiveOp, changedBy, rootId, summary, operationId);
    const row = this.db
      .prepare(`SELECT * FROM file_version WHERE id = ?`)
      .get(info.lastInsertRowid) as Row;
    return this.toListItem(row);
  }

  listVersions(relPath: string, rootId?: string): FileVersionListItem[] {
    // 0.1.96: `path` alone is no longer unique across roots — filter by rootId
    // when the caller knows it (page/brief/patch routes always do).
    // 0.2.101: by the whole chain, so a page's history reaches back across a
    // rename instead of starting again at the boundary.
    const chain = rootId ? this.chainOf(rootId) : null;
    const rows = this.db
      .prepare(
        `SELECT * FROM file_version WHERE path = ?${this.rootClause(chain)} ORDER BY version DESC`
      )
      .all(...(chain ? [relPath, ...chain] : [relPath])) as Row[];
    return rows.map((r) => this.toListItem(r));
  }

  getVersion(relPath: string, version: number, rootId?: string): FileVersionDetail | null {
    const chain = rootId ? this.chainOf(rootId) : null;
    const row = this.db
      .prepare(`SELECT * FROM file_version WHERE path = ? AND version = ?${this.rootClause(chain)}`)
      .get(...(chain ? [relPath, version, ...chain] : [relPath, version])) as Row | undefined;
    return row ? this.toDetail(row) : null;
  }

  /**
   * M17: latest captured version of a file at-or-before a given release.
   * Mirrors VersionService.getLatestVersionForEntity.
   */
  getLatestForPath(
    relPath: string,
    releaseId?: number | null,
    rootId?: string,
  ): FileVersionDetail | null {
    // 0.1.96: optional `rootId` filter — distinguishes per-root timelines for the
    // same path. Omitted ⇒ legacy behaviour (latest regardless of root).
    // 0.2.101: expanded to the space's identifier chain.
    const chain = rootId ? this.chainOf(rootId) : null;
    const rootClause = this.rootClause(chain);
    const roots = chain ?? [];
    let row: Row | undefined;
    if (releaseId === undefined) {
      row = this.db
        .prepare(
          `SELECT * FROM file_version WHERE path = ?${rootClause}
            ORDER BY version DESC LIMIT 1`
        )
        .get(relPath, ...roots) as Row | undefined;
    } else if (releaseId === null) {
      row = this.db
        .prepare(
          `SELECT * FROM file_version WHERE path = ? AND release_id IS NULL${rootClause}
            ORDER BY version DESC LIMIT 1`
        )
        .get(relPath, ...roots) as Row | undefined;
    } else {
      row = this.db
        .prepare(
          `SELECT * FROM file_version
            WHERE path = ? AND release_id IS NOT NULL AND release_id <= ?${rootClause}
            ORDER BY version DESC LIMIT 1`
        )
        .get(relPath, releaseId, ...roots) as Row | undefined;
    }
    return row ? this.toDetail(row) : null;
  }

  /**
   * 0.2.98 — removes ONE row this process just captured, by id.
   *
   * Not an editing verb of the log: the only caller is a compound operation
   * (`PlanService.create`) undoing its own half-finished effects after a later
   * step failed, so the refusal leaves no trace. Keyed by id rather than by
   * path, so a plan recreated under a path with older history loses only the
   * row this attempt wrote.
   */
  discardVersion(id: number): void {
    this.db.prepare(`DELETE FROM file_version WHERE id = ?`).run(id);
  }

  /** True when this (rootId, path) has any captured version. Used by initial-sync hook. */
  hasAny(relPath: string, rootId?: string): boolean {
    const chain = rootId ? this.chainOf(rootId) : null;
    const row = this.db
      .prepare(`SELECT 1 FROM file_version WHERE path = ?${this.rootClause(chain)} LIMIT 1`)
      .get(...(chain ? [relPath, ...chain] : [relPath])) as { 1: number } | undefined;
    return !!row;
  }

  /**
   * Distinct paths of ONE space captured at-or-before a given release.
   *
   * 2.1.55 (M17, `file_version` keyed `(rootId, path)`): scoped to the space's
   * identifier chain — a path released under another `pages` root is a different
   * file, and restoring it into this space would write another root's content
   * here.
   */
  listPathsForRelease(releaseId: number, rootId: string): string[] {
    const chain = this.chainOf(rootId);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT path FROM file_version
          WHERE release_id IS NOT NULL AND release_id <= ?${this.rootClause(chain)}
          ORDER BY path`
      )
      .all(releaseId, ...chain) as Array<{ path: string }>;
    return rows.map((r) => r.path);
  }

  /**
   * Atomic: assign all unreleased file_version rows in the given roots — the
   * roots of kind `pages` (2.1.8, M17 L1 `rootId IN (korzenie kind: pages)`) — to
   * a release. Returns the count of rows updated. Rows of the system roots
   * `briefs`/`patches`/`plans` never enter a release and stay `release_id = NULL`.
   */
  assignToRelease(releaseId: number, pagesKindRootIds: string[]): number {
    if (pagesKindRootIds.length === 0) return 0;
    pagesKindRootIds = this.expandRoots(pagesKindRootIds);
    const placeholders = pagesKindRootIds.map(() => '?').join(', ');
    const info = this.db
      .prepare(
        `UPDATE file_version SET release_id = ?
          WHERE release_id IS NULL AND rootId IN (${placeholders})`
      )
      .run(releaseId, ...pagesKindRootIds);
    return Number(info.changes);
  }

  /**
   * 0.1.96: version numbers are sequential per `(rootId, path)` — the same
   * relative path in different roots has independent timelines.
   *
   * 0.2.101: counted over the whole identifier chain, so numbering does NOT
   * restart when a space is renamed. The unique index `(path, rootId, version)`
   * still holds: the new row carries the live identifier and the old ones the
   * retired, so no pair repeats.
   */
  private nextVersionNumber(relPath: string, rootId: string): number {
    const chain = this.chainOf(rootId);
    const row = this.db
      .prepare(
        `SELECT MAX(version) AS v FROM file_version WHERE path = ? AND rootId IN (${chain.map(() => '?').join(', ')})`,
      )
      .get(relPath, ...chain) as { v: number | null };
    return (row.v ?? 0) + 1;
  }

  private synthesizeDeleteFromLastVersion(relPath: string, rootId: string): FileSnapshotData {
    const last = this.getLatestForPath(relPath, undefined, rootId);
    if (last) return last.data;
    // No prior version — we don't have content. Tombstone with empty content.
    return {
      path: relPath,
      content: '',
      frontmatter: {},
      anchors: [],
      xml_refs: [],
    };
  }

  private toListItem(row: Row): FileVersionListItem {
    return {
      id: row.id,
      path: row.path,
      version: row.version,
      op: row.op as FileOp,
      changedBy: row.changed_by as FileChangedBy,
      releaseId: row.release_id,
      serializerVersion: row.serializer_version,
      createdAt: row.created_at,
      rootId: row.rootId,
      changeSummary: row.change_summary,
    };
  }

  private toDetail(row: Row): FileVersionDetail {
    return {
      ...this.toListItem(row),
      data: JSON.parse(row.data) as FileSnapshotData,
    };
  }
}
