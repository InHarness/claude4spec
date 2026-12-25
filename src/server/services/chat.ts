import type Database from 'better-sqlite3';
import type { ThreadPromptConfig } from './session-config.js';
import { nanoid } from 'nanoid';
import { isChatRole, THREAD_KINDS, type ThreadKind } from '../../shared/entities.js';
import type {
  ArtifactThreadListItem,
  ChatBackgroundTask,
  ChatContextType,
  ChatMessage,
  ChatMessageOrigin,
  ChatMessageStatus,
  ChatPlanPosture,
  ChatRole,
  ChatSubagentTask,
  ChatThread,
  ChatThreadMeta,
  QueuedMessage,
  ThreadReadState,
  SubagentTaskStatus,
  TodoItem,
  TransagentChildRef,
  UsageStats,
} from '../../shared/entities.js';
import { DomainError } from './tags.js';
import { renderDispatchPayload } from './dispatch-message.js';
import { toIsoMs } from '../serialization/system-fields.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../shared/implementations.js';
import type { WorkflowRunPin, WorkflowStepPin } from '../../shared/workflow-runs.js';
import type { ThreadChange } from '../../shared/types.js';
import {
  rowOfValue,
  assertPlanModeAvailable,
  PLAN_MODE_UNAVAILABLE,
  defaultContextType,
  planPostureOf,
} from './context-types/registry.js';

/** M74 (`t6h0l0p3`): the only context type whose threads may carry `brief_path` (M21 invariant L2). */
export const CODEBASE_CHAT_CONTEXT_TYPE = 'codebase_chat';

interface ChatThreadRow {
  id: string;
  title: string | null;
  last_session_id: string | null;
  initial_system_prompt: string | null;
  initial_architecture_config_json: string | null;
  current_todo_items: string | null;
  plan_mode: number;
  last_usage_json: string | null;
  last_context_size: number | null;
  /** 0.1.127: N:1 attach — path relative to the `plans` root, no FK. */
  plan_path: string | null;
  has_system_prompt: number;
  /** M05 (`2wvhusb1`): NULL if and only if `thread_kind = 'workflow'`. */
  context_type: string | null;
  /** M05 (`2wvhusb1`): `agent` | `workflow`; the column defaults to `agent`. */
  thread_kind: string | null;
  brief_path: string | null;
  patch_path: string | null;
  parent_thread_id: string | null;
  spawned_by_tool_use_id: string | null;
  /** M05 (`oxnbtn9p`): the delegation marker, `<workspace>/<project>/<threadId>`; no FK. */
  delegated_by: string | null;
  created_at: string;
  updated_at: string;
}

interface ChatMessageRow {
  id: number;
  thread_id: string;
  role: string;
  content: string;
  tool_name: string | null;
  tool_id: string | null;
  subagent_task_id: string | null;
  plan_mode: number;
  status: string;
  usage_json: string | null;
  context_size: number | null;
  created_at: string;
  /** M05 (`h7z5ejrq`): `human` | `dispatch`; the column defaults to `human`. */
  origin: string | null;
}

interface ChatSubagentTaskRow {
  thread_id: string;
  task_id: string;
  tool_use_id: string | null;
  description: string;
  status: string;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

interface ChatBackgroundTaskRow {
  thread_id: string;
  task_id: string;
  task_type: string;
  description: string;
  status: string;
  output_file: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

interface ChatQueuedMessageRow {
  id: number;
  thread_id: string;
  position: number;
  prompt: string;
  annotations_json: string | null;
  current_page: string | null;
  created_at: string;
  /** M05 (`h7z5ejrq`): `human` | `dispatch`; the column defaults to `human`. */
  origin: string | null;
}

/** A drained queue row — carries the full enqueue context for dispatch. */
export interface QueuedMessageRecord {
  id: string;
  prompt: string;
  annotationsJson: string | null;
  currentPage: string | null;
  createdAt: string;
  /** M05 (`h7z5ejrq`): `dispatch` for a dispatch message, else `human`. */
  origin: ChatMessageOrigin;
}

/** M05 (`h7z5ejrq`, database-table `chat-dispatch-event`): `source_kind`, validated in the application. */
export const DISPATCH_SOURCE_KINDS = ['local-run', 'remote-run'] as const;
export type DispatchSourceKind = (typeof DISPATCH_SOURCE_KINDS)[number];

/** M05 (`h7z5ejrq`): `chat_dispatch_event.delivery` — how the message entered the thread. */
export type DispatchDelivery = 'turn' | 'queued' | 'held';

/** One row of the delivery journal, as the delivery writes it. */
export interface DispatchJournalEntry {
  /** The caller's event key — an opaque string, unique within the thread. */
  eventKey: string;
  sourceKind: DispatchSourceKind;
  sourceProjectId: string;
  sourceRunId: string;
  /** JSON of the content fields of the dispatch message at delivery. */
  payloadJson: string;
}

function originOf(raw: string | null | undefined): ChatMessageOrigin {
  return raw === 'dispatch' ? 'dispatch' : 'human';
}

/** Hard cap on pending queued messages per thread (→ 400 QUEUE_FULL). */
export const QUEUE_LIMIT = 20;

/**
 * `chat_thread` columns an artifact kind may bind its threads to — the
 * whitelist {@link ChatService.listThreadsByArtifact} validates against before
 * interpolating one into SQL. Mirrors the `chat_thread` column of every subject
 * with `artifact: yes` (`chat-artifacts.ts`); a new artifact subject means
 * adding its column here too.
 */
export const ARTIFACT_THREAD_COLUMNS = ['brief_path', 'patch_path', 'plan_path'] as const;

export type ArtifactThreadColumn = (typeof ARTIFACT_THREAD_COLUMNS)[number];

/**
 * Column list for thread *list* projections (ChatThreadMeta). Deliberately omits
 * the potentially-large `initial_system_prompt` blob (up to ~85 KB/row, ~10 MB
 * across this DB) — a list only needs the boolean `has_system_prompt`; the full
 * prompt is fetched on demand elsewhere. Mirrors exactly the fields
 * `hydrateThread()` reads, so the `as ChatThreadRow` cast stays sound.
 */
/**
 * M05 (`vxt6l2bs`, "Wątki-dzieci poza listami"): the ONE home of the condition
 * that keeps child threads of both kinds — a transagent banka and a workflow
 * sub-thread — off every list and counter of threads. A workflow thread is
 * top-level (`parent_thread_id` is NULL by its kind invariant), so it passes
 * here; the main list (a) additionally keeps only `thread_kind = 'agent'`,
 * because it carries conversations only ({@link ChatService.listThreads}). Every query that lists or
 * counts threads — (a) `GET /api/threads`, (b) a brief's "Threads" panel,
 * (c) a brief's `threadCount`, (d) "last thread of a plan", (e) a patch's
 * threads, and any added later — filters through this helper rather than
 * repeating the condition, so the call-sites cannot drift apart.
 *
 * @param alias the table alias of `chat_thread` in the query, if any.
 */
export function topLevelThreads(alias?: string): string {
  return `${alias ? `${alias}.` : ''}parent_thread_id IS NULL`;
}

/**
 * An instant in the format SQLite's `datetime('now')` writes (`YYYY-MM-DD
 * HH:MM:SS`, UTC) — the format of every `chat_thread.updated_at`, so a write
 * stamped from the application clock sorts among the others.
 */
function sqliteDateTime(at: Date): string {
  return at.toISOString().slice(0, 19).replace('T', ' ');
}

const THREAD_META_COLUMNS = `t.id, t.title, t.last_session_id,
        t.initial_architecture_config_json, t.current_todo_items, t.plan_mode,
        t.last_usage_json, t.last_context_size, t.plan_path,
        t.context_type, t.thread_kind, t.brief_path, t.patch_path, t.parent_thread_id,
        t.spawned_by_tool_use_id, t.delegated_by, t.created_at, t.updated_at,
        (t.initial_system_prompt IS NOT NULL) AS has_system_prompt`;

export class ChatService {
  /**
   * @param isThreadLive predykat „ta tura wciaz zyje" — w produkcji
   *   `(id) => activeAdapters.has(id)` z `ProjectContext`. Service nie ma (i nie powinien
   *   miec) dostepu do rejestru adapterow, wiec dostaje go wstrzyknietego; `hydrateThread()`
   *   wypelnia nim `ChatThread.isLive`, przez co pole trafia zarowno do `GET /api/threads/:id`,
   *   jak i do listy `GET /api/threads` (`ChatThreadMeta extends ChatThread`).
   *   Domyslne `false` jest tez poprawna odpowiedzia po restarcie procesu.
   * @param isThreadAwaitingInput M05 (`jipknzy0`): predykat „w watku czeka pytanie
   *   agenta" — w produkcji odczyt `pendingInputs` wobec `requestId` wpisu watku w
   *   `activeAdapters` (`ProjectContext`), wstrzykniety jak `isThreadLive`. Wypelnia
   *   `ChatThreadMeta.awaitingInput` wiersza listy. Domyslne `false` po restarcie.
   * @param now M05 (`7jn1p21d`): zegar aplikacji. `last_settled_at` i `last_read_at`
   *   zapisuje ten sam zegar w tym samym formacie ISO (`toISOString()`), wiec
   *   regula nieprzeczytania porownuje je jako napisy. Wstrzykiwany dla testow.
   */
  constructor(
    private db: Database.Database,
    private isThreadLive: (threadId: string) => boolean = () => false,
    private isThreadAwaitingInput: (threadId: string) => boolean = () => false,
    private now: () => Date = () => new Date(),
  ) {}

  /**
   * M05 (`h0bp59vl`), M49 (`7xmafzkd`): the announcer of `thread:changed` —
   * in production `ProjectContext` wires it to the project room's emitter. The
   * service announces the changes it writes itself: `created` (every founder of
   * a top-level thread goes through {@link createThread} — `POST /api/threads`,
   * a consultation, a terminal thread, an artifact thread, a workflow thread),
   * `updated` (title, plan mode, attached plan, a new message) and `deleted`.
   * A child thread (`parent_thread_id IS NOT NULL`) never announces.
   * Absent (test rigs) ⇒ nothing is announced.
   */
  private threadAnnouncer: ((threadId: string, change: ThreadChange) => void) | null = null;

  setThreadAnnouncer(announce: ((threadId: string, change: ThreadChange) => void) | null): void {
    this.threadAnnouncer = announce;
  }

  /**
   * M05 (`zyaxeyh8`): the attention rule's grace scheduler — in production
   * `ProjectContext` wires it to its `ThreadAttention`. Called on every settle
   * of a top-level thread ({@link markThreadSettled}, hence also
   * {@link settleTurn}). Absent (test rigs) ⇒ nothing is scheduled.
   */
  private settleScheduler: ((threadId: string) => void) | null = null;

  setSettleScheduler(schedule: ((threadId: string) => void) | null): void {
    this.settleScheduler = schedule;
  }

  /** Whether `threadId` names an existing top-level thread. */
  private isTopLevelThread(threadId: string): boolean {
    const row = this.db
      .prepare(`SELECT parent_thread_id FROM chat_thread WHERE id = ?`)
      .get(threadId) as { parent_thread_id: string | null } | undefined;
    return !!row && row.parent_thread_id === null;
  }

  /** Announce `change` of a top-level thread; a child thread or no announcer is a no-op. */
  private announceThread(threadId: string, change: ThreadChange, topLevel?: boolean): void {
    const announce = this.threadAnnouncer;
    if (!announce) return;
    if (!(topLevel ?? this.isTopLevelThread(threadId))) return;
    announce(threadId, change);
  }

  createThread(
    title: string | null = null,
    opts: {
      /**
       * M05 (`2wvhusb1`, `chat_thread.thread_kind`): the kind of the thread,
       * written once, here, and never changed. Absent ⇒ `agent`. A `workflow`
       * thread (the progress thread of a run) carries a `workflowRunPin` and no
       * context type, parent, artifact path, plan mode or other pin — see
       * {@link assertThreadKindInvariants}.
       */
      threadKind?: ThreadKind;
      /**
       * M66 (`666gobpq`, `chat_thread.workflow_run_pin`): the pin of a workflow
       * thread to its run. Invariant: a pin ⇔ `threadKind = 'workflow'`.
       * Absent ⇒ NULL.
       */
      workflowRunPin?: WorkflowRunPin | null;
      /**
       * Absent on an `agent` thread ⇒ the registry's `Wejście: domyślny` value;
       * a `workflow` thread has none (NULL), and passing one is refused.
       */
      contextType?: ChatContextType | null;
      briefPath?: string | null;
      patchPath?: string | null;
      /**
       * 0.1.69 Transagents: set to mark this thread as a hidden child. M05
       * (`2wvhusb1`): together with exactly one marker — `spawnedByToolUseId`
       * (a banka, child of an `agent` thread) or `workflowStepPin` (a workflow
       * sub-thread, child of a `workflow` thread).
       */
      parentThreadId?: string | null;
      spawnedByToolUseId?: string | null;
      /**
       * M05 (`nue74ncb`, `oxnbtn9p`, `chat_thread.delegated_by`): the delegation
       * marker — `<workspace>/<project>/<threadId>` of the calling thread, in this
       * or another project. The founded row is a delegated thread: top-level,
       * `agent`, no consultation, no step pin. Written once, here, and never
       * changed; reached only through the server function "open thread and run
       * turn" — no route passes it. Absent ⇒ NULL.
       */
      delegatedBy?: string | null;
      /**
       * 0.2.30: plan-mode posture, written AT INSERT (never inherited from a
       * parent thread) — `runTransagent({ planMode })` reaches the column
       * through here. Absent ⇒ false, exactly like a hand-created thread.
       */
      planMode?: boolean;
      /**
       * M46 (brief 0-2-89-to-next): the plan this thread is attached to, bound
       * AT INSERT.
       * `runTransagent({ contextType: 'chat', payload: { planPath } })` reaches
       * the column through here, and it is bound here rather than by a
       * follow-up {@link attachPlanToThread} so the child turn can never observe
       * the intermediate state of a thread that has no plan yet. The caller
       * validates the path first — this method writes what it is given.
       *
       * Absent ⇒ NULL, i.e. an unattached thread that creates its own plan on
       * the first `update_plan` (which is what still calls
       * {@link attachPlanToThread}).
       */
      planPath?: string | null;
      /**
       * 2.1.88 (M05 `6vum1iqz`, `chat_thread.consultation`): found a consultation
       * thread — another project's request through `POST /api/threads` with
       * `entry: "consultation"`. Written once, here, and never changed: every turn
       * of the row is a peer turn. Absent ⇒ false.
       */
      consultation?: boolean;
      /**
       * M66 (`666gobpq`, `chat_thread.workflow_step_pin`): the pin of a workflow
       * sub-thread to a node instance of a run (`{ runPath, node, path }`, all
       * three non-empty), written once, here, by the workflow loop
       * (through the server function "open thread and run turn", M05
       * `nue74ncb`), and never changed. No invariant with the context type.
       * Absent ⇒ NULL.
       */
      workflowStepPin?: WorkflowStepPin | null;
    } = {},
  ): ChatThread {
    const id = nanoid(12);
    const threadKind: ThreadKind = opts.threadKind ?? 'agent';
    if (!(THREAD_KINDS as readonly string[]).includes(threadKind)) {
      throw new DomainError('VALIDATION', `thread_kind must be one of ${THREAD_KINDS.join(' | ')}`);
    }
    // 2.1.88 (M44 `zvy49ysg`, M21 `gll5xhtr`): the column has no default — an
    // `agent` thread opened without a type gets the registry's `Wejście: domyślny`
    // value. M05 (`2wvhusb1`): a `workflow` thread has no type at all (NULL).
    const contextType: ChatContextType | null =
      threadKind === 'workflow' ? (opts.contextType ?? null) : (opts.contextType ?? defaultContextType());
    const briefPath = opts.briefPath ?? null;
    const patchPath = opts.patchPath ?? null;
    const parentThreadId = opts.parentThreadId ?? null;
    const spawnedByToolUseId = opts.spawnedByToolUseId ?? null;
    const delegatedBy = opts.delegatedBy ?? null;
    const planMode = opts.planMode ?? false;
    const planPath = opts.planPath ?? null;
    const consultation = opts.consultation === true;
    const workflowStepPin = opts.workflowStepPin ?? null;
    const workflowRunPin = opts.workflowRunPin ?? null;
    // M05 (`2wvhusb1`): the kind invariants and the child marker rule, checked
    // against the parent's kind — refused before the INSERT, so no row is left behind.
    assertThreadKindInvariants(
      {
        threadKind,
        contextType,
        briefPath,
        patchPath,
        planPath,
        planMode,
        consultation,
        parentThreadId,
        spawnedByToolUseId,
        delegatedBy,
        workflowStepPin,
        workflowRunPin,
      },
      parentThreadId !== null ? this.getThreadKind(parentThreadId) : null,
    );
    if (workflowRunPin) assertWorkflowRunPin(workflowRunPin);
    // 2.1.89 (M05 `yazwev1g`): a value with posture `niedostępna` is never founded
    // with plan mode on — refused before the INSERT, so no row is left behind.
    if (contextType !== null) assertPlanModeAvailable(contextType, planMode);
    // 2.1.151 (M74 `t6h0l0p3`): the retired value `brief` required brief_path; its
    // successor `codebase_chat` carries `brief_path` OPTIONALLY (`Wątek: opcjonalny`).
    // Invariant L2 (M21 `gll5xhtr`): a set brief_path ⇒ context_type='codebase_chat'.
    if (briefPath && contextType !== CODEBASE_CHAT_CONTEXT_TYPE) {
      throw new DomainError('VALIDATION', `brief_path is set only on a context_type='${CODEBASE_CHAT_CONTEXT_TYPE}' thread`);
    }
    // M23: context_type='patch' ⇒ patch_path IS NOT NULL.
    if (contextType === 'patch' && !patchPath) {
      throw new DomainError('VALIDATION', "context_type='patch' requires patch_path");
    }
    // 2.1.115 (M65 `pj3hrslu`, `u8q0d4zj`): a `brief_implementation` thread is a role
    // sub-thread of a workflow run, pinned by the engine's workflow_step_pin — the module
    // has no pin of its own (`chat_thread.implementation_pin` is dropped, migration 068).
    if ((contextType as string) === BRIEF_IMPLEMENTATION_CONTEXT_TYPE && workflowStepPin === null) {
      throw new DomainError(
        'VALIDATION',
        `context_type='${BRIEF_IMPLEMENTATION_CONTEXT_TYPE}' requires workflow_step_pin — it is founded only as a role sub-thread of a workflow run`,
      );
    }
    if (workflowStepPin) assertWorkflowStepPin(workflowStepPin);
    this.db
      .prepare(
        `INSERT INTO chat_thread (id, title, thread_kind, context_type, brief_path, patch_path, parent_thread_id, spawned_by_tool_use_id, delegated_by, plan_mode, plan_path, consultation, workflow_step_pin, workflow_run_pin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        threadKind,
        contextType,
        briefPath,
        patchPath,
        parentThreadId,
        spawnedByToolUseId,
        delegatedBy,
        planMode ? 1 : 0,
        planPath,
        consultation ? 1 : 0,
        workflowStepPin ? serializeWorkflowStepPin(workflowStepPin) : null,
        workflowRunPin ? serializeWorkflowRunPin(workflowRunPin) : null,
      );
    const created = this.getThreadRow(id);
    this.announceThread(id, 'created', parentThreadId === null);
    return created;
  }

  /**
   * 0.1.139: the ONE home for "list the chat threads referencing this artifact",
   * for every subject with `artifact: yes` (`chat-artifacts.ts`) — it replaced the three near-identical
   * `listThreadsForBrief`/`listThreadsForPatch`/`listThreadsForPlan` queries.
   * Callers pass the subject's `chat_thread` column (`chatArtifact(kind).threadColumn`), so widening `ArtifactKind`
   * needs no change here.
   *
   * Two binding contracts (see brief 0-1-138-to-0-1-139), both load-bearing on a
   * real database (~500 threads / ~37k messages):
   *  - `messageCount` comes from the correlated subquery covered by
   *    `idx_cm_thread`, NEVER a `LEFT JOIN chat_message … GROUP BY t.id`
   *    (GROUP-BY-then-LIMIT measured ~2 s per fetch vs ~10 ms here).
   *  - the projection never selects `initial_system_prompt` (a blob up to
   *    ~85 KB/row) — only the boolean `has_system_prompt` derived from it.
   *    That's why this builds its own column list instead of reusing
   *    {@link THREAD_META_COLUMNS}: the result is the wire DTO, not a
   *    `ChatThread`.
   *
   * `id` breaks ties in the sort: `updated_at` is written by `datetime('now')`
   * at whole-second granularity, so threads attached in one burst share a
   * timestamp. Without a tiebreaker SQLite may order a tied group differently
   * between two `LIMIT/OFFSET` statements, and a paging caller would then see
   * one thread twice and another never — plus `isLast` would point at an
   * arbitrary member of the newest tie group.
   *
   * Filters on the reference column alone. The brief/patch queries this
   * replaced also pinned `context_type`, which was redundant: `createThread`
   * enforces `'patch' ⇒ patch_path` (M23), and a brief's threads are
   * `codebase_chat` threads carrying `brief_path` (2.1.151, M74), so those sets are homogeneous anyway — while a plan's
   * threads are deliberately heterogeneous (`binding.mode: 'attach'`, any
   * thread kind can carry a `plan_path`), which is why the DTO carries
   * `contextType`/`planMode` per row.
   *
   * 2.1.193 (M36 endpoint `get-api-artifacts-kind-path-threads`, M05
   * `vxt6l2bs`): workflow sub-threads stay off the list; a delegated thread
   * pinned to the artifact (`delegated_by` set, no parent) is top-level and
   * stands on it like any conversation.
   */
  listThreadsByArtifact(opts: {
    threadColumn: ArtifactThreadColumn;
    path: string;
    limit?: number;
    offset?: number;
  }): ArtifactThreadListItem[] {
    const { threadColumn, path, limit = 20, offset = 0 } = opts;
    // `threadColumn` is the one fragment interpolated into SQL rather than
    // bound — so it must come from the whitelist, never straight off a request.
    if (!(ARTIFACT_THREAD_COLUMNS as readonly string[]).includes(threadColumn)) {
      throw new DomainError('VALIDATION', `unsupported artifact thread column '${threadColumn}'`);
    }
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.context_type, t.plan_mode, t.updated_at,
                (t.initial_system_prompt IS NOT NULL) AS has_system_prompt,
                (SELECT COUNT(*) FROM chat_message m WHERE m.thread_id = t.id) AS message_count
           FROM chat_thread t
          WHERE t.${threadColumn} = ? AND ${topLevelThreads('t')}
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(path, limit, offset) as Array<{
      id: string;
      title: string | null;
      context_type: string;
      plan_mode: number;
      updated_at: string;
      has_system_prompt: number;
      message_count: number;
    }>;
    return rows.map((r, i) => ({
      id: r.id,
      title: r.title,
      contextType: r.context_type,
      planMode: r.plan_mode === 1,
      messageCount: r.message_count,
      hasSystemPrompt: r.has_system_prompt === 1,
      updatedAt: r.updated_at,
      // Rows are `updated_at DESC`, so row 0 of the FIRST page is the freshest
      // thread — the "open last thread" shortcut. On any later page no row is.
      isLast: offset === 0 && i === 0,
    }));
  }

  /** M23: count threads for a patch (cheap version for list UI). */
  threadCountForPatch(patchPath: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM chat_thread WHERE patch_path = ? AND context_type = 'patch' AND ${topLevelThreads()}`,
      )
      .get(patchPath) as { n: number };
    return row.n;
  }

  /**
   * 0.1.69 B4 / 2.1.151 (M05 `vxt6l2bs`, ac `threadcount-per-brief-i-panel-threads`):
   * count the top-level threads with this brief pinned — `brief_path = :path AND
   * parent_thread_id IS NULL`, the same set the brief's "Threads" panel lists
   * ({@link listThreadsByArtifact}), with no `context_type` filter.
   */
  threadCountForBrief(briefPath: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM chat_thread WHERE brief_path = ? AND ${topLevelThreads()}`,
      )
      .get(briefPath) as { n: number };
    return row.n;
  }

  /**
   * 2.1.151 (M21 `gll5xhtr`, ac `watek-z-brief-path-not-null-ale-conte`): the repair
   * behind the "Malformed thread context" banner — a thread whose `brief_path` is
   * set while its `context_type` is not `codebase_chat` (manual DB edit) breaks the
   * L2 invariant; clearing `brief_path` restores it. Touches no other column.
   */
  clearBriefPath(threadId: string): void {
    const info = this.db
      .prepare(`UPDATE chat_thread SET brief_path = NULL, updated_at = datetime('now') WHERE id = ?`)
      .run(threadId);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
    this.announceThread(threadId, 'updated');
  }

  /**
   * 2.1.151 (M21 `m21srvct` `attachNewBrief`, `47opytlw`) — pins a freshly founded
   * brief to the CURRENT thread: the founding write of a brief in a `codebase_chat`
   * thread without one. No new thread is created. The update is conditional on the
   * L2 invariant (`context_type='codebase_chat'`) and on the thread having no brief
   * yet, so a pinned brief is never re-pointed by this path.
   */
  attachBriefToThread(threadId: string, briefPath: string): void {
    const info = this.db
      .prepare(
        `UPDATE chat_thread SET brief_path = ?, updated_at = datetime('now')
          WHERE id = ? AND context_type = ? AND brief_path IS NULL`,
      )
      .run(briefPath, threadId, CODEBASE_CHAT_CONTEXT_TYPE);
    if (info.changes === 0) {
      throw new DomainError(
        'VALIDATION',
        `thread '${threadId}' is not a codebase_chat thread without a brief`,
      );
    }
    this.announceThread(threadId, 'updated');
  }

  /**
   * Whether {@link attachBriefToThread} would pin a brief to this thread — read
   * BEFORE the brief file is written, so a refusal leaves neither a file nor a pin.
   */
  canAttachBrief(threadId: string): boolean {
    const row = this.db
      .prepare(`SELECT context_type, brief_path FROM chat_thread WHERE id = ?`)
      .get(threadId) as { context_type: string; brief_path: string | null } | undefined;
    return row !== undefined && row.context_type === CODEBASE_CHAT_CONTEXT_TYPE && row.brief_path === null;
  }

  /**
   * 0.1.127 M10: plan attach is N:1/optional and NOT tied to a `context_type`
   * (unlike brief/patch's `anchor` mode) — any thread kind can carry a
   * `plan_path`. `attachPlanToThread`/`threadCountForPlan`/
   * `findLastThreadIdForPlan` mirror the brief/patch path-keyed lookups above,
   * minus the `context_type` filter. (Listing itself moved to
   * {@link listThreadsByArtifact} in 0.1.139.)
   */
  attachPlanToThread(threadId: string, planPath: string): void {
    const info = this.db
      .prepare(`UPDATE chat_thread SET plan_path = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(planPath, threadId);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
    this.announceThread(threadId, 'updated');
  }

  threadCountForPlan(planPath: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM chat_thread WHERE plan_path = ? AND ${topLevelThreads()}`,
      )
      .get(planPath) as { n: number };
    return row.n;
  }

  /**
   * `GET /api/plans/:planId/last-thread` and `PlanListItem.lastThreadId` — call-site
   * (d) of M05 `vxt6l2bs`: a banka of the plan and a workflow sub-thread executing
   * it carry `plan_path` too, but neither is "the last thread of the plan".
   */
  findLastThreadIdForPlan(planPath: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM chat_thread
          WHERE plan_path = ? AND ${topLevelThreads()}
          ORDER BY updated_at DESC
          LIMIT 1`,
      )
      .get(planPath) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * Oldest attached thread — a stable reference point, unlike
   * {@link findLastThreadIdForPlan} (most-recently-updated, used for
   * `PlanListItem.lastThreadId`). Anchor-chip resolution (`getByAnchor`) uses
   * this one: a heading anchor should always resolve back to the thread the
   * plan was originally drafted in, not whichever thread most recently
   * touched it (which would make the same anchor link resolve to a different
   * thread over time as other threads keep editing the plan).
   */
  findOldestThreadIdForPlan(planPath: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM chat_thread
          WHERE plan_path = ? AND ${topLevelThreads()}
          ORDER BY created_at ASC
          LIMIT 1`,
      )
      .get(planPath) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * 2.1.88 (`chat_thread.consultation`): the thread's origin — `true` for a
   * consultation thread, founded on another project's request. The column is
   * set once at creation (`createThread({ consultation: true })`, reached only
   * by `POST /api/threads` with `entry: "consultation"`) and never changes.
   * A turn of such a thread is a peer turn: no background tasks, and the
   * consultation answer processing (M05 `za3t91al`, `057mv7pz`).
   * Unknown thread → `false`.
   */
  isConsultationThread(threadId: string): boolean {
    const row = this.db
      .prepare(`SELECT consultation FROM chat_thread WHERE id = ?`)
      .get(threadId) as { consultation: number } | undefined;
    return row?.consultation === 1;
  }

  /**
   * M66 (`666gobpq`, `chat_thread.workflow_step_pin`): the node instance pin of
   * a workflow sub-thread — `null` for every other thread, for an unknown id and
   * for a value the column cannot be read back as a pin from. The column has no
   * writer besides {@link createThread}: it is immutable once written.
   */
  getWorkflowStepPin(threadId: string): WorkflowStepPin | null {
    const row = this.db
      .prepare(`SELECT workflow_step_pin FROM chat_thread WHERE id = ?`)
      .get(threadId) as { workflow_step_pin: string | null } | undefined;
    return parseWorkflowStepPin(row?.workflow_step_pin ?? null);
  }

  /**
   * M05 (`2wvhusb1`, `chat_thread.thread_kind`): the kind of a thread — `null`
   * for an unknown id. A value outside {@link THREAD_KINDS} (the column has no
   * CHECK) reads as `agent`, the column's default.
   */
  getThreadKind(threadId: string): ThreadKind | null {
    const row = this.db
      .prepare(`SELECT thread_kind FROM chat_thread WHERE id = ?`)
      .get(threadId) as { thread_kind: string | null } | undefined;
    if (!row) return null;
    return row.thread_kind === 'workflow' ? 'workflow' : 'agent';
  }

  /**
   * M66 (`666gobpq`, `chat_thread.workflow_run_pin`): the run pin of a workflow
   * thread — `null` for every other thread, for an unknown id and for a value
   * the column cannot be read back as a pin from. Immutable once written.
   */
  getWorkflowRunPin(threadId: string): WorkflowRunPin | null {
    const row = this.db
      .prepare(`SELECT workflow_run_pin FROM chat_thread WHERE id = ?`)
      .get(threadId) as { workflow_run_pin: string | null } | undefined;
    return parseWorkflowRunPin(row?.workflow_run_pin ?? null);
  }

  /**
   * M66 (`wkck84tf`, `666gobpq`): the workflow thread of a run on this machine —
   * the row whose `workflow_run_pin.runPath` is `runPath`, found through the
   * unique index on that expression — or `null` when there is none. The run file
   * holds no thread id (`h1ln6guh`); this is how a resume finds its thread.
   */
  findWorkflowThreadByRunPath(runPath: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM chat_thread
          WHERE thread_kind = 'workflow' AND json_extract(workflow_run_pin, '$.runPath') = ?`,
      )
      .get(runPath) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * M05 (`2wvhusb1`): which of the two kinds of child thread a row is, told
   * apart by its marker — `banka` (`spawned_by_tool_use_id`) or
   * `workflow-subthread` (`workflow_step_pin`); `null` for a top-level thread
   * and for an unknown id. See {@link childThreadKindOf}.
   */
  getChildThreadKind(threadId: string): ChildThreadKind | null {
    const row = this.db
      .prepare(`SELECT parent_thread_id, spawned_by_tool_use_id, workflow_step_pin FROM chat_thread WHERE id = ?`)
      .get(threadId) as
      | { parent_thread_id: string | null; spawned_by_tool_use_id: string | null; workflow_step_pin: string | null }
      | undefined;
    if (!row) return null;
    return childThreadKindOf({
      parentThreadId: row.parent_thread_id,
      spawnedByToolUseId: row.spawned_by_tool_use_id,
      workflowStepPin: row.workflow_step_pin,
    });
  }

  /**
   * M66 (ui-view `workflow-run-page`): the threads pinned to one run — those
   * whose `workflow_step_pin.runPath` is `runPath` — oldest first, each with
   * its pin. The run file holds no thread id (`h1ln6guh`); this is the lookup.
   */
  listWorkflowStepThreads(
    runPath: string,
  ): Array<{ id: string; title: string | null; createdAt: string; pin: WorkflowStepPin }> {
    const rows = this.db
      .prepare(
        `SELECT id, title, created_at, workflow_step_pin FROM chat_thread
          WHERE workflow_step_pin IS NOT NULL
          ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as Array<{ id: string; title: string | null; created_at: string; workflow_step_pin: string | null }>;
    const out: Array<{ id: string; title: string | null; createdAt: string; pin: WorkflowStepPin }> = [];
    for (const r of rows) {
      const pin = parseWorkflowStepPin(r.workflow_step_pin);
      if (pin && pin.runPath === runPath) out.push({ id: r.id, title: r.title, createdAt: r.created_at, pin });
    }
    return out;
  }

  getThreadPlanPath(threadId: string): string | null {
    const row = this.db
      .prepare(`SELECT plan_path FROM chat_thread WHERE id = ?`)
      .get(threadId) as { plan_path: string | null } | undefined;
    return row?.plan_path ?? null;
  }

  /**
   * 0.2.111 (M46): the row a banka CONTINUATION runs on. Every `runTransagent`
   * call founds its own child row, a continuation included — this one inherits
   * the referenced banka's binding and session instead of preparing a new one:
   * `context_type`, the artifact path (`brief_path`/`patch_path`/`plan_path`),
   * `plan_mode`, `initial_architecture_config_json` and `last_session_id` are
   * copied; `parent_thread_id`/`spawned_by_tool_use_id` are the CALLER's.
   * `initial_system_prompt` is not copied and stays NULL — the resuming turn
   * never writes it (the CLI ignores a system prompt on resume).
   *
   * One `INSERT … SELECT`, so the snapshot is copied byte-for-byte (the resume
   * guard compares against exactly what the session was created with) and the
   * source row is only read, never updated. The caller validates the source first.
   */
  createContinuationThread(
    sourceThreadId: string,
    opts: { parentThreadId: string; spawnedByToolUseId: string },
  ): ChatThread {
    const id = nanoid(12);
    const info = this.db
      .prepare(
        `INSERT INTO chat_thread (id, title, context_type, brief_path, patch_path, plan_path, plan_mode,
                                  initial_architecture_config_json, last_session_id,
                                  parent_thread_id, spawned_by_tool_use_id)
         SELECT ?, title, context_type, brief_path, patch_path, plan_path, plan_mode,
                initial_architecture_config_json, last_session_id, ?, ?
           FROM chat_thread WHERE id = ?`,
      )
      .run(id, opts.parentThreadId, opts.spawnedByToolUseId, sourceThreadId);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${sourceThreadId}' not found`);
    return this.getThreadRow(id);
  }

  /**
   * 0.1.69 Transagents (F5 reconstruction): resolve a child banka from the
   * parent's stored `tool_use(runTransagent)` row via (parent_thread_id,
   * spawned_by_tool_use_id). Returns the most recent match, or null.
   */
  findChildThread(parentThreadId: string, spawnedByToolUseId: string): ChatThread | null {
    const row = this.db
      .prepare(
        `SELECT t.*,
                (t.initial_system_prompt IS NOT NULL) AS has_system_prompt
           FROM chat_thread t
          WHERE t.parent_thread_id = ? AND t.spawned_by_tool_use_id = ?
          ORDER BY t.created_at DESC
          LIMIT 1`,
      )
      .get(parentThreadId, spawnedByToolUseId) as ChatThreadRow | undefined;
    return row ? this.hydrateThread(row) : null;
  }

  /**
   * 0.2.87 (M46): every child banka of a thread. No projection carries it any
   * longer (dto `chat-thread` has no `childThreads`); it stays only until the
   * banka marker leaves the schema. M05 (`2wvhusb1`): a child row carries exactly one marker
   * (see {@link assertThreadKindInvariants}), so `spawned_by_tool_use_id IS NOT
   * NULL` is what tells a banka from a workflow sub-thread (`workflow_step_pin`)
   * — the sub-threads of a workflow thread are not listed here.
   */
  listChildThreads(parentThreadId: string): TransagentChildRef[] {
    const rows = this.db
      .prepare(
        `SELECT id, spawned_by_tool_use_id, context_type
           FROM chat_thread
          WHERE parent_thread_id = ? AND spawned_by_tool_use_id IS NOT NULL
          ORDER BY created_at ASC`,
      )
      .all(parentThreadId) as Array<{ id: string; spawned_by_tool_use_id: string; context_type: string }>;
    return rows.map((r) => ({
      id: r.id,
      spawnedByToolUseId: r.spawned_by_tool_use_id,
      contextType: hydrateContextType(r.context_type),
    }));
  }

  /**
   * `GET /api/threads` (operation `list_threads`) — call-site (a) of M05
   * `vxt6l2bs`: the top-level `agent` threads only — the conversations,
   * delegated threads included. Workflow threads (`thread_kind = 'workflow'`)
   * open from the workflow-runs area and never stand here, and child threads
   * (workflow sub-threads) never either; so every row has `kind: 'agent'`.
   *
   * M05 (`arz8g6uj`, `zn6f8ac3`): the list stands on the listing moment —
   * `last_settled_at`, or `created_at` for a thread that never settled — DESC,
   * ties broken by `id` DESC. The ORDER BY is EXACTLY the expression of the
   * partial index `idx_chat_thread_listed_at` (migration 079), under the same
   * `parent_thread_id IS NULL AND thread_kind = 'agent'` condition
   * ({@link topLevelThreads} plus the kind); any other expression or condition
   * misses the index and sorts the whole table before LIMIT.
   * `updated_at` no longer orders the list: a message, a turn start, a title,
   * plan-mode or plan change and a read leave the row where it stands.
   */
  listThreads(limit = 20, offset = 0): ChatThreadMeta[] {
    // M05 (`7jn1p21d`, `zn6f8ac3`): the read state enters through a 1:1 LEFT JOIN
    // on the key of `chat_thread_read` — it adds no rows and no cost before
    // LIMIT — and never through an aggregate over `chat_message`. Unread =
    // settled at least once, and never read or read before the last settle.
    // The list state filters and reorders nothing.
    const rows = this.db
      .prepare(
        `SELECT ${THREAD_META_COLUMNS},
                (SELECT COUNT(*) FROM chat_message m WHERE m.thread_id = t.id) AS message_count,
                (t.last_settled_at IS NOT NULL
                  AND (r.last_read_at IS NULL OR t.last_settled_at > r.last_read_at)) AS has_unread,
                t.last_settled_at
           FROM chat_thread t
           LEFT JOIN chat_thread_read r ON r.thread_id = t.id
          WHERE ${topLevelThreads('t')} AND t.thread_kind = 'agent'
          ORDER BY COALESCE(t.last_settled_at, t.created_at) DESC, t.id DESC
          LIMIT ? OFFSET ?`
      )
      .all(limit, offset) as Array<
      ChatThreadRow & { message_count: number; has_unread: number; last_settled_at: string | null }
    >;
    return rows.map((r) => {
      const thread = this.hydrateThread(r);
      return {
        ...thread,
        // M05 (`jipknzy0`): read off the in-memory registries when the list is
        // built.
        awaitingInput: this.isThreadAwaitingInput(r.id),
        hasUnread: r.has_unread === 1,
        // M05 (`arz8g6uj`, dto `chat-thread-meta`): the listing moment, in ISO.
        // `last_settled_at` is written in ISO already; `created_at` carries
        // SQLite's `datetime('now')` format (`YYYY-MM-DD HH:MM:SS`, UTC), so it
        // is converted here (read as UTC, never as local time).
        listedAt: r.last_settled_at ?? toIsoMs(r.created_at) ?? r.created_at,
        messageCount: r.message_count,
      };
    });
  }

  /**
   * M05 (`7jn1p21d`, `64bwom2r`): the settle of a thread — the shared write of a
   * turn settle (the registry entry ends, an agent question is written) and of
   * the server function "mark workflow thread as settled". Sets
   * `last_settled_at` to the application clock's ISO now and bumps `updated_at`.
   * The place on the list is decided by `last_settled_at` — the listing moment
   * (M05 `arz8g6uj`), see {@link listThreads} — not by `updated_at`, which no
   * longer orders the list. Starts no turn, writes no message.
   *
   * `updated_at` keeps the format every other writer of the column uses
   * (`datetime('now')`'s `YYYY-MM-DD HH:MM:SS`, UTC) — taken from the same
   * instant; it still orders the threads of one artifact
   * ({@link listThreadsByArtifact}).
   */
  markThreadSettled(threadId: string): void {
    const at = this.now();
    const info = this.db
      .prepare(`UPDATE chat_thread SET last_settled_at = ?, updated_at = ? WHERE id = ?`)
      .run(at.toISOString(), sqliteDateTime(at), threadId);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
    // M05 (`zyaxeyh8`): every settle of a top-level thread (re)starts its grace period.
    const schedule = this.settleScheduler;
    if (schedule && this.isTopLevelThread(threadId)) schedule(threadId);
  }

  /**
   * M05 (`7jn1p21d`, `1ia670sq`, `h0bp59vl`): a turn settled — the thread's entry
   * left the active-turn registry, or the turn wrote an agent question. Records
   * the settle ({@link markThreadSettled}) and announces
   * `thread:changed { change: 'turn-settled' }`. A child thread has no list
   * state: nothing is written and nothing is announced. An unknown thread (e.g.
   * deleted mid-turn) is a no-op.
   */
  settleTurn(threadId: string): void {
    if (!this.isTopLevelThread(threadId)) return;
    this.markThreadSettled(threadId);
    this.announceThread(threadId, 'turn-settled', true);
  }

  /**
   * M05 (`h0bp59vl`): a turn of the thread works — its entry was added to the
   * active-turn registry, or the agent's question got the answer the turn goes
   * on with. Announces `thread:changed { change: 'turn-started' }`; a child
   * thread announces nothing. Writes nothing.
   */
  announceTurnStarted(threadId: string): void {
    this.announceThread(threadId, 'turn-started');
  }

  /**
   * M05 (`7jn1p21d`, `o4xar7b1`): mark a top-level thread as read — upsert its
   * `chat_thread_read` row with `last_read_at` = the application clock's ISO
   * now. Nothing is written to `chat_thread`, so its `updated_at`, list order
   * and date group stay. A child thread has no read state: it is refused with
   * NOT_FOUND, like an unknown id.
   *
   * M05 (`h0bp59vl`): after the write the read is announced as
   * `thread:changed { change: 'read' }` (behind `POST /api/threads/:id/read`).
   */
  markThreadRead(threadId: string): ThreadReadState {
    const row = this.db
      .prepare(`SELECT parent_thread_id FROM chat_thread WHERE id = ?`)
      .get(threadId) as { parent_thread_id: string | null } | undefined;
    if (!row || row.parent_thread_id !== null) {
      throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
    }
    const lastReadAt = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES (?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           last_read_at = excluded.last_read_at,
           updated_at   = datetime('now')`,
      )
      .run(threadId, lastReadAt);
    this.announceThread(threadId, 'read', true);
    return { threadId, lastReadAt };
  }

  getThread(
    id: string,
    limit?: number,
    offset?: number
  ): {
    thread: ChatThread;
    messages: ChatMessage[];
    subagentTasks: ChatSubagentTask[];
    backgroundTasks: ChatBackgroundTask[];
  } | null {
    const thread = this.findThread(id);
    if (!thread) return null;
    const messages = this.getMessages(id, limit, offset);
    const subagentTasks = this.listSubagentTasks(id);
    const backgroundTasks = this.listBackgroundTasks(id);
    return { thread, messages, subagentTasks, backgroundTasks };
  }

  getThreadMeta(id: string): ChatThread | null {
    return this.findThread(id);
  }

  /**
   * `DELETE /api/threads/:id` — a thread of either kind. The database cascade
   * (`parent_thread_id … ON DELETE CASCADE`, `chat_message.thread_id … CASCADE`)
   * removes its messages and its child threads of both kinds, so deleting a
   * `workflow` thread sweeps its sub-threads. No file is touched: plans, briefs
   * and patches named by path and files named by a pin stay on disk.
   */
  deleteThread(id: string): { deleted: true } {
    // Read before the row is gone: only a top-level thread announces its deletion.
    const topLevel = this.threadAnnouncer ? this.isTopLevelThread(id) : false;
    const info = this.db.prepare(`DELETE FROM chat_thread WHERE id = ?`).run(id);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${id}' not found`);
    this.announceThread(id, 'deleted', topLevel);
    return { deleted: true };
  }

  addMessage(
    threadId: string,
    role: ChatRole,
    content: string,
    toolName: string | null = null,
    toolId: string | null = null,
    subagentTaskId: string | null = null,
    planMode = false,
    status: ChatMessageStatus = 'complete',
    origin: ChatMessageOrigin = 'human',
  ): ChatMessage {
    if (!isChatRole(role)) throw new DomainError('INTERNAL', `unknown chat_message role '${String(role)}'`);
    const tx = this.db.transaction(() =>
      this.insertMessageRow(threadId, role, content, toolName, toolId, subagentTaskId, planMode, status, origin),
    );
    const message = tx();
    // M05 (`h0bp59vl`, `arz8g6uj`): a new message bumps `updated_at`; the row's
    // place on the list (its listing moment) does not move until the turn settles.
    this.announceThread(threadId, 'updated');
    return message;
  }

  /**
   * The insert behind {@link addMessage}, without a transaction of its own, so a
   * caller can join it with another write. M05 (`h7z5ejrq`): `origin` is kept
   * only on a `user` row — rows of other roles always carry `human`.
   */
  private insertMessageRow(
    threadId: string,
    role: ChatRole,
    content: string,
    toolName: string | null,
    toolId: string | null,
    subagentTaskId: string | null,
    planMode: boolean,
    status: ChatMessageStatus,
    origin: ChatMessageOrigin,
  ): ChatMessage {
    const rowOrigin: ChatMessageOrigin = role === 'user' && origin === 'dispatch' ? 'dispatch' : 'human';
    const info = this.db
      .prepare(
        `INSERT INTO chat_message (thread_id, role, content, tool_name, tool_id, subagent_task_id, plan_mode, status, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(threadId, role, content, toolName, toolId, subagentTaskId, planMode ? 1 : 0, status, rowOrigin);
    this.db
      .prepare(`UPDATE chat_thread SET updated_at = datetime('now') WHERE id = ?`)
      .run(threadId);
    const row = this.db
      .prepare(`SELECT * FROM chat_message WHERE id = ?`)
      .get(info.lastInsertRowid) as ChatMessageRow;
    return this.hydrateMessage(row);
  }

  // --- M05: dispatch message delivery journal (`h7z5ejrq`, `8yf0ktv2`) -------

  /** Whether the event key was already delivered or held in the thread. */
  hasDispatchEvent(threadId: string, eventKey: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM chat_dispatch_event WHERE thread_id = ? AND event_key = ?`)
        .get(threadId, eventKey) !== undefined
    );
  }

  private insertDispatchEvent(
    threadId: string,
    entry: DispatchJournalEntry,
    delivery: DispatchDelivery,
  ): void {
    if (!(DISPATCH_SOURCE_KINDS as readonly string[]).includes(entry.sourceKind)) {
      throw new DomainError('VALIDATION', `source_kind must be one of ${DISPATCH_SOURCE_KINDS.join(' | ')}`);
    }
    this.db
      .prepare(
        `INSERT INTO chat_dispatch_event
           (thread_id, event_key, source_kind, source_project_id, source_run_id, payload_json, delivery, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        entry.eventKey,
        entry.sourceKind,
        entry.sourceProjectId,
        entry.sourceRunId,
        entry.payloadJson,
        delivery,
        delivery === 'held' ? null : this.now().toISOString(),
      );
  }

  /**
   * M05 (`c82l2zuv`): the wake counter — how many turns the thread started (or
   * will start) from a dispatch message since the last message of a person.
   * It has no record of its own: it counts the `user` rows of origin `dispatch`
   * after the last `user` row of origin `human`, plus at most one for the
   * dispatch entries still waiting in the queue: the queue is drained after the
   * running turn as one merged continuation — one `user` row, one turn — so
   * however many dispatch entries wait there, together they start one turn.
   */
  countWakeTurns(threadId: string): number {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM chat_message
             WHERE thread_id = @t AND role = 'user' AND origin = 'dispatch'
               AND id > COALESCE(
                 (SELECT MAX(id) FROM chat_message WHERE thread_id = @t AND role = 'user' AND origin = 'human'), 0))
         + (EXISTS (SELECT 1 FROM chat_queued_message WHERE thread_id = @t AND origin = 'dispatch')) AS n`,
      )
      .get({ t: threadId }) as { n: number };
    return row.n;
  }

  /**
   * M05 (`8yf0ktv2`, "Wątek bez trwającej tury"): the `user` row of origin
   * `dispatch` and the journal row (`turn`) in one transaction. `null` when the
   * event key is already in the thread's journal — nothing is written.
   */
  recordDispatchTurnMessage(
    threadId: string,
    text: string,
    planMode: boolean,
    entry: DispatchJournalEntry,
  ): ChatMessage | null {
    const message = this.db.transaction(() => {
      if (this.hasDispatchEvent(threadId, entry.eventKey)) return null;
      this.insertDispatchEvent(threadId, entry, 'turn');
      return this.insertMessageRow(
        threadId,
        'user',
        JSON.stringify({ text }),
        null,
        null,
        null,
        planMode,
        'complete',
        'dispatch',
      );
    })();
    if (message) this.announceThread(threadId, 'updated');
    return message;
  }

  /**
   * M05 (`8yf0ktv2`, "Wątek z trwającą turą"): the queue entry of origin
   * `dispatch` and the journal row (`queued`) in one transaction. `null` on a
   * repeated event key.
   */
  recordDispatchQueued(threadId: string, text: string, entry: DispatchJournalEntry): QueuedMessage | null {
    return this.db.transaction(() => {
      if (this.hasDispatchEvent(threadId, entry.eventKey)) return null;
      this.insertDispatchEvent(threadId, entry, 'queued');
      return this.enqueueQueued(threadId, text, null, null, 'dispatch');
    })();
  }

  /**
   * M05 (`c82l2zuv`): after the wake limit the message waits — a journal row
   * `held` with no delivery moment, and a `warning` row in the thread, in one
   * transaction. Starts no turn. `false` on a repeated event key. The caller
   * marks the thread unread.
   */
  recordDispatchHeld(threadId: string, entry: DispatchJournalEntry, warning: string): boolean {
    const held = this.db.transaction(() => {
      if (this.hasDispatchEvent(threadId, entry.eventKey)) return false;
      this.insertDispatchEvent(threadId, entry, 'held');
      this.insertMessageRow(
        threadId,
        'warning',
        JSON.stringify({ message: warning }),
        null,
        null,
        null,
        false,
        'complete',
        'human',
      );
      return true;
    })();
    if (held) this.announceThread(threadId, 'updated');
    return held;
  }

  /**
   * M05 (`c82l2zuv`): the held dispatch messages of the thread, oldest first,
   * as their journal payloads — taken by the next turn of a person, which
   * appends them. Each taken row gets its delivery moment.
   */
  takeHeldDispatches(threadId: string): string[] {
    return this.db.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT id, payload_json FROM chat_dispatch_event
            WHERE thread_id = ? AND delivery = 'held' AND delivered_at IS NULL
            ORDER BY id ASC`,
        )
        .all(threadId) as Array<{ id: number; payload_json: string }>;
      if (rows.length > 0) {
        const at = this.now().toISOString();
        const mark = this.db.prepare(`UPDATE chat_dispatch_event SET delivered_at = ? WHERE id = ?`);
        for (const r of rows) mark.run(at, r.id);
      }
      return rows.map((r) => r.payload_json);
    })();
  }

  /**
   * M05 (`c82l2zuv`, `h7z5ejrq`): the `user` row of a turn, in one transaction
   * with taking the held dispatch messages. A row of origin `human` carries a
   * person's message, so it takes the held messages (marks them delivered) and
   * appends their rendered text to `text`; a row of origin `dispatch` takes
   * nothing. Either both writes land or neither does — a held message is never
   * marked delivered without the row that carries it. Returns the row and the
   * text it carries (the agent's prompt).
   */
  addUserMessageTakingHeld(
    threadId: string,
    text: string,
    annotations: unknown,
    planMode: boolean,
    origin: ChatMessageOrigin = 'human',
  ): { message: ChatMessage; text: string } {
    const result = this.db.transaction(() => {
      const held = origin === 'human' ? this.takeHeldDispatches(threadId).map(renderDispatchPayload) : [];
      const fullText = held.length > 0 ? [text, ...held].join('\n\n---\n\n') : text;
      const message = this.insertMessageRow(
        threadId,
        'user',
        JSON.stringify(annotations === undefined ? { text: fullText } : { text: fullText, annotations }),
        null,
        null,
        null,
        planMode,
        'complete',
        origin,
      );
      return { message, text: fullText };
    })();
    // As in addMessage: a new message bumps `updated_at` only.
    this.announceThread(threadId, 'updated');
    return result;
  }

  /**
   * M05 (`8yf0ktv2`): the wake turn was refused before it started, while
   * another turn runs in the thread — the message moves from the history to
   * the queue of that turn: its `user` row goes, the journal row becomes
   * `queued`, and a queue entry of origin `dispatch` is added, in one
   * transaction. `null` when the row is no longer there.
   */
  requeueDispatchTurnMessage(threadId: string, messageId: number, eventKey: string, text: string): QueuedMessage | null {
    const queued = this.db.transaction(() => {
      const gone = this.db
        .prepare(`DELETE FROM chat_message WHERE id = ? AND thread_id = ? AND role = 'user' AND origin = 'dispatch'`)
        .run(messageId, threadId);
      if (gone.changes === 0) return null;
      this.db
        .prepare(`UPDATE chat_dispatch_event SET delivery = 'queued' WHERE thread_id = ? AND event_key = ?`)
        .run(threadId, eventKey);
      return this.enqueueQueued(threadId, text, null, null, 'dispatch');
    })();
    if (queued) this.announceThread(threadId, 'updated');
    return queued;
  }

  startSubagentTask(
    threadId: string,
    taskId: string,
    description: string,
    toolUseId: string | null
  ): void {
    // agent-adapters 0.9.12: a subagent can be RE-ENTERED (SendMessage), so one
    // task id sees several started/completed pairs and the LAST completion ends
    // it. A repeated start is therefore a resumption: back to 'running', or the
    // panel reads "completed" for the whole second cycle.
    // Everything else from the first cycle survives it. `tool_use_id` and
    // `description`: FIRST wins — the original `Task` card is the one the panel
    // absorbs (BlockRenderer), and a re-entry's description is the SendMessage
    // text, not what the task is. `summary` stays until a later completion
    // brings a new one (`completeSubagentTask`), so a re-entry that ends
    // without a report does not erase the first cycle's.
    this.db
      .prepare(
        `INSERT INTO chat_subagent_task (thread_id, task_id, tool_use_id, description, status)
         VALUES (?, ?, ?, ?, 'running')
         ON CONFLICT(thread_id, task_id) DO UPDATE SET
           tool_use_id = COALESCE(chat_subagent_task.tool_use_id, excluded.tool_use_id),
           status      = 'running',
           updated_at  = datetime('now')`
      )
      .run(threadId, taskId, toolUseId, description);
  }

  updateSubagentTaskProgress(threadId: string, taskId: string, description: string): void {
    this.db
      .prepare(
        `UPDATE chat_subagent_task
            SET description = ?, updated_at = datetime('now')
          WHERE thread_id = ? AND task_id = ?`
      )
      .run(description, threadId, taskId);
  }

  completeSubagentTask(
    threadId: string,
    taskId: string,
    status: string,
    summary: string | null
  ): void {
    this.db
      .prepare(
        `UPDATE chat_subagent_task
            SET status = ?, summary = COALESCE(?, summary), updated_at = datetime('now')
          WHERE thread_id = ? AND task_id = ?`
      )
      .run(normalizeSubagentCompletionStatus(status), summary, threadId, taskId);
  }

  listSubagentTasks(threadId: string): ChatSubagentTask[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_subagent_task
          WHERE thread_id = ?
          ORDER BY created_at ASC`
      )
      .all(threadId) as ChatSubagentTaskRow[];
    return rows.map((r) => this.hydrateSubagentTask(r));
  }

  // --- M05: engine-backgrounded tasks (background_task_* family). Sibling to the
  // subagent methods above; a backgrounded shell/monitor/workflow is NOT a subagent.

  startBackgroundTask(
    threadId: string,
    taskId: string,
    taskType: string,
    description: string
  ): void {
    // A start event re-declares the row from scratch, so on conflict the outcome
    // of whatever held this id before goes with it. Engine task ids are
    // session-scoped and restart (`bash_1`), so a row swept to 'abandoned' at the
    // previous turn's end is genuinely reachable here — without the reset a live
    // task renders as abandoned until some later event happens to carry a status.
    this.db
      .prepare(
        `INSERT INTO chat_background_task (thread_id, task_id, task_type, description, status)
         VALUES (?, ?, ?, ?, 'running')
         ON CONFLICT(thread_id, task_id) DO UPDATE SET
           task_type   = excluded.task_type,
           description = excluded.description,
           status      = 'running',
           output_file = NULL,
           summary     = NULL,
           updated_at  = datetime('now')`
      )
      .run(threadId, taskId, taskType, description);
  }

  updateBackgroundTaskProgress(
    threadId: string,
    taskId: string,
    taskType: string,
    description: string | null,
    status: string | null,
    outputFile: string | null
  ): void {
    // COALESCE keeps prior values when a progress event omits an optional field.
    this.db
      .prepare(
        `UPDATE chat_background_task
            SET task_type   = ?,
                description = COALESCE(?, description),
                status      = COALESCE(?, status),
                output_file = COALESCE(?, output_file),
                updated_at  = datetime('now')
          WHERE thread_id = ? AND task_id = ?`
      )
      .run(taskType, description, status, outputFile, threadId, taskId);
  }

  completeBackgroundTask(
    threadId: string,
    taskId: string,
    taskType: string,
    status: string,
    outputFile: string | null,
    summary: string | null
  ): void {
    this.db
      .prepare(
        `UPDATE chat_background_task
            SET task_type   = ?,
                status      = ?,
                output_file = COALESCE(?, output_file),
                summary     = ?,
                updated_at  = datetime('now')
          WHERE thread_id = ? AND task_id = ?`
      )
      .run(taskType, status, outputFile, summary, threadId, taskId);
  }

  listBackgroundTasks(threadId: string): ChatBackgroundTask[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_background_task
          WHERE thread_id = ?
          ORDER BY created_at ASC`
      )
      .all(threadId) as ChatBackgroundTaskRow[];
    return rows.map((r) => this.hydrateBackgroundTask(r));
  }

  getMessages(threadId: string, limit?: number, offset?: number): ChatMessage[] {
    const rows =
      limit === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM chat_message
                WHERE thread_id = ?
                ORDER BY id ASC`
            )
            .all(threadId) as ChatMessageRow[])
        : (this.db
            .prepare(
              `SELECT * FROM chat_message
                WHERE thread_id = ?
                ORDER BY id ASC
                LIMIT ? OFFSET ?`
            )
            .all(threadId, limit, offset ?? 0) as ChatMessageRow[]);
    return rows.map((r) => this.hydrateMessage(r));
  }

  /**
   * 0.1.79: highest `chat_message.id` for a thread (0 if none). Snapshotted
   * before a turn so the turn's own messages can be sliced afterwards
   * (`output: 'full'` peer-consult / `c4s agent` verbose surface).
   */
  latestMessageId(threadId: string): number {
    const row = this.db
      .prepare(`SELECT MAX(id) AS maxId FROM chat_message WHERE thread_id = ?`)
      .get(threadId) as { maxId: number | null };
    return row.maxId ?? 0;
  }

  updateTitle(threadId: string, title: string): void {
    const info = this.db
      .prepare(`UPDATE chat_thread SET title = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(title, threadId);
    if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
    this.announceThread(threadId, 'updated');
  }

  setLastSessionId(threadId: string, sessionId: string): void {
    this.db
      .prepare(`UPDATE chat_thread SET last_session_id = ? WHERE id = ?`)
      .run(sessionId, threadId);
  }

  setInitialSystemPrompt(threadId: string, prompt: string): void {
    this.db
      .prepare(
        `UPDATE chat_thread SET initial_system_prompt = ?
           WHERE id = ? AND initial_system_prompt IS NULL`
      )
      .run(prompt, threadId);
  }

  getInitialSystemPrompt(threadId: string): string | null {
    const row = this.db
      .prepare(`SELECT initial_system_prompt FROM chat_thread WHERE id = ?`)
      .get(threadId) as { initial_system_prompt: string | null } | undefined;
    return row?.initial_system_prompt ?? null;
  }

  /**
   * M05 session-lock: snapshot `{ model, architectureConfig }` z PIERWSZEJ tury.
   * Punkt odniesienia dla guarda `RESUME_CONFIG_LOCKED` — model i pola reasoningu
   * sa session-immutable. Idempotentny (UPDATE tylko gdy kolumna jest NULL), wiec
   * no-op na 2.+ turze. Wzorowane na `setInitialSystemPrompt`.
   *
   * 0.2.8 (C15): snapshot niesie tez `allowedPaths`/`disallowedPaths` (zakres FS jest
   * resume-immutable po stronie biblioteki). Oba pola sa OPCJONALNE — watki sprzed 0.2.8
   * maja snapshot bez nich, a `findResumeViolations` traktuje pole nieobecne po ktorejs
   * stronie jako "niezmienione", wiec stare watki nie zaczynaja nagle dostawac 409.
   *
   * 0.2.53: dochodzi `disableDirectFilesystemAccess` — POLE CONFIGU, nie policzona
   * unia grup. Unia desugaruje sie z `planMode`, wiec porownywanie jej zamienialoby
   * kazdy flip Plan Mode w srodku watku na 409. Tak samo opcjonalne i z tego samego
   * powodu co para sciezek wyzej.
   */
  setInitialArchitectureConfig(
    threadId: string,
    snapshot: {
      model: string;
      architectureConfig: Record<string, unknown>;
      allowedPaths?: string[];
      disallowedPaths?: string[];
      disableDirectFilesystemAccess?: boolean;
      /** 0.2.113 — see `services/session-config.ts`. */
      lockedConfig?: Record<string, unknown>;
      promptConfig?: ThreadPromptConfig;
      pageRootDirs?: string[];
    },
  ): void {
    this.db
      .prepare(
        `UPDATE chat_thread SET initial_architecture_config_json = ?
           WHERE id = ? AND initial_architecture_config_json IS NULL`
      )
      .run(JSON.stringify(snapshot), threadId);
  }

  /**
   * Id sesji razem ze snapshotem pierwszej tury — w JEDNEJ transakcji, zeby guard
   * `RESUME_CONFIG_LOCKED` nigdy nie zobaczyl sesji bez punktu odniesienia.
   */
  recordSession(
    threadId: string,
    sessionId: string,
    snapshot: Parameters<ChatService['setInitialArchitectureConfig']>[1],
  ): void {
    this.db.transaction(() => {
      this.setLastSessionId(threadId, sessionId);
      this.setInitialArchitectureConfig(threadId, snapshot);
    })();
  }

  /** Debug-only — NIE w domyslnej projekcji GET /api/threads/:id (jak initial_system_prompt). */
  getInitialArchitectureConfig(threadId: string): string | null {
    const row = this.db
      .prepare(`SELECT initial_architecture_config_json FROM chat_thread WHERE id = ?`)
      .get(threadId) as { initial_architecture_config_json: string | null } | undefined;
    return row?.initial_architecture_config_json ?? null;
  }

  setLastUsage(threadId: string, usage: UsageStats): void {
    this.db
      .prepare(`UPDATE chat_thread SET last_usage_json = ? WHERE id = ?`)
      .run(JSON.stringify(usage), threadId);
  }

  attachTurnUsage(threadId: string, messageId: number, usage: UsageStats): void {
    this.db
      .prepare(
        `UPDATE chat_message SET usage_json = ? WHERE id = ? AND thread_id = ?`
      )
      .run(JSON.stringify(usage), messageId, threadId);
  }

  setLastContextSize(threadId: string, contextSize: number): void {
    this.db
      .prepare(`UPDATE chat_thread SET last_context_size = ? WHERE id = ?`)
      .run(contextSize, threadId);
  }

  attachTurnContextSize(threadId: string, messageId: number, contextSize: number): void {
    this.db
      .prepare(
        `UPDATE chat_message SET context_size = ? WHERE id = ? AND thread_id = ?`
      )
      .run(contextSize, messageId, threadId);
  }

  markToolUseComplete(threadId: string, toolUseId: string): void {
    this.db
      .prepare(
        `UPDATE chat_message SET status = 'complete'
           WHERE thread_id = ? AND tool_id = ? AND role = 'tool_use'`
      )
      .run(threadId, toolUseId);
  }

  finalizeStreamingRows(threadId: string): void {
    this.db
      .prepare(
        `UPDATE chat_message SET status = 'complete'
           WHERE thread_id = ? AND status = 'streaming'`
      )
      .run(threadId);
  }

  finalizeAllStreamingRows(): void {
    this.db
      .prepare(`UPDATE chat_message SET status = 'complete' WHERE status = 'streaming'`)
      .run();
  }

  /**
   * Close out background tasks left `running` when a turn ended (0.2.50).
   *
   * A background task killed by hold-cap expiry, by an abort, or by a server
   * restart never receives `background_task_completed` — the contract has no
   * failed/aborted variant. Without this sweep its row keeps `status='running'`
   * forever, so after F5 the panel does not merely lose information, it states
   * something FALSE: a task that died minutes ago still rendering as in-flight.
   *
   * `'abandoned'` is our value, not the engine's: the contract hands over an
   * opaque status string and never emits a terminal one for this case. The UI
   * renders it as a plain label like any other status.
   *
   * Runs from the same `finally` as `finalizeStreamingRows`, i.e. only once the
   * generator is exhausted — never on a held `result`, which is mid-turn.
   */
  finalizeRunningBackgroundTasks(threadId: string): void {
    this.db
      .prepare(
        `UPDATE chat_background_task
            SET status = 'abandoned', updated_at = datetime('now')
          WHERE thread_id = ? AND status = 'running'`
      )
      .run(threadId);
  }

  /** Boot sweep — a restart leaves orphans behind in every thread at once. */
  finalizeAllRunningBackgroundTasks(): void {
    this.db
      .prepare(
        `UPDATE chat_background_task
            SET status = 'abandoned', updated_at = datetime('now')
          WHERE status = 'running'`
      )
      .run();
  }

  /**
   * Close out subagent delegations left `running` when a turn ended (0.2.109).
   *
   * Same reasoning as {@link finalizeRunningBackgroundTasks}, and a SEPARATE
   * query on purpose: a delegation cut by hold-cap expiry, abort, timeout or a
   * restart never receives `subagent_completed`, so its row would render as a
   * live delegation forever. Runs once the generator is exhausted, never on a
   * `result`.
   */
  finalizeRunningSubagentTasks(threadId: string): void {
    this.db
      .prepare(
        `UPDATE chat_subagent_task
            SET status = 'abandoned', updated_at = datetime('now')
          WHERE thread_id = ? AND status = 'running'`
      )
      .run(threadId);
  }

  /** Boot sweep for delegations — no row stays `running` across a restart. */
  finalizeAllRunningSubagentTasks(): void {
    this.db
      .prepare(
        `UPDATE chat_subagent_task
            SET status = 'abandoned', updated_at = datetime('now')
          WHERE status = 'running'`
      )
      .run();
  }

  updateCurrentTodoItems(threadId: string, items: TodoItem[] | null): void {
    const payload = items && items.length > 0 ? JSON.stringify(items) : null;
    this.db
      .prepare(`UPDATE chat_thread SET current_todo_items = ? WHERE id = ?`)
      .run(payload, threadId);
  }

  updateThreadSettings(threadId: string, patch: { planMode?: boolean }): ChatThread {
    if (patch.planMode !== undefined) {
      // 2.1.89 (M05 `yazwev1g`): `planMode: true` on a thread whose value has posture
      // `niedostępna` is refused and the flag stays `0` (PATCH /api/threads/:id, POST /api/chat).
      const current = this.findThread(threadId);
      // M05 (`hnlgssmw`) / M44 (`3f5ej79s`): a `workflow` thread has no registry
      // value — the kind is checked before the registry is read, and plan mode
      // does not exist in such a thread at all (either value is refused).
      if (current?.kind === 'workflow') {
        throw new DomainError(
          PLAN_MODE_UNAVAILABLE,
          `thread '${threadId}' is a workflow thread: plan mode is unavailable in it`,
        );
      }
      if (current) assertPlanModeAvailable(current.contextType, patch.planMode);
      const info = this.db
        .prepare(
          `UPDATE chat_thread SET plan_mode = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .run(patch.planMode ? 1 : 0, threadId);
      if (info.changes === 0) throw new DomainError('NOT_FOUND', `thread '${threadId}' not found`);
      this.announceThread(threadId, 'updated');
    }
    return this.getThreadRow(threadId);
  }

  // --- M05: chat message queue ---------------------------------------------
  // A row lives from enqueue until delivery (mid-turn push or after-turn merged
  // dispatch) or cancellation. `position` is monotonic per thread.

  /** Pending queue size for a thread (for the QUEUE_LIMIT check). */
  countQueued(threadId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM chat_queued_message WHERE thread_id = ?`)
      .get(threadId) as { n: number };
    return row.n;
  }

  /** Append a message to a thread's queue. `position = MAX(position)+1`. */
  enqueueQueued(
    threadId: string,
    prompt: string,
    annotationsJson: string | null = null,
    currentPage: string | null = null,
    origin: ChatMessageOrigin = 'human',
  ): QueuedMessage {
    const info = this.db
      .prepare(
        `INSERT INTO chat_queued_message (thread_id, position, prompt, annotations_json, current_page, origin)
         VALUES (
           ?,
           (SELECT COALESCE(MAX(position), -1) + 1 FROM chat_queued_message WHERE thread_id = ?),
           ?, ?, ?, ?
         )`,
      )
      .run(threadId, threadId, prompt, annotationsJson, currentPage, originOf(origin));
    const row = this.db
      .prepare(`SELECT * FROM chat_queued_message WHERE id = ?`)
      .get(info.lastInsertRowid) as ChatQueuedMessageRow;
    return this.hydrateQueued(row);
  }

  /** Snapshot of a thread's queue in delivery order (`position ASC`). */
  listQueued(threadId: string): QueuedMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_queued_message WHERE thread_id = ? ORDER BY position ASC`,
      )
      .all(threadId) as ChatQueuedMessageRow[];
    return rows.map((r) => this.hydrateQueued(r));
  }

  /** Cancel a single queued message by `(thread_id, id)`. Returns false if gone. */
  removeQueued(threadId: string, id: string): boolean {
    const numericId = Number(id);
    if (!Number.isInteger(numericId)) return false;
    const info = this.db
      .prepare(`DELETE FROM chat_queued_message WHERE thread_id = ? AND id = ?`)
      .run(threadId, numericId);
    return info.changes > 0;
  }

  /** Drain the whole queue (FIFO) in one transaction — select then delete. */
  popAllQueued(threadId: string): QueuedMessageRecord[] {
    const tx = this.db.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT * FROM chat_queued_message WHERE thread_id = ? ORDER BY position ASC`,
        )
        .all(threadId) as ChatQueuedMessageRow[];
      if (rows.length > 0) {
        this.db.prepare(`DELETE FROM chat_queued_message WHERE thread_id = ?`).run(threadId);
      }
      return rows;
    });
    return tx().map((r) => ({
      id: String(r.id),
      prompt: r.prompt,
      annotationsJson: r.annotations_json,
      currentPage: r.current_page,
      createdAt: r.created_at,
      origin: originOf(r.origin),
    }));
  }

  /** Clear the whole queue, returning the dropped texts (`position ASC`). */
  clearQueued(threadId: string): string[] {
    return this.popAllQueued(threadId).map((r) => r.prompt);
  }

  private hydrateQueued(row: ChatQueuedMessageRow): QueuedMessage {
    return { id: String(row.id), text: row.prompt, createdAt: row.created_at };
  }

  private findThread(id: string): ChatThread | null {
    const row = this.db
      .prepare(
        `SELECT t.*,
                (t.initial_system_prompt IS NOT NULL) AS has_system_prompt
           FROM chat_thread t
          WHERE t.id = ?`
      )
      .get(id) as ChatThreadRow | undefined;
    return row ? this.hydrateThread(row) : null;
  }

  private getThreadRow(id: string): ChatThread {
    const thread = this.findThread(id);
    if (!thread) throw new Error(`thread ${id} disappeared mid-tx`);
    return thread;
  }

  private hydrateThread(row: ChatThreadRow): ChatThread {
    const usage = parseUsage(row.last_usage_json);
    // Backward-compat: stare wątki bez kolumny last_context_size — fallback do
    // usage.inputTokens + usage.outputTokens (mirror `contextSizeOf` z library).
    // Wątki migracja-uwsteczna: zawsze NULL → fallback. Po pierwszej turze post-024
    // server zapisze realny contextSize i fallback przestanie być potrzebny.
    const contextSize =
      row.last_context_size ?? (usage ? usage.inputTokens + usage.outputTokens : null);
    // M05 (`hnlgssmw`, dto `chat-thread`): a `workflow` thread has no turns and no
    // context-type value — `isLive` and `planMode` are always false, `planPosture` null.
    const kind: ThreadKind = row.thread_kind === 'workflow' ? 'workflow' : 'agent';
    const workflow = kind === 'workflow';
    return {
      id: row.id,
      title: row.title,
      kind,
      lastSessionId: row.last_session_id,
      // Nie-persystowane: liczone per-request z rejestru aktywnych adapterow.
      isLive: workflow ? false : this.isThreadLive(row.id),
      initialArchitectureConfig: parseInitialArchitectureConfig(row.initial_architecture_config_json),
      currentTodoItems: parseTodoItems(row.current_todo_items),
      planMode: workflow ? false : row.plan_mode === 1,
      planPosture: workflow ? null : planPostureOfValue(row.context_type),
      usage,
      contextSize,
      planPath: row.plan_path ?? null,
      hasSystemPrompt: row.has_system_prompt === 1,
      contextType: hydrateContextType(row.context_type),
      briefPath: row.brief_path,
      patchPath: row.patch_path,
      parentThreadId: row.parent_thread_id ?? null,
      delegatedBy: workflow ? null : (row.delegated_by ?? null),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private hydrateMessage(row: ChatMessageRow): ChatMessage {
    return {
      id: row.id,
      threadId: row.thread_id,
      role: row.role as ChatRole,
      content: row.content,
      toolName: row.tool_name,
      toolId: row.tool_id,
      subagentTaskId: row.subagent_task_id,
      planMode: row.plan_mode === 1,
      status: row.status === 'streaming' ? 'streaming' : 'complete',
      usage: parseUsage(row.usage_json),
      contextSize: row.context_size ?? null,
      createdAt: row.created_at,
      origin: originOf(row.origin),
    };
  }

  private hydrateSubagentTask(row: ChatSubagentTaskRow): ChatSubagentTask {
    return {
      threadId: row.thread_id,
      taskId: row.task_id,
      toolUseId: row.tool_use_id,
      description: row.description,
      status: hydrateSubagentStatus(row.status),
      summary: row.summary,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private hydrateBackgroundTask(row: ChatBackgroundTaskRow): ChatBackgroundTask {
    return {
      threadId: row.thread_id,
      taskId: row.task_id,
      taskType: row.task_type,
      description: row.description,
      status: row.status,
      outputFile: row.output_file,
      summary: row.summary,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

/** Map the raw `context_type` column to the typed discriminator.
 *
 *  0.2.87 (M44): an unknown value is passed through UNCHANGED rather than mapped to
 *  `'chat'`. The column has no CHECK, so validation is the application's job — and
 *  a silent fall-back would have run a corrupted row with the widest toolset. Reads
 *  (lists, detail) stay resilient; every turn entry point calls
 *  `assertKnownContextType` and refuses. The cast is the one place the type is
 *  wider than declared. */
/**
 * 0.2.109: the app-side enum check for `chat_subagent_task.status`.
 *
 * `subagent_completed` hands over the library's raw status. Besides
 * `completed`/`failed` it can say `aborted` or `stopped` (the library flushes
 * open subagents when a run ends by abort, timeout or hold-cap expiry) — a
 * delegation that did not finish, which is exactly what `abandoned` means here.
 */
export function normalizeSubagentCompletionStatus(raw: string): SubagentTaskStatus {
  if (raw === 'completed') return 'completed';
  if (raw === 'failed' || raw === 'error') return 'failed';
  return 'abandoned';
}

/** Rows written before 0.2.109 carry raw library strings. */
function hydrateSubagentStatus(raw: string): SubagentTaskStatus {
  return raw === 'running' ? 'running' : normalizeSubagentCompletionStatus(raw);
}

/**
 * M05 (`2wvhusb1`): the two kinds of a child thread (`parent_thread_id IS NOT
 * NULL`) — a transagent `banka` (child of an `agent` thread, marked by
 * `spawned_by_tool_use_id`) or a `workflow-subthread` (child of a `workflow`
 * thread, marked by `workflow_step_pin`).
 */
export type ChildThreadKind = 'banka' | 'workflow-subthread';

/**
 * M05 (`2wvhusb1`): tells a child thread's kind by its marker. A top-level row
 * (no parent) is `null`. A child row carries exactly one marker
 * ({@link assertThreadKindInvariants}); a row that breaks the rule — both or
 * neither marker, possible only through a hand-edited database — reads as
 * `null` rather than being guessed.
 */
export function childThreadKindOf(row: {
  parentThreadId: string | null;
  spawnedByToolUseId: string | null;
  workflowStepPin: unknown;
}): ChildThreadKind | null {
  if (row.parentThreadId === null) return null;
  const banka = row.spawnedByToolUseId !== null;
  const subthread = row.workflowStepPin !== null && row.workflowStepPin !== undefined;
  if (banka === subthread) return null;
  return banka ? 'banka' : 'workflow-subthread';
}

/** The fields of a new `chat_thread` row the kind invariants read. */
export interface ThreadKindFields {
  threadKind: ThreadKind;
  contextType: string | null;
  briefPath: string | null;
  patchPath: string | null;
  planPath: string | null;
  planMode: boolean;
  consultation: boolean;
  parentThreadId: string | null;
  spawnedByToolUseId: string | null;
  /** M05 (`oxnbtn9p`): the delegation marker; absent in a test fixture ⇒ none. */
  delegatedBy?: string | null;
  workflowStepPin: WorkflowStepPin | null;
  workflowRunPin: WorkflowRunPin | null;
}

/**
 * M05 (`2wvhusb1`, database-table `chat-thread`) — the application-side
 * invariants of a thread's kind and of a child row (no SQL CHECK, L1):
 *
 *  - `context_type IS NULL` ⇔ `thread_kind = 'workflow'`;
 *  - `workflow_run_pin IS NOT NULL` ⇔ `thread_kind = 'workflow'`;
 *  - a `workflow` thread has no parent, no `plan_path`/`brief_path`/`patch_path`,
 *    plan mode off, no consultation, and none of the agent markers
 *    (`spawned_by_tool_use_id`, `workflow_step_pin`);
 *  - `spawned_by_tool_use_id` is set only on a child row (`parent_thread_id IS NULL ⇒ NULL`);
 *  - a row with a parent carries exactly one marker: `spawned_by_tool_use_id`
 *    (a banka) or `workflow_step_pin` (a workflow sub-thread);
 *  - when the parent's kind is known: a banka's parent is an `agent` thread, a
 *    workflow sub-thread's parent is a `workflow` thread.
 *
 * `parentKind` is the kind of the row `parentThreadId` names, `null` when it
 * is unknown (the foreign key refuses a missing parent anyway). Throws
 * `DomainError('VALIDATION')` on the first broken rule.
 */
export function assertThreadKindInvariants(f: ThreadKindFields, parentKind: ThreadKind | null): void {
  if (!(THREAD_KINDS as readonly string[]).includes(f.threadKind)) {
    throw new DomainError('VALIDATION', `thread_kind must be one of ${THREAD_KINDS.join(' | ')}`);
  }
  const isWorkflow = f.threadKind === 'workflow';
  // M05 (`oxnbtn9p`): a delegated thread is a top-level `agent` thread — no
  // parent, no retired banka marker, no step pin, no consultation.
  const delegatedBy = f.delegatedBy ?? null;
  if (delegatedBy !== null) {
    assertDelegationMarker(delegatedBy);
    if (isWorkflow) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread has no delegated_by");
    }
    if (f.parentThreadId !== null) {
      throw new DomainError('VALIDATION', 'a delegated thread (delegated_by) has no parent_thread_id');
    }
    if (f.spawnedByToolUseId !== null) {
      throw new DomainError('VALIDATION', 'a delegated thread (delegated_by) has no spawned_by_tool_use_id');
    }
    if (f.workflowStepPin !== null) {
      throw new DomainError('VALIDATION', 'a delegated thread (delegated_by) has no workflow_step_pin');
    }
    if (f.consultation) {
      throw new DomainError('VALIDATION', 'a delegated thread (delegated_by) is not a consultation thread');
    }
  }
  if ((f.contextType === null) !== isWorkflow) {
    throw new DomainError('VALIDATION', "context_type is NULL if and only if thread_kind='workflow'");
  }
  if ((f.workflowRunPin !== null) !== isWorkflow) {
    throw new DomainError('VALIDATION', "workflow_run_pin is set if and only if thread_kind='workflow'");
  }
  if (isWorkflow) {
    if (f.parentThreadId !== null) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread has no parent_thread_id");
    }
    if (f.planPath !== null || f.briefPath !== null || f.patchPath !== null) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread has no plan_path, brief_path or patch_path");
    }
    if (f.planMode) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread has plan_mode off");
    }
    if (f.consultation) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread is not a consultation thread");
    }
    if (f.spawnedByToolUseId !== null || f.workflowStepPin !== null) {
      throw new DomainError('VALIDATION', "a thread_kind='workflow' thread has no spawned_by_tool_use_id or workflow_step_pin");
    }
    return;
  }
  if (f.parentThreadId === null) {
    if (f.spawnedByToolUseId !== null) {
      throw new DomainError('VALIDATION', 'spawned_by_tool_use_id requires parent_thread_id');
    }
    return;
  }
  const banka = f.spawnedByToolUseId !== null;
  const subthread = f.workflowStepPin !== null;
  if (banka === subthread) {
    throw new DomainError(
      'VALIDATION',
      'a row with parent_thread_id has exactly one of spawned_by_tool_use_id (banka) or workflow_step_pin (workflow sub-thread)',
    );
  }
  if (banka && parentKind === 'workflow') {
    throw new DomainError('VALIDATION', "a banka (spawned_by_tool_use_id) is a child of a thread_kind='agent' thread");
  }
  if (subthread && parentKind === 'agent') {
    throw new DomainError(
      'VALIDATION',
      "a workflow sub-thread (workflow_step_pin) is a child of a thread_kind='workflow' thread",
    );
  }
}

/**
 * M05 (`oxnbtn9p`): the shape of a delegation marker — `<workspace>/<project>/<threadId>`,
 * three non-empty segments, the same text whether the caller lies in this
 * project or another one.
 */
export function assertDelegationMarker(marker: string): void {
  if (typeof marker !== 'string' || !/^[^/]+\/[^/]+\/[^/]+$/.test(marker)) {
    throw new DomainError('VALIDATION', 'delegated_by must be <workspace>/<project>/<threadId> of the calling thread');
  }
}

/** The column's JSON, keys in the record's order. */
function serializeWorkflowRunPin(pin: WorkflowRunPin): string {
  return JSON.stringify({ runPath: pin.runPath, workflow: pin.workflow, input: pin.input ?? null });
}

function assertWorkflowRunPin(pin: WorkflowRunPin): void {
  if (typeof pin.runPath !== 'string' || pin.runPath === '') {
    throw new DomainError('VALIDATION', 'workflow_run_pin.runPath must be a non-empty path');
  }
  if (typeof pin.workflow !== 'string' || pin.workflow === '') {
    throw new DomainError('VALIDATION', 'workflow_run_pin.workflow must be a non-empty string');
  }
}

function parseWorkflowRunPin(raw: string | null): WorkflowRunPin | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object' || typeof v.runPath !== 'string' || typeof v.workflow !== 'string') return null;
    return { runPath: v.runPath, workflow: v.workflow, input: v.input ?? null };
  } catch {
    return null;
  }
}

/**
 * 2.1.89 (dto `chat-thread`): the posture of the value's row; a value outside the code map follows the flag.
 * M05: a `workflow` thread never reaches here — `hydrateThread()` gives it `null`;
 * a NULL value on any other row reads as `tracks`.
 */
function planPostureOfValue(raw: string | null): ChatPlanPosture {
  if (raw === null) return 'tracks';
  const row = rowOfValue(raw);
  return row ? planPostureOf(row) : 'tracks';
}

/**
 * M66 (`666gobpq`): the column's JSON `{ runPath, node, path }`, keys in the
 * record's order, plus `enableTransagent: false` when the node forbids turn
 * dispatch (2.2.18, M72 `0n2vkgtm`); nothing else is written.
 */
function serializeWorkflowStepPin(pin: WorkflowStepPin): string {
  const out: WorkflowStepPin = {
    runPath: pin.runPath,
    node: pin.node,
    path: pin.path,
    ...(pin.enableTransagent === false ? { enableTransagent: false as const } : {}),
  };
  return JSON.stringify(out);
}

/** M66 (`666gobpq`): the three fields of the pin are non-empty strings. */
function assertWorkflowStepPin(pin: WorkflowStepPin): void {
  for (const k of ['runPath', 'node', 'path'] as const) {
    const v = (pin as unknown as Record<string, unknown>)[k];
    if (typeof v !== 'string' || v === '') {
      throw new DomainError('VALIDATION', `workflow_step_pin.${k} must be a non-empty string`);
    }
  }
}

/**
 * M66 (`666gobpq`): a value without the three non-empty fields (e.g. an older
 * `{ runPath, role, … }` row — the column is not migrated) reads as no pin.
 */
function parseWorkflowStepPin(raw: string | null): WorkflowStepPin | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object') return null;
    const { runPath, node, path, enableTransagent } = v;
    if (typeof runPath !== 'string' || runPath === '') return null;
    if (typeof node !== 'string' || node === '') return null;
    if (typeof path !== 'string' || path === '') return null;
    return { runPath, node, path, ...(enableTransagent === false ? { enableTransagent: false as const } : {}) };
  } catch {
    return null;
  }
}

/**
 * M05 (`2wvhusb1`): a `workflow` thread's NULL passes through as is — the cast
 * is wider than the declared type; a consumer branches on `ChatThread.kind`
 * before it reads the context type (M44 `3f5ej79s`).
 */
function hydrateContextType(raw: string | null): ChatContextType {
  return raw as ChatContextType;
}

function parseTodoItems(raw: string | null): TodoItem[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TodoItem[]) : null;
  } catch {
    return null;
  }
}

function parseUsage(raw: string | null): UsageStats | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as UsageStats;
    return null;
  } catch {
    return null;
  }
}

/**
 * M05 0.1.61: defensywne parsowanie snapshotu tury-1 dla domyslnej projekcji.
 * Kazdy blad parsowania / niepoprawny ksztalt → null (jak `parseUsage`).
 */
function parseInitialArchitectureConfig(raw: string | null): {
  model: string;
  architectureConfig: Record<string, unknown>;
  allowedPaths?: string[];
  disallowedPaths?: string[];
} | null {
  if (!raw) return null;
  // 0.2.8 (C15): pass the FS path scope through when present. Snapshots written before
  // 0.2.8 have neither field — omitted rather than defaulted, so a consumer can tell
  // "no scope recorded" from "scope recorded as empty".
  const paths = (v: unknown): string[] | undefined =>
    Array.isArray(v) && v.every((p) => typeof p === 'string') ? (v as string[]) : undefined;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.model === 'string' &&
      parsed.architectureConfig &&
      typeof parsed.architectureConfig === 'object'
    ) {
      const allowedPaths = paths(parsed.allowedPaths);
      const disallowedPaths = paths(parsed.disallowedPaths);
      return {
        model: parsed.model,
        architectureConfig: parsed.architectureConfig as Record<string, unknown>,
        ...(allowedPaths ? { allowedPaths } : {}),
        ...(disallowedPaths ? { disallowedPaths } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}
