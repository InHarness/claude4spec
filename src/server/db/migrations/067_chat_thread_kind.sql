-- M05 (`2wvhusb1`, database-table `chat-thread`) + M66 (`666gobpq`) — thread kinds.
--
-- chat_thread gains:
--   * `thread_kind TEXT NOT NULL DEFAULT 'agent'` — `agent` (a conversation with
--     agent turns, also a banka and a workflow sub-thread) or `workflow` (the
--     progress thread of a workflow run: no turns, no context type, no parent,
--     no artifact paths). Set once at creation, never changed. Validation in
--     the application, no SQL CHECK (L1). Every existing row reads `agent`.
--   * `workflow_run_pin TEXT` — the pin of a workflow thread to its run, JSON
--     `{ runPath, workflow, input }`, `runPath` relative to the root of the
--     `workflow-runs` kind. Invariant (application): workflow_run_pin IS NOT
--     NULL ⇔ thread_kind = 'workflow'. No FK: the run file lives in the commit
--     repository.
--   * a UNIQUE index on the pin's `runPath` — at most one workflow thread per
--     run; the run list and the resume find the thread through it.
--
-- and `context_type` becomes nullable: NULL if and only if
-- thread_kind = 'workflow' (application invariant).
--
-- SQLite cannot drop a NOT NULL with ALTER, so the column change is an FK-safe
-- table rebuild (procedure M41): the code step `067_chat_thread_kind`
-- (code-migrations.ts) rebuilds the table from its OWN stored definition right
-- after this file, carrying every foreign key (the `parent_thread_id` self-FK
-- with ON DELETE CASCADE, `plan_id` where it still exists) and every index —
-- the one created here included. `runMigrations` runs the batch with
-- `foreign_keys = OFF`, so the DROP does not cascade into chat_message and the
-- other child tables.

ALTER TABLE chat_thread ADD COLUMN thread_kind TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE chat_thread ADD COLUMN workflow_run_pin TEXT;

CREATE UNIQUE INDEX idx_chat_thread_workflow_run_path
  ON chat_thread(json_extract(workflow_run_pin, '$.runPath'));
