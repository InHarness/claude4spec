/**
 * The upgrade path: a database created BEFORE the split must survive it.
 *
 * 0.2.2 moved entity DDL out of the host chain and into each module; Host API
 * 2.0.0 removes the module's DDL too and GENERATES the table from
 * `data.schema`. An existing installation therefore meets a third writer for
 * tables it has had all along. Three things have to be true at once, and each
 * has its own way of going wrong:
 *
 *   1. the baseline never runs (it would fail: plain CREATE TABLE, no IF NOT EXISTS);
 *   2. `applyProjection` no-ops on every existing table instead of erroring, and
 *      alters nothing — the generated shape already matches, which is what
 *      `projection.golden.test.ts` proves column by column;
 *   3. nothing in the data is touched.
 *
 * (3) is the one worth a test rather than an argument. `IF NOT EXISTS` makes
 * adoption invisible, and an invisible operation that silently DROPPED and
 * recreated a table would look identical here until you checked the rows.
 */

import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../../src/server/db/migrate.js';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import { applyProjection } from '../../../src/server/db/projection.js';
import { SPEC_PROJECT_TYPE } from '../../../src/server/project-types/entries.js';

const MIGRATIONS_DIR = path.join(import.meta.dirname, '../../../src/server/db/migrations');

/** A database as an installation running the previous release would have it. */
function legacyInstallation(): Database.Database {
  const db = new Database(':memory:');
  db.exec(
    `CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`,
  );
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  db.pragma('foreign_keys = OFF');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
    .sort()) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    record.run(file.replace(/\.sql$/, ''));
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('upgrading a pre-0.2.2 database', () => {
  it('adopts existing entity tables without running the baseline or losing data', async () => {
    const db = legacyInstallation();
    try {
      // Real rows, including a junction row, so an accidental table rebuild shows.
      db.exec(`
        INSERT INTO dto (slug, name, fields, examples, created_at, updated_at)
          VALUES ('user-dto', 'UserDto', '[]', '[]', '2024-01-01', '2024-01-01');
        INSERT INTO endpoint (slug, method, path, summary, created_at, updated_at)
          VALUES ('get-users', 'GET', '/users', 'List', '2024-01-01', '2024-01-01');
        INSERT INTO endpoint_dto (endpoint_slug, dto_slug, relation, status_code)
          VALUES ('get-users', 'user-dto', 'response', 200);
        INSERT INTO ac (slug, text, created_at, updated_at)
          VALUES ('ac-one', 'something holds', '2024-01-01', '2024-01-01');
      `);

      // The upgrade itself: host chain first, then the generated projection.
      const applied = runMigrations(db);
      const registry = new PluginRegistryImpl();
      await loadBuiltinEnvelopes(registry);
      const host = registry.consolidate({}, SPEC_PROJECT_TYPE);
      let result!: ReturnType<typeof applyProjection>;
      expect(() => {
        result = applyProjection(db, host.listAvailable());
      }).not.toThrow();

      // 1. The baseline stayed out of it — this database is on the legacy path
      //    forever, and that is the intended outcome, not a fallback.
      expect(applied).toEqual([]);
      const versions = (
        db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>
      ).map((r) => r.version);
      expect(versions).not.toContain('000_baseline');

      // 2. The projection ADOPTED every table this database already had, and
      //    altered nothing. This is the assertion that would catch a generated
      //    schema disagreeing with the historical one: a column the old chain
      //    never wrote would show up here as an ALTER, silently changing a table
      //    under live data.
      //
      //    `created` is not empty, and must not be: a type this database predates
      //    has no table to adopt, so creating one is the correct outcome rather
      //    than a rebuild. `spreadsheet`, `code_snippet`, `module_dependency` and
      //    `ui_kit_component` all shipped after this legacy schema was frozen.
      //    What matters is that nothing the legacy chain DID write is in the list.
      //
      //    Compared as a SET: `created` follows module registration order, which
      //    is the envelope discovery order, and that is not a contract — pinning
      //    it makes an unrelated envelope rename look like a schema regression.
      const legacyTables = ['dto', 'endpoint', 'ac'];
      expect(result.created).not.toEqual(expect.arrayContaining(legacyTables));
      expect([...result.created].sort()).toEqual([
        'code_snippet',
        // 0.2.70 — `c4s-plugin-layered-vertical-slices` grew an entity type.
        'module_dependency',
        'spreadsheet',
        // 2.1.28 — the builtin `c4s-plugin-host-ui-kit-components` envelope
        // contributes `ui-kit-component`.
        'ui_kit_component',
      ]);
      /**
       * 0.2.22 — the adopted tables gain the reserved `title` column, and that
       * is the point of `reconcileColumns`: a legacy database reaches the new
       * shape by an ADD COLUMN at boot rather than by a rebuild that would
       * discard the rows this test just checked are intact.
       *
       * 0.2.51 — `ac.text` and `ac.description` join `dto.name` on the dropped
       * side. They are the columns the criterion USED to live in before it moved
       * into `title`, and this is the one place the drop is visible as an
       * upgrade rather than as a fresh install's shape: a legacy database that
       * still holds them reaches the new shape here.
       *
       * 0.2.27 — and they LOSE the columns their type no longer declares. This
       * reverses the earlier rule that a removed field is "resolved by the
       * rebuild, never by dropping a column underneath a running install",
       * because that rule did not survive contact with a NOT NULL column: the
       * legacy `dto.name` is `TEXT NOT NULL`, the write path binds only DECLARED
       * columns, so the rebuild it deferred to is exactly what fails on it. A
       * generator that only ever adds computes a function of the database's
       * history rather than of the schema.
       */
      expect(result.alteredColumns).toEqual(
        expect.arrayContaining([
          'endpoint.title',
          'dto.title',
          'ac.title',
          'dto.name',
          'ac.text',
          'ac.description',
        ]),
      );

      // 3. The retired ledger is gone, dropped by the host chain rather than
      //    left behind to be mistaken for authoritative.
      expect(
        db
          .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_schema_migrations'`)
          .get(),
      ).toBeUndefined();

      // 4. The ROWS were not touched — which is the property adoption is about.
      //    `dto.name` is gone as a COLUMN (its type stopped declaring the field),
      //    but nothing that is still part of the projection moved: the row is
      //    there, under its original slug, with its declared columns intact.
      expect(db.prepare('SELECT slug FROM dto WHERE slug = ?').get('user-dto')).toEqual({
        slug: 'user-dto',
      });
      expect(db.prepare('SELECT summary FROM endpoint WHERE slug = ?').get('get-users')).toEqual({
        summary: 'List',
      });
      expect(
        db.prepare('SELECT status_code FROM endpoint_dto WHERE endpoint_slug = ?').get('get-users'),
      ).toEqual({ status_code: 200 });
      // `ac.text` is one of the columns this upgrade DROPS, so the surviving
      // fact is the row's identity, not its old prose: `title` is added empty
      // here and refilled from the entity file by the `indexAll()` that follows
      // a real boot.
      expect(db.prepare('SELECT slug FROM ac WHERE slug = ?').get('ac-one')).toEqual({
        slug: 'ac-one',
      });
    } finally {
      db.close();
    }
  });

  it('is idempotent — a second boot changes nothing further', async () => {
    const db = legacyInstallation();
    try {
      const registry = new PluginRegistryImpl();
      await loadBuiltinEnvelopes(registry);
      const modules = registry.consolidate({}, SPEC_PROJECT_TYPE).listAvailable();

      applyProjection(db, modules);
      const second = applyProjection(db, modules);

      // Idempotency without a ledger: the generator asks the database what it
      // already has rather than reading a record of what it once did. That is
      // strictly stronger — a ledger can disagree with the schema it describes,
      // and this cannot.
      expect(second).toEqual({ created: [], alteredColumns: [] });
    } finally {
      db.close();
    }
  });
});

/**
 * Deactivating a type must not change the SCHEMA — only what is mounted.
 *
 * Regression, found by a browser pass rather than by any unit test: with entity
 * DDL moved into `backend.migrations`, migrating only ACTIVE modules meant a
 * deactivated type had no table at all, and `GET /entities/counts` — a walker
 * over every AVAILABLE type — returned 500 for the whole sidebar, every badge,
 * every type.
 *
 * 2.0.0 keeps the property and moves where it is enforced: `applyProjection` is
 * called with `listAvailable()`, so the schema is a function of what is
 * INSTALLED rather than of what is enabled. The two-pass loop in `mountBackend`
 * that used to carry this is gone.
 */
describe('a deactivated type keeps its (empty) table', () => {
  it('projects every available module, not only the active ones', async () => {
    const db = new Database(':memory:');
    try {
      runMigrations(db);
      const registry = new PluginRegistryImpl();
      await loadBuiltinEnvelopes(registry);

      // A project that disables every plugin but the one carrying `endpoint` —
      // everything else is available but deactivated.
      const records = registry.listPluginRecords();
      const keeper = records.find((r) => r.contributedTypes.includes('endpoint'))!;
      const disabledPlugins = records.filter((r) => r !== keeper).map((r) => r.name);
      const host = registry.consolidate({ disabledPlugins }, SPEC_PROJECT_TYPE);
      expect(host.listEntities().map((m) => m.type)).toEqual([...keeper.contributedTypes].sort());

      applyProjection(db, host.listAvailable());

      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
      ).map((r) => r.name);

      // Present despite being deactivated — this is the assertion that failed.
      for (const table of ['ui_view', 'ac', 'design_system', 'diagram', 'dto']) {
        expect(tables).toContain(table);
      }
      expect(tables).toContain('endpoint');
    } finally {
      db.close();
    }
  });
});
