import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';

/**
 * M05 (`2wvhusb1`) + M66 (`666gobpq`) — migration 069 restores 067's
 * `chat_thread` columns on a database the plan cutover stripped of them (fresh
 * slot after 067: baseline → `backfillPlansToFilesystem` rebuilt the table from
 * a list without `thread_kind` / `workflow_run_pin`, `context_type NOT NULL`,
 * no run-path index; the ledger still recorded 067 and 068).
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const RUN_PATH_INDEX = 'idx_chat_thread_workflow_run_path';

const columnNames = (db: Database.Database) =>
  (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>).map((c) => c.name);
const column = (db: Database.Database, name: string) =>
  (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string; notnull: number; dflt_value: string | null }>).find(
    (c) => c.name === name,
  );
const hasRunPathIndex = (db: Database.Database) =>
  (db.prepare('PRAGMA index_list(chat_thread)').all() as Array<{ name: string; unique: number }>).some(
    (i) => i.name === RUN_PATH_INDEX && i.unique === 1,
  );

/** A fresh slot as the pre-fix cutover left it: everything up to 068 recorded, chat_thread without 067. */
function strippedDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  // Only 069 is replayed: 071's ALTER/CREATE are not re-runnable, and the
  // stripped table below keeps 071's `last_settled_at` the baseline gave it.
  db.prepare(`DELETE FROM schema_migrations WHERE version = '069_chat_thread_kind_repair'`).run();
  db.pragma('foreign_keys = OFF');
  db.exec(`
    DROP INDEX ${RUN_PATH_INDEX};
    CREATE TABLE chat_thread_new (
      id                               TEXT PRIMARY KEY NOT NULL,
      title                            TEXT,
      last_session_id                  TEXT,
      created_at                       TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at                       TEXT NOT NULL DEFAULT (datetime('now')),
      current_todo_items               TEXT,
      plan_mode                        INTEGER NOT NULL DEFAULT 0,
      initial_system_prompt            TEXT,
      last_usage_json                  TEXT,
      last_context_size                INTEGER,
      context_type                     TEXT NOT NULL,
      brief_path                       TEXT,
      patch_path                       TEXT,
      plan_path                        TEXT,
      initial_architecture_config_json TEXT,
      parent_thread_id                 TEXT REFERENCES chat_thread(id) ON DELETE CASCADE,
      spawned_by_tool_use_id           TEXT,
      consultation                     INTEGER NOT NULL DEFAULT 0,
      workflow_step_pin                TEXT,
      last_settled_at                  TEXT
    );
    DROP TABLE chat_thread;
    ALTER TABLE chat_thread_new RENAME TO chat_thread;
    CREATE INDEX idx_chat_thread_parent_thread_id ON chat_thread(parent_thread_id) WHERE parent_thread_id IS NOT NULL;
    DROP TABLE IF EXISTS plan_version;
    DROP TABLE IF EXISTS plan;
  `);
  db.pragma('foreign_keys = ON');
  db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-parent', 'chat')`).run();
  db.prepare(`INSERT INTO chat_thread (id, context_type, parent_thread_id) VALUES ('t-child', 'chat', 't-parent')`).run();
  db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-child', 'user', 'hi')`).run();
  return db;
}

describe('migration 069 — chat_thread thread-kind repair', () => {
  it('exists as a numbered migration after 068', () => {
    expect(fs.existsSync(path.join(MIGRATIONS_DIR, '069_chat_thread_kind_repair.sql'))).toBe(true);
  });

  it('restores thread_kind, workflow_run_pin, nullable context_type and the run-path index, keeping rows and FKs', () => {
    const db = strippedDb();
    expect(columnNames(db)).not.toContain('thread_kind');

    expect(runMigrations(db)).toEqual(['069_chat_thread_kind_repair']);

    expect(column(db, 'thread_kind')).toMatchObject({ notnull: 1, dflt_value: "'agent'" });
    expect(column(db, 'workflow_run_pin')).toMatchObject({ notnull: 0 });
    expect(column(db, 'context_type')).toMatchObject({ notnull: 0, dflt_value: null });
    expect(hasRunPathIndex(db)).toBe(true);
    expect(db.prepare(`SELECT id, thread_kind FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-child', thread_kind: 'agent' },
      { id: 't-parent', thread_kind: 'agent' },
    ]);
    expect(db.prepare(`SELECT count(*) AS n FROM chat_message`).get()).toEqual({ n: 1 });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    // the self-FK still cascades
    db.prepare(`DELETE FROM chat_thread WHERE id = 't-parent'`).run();
    expect(db.prepare(`SELECT count(*) AS n FROM chat_thread`).get()).toEqual({ n: 0 });
    db.close();
  });

  it('leaves a healthy database untouched', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare(`DELETE FROM schema_migrations WHERE version = '069_chat_thread_kind_repair'`).run();
    const before = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'chat_thread' ORDER BY name`).all();
    expect(runMigrations(db)).toEqual(['069_chat_thread_kind_repair']);
    expect(db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'chat_thread' ORDER BY name`).all()).toEqual(before);
    db.close();
  });
});
