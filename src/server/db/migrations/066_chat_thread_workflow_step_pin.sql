-- M66 (`666gobpq`, database-table `chat-thread`) — chat_thread gains
-- `workflow_step_pin`: the pin of a workflow sub-thread to a step of a run.
--
-- JSON `{ runPath, role, stepId?, partId? }` — `runPath` relative to the root
-- of the `workflow-runs` kind (`<id>.json`), `role` the role of the step.
-- Written once, when the workflow loop founds the sub-thread (through the
-- server function "open thread and run turn", M05 `nue74ncb`), and never
-- changed. No invariant with the context type: the pin is shared by every
-- value. No index. No FK: the run file lives in the commit repository.
--
-- ALTER TABLE ADD COLUMN, default NULL — every existing row is no workflow sub-thread.

ALTER TABLE chat_thread ADD COLUMN workflow_step_pin TEXT;
