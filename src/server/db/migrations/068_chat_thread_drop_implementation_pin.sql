-- 2.1.115 (M65, database-table `chat-thread`) — chat_thread loses
-- `implementation_pin`, the pin of the module's own brief-implementation role
-- thread (added by 065).
--
-- The brief implementation is a run of the workflow `brief-implementation` in
-- the M66 engine: its role threads are workflow sub-threads pinned by
-- `workflow_step_pin`, so nothing writes or reads `implementation_pin` any more.
-- The column has no index, no FK and no CHECK, so a plain DROP COLUMN removes
-- it; the values of existing rows go with it.

ALTER TABLE chat_thread DROP COLUMN implementation_pin;
