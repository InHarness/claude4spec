import type Database from 'better-sqlite3';
import type { WsEvent } from '../../shared/types.js';

/**
 * M05 (`zyaxeyh8`): the grace period of the attention rule — a server
 * constant, counted from every settle of a thread.
 */
export const ATTENTION_GRACE_MS = 3000;

type ThreadAttentionEvent = Extract<WsEvent, { kind: 'thread:attention' }>;

export interface ThreadAttentionDeps {
  db: Database.Database;
  projectId: string;
  /** The project's display name, read at emission. */
  projectName: () => string;
  /** M05 (`yeplbpzz`): the thread has an entry in the active-turn registry. */
  isThreadLive: (threadId: string) => boolean;
  /** M05 (`jipknzy0`): an agent question of the thread awaits its answer. */
  isThreadAwaitingInput: (threadId: string) => boolean;
  /** M49 (`7xmafzkd`): emits `thread:attention` (scope `każdy pokój`). */
  emit: (event: ThreadAttentionEvent) => void;
}

/** The columns of a thread the rule reads, fresh after the grace period. */
interface AttentionRow {
  id: string;
  title: string | null;
  thread_kind: string | null;
  context_type: string | null;
  parent_thread_id: string | null;
  delegated_by: string | null;
  consultation: number | null;
  plan_path: string | null;
  brief_path: string | null;
  patch_path: string | null;
  last_settled_at: string | null;
  last_read_at: string | null;
}

/**
 * M05 (`zyaxeyh8`, „Rozmowa osoby”): an agent thread nobody else ordered — kind
 * `agent`, no parent (not part of a workflow run), no delegation marker
 * (`oxnbtn9p`) and no caller (not a consultation, `e16mpnq3`: a thread has a
 * caller if and only if it is a consultation thread).
 */
export function isPersonConversation(
  row: Pick<AttentionRow, 'thread_kind' | 'context_type' | 'parent_thread_id' | 'delegated_by' | 'consultation'>,
): boolean {
  return (
    (row.thread_kind ?? 'agent') === 'agent' &&
    row.context_type !== null &&
    row.parent_thread_id === null &&
    row.delegated_by === null &&
    !row.consultation
  );
}

/** M05 (`7jn1p21d`): settled, and settled later than the last read (no read row ⇒ never read). */
function isUnread(row: Pick<AttentionRow, 'last_settled_at' | 'last_read_at'>): boolean {
  if (row.last_settled_at === null) return false;
  return row.last_read_at === null || row.last_settled_at > row.last_read_at;
}

/**
 * M05 (`zyaxeyh8`): the attention rule of one project context. Every settle of
 * a top-level thread {@link schedule}s a grace timer keyed by the thread id; a
 * new settle of the same thread replaces the pending one. When the grace
 * period ends the rule reads the thread anew: a top-level, unread thread that
 * stands on a person — an agent question awaits its answer, or it is a person's
 * conversation without an active-turn entry — gets one `thread:attention`.
 * The timers live in memory only: {@link dispose} (the release of the project
 * context) and a restart drop them, and the thread stays unread on the list.
 */
export class ThreadAttention {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(private readonly deps: ThreadAttentionDeps) {}

  /** Start (or restart) the grace period of `threadId`. */
  schedule(threadId: string): void {
    if (this.disposed) return;
    this.clear(threadId);
    const timer = setTimeout(() => {
      this.timers.delete(threadId);
      this.evaluate(threadId);
    }, ATTENTION_GRACE_MS);
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(threadId, timer);
  }

  /** Drop the pending grace period of `threadId`, if any. */
  cancel(threadId: string): void {
    this.clear(threadId);
  }

  /** Whether `threadId` has a pending grace period. */
  isPending(threadId: string): boolean {
    return this.timers.has(threadId);
  }

  /** Clear every pending timer; later settles schedule nothing. */
  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private clear(threadId: string): void {
    const timer = this.timers.get(threadId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(threadId);
  }

  /** The rule, read on the thread's state after the grace period. */
  private evaluate(threadId: string): void {
    if (this.disposed) return;
    let event: ThreadAttentionEvent | null;
    try {
      event = this.attentionOf(threadId);
    } catch (err) {
      console.warn('[thread-attention] evaluation failed', err instanceof Error ? err.message : String(err));
      return;
    }
    if (!event) return;
    try {
      this.deps.emit(event);
    } catch (err) {
      console.warn('[thread-attention] emission failed', err instanceof Error ? err.message : String(err));
    }
  }

  private attentionOf(threadId: string): ThreadAttentionEvent | null {
    const row = this.deps.db
      .prepare(
        `SELECT t.id, t.title, t.thread_kind, t.context_type, t.parent_thread_id, t.delegated_by,
                t.consultation, t.plan_path, t.brief_path, t.patch_path, t.last_settled_at,
                r.last_read_at
           FROM chat_thread t
           LEFT JOIN chat_thread_read r ON r.thread_id = t.id
          WHERE t.id = ?`,
      )
      .get(threadId) as AttentionRow | undefined;
    if (!row) return null;
    if (row.parent_thread_id !== null) return null;
    if (!isUnread(row)) return null;
    const awaitingInput = this.deps.isThreadAwaitingInput(threadId);
    const standsOnPerson = awaitingInput || (isPersonConversation(row) && !this.deps.isThreadLive(threadId));
    if (!standsOnPerson) return null;
    return {
      kind: 'thread:attention',
      projectId: this.deps.projectId,
      projectName: this.deps.projectName(),
      threadId,
      title: row.title ?? '',
      awaitingInput,
      settledAt: row.last_settled_at!,
      planPath: row.plan_path,
      briefPath: row.brief_path,
      patchPath: row.patch_path,
    };
  }
}
