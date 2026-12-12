-- M44 („Kontrakt wycofania wartości”, `3f5ej79s`), M74 (`t6h0l0p3`), M05 (database-table
-- `chat-thread`) — the value `brief` is retired from the context-type registry; its
-- successor is `codebase_chat`. `context_type` has no CHECK (migration 042), so the
-- existing threads of the retired value do not go away by themselves: they move to
-- the successor here. A brief thread keeps its `brief_path`, which `codebase_chat`
-- carries optionally. No thread is left with a value outside the registry.

UPDATE chat_thread SET context_type = 'codebase_chat' WHERE context_type = 'brief';
