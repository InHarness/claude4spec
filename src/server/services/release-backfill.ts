/**
 * W13-14 (brief §13.4, M17 `m17reldisk` / `1dufnk2n`) — the DB→disk backfill of
 * release files, run by the project's activation before the `releaseIndexer`
 * rebuild (`CoreReactionContext.releaseIndexer`).
 *
 * Every `spec_release` row without its `<slug>.json` in the `releases` root gets
 * one, written from the row with {@link toReleaseFileData}, so the release keeps
 * its on-disk identity and stays in `release_list` across rebuilds from files.
 * Two kinds of row lack a file:
 *
 * - a legacy row from before 0.1.118 (`slug IS NULL`) — it gets a slug first
 *   (`slugify(name)`, a numeric suffix when the slug is taken by another
 *   release's file or row), then its file;
 * - a row that has a slug but whose file is missing — its file is written under
 *   the slug it already has.
 *
 * Rules:
 *
 * - Idempotent: a row whose file already holds the row's content is left alone,
 *   so an activation after the first one changes no file in `releases`.
 * - An existing file whose content differs from the row is NOT overwritten — the
 *   release file is immutable (M17 `ei45zffm`); a warning is logged instead.
 * - `entity_version.release_id` / `file_version.release_id` are never touched:
 *   the backfill reads and writes `spec_release` and the `releases` root only,
 *   and the surrogate `spec_release.id` those columns point at never changes.
 */

import type Database from 'better-sqlite3';
import { slugify } from '../../shared/slug.js';
import { toReleaseFileData, type AcceptedShadowColumns, type ReleaseFileData, type ReleaseFileStore } from './release-store.js';

/** The `spec_release` columns the backfill reads. */
export interface BackfillReleaseRow extends AcceptedShadowColumns {
  id: number;
  name: string;
  slug: string | null;
  description: string;
  created_by: string;
  created_at: string;
  roots?: string | null;
}

export interface ReleaseBackfillParams {
  db: Database.Database;
  store: ReleaseFileStore;
  /** The current `pages`-kind root ids — the `roots` of a row that recorded none. */
  pagesKindRootIds: string[];
  /** Called once, before anything is written, when a legacy row (`slug IS NULL`) is due a slug. */
  backupDb?: () => void;
  /** Where warnings go; `console.warn` by default. */
  warn?: (message: string) => void;
}

export interface ReleaseBackfillReport {
  /** Slugs whose file this run wrote. */
  written: string[];
  /** Slugs whose existing file differs from the row and was left as it is. */
  conflicts: string[];
  /** Ids of rows the backfill could not handle (logged). */
  failed: number[];
}

/** Upper bound on the numeric suffix tried for a legacy row's slug. */
const MAX_SLUG_ATTEMPTS = 50;

/** The `roots` the row recorded (migration 049), or the current ones when it recorded none. */
function rootsOf(row: BackfillReleaseRow, fallback: string[]): string[] {
  if (row.roots == null) return fallback;
  try {
    const parsed = JSON.parse(row.roots) as unknown;
    if (Array.isArray(parsed) && parsed.every((r) => typeof r === 'string')) return parsed as string[];
  } catch {
    // unreadable column → the current roots, as for a row that recorded none
  }
  return fallback;
}

/** The file content the row stands for, in a comparable canonical form. */
function canonical(data: Partial<ReleaseFileData>, withRoots: boolean): string {
  const shadow = data.acceptedShadow ?? null;
  return JSON.stringify({
    name: data.name ?? null,
    slug: data.slug ?? null,
    description: data.description ?? null,
    createdAt: data.createdAt ?? null,
    createdBy: data.createdBy ?? null,
    roots: withRoots ? (data.roots ?? null) : undefined,
    acceptedShadow: shadow ? { id: shadow.id, tipSha: shadow.tipSha } : null,
  });
}

/**
 * Does the file `<slug>.json` hold what the row says? `roots` is compared only
 * when the row recorded it — a row without the column has no historical source
 * to check the file's `roots` against. An unreadable file never matches.
 */
function fileMatchesRow(store: ReleaseFileStore, slug: string, row: BackfillReleaseRow, expected: ReleaseFileData): boolean {
  let existing: ReleaseFileData;
  try {
    existing = store.read(slug);
  } catch {
    return false;
  }
  if (!existing || typeof existing !== 'object') return false;
  const withRoots = row.roots != null;
  return canonical(existing, withRoots) === canonical(expected, withRoots);
}

/**
 * Writes `<slug>.json` for every `spec_release` row without one. See the module
 * comment for the rules. Per-row failures are logged and reported, never thrown.
 */
export function backfillReleaseFiles(params: ReleaseBackfillParams): ReleaseBackfillReport {
  const { db, store, pagesKindRootIds } = params;
  const warn = params.warn ?? ((m: string) => console.warn(m));
  const report: ReleaseBackfillReport = { written: [], conflicts: [], failed: [] };

  const rows = db
    .prepare(`SELECT * FROM spec_release ORDER BY id`)
    .all() as BackfillReleaseRow[];
  if (rows.length === 0) return report;

  const slugTakenByOtherRow = db.prepare(`SELECT 1 FROM spec_release WHERE slug = ? AND id != ?`);
  const setSlug = db.prepare(`UPDATE spec_release SET slug = ? WHERE id = ?`);
  if (rows.some((r) => r.slug == null)) params.backupDb?.();

  // Rows that already have a slug first: their slugs are fixed, so a legacy row
  // allocating one below can see every file they own.
  const ordered = [...rows.filter((r) => r.slug != null), ...rows.filter((r) => r.slug == null)];

  for (const row of ordered) {
    try {
      const roots = rootsOf(row, pagesKindRootIds);
      if (row.slug != null) {
        const slug = row.slug;
        const expected = toReleaseFileData(row, slug, roots);
        if (!store.exists(slug)) {
          store.write(slug, expected);
          report.written.push(slug);
        } else if (!fileMatchesRow(store, slug, row, expected)) {
          report.conflicts.push(slug);
          warn(
            `[release-backfill] ${store.relPathFor(slug)} differs from spec_release row id=${row.id} ('${row.name}'); ` +
              `the file is left as it is`,
          );
        }
        continue;
      }

      // Legacy row (`slug IS NULL`): find a slug whose file is either absent or
      // already holds this row (an earlier, interrupted run), and that no other
      // row owns.
      const baseSlug = slugify(row.name);
      let slug = baseSlug;
      let attempt = 1;
      for (;;) {
        const taken = slugTakenByOtherRow.get(slug, row.id) !== undefined;
        if (!taken) {
          if (!store.exists(slug)) break;
          if (fileMatchesRow(store, slug, row, toReleaseFileData(row, slug, roots))) break;
          report.conflicts.push(slug);
          warn(
            `[release-backfill] ${store.relPathFor(slug)} differs from spec_release row id=${row.id} ('${row.name}'); ` +
              `the file is left as it is and the release takes another slug`,
          );
        }
        attempt++;
        if (attempt > MAX_SLUG_ATTEMPTS) {
          throw new Error(`no free slug for '${row.name}' after ${attempt - 1} attempts`);
        }
        slug = `${baseSlug}-${attempt}`;
      }
      if (!store.exists(slug)) {
        store.write(slug, toReleaseFileData(row, slug, roots));
        report.written.push(slug);
      }
      setSlug.run(slug, row.id);
    } catch (err) {
      report.failed.push(row.id);
      console.error(`[release-backfill] failed for release id=${row.id}:`, err);
    }
  }

  if (report.written.length > 0) {
    console.log(`[release-backfill] wrote ${report.written.length} release file(s) DB→disk into ${store.root}`);
  }
  return report;
}
