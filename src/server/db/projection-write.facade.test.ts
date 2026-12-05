/**
 * 2.1.118 (M13) — the restore/write FACADE of an entity: `upsertProjectionRow`,
 * the one write every door with a `data.schema` lands in.
 *
 * Three sentences of the former composite criterion live here:
 *   - `EntityWriter` (M17) and the write routes write through
 *     `upsert(slug, input, actor, opts)` and get back `{ entity, op, warnings? }`;
 *   - `opts.capture` decides whether an `entity_version` row is written;
 *   - `opts.writeFile` decides whether the entity file is written.
 *
 * The facade is spied rather than replaced: every call below still performs the
 * real write, so what the assertions read back is what the facade returned.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import request from 'supertest';
import { applyProjection } from './projection.js';
import * as projectionWrite from './projection-write.js';
import type { WritableModule } from './projection-write.js';
import { HostEntityWriter } from '../services/entity-writer.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { TagsService } from '../services/tags.js';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';
import { fixtureModule } from '../../../tests/helpers/fixture-module.js';

vi.mock('./projection-write.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./projection-write.js')>();
  return { ...actual, upsertProjectionRow: vi.fn(actual.upsertProjectionRow) };
});

const upsertSpy = vi.mocked(projectionWrite.upsertProjectionRow);

const memo: WritableModule = {
  type: 'memo',
  payloadVersion: 1,
  data: {
    schema: {
      title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
      buddy: { type: 'string', ref: 'memo', onMissing: 'warn', onDelete: 'leave-dangling' },
      updatedAt: { type: 'string', column: 'updated_at', systemManaged: true, computedDefault: 'now' },
    },
  },
};

function memoDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS entity_tag (
      entity_type TEXT NOT NULL,
      entity_slug TEXT NOT NULL,
      tag_slug    TEXT NOT NULL,
      PRIMARY KEY (entity_type, entity_slug, tag_slug)
    );
  `);
  applyProjection(db, [memo]);
  return db;
}

const openDbs: Database.Database[] = [];
let app: TestApp | null = null;
afterEach(() => {
  upsertSpy.mockClear();
  for (const db of openDbs.splice(0)) db.close();
  app?.cleanup();
  app = null;
});

function fresh(): Database.Database {
  const db = memoDb();
  openDbs.push(db);
  return db;
}

describe('the entity write facade (M13, 2.1.118)', () => {
  it('[ac:ac-serwis-encji-wystawia-dwie-rozlaczne-za-2] EntityWriter and the write routes write through upsert(slug, input, actor, opts), which returns { entity, op, warnings? }', async () => {
    // ── EntityWriter (M17) ────────────────────────────────────────────────
    const db = fresh();
    const host = { getEntity: (type: string) => (type === 'memo' ? memo : null) } as unknown as PluginHost;
    const writer = new HostEntityWriter(host, { assignTags: vi.fn() } as unknown as TagsService, {}, { db, versions: null });

    const written = writer.upsert('memo', 'm1', { title: 'one', buddy: 'ghost' }, 'user');
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    const [, module, slug, input, actor, opts] = upsertSpy.mock.calls[0]!;
    expect((module as WritableModule).type).toBe('memo');
    expect([slug, input, actor]).toEqual(['m1', { title: 'one', buddy: 'ghost' }, 'user']);
    expect(opts).toMatchObject({ capture: true, writeFile: false });
    // What the writer hands back IS the facade's result, in its shape.
    expect(written).toBe(upsertSpy.mock.results[0]!.value);
    expect(written).toMatchObject({ entity: { slug: 'm1', title: 'one' }, op: 'created' });
    expect(written!.warnings).toEqual([expect.stringMatching(/ghost/)]);
    expect(Object.keys(written!).sort()).toEqual(['entity', 'op', 'warnings']);

    const again = writer.upsert('memo', 'm1', { title: 'one again' }, 'user');
    expect(again).toMatchObject({ entity: { title: 'one again', slug: 'm1' }, op: 'updated' });

    // ── the write routes (`POST` / `PATCH` of the generated router) ────────
    app = await createTestApp({ extraModules: [fixtureModule('gizmo')] });
    upsertSpy.mockClear();
    const created = await request(app.app).post('/api/gizmos').send({ title: 'First gizmo' });
    expect(created.status).toBe(201);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    const [, routeModule, routeSlug, routeInput, routeActor, routeOpts] = upsertSpy.mock.calls[0]!;
    expect((routeModule as WritableModule).type).toBe('gizmo');
    expect(routeSlug).toBe('first-gizmo');
    expect(routeInput).toMatchObject({ title: 'First gizmo' });
    expect(routeActor).toBe('user');
    expect(routeOpts).toMatchObject({ capture: expect.any(Boolean), writeFile: expect.any(Boolean) });
    expect(upsertSpy.mock.results[0]!.value).toMatchObject({ entity: { slug: 'first-gizmo' }, op: 'created' });

    const patched = await request(app.app).patch('/api/gizmos/first-gizmo').send({ title: 'Renamed title' });
    expect(patched.status).toBe(200);
    expect(upsertSpy).toHaveBeenCalledTimes(2);
    const [, , patchSlug, patchInput, patchActor] = upsertSpy.mock.calls[1]!;
    expect([patchSlug, patchActor]).toEqual(['first-gizmo', 'user']);
    expect(patchInput).toMatchObject({ title: 'Renamed title' });
    expect(upsertSpy.mock.results[1]!.value).toMatchObject({ entity: { slug: 'first-gizmo' }, op: 'updated' });
  });

  it('[ac:ac-serwis-encji-wystawia-dwie-rozlaczne-za-3] opts.capture decides whether an entity_version is captured', () => {
    const db = fresh();
    const captureEntitySnapshot = vi.fn();
    const deps = { db, versions: { captureEntitySnapshot } };

    projectionWrite.upsertProjectionRow(deps, memo, 'off', { title: 'off' }, 'agent', { capture: false, writeFile: false });
    expect(captureEntitySnapshot).not.toHaveBeenCalled();

    projectionWrite.upsertProjectionRow(deps, memo, 'on', { title: 'on' }, 'agent', { capture: true, writeFile: false });
    expect(captureEntitySnapshot).toHaveBeenCalledTimes(1);
    expect(captureEntitySnapshot).toHaveBeenCalledWith('memo', 'on', 'create', 'agent', 'Created');

    projectionWrite.upsertProjectionRow(deps, memo, 'on', { title: 'on, again' }, 'user', { capture: true, writeFile: false });
    expect(captureEntitySnapshot).toHaveBeenCalledTimes(2);
    expect(captureEntitySnapshot).toHaveBeenLastCalledWith('memo', 'on', 'update', 'user', 'Updated');

    projectionWrite.upsertProjectionRow(deps, memo, 'on', { title: 'quiet' }, 'user', { capture: false, writeFile: false });
    expect(captureEntitySnapshot).toHaveBeenCalledTimes(2);
    // Both rows were written either way — the flag gates the version, not the write.
    expect(db.prepare(`SELECT slug, title FROM memo ORDER BY slug`).all()).toEqual([
      { slug: 'off', title: 'off' },
      { slug: 'on', title: 'quiet' },
    ]);
  });

  it('[ac:ac-serwis-encji-wystawia-dwie-rozlaczne-za-4] opts.writeFile decides whether the entity file is written', () => {
    const db = fresh();
    const persist = vi.fn();
    const store = { exists: () => false, read: () => null, persist };
    const deps = { db, store, versions: null };

    projectionWrite.upsertProjectionRow(deps, memo, 'no-file', { title: 'a' }, 'user', { capture: false, writeFile: false });
    expect(persist).not.toHaveBeenCalled();

    projectionWrite.upsertProjectionRow(deps, memo, 'with-file', { title: 'b' }, 'user', { capture: false, writeFile: true });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith('memo', 'with-file');
    // After the commit: the file is derived from a row that is already there.
    const seen = vi.fn(() => db.prepare(`SELECT title FROM memo WHERE slug = 'later'`).get());
    persist.mockImplementation(seen);
    projectionWrite.upsertProjectionRow(deps, memo, 'later', { title: 'c' }, 'user', { capture: false, writeFile: true });
    expect(seen).toHaveReturnedWith({ title: 'c' });

    // Asked for a file with nowhere to write it: refused, and no row left behind.
    expect(() =>
      projectionWrite.upsertProjectionRow({ db, versions: null }, memo, 'orphan', { title: 'd' }, 'user', {
        capture: false,
        writeFile: true,
      }),
    ).toThrow(/writeFile/);
    expect(db.prepare(`SELECT slug FROM memo WHERE slug = 'orphan'`).get()).toBeUndefined();
  });
});
