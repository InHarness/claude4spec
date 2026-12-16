import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_MIGRATIONS, type MigrationContext } from './code-migrations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * The baseline cut (0.2.2). It is NOT part of the ledger-driven chain — it
 * sorts lexicographically before `000_init` and would otherwise replay on every
 * existing database. It runs on exactly one condition: an empty ledger.
 *
 * Never rename or renumber this file. The `000_baseline` ledger row is the only
 * marker distinguishing a squashed database from a legacy one.
 */
const BASELINE_FILE = '000_baseline.sql';
const BASELINE_VERSION = '000_baseline';

/*
 * 2.1.116 (M41 `8eat4b2c`): a regression is solved by a NEW migration — a
 * shipped one is never rewritten. While the app is used only by its author, a
 * new migration may drop columns; once it has other users, the chain admits
 * additive migrations only and a destructive change is a table rebuild
 * (M41 `chq5e3ds`). The workspace chain (`workspace-migrations.ts`) follows the
 * same rule.
 */

/**
 * @param ctx the workspace and project of the slot database, for a data step
 *   that writes an address of this project (076). Absent on databases opened
 *   without an identity (tooling, tests); such a step refuses when it has rows
 *   to migrate.
 */
export function runMigrations(db: Database.Database, ctx: MigrationContext | null = null): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => (r as { version: string }).version)
  );

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const chain = files.filter((f) => f !== BASELINE_FILE);

  // Fresh database: the baseline IS the schema. Pre-seed the whole historical
  // chain as applied so a fresh project never reconstructs history — and do it
  // in ONE transaction with the baseline itself, so a crash can never leave a
  // half-built schema described by a fully-seeded ledger.
  //
  // No foreign_keys toggle here: the baseline is pure CREATE TABLE / CREATE
  // INDEX with no table rebuilds, and SQLite resolves a forward FK reference at
  // DML time, not at CREATE time.
  if (applied.size === 0) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, BASELINE_FILE), 'utf-8');
    const insert = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
    db.transaction(() => {
      db.exec(sql);
      insert.run(BASELINE_VERSION);
      for (const file of chain) insert.run(file.replace(/\.sql$/, ''));
    })();
    // Only the baseline was APPLIED; the rest were recorded. Callers log this.
    return [BASELINE_VERSION];
  }

  const pending = chain.filter((f) => !applied.has(f.replace(/\.sql$/, '')));
  if (pending.length === 0) return [];

  // Schema-changing migrations may rebuild a table that has incoming foreign
  // keys (e.g. relaxing a CHECK constraint forces a full table rebuild).
  // SQLite's recommended table-rebuild procedure requires foreign keys
  // disabled — otherwise DROP of the old parent table cascade-deletes child
  // rows via ON DELETE CASCADE. `PRAGMA foreign_keys` is a no-op inside a
  // transaction, so it is switched OFF before the batch's single transaction
  // and back ON after it, followed by `foreign_key_check`.
  db.pragma('foreign_keys = OFF');

  const newlyApplied: string[] = [];
  try {
    // ONE transaction for the whole pending batch: a failure in migration N
    // rolls back 1..N-1 too, so the ledger never describes a half-upgraded schema.
    const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
    db.transaction(() => {
      for (const file of pending) {
        const version = file.replace(/\.sql$/, '');
        db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
        // A data step SQL cannot express (e.g. one that needs the M05 keyring)
        // runs right after its file, inside the same transaction.
        CODE_MIGRATIONS[version]?.(db, ctx);
        record.run(version);
        newlyApplied.push(version);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  warnForeignKeyViolations(db, 'migrations');

  return newlyApplied;
}

/**
 * `PRAGMA foreign_key_check` after a batch that ran with foreign keys OFF.
 *
 * Warns instead of throwing: a database upgraded across many releases can carry
 * orphans that predate this check, and refusing to open it would turn a latent
 * inconsistency into a project that cannot start.
 */
export function warnForeignKeyViolations(db: Database.Database, label: string): void {
  const violations = db.pragma('foreign_key_check') as Array<{
    table: string;
    rowid: number | null;
    parent: string;
    fkid: number;
  }>;
  if (violations.length === 0) return;
  const sample = violations
    .slice(0, 20)
    .map((v) => `${v.table}#${v.rowid ?? '?'} -> ${v.parent}`)
    .join(', ');
  console.warn(
    `[db] foreign_key_check after ${label}: ${violations.length} violation(s): ${sample}${violations.length > 20 ? ', …' : ''}`,
  );
}
