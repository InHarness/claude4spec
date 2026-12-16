import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';

/**
 * M05 (`oxnbtn9p`) — migration 078 restores 076's `chat_thread.delegated_by` on
 * a database the plan cutover stripped of it (fresh slot after 076: baseline →
 * `backfillPlansToFilesystem` rebuilt the table from a list without
 * `delegated_by`; the ledger still recorded 076 and 077).
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '078_chat_thread_delegated_by_repair';

const column = (db: Database.Database, name: string) =>
  (
    db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>
  ).find((c) => c.name === name);

/** A fresh slot as the pre-fix cutover left it: everything up to 077 recorded, chat_thread without `delegated_by`. */
function strippedDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  db.prepare(`DELETE FROM schema_migrations WHERE version = ?`).run(VERSION);
  db.exec('ALTER TABLE chat_thread DROP COLUMN delegated_by');
  db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-parent', 'chat')`).run();
  db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-parent', 'user', 'hi')`).run();
  return db;
}

describe('migration 078 — chat_thread.delegated_by repair', () => {
  it('exists as a numbered migration after 077', () => {
    expect(fs.existsSync(path.join(MIGRATIONS_DIR, `${VERSION}.sql`))).toBe(true);
  });

  it('restores delegated_by on a stripped database, keeping rows', () => {
    const db = strippedDb();
    expect(column(db, 'delegated_by')).toBeUndefined();

    expect(runMigrations(db)).toEqual([VERSION]);

    expect(column(db, 'delegated_by')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null });
    expect(db.prepare(`SELECT id, delegated_by FROM chat_thread`).all()).toEqual([
      { id: 't-parent', delegated_by: null },
    ]);
    expect(db.prepare(`SELECT count(*) AS n FROM chat_message`).get()).toEqual({ n: 1 });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    db.prepare(`INSERT INTO chat_thread (id, context_type, delegated_by) VALUES ('t-callee', 'chat', 'ws/proj/t-caller')`).run();
    expect(db.prepare(`SELECT delegated_by FROM chat_thread WHERE id = 't-callee'`).get()).toEqual({
      delegated_by: 'ws/proj/t-caller',
    });
    db.close();
  });

  it('leaves a healthy database untouched', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare(`DELETE FROM schema_migrations WHERE version = ?`).run(VERSION);
    const before = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'chat_thread' ORDER BY name`).all();
    expect(runMigrations(db)).toEqual([VERSION]);
    expect(db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = 'chat_thread' ORDER BY name`).all()).toEqual(before);
    db.close();
  });
});
