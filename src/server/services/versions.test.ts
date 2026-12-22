import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { applyProjection } from '../db/projection.js';
import { VersionService } from './versions.js';
import { DomainError } from './tags.js';
import { PluginRegistryImpl } from '../core/plugin-host/registry.js';
import { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { fixtureModule } from '../../../tests/helpers/fixture-module.js';
import type { MountContext, PluginHost } from '../core/plugin-host/types.js';
import type { EntityStore } from './entity-store.js';
import type { TagsService } from './tags.js';
import { registerFixtureEnvelope } from '../../../tests/helpers/fixture-envelope.js';
import { SPEC_PROJECT_TYPE } from '../project-types/entries.js';

describe('VersionService.restore', () => {
  let db: Database.Database;
  let versions: VersionService;
  let hostRestore: ReturnType<typeof vi.fn>;
  let storePersist: ReturnType<typeof vi.fn>;
  let storeRemove: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    /**
     * 2.0.0: entity tables are PROJECTIONS, not migrations — `runMigrations` no
     * longer creates one. The delete branch under test writes through the
     * projection door, so the fake `dto` type needs the table its fake
     * declaration describes.
     */
    db.exec(`CREATE TABLE dto (slug TEXT NOT NULL PRIMARY KEY, title TEXT)`);
    versions = new VersionService(db);

    hostRestore = vi.fn(() => ({ op: 'updated' as const, entity: null }));
    storePersist = vi.fn();
    storeRemove = vi.fn();
    // Fakes: VersionService.restore() only calls host.restore/getEntity and
    // entityStore.persist directly — the delegated plugin restore machinery
    // (HostEntityWriter → serializer.restore) is exercised elsewhere.
    const fakeHost = {
      restore: hostRestore,
      /**
       * 2.0.0 tier K — the delete branch goes through `HostEntityWriter.delete`,
       * which is now the PROJECTION door: it needs the module's `data.schema`,
       * not a registered service. The `dto` table exists because `runMigrations`
       * created it, so a declared `name` column is enough to make the delete real.
       */
      getEntity: () => ({
        type: 'dto',
        payloadVersion: 1,
        data: { schema: { name: { type: 'string' } } },
      }),
      getEntityService: () => null,
    } as unknown as PluginHost;
    const fakeEntityStore = { persist: storePersist, remove: storeRemove } as unknown as EntityStore;
    const fakeTagsService = {} as TagsService;

    // getEntity: null ⇒ captureEntitySnapshot's post-restore capture falls
    // back to the last-known version's data instead of re-reading a raw row
    // (fakeHost.restore above doesn't actually write one). hasTable: true ⇒
    // 'dto' resolves fine — this fake models "row absent", not "unresolvable
    // type" (see the ghost-type test below for that distinct failure mode).
    const fakeReader = { getEntity: () => null, hasTable: () => true } as never;
    versions.configureSnapshot(fakeReader, fakeHost);
    versions.configureRestore(fakeEntityStore, fakeTagsService);
  });

  it('throws NOT_FOUND for a version that was never captured', () => {
    expect(() => versions.restore('dto', 'my-dto', 1, 'user')).toThrow(DomainError);
    expect(() => versions.restore('dto', 'my-dto', 1, 'user')).toThrow(/not found/);
  });

  it('throws VALIDATION before boot deps are wired', () => {
    const bare = new VersionService(db);
    expect(() => bare.restore('dto', 'my-dto', 1, 'user')).toThrow(/unavailable before boot completes/);
  });

  it('restores to the target snapshot and captures a new update version', () => {
    versions.createVersion('dto', 'my-dto', { title: 'Foo' }, 'user', 'Created', 'create', '1.1.0');
    versions.createVersion('dto', 'my-dto', { name: 'Bar' }, 'user', 'Renamed', 'update', '1.1.0');

    const result = versions.restore('dto', 'my-dto', 1, 'user');

    expect(hostRestore).toHaveBeenCalledWith(
      'dto',
      { title: 'Foo' },
      expect.objectContaining({ releaseId: null, actor: 'user' }),
    );
    expect(storePersist).toHaveBeenCalledWith('dto', 'my-dto');
    expect(result.op).toBe('update');
    expect(result.changeSummary).toBe('Restored to version 1');
    expect(result.version).toBe(3);
  });

  it('restoring to a delete-tombstone version deletes instead of crashing on null data', () => {
    // A real row, because the delete now goes through the projection: with no
    // row there is nothing to delete and nothing to capture, and the test would
    // pass for the wrong reason.
    db.prepare(`INSERT INTO dto (slug, title) VALUES ('my-dto', 'Foo')`).run();
    versions.createVersion('dto', 'my-dto', { title: 'Foo' }, 'user', 'Created', 'create', '1.1.0');
    versions.createVersion('dto', 'my-dto', null, 'user', 'Deleted', 'delete', '1.1.0');

    const result = versions.restore('dto', 'my-dto', 2, 'user');

    // Never hands null data to a serializer's restore() — routes through the
    // generic delete path instead (mirroring release.ts's delete branch).
    expect(hostRestore).not.toHaveBeenCalled();
    expect(storeRemove).toHaveBeenCalledWith('dto', 'my-dto');
    expect(storePersist).not.toHaveBeenCalled();
    expect(result.op).toBe('delete');
  });

  it('takes the delete path for a legacy row with null data but no stored op', () => {
    // Pre-M17 rows have no `op` column value at all — VersionDetail.op comes
    // back undefined (toDetail omits it when falsy), so the guard must not
    // rely on `op === 'delete'` alone; `data === null` must also trigger it.
    db.prepare(`INSERT INTO dto (slug, title) VALUES ('my-dto', 'Foo')`).run();
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by, op)
       VALUES ('dto', 'my-dto', 1, 'null', 'user', NULL)`,
    ).run();

    const result = versions.restore('dto', 'my-dto', 1, 'user');

    expect(hostRestore).not.toHaveBeenCalled();
    expect(result.op).toBe('delete');
  });
});

describe('VersionService.captureEntitySnapshot — generic plugin types (M17)', () => {
  /**
   * `snapshotThrows` no longer rigs a `serializer.snapshot` — there is no such
   * slot as of 0.2.9, and a module declaring no `data.schema` cannot register at
   * all. It now makes the HOST's snapshot throw, which is the layer
   * `captureEntitySnapshot` actually calls and therefore the layer whose failure
   * this test is about. How a snapshot comes to fail is the generator's business;
   * that a failure is logged and rethrown with no row left behind is this one's.
   */
  function setupHost(type: string, opts: { snapshotThrows?: boolean } = {}) {
    const db = new Database(':memory:');
    runMigrations(db);
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, fixtureModule(type, opts));
    // The fixture envelope is the whole pool and no plugin is disabled: `type` is active.
    const host = registry.consolidate({}, SPEC_PROJECT_TYPE);
    // 2.0.0: the fixture's table comes from its `data.schema`, generated here
    // exactly as ProjectContext generates it — before mount, not by it.
    applyProjection(db, host.listAvailable());
    host.mountBackend({ db } as unknown as MountContext);
    const reader = new RawEntityReader(db, host);
    const versions = new VersionService(db);
    if (opts.snapshotThrows) {
      const broken = Object.create(host) as typeof host;
      broken.snapshot = () => {
        throw new Error('boom: no snapshot support');
      };
      versions.configureSnapshot(reader, broken);
    } else {
      versions.configureSnapshot(reader, host);
    }
    return { db, versions };
  }

  it('captures an entity_version row for a type outside the core RawEntityType union', () => {
    const { db, versions } = setupHost('widget');
    db.prepare(`INSERT INTO widget (slug, title) VALUES ('my-widget', 'Hello')`).run();

    const result = versions.captureEntitySnapshot('widget', 'my-widget', 'create', 'user', 'Created', '1.0.0');

    expect(result.version).toBe(1);
    const row = db
      .prepare(
        `SELECT entity_type, entity_slug, data FROM entity_version WHERE entity_type = 'widget' AND entity_slug = 'my-widget'`,
      )
      .get() as { entity_type: string; entity_slug: string; data: string };
    expect(row.entity_type).toBe('widget');
    expect(JSON.parse(row.data)).toMatchObject({ slug: 'my-widget', title: 'Hello' });
  });

  /**
   * 0.2.9 (item 13). The regression this defends actually happened: the argument
   * was made optional and `VersionService` learned to resolve it, but the
   * eighteen per-type call sites kept passing their own semver — so a real AC
   * create still recorded `'1.0.0'`, and every unit test passed, because none of
   * them asserted what a SERVICE writes into the column.
   */
  it('records the manifest payloadVersion when the caller passes no version', () => {
    const { db, versions } = setupHost('widget');
    db.prepare(`INSERT INTO widget (slug, title) VALUES ('my-widget', 'Hello')`).run();

    versions.captureEntitySnapshot('widget', 'my-widget', 'create', 'user', 'Created');

    const row = db
      .prepare(`SELECT serializer_version FROM entity_version WHERE entity_slug = 'my-widget'`)
      .get() as { serializer_version: string };
    expect(row.serializer_version).toBe('1');
  });

  it('lists a captured plugin-type version through the same generic path GET /versions uses', () => {
    const { db, versions } = setupHost('widget');
    db.prepare(`INSERT INTO widget (slug, title) VALUES ('my-widget', 'Hello')`).run();
    versions.captureEntitySnapshot('widget', 'my-widget', 'create', 'user', 'Created', '1.0.0');

    const list = versions.listVersions('widget', 'my-widget');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ version: 1, op: 'create' });
  });

  it('never silently swallows a capture failure — logs and rethrows, and no row is inserted', () => {
    const { db, versions } = setupHost('brokenwidget', { snapshotThrows: true });
    db.prepare(`INSERT INTO brokenwidget (slug, title) VALUES ('oops', 'X')`).run();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      versions.captureEntitySnapshot('brokenwidget', 'oops', 'create', 'user', 'Created', '1.0.0'),
    ).toThrow(/boom: no snapshot support/);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('snapshot capture failed for brokenwidget/oops'),
      expect.any(Error),
    );
    const row = db
      .prepare(`SELECT COUNT(*) AS c FROM entity_version WHERE entity_type = 'brokenwidget'`)
      .get() as { c: number };
    expect(row.c).toBe(0);

    errorSpy.mockRestore();
  });

  it('fails loudly for a type that resolves to no table at all, instead of silently recording a null-data version', () => {
    // 'widget' is registered/active, but 'ghost-type' is not — resolveTable
    // can't find it in ENTITY_TABLES or via host.getEntity(type)?.table. This
    // must be distinguished from "row not found" (which legitimately falls
    // back to the last-known snapshot for a post-delete capture) — an
    // unresolvable type is a hard configuration error, not an absent row.
    const { db, versions } = setupHost('widget');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() =>
      versions.captureEntitySnapshot('ghost-type', 'nope', 'create', 'user', 'Created', '1.0.0'),
    ).toThrow(/no table resolved for type 'ghost-type'/);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('snapshot capture failed for ghost-type/nope'),
      expect.any(Error),
    );
    const row = db
      .prepare(`SELECT COUNT(*) AS c FROM entity_version WHERE entity_type = 'ghost-type'`)
      .get() as { c: number };
    expect(row.c).toBe(0);

    errorSpy.mockRestore();
  });
});
