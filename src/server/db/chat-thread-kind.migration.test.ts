import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';

/**
 * M05 (`2wvhusb1`) + M66 (`666gobpq`), database-table `chat-thread` — migration
 * 067 rebuilds `chat_thread` (FK-safe, procedure M41) so that:
 *  - `thread_kind TEXT NOT NULL DEFAULT 'agent'` exists, and every existing row
 *    reads `agent`;
 *  - `workflow_run_pin TEXT` (nullable, no FK) exists, with a UNIQUE index on
 *    `json_extract(workflow_run_pin, '$.runPath')` — at most one workflow
 *    thread per run;
 *  - `context_type` is nullable (NULL ⇔ `thread_kind = 'workflow'` is an
 *    application invariant), still without a default.
 * Checked on the fresh path (the baseline) and the upgraded one (067 over rows
 * written before it), and the two carry the same definitions.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

interface ColumnInfo {
  cid?: number;
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: number;
}
const columns = (db: Database.Database): ColumnInfo[] => db.prepare('PRAGMA table_info(chat_thread)').all() as ColumnInfo[];
const column = (db: Database.Database, name: string) => columns(db).find((c) => c.name === name);
const strip = ({ cid: _cid, ...c }: ColumnInfo) => c;
const indexNames = (db: Database.Database): string[] =>
  (db.prepare('PRAGMA index_list(chat_thread)').all() as Array<{ name: string }>)
    .map((i) => i.name)
    .filter((n) => !n.startsWith('sqlite_autoindex'))
    .sort();
const foreignKeys = (db: Database.Database) =>
  (db.prepare('PRAGMA foreign_key_list(chat_thread)').all() as Array<{ table: string; from: string; to: string; on_delete: string }>)
    .map((f) => `${f.from}->${f.table}.${f.to} ${f.on_delete}`)
    .sort();
const RUN_PATH_INDEX = 'idx_chat_thread_workflow_run_path';
const runPathIndex = (db: Database.Database) =>
  (db.prepare('PRAGMA index_list(chat_thread)').all() as Array<{ name: string; unique: number; partial: number }>).find(
    (i) => i.name === RUN_PATH_INDEX,
  );

/** The schema just before 067 — each file followed by its code step, as `runMigrations` does — with a ledger saying so. */
function dbBefore067(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  const chain = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '067')
    .sort();
  for (const file of chain) {
    const version = file.replace(/\.sql$/, '');
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    CODE_MIGRATIONS[version]?.(db);
    record.run(version);
  }
  db.pragma('foreign_keys = ON');
  return db;
}

function seedRows(db: Database.Database): void {
  db.prepare(`INSERT INTO chat_thread (id, title, context_type, brief_path) VALUES ('t-brief', 'b', 'brief', 'v1.md')`).run();
  db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-chat', 'chat')`).run();
  db.prepare(
    `INSERT INTO chat_thread (id, context_type, parent_thread_id, spawned_by_tool_use_id) VALUES ('t-child', 'chat', 't-brief', 'tu-1')`,
  ).run();
  db.prepare(
    `INSERT INTO chat_thread (id, context_type, parent_thread_id, workflow_step_pin) VALUES ('t-step', 'chat', 't-chat', '{"runPath":"r0.json","role":"builder"}')`,
  ).run();
  db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-brief', 'user', 'hello')`).run();
}

describe('chat_thread thread kinds (067)', () => {
  it('[entity:chat-thread] a fresh database has thread_kind TEXT NOT NULL DEFAULT agent, a nullable workflow_run_pin without a foreign key, a nullable context_type without a default, and no CHECK', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(column(db, 'thread_kind')).toMatchObject({ type: 'TEXT', notnull: 1, dflt_value: "'agent'", pk: 0 });
    expect(column(db, 'workflow_run_pin')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });
    expect(column(db, 'context_type')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });
    const fks = db.prepare('PRAGMA foreign_key_list(chat_thread)').all() as Array<{ from: string }>;
    expect(fks.map((f) => f.from)).not.toContain('workflow_run_pin');
    expect(fks.map((f) => f.from)).not.toContain('thread_kind');
    const ddl = (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_thread'`).get() as { sql: string }).sql;
    expect(ddl).not.toMatch(/CHECK/i);
    expect(runPathIndex(db)).toMatchObject({ unique: 1 });
    const indexSql = (
      db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(RUN_PATH_INDEX) as { sql: string }
    ).sql;
    expect(indexSql).toMatch(/json_extract\(\s*workflow_run_pin\s*,\s*'\$\.runPath'\s*\)/);
  });

  it('[entity:chat-thread] a row inserted without thread_kind reads agent; a workflow row with a NULL context_type is storable', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-agent', 'chat')`).run();
    db.prepare(
      `INSERT INTO chat_thread (id, thread_kind, workflow_run_pin) VALUES ('t-wf', 'workflow', '{"runPath":"r1.json","workflow":"w","input":{}}')`,
    ).run();
    expect(db.prepare(`SELECT id, thread_kind, context_type, workflow_run_pin IS NULL AS no_pin FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-agent', thread_kind: 'agent', context_type: 'chat', no_pin: 1 },
      { id: 't-wf', thread_kind: 'workflow', context_type: null, no_pin: 0 },
    ]);
  });

  it('[entity:chat-thread] the unique run-path index admits at most one workflow thread per run, and any number of rows without a pin', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const insertWf = db.prepare(`INSERT INTO chat_thread (id, thread_kind, workflow_run_pin) VALUES (?, 'workflow', ?)`);
    insertWf.run('wf-1', JSON.stringify({ runPath: 'r1.json', workflow: 'w', input: { a: 1 } }));
    insertWf.run('wf-2', JSON.stringify({ runPath: 'r2.json', workflow: 'w', input: {} }));
    // Same runPath, different rest of the pin: still the same run.
    expect(() => insertWf.run('wf-3', JSON.stringify({ runPath: 'r1.json', workflow: 'other', input: null }))).toThrow(
      /UNIQUE constraint failed/,
    );
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('a-1', 'chat')`).run();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('a-2', 'chat')`).run();
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread`).get()).toEqual({ n: 4 });
    // The run list and the resume find the thread by the pin's runPath.
    expect(
      db.prepare(`SELECT id FROM chat_thread WHERE json_extract(workflow_run_pin, '$.runPath') = ?`).get('r2.json'),
    ).toEqual({ id: 'wf-2' });
  });

  it('[entity:chat-thread] upgrading through 067 keeps every row, child row, foreign key and index, reads agent on every existing row, and makes context_type nullable', () => {
    const db = dbBefore067();
    seedRows(db);
    const fksBefore = foreignKeys(db);
    const indexesBefore = indexNames(db);
    const before = columns(db).map((c) => c.name);
    expect(column(db, 'context_type')).toMatchObject({ notnull: 1, dflt_value: null });
    expect(column(db, 'thread_kind')).toBeUndefined();

    // 2.1.115: 068 (drop of `implementation_pin`) follows 067 in the same batch; 069 (repair) is a no-op here.
    // 2.1.142: 070 drops `remote_session`; M05: 071 appends `last_settled_at`.
    // 2.1.161: 074 adds the partial expression index `idx_chat_thread_listed_at`.
    // M05 (`woc2expg`): 076 moves the old delegation `t-child` onto `delegated_by`.
    expect(runMigrations(db, { workspace: 'ws', project: 'proj' })).toEqual([
      '067_chat_thread_kind',
      '068_chat_thread_drop_implementation_pin',
      '069_chat_thread_kind_repair',
      '070_drop_remote_session',
      '071_chat_thread_read_state',
      '072_chat_thread_brief_to_codebase_chat',
      '073_chat_thread_code_reader_to_codebase_chat',
      '074_chat_thread_listed_at_index',
      '075_chat_thread_ask_to_pages_reader',
      '076_chat_thread_delegated_by',
      // M05 (`h7z5ejrq`): 077 adds message origin and the delivery journal.
      '077_chat_dispatch_event',
      // M05: 078 repairs `delegated_by` on slots stripped by the plan cutover; no-op here.
      '078_chat_thread_delegated_by_repair',
      // M05 (`zn6f8ac3`): 079 recreates `idx_chat_thread_listed_at` for agent threads only.
      '079_chat_thread_listed_at_index_agent_only',
      // M66 (`666gobpq`): 080 adds the start-queue payload table.
      '080_workflow_run_queue_payload',
    ]);

    expect(columns(db).map((c) => c.name)).toEqual([
      ...before.filter((n) => n !== 'implementation_pin'),
      'thread_kind',
      'workflow_run_pin',
      'last_settled_at',
      'delegated_by',
    ]);
    expect(column(db, 'context_type')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null });
    expect(foreignKeys(db)).toEqual(fksBefore);
    expect(foreignKeys(db)).toContain('parent_thread_id->chat_thread.id CASCADE');
    expect(indexNames(db)).toEqual([...indexesBefore, RUN_PATH_INDEX, 'idx_chat_thread_listed_at'].sort());
    expect(runPathIndex(db)).toMatchObject({ unique: 1 });
    expect(
      db
        .prepare(
          `SELECT id, thread_kind, workflow_run_pin, context_type, brief_path, parent_thread_id, spawned_by_tool_use_id, workflow_step_pin FROM chat_thread ORDER BY id`,
        )
        .all(),
    ).toEqual([
      { id: 't-brief', thread_kind: 'agent', workflow_run_pin: null, context_type: 'codebase_chat', brief_path: 'v1.md', parent_thread_id: null, spawned_by_tool_use_id: null, workflow_step_pin: null },
      { id: 't-chat', thread_kind: 'agent', workflow_run_pin: null, context_type: 'chat', brief_path: null, parent_thread_id: null, spawned_by_tool_use_id: null, workflow_step_pin: null },
      { id: 't-child', thread_kind: 'agent', workflow_run_pin: null, context_type: 'chat', brief_path: null, parent_thread_id: null, spawned_by_tool_use_id: null, workflow_step_pin: null },
      { id: 't-step', thread_kind: 'agent', workflow_run_pin: null, context_type: 'chat', brief_path: null, parent_thread_id: 't-chat', spawned_by_tool_use_id: null, workflow_step_pin: '{"runPath":"r0.json","role":"builder"}' },
    ]);
    // FK-safe rebuild: the child table's rows survived the DROP, nothing is orphaned,
    // and the self-FK still cascades.
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = 't-brief'`).get()).toEqual({ n: 1 });
    expect(db.prepare(`SELECT delegated_by FROM chat_thread WHERE id = 't-child'`).get()).toEqual({ delegated_by: 'ws/proj/t-brief' });
    // The old delegation is a delegated thread now: deleting its former parent leaves it.
    db.prepare(`DELETE FROM chat_thread WHERE id = 't-brief'`).run();
    expect(db.prepare(`SELECT id FROM chat_thread ORDER BY id`).all()).toEqual([{ id: 't-chat' }, { id: 't-child' }, { id: 't-step' }]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = 't-brief'`).get()).toEqual({ n: 0 });
    db.prepare(`DELETE FROM chat_thread WHERE id = 't-chat'`).run();
    expect(db.prepare(`SELECT id FROM chat_thread`).all()).toEqual([{ id: 't-child' }]);
  });

  it('[entity:chat-thread] the fresh path carries the same definitions of thread_kind, workflow_run_pin and context_type as the upgraded one', () => {
    const upgraded = dbBefore067();
    runMigrations(upgraded);
    const fresh = new Database(':memory:');
    runMigrations(fresh);
    for (const name of ['thread_kind', 'workflow_run_pin', 'context_type']) {
      expect(strip(column(fresh, name)!), name).toEqual(strip(column(upgraded, name)!));
    }
    // `seq` is positional; the index's own properties and its SQL must match.
    const shape = (db: Database.Database) => {
      const { unique, partial } = runPathIndex(db)!;
      const { sql } = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(RUN_PATH_INDEX) as {
        sql: string;
      };
      return { unique, partial, sql: sql.replace(/\s+/g, ' ') };
    };
    expect(shape(fresh)).toEqual(shape(upgraded));
  });
});
