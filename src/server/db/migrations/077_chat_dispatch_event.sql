-- M05 („Pochodzenie wiadomości i dziennik doręczeń”, `h7z5ejrq`), database-tables
-- `chat-message`, `chat-queued-message`, `chat-dispatch-event`.
--
-- `origin` tells a dispatch message (`dispatch`, M05 `ibcgjj8y`) from a message of
-- a person or a caller's prompt (`human`) — on a `user` row of `chat_message` and
-- on a queue entry of `chat_queued_message`. Rows of other roles always carry
-- `human`. Enum validated in the application, no SQL CHECK. Existing rows take
-- the default. Added without a rebuild.
--
-- `chat_dispatch_event` is the delivery journal: one row per event delivered or
-- held in a thread. UNIQUE (thread_id, event_key) refuses a repeated event in the
-- same transaction that writes the message row; the separate index on
-- `thread_id` serves the FK. Surrogate PK by the layer's rule.

ALTER TABLE chat_message ADD COLUMN origin TEXT NOT NULL DEFAULT 'human';
ALTER TABLE chat_queued_message ADD COLUMN origin TEXT NOT NULL DEFAULT 'human';

CREATE TABLE chat_dispatch_event (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id         TEXT    NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  event_key         TEXT    NOT NULL,
  source_kind       TEXT    NOT NULL,
  source_project_id TEXT    NOT NULL,
  source_run_id     TEXT    NOT NULL,
  payload_json      TEXT    NOT NULL,
  delivery          TEXT    NOT NULL,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  delivered_at      TEXT
);
CREATE UNIQUE INDEX idx_chat_dispatch_event_thread_key ON chat_dispatch_event (thread_id, event_key);
CREATE INDEX idx_chat_dispatch_event_thread ON chat_dispatch_event (thread_id);
