/**
 * The identifier rule and quoting, end to end against a real SQLite.
 *
 * `sqlIdentifierOf` is unit-tested in `shared/plugin-host/sql-identifier.test.ts`;
 * this file proves the generator USES it — for main-table columns, a derived
 * table's name and its item columns, index names — and that every generated
 * statement quotes, so a keyword (`order`, `group`, `index`) is a working
 * column in DDL and in the queries that read it back.
 */

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { CollectionNode } from '../../shared/plugin-host/data-schema.js';
import {
  applyProjection,
  generateProjectionDDL,
  projectionTableOf,
  type ProjectableModule,
} from './projection.js';
import { countProjectionCollection, readProjectionCollection } from './projection-read.js';

const MODULE = {
  type: 'zestaw-pol',
  data: {
    schema: {
      title: { type: 'string', required: true },
      opisTresci: { type: 'string' },
      zasięg: { type: 'string' },
      order: { type: 'number' },
      group: { type: 'string' },
      komórki: {
        type: 'collection',
        collection: 'keyed',
        keyFields: ['index', 'order'],
        axes: [
          { key: 'index', extent: 'order' },
          { key: 'order', extent: 'order' },
        ],
        item: {
          type: 'object',
          fields: {
            index: { type: 'number', required: true },
            order: { type: 'number', required: true },
            wartośćPola: { type: 'string' },
          },
        },
      },
    },
    access: [{ filter: ['group', 'zasięg'] }],
  },
} as unknown as ProjectableModule;

const columnsOf = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);

describe('generated projection — identifiers by the rule, always quoted', () => {
  it('names main-table columns by the rule, reserved words included', () => {
    const db = new Database(':memory:');
    applyProjection(db, [MODULE]);
    expect(columnsOf(db, 'zestaw_pol')).toEqual([
      'slug',
      'title',
      'opis_tresci',
      'zasieg',
      'order',
      'group',
    ]);
    db.close();
  });

  it('names the derived table and its item columns by the rule', () => {
    const db = new Database(':memory:');
    applyProjection(db, [MODULE]);
    const node = (MODULE.data!.schema as Record<string, CollectionNode>)['komórki']!;
    const table = projectionTableOf(MODULE, 'komórki', node);
    expect(table).toBe('zestaw_pol_komorki');
    expect(columnsOf(db, table)).toEqual(['zestaw_pol_slug', 'index', 'order', 'wartosc_pola']);
    db.close();
  });

  it('quotes every identifier in the generated DDL', () => {
    const ddl = generateProjectionDDL(MODULE).join('\n');
    expect(ddl).toContain('CREATE TABLE IF NOT EXISTS "zestaw_pol"');
    expect(ddl).toContain('"order" INTEGER');
    expect(ddl).toContain('"group" TEXT');
    expect(ddl).toContain('CREATE TABLE IF NOT EXISTS "zestaw_pol_komorki"');
    expect(ddl).toContain('UNIQUE("zestaw_pol_slug", "index", "order")');
    expect(ddl).toContain('CREATE INDEX IF NOT EXISTS "idx_zestaw_pol_group_zasieg" ON "zestaw_pol"("group", "zasieg")');
  });

  it('creates the access-hint index over reserved-word columns', () => {
    const db = new Database(':memory:');
    applyProjection(db, [MODULE]);
    const index = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`)
      .get('idx_zestaw_pol_group_zasieg');
    expect(index).toBeDefined();
    db.close();
  });

  it('is idempotent with reserved-word columns — a second apply changes nothing', () => {
    const db = new Database(':memory:');
    applyProjection(db, [MODULE]);
    expect(applyProjection(db, [MODULE])).toEqual({ created: [], alteredColumns: [] });
    db.close();
  });

  it('adds and drops a reserved-word column on an existing table', () => {
    const db = new Database(':memory:');
    const base = {
      type: 'zestaw-pol',
      data: { schema: { title: { type: 'string', required: true } } },
    } as unknown as ProjectableModule;
    applyProjection(db, [base]);
    const widened = {
      type: 'zestaw-pol',
      data: { schema: { title: { type: 'string', required: true }, index: { type: 'number' } } },
    } as unknown as ProjectableModule;
    expect(applyProjection(db, [widened]).alteredColumns).toEqual(['zestaw_pol.index']);
    expect(columnsOf(db, 'zestaw_pol')).toContain('index');
    expect(applyProjection(db, [base]).alteredColumns).toEqual(['zestaw_pol.index']);
    expect(columnsOf(db, 'zestaw_pol')).not.toContain('index');
    db.close();
  });

  it('reads a derived table with reserved-word columns back under schema names', () => {
    const db = new Database(':memory:');
    applyProjection(db, [MODULE]);
    db.prepare(`INSERT INTO "zestaw_pol" ("slug", "title", "order") VALUES ('a', 'A', 2)`).run();
    db.prepare(
      `INSERT INTO "zestaw_pol_komorki" ("zestaw_pol_slug", "index", "order", "wartosc_pola") VALUES ('a', 1, 2, 'x')`,
    ).run();
    const node = (MODULE.data!.schema as Record<string, CollectionNode>)['komórki']!;
    expect(countProjectionCollection(db, MODULE, 'komórki', node, 'a')).toBe(1);
    expect(readProjectionCollection(db, MODULE, 'komórki', node, 'a')).toEqual([
      { index: 1, order: 2, wartośćPola: 'x' },
    ]);
    db.close();
  });
});
