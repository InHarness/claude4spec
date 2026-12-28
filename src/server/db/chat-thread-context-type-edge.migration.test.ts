import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';
import { ChatService } from '../services/chat.js';
import { DomainError } from '../services/tags.js';
import {
  assertKnownContextType,
  assertRegisteredContextType,
  buildSystemPrompt,
  type SystemPromptInput,
} from '../services/chat-context.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';

/**
 * M44 edge cases of the `context_type` column (`m44-edge`). They replace the
 * retired `ac-wartosc-dyskryminatora-spoza-rejestru` (split into the column and
 * the application-error criteria) and `ac-watki-sprzed-wprowadzenia-kolumny-mig`
 * (split into the migrated value and the first turn's prompt). Behaviour is
 * unchanged: the column has no CHECK (042 dropped the one 022 introduced), the
 * registry is the code map that validates the value, and 022 gave every thread
 * that existed before it `'chat'`.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

const chainBefore = (version: string) =>
  fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < version)
    .sort();

/** The schema just before `version`, with a ledger saying so — `runMigrations` then applies the rest. */
function dbBefore(version: string): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of chainBefore(version)) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    record.run(file.replace(/\.sql$/, ''));
  }
  db.pragma('foreign_keys = ON');
  return db;
}

const hasColumn = (db: Database.Database, name: string) =>
  (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>).some((c) => c.name === name);

const ddlOf = (db: Database.Database) =>
  (db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'chat_thread'`).get() as { sql: string }).sql;

const host = { listEntities: () => [] } as unknown as ProjectPluginHost;
const PROMPT_BASE: SystemPromptInput = {
  host,
  projectName: 'My Spec',
  cwd: '/tmp/my-spec',
  roots: [{ id: 'pages', name: 'pages', dir: '/tmp/my-spec/pages', kind: 'pages', builtin: true }],
  currentPagePath: null,
  currentPageBody: null,
  restoredTools: [],
};

describe('M44 — chat_thread.context_type edge cases (m44-edge)', () => {
  it('[ac:ac-kolumna-context-type-przyjmuje-dowoln] the column takes any literal — no CHECK on a fresh database nor on one upgraded past the CHECK of 022', () => {
    const fresh = new Database(':memory:');
    runMigrations(fresh);
    expect(ddlOf(fresh)).not.toMatch(/CHECK/i);
    expect(() =>
      fresh.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-odd', 'no_such_value')`).run(),
    ).not.toThrow();
    expect(fresh.prepare(`SELECT context_type FROM chat_thread WHERE id = 't-odd'`).get()).toEqual({
      context_type: 'no_such_value',
    });

    // 022 added the column WITH a CHECK; 042 rebuilt the table without it.
    const upgraded = dbBefore('022');
    runMigrations(upgraded, { workspace: 'ws', project: 'proj' });
    expect(ddlOf(upgraded)).not.toMatch(/CHECK/i);
    expect(() =>
      upgraded.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-odd', 'no_such_value')`).run(),
    ).not.toThrow();
  });

  it('[ac:ac-wartosc-context-type-spoza-rejestru-d] a stored value outside the registry is an application error (DomainError), never a schema error nor a fall-back to chat', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    // The database accepts it — no SqliteError on write.
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-odd', 'no_such_value')`).run();
    const thread = new ChatService(db).getThreadMeta('t-odd');
    // Hydration passes the raw value through, without a silent fall-back.
    expect(thread?.contextType).toBe('no_such_value');

    const caught = (fn: () => void): unknown => {
      try {
        fn();
      } catch (err) {
        return err;
      }
      return undefined;
    };
    const known = caught(() => assertKnownContextType(thread!));
    expect(known).toBeInstanceOf(DomainError);
    expect((known as DomainError).message).toMatch(/unknown context_type 'no_such_value'/);
    expect((known as DomainError).message).toMatch(/expected one of/);
    const registered = caught(() => assertRegisteredContextType(thread!, ['chat']));
    expect(registered).toBeInstanceOf(DomainError);

    // A registered value passes the same check.
    db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-chat', 'chat')`).run();
    expect(() => assertRegisteredContextType(new ChatService(db).getThreadMeta('t-chat')!, ['chat'])).not.toThrow();
  });

  it('[ac:ac-watek-sprzed-migracji-ma-po-niej-cont] a thread written before the column existed reads context_type = chat after the migrations', () => {
    const db = dbBefore('022');
    expect(hasColumn(db, 'context_type')).toBe(false);
    db.prepare(`INSERT INTO chat_thread (id, title) VALUES ('t-old', 'before the column')`).run();

    runMigrations(db, { workspace: 'ws', project: 'proj' });

    expect(db.prepare(`SELECT context_type FROM chat_thread WHERE id = 't-old'`).get()).toEqual({ context_type: 'chat' });
    expect(new ChatService(db).getThreadMeta('t-old')?.contextType).toBe('chat');
  });

  it('[ac:ac-pierwsza-tura-watku-sprzed-migracji-b] the first turn of a thread from before the migration builds the system prompt as before it', () => {
    const db = dbBefore('022');
    db.prepare(`INSERT INTO chat_thread (id, title) VALUES ('t-old', 'before the column')`).run();
    runMigrations(db, { workspace: 'ws', project: 'proj' });
    const thread = new ChatService(db).getThreadMeta('t-old')!;

    // The turn's backstop admits it…
    expect(() => assertRegisteredContextType(thread, undefined)).not.toThrow();
    // …and its prompt is the one a thread without a context type got: the chat composition.
    const before = buildSystemPrompt(PROMPT_BASE);
    const after = buildSystemPrompt({ ...PROMPT_BASE, contextType: thread.contextType });
    expect(after).toBe(before);
    // The default composition's blocks: `<project>` and the discovery rule.
    expect(after).toMatch(/^<project name="[^"]*" cwd="[^"]*" type="[^"]*">$/m);
    expect(after).toContain('<discovery_and_impact');
  });
});
