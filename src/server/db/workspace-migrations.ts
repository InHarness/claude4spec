import type Database from 'better-sqlite3';

/**
 * 2.1.64 (M41 `8eat4b2c`): the WORKSPACE-DB migration chain — the second,
 * separate chain, run by `openWorkspaceDb` against `workspace.sqlite` only.
 *
 * Same rules as the slot chain: idempotent (`IF NOT EXISTS`), no rollback, the
 * list in one file, executed in order; a regression is solved by a NEW entry —
 * a shipped entry is never rewritten.
 *
 * 2.1.116 (M41 `8eat4b2c`) — dropping columns: while the app is used only by
 * its author, a new entry may drop columns (`ALTER TABLE … DROP COLUMN`, the
 * column without an index or a constraint on it). Once the app has other
 * users, the chain admits additive entries only, and a destructive change is
 * a table rebuild (M41 `chq5e3ds`). The same rule holds for the slot chain. It carries only AUTHORED
 * tables of workspace scope — no entity tables and no host tables of a project
 * slot — so it needs no baseline cut. The two chains never touch each other's
 * file: this list is never read by `runMigrations`, and `migrations/` is never
 * read here.
 *
 * Never rename or renumber a shipped entry: `version` is the ledger key in the
 * workspace DB's own `schema_migrations`.
 */
export interface WorkspaceMigration {
  version: string;
  sql: string;
}

export const WORKSPACE_MIGRATIONS: readonly WorkspaceMigration[] = [
  {
    // M55 `gsw1z1h3` — `remote_run`: which host to ask about a Run dispatched
    // from this workspace. PK `run_id` TEXT (a domain-meaningful ULID), no
    // other index, no FK (the host record lives in the workspace registry
    // file, not in a database). Append-only log: `created_at` is the only
    // audit column — the write-API is INSERT and DELETE, never UPDATE.
    version: '001_remote_run',
    sql: `
      CREATE TABLE IF NOT EXISTS remote_run (
        run_id     TEXT NOT NULL PRIMARY KEY,
        host_id    TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    // 2.1.68 (M55 `gsw1z1h3`, database-table `remote-run`): `parent_run_id` —
    // the runId of the parent of a continuation Run; NULL for a Run without a
    // parent. Not a FK: the parent is sometimes known only from its record in
    // git. Additive (`ADD COLUMN`), so the column follows `created_at` in the
    // physical order; the ledger applies it exactly once.
    version: '002_remote_run_parent_run_id',
    sql: `
      ALTER TABLE remote_run ADD COLUMN parent_run_id TEXT;
    `,
  },
  {
    // 2.1.73 (M55 `gsw1z1h3`, database-table `remote-run`): the thread that
    // ordered the Run (`thread_id` + `thread_project_id`, a pair — the thread id
    // is unique only within its project's slot) and the plan it started with
    // (`project_id` + `plan_path`, relative to that project's plans directory;
    // NULL for a prompt input). Write-only in this release — nothing reads them.
    // No FK (`chat_thread` lives in the slot DB), no index, no default. Rows from
    // before this migration keep NULL in all four.
    version: '003_remote_run_thread_plan',
    sql: `
      ALTER TABLE remote_run ADD COLUMN thread_id TEXT;
      ALTER TABLE remote_run ADD COLUMN thread_project_id TEXT;
      ALTER TABLE remote_run ADD COLUMN project_id TEXT;
      ALTER TABLE remote_run ADD COLUMN plan_path TEXT;
    `,
  },
  {
    // 2.1.109 (M55 `gsw1z1h3`, database-table `remote-run`): the brief a Run
    // with a `brief` input started from — `brief_project_id` (the spec
    // project's `id` from `workspace.json`) + `brief_path` (the brief's path in
    // that project), a pair: both set or both NULL. Only a dispatch with a
    // `brief` input fills them; such a row has empty thread columns and an
    // empty `plan_path`. No FK, no index, no default. Rows from before this
    // migration, and rows restored from a Run record, keep NULL in both.
    version: '004_remote_run_brief',
    sql: `
      ALTER TABLE remote_run ADD COLUMN brief_project_id TEXT;
      ALTER TABLE remote_run ADD COLUMN brief_path TEXT;
    `,
  },
  {
    // 2.1.116 (M55 `gsw1z1h3`, database-table `remote-run`): the registry
    // keeps the order's `task` (dto `remote-run-task`) instead of a plan and a
    // brief — the workflow, the input artifact (kind, project, path), the run
    // resumed by a continuation and the task shape's version. The columns know
    // no workflow kind and no artifact kind, so a new workflow adds no column.
    // The plan and brief columns go (the column-dropping rule above: the app
    // is used by its author only; none of them carries an index). Rows from
    // before this migration keep NULL in the new columns; `ADD COLUMN` appends,
    // so the task columns stand physically after the thread pair and
    // `project_id`.
    version: '005_remote_run_task',
    sql: `
      ALTER TABLE remote_run ADD COLUMN workflow TEXT;
      ALTER TABLE remote_run ADD COLUMN artifact_kind TEXT;
      ALTER TABLE remote_run ADD COLUMN artifact_project_id TEXT;
      ALTER TABLE remote_run ADD COLUMN artifact_path TEXT;
      ALTER TABLE remote_run ADD COLUMN resume_id TEXT;
      ALTER TABLE remote_run ADD COLUMN task_version INTEGER;
      ALTER TABLE remote_run DROP COLUMN plan_path;
      ALTER TABLE remote_run DROP COLUMN brief_project_id;
      ALTER TABLE remote_run DROP COLUMN brief_path;
    `,
  },
  {
    // 2.1.158 (M55 `fmkwqu3h`, `1da8v4m7`, database-table `remote-run-outcome`):
    // the remembered final state of a Remote Run, so a read of a finished Run
    // asks neither the host nor the git record. A read trail, not a source of
    // truth. PK `run_id` TEXT (1:1 with the registry row), FK → `remote_run`
    // ON DELETE CASCADE (the state means nothing without the registry row), no
    // other index. Append-only log: `created_at` is the only audit column — the
    // write-API is INSERT without overwriting and DELETE, never UPDATE. A
    // missing value in a nullable column is NULL, never ''. Runs finished
    // before this migration land here on their first read.
    version: '006_remote_run_outcome',
    sql: `
      CREATE TABLE IF NOT EXISTS remote_run_outcome (
        run_id      TEXT NOT NULL PRIMARY KEY REFERENCES remote_run(run_id) ON DELETE CASCADE,
        state       TEXT NOT NULL,
        outcome     TEXT,
        reason      TEXT,
        stop_signal TEXT CHECK (stop_signal IN ('deadline', 'cancel')),
        handoff     TEXT,
        result_sha  TEXT,
        started_at  TEXT,
        finished_at TEXT,
        deadline    TEXT,
        source      TEXT NOT NULL CHECK (source IN ('host', 'record')),
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
];

/**
 * Apply the pending entries of the workspace chain in ONE transaction, so the
 * ledger never describes a half-upgraded schema. Returns the versions applied.
 */
export function runWorkspaceMigrations(
  db: Database.Database,
  chain: readonly WorkspaceMigration[] = WORKSPACE_MIGRATIONS,
): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const applied = new Set(
    db
      .prepare('SELECT version FROM schema_migrations')
      .all()
      .map((r) => (r as { version: string }).version),
  );
  const pending = chain.filter((m) => !applied.has(m.version));
  if (pending.length === 0) return [];

  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  db.transaction(() => {
    for (const m of pending) {
      db.exec(m.sql);
      record.run(m.version);
    }
  })();
  return pending.map((m) => m.version);
}
