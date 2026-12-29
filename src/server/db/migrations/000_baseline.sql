-- 000_baseline.sql — the host schema, as of 0.2.2.
--
-- THE FRESH-INSTALL PATH. `runMigrations` executes this file, and ONLY this
-- file, when `schema_migrations` is empty; it then records every historical
-- version 000_init..049 as applied so the chain is never replayed. A database
-- that already has rows in `schema_migrations` skips this file entirely and
-- keeps replaying the chain — no installed database changes path.
--
-- Why the cut: while entity DDL lived in the chain, later host migrations
-- referenced entity tables, so the two could not be separated on a fresh
-- database. This baseline severs that dependency.
--
-- WHAT IS NOT HERE. No entity tables, and as of 0.2.11 no exceptions. Every
-- entity table is a GENERATED projection: the host derives it from the type's
-- logical `data.schema` when the ProjectContext is built, and regenerates rather
-- than migrates it. `database_table` was the last table created here -- it was
-- grandfathered because its type comes from an external plugin with no in-repo
-- module to own the DDL. That exception is what made `database-table` a
-- privileged type in the migration chain, so it goes: the plugin that
-- contributes the type also contributes the projection that creates its table.
--
-- Also absent: `schema_migrations` (the runner creates it) and
-- `plugin_schema_migrations` (created lazily by the plugin runner).
--
-- Also absent since 2.1.158: `agent_credential` (M05 agcrdtbl). It is the
-- transitional store of the project API key from before the key moved to the
-- workspace entry; only slot databases from before that move have it. A fresh
-- slot database never gets it: not from here, and not from the historical
-- `039_agent_credential.sql`, which the fresh path records as applied without
-- running. No migration drops it — the chain runs before the key-adoption step,
-- so a drop would destroy the key before it reaches the workspace.
--
-- Statements are plain CREATE TABLE, not IF NOT EXISTS, deliberately: if the
-- fresh-path detection is ever wrong this must fail loudly rather than bind
-- itself to a schema it did not create.
--
-- Keeping this honest is `tests/integration/db/baseline-identity.test.ts`,
-- which asserts that baseline + every core module migration produces the same
-- logical schema as the full historical chain. Edit the two together.

CREATE TABLE _init_marker (
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE chat_background_task (
  thread_id TEXT NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  task_type TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  output_file TEXT,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (thread_id, task_id)
);
CREATE TABLE chat_message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_name TEXT,
  tool_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  subagent_task_id TEXT,
  plan_mode INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'complete',
  usage_json TEXT,
  context_size INTEGER,
  origin TEXT NOT NULL DEFAULT 'human' -- 077: human | dispatch (M05), app-validated
);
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
CREATE TABLE chat_queued_message (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id        TEXT    NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,            -- monotonic per-thread order
  prompt           TEXT    NOT NULL,            -- markdown with serialized PageRefNode (same as POST /api/chat body)
  annotations_json TEXT,                        -- annotations snapshot at enqueue (shape: annotations field of POST /api/chat)
  current_page     TEXT,                        -- current page context at enqueue (path), NULL when absent
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  origin           TEXT    NOT NULL DEFAULT 'human' -- 077: human | dispatch (M05), app-validated
);
CREATE TABLE chat_subagent_task (
  thread_id TEXT NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  tool_use_id TEXT,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (thread_id, task_id)
);
CREATE TABLE chat_thread (
  id                               TEXT PRIMARY KEY NOT NULL,
  title                            TEXT,
  last_session_id                  TEXT,
  created_at                       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at                       TEXT NOT NULL DEFAULT (datetime('now')),
  current_todo_items               TEXT,
  plan_mode                        INTEGER NOT NULL DEFAULT 0,
  initial_system_prompt            TEXT,
  last_usage_json                  TEXT,
  plan_id                          INTEGER REFERENCES plan(id) ON DELETE SET NULL,
  last_seen_plan_version           INTEGER,
  last_context_size                INTEGER,
  context_type                     TEXT,                       -- 064: no default; 067: NULL iff thread_kind = 'workflow'
  brief_path                       TEXT,
  patch_path                       TEXT,
  initial_architecture_config_json TEXT,
  parent_thread_id                 TEXT REFERENCES chat_thread(id) ON DELETE CASCADE,
  spawned_by_tool_use_id           TEXT,
  plan_path                        TEXT,
  consultation                     INTEGER NOT NULL DEFAULT 0, -- 064: 1 = consultation thread (origin, set once)
  workflow_step_pin                TEXT,                       -- 066: workflow sub-thread step pin (M66), JSON, set once
  thread_kind                      TEXT NOT NULL DEFAULT 'agent', -- 067: agent | workflow (M05), set once, app-validated
  workflow_run_pin                 TEXT,                       -- 067: workflow thread run pin (M66), JSON, set once; NOT NULL iff workflow
  last_settled_at                  TEXT,                       -- 071: last settle (M05), ISO 8601 from the application clock; NULL = never settled
  delegated_by                     TEXT                        -- 076: delegation marker (M05), `<workspace>/<project>/<threadId>` of the caller, set once, no FK
);
CREATE TABLE chat_thread_read (
  thread_id    TEXT PRIMARY KEY NOT NULL REFERENCES chat_thread(id) ON DELETE CASCADE, -- 071: read state (M05), 1:1 with a top-level thread
  last_read_at TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE entity_tag (
  entity_type TEXT NOT NULL,
  entity_slug TEXT NOT NULL,                       -- polymorphic, NOT a FK (entity rename followed explicitly in services)
  tag_slug    TEXT NOT NULL REFERENCES tag(slug) ON DELETE CASCADE ON UPDATE CASCADE,
  UNIQUE(entity_type, entity_slug, tag_slug)
);
CREATE TABLE entity_version (
  entity_type TEXT NOT NULL,
  entity_slug TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  change_summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  release_id INTEGER NULL,
  serializer_version TEXT NULL,
  op TEXT NULL,
  PRIMARY KEY (entity_type, entity_slug, version)
);
CREATE TABLE file_version (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  path                TEXT NOT NULL,
  version             INTEGER NOT NULL,
  data                TEXT NOT NULL,
  serializer_version  TEXT NOT NULL,
  op                  TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete')),
  release_id          INTEGER NULL,
  changed_by          TEXT NOT NULL CHECK (changed_by IN ('user', 'agent', 'filesystem')),
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  rootId              TEXT NOT NULL DEFAULT 'pages',
  change_summary      TEXT NULL,
  operation_id        TEXT NULL,                    -- 061: one id per multi-file operation (rollback rows included); NULL = single-file write

  CONSTRAINT uq_file_version_path_root_version UNIQUE(path, rootId, version)
);
CREATE TABLE plan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  content TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE plan_version (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  action TEXT NOT NULL,
  action_params TEXT,
  change_summary TEXT,
  changed_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE section_entity_link (
  rootId TEXT NOT NULL DEFAULT 'pages',
  anchor TEXT NOT NULL REFERENCES section_index(anchor) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_slug TEXT NOT NULL,                       -- polymorphic, NOT a FK
  relation TEXT NOT NULL DEFAULT 'describes',
  UNIQUE(rootId, anchor, entity_type, entity_slug)
);
CREATE TABLE section_index (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rootId TEXT NOT NULL DEFAULT 'pages',
  anchor TEXT UNIQUE NOT NULL,
  page_path TEXT NOT NULL,
  -- 0.2.59 (052): the enclosing section's anchor, NULL at a page's root. The ONLY
  -- carrier of the parent-child relation in this flat table, and what
  -- `get_page_outline` builds its tree from. It replaced `heading_path`, which
  -- slash-joined the ancestor chain into one TEXT field -- a separator that was
  -- also a legal content character, so a heading containing `/` split in two.
  -- ON DELETE SET NULL: losing a parent promotes a section to a page-level root,
  -- which is both truthful and what the next reindex writes anyway.
  parent_anchor TEXT NULL REFERENCES section_index(anchor) ON DELETE SET NULL,
  -- 0.2.59: 1-6, and NOT derivable from depth in the outline tree -- Markdown
  -- allows level jumps (## -> ####), so depth != level and both are needed. That
  -- is also why there is no `depth` column: it falls out of `parent_anchor`.
  heading_level INTEGER NOT NULL,
  heading_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  -- 0.2.46 (051): the section AS AUTHORED -- no heading line, no anchor line, no
  -- normalization. Materialization, not emission: no generic operation hands it out.
  -- 2.0.0 (054): the OWN body only -- up to the next section of ANY level. The
  -- hash, `line_end` and `paragraph_count` describe the same own body.
  body TEXT NOT NULL,
  -- 2.0.0 (054): first line of the anchor block (heading line without an anchor).
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  -- 2.0.0 (054): end of the subtree -- the range of whole-section write actions.
  subtree_line_end INTEGER NOT NULL DEFAULT 0,
  paragraph_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE spec_release (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,                                              -- "v1.0.0", "pre-launch"
  description  TEXT NOT NULL CHECK (length(trim(description)) > 0),               -- decyzja 5
  created_by   TEXT NOT NULL,                                                     -- "user" | "agent"
  created_at   TEXT NOT NULL,                                                     -- 056: ISO 8601 UTC ms, no default
  slug         TEXT,
  roots        TEXT,
  accepted_shadow_id  TEXT,                                                       -- 058: NULL unless the release accepted a shadow
  accepted_shadow_sha TEXT                                                        -- 058: tip SHA of that shadow; NULL with the id
);
CREATE TABLE tag (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 080: start-queue payload (M66), natural PK run_id, no other index, no FK
CREATE TABLE workflow_run_queue_payload (
  run_id          TEXT    NOT NULL PRIMARY KEY,
  input           TEXT,
  settings        TEXT,
  draft           INTEGER NOT NULL DEFAULT 0,
  release_sha     TEXT,
  answer          TEXT,
  answered_by     TEXT,
  created_by      TEXT    NOT NULL,
  refusal_code    TEXT,
  refusal_message TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_cbt_thread ON chat_background_task(thread_id);
CREATE INDEX idx_cm_subagent_task ON chat_message(subagent_task_id);
CREATE INDEX idx_cm_streaming ON chat_message(status) WHERE status = 'streaming';
CREATE INDEX idx_cm_thread ON chat_message(thread_id);
CREATE INDEX idx_cm_tool ON chat_message(tool_id);
CREATE INDEX idx_chat_queued_message_thread_pos ON chat_queued_message (thread_id, position);
CREATE UNIQUE INDEX idx_chat_dispatch_event_thread_key ON chat_dispatch_event (thread_id, event_key);
CREATE INDEX idx_chat_dispatch_event_thread ON chat_dispatch_event (thread_id);
CREATE INDEX idx_cst_thread ON chat_subagent_task(thread_id);
CREATE INDEX idx_chat_thread_brief_path
  ON chat_thread(brief_path) WHERE brief_path IS NOT NULL;
-- 074/079: listing moment of a top-level agent thread (M05), the main list's ORDER BY.
CREATE INDEX idx_chat_thread_listed_at
  ON chat_thread(COALESCE(last_settled_at, created_at), id)
  WHERE parent_thread_id IS NULL AND thread_kind = 'agent';
CREATE INDEX idx_chat_thread_parent_thread_id
  ON chat_thread(parent_thread_id) WHERE parent_thread_id IS NOT NULL;
CREATE INDEX idx_chat_thread_patch_path
  ON chat_thread(patch_path) WHERE patch_path IS NOT NULL;
CREATE INDEX idx_chat_thread_plan ON chat_thread(plan_id);
CREATE INDEX idx_chat_thread_plan_path ON chat_thread(plan_path) WHERE plan_path IS NOT NULL;
CREATE UNIQUE INDEX idx_chat_thread_workflow_run_path
  ON chat_thread(json_extract(workflow_run_pin, '$.runPath'));
CREATE INDEX idx_entity_tag_entity   ON entity_tag(entity_type, entity_slug);
CREATE INDEX idx_entity_tag_tag_slug ON entity_tag(tag_slug);
CREATE INDEX idx_entity_version_release ON entity_version(release_id);
CREATE INDEX idx_ev_entity             ON entity_version(entity_type, entity_slug);
CREATE INDEX idx_file_version_path           ON file_version(path);
CREATE INDEX idx_file_version_release        ON file_version(release_id);
CREATE INDEX idx_file_version_root_release   ON file_version(rootId, release_id);
CREATE INDEX idx_file_version_operation_id   ON file_version(operation_id);
CREATE INDEX idx_pv_plan ON plan_version(plan_id);
CREATE UNIQUE INDEX uq_pv_plan_version ON plan_version(plan_id, version);
CREATE INDEX idx_sel_anchor ON section_entity_link(anchor);
CREATE INDEX idx_sel_entity ON section_entity_link(rootId, entity_type, entity_slug);
CREATE INDEX idx_si_root_page ON section_index(rootId, page_path);
CREATE INDEX idx_spec_release_created_at ON spec_release(created_at, id);
CREATE UNIQUE INDEX idx_spec_release_slug ON spec_release(slug);
