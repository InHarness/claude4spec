-- M05 („Kolejność na liście”, „Indeksy według zapytań listujących wątki”,
-- database-table `chat-thread`) — the listing moment of a thread.
--
-- The main thread list sorts by `COALESCE(last_settled_at, created_at)` DESC,
-- ties broken by `id` DESC. This partial expression index covers exactly that
-- expression, with the same `parent_thread_id IS NULL` condition that keeps
-- child threads (transagent bubbles, workflow sub-threads) off every list, so
-- the query reads the index backwards instead of sorting the whole table
-- before `LIMIT`. Sorting by any other expression, or without the condition,
-- misses this index.
--
-- Additive: no rows change, no rebuild.

CREATE INDEX idx_chat_thread_listed_at
  ON chat_thread(COALESCE(last_settled_at, created_at), id)
  WHERE parent_thread_id IS NULL;
