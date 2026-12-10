import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { runMigrations } from './migrate.js';

/**
 * 2.1.142 (M24 `yuhlv2qw`, `o65ffoym`) — the remote-account session is a record
 * of the workspace's registry entry; no project database is its source any
 * more, so `remote_session` is gone: from the baseline of a fresh database and,
 * by migration 070, from an existing one.
 */
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const VERSION = '070_drop_remote_session';

const tableExists = (db: Database.Database, name: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

const indexExists = (db: Database.Database, name: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name) !== undefined;

/** A legacy install just before 070: the chain replayed up to 069 and recorded in the ledger. */
function dbBefore070(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.pragma('foreign_keys = OFF');
  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  for (const file of fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '070')
    .sort()) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
    record.run(file.replace(/\.sql$/, ''));
  }
  db.pragma('foreign_keys = ON');
  return db;
}

describe('remote_session dropped (2.1.142)', () => {
  it('[section:yuhlv2qw] a fresh database has no remote_session table and records 070 as applied', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(tableExists(db, 'remote_session')).toBe(false);
    expect(indexExists(db, 'uq_remote_session_remote_account_id')).toBe(false);
    expect((db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version)).toContain(
      VERSION,
    );
    db.close();
  });

  it('[section:yuhlv2qw] migration 070 drops remote_session and its index from an existing database', () => {
    const db = dbBefore070();
    db.prepare(
      `INSERT INTO remote_session (access_token, issuer_url, token_id, issued_at, remote_account_id, account_email, account_status)
       VALUES ('ciphertext', 'https://issuer.example', 'tid-1', '2026-10-01T10:00:00Z', 'acc-1', 'ada@example.com', 'active')`,
    ).run();

    expect(runMigrations(db)).toContain(VERSION);

    expect(tableExists(db, 'remote_session')).toBe(false);
    expect(indexExists(db, 'uq_remote_session_remote_account_id')).toBe(false);
    db.close();
  });
});
