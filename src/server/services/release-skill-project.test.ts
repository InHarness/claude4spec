/**
 * 2.1.77 (M17 L19 `tutwwt5x`) — the release axis in a project of type `skill`,
 * which lacks the capability `entities`. The project context wires the
 * capability into the release service (`setEntitiesCapability`), as it reads it
 * from the project's type. The fixtures DO hold entity files and
 * `entity_version` rows: the branch is taken by the capability, not by the
 * accident of an empty table or an empty directory.
 *
 * 2.1.111: the delta and the counter are read from git (each release's marker tree), so
 * the fixtures commit their files; the restore still reads the version tables.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { FileVersionService } from './file-version.js';
import { ReleaseFileStore } from './release-store.js';
import { GitService } from './git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { EntityStore } from './entity-store.js';
import { releasesRouter } from '../routes/releases.js';
import { errorHandler } from '../routes/errors.js';
import { unreleasedCountOf } from '../../shared/unreleased-counter.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';

const endpointModule = {
  type: 'endpoint',
  payloadVersion: 1,
  data: { schema: { slug: { type: 'string' }, title: { type: 'string' } } },
};
// A host that still enumerates a type — the capability, not the host, decides.
const fakeHost = {
  listEntities: () => [endpointModule],
  getEntity: (type: string) => (type === 'endpoint' ? endpointModule : null),
  diff: (type: string, a: unknown, b: unknown) => diffEntity(fakeHost, type, a, b),
} as unknown as PluginHost;

const noopDiff = { added_sections: [], removed_sections: [], modified_sections: [], moved_sections: [], frontmatter_diff: null, xml_refs_diff: null };
const fakeFileSerializer = {
  version: 'v1',
  diff: (a: unknown, b: unknown, path: string, rootId: string) => {
    if (a == null && b == null) return { rootId, path, op: 'noop', ...noopDiff };
    if (a == null) return { rootId, path, op: 'created', ...noopDiff };
    if (b == null) return { rootId, path, op: 'deleted', ...noopDiff };
    return { rootId, path, op: JSON.stringify(a) === JSON.stringify(b) ? 'noop' : 'modified', ...noopDiff };
  },
  snapshotFromContent: (_path: string, content: string) => ({ content }),
} as unknown as FileSerializer;

const skillHasEntities = () => hostProjectTypeRegistry().get('skill')!.capabilities.subjects.includes('entities');

describe('releases in a project of type `skill` — pages only (2.1.77, M17 `tutwwt5x`)', () => {
  let db: Database.Database;
  let cwd: string;
  let releases: ReleaseService;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-skill-'));
    const pagesDir = path.join(cwd, 'pages');
    const entitiesDir = path.join(cwd, '.claude4spec', 'entities');
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.mkdirSync(path.join(entitiesDir, 'endpoint'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'test' }));

    releases = new ReleaseService(
      db,
      fakeHost,
      {} as unknown as VersionService,
      new FileVersionService(db, fakeFileSerializer),
      fakeFileSerializer,
      { listSlugs: () => ['e1'] } as unknown as RawEntityReader,
      {} as unknown as TagsService,
      { rootId: 'pages', listMarkdownFiles: async () => ['a.md'] } as unknown as PagesService,
      () => null,
      cwd,
      ['pages'],
      [pagesDir],
    );
    // What the project context does for a `skill` project.
    releases.setEntitiesCapability(skillHasEntities());
    // The entity files would be classified as entities — only the capability drops them.
    releases.setEntityStore({
      root: entitiesDir,
      parseRelPath: (rel: string) => {
        const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
        return m ? { type: m[1]!, slug: m[2]! } : null;
      },
    } as unknown as EntityStore);
    const store = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    store.ensureRoot();
    releases.setReleaseStore(store);
    releases.setGitService(new GitService(cwd, [pagesDir]));
  });
  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function insertEntityVersion(slug: string, version: number, title: string, releaseId: number | null, op = 'create') {
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by, release_id, serializer_version, op)
       VALUES ('endpoint', ?, ?, ?, 'user', ?, 'v1', ?)`,
    ).run(slug, version, JSON.stringify({ slug, title }), releaseId, op);
  }
  function insertPageVersion(path: string, version: number, content: string, releaseId: number | null, op = 'create') {
    db.prepare(
      `INSERT INTO file_version (path, version, data, serializer_version, op, release_id, changed_by, rootId)
       VALUES (?, ?, ?, 'v1', ?, ?, 'user', 'pages')`,
    ).run(path, version, JSON.stringify({ content }), op, releaseId);
  }
  function writeEntity(slug: string, title: string): void {
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'entities', 'endpoint', `${slug}.json`), JSON.stringify({ slug, title }));
  }
  function writePage(rel: string, content: string): void {
    fs.writeFileSync(path.join(cwd, 'pages', rel), content);
  }
  function commitAll(message: string): void {
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-m', message], { cwd });
  }

  it('the type `skill` has no `entities` capability — the premise', () => {
    expect(skillHasEntities()).toBe(false);
  });

  it('[ac:ac-w-projekcie-typu-skill-zwrot-utworzen] in a `skill` project the release-create return carries an empty per-entity-type breakdown', () => {
    insertEntityVersion('e1', 1, 'unreleased', null);
    insertPageVersion('a.md', 1, 'page', null);

    const rel = releases.createRelease({ name: 'v1', description: 'First release.' }, 'user');

    expect(rel.countBreakdown.entities).toEqual({});
    // The page total is there; the total counts pages only.
    expect(rel.countBreakdown.pages).toBe(1);
    expect(rel.countBreakdown.total).toBe(1);
    // The release assigned itself no entity version.
    const assigned = db.prepare(`SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NOT NULL`).get() as { n: number };
    expect(assigned.n).toBe(0);
  });

  it('[ac:ac-w-projekcie-typu-skill-delta-release] in a `skill` project the release_diff delta between two releases has no entity position', async () => {
    commitAll('base');
    writeEntity('e1', 'in v1');
    writePage('a.md', 'in v1');
    releases.createRelease({ name: 'v1', description: 'First release.' }, 'user');
    commitAll('v1');
    writeEntity('e1', 'in v2');
    writeEntity('e2', 'new in v2');
    writePage('a.md', 'in v2');
    releases.createRelease({ name: 'v2', description: 'Second release.' }, 'user');
    commitAll('v2');

    const delta = await releases.getReleaseDiff(releases.resolveReleaseId('v1'), releases.resolveReleaseId('v2'));
    expect(delta.entities).toEqual([]);
    // The page dimension works unchanged.
    expect(delta.pages.map((p) => p.path)).toEqual(['a.md']);
    // Nor does the snapshot carry an entity.
    expect((await releases.getReleaseSnapshot(releases.resolveReleaseId('v2'))).entities).toEqual([]);

    // The same through the route the channels render.
    const app = express().use(express.json()).use('/api/releases', releasesRouter(releases)).use(errorHandler);
    const res = await request(app).get('/api/releases/v1/diff/v2?view=operation');
    expect(res.status).toBe(200);
    expect(res.body.data.entities ?? []).toEqual([]);
    expect(res.body.data.total?.entities ?? 0).toBe(0);
  });

  it('[ac:ac-w-projekcie-typu-skill-licznik-niezre] in a `skill` project the unreleased counter equals the number of changed pages', async () => {
    writePage('a.md', 'released');
    releases.createRelease({ name: 'v1', description: 'First release.' }, 'user');
    commitAll('v1');
    // Uncommitted since v1: one page edited, one added — and two entity files,
    // which a project with `entities` would count.
    writePage('a.md', 'edited');
    writePage('b.md', 'new');
    writeEntity('e1', 'unreleased');
    writeEntity('e2', 'unreleased');

    // The counter: the light delta newest release → current, summed by the shared function.
    const app = express().use(express.json()).use('/api/releases', releasesRouter(releases)).use(errorHandler);
    const res = await request(app).get('/api/releases/v1/diff/current?view=operation&summaryOnly=true');
    expect(res.status).toBe(200);
    expect(unreleasedCountOf(res.body.data.total)).toBe(2);
    expect(res.body.data.entities ?? []).toEqual([]);
  });

  it('[ac:ac-w-projekcie-typu-skill-przywrocenie-c] in a `skill` project restoring the whole specification to a release adds only page versions to the history', async () => {
    const v1 = Number(db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('v1','v1','First release.','user','2026-01-01T00:00:00.000Z')`).run().lastInsertRowid);
    insertEntityVersion('e1', 1, 'in v1', v1);
    insertPageVersion('a.md', 1, 'in v1', v1);
    const restoreEntity = vi.spyOn(releases, 'restoreEntity');
    const restorePage = vi
      .spyOn(releases, 'restorePage')
      .mockImplementation(async ({ path }) => ({ path, op: 'update', warnings: [] }) as never);
    const entityRowsBefore = (db.prepare(`SELECT COUNT(*) AS n FROM entity_version`).get() as { n: number }).n;

    const result = await releases.restoreSpec({ releaseId: v1 });

    // The `restorePage` loop alone: no topological sort, no `restoreEntity`.
    expect(restoreEntity).not.toHaveBeenCalled();
    expect(result.entityResults).toEqual([]);
    expect(restorePage).toHaveBeenCalledWith(expect.objectContaining({ path: 'a.md', releaseId: v1 }), 'user');
    expect(result.pageResults.map((p) => p.path)).toEqual(['a.md']);
    // No entity version was added to the history.
    expect((db.prepare(`SELECT COUNT(*) AS n FROM entity_version`).get() as { n: number }).n).toBe(entityRowsBefore);
  });
});
