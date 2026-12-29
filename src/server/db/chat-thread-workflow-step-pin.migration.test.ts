import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { ChatService } from '../services/chat.js';

/**
 * M66 (`666gobpq`, database-table `chat-thread`) — `chat_thread` gains
 * `workflow_step_pin TEXT` (nullable, no default, no FK, no index): the pin of a
 * workflow sub-thread to a step of a run, JSON `{ runPath, role, stepId?,
 * partId? }`, written once at creation and never changed. Added by
 * `ALTER TABLE ADD COLUMN`.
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

/** The schema just before 066, with a ledger saying so — `runMigrations` then applies 066 alone. */
function dbBefore066(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  const chain = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '066')
    .sort();
  for (const file of chain) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    record.run(file.replace(/\.sql$/, ''));
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('chat_thread.workflow_step_pin (M66)', () => {
  it('[entity:chat-thread] a fresh database has workflow_step_pin as a nullable TEXT without a default, a foreign key or an index', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(column(db, 'workflow_step_pin')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });
    const fks = db.prepare('PRAGMA foreign_key_list(chat_thread)').all() as Array<{ from: string }>;
    expect(fks.map((f) => f.from)).not.toContain('workflow_step_pin');
    const indexes = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_thread'`).all() as Array<{
      sql: string | null;
    }>;
    expect(indexes.some((i) => (i.sql ?? '').includes('workflow_step_pin'))).toBe(false);
  });

  it('[entity:chat-thread] upgrading through 066 adds the column and reads NULL on every existing row; the fresh path carries the same definition', () => {
    const db = dbBefore066();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    expect(column(db, 'workflow_step_pin')).toBeUndefined();
    // M05: 067 (thread kinds) follows 066 in the same batch; 2.1.115: 068 follows 067.
    expect(runMigrations(db)).toEqual([
      '066_chat_thread_workflow_step_pin',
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
      '077_chat_dispatch_event',
      '078_chat_thread_delegated_by_repair',
      '079_chat_thread_listed_at_index_agent_only',
      '080_workflow_run_queue_payload',
    ]);
    expect(db.prepare(`SELECT workflow_step_pin FROM chat_thread WHERE id = 't-old'`).get()).toEqual({ workflow_step_pin: null });
    const fresh = new Database(':memory:');
    runMigrations(fresh);
    const strip = ({ cid: _cid, ...c }: ColumnInfo) => c;
    expect(strip(column(fresh, 'workflow_step_pin')!)).toEqual(strip(column(db, 'workflow_step_pin')!));
  });

  it('[entity:chat-thread] the store writes the pin once at creation as JSON on any value and reads it back; every other thread reads null', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const full = chat.createThread('step', {
      contextType: 'chat',
      workflowStepPin: { runPath: 'r1.json', node: 'executor', path: 'stages[1]/executor' },
    });
    // Extra keys of an older shape are not written.
    const extra = chat.createThread('step', {
      contextType: 'chat',
      workflowStepPin: { runPath: 'r1.json', node: 'planner', path: 'planner', role: 'planner' } as never,
    });
    const plain = chat.createThread('plain');
    const raw = (id: string) =>
      (db.prepare(`SELECT workflow_step_pin FROM chat_thread WHERE id = ?`).get(id) as { workflow_step_pin: string | null })
        .workflow_step_pin;
    expect(raw(full.id)).toBe('{"runPath":"r1.json","node":"executor","path":"stages[1]/executor"}');
    expect(JSON.parse(raw(extra.id)!)).toEqual({ runPath: 'r1.json', node: 'planner', path: 'planner' });
    expect(raw(plain.id)).toBeNull();
    expect(chat.getWorkflowStepPin(full.id)).toEqual({ runPath: 'r1.json', node: 'executor', path: 'stages[1]/executor' });
    expect(chat.getWorkflowStepPin(plain.id)).toBeNull();
    expect(chat.getWorkflowStepPin('missing')).toBeNull();
  });

  it('[entity:chat-thread] an older { runPath, role, stepId?, partId? } value reads as no pin (no migration)', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const t = chat.createThread('old');
    db.prepare(`UPDATE chat_thread SET workflow_step_pin = ? WHERE id = ?`).run(
      '{"runPath":"r1.json","role":"builder","stepId":"s1"}',
      t.id,
    );
    expect(chat.getWorkflowStepPin(t.id)).toBeNull();
  });

  it('[entity:chat-thread] a pin without a non-empty runPath, node or path is refused and leaves no row', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
    expect(() => chat.createThread(null, { workflowStepPin: { runPath: '', node: 'n', path: 'n' } })).toThrow(/workflow_step_pin\.runPath/);
    expect(() => chat.createThread(null, { workflowStepPin: { runPath: 'r.json', node: '', path: 'n' } })).toThrow(/workflow_step_pin\.node/);
    expect(() => chat.createThread(null, { workflowStepPin: { runPath: 'r.json', node: 'n', path: '' } })).toThrow(/workflow_step_pin\.path/);
    expect(() =>
      chat.createThread(null, { workflowStepPin: { runPath: 'r.json', role: 'builder' } as never }),
    ).toThrow(/workflow_step_pin\.node/);
    expect(count()).toBe(0);
  });
});
