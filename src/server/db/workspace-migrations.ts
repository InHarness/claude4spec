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
  {
    // 2.1.193 (M66 `666gobpq`, `ave6h23p`, database-table `workflow-run-dispatch`):
    // the dispatch index — the dispatcher of a local workflow run ordered through
    // the agent's channel (`dispatch-tools · run_workflow`) and the progress of
    // its deliveries on the source side. In the workspace DB: the run and the
    // dispatcher's thread may live in different projects, and the row outlives a
    // restart of the server. Natural composite PK (`run_project_id`, `run_id`);
    // no FK (the thread lives in a slot DB, the run in a repository file). Audit
    // columns `created_at` and `updated_at` (`start_seq` and `closed_at` change
    // in place). The partial index on `closed_at IS NULL` serves the review at
    // start and the retry queue.
    version: '007_workflow_run_dispatch',
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_run_dispatch (
        run_project_id        TEXT NOT NULL,
        run_id                TEXT NOT NULL,
        dispatcher_project_id TEXT NOT NULL,
        dispatcher_thread_id  TEXT NOT NULL,
        start_seq             INTEGER NOT NULL DEFAULT 1,
        created_at            TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
        closed_at             TEXT,
        PRIMARY KEY (run_project_id, run_id)
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_run_dispatch_closed_at
        ON workflow_run_dispatch (closed_at) WHERE closed_at IS NULL;
    `,
  },
  {
    // 2.1.193 (M55 `1o8ibyv6`, `unpryb0o`, database-table `remote-run-wake`):
    // the wake of the thread that ordered a Remote Run — the observer writes a
    // row once the delivery of the message about its end is final, and never
    // asks for that Remote Run again. PK `run_id` TEXT (1:1 with the registry
    // row), FK → `remote_run` ON DELETE CASCADE, no other index. Append-only
    // log: `created_at` is the only audit column — INSERT and the cascading
    // DELETE only. The same migration writes `legacy` for every registry row
    // with a thread from before it, so those Remote Runs wake no one.
    version: '008_remote_run_wake',
    sql: `
      CREATE TABLE IF NOT EXISTS remote_run_wake (
        run_id     TEXT NOT NULL PRIMARY KEY REFERENCES remote_run(run_id) ON DELETE CASCADE,
        result     TEXT NOT NULL CHECK (result IN ('delivered', 'thread-gone', 'legacy')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR IGNORE INTO remote_run_wake (run_id, result)
        SELECT run_id, 'legacy' FROM remote_run WHERE thread_id IS NOT NULL;
    `,
  },
  {
    // 2.2.30 (M55 `ewyyt9a2`, `fmkwqu3h`, database-tables `remote-run` and
    // `remote-run-outcome`): the stages mirror of a Remote Run.
    // `remote_run.progress_requested` says whether the order's argv carries
    // `--progress-file` (1) or not (0); NULL in a row from before this
    // migration and in a row restored from the Run record. `remote_run_outcome`
    // keeps the last mirror verbatim (`progress`, JSON text) and its moment
    // (`progress_at`); NULL in rows written before. `ADD COLUMN` appends at the
    // end of each table; nullable, no default, no new index. Both tables stay
    // append-only (INSERT and DELETE only).
    version: '009_remote_run_progress',
    sql: `
      ALTER TABLE remote_run ADD COLUMN progress_requested INTEGER;
      ALTER TABLE remote_run_outcome ADD COLUMN progress TEXT;
      ALTER TABLE remote_run_outcome ADD COLUMN progress_at TEXT;
    `,
  },
  {
    // 2.2.43 (M66 `666gobpq`, `be15nmos`, database-table
    // `workflow-run-queue-entry`): the register of the start queue. In the
    // workspace DB: entries of several projects of one repository need one
    // order that outlives a restart. Ids and markers only, no project data
    // (the payload lives in the run project's slot DB,
    // `workflow_run_queue_payload`). PK `id INTEGER AUTOINCREMENT` — the
    // admission order is the FIFO order, and an id that is never reused is part
    // of the `not-started` event key. `kind` (`start` | `resume`) and `exit`
    // (`refused` | `cancelled`) validated in the application, no SQL CHECK;
    // `exit IS NULL` = a live entry, set = the trace of an exit without start.
    // The partial unique index keeps at most one live entry per run; the
    // (`exit`, `id`) index serves the FIFO scan of live entries. No FK. Audit
    // columns `created_at` and `updated_at` (`exit`, `exited_at` and
    // `delivered_at` change in place).
    version: '010_workflow_run_queue_entry',
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_run_queue_entry (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        run_project_id      TEXT NOT NULL,
        run_id              TEXT NOT NULL,
        workflow_project_id TEXT,
        kind                TEXT NOT NULL,
        exit                TEXT,
        exited_at           TEXT,
        delivered_at        TEXT,
        created_at          TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_run_queue_entry_run_project_id_run_id
        ON workflow_run_queue_entry (run_project_id, run_id) WHERE exit IS NULL;
      CREATE INDEX IF NOT EXISTS idx_workflow_run_queue_entry_exit_id
        ON workflow_run_queue_entry (exit, id);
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
