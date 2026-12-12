import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';
import { BASELINE_TABLES } from './baseline-tables.js';
import { ChatService } from '../services/chat.js';

/**
 * M05 („Stan wątku na liście”, L1 „Retencja”), database-tables `chat-thread` and
 * `chat-thread-read` — migration 071 adds `chat_thread.last_settled_at` (nullable
 * TEXT, no default, no index) and the table `chat_thread_read`, 1:1 with a
 * thread, whose row goes away only by the cascade from its thread. Checked on
 * the fresh path (the baseline) and the upgraded one, which carry the same
 * definitions.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '071_chat_thread_read_state';

interface ColumnInfo {
  cid?: number;
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: number;
}
const columns = (db: Database.Database, table: string): ColumnInfo[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[]).map(({ cid: _cid, ...c }) => c);
const column = (db: Database.Database, table: string, name: string) => columns(db, table).find((c) => c.name === name);
const foreignKeys = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string; to: string; on_delete: string }>).map(
    (f) => `${f.from}->${f.table}.${f.to} ${f.on_delete}`,
  );
const indexNames = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>)
    .map((i) => i.name)
    .filter((n) => !n.startsWith('sqlite_autoindex'));

/** A legacy install just before 071: the chain replayed up to 070, each file followed by its code step, and recorded. */
function dbBefore071(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '071')
    .sort()) {
    const version = file.replace(/\.sql$/, '');
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    CODE_MIGRATIONS[version]?.(db);
    record.run(version);
  }
  db.pragma('foreign_keys = ON');
  return db;
}

function freshDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return db;
}

describe('chat_thread read state (071)', () => {
  it('exists as the numbered migration after 070, and the baseline claims chat_thread_read', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('070_drop_remote_session.sql');
    expect(BASELINE_TABLES.has('chat_thread_read')).toBe(true);
  });

  it('[entity:chat-thread] a fresh database has last_settled_at as a nullable TEXT without a default, a foreign key or an index, and records 071', () => {
    const db = freshDb();
    expect(column(db, 'chat_thread', 'last_settled_at')).toEqual({
      name: 'last_settled_at',
      type: 'TEXT',
      notnull: 0,
      dflt_value: null,
      pk: 0,
    });
    expect(foreignKeys(db, 'chat_thread').some((f) => f.startsWith('last_settled_at'))).toBe(false);
    const indexSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_thread'`).all() as Array<{
      sql: string | null;
    }>;
    expect(indexSql.some((i) => (i.sql ?? '').includes('last_settled_at'))).toBe(false);
    expect((db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version)).toContain(
      VERSION,
    );
    db.close();
  });

  it('[entity:chat-thread-read] a fresh database has chat_thread_read keyed by thread_id, FK to chat_thread ON DELETE CASCADE, with no index besides the key', () => {
    const db = freshDb();
    expect(columns(db, 'chat_thread_read')).toEqual([
      { name: 'thread_id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 1 },
      { name: 'last_read_at', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
      { name: 'created_at', type: 'TEXT', notnull: 1, dflt_value: "datetime('now')", pk: 0 },
      { name: 'updated_at', type: 'TEXT', notnull: 1, dflt_value: "datetime('now')", pk: 0 },
    ]);
    expect(foreignKeys(db, 'chat_thread_read')).toEqual(['thread_id->chat_thread.id CASCADE']);
    expect(indexNames(db, 'chat_thread_read')).toEqual([]);
    db.close();
  });

  it('[entity:chat-thread-read] a read row cannot point at a missing thread, and a second row for the same thread is refused', () => {
    const db = freshDb();
    expect(() =>
      db.prepare(`INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES ('ghost', '2026-12-10T18:04:12.000Z')`).run(),
    ).toThrow(/FOREIGN KEY constraint failed/);
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t1', 'chat')`).run();
    db.prepare(`INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES ('t1', '2026-12-10T18:04:12.000Z')`).run();
    expect(() =>
      db.prepare(`INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES ('t1', '2026-12-10T18:05:00.000Z')`).run(),
    ).toThrow(/UNIQUE constraint failed/);
    db.close();
  });

  it('[ac:ac-usuniecie-watku-przez-delete-api-thre] deleting a thread removes its chat_thread_read row by cascade, and leaves the other threads\' rows', () => {
    const db = freshDb();
    const chat = new ChatService(db);
    const gone = chat.createThread('gone');
    const kept = chat.createThread('kept');
    const read = db.prepare(`INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES (?, ?)`);
    read.run(gone.id, '2026-12-10T18:04:12.000Z');
    read.run(kept.id, '2026-12-10T18:04:13.000Z');

    // The store call behind `DELETE /api/threads/:id`.
    expect(chat.deleteThread(gone.id)).toEqual({ deleted: true });

    expect(db.prepare(`SELECT thread_id FROM chat_thread_read ORDER BY thread_id`).all()).toEqual([{ thread_id: kept.id }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('[entity:chat-thread] upgrading through 071 adds last_settled_at (NULL on every existing row) and an empty chat_thread_read, keeping rows, foreign keys and indexes', () => {
    const db = dbBefore071();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    db.prepare(`INSERT INTO chat_thread (id, context_type, parent_thread_id) VALUES ('t-child', 'chat', 't-old')`).run();
    db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-old', 'user', 'hello')`).run();
    const before = columns(db, 'chat_thread').map((c) => c.name);
    const fksBefore = foreignKeys(db, 'chat_thread');
    const indexesBefore = indexNames(db, 'chat_thread').sort();
    expect(before).not.toContain('last_settled_at');

    // 2.1.151: 072 (`brief` → `codebase_chat`) and 073 (unpinned `code_reader` →
    // `codebase_chat`) follow 071 in the same batch.
    expect(runMigrations(db)).toEqual([
      VERSION,
      '072_chat_thread_brief_to_codebase_chat',
      '073_chat_thread_code_reader_to_codebase_chat',
    ]);

    expect(columns(db, 'chat_thread').map((c) => c.name)).toEqual([...before, 'last_settled_at']);
    expect(foreignKeys(db, 'chat_thread')).toEqual(fksBefore);
    expect(indexNames(db, 'chat_thread').sort()).toEqual(indexesBefore);
    expect(db.prepare(`SELECT id, last_settled_at FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-child', last_settled_at: null },
      { id: 't-old', last_settled_at: null },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread_read`).get()).toEqual({ n: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message`).get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('[entity:chat-thread-read] the fresh path carries the same definitions of last_settled_at and chat_thread_read as the upgraded one', () => {
    const upgraded = dbBefore071();
    runMigrations(upgraded);
    const fresh = freshDb();
    expect(column(fresh, 'chat_thread', 'last_settled_at')).toEqual(column(upgraded, 'chat_thread', 'last_settled_at'));
    expect(columns(fresh, 'chat_thread_read')).toEqual(columns(upgraded, 'chat_thread_read'));
    expect(foreignKeys(fresh, 'chat_thread_read')).toEqual(foreignKeys(upgraded, 'chat_thread_read'));
    expect(indexNames(fresh, 'chat_thread_read')).toEqual(indexNames(upgraded, 'chat_thread_read'));
    upgraded.close();
    fresh.close();
  });
});
