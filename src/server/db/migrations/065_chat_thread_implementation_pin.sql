-- 2.1.103 (M65 `aj9u2eyh`, database-table `chat-thread`) — chat_thread gains
-- `implementation_pin`: the pin of a brief-implementation role thread.
--
-- JSON `{ implementationPath, role, unitId?, portionId? }` — `implementationPath`
-- relative to the root of the `implementations` kind (2.1.107, M65 `u8q0d4zj`:
-- `<id>.json`), `role` ∈ planner | builder | verifier | reviewer.
-- Written once, when the implementation loop founds the thread, and never
-- changed. Invariant (kept by the application, no SQL CHECK — L1 convention):
-- context_type = 'brief_implementation' ⇔ implementation_pin IS NOT NULL.
-- No FK: the implementation file lives in the code repository.
--
-- ALTER TABLE ADD COLUMN, default NULL — every existing row is no role thread.

ALTER TABLE chat_thread ADD COLUMN implementation_pin TEXT;
