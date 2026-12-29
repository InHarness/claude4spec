import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';
import { BASELINE_TABLES } from './baseline-tables.js';

/**
 * 2.2.43 (M66 `666gobpq`, `be15nmos`, database-table `workflow-run-queue-payload`) —
 * the payload of a start-queue entry, in the slot DB of the run's project.
 * Natural PK `run_id`, `draft INTEGER NOT NULL DEFAULT 0`, `created_by NOT NULL`,
 * the other columns nullable; no index beyond the PK and no FK. Migration 080
 * creates it on an upgraded slot; the baseline carries the same table on a
 * fresh one.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '080_workflow_run_queue_payload';

type ColumnInfo = { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number };
const columns = (db: Database.Database): ColumnInfo[] => db.pragma('table_info(workflow_run_queue_payload)') as ColumnInfo[];

/** A legacy install just before 080: the chain replayed up to 079, each file followed by its code step, and recorded. */
function dbBefore080(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '080')
    .sort()) {
    const version = file.replace(/\.sql$/, '');
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    CODE_MIGRATIONS[version]?.(db);
    record.run(version);
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('workflow_run_queue_payload — the start-queue payload (080)', () => {
  it('exists as the numbered migration after 079', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('079_chat_thread_listed_at_index_agent_only.sql');
  });

  it('[section:666gobpq] [entity:workflow-run-queue-payload] upgrading through 080 creates the table with the entity\'s columns, PK run_id, no other index and no FK; existing tables keep their rows', () => {
    const db = dbBefore080();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();

    expect(runMigrations(db)).toEqual([VERSION]);
    expect(runMigrations(db)).toEqual([]);

    expect(columns(db).map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk }))).toEqual([
      { name: 'run_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
      { name: 'input', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'settings', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'draft', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
      { name: 'release_sha', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'answer', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'answered_by', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'created_by', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'refusal_code', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'refusal_message', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'created_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
      { name: 'updated_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
    ]);
    const indexes = db.pragma('index_list(workflow_run_queue_payload)') as Array<{ origin: string }>;
    expect(indexes.map((i) => i.origin)).toEqual(['pk']);
    expect(db.pragma('foreign_key_list(workflow_run_queue_payload)')).toEqual([]);
    expect(db.prepare(`SELECT id FROM chat_thread`).all()).toEqual([{ id: 't-old' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('[entity:workflow-run-queue-payload] draft defaults to 0, created_by is required, a repeated run_id is refused', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare(`INSERT INTO workflow_run_queue_payload (run_id, created_by) VALUES ('r1', 'user')`).run();
    expect(db.prepare(`SELECT draft, input, settings, release_sha, answer, refusal_code FROM workflow_run_queue_payload WHERE run_id = 'r1'`).get()).toEqual({
      draft: 0,
      input: null,
      settings: null,
      release_sha: null,
      answer: null,
      refusal_code: null,
    });
    expect(() => db.prepare(`INSERT INTO workflow_run_queue_payload (run_id) VALUES ('r2')`).run()).toThrow(/NOT NULL/);
    expect(() => db.prepare(`INSERT INTO workflow_run_queue_payload (run_id, created_by) VALUES ('r1', 'agent')`).run()).toThrow(/UNIQUE|PRIMARY KEY/);
    db.close();
  });

  it('[entity:workflow-run-queue-payload] a fresh database carries the same table as the upgraded one, records 080, and the table is a baseline table', () => {
    const fresh = new Database(':memory:');
    runMigrations(fresh);
    const versions = (fresh.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).toContain(VERSION);
    const upgraded = dbBefore080();
    runMigrations(upgraded);
    const strip = ({ cid: _cid, ...c }: ColumnInfo) => c;
    expect(columns(fresh).map(strip)).toEqual(columns(upgraded).map(strip));
    expect(fresh.pragma('index_list(workflow_run_queue_payload)')).toEqual(upgraded.pragma('index_list(workflow_run_queue_payload)'));
    expect(BASELINE_TABLES.has('workflow_run_queue_payload')).toBe(true);
    fresh.close();
    upgraded.close();
  });
});
