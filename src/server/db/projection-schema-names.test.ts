/**
 * The identifier mapping is internal and one-way (M29 "Identyfikatory tabel i
 * kolumn", "Kierunek").
 *
 * The columns are named by the rule (`opisTresci` → `opis_tresci`, `zasięg` →
 * `zasieg`), but every read the host serves — the record behind
 * `get_entities`, a `select` cut of it, and the snapshot written to a release —
 * spells the fields exactly as the schema does. This file proves that round
 * trip against a real SQLite: the table holds rule identifiers, the reads hold
 * schema names, and a rule identifier is not a legal `select` name.
 */

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selectableFieldsOf, type FieldNode } from '../../shared/plugin-host/data-schema.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { project, validateSelect } from '../discovery/project.js';
import { genericEntity } from '../serialization/generic.js';
import { snapshotFromSchema } from '../serialization/schema-snapshot.js';
import { applyProjection, type ProjectableModule } from './projection.js';

const SCHEMA: Record<string, FieldNode> = {
  title: { type: 'string', required: true },
  opisTresci: { type: 'string' },
  zasięg: { type: 'string' },
  order: { type: 'number' },
  group: { type: 'string' },
  treśćNotatki: { type: 'string', contentBearing: true },
} as unknown as Record<string, FieldNode>;

const MODULE = { type: 'zestaw-pol', data: { schema: SCHEMA } } as unknown as ProjectableModule;

function host(): ProjectPluginHost {
  return {
    getEntity: (t: string) => (t === MODULE.type ? MODULE : null),
    getAvailable: (t: string) => (t === MODULE.type ? MODULE : null),
    listEntities: () => [MODULE],
  } as unknown as ProjectPluginHost;
}

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE tag (slug TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE entity_tag (entity_type TEXT, entity_slug TEXT, tag_slug TEXT);
  `);
  applyProjection(db, [MODULE]);
  db.prepare(
    `INSERT INTO "zestaw_pol" ("slug", "title", "opis_tresci", "zasieg", "order", "group", "tresc_notatki")
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('a', 'A', 'opis', 'cały kraj', 3, 'g1', 'notatka');
});
afterEach(() => db.close());

describe('schema names in reads — the mapping never leaks', () => {
  it('stores the fields under rule identifiers', () => {
    const columns = (db.prepare(`PRAGMA table_info("zestaw_pol")`).all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(columns).toEqual(['slug', 'title', 'opis_tresci', 'zasieg', 'order', 'group', 'tresc_notatki']);
  });

  it('serves the record (get_entities) under schema names — zasięg, not zasieg', () => {
    const raw = new RawEntityReader(db, host()).getEntity('zestaw-pol', 'a')!;
    const record = genericEntity(raw, SCHEMA);

    expect(record).toMatchObject({
      slug: 'a',
      title: 'A',
      opisTresci: 'opis',
      zasięg: 'cały kraj',
      order: 3,
      group: 'g1',
    });
    for (const column of ['opis_tresci', 'zasieg', 'tresc_notatki']) {
      expect(record).not.toHaveProperty(column);
    }
  });

  it('describes a content-bearing field under its schema name, sized from the rule column', () => {
    const raw = new RawEntityReader(db, host()).getEntity('zestaw-pol', 'a')!;
    // A record that carries neither the value nor its descriptor — a type
    // computing its own views — so the size can only come from the stored row,
    // which is keyed by the rule column `tresc_notatki`.
    const projected = project({ slug: 'a', title: 'A' }, ['treśćNotatki'], SCHEMA, raw.data) as Record<
      string,
      unknown
    >;

    expect(projected['treśćNotatkiBytes']).toBe(7);
    expect(projected['hasTreśćNotatki']).toBe(true);
    expect(projected).not.toHaveProperty('treśćNotatki');
    expect(projected).not.toHaveProperty('tresc_notatki');
  });

  it('accepts schema names in select and cuts the record by them', () => {
    expect(selectableFieldsOf(SCHEMA)).toEqual(
      expect.arrayContaining(['opisTresci', 'zasięg', 'order', 'group']),
    );
    expect(() => validateSelect(['zasięg', 'opisTresci', 'order'], SCHEMA)).not.toThrow();

    const raw = new RawEntityReader(db, host()).getEntity('zestaw-pol', 'a')!;
    const projected = project(genericEntity(raw, SCHEMA), ['zasięg'], SCHEMA) as Record<string, unknown>;
    expect(projected['zasięg']).toBe('cały kraj');
    expect(projected).not.toHaveProperty('opisTresci');
  });

  it('refuses a rule identifier as a select name — the column is not part of the contract', () => {
    expect(() => validateSelect(['zasieg'], SCHEMA)).toThrow(/got "zasieg"/);
    expect(() => validateSelect(['opis_tresci'], SCHEMA)).toThrow(/got "opis_tresci"/);
  });

  it('writes the snapshot under schema names', () => {
    const raw = new RawEntityReader(db, host()).getEntity('zestaw-pol', 'a')!;
    const snapshot = snapshotFromSchema(
      MODULE as never,
      raw,
      { readCollection: () => [] } as never,
    ) as Record<string, unknown>;

    expect(snapshot).toMatchObject({
      slug: 'a',
      title: 'A',
      opisTresci: 'opis',
      zasięg: 'cały kraj',
      order: 3,
      group: 'g1',
      treśćNotatki: 'notatka',
    });
    expect(Object.keys(snapshot)).not.toEqual(expect.arrayContaining(['zasieg']));
    expect(Object.keys(snapshot)).not.toEqual(expect.arrayContaining(['opis_tresci']));
  });
});
