-- M05 („Indeksy według zapytań listujących wątki”, `zn6f8ac3`; „Wątki-dzieci
-- poza listami”, `vxt6l2bs`), database-table `chat-thread` — the main thread
-- list carries only top-level `agent` threads.
--
-- `GET /api/threads` lists conversations only: workflow threads
-- (`thread_kind = 'workflow'`) open from the workflow-runs area, and workflow
-- sub-threads never stand on a list. The list query therefore filters by
-- `parent_thread_id IS NULL AND thread_kind = 'agent'` and sorts by
-- `COALESCE(last_settled_at, created_at)` DESC, `id` DESC. This recreates the
-- partial expression index of 074 with that same condition, so the query keeps
-- reading the index backwards instead of sorting the whole table before
-- `LIMIT`. 074 stays as it is.
--
-- No rows change, no table rebuild: only the index is dropped and recreated.

DROP INDEX IF EXISTS idx_chat_thread_listed_at;

CREATE INDEX idx_chat_thread_listed_at
  ON chat_thread(COALESCE(last_settled_at, created_at), id)
  WHERE parent_thread_id IS NULL AND thread_kind = 'agent';
