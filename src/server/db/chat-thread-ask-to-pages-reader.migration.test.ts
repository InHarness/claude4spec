import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { CODE_MIGRATIONS } from './code-migrations.js';

/**
 * 2.1.176 (M44 „Kontrakt wycofania wartości”, `3f5ej79s`; M05 `xk9dznb0`) — the
 * value `ask` is retired from the context-type registry without an alias and
 * `pages_reader` (M02) is its successor. `context_type` has no CHECK, so migration
 * 075 moves the existing `ask` threads to `pages_reader`; no other column changes
 * and no thread is left with `ask`.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '075_chat_thread_ask_to_pages_reader';

/** A legacy install just before 075: the chain replayed up to 074, each file followed by its code step, and recorded. */
function dbBefore075(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '075')
    .sort()) {
    const version = file.replace(/\.sql$/, '');
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    CODE_MIGRATIONS[version]?.(db);
    record.run(version);
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('chat_thread: the retired value ask moves to pages_reader (075)', () => {
  it('exists as the numbered migration after 074', () => {
    const chain = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql')
      .sort();
    const at = chain.indexOf(`${VERSION}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('074_chat_thread_listed_at_index.sql');
  });

  it('[ac:ac-watek-ktory-przed-wycofaniem-wartosci-2] [section:xk9dznb0] [section:3f5ej79s] [entity:chat-thread] upgrading through 075 moves every ask thread to pages_reader, changes no other column and touches no other value', () => {
    const db = dbBefore075();
    db.prepare(
      `INSERT INTO chat_thread (id, title, context_type, plan_path, consultation, plan_mode) VALUES ('t-ask', 'peer', 'ask', 'p.md', 1, 1)`,
    ).run();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-chat', 'chat')`).run();
    db.prepare(`INSERT INTO chat_message (thread_id, role, content) VALUES ('t-ask', 'user', 'hello')`).run();
    const before = db.prepare(`SELECT * FROM chat_thread WHERE id = 't-ask'`).get() as Record<string, unknown>;

    expect(runMigrations(db)).toEqual([
      VERSION,
      '076_chat_thread_delegated_by',
      '077_chat_dispatch_event',
      '078_chat_thread_delegated_by_repair',
      '079_chat_thread_listed_at_index_agent_only',
      '080_workflow_run_queue_payload',
    ]);

    const after = db.prepare(`SELECT * FROM chat_thread WHERE id = 't-ask'`).get() as Record<string, unknown>;
    expect(after).toEqual({ ...before, context_type: 'pages_reader', delegated_by: null });
    expect(db.prepare(`SELECT context_type FROM chat_thread WHERE id = 't-chat'`).get()).toEqual({ context_type: 'chat' });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE context_type = 'ask'`).get()).toEqual({ n: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = 't-ask'`).get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });

  it('a fresh database records 075 as applied', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const versions = (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).toContain(VERSION);
    db.close();
  });
});
