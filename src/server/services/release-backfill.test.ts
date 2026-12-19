import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { ReleaseFileStore } from './release-store.js';
import { ReleaseIndexerService } from './release-indexer.js';
import { backfillReleaseFiles } from './release-backfill.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { FileVersionService } from './file-version.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';

/**
 * W13-14 (brief §13.4, M17 `m17reldisk` / `nw4xpmli` / `ei45zffm` / `1dufnk2n`) —
 * the first activation exports every `spec_release` row without a file to
 * `<slug>.json` in the `releases` root; a later one changes no file; the
 * backfill never touches `release_id` on `entity_version` / `file_version`; a
 * file that differs from its row is not overwritten and a warning is logged.
 */

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const watcher = { suppress: () => {} } as SelfWriteSuppressor;

function releaseServiceFor(db: Database.Database, dir: string, store: ReleaseFileStore): ReleaseService {
  const svc = new ReleaseService(
    db,
    fakeHost,
    {} as unknown as VersionService,
    { assignToRelease: () => {} } as unknown as FileVersionService,
    { version: 'v1' } as unknown as FileSerializer,
    {} as unknown as RawEntityReader,
    {} as unknown as TagsService,
    {} as unknown as PagesService,
    () => null,
    dir,
    ['pages'],
    [path.join(dir, 'pages')],
  );
  svc.setReleaseStore(store);
  return svc;
}

describe('release file backfill (W13-14, brief §13.4)', () => {
  let dir: string;
  let db: Database.Database;
  let store: ReleaseFileStore;
  let warnings: string[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-backfill-'));
    db = new Database(':memory:');
    runMigrations(db);
    store = new ReleaseFileStore(dir, 'releases', watcher);
    store.ensureRoot();
    warnings = [];
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = () =>
    backfillReleaseFiles({ db, store, pagesKindRootIds: ['pages'], warn: (m) => warnings.push(m) });

  const insertRow = (row: { name: string; slug: string | null; createdAt: string; roots?: string[] | null; description?: string }) =>
    Number(
      db
        .prepare(
          `INSERT INTO spec_release (name, slug, description, created_by, created_at, roots) VALUES (?, ?, ?, 'user', ?, ?)`,
        )
        .run(
          row.name,
          row.slug,
          row.description ?? `release ${row.name}`,
          row.createdAt,
          row.roots ? JSON.stringify(row.roots) : null,
        ).lastInsertRowid,
    );

  const fileOf = (slug: string) => path.join(dir, 'releases', `${slug}.json`);
  /** Every file in `releases` with its bytes and mtime — "no file changed". */
  const releasesSnapshot = () =>
    Object.fromEntries(
      fs
        .readdirSync(path.join(dir, 'releases'))
        .sort()
        .map((f) => {
          const abs = path.join(dir, 'releases', f);
          return [f, { body: fs.readFileSync(abs, 'utf8'), mtimeMs: fs.statSync(abs).mtimeMs }];
        }),
    );

  it('[section:m17reldisk] the first activation writes <slug>.json for every row without a file — legacy rows and rows with a slug alike', () => {
    insertRow({ name: '0.1.0', slug: null, createdAt: '2026-01-01T00:00:00.000Z' });
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z', roots: ['pages', 'notes'] });

    const report = run();

    expect(report.written.sort()).toEqual(['0-1-0', '0-2-0']);
    expect(report.conflicts).toEqual([]);
    expect(JSON.parse(fs.readFileSync(fileOf('0-1-0'), 'utf8'))).toEqual({
      name: '0.1.0',
      slug: '0-1-0',
      description: 'release 0.1.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: 'user',
      roots: ['pages'],
    });
    // A row that recorded its roots keeps them in its file.
    expect(JSON.parse(fs.readFileSync(fileOf('0-2-0'), 'utf8')).roots).toEqual(['pages', 'notes']);
    // The legacy row got its slug.
    const slugs = db.prepare(`SELECT slug FROM spec_release ORDER BY id`).all() as { slug: string }[];
    expect(slugs.map((r) => r.slug)).toEqual(['0-1-0', '0-2-0']);
  });

  it('[section:nw4xpmli] a backfilled release shows in release_list, also after the cache is rebuilt from the releases root', async () => {
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    run();

    expect(releaseServiceFor(db, dir, store).listReleases().map((r) => r.name)).toEqual(['0.2.0']);

    // A fresh cache knows only what the files say: the release is there.
    const rebuilt = new Database(':memory:');
    try {
      runMigrations(rebuilt);
      await new ReleaseIndexerService(rebuilt, store, watcher).indexAll();
      expect(releaseServiceFor(rebuilt, dir, store).listReleases().map((r) => r.name)).toEqual(['0.2.0']);
    } finally {
      rebuilt.close();
    }
  });

  it('[section:ei45zffm] a later activation changes no file in releases', async () => {
    insertRow({ name: '0.1.0', slug: null, createdAt: '2026-01-01T00:00:00.000Z' });
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    run();
    await new ReleaseIndexerService(db, store, watcher).indexAll();
    const before = releasesSnapshot();
    const rowsBefore = db.prepare(`SELECT * FROM spec_release ORDER BY id`).all();

    await new Promise((resolve) => setTimeout(resolve, 20));
    const again = run();

    expect(again).toEqual({ written: [], conflicts: [], failed: [] });
    expect(releasesSnapshot()).toEqual(before);
    expect(db.prepare(`SELECT * FROM spec_release ORDER BY id`).all()).toEqual(rowsBefore);
    expect(warnings).toEqual([]);
  });

  it('[section:m17reldisk] the backfill never changes release_id on entity_version or file_version rows', () => {
    const legacy = insertRow({ name: '0.1.0', slug: null, createdAt: '2026-01-01T00:00:00.000Z' });
    const slugged = insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by, release_id, serializer_version, op)
       VALUES ('endpoint', 'e1', 1, '{}', 'user', ?, 'v1', 'create'),
              ('endpoint', 'e1', 2, '{}', 'user', ?, 'v1', 'update'),
              ('endpoint', 'e2', 1, '{}', 'user', NULL, 'v1', 'create')`,
    ).run(legacy, slugged);
    db.prepare(
      `INSERT INTO file_version (path, version, data, serializer_version, op, release_id, changed_by, rootId)
       VALUES ('a.md', 1, '{}', 'v1', 'create', ?, 'user', 'pages'),
              ('a.md', 2, '{}', 'v1', 'update', ?, 'user', 'pages'),
              ('b.md', 1, '{}', 'v1', 'create', NULL, 'user', 'pages')`,
    ).run(legacy, slugged);
    const links = () => ({
      entity: db.prepare(`SELECT id, release_id FROM entity_version ORDER BY id`).all(),
      file: db.prepare(`SELECT id, release_id FROM file_version ORDER BY id`).all(),
      releaseIds: db.prepare(`SELECT id, name FROM spec_release ORDER BY id`).all(),
    });
    const before = links();

    run();
    run();

    expect(links()).toEqual(before);
  });

  it('[section:ei45zffm] an existing file whose content differs from its row is not overwritten, and a warning is logged', () => {
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    const foreign = {
      name: '0.2.0',
      slug: '0-2-0',
      description: 'edited elsewhere',
      createdAt: '2026-02-01T00:00:00.000Z',
      createdBy: 'user',
      roots: ['pages'],
    };
    fs.writeFileSync(fileOf('0-2-0'), JSON.stringify(foreign, null, 2) + '\n');
    const bytes = fs.readFileSync(fileOf('0-2-0'), 'utf8');

    const report = run();

    expect(report.written).toEqual([]);
    expect(report.conflicts).toEqual(['0-2-0']);
    expect(fs.readFileSync(fileOf('0-2-0'), 'utf8')).toBe(bytes);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('0-2-0.json');
    expect(warnings[0]).toContain('differs');
  });

  it('[section:ei45zffm] a legacy row whose slug file differs keeps that file, warns, and takes a suffixed slug', () => {
    insertRow({ name: '0.1.0', slug: null, createdAt: '2026-01-01T00:00:00.000Z' });
    fs.writeFileSync(
      fileOf('0-1-0'),
      JSON.stringify({ name: 'other', slug: '0-1-0', description: 'x', createdAt: '2025-01-01T00:00:00.000Z', createdBy: 'user', roots: [] }),
    );
    const bytes = fs.readFileSync(fileOf('0-1-0'), 'utf8');

    const report = run();

    expect(fs.readFileSync(fileOf('0-1-0'), 'utf8')).toBe(bytes);
    expect(report.conflicts).toEqual(['0-1-0']);
    expect(report.written).toEqual(['0-1-0-2']);
    expect(warnings).toHaveLength(1);
    expect((db.prepare(`SELECT slug FROM spec_release`).get() as { slug: string }).slug).toBe('0-1-0-2');
  });

  it('[section:m17reldisk] a row whose file cannot be written is reported failed, never thrown, and does not block the rows after it', () => {
    const broken = insertRow({ name: '0.1.0', slug: '0-1-0', createdAt: '2026-01-01T00:00:00.000Z' });
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    const write = store.write.bind(store);
    store.write = (slug, data) => {
      if (slug === '0-1-0') throw new Error('disk full');
      write(slug, data);
    };
    const errors: unknown[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    const reports: Array<ReturnType<typeof run>> = [];
    try {
      expect(() => reports.push(run())).not.toThrow();
    } finally {
      console.error = origError;
    }

    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    expect(report.failed).toEqual([broken]);
    expect(report.written).toEqual(['0-2-0']);
    expect(fs.existsSync(fileOf('0-1-0'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(fileOf('0-2-0'), 'utf8')).name).toBe('0.2.0');
    expect(errors).toHaveLength(1);
  });

  it('[section:1dufnk2n] an unreadable existing file is left as it is and warned about', () => {
    insertRow({ name: '0.2.0', slug: '0-2-0', createdAt: '2026-02-01T00:00:00.000Z' });
    fs.writeFileSync(fileOf('0-2-0'), '{ not json');

    const report = run();

    expect(fs.readFileSync(fileOf('0-2-0'), 'utf8')).toBe('{ not json');
    expect(report.conflicts).toEqual(['0-2-0']);
    expect(warnings).toHaveLength(1);
  });
});
