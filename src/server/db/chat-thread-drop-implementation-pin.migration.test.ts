import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';
import { ChatService } from '../services/chat.js';
import type { ChatContextType } from '../../shared/entities.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../shared/implementations.js';

/**
 * 2.1.115 (M65, database-table `chat-thread`) — `chat_thread` loses
 * `implementation_pin` (added by 065): a brief-implementation role thread is a
 * workflow sub-thread pinned by `workflow_step_pin`. Migration 068 drops the
 * column; the fresh path (the baseline) never has it.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

interface ColumnInfo {
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: number;
}
const columns = (db: Database.Database): ColumnInfo[] => db.prepare('PRAGMA table_info(chat_thread)').all() as ColumnInfo[];
const column = (db: Database.Database, name: string) => columns(db).find((c) => c.name === name);

/** Every column the `chat-thread` record names at 2.1.115. */
const RECORD_COLUMNS = [
  'id',
  'title',
  'last_session_id',
  'last_usage_json',
  'plan_mode',
  'plan_path',
  'context_type',
  'thread_kind',
  'consultation',
  'brief_path',
  'patch_path',
  'workflow_step_pin',
  'workflow_run_pin',
  'parent_thread_id',
  'spawned_by_tool_use_id',
  'initial_system_prompt',
  'initial_architecture_config_json',
  'created_at',
  'updated_at',
];

/** The schema just before 068 — each file followed by its code step, as `runMigrations` does — with a ledger saying so. */
function dbBefore068(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  const chain = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '068')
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

const IMPL = BRIEF_IMPLEMENTATION_CONTEXT_TYPE as unknown as ChatContextType;

describe('chat_thread without implementation_pin (2.1.115)', () => {
  it('[entity:chat-thread] a fresh database has no implementation_pin, and every column of the record', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(column(db, 'implementation_pin')).toBeUndefined();
    const names = columns(db).map((c) => c.name);
    for (const name of RECORD_COLUMNS) expect(names, name).toContain(name);
  });

  it('[entity:chat-thread] upgrading through 068 drops the column and keeps every row and the other columns in the order of the fresh path', () => {
    const db = dbBefore068();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    db.prepare(
      `INSERT INTO chat_thread (id, context_type, implementation_pin) VALUES ('t-role', 'brief_implementation', '{"implementationPath":"v1.json","role":"builder"}')`,
    ).run();
    db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-old', 'user', 'hello')`).run();
    expect(column(db, 'implementation_pin')).toBeDefined();

    expect(runMigrations(db)).toEqual([
      '068_chat_thread_drop_implementation_pin',
      '069_chat_thread_kind_repair',
      '070_drop_remote_session',
      '071_chat_thread_read_state',
      '072_chat_thread_brief_to_codebase_chat',
      '073_chat_thread_code_reader_to_codebase_chat',
      '074_chat_thread_listed_at_index',
      '075_chat_thread_ask_to_pages_reader',
      '076_chat_thread_delegated_by',
      '077_chat_dispatch_event',
      '078_chat_thread_delegated_by_repair',
      '079_chat_thread_listed_at_index_agent_only',
      '080_workflow_run_queue_payload',
    ]);

    expect(column(db, 'implementation_pin')).toBeUndefined();
    expect(db.prepare(`SELECT id, context_type FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-old', context_type: 'chat' },
      { id: 't-role', context_type: 'brief_implementation' },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = 't-old'`).get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);

    const fresh = new Database(':memory:');
    runMigrations(fresh);
    const shape = (d: Database.Database) => columns(d).map(({ name, type, notnull, dflt_value, pk }) => ({ name, type, notnull, dflt_value, pk }));
    expect(shape(db).map((c) => c.name)).toEqual(shape(fresh).map((c) => c.name));
  });

  it('[entity:chat-thread] the store founds a brief_implementation thread only as a workflow sub-thread, pinned by workflow_step_pin', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
    expect(() => chat.createThread(null, { contextType: IMPL })).toThrow(/workflow_step_pin/);
    expect(count()).toBe(0);
    const role = chat.createThread('builder', {
      contextType: IMPL,
      workflowStepPin: { runPath: 'r1.json', node: 'builder', path: 'units[0]/builder' },
    });
    expect(chat.getWorkflowStepPin(role.id)).toEqual({ runPath: 'r1.json', node: 'builder', path: 'units[0]/builder' });
  });
});
