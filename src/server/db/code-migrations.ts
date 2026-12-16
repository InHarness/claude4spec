import type Database from 'better-sqlite3';
import { encrypt } from '../services/agent-credential-crypto.js';

/**
 * The identity of the slot database being migrated — the workspace and the
 * project it belongs to (M41: one slot per `(workspace, project-id)` pair). A
 * step that writes an address of this project (076) reads it from here; the
 * SQL chain does not know it.
 */
export interface MigrationContext {
  /** The workspace's name, as in every `<workspace>/<project>` address. */
  workspace: string;
  /** The project's stable id within the workspace. */
  project: string;
}

/**
 * Data steps a migration cannot express in SQL, keyed by the version (file name
 * without `.sql`) of the migration they belong to. `runMigrations` runs a step
 * right after its SQL file, inside the same batch transaction, so a step that
 * throws rolls the version back with the rest of the batch and the ledger never
 * records a half-migrated database. A fresh database seeds the chain as applied
 * without running it, so no step runs there.
 */
export const CODE_MIGRATIONS: Readonly<
  Record<string, (db: Database.Database, ctx?: MigrationContext | null) => void>
> = {
  '062_remote_session_encrypt_access_token': encryptRemoteSessionTokens,
  '064_chat_thread_context_type_no_default': dropChatThreadContextTypeDefault,
  '067_chat_thread_kind': makeChatThreadContextTypeNullable,
  '069_chat_thread_kind_repair': repairChatThreadKind,
  '076_chat_thread_delegated_by': migrateLegacyDelegations,
  '078_chat_thread_delegated_by_repair': repairChatThreadDelegatedBy,
};

/**
 * M05 (`woc2expg`, „Migracja dawnych zleceń na znacznik zlecenia”) — before every
 * delegated thread carried the marker, a delegation in this project founded a
 * child row of an `agent` thread with `spawned_by_tool_use_id`. Every row with a
 * non-empty `spawned_by_tool_use_id` gets `delegated_by =
 * '<workspace>/<project>/<parent_thread_id>'` (the workspace and project this
 * database belongs to), and its `parent_thread_id` and `spawned_by_tool_use_id`
 * become NULL. No other column changes. A workflow sub-thread has no
 * `spawned_by_tool_use_id`, so it is not touched. The column stays: the chain is
 * additive only (M41 `8eat4b2c`).
 *
 * Afterwards every row with a parent is a workflow sub-thread, and the old
 * delegations stand on the lists as top-level threads. The rows need the slot's
 * identity: a database that has such rows and is migrated without one is
 * refused (the batch rolls back), rather than given a wrong address.
 */
export function migrateLegacyDelegations(db: Database.Database, ctx: MigrationContext | null = null): void {
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE spawned_by_tool_use_id IS NOT NULL`)
    .get() as { n: number };
  if (n === 0) return;
  if (!ctx) {
    throw new Error(
      '[076] chat_thread has legacy delegations (spawned_by_tool_use_id) — migrating them needs the workspace and project of the database',
    );
  }
  db.prepare(
    `UPDATE chat_thread
        SET delegated_by = ? || '/' || ? || '/' || parent_thread_id,
            parent_thread_id = NULL,
            spawned_by_tool_use_id = NULL
      WHERE spawned_by_tool_use_id IS NOT NULL AND parent_thread_id IS NOT NULL`,
  ).run(ctx.workspace, ctx.project);
  // A marker without a parent cannot name its caller; it is cleared, since the
  // column is retired and must be empty in every row.
  db.prepare(`UPDATE chat_thread SET spawned_by_tool_use_id = NULL WHERE spawned_by_tool_use_id IS NOT NULL`).run();
}

/**
 * 2.1.57 (M24 yuhlv2qw) — one-off: encrypt the `remote_session` tokens written
 * as plaintext before at-rest encryption. Every row present when this version
 * runs predates it, so every row is plaintext.
 */
function encryptRemoteSessionTokens(db: Database.Database): void {
  const rows = db.prepare('SELECT id, access_token FROM remote_session').all() as Array<{
    id: number;
    access_token: string;
  }>;
  if (rows.length === 0) return;
  const update = db.prepare(
    `UPDATE remote_session SET access_token = ?, updated_at = datetime('now') WHERE id = ?`,
  );
  for (const row of rows) update.run(encrypt(row.access_token), row.id);
}

/**
 * 2.1.88 (M44 / M21 `gll5xhtr`) — rebuild `chat_thread` so `context_type` is
 * `TEXT NOT NULL` without `DEFAULT 'chat'`.
 *
 * Rebuilt from the table's OWN stored definition rather than a fixed column
 * list: a database reaches this version with or without `plan_id` /
 * `last_seen_plan_version` (the boot-time plan cutover drops them), so the only
 * definition that fits every database is the one it already has, minus the
 * default. Foreign keys (`plan_id`, the `parent_thread_id` self-FK) and the
 * indexes are carried over from `sqlite_master`. `runMigrations` runs the batch
 * with `foreign_keys = OFF`, so the DROP does not cascade into `chat_message`
 * and the other child tables.
 */
function dropChatThreadContextTypeDefault(db: Database.Database): void {
  const table = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_thread'`)
    .get() as { sql: string } | undefined;
  if (!table) throw new Error('[064] chat_thread does not exist');
  const withoutDefault = table.sql.replace(
    /(\bcontext_type\s+TEXT\s+NOT\s+NULL)\s+DEFAULT\s+\(?'chat'\)?/i,
    '$1',
  );
  if (withoutDefault === table.sql) {
    if (/\bcontext_type\b[^,]*\bDEFAULT\b/i.test(table.sql)) {
      throw new Error('[064] chat_thread.context_type has an unexpected DEFAULT');
    }
    return; // already without a default
  }
  const createNew = withoutDefault.replace(/^CREATE TABLE\s+("?)chat_thread\1/i, 'CREATE TABLE chat_thread_new');
  if (createNew === withoutDefault) throw new Error('[064] unexpected chat_thread definition');
  rebuildChatThread(db, createNew);
}

/**
 * M05 (`2wvhusb1`, database-table `chat-thread`) — rebuild `chat_thread` so
 * `context_type` is nullable (NULL ⇔ `thread_kind = 'workflow'`, an
 * application invariant). Runs right after `067_chat_thread_kind.sql`, which
 * already added `thread_kind`, `workflow_run_pin` and the unique run-path
 * index, so the stored definition the rebuild starts from carries them.
 *
 * Like 064, rebuilt from the table's OWN stored definition (a database reaches
 * this version with or without the plan cutover's columns), minus the NOT NULL
 * of `context_type`. Foreign keys (the `parent_thread_id` self-FK with its ON
 * DELETE CASCADE, `plan_id` where it still exists) and indexes are carried over.
 */
function makeChatThreadContextTypeNullable(db: Database.Database): void {
  const table = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_thread'`)
    .get() as { sql: string } | undefined;
  if (!table) throw new Error('[067] chat_thread does not exist');
  const nullable = table.sql.replace(/(\bcontext_type\s+TEXT)\s+NOT\s+NULL\b/i, '$1');
  if (nullable === table.sql) {
    if (!/\bcontext_type\s+TEXT\b/i.test(table.sql)) {
      throw new Error('[067] unexpected chat_thread.context_type definition');
    }
    return; // already nullable
  }
  // Only the NOT NULL goes: the default is 064's business (a database that
  // passed 064 has none), so whatever DEFAULT clause is there is carried as is.
  const createNew = nullable.replace(/^CREATE TABLE\s+("?)chat_thread\1/i, 'CREATE TABLE chat_thread_new');
  if (createNew === nullable) throw new Error('[067] unexpected chat_thread definition');
  rebuildChatThread(db, createNew);
}

/**
 * M05 (`2wvhusb1`) + M66 (`666gobpq`) — restore 067's columns where the plan
 * cutover's rebuild dropped them (a database created fresh after 067: the
 * baseline had them, `backfillPlansToFilesystem` rebuilt `chat_thread` from a
 * column list without them, and the ledger still says 067). A no-op on a
 * database that has `thread_kind`. Otherwise: the two columns as 067 adds them,
 * the unique run-path index, and `context_type` made nullable by 067's own
 * FK-safe rebuild. Existing rows read `thread_kind = 'agent'`.
 */
function repairChatThreadKind(db: Database.Database): void {
  const names = new Set(
    (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (names.size === 0) throw new Error('[069] chat_thread does not exist');
  if (names.has('thread_kind')) return;
  db.exec(`ALTER TABLE chat_thread ADD COLUMN thread_kind TEXT NOT NULL DEFAULT 'agent'`);
  if (!names.has('workflow_run_pin')) db.exec('ALTER TABLE chat_thread ADD COLUMN workflow_run_pin TEXT');
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_thread_workflow_run_path ON chat_thread(json_extract(workflow_run_pin, '$.runPath'))`,
  );
  makeChatThreadContextTypeNullable(db);
}

/**
 * M05 (`oxnbtn9p`) — restore 076's `delegated_by` where the plan cutover's
 * rebuild dropped it (a database created fresh after 076: the baseline had it,
 * `backfillPlansToFilesystem` rebuilt `chat_thread` from a column list without
 * it, and the ledger still says 076). A no-op on a database that has the
 * column. Otherwise the column is added as 076 adds it; existing rows read NULL.
 */
function repairChatThreadDelegatedBy(db: Database.Database): void {
  const names = new Set(
    (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (names.size === 0) throw new Error('[078] chat_thread does not exist');
  if (names.has('delegated_by')) return;
  db.exec('ALTER TABLE chat_thread ADD COLUMN delegated_by TEXT');
}

/**
 * The FK-safe rebuild of `chat_thread` (procedure M41) shared by 064 and 067:
 * create `chat_thread_new` from `createNew`, copy every column, swap the
 * tables and recreate the indexes recorded in `sqlite_master`. The caller runs
 * inside `runMigrations`' batch, with `foreign_keys = OFF`.
 */
function rebuildChatThread(db: Database.Database, createNew: string): void {
  const indexes = (
    db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_thread' AND sql IS NOT NULL`)
      .all() as Array<{ sql: string }>
  ).map((r) => r.sql);
  const columns = (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>)
    .map((c) => `"${c.name}"`)
    .join(', ');

  db.exec(createNew);
  db.exec(`INSERT INTO chat_thread_new (${columns}) SELECT ${columns} FROM chat_thread`);
  db.exec('DROP TABLE chat_thread');
  db.exec('ALTER TABLE chat_thread_new RENAME TO chat_thread');
  for (const sql of indexes) db.exec(sql);
}
