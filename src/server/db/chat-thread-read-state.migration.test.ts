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
 * TEXT, no default, no index of its own) and the table `chat_thread_read`, 1:1
 * with a thread, whose row goes away only by the cascade from its thread.
 * Checked on the fresh path (the baseline) and the upgraded one, which carry
 * the same definitions.
 *
 * M05 („Kolejność na liście”, „Indeksy według zapytań listujących wątki”) —
 * migration 074 adds the partial expression index `idx_chat_thread_listed_at`
 * on `(COALESCE(last_settled_at, created_at), id) WHERE parent_thread_id IS
 * NULL`, the only index that reads `last_settled_at`. Migration 079 recreates
 * it with `WHERE parent_thread_id IS NULL AND thread_kind = 'agent'`: the main
 * list carries only top-level agent threads (M05 `vxt6l2bs`, `zn6f8ac3`).
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '071_chat_thread_read_state';
const VERSION_074 = '074_chat_thread_listed_at_index';
const VERSION_079 = '079_chat_thread_listed_at_index_agent_only';
const LISTED_AT_INDEX = 'idx_chat_thread_listed_at';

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

  it('[entity:chat-thread] a fresh database has last_settled_at as a nullable TEXT without a default, a foreign key or an index of its own, and records 071', () => {
    const db = freshDb();
    expect(column(db, 'chat_thread', 'last_settled_at')).toEqual({
      name: 'last_settled_at',
      type: 'TEXT',
      notnull: 0,
      dflt_value: null,
      pk: 0,
    });
    expect(foreignKeys(db, 'chat_thread').some((f) => f.startsWith('last_settled_at'))).toBe(false);
    const indexSql = db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_thread'`)
      .all() as Array<{ name: string; sql: string | null }>;
    // Only the listing-moment index (074) reads the column, inside its COALESCE.
    expect(indexSql.filter((i) => (i.sql ?? '').includes('last_settled_at')).map((i) => i.name)).toEqual([LISTED_AT_INDEX]);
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
    // `codebase_chat`) follow 071 in the same batch; 2.1.161: 074 adds the
    // listing-moment index.
    expect(runMigrations(db)).toEqual([
      VERSION,
      '072_chat_thread_brief_to_codebase_chat',
      '073_chat_thread_code_reader_to_codebase_chat',
      VERSION_074,
      // 2.1.176 (M05 `xk9dznb0`): 075 moves `ask` threads to `pages_reader`.
      '075_chat_thread_ask_to_pages_reader',
      // M05 (`woc2expg`): 076 adds `delegated_by`; `t-child` has no tool-use id, so no row moves.
      '076_chat_thread_delegated_by',
      // M05 (`h7z5ejrq`): 077 adds message origin and the delivery journal.
      '077_chat_dispatch_event',
      // M05: 078 repairs `delegated_by` on slots stripped by the plan cutover; no-op here.
      '078_chat_thread_delegated_by_repair',
      // M05 (`zn6f8ac3`): 079 recreates the listing-moment index for agent threads only.
      VERSION_079,
      // M66 (`666gobpq`): 080 adds the start-queue payload table.
      '080_workflow_run_queue_payload',
    ]);

    expect(columns(db, 'chat_thread').map((c) => c.name)).toEqual([...before, 'last_settled_at', 'delegated_by']);
    expect(foreignKeys(db, 'chat_thread')).toEqual(fksBefore);
    expect(indexNames(db, 'chat_thread').sort()).toEqual([...indexesBefore, LISTED_AT_INDEX].sort());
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

/** The listing-moment index as SQLite sees it: partial flag, key columns and the normalised DDL. */
function listedAtIndex(db: Database.Database) {
  const row = (db.prepare('PRAGMA index_list(chat_thread)').all() as Array<{ name: string; unique: number; partial: number }>).find(
    (i) => i.name === LISTED_AT_INDEX,
  );
  if (!row) return undefined;
  const { sql } = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(LISTED_AT_INDEX) as {
    sql: string;
  };
  return { unique: row.unique, partial: row.partial, sql: sql.replace(/\s+/g, ' ').trim() };
}

describe('chat_thread listing-moment index (074)', () => {
  it('exists as the numbered migration after 073', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION_074}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('073_chat_thread_code_reader_to_codebase_chat.sql');
  });

  it('[entity:chat-thread] [section:zn6f8ac3] a fresh database has idx_chat_thread_listed_at: non-unique, partial on parent_thread_id IS NULL AND thread_kind = agent, over COALESCE(last_settled_at, created_at) and id; and records 074 and 079', () => {
    const db = freshDb();
    const index = listedAtIndex(db);
    expect(index).toMatchObject({ unique: 0, partial: 1 });
    expect(index!.sql).toMatch(/ON chat_thread ?\( ?COALESCE\( ?last_settled_at, ?created_at ?\), ?id ?\)/);
    expect(index!.sql).toMatch(/WHERE parent_thread_id IS NULL AND thread_kind = 'agent'$/);
    const versions = (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).toContain(VERSION_074);
    expect(versions).toContain(VERSION_079);
    db.close();
  });

  it('[entity:chat-thread] upgrading through 074 adds only the index, keeping rows, columns and foreign keys; the fresh path carries the same index', () => {
    const db = dbBefore071();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    db.prepare(`INSERT INTO chat_thread (id, context_type, parent_thread_id) VALUES ('t-child', 'chat', 't-old')`).run();
    runMigrations(db);
    expect(db.prepare(`SELECT id FROM chat_thread ORDER BY id`).all()).toEqual([{ id: 't-child' }, { id: 't-old' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const fresh = freshDb();
    expect(listedAtIndex(db)).toEqual(listedAtIndex(fresh));
    expect(columns(db, 'chat_thread').map((c) => c.name).sort()).toEqual(columns(fresh, 'chat_thread').map((c) => c.name).sort());
    db.close();
    fresh.close();
  });

  it('[section:zn6f8ac3] the main-list order by the listing moment, restricted to top-level agent threads, is served by the index without a sort step', () => {
    const db = freshDb();
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT id FROM chat_thread
           WHERE parent_thread_id IS NULL AND thread_kind = 'agent'
           ORDER BY COALESCE(last_settled_at, created_at) DESC, id DESC
           LIMIT 50`,
        )
        .all() as Array<{ detail: string }>
    ).map((r) => r.detail);
    expect(plan.some((d) => d.includes(LISTED_AT_INDEX))).toBe(true);
    expect(plan.some((d) => /USE TEMP B-TREE FOR ORDER BY/.test(d))).toBe(false);
    db.close();
  });
});

describe('chat_thread listing-moment index for agent threads (079)', () => {
  it('exists as the numbered migration after 078', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION_079}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('078_chat_thread_delegated_by_repair.sql');
  });

  it('[entity:chat-thread] [section:zn6f8ac3] upgrading a database that has the 074 index recreates it with WHERE parent_thread_id IS NULL AND thread_kind = agent, keeping rows; the result equals the fresh path', () => {
    const db = dbBefore071();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    db.prepare(
      `INSERT INTO chat_thread (id, context_type, thread_kind, workflow_run_pin) VALUES ('t-wf', NULL, 'workflow', '{"runPath":"r.json","workflow":"w","input":null}')`,
    ).run();
    // Stop right before 079: the database carries 074's index.
    const migrationsUpTo078 = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f >= '071' && f < '079')
      .sort();
    const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
    for (const file of migrationsUpTo078) {
      const version = file.replace(/\.sql$/, '');
      db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
      CODE_MIGRATIONS[version]?.(db);
      record.run(version);
    }
    expect(listedAtIndex(db)!.sql).toMatch(/WHERE parent_thread_id IS NULL$/);

    expect(runMigrations(db)).toEqual([VERSION_079, '080_workflow_run_queue_payload']);

    const index = listedAtIndex(db);
    expect(index).toMatchObject({ unique: 0, partial: 1 });
    expect(index!.sql).toMatch(/WHERE parent_thread_id IS NULL AND thread_kind = 'agent'$/);
    expect(db.prepare(`SELECT id FROM chat_thread ORDER BY id`).all()).toEqual([{ id: 't-old' }, { id: 't-wf' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const fresh = freshDb();
    expect(listedAtIndex(db)).toEqual(listedAtIndex(fresh));
    db.close();
    fresh.close();
  });
});
