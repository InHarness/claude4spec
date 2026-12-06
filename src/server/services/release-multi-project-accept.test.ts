import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { FileVersionService } from './file-version.js';
import { ReleaseFileStore } from './release-store.js';
import { releaseMutexFor, releaseMutexOrder, withReleaseMutexes } from './release-mutex.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';

/**
 * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`) — the acceptance variant of
 * `createRelease` for a LIST of projects: files → cache → transactions, in
 * the fixed mutex order (ascending by the project directory's path); a refusal
 * of any project's transaction before the first commit removes the release
 * files of all projects. And the mutexes of a multi-project operation, taken
 * in that order, so two such operations sharing a project never deadlock.
 */

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const serializer = { version: 'v1' } as unknown as FileSerializer;
const SHADOW = { id: 'run-7/work', tipSha: 'a'.repeat(40) };

interface Project {
  dir: string;
  db: Database.Database;
  pageVersions: FileVersionService;
  service: ReleaseService;
}

describe('acceptance variant for a list of projects (M17 wh8x023p)', () => {
  let base: string;
  const projects: Project[] = [];

  function project(name: string): Project {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by) VALUES ('endpoint', ?, 1, '{}', 'user')`,
    ).run(`${name}-endpoint`);
    db.prepare(
      `INSERT INTO file_version (path, version, data, serializer_version, op, changed_by, rootId) VALUES (?, 1, '# x', 'v1', 'create', 'user', 'pages')`,
    ).run(`${name}.md`);
    const pageVersions = new FileVersionService(db, serializer);
    const service = new ReleaseService(
      db,
      fakeHost,
      {} as unknown as VersionService,
      pageVersions,
      serializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
    );
    service.setReleaseStore(
      new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as unknown as SelfWriteSuppressor),
    );
    const p = { dir, db, pageVersions, service };
    projects.push(p);
    return p;
  }

  const releaseFile = (p: Project, slug: string): string => path.join(p.dir, '.claude4spec', 'releases', `${slug}.json`);
  const releaseRows = (p: Project): unknown[] => p.db.prepare('SELECT name, slug FROM spec_release').all();
  const unassigned = (p: Project): number =>
    (p.db.prepare('SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL').get() as { n: number }).n +
    (p.db.prepare('SELECT COUNT(*) AS n FROM file_version WHERE release_id IS NULL').get() as { n: number }).n;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-multi-'));
  });

  afterEach(() => {
    for (const p of projects.splice(0)) p.db.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('[section:wh8x023p] creates one release per project, all carrying acceptedShadow, each assigning its own unreleased versions, answered in the mutex order', () => {
    const beta = project('beta');
    const alpha = project('alpha');

    const created = ReleaseService.createAcceptingReleases(
      [
        { service: beta.service, name: ' b-1 ', description: 'beta release', shadowEntityVersions: [] },
        { service: alpha.service, name: 'a-1', description: ' alpha release ', shadowEntityVersions: [] },
      ],
      SHADOW,
      'user',
    );

    // Ascending by the project directory's path: alpha before beta.
    expect(created.map((r) => r.name)).toEqual(['a-1', 'b-1']);
    expect(created.map((r) => r.description)).toEqual(['alpha release', 'beta release']);
    for (const [p, slug] of [
      [alpha, 'a-1'],
      [beta, 'b-1'],
    ] as const) {
      expect(JSON.parse(fs.readFileSync(releaseFile(p, slug), 'utf8'))).toMatchObject({ name: slug, acceptedShadow: SHADOW });
      expect(releaseRows(p)).toEqual([{ name: slug, slug }]);
      expect(unassigned(p)).toBe(0);
      expect(p.service.getRelease(slug).acceptedShadow).toEqual(SHADOW);
    }
  });

  it('[ac:ac-odmowa-transakcji-drugiego-projektu-w] a refused transaction of the second project removes the release files (and cache rows) of both projects and assigns nothing in either', () => {
    const alpha = project('alpha');
    const beta = project('beta');
    // beta is second in the mutex order; its transaction is refused.
    beta.pageVersions.assignToRelease = () => {
      throw new Error('beta transaction refused');
    };

    expect(() =>
      ReleaseService.createAcceptingReleases(
        [
          { service: alpha.service, name: 'a-1', description: 'alpha', shadowEntityVersions: [] },
          { service: beta.service, name: 'b-1', description: 'beta', shadowEntityVersions: [] },
        ],
        SHADOW,
        'user',
      ),
    ).toThrow('beta transaction refused');

    expect(fs.existsSync(releaseFile(alpha, 'a-1'))).toBe(false);
    expect(fs.existsSync(releaseFile(beta, 'b-1'))).toBe(false);
    expect(releaseRows(alpha)).toEqual([]);
    expect(releaseRows(beta)).toEqual([]);
    expect(unassigned(alpha)).toBe(2);
    expect(unassigned(beta)).toBe(2);
    expect(alpha.db.inTransaction).toBe(false);
    expect(beta.db.inTransaction).toBe(false);
  });

  it('[section:wh8x023p] validation of every project comes first: a reserved name of one project writes no file anywhere', () => {
    const alpha = project('alpha');
    const beta = project('beta');

    expect(() =>
      ReleaseService.createAcceptingReleases(
        [
          { service: alpha.service, name: 'a-1', description: 'alpha', shadowEntityVersions: [] },
          { service: beta.service, name: 'current', description: 'beta', shadowEntityVersions: [] },
        ],
        SHADOW,
        'user',
      ),
    ).toThrow(expect.objectContaining({ code: 'RELEASE_NAME_RESERVED' }));
    for (const p of [alpha, beta]) {
      const dir = path.join(p.dir, '.claude4spec', 'releases');
      expect(fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []).toEqual([]);
    }
    expect(releaseRows(alpha)).toEqual([]);
    expect(releaseRows(beta)).toEqual([]);
  });

  it('[section:wh8x023p] a project listed twice is refused', () => {
    const alpha = project('alpha');
    expect(() =>
      ReleaseService.createAcceptingReleases(
        [
          { service: alpha.service, name: 'a-1', description: 'alpha', shadowEntityVersions: [] },
          { service: alpha.service, name: 'a-2', description: 'alpha again', shadowEntityVersions: [] },
        ],
        SHADOW,
        'user',
      ),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
    expect(releaseRows(alpha)).toEqual([]);
  });

  it('[section:g4rsukyw] the mutex order is ascending by the resolved project path, without duplicates', () => {
    expect(releaseMutexOrder(['/w/b', '/w/a/', '/w/c', '/w/a'])).toEqual(['/w/a', '/w/b', '/w/c'].map((p) => path.resolve(p)));
  });

  it('[ac:ac-dwa-przyjecia-wieloprojektowe-o-wspol] two multi-project operations sharing a project, listed in opposite orders, take the mutexes in the same order and both finish; a plain release waiting on the shared mutex finishes too', async () => {
    const a = path.join(base, 'a');
    const b = path.join(base, 'b');
    const c = path.join(base, 'c');
    const log: string[] = [];
    let openFirst!: () => void;
    const firstHolds = new Promise<void>((resolve) => (openFirst = resolve));

    // The first operation lists b before a, the second a before b: both take a first.
    const first = withReleaseMutexes([b, a], async () => {
      log.push('first:in');
      await firstHolds;
      log.push('first:out');
    });
    const second = withReleaseMutexes([c, a, b], async () => {
      log.push('second:in');
    });
    const plain = releaseMutexFor(b).run(async () => {
      log.push('plain');
    });
    // Let the queued turns settle before the first operation lets go: the
    // second waits on the shared mutex `a`, which the first holds.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log).toContain('first:in');
    expect(log).not.toContain('second:in');
    openFirst();

    const settled = await Promise.race([
      Promise.all([first, second, plain]).then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('deadlock'), 2000)),
    ]);
    expect(settled).toBe('done');
    expect(log.indexOf('first:out')).toBeLessThan(log.indexOf('second:in'));
    expect(log).toContain('plain');
  });
});
