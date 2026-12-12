-- M05 („Migracja wycofanych wartości typu kontekstu”, `xk9dznb0`), database-table
-- `chat-thread` — `code_reader` is from now on the value of workflow nodes only. A
-- `code_reader` thread WITHOUT a node pin (`workflow_step_pin IS NULL`) was a code
-- conversation or a consultation, and those moved to `codebase_chat`. A
-- `code_reader` thread WITH a node pin is a workflow sub-thread and stays.
-- Runs once, in the host migration chain; no other column of the row changes.
-- (The `brief` → `codebase_chat` step of the same section is migration 072.)

UPDATE chat_thread SET context_type = 'codebase_chat'
 WHERE context_type = 'code_reader' AND workflow_step_pin IS NULL;
