/**
 * Which entity types a release snapshot covers (0.2.11).
 *
 * The direct regression test for the bug 0.2.11 fixed: the snapshot used to
 * iterate a hardcoded five, so `design-system`, `diagram` and every
 * plugin-contributed type were invisible in every release snapshot.
 *
 * These cases pin both halves of the decision. The first is the fix. The
 * second is the deliberate limit on it: scope is ACTIVE modules, not every
 * module the host could load, because a snapshot may only name types this
 * installation can also diff, upgrade and restore.
 *
 * 2.1.111 (M17 `yukdkiup`): the snapshot is read from git — the entity files
 * in the tree of the release's commit-marker — so the fixtures commit files;
 * the version tables play no part.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { ReleaseFileStore } from './release-store.js';
import { GitService } from './git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { FileVersionService } from './file-version.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { EntityStore } from './entity-store.js';

/**
 * Three ACTIVE types. `endpoint` stands for the types the old hardcoded list
 * already covered; `design-system` and `diagram` are the ones it silently
 * dropped. `retired` is deliberately absent from `listEntities()` — it has
 * files in the entity store, as a deactivated type genuinely would.
 */
const ACTIVE = [
  { type: 'endpoint', payloadVersion: 1 },
  { type: 'design-system', payloadVersion: 2 },
  { type: 'diagram', payloadVersion: 1 },
];

const fakeHost = {
  listEntities: () => ACTIVE,
  getEntity: (type: string) => ACTIVE.find((m) => m.type === type) ?? null,
  diff: (type: string, a: unknown, b: unknown) => diffEntity(fakeHost, type, a, b),
} as unknown as PluginHost;

const fakeFileSerializer = { version: 'v1', diff: () => null } as unknown as FileSerializer;

describe('ReleaseService — snapshot type coverage (0.2.11)', () => {
  let db: Database.Database;
  let cwd: string;
  let entitiesDir: string;
  let releases: ReleaseService;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-snap-coverage-'));
    entitiesDir = path.join(cwd, '.claude4spec', 'entities');
    fs.mkdirSync(entitiesDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'test' }));

    releases = new ReleaseService(
      db,
      fakeHost,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      fakeFileSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      cwd,
      [],
      [],
    );
    releases.setEntityStore({
      root: entitiesDir,
      parseRelPath: (rel: string) => {
        const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
        return m ? { type: m[1]!, slug: m[2]! } : null;
      },
    } as unknown as EntityStore);
    releases.setReleaseFlagRootDirs([entitiesDir]);
    const store = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    store.ensureRoot();
    releases.setReleaseStore(store);
    releases.setGitService(new GitService(cwd, []));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function writeEntity(type: string, slug: string, data: unknown): void {
    fs.mkdirSync(path.join(entitiesDir, type), { recursive: true });
    fs.writeFileSync(path.join(entitiesDir, type, `${slug}.json`), JSON.stringify(data));
  }

  /** Cuts a release and commits it — that commit is its marker, whose tree is its state. */
  async function releasedSnapshot() {
    const id = releases.createRelease({ name: 'v1', description: 'First' }, 'user').id;
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-m', 'v1'], { cwd });
    return releases.getReleaseSnapshot(id);
  }

  it('captures design-system and diagram, which the hardcoded five omitted', async () => {
    writeEntity('endpoint', 'e-1', { slug: 'e-1' });
    writeEntity('design-system', 'ds-1', { slug: 'ds-1', name: 'DS' });
    writeEntity('diagram', 'd-1', { slug: 'd-1', format: 'mermaid' });

    const snapshot = await releasedSnapshot();
    const captured = snapshot.entities.map((e) => `${e.type}/${e.slug}`).sort();

    expect(captured).toEqual(['design-system/ds-1', 'diagram/d-1', 'endpoint/e-1']);
  });

  it('records a serializer version for every covered type', async () => {
    writeEntity('design-system', 'ds-1', { slug: 'ds-1' });

    // Keyed SINGULAR by type id.
    expect((await releasedSnapshot()).serializer_versions).toMatchObject({
      endpoint: '1',
      'design-system': '2',
      diagram: '1',
    });
  });

  /**
   * The scope limit. A deactivated type's files stay in the repository — so
   * nothing is lost by excluding them here, and re-activating the type makes
   * every past snapshot complete again.
   */
  it('excludes a type that is not active, even though its files exist', async () => {
    writeEntity('endpoint', 'e-1', { slug: 'e-1' });
    writeEntity('retired', 'r-1', { slug: 'r-1' });

    const snapshot = await releasedSnapshot();

    expect(snapshot.entities.map((e) => e.type)).toEqual(['endpoint']);
    expect(snapshot.serializer_versions).not.toHaveProperty('retired');
    // The file is still there — excluded from the snapshot, not deleted.
    expect(fs.existsSync(path.join(entitiesDir, 'retired', 'r-1.json'))).toBe(true);
  });

  /**
   * 2.1.55 (M17 dto `spec-snapshot-entity-row`): one entity entry of a
   * `SpecSnapshot` is exactly `{ type, slug, op, data }`. 2.1.111: the state is
   * the files present in the tree of the release's marker, so an entity deleted before it
   * is simply absent — there is no tombstone to carry.
   */
  it('[entity:spec-snapshot-entity-row] an entity row carries exactly type, slug, op and data, and a deleted entity is absent', async () => {
    writeEntity('endpoint', 'e-1', { slug: 'e-1', summary: 'live' });
    writeEntity('endpoint', 'e-2', { slug: 'e-2' });
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-m', 'both'], { cwd });
    fs.rmSync(path.join(entitiesDir, 'endpoint', 'e-2.json'));

    const rows = (await releasedSnapshot()).entities;

    expect(rows.map((r) => [r.slug, r.op])).toEqual([['e-1', 'create']]);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['data', 'op', 'slug', 'type']);
      expect(typeof row.type).toBe('string');
      expect(typeof row.slug).toBe('string');
      expect(['create', 'update', 'delete']).toContain(row.op);
      expect(typeof row.data).toBe('object');
    }
    expect(rows[0]?.data).toEqual({ slug: 'e-1', summary: 'live' });
  });
});
