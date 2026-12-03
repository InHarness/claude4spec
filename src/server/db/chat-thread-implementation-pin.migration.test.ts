import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { ChatService } from '../services/chat.js';
import type { ChatContextType } from '../../shared/entities.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../shared/implementations.js';

/**
 * 2.1.103 (M65 `aj9u2eyh`, database-table `chat-thread`) — `chat_thread`
 * gains `implementation_pin TEXT` (nullable, no default, no FK): the pin of a
 * brief-implementation role thread, JSON `{ implementationPath, role, unitId?,
 * portionId? }`, written once at creation. Invariant: context_type =
 * 'brief_implementation' ⇔ implementation_pin IS NOT NULL.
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

/** Every column the `chat-thread` record names at 2.1.103. */
const RECORD_COLUMNS = [
  'id',
  'title',
  'last_session_id',
  'last_usage_json',
  'plan_mode',
  'plan_path',
  'context_type',
  'consultation',
  'brief_path',
  'patch_path',
  'implementation_pin',
  'parent_thread_id',
  'spawned_by_tool_use_id',
  'initial_system_prompt',
  'initial_architecture_config_json',
  'created_at',
  'updated_at',
];

/** The schema just before 065, with a ledger saying so — `runMigrations` then applies 065 alone. */
function dbBefore065(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  const chain = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '065')
    .sort();
  for (const file of chain) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    record.run(file.replace(/\.sql$/, ''));
  }
  db.pragma('foreign_keys = ON');
  return db;
}

const IMPL = BRIEF_IMPLEMENTATION_CONTEXT_TYPE as unknown as ChatContextType;

describe('chat_thread.implementation_pin (2.1.103)', () => {
  it('[entity:chat-thread] a fresh database has implementation_pin as a nullable TEXT without a default and without a foreign key, next to every column of the record', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(column(db, 'implementation_pin')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });
    const names = columns(db).map((c) => c.name);
    for (const name of RECORD_COLUMNS) expect(names, name).toContain(name);
    const fks = db.prepare('PRAGMA foreign_key_list(chat_thread)').all() as Array<{ from: string }>;
    expect(fks.map((f) => f.from)).not.toContain('implementation_pin');
  });

  it('[entity:chat-thread] upgrading through 065 adds the column and reads NULL on every existing row', () => {
    const db = dbBefore065();
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-old', 'chat')`).run();
    expect(column(db, 'implementation_pin')).toBeUndefined();
    // M66: 066 (`workflow_step_pin`) follows 065 in the same batch; M05: 067 (thread kinds) follows 066.
    expect(runMigrations(db)).toEqual([
      '065_chat_thread_implementation_pin',
      '066_chat_thread_workflow_step_pin',
      '067_chat_thread_kind',
    ]);
    expect(column(db, 'implementation_pin')).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null });
    expect(db.prepare(`SELECT implementation_pin FROM chat_thread WHERE id = 't-old'`).get()).toEqual({ implementation_pin: null });
    // The fresh path (the baseline) carries the same column, with the same definition.
    const fresh = new Database(':memory:');
    runMigrations(fresh);
    const strip = ({ cid: _cid, ...c }: ColumnInfo & { cid?: number }) => c;
    expect(strip(column(fresh, 'implementation_pin')!)).toEqual(strip(column(db, 'implementation_pin')!));
  });

  it('[entity:chat-thread] the store writes the pin once at creation as JSON and reads it back; every other thread reads null', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const builder = chat.createThread('builder u1/p1', {
      contextType: IMPL,
      implementationPin: { implementationPath: 'v1-to-v2.json', role: 'builder', unitId: 'u1', portionId: 'p1' },
    });
    const planner = chat.createThread('planner', {
      contextType: IMPL,
      implementationPin: { implementationPath: 'v1-to-v2.json', role: 'planner' },
    });
    const plain = chat.createThread('plain');

    const raw = (id: string) =>
      (db.prepare(`SELECT context_type, implementation_pin FROM chat_thread WHERE id = ?`).get(id) as {
        context_type: string;
        implementation_pin: string | null;
      });
    expect(raw(builder.id).context_type).toBe('brief_implementation');
    expect(JSON.parse(raw(builder.id).implementation_pin!)).toEqual({
      implementationPath: 'v1-to-v2.json',
      role: 'builder',
      unitId: 'u1',
      portionId: 'p1',
    });
    // Optional keys absent ⇒ not written.
    expect(JSON.parse(raw(planner.id).implementation_pin!)).toEqual({
      implementationPath: 'v1-to-v2.json',
      role: 'planner',
    });
    expect(raw(plain.id).implementation_pin).toBeNull();

    expect(chat.getImplementationPin(builder.id)).toEqual({
      implementationPath: 'v1-to-v2.json',
      role: 'builder',
      unitId: 'u1',
      portionId: 'p1',
    });
    expect(chat.getImplementationPin(planner.id)).toEqual({ implementationPath: 'v1-to-v2.json', role: 'planner' });
    expect(chat.getImplementationPin(plain.id)).toBeNull();
    expect(chat.getImplementationPin('missing')).toBeNull();
  });

  it('[entity:chat-thread] the store keeps the invariant: brief_implementation without a pin, a pin on another value, or a pin with an unknown role is refused and leaves no row', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
    expect(() => chat.createThread(null, { contextType: IMPL })).toThrow(/implementation_pin/);
    expect(() =>
      chat.createThread(null, { contextType: 'chat', implementationPin: { implementationPath: 'x.json', role: 'verifier' } }),
    ).toThrow(/implementation_pin/);
    expect(() =>
      chat.createThread(null, {
        contextType: IMPL,
        implementationPin: { implementationPath: 'x.json', role: 'boss' as never },
      }),
    ).toThrow(/role/);
    expect(count()).toBe(0);
  });
});
