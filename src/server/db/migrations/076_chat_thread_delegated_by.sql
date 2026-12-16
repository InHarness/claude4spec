-- M05 („Znacznik zlecenia”, `oxnbtn9p`; „Migracja dawnych zleceń na znacznik
-- zlecenia”, `woc2expg`), database-table `chat-thread`.
--
-- `delegated_by TEXT NULL` carries the marker of every delegated thread: the
-- `<workspace>/<project>/<threadId>` of the calling thread, in this or another
-- project of the workspace. Written once, at founding, only by the server
-- function "open thread and run turn"; never changed. No FK (it may address a
-- thread in another project's database, so a dangling marker is allowed), no
-- index (no listing query filters on it). Added without a rebuild.
--
-- The data step of this version (`code-migrations.ts`) moves the old delegations
-- — rows with a non-empty `spawned_by_tool_use_id`, children of an `agent`
-- thread — onto the marker: it needs the workspace and the project the database
-- belongs to, which SQL does not know.

ALTER TABLE chat_thread ADD COLUMN delegated_by TEXT;
