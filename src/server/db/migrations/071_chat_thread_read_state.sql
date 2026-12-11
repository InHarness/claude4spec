-- M05 („Stan wątku na liście”, database-tables `chat-thread`, `chat-thread-read`)
-- — read state of a thread on the list.
--
-- `chat_thread.last_settled_at`: the moment (ISO 8601, application clock) the
-- thread last settled — the end of its active-turns registry entry, an agent
-- question written, or a workflow run leaving `running`. NULL = never settled,
-- never unread. Additive, default NULL, no index.
--
-- `chat_thread_read`: one row per top-level thread, 1:1 with `chat_thread`.
-- Reading a thread upserts it here instead of touching `chat_thread`, so a read
-- never bumps the thread's `updated_at` nor moves it on the list. The row goes
-- away only by the cascade from its thread (M05 L1, „Retencja”).
--
-- Numbered 071, not 070 as the brief 2.1.143 → 2.1.145 names it: 070 is
-- already `070_drop_remote_session` (2.1.142).

ALTER TABLE chat_thread ADD COLUMN last_settled_at TEXT;

CREATE TABLE chat_thread_read (
  thread_id    TEXT PRIMARY KEY NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  last_read_at TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
