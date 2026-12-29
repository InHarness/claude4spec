import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';

/**
 * 2.1.151 (M44 „Kontrakt wycofania wartości”, `3f5ej79s`; M74 `t6h0l0p3`) — the
 * value `brief` is retired from the context-type registry and `codebase_chat` is
 * its successor. `context_type` has no CHECK, so migration 072 moves the existing
 * threads of the retired value to the successor, keeping their `brief_path`; no
 * thread is left with a value outside the registry.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '072_chat_thread_brief_to_codebase_chat';
const VERSION_073 = '073_chat_thread_code_reader_to_codebase_chat';
// 2.1.161: 074 (the listing-moment index, M05 `zn6f8ac3`) follows in the same batch.
const VERSION_074 = '074_chat_thread_listed_at_index';
// 2.1.176 (M05 `xk9dznb0`): 075 (`ask` → `pages_reader`) follows as well.
const VERSION_075 = '075_chat_thread_ask_to_pages_reader';
// M05 (`woc2expg`): 076 (the delegation marker) follows as well.
const VERSION_076 = '076_chat_thread_delegated_by';
// M05 (`h7z5ejrq`): 077 (message origin and the delivery journal) follows as well.
const VERSION_077 = '077_chat_dispatch_event';
const VERSION_078 = '078_chat_thread_delegated_by_repair';
// M05 (`zn6f8ac3`): 079 (the listing-moment index for agent threads only) follows as well.
const VERSION_079 = '079_chat_thread_listed_at_index_agent_only';

/** A legacy install just before 072: the chain replayed up to 071, each file followed by its code step, and recorded. */
function dbBefore072(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '072')
    .sort()) {
    const version = file.replace(/\.sql$/, '');
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    CODE_MIGRATIONS[version]?.(db);
    record.run(version);
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('chat_thread: the retired value brief moves to codebase_chat (072)', () => {
  it('exists as the numbered migration after 071', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('071_chat_thread_read_state.sql');
  });

  it('[ac:ac-watek-ktory-przed-wycofaniem-wartosci] [section:xk9dznb0] [section:3f5ej79s] [section:t6h0l0p3] upgrading through 072 moves every brief thread to codebase_chat, keeping its brief_path, and touches no other value', () => {
    const db = dbBefore072();
    db.prepare(`INSERT INTO chat_thread (id, context_type, brief_path) VALUES ('t-brief', 'brief', 'v1.md')`).run();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-chat', 'chat')`).run();
    // A pinned `code_reader` thread is a workflow node sub-thread — 073 leaves it alone.
    db.prepare(
      `INSERT INTO chat_thread (id, context_type, workflow_step_pin) VALUES ('t-reader', 'code_reader', '{"runPath":"r.md","node":"n","path":"n"}')`,
    ).run();
    db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-brief', 'user', 'hello')`).run();

    expect(runMigrations(db)).toEqual([VERSION, VERSION_073, VERSION_074, VERSION_075, VERSION_076, VERSION_077, VERSION_078, VERSION_079, '080_workflow_run_queue_payload']);

    expect(db.prepare(`SELECT id, context_type, brief_path FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-brief', context_type: 'codebase_chat', brief_path: 'v1.md' },
      { id: 't-chat', context_type: 'chat', brief_path: null },
      { id: 't-reader', context_type: 'code_reader', brief_path: null },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE context_type = 'brief'`).get()).toEqual({ n: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = 't-brief'`).get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('[section:xk9dznb0] 073: an unpinned code_reader thread moves to codebase_chat, a pinned one stays; afterwards every code_reader thread has a workflow_step_pin', () => {
    const db = dbBefore072();
    const pin = '{"runPath":"r.md","node":"builder","path":"waves[0]/builder"}';
    db.prepare(`INSERT INTO chat_thread (id, title, context_type) VALUES ('t-talk', 'talk', 'code_reader')`).run();
    db.prepare(`INSERT INTO chat_thread (id, title, context_type, workflow_step_pin) VALUES ('t-node', 'node', 'code_reader', ?)`).run(pin);

    expect(runMigrations(db)).toEqual([VERSION, VERSION_073, VERSION_074, VERSION_075, VERSION_076, VERSION_077, VERSION_078, VERSION_079, '080_workflow_run_queue_payload']);

    expect(db.prepare(`SELECT id, title, context_type, workflow_step_pin FROM chat_thread ORDER BY id`).all()).toEqual([
      { id: 't-node', title: 'node', context_type: 'code_reader', workflow_step_pin: pin },
      { id: 't-talk', title: 'talk', context_type: 'codebase_chat', workflow_step_pin: null },
    ]);
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE context_type = 'code_reader' AND workflow_step_pin IS NULL`).get(),
    ).toEqual({ n: 0 });
    db.close();
  });

  it('a fresh database records 072 and 073 as applied', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const versions = (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).toContain(VERSION);
    expect(versions).toContain(VERSION_073);
    db.close();
  });
});
