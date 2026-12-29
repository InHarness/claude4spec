-- 2.2.43 (M66 `666gobpq`, `be15nmos`, database-table `workflow-run-queue-payload`):
-- the payload of a start-queue entry — the parameters of a queued start or
-- resume and, once the entry left the queue without starting, the refusal's
-- code and message. In the slot DB of the run's project: it is project data,
-- like the workflow thread. The register of the queue itself
-- (`workflow_run_queue_entry`) lives in the workspace DB.
--
-- Natural PK `run_id` (the run file's name without the extension): a run has at
-- most one entry with a payload in its project. No other index, no FK (the
-- entry lives in another database). Audit columns `created_at` and
-- `updated_at` — the refusal columns arrive in an existing row.
--
-- Write order (application): at admission the payload is written BEFORE the
-- queue entry; at removal the entry goes BEFORE the payload. An orphaned
-- payload is deleted by the next admission or dequeue in this project.

CREATE TABLE workflow_run_queue_payload (
  run_id          TEXT    NOT NULL PRIMARY KEY,
  input           TEXT,                              -- start input, JSON; NULL at a resume
  settings        TEXT,                              -- settings, JSON; validated at dequeue
  draft           INTEGER NOT NULL DEFAULT 0,        -- 1 = draft start (description read at dequeue)
  release_sha     TEXT,                              -- explicit release marker SHA; NULL = newest release at dequeue
  answer          TEXT,                              -- answer to `waiting` of a queued resume
  answered_by     TEXT,
  created_by      TEXT    NOT NULL,
  refusal_code    TEXT,                              -- refusal at dequeue
  refusal_message TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
