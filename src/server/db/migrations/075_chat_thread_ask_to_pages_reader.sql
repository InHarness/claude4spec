-- M05 („Migracja wycofanych wartości typu kontekstu”, `xk9dznb0`), database-table
-- `chat-thread` — the value `ask` is retired from the context-type registry without
-- an alias, and `pages_reader` (M02) is its successor (M44 `3f5ej79s`, „Kontrakt
-- wycofania wartości”). Every `ask` thread gets `pages_reader`; no other column of
-- the row changes. Runs once, in the host migration chain. Afterwards no thread
-- carries `ask`.

UPDATE chat_thread SET context_type = 'pages_reader' WHERE context_type = 'ask';
