import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import { ATTENTION_GRACE_MS, ThreadAttention } from './thread-attention.js';
import type { WsEvent } from '../../shared/types.js';
import type { UserInputRequest } from '@inharness-ai/agent-adapters';
import { createHeadlessUserInputHandler } from '../routes/headless-user-input.js';

/**
 * M05 (`zyaxeyh8`, `7jn1p21d`), M49 (`7xmafzkd`): the attention rule — a
 * settle of a top-level thread starts a 3 s grace period kept in memory; after
 * it the rule reads the thread anew and emits one `thread:attention`.
 */
describe('ThreadAttention', () => {
  let db: Database.Database;
  let chat: ChatService;
  let attention: ThreadAttention;
  let emitted: WsEvent[];
  let live: Set<string>;
  let awaiting: Set<string>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T10:00:00.000Z'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    live = new Set();
    awaiting = new Set();
    chat = new ChatService(db, (id) => live.has(id), (id) => awaiting.has(id));
    emitted = [];
    attention = new ThreadAttention({
      db,
      projectId: 'proj-a',
      projectName: () => 'Project A',
      isThreadLive: (id) => live.has(id),
      isThreadAwaitingInput: (id) => awaiting.has(id),
      emit: (event) => emitted.push(event),
    });
    chat.setSettleScheduler((id) => attention.schedule(id));
  });

  afterEach(() => {
    attention.dispose();
    db.close();
    vi.useRealTimers();
  });

  it('[ac:ac-spoczecie-nieprzeczytanej-rozmowy-oso] an unread person conversation without an active turn emits exactly one thread:attention after 3 s, none before', () => {
    expect(ATTENTION_GRACE_MS).toBe(3000);
    const t = chat.createThread('My conversation');
    chat.settleTurn(t.id);
    const settledAt = (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(t.id) as {
      last_settled_at: string;
    }).last_settled_at;

    vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1);
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([
      {
        kind: 'thread:attention',
        projectId: 'proj-a',
        projectName: 'Project A',
        threadId: t.id,
        title: 'My conversation',
        awaitingInput: false,
        settledAt,
        planPath: null,
        briefPath: null,
        patchPath: null,
      },
    ]);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toHaveLength(1);
  });

  /**
   * M05 (`zyaxeyh8`, „Rozmowa osoby”; `hnlgssmw`, `ihs99qec`, `e16mpnq3`,
   * `6sj17ahs`, `64bwom2r`): a settle without a waiting question in a thread
   * that is not a person's conversation — a workflow thread, a delegated thread
   * (delegation marker), a consultation thread (it has a caller) or a child
   * thread — gives no emission after the grace period, though the top-level
   * ones stay unread.
   */
  describe('[ac:ac-spoczecie-bez-pytania-w-watku-ktory-n] a settle without a question in a thread that is not a person conversation', () => {
    const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: {} };

    function isUnread(threadId: string): boolean {
      const row = db
        .prepare(
          `SELECT t.last_settled_at, r.last_read_at FROM chat_thread t
             LEFT JOIN chat_thread_read r ON r.thread_id = t.id WHERE t.id = ?`,
        )
        .get(threadId) as { last_settled_at: string | null; last_read_at: string | null };
      return row.last_settled_at !== null && (row.last_read_at === null || row.last_settled_at > row.last_read_at);
    }

    it('a workflow thread settled by "mark workflow thread as settled" emits nothing after the grace period', () => {
      const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
      chat.markThreadSettled(wf.id);
      expect(attention.isPending(wf.id)).toBe(true);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
      expect(isUnread(wf.id)).toBe(true);
      expect(emitted).toEqual([]);
    });

    it('a delegated thread (delegation marker) emits nothing after the grace period', () => {
      const delegated = chat.createThread('delegated', { contextType: 'chat', delegatedBy: 'ws/proj/caller-1' });
      chat.settleTurn(delegated.id);
      expect(attention.isPending(delegated.id)).toBe(true);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
      expect(isUnread(delegated.id)).toBe(true);
      expect(emitted).toEqual([]);
    });

    it('a consultation thread (it has a caller) emits nothing after the grace period', () => {
      const consultation = chat.createThread('consultation', { contextType: 'chat', consultation: true });
      chat.settleTurn(consultation.id);
      expect(attention.isPending(consultation.id)).toBe(true);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
      expect(isUnread(consultation.id)).toBe(true);
      expect(emitted).toEqual([]);
    });

    it('a child thread has no list state and starts no grace period — nothing is emitted', () => {
      const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
      const sub = chat.createThread('step', {
        contextType: 'chat',
        parentThreadId: wf.id,
        workflowStepPin: { runPath: RUN_PIN.runPath, node: 'executor', path: 'executor' },
      });
      chat.settleTurn(sub.id);
      expect(attention.isPending(sub.id)).toBe(false);
      expect(
        (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(sub.id) as { last_settled_at: string | null })
          .last_settled_at,
      ).toBeNull();
      // Even a grace period scheduled by hand never emits for a child.
      attention.schedule(sub.id);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
      expect(emitted).toEqual([]);
    });

    it('the same settle of a person conversation in the same rig does emit — the rule, not the rig, keeps the others silent', () => {
      const person = chat.createThread('person', { contextType: 'chat' });
      chat.settleTurn(person.id);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS);
      expect(emitted.map((e) => (e as { threadId: string }).threadId)).toEqual([person.id]);
    });
  });

  /**
   * M05 (`1ia670sq`, `7jn1p21d`, `zyaxeyh8`): writing the agent's question is a
   * settle (the route's `onUserInput` calls `settleTurn` once the question is
   * registered), though the turn still lives. After the grace period the
   * question still waits and the thread is unread, so it stands on a person by
   * the question — regardless of its active-turn entry — and the one emission
   * carries `awaitingInput: true`.
   */
  it('[ac:ac-pytanie-czekajace-w-rozmowie-osoby-em] a waiting question in a person conversation emits one thread:attention with awaitingInput true after 3 s, though the turn is still live', () => {
    const t = chat.createThread('Asking conversation', { contextType: 'chat' });
    // The turn is live and its question is registered, then the question write settles it.
    live.add(t.id);
    awaiting.add(t.id);
    chat.settleTurn(t.id);
    expect(attention.isPending(t.id)).toBe(true);
    const settledAt = (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(t.id) as {
      last_settled_at: string;
    }).last_settled_at;

    vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1);
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([
      {
        kind: 'thread:attention',
        projectId: 'proj-a',
        projectName: 'Project A',
        threadId: t.id,
        title: 'Asking conversation',
        awaitingInput: true,
        settledAt,
        planPath: null,
        briefPath: null,
        patchPath: null,
      },
    ]);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toHaveLength(1);
  });

  /**
   * M05 (`zyaxeyh8`, „Pytanie bez względu na rodzaj wątku”; `ihs99qec`,
   * `dhf17oo0`, `1ia670sq`): a delegated thread (delegation marker) is not a
   * person's conversation, yet its turn runs with a question consumer present
   * (the transagent dispatcher's `delegatedUserInput`), so the question is not
   * declined: it is parked as pending and its write settles the turn. A waiting
   * question waits on a person by definition, so after the grace period the
   * delegated thread — unread, its turn still live — gets one
   * `thread:attention` with its own `threadId` and `awaitingInput: true`.
   */
  it('[ac:ac-pytanie-czekajace-w-watku-zleconym-em] a waiting question in a delegated thread emits one thread:attention for that thread with awaitingInput true after 3 s', () => {
    const caller = chat.createThread('Caller conversation', { contextType: 'chat' });
    const delegated = chat.createThread('Delegated work', {
      contextType: 'chat',
      delegatedBy: `ws/proj-a/${caller.id}`,
    });
    // The delegated turn is live; its consumer-backed question handler parks the
    // question as pending, then the question write settles the delegated thread.
    live.add(delegated.id);
    awaiting.add(delegated.id);
    chat.settleTurn(delegated.id);
    expect(attention.isPending(delegated.id)).toBe(true);
    const settledAt = (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(delegated.id) as {
      last_settled_at: string;
    }).last_settled_at;

    vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1);
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([
      {
        kind: 'thread:attention',
        projectId: 'proj-a',
        projectName: 'Project A',
        threadId: delegated.id,
        title: 'Delegated work',
        awaitingInput: true,
        settledAt,
        planPath: null,
        briefPath: null,
        patchPath: null,
      },
    ]);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toHaveLength(1);
  });

  /**
   * M05 (`dhf17oo0`, `zyaxeyh8` „Pytanie bez względu na rodzaj wątku”): a turn
   * without a consumer — the headless route, a workflow step turn — declines the
   * question the moment it is written. The question write still settles the
   * thread (and starts the grace period), but nothing is parked as pending, so
   * the question does not wait. A workflow or delegated thread is not a person's
   * conversation, so after the grace period it does not stand on a person and
   * nothing is emitted, though the thread stays unread.
   */
  describe('[ac:ac-pytanie-odrzucone-w-turze-headless-ni] a question declined in a headless turn', () => {
    const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: {} };
    const QUESTION = {
      requestId: 'q-headless-1',
      source: 'model-tool',
      origin: 'claude-code',
      questions: [{ question: 'Which module first?', options: [{ label: 'M05' }] }],
    } as unknown as UserInputRequest;

    async function askHeadless(threadId: string): Promise<void> {
      // The headless turn is live while its question is written and declined.
      live.add(threadId);
      const handler = createHeadlessUserInputHandler({ chat, threadId });
      const response = await handler(QUESTION);
      expect(response.action).toBe('decline');
      // Declined at write: the question never waits on an answer.
      expect(awaiting.has(threadId)).toBe(false);
      expect(attention.isPending(threadId)).toBe(true);
    }

    function roles(threadId: string): string[] {
      return (
        db.prepare(`SELECT role FROM chat_message WHERE thread_id = ? ORDER BY rowid`).all(threadId) as { role: string }[]
      ).map((r) => r.role);
    }

    it('in a workflow thread: after 3 s no emission', async () => {
      const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
      await askHeadless(wf.id);
      expect(roles(wf.id)).toEqual(['user_input_request', 'user_input_response']);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS);
      expect(emitted).toEqual([]);
      // The turn ends later on its own; still nothing for this settle.
      live.delete(wf.id);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
      expect(emitted).toEqual([]);
    });

    it('in a delegated thread: after 3 s no emission', async () => {
      const caller = chat.createThread('Caller conversation', { contextType: 'chat' });
      const delegated = chat.createThread('Delegated work', {
        contextType: 'chat',
        delegatedBy: `ws/proj-a/${caller.id}`,
      });
      await askHeadless(delegated.id);
      expect(roles(delegated.id)).toEqual(['user_input_request', 'user_input_response']);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS);
      expect(emitted).toEqual([]);
      live.delete(delegated.id);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
      expect(emitted).toEqual([]);
    });
  });

  /**
   * M05 (`zyaxeyh8`, `7jn1p21d`): reading the thread within the grace period
   * (`last_read_at` ≥ `last_settled_at`, the `read` route's service call) makes
   * the fresh read of the state after 3 s find the thread read — the rule does
   * not confirm it unread, so nothing is emitted.
   */
  it('[ac:ac-przeczytanie-watku-w-karencji-wstrzym] a person conversation read 1 s after its settle emits nothing after 3 s', () => {
    const t = chat.createThread('Read in grace', { contextType: 'chat' });
    chat.settleTurn(t.id);
    expect(attention.isPending(t.id)).toBe(true);

    vi.advanceTimersByTime(1000);
    const read = chat.markThreadRead(t.id);
    const settledAt = (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(t.id) as {
      last_settled_at: string;
    }).last_settled_at;
    expect(read.lastReadAt >= settledAt).toBe(true);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS);
    expect(attention.isPending(t.id)).toBe(false);
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toEqual([]);
  });

  /**
   * M05 (`zyaxeyh8`, `yeplbpzz`): a person's conversation settles with no
   * active-turn entry, so at the moment of the settle it stands on a person.
   * Within the grace period a new turn starts — an entry lands in the
   * active-turn registry. The rule reads the registry when the grace period
   * ends, not when the thread settled, so the fresh read does not confirm
   * "stands on a person" and nothing is emitted, though the thread is still
   * unread.
   */
  it('[ac:ac-start-nowej-tury-rozmowy-osoby-w-kare] a new turn of a person conversation started within the grace period suppresses thread:attention', () => {
    const t = chat.createThread('New turn in grace', { contextType: 'chat' });
    expect(live.has(t.id)).toBe(false);
    chat.settleTurn(t.id);
    expect(attention.isPending(t.id)).toBe(true);

    // 1 s into the grace period a new turn starts: an active-turn entry appears.
    vi.advanceTimersByTime(1000);
    live.add(t.id);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS);
    expect(attention.isPending(t.id)).toBe(false);
    const row = db
      .prepare(
        `SELECT t.last_settled_at, r.last_read_at FROM chat_thread t
           LEFT JOIN chat_thread_read r ON r.thread_id = t.id WHERE t.id = ?`,
      )
      .get(t.id) as { last_settled_at: string | null; last_read_at: string | null };
    // Still unread: only the active-turn entry keeps the rule silent.
    expect(row.last_settled_at).not.toBeNull();
    expect(row.last_read_at).toBeNull();
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toEqual([]);
  });

  /**
   * M05 (`zyaxeyh8`, `h0bp59vl`): a person's conversation settles, then is
   * deleted within the grace period. The rule reads the thread anew when the
   * grace period ends: the row is gone, so nothing is emitted and the timer
   * neither throws nor takes the evaluation's failure path.
   */
  it('[ac:ac-usuniecie-watku-w-karencji-wstrzymuje] a person conversation deleted within the grace period emits nothing after 3 s and the timer does not throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const t = chat.createThread('Deleted in grace', { contextType: 'chat' });
      chat.settleTurn(t.id);
      expect(attention.isPending(t.id)).toBe(true);

      vi.advanceTimersByTime(1000);
      chat.deleteThread(t.id);
      expect(db.prepare('SELECT id FROM chat_thread WHERE id = ?').get(t.id)).toBeUndefined();

      expect(() => vi.advanceTimersByTime(ATTENTION_GRACE_MS)).not.toThrow();
      expect(attention.isPending(t.id)).toBe(false);
      expect(emitted).toEqual([]);
      expect(warn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
      expect(emitted).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * M05 (`zyaxeyh8`, „Karencja”): the grace period is counted from every
   * settle, and a new settle of the same thread replaces the pending one. Two
   * settles 2 s apart give no emission 3 s after the first, exactly one 3 s
   * after the second — carrying the second settle's `settledAt` — and none
   * later.
   */
  it('[ac:ac-drugie-spoczecie-tego-samego-watku-w] a second settle of the same thread within the grace period gives one thread:attention, counted from the second settle', () => {
    const t = chat.createThread('Settled twice', { contextType: 'chat' });
    const settledAtOf = (): string =>
      (db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(t.id) as { last_settled_at: string })
        .last_settled_at;

    // t = 0: the first settle.
    chat.settleTurn(t.id);
    const firstSettledAt = settledAtOf();
    expect(attention.isPending(t.id)).toBe(true);

    // t = 2 s: the second settle replaces the pending grace period.
    vi.advanceTimersByTime(2000);
    chat.settleTurn(t.id);
    const secondSettledAt = settledAtOf();
    expect(secondSettledAt > firstSettledAt).toBe(true);
    expect(attention.isPending(t.id)).toBe(true);

    // t = 3 s: the first settle's grace period would have ended — nothing.
    vi.advanceTimersByTime(1000);
    expect(emitted).toEqual([]);
    expect(attention.isPending(t.id)).toBe(true);

    // Just before t = 5 s: still nothing.
    vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1000 - 1);
    expect(emitted).toEqual([]);

    // t = 5 s: exactly one emission, with the second settle's settledAt.
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([
      {
        kind: 'thread:attention',
        projectId: 'proj-a',
        projectName: 'Project A',
        threadId: t.id,
        title: 'Settled twice',
        awaitingInput: false,
        settledAt: secondSettledAt,
        planPath: null,
        briefPath: null,
        patchPath: null,
      },
    ]);
    expect(attention.isPending(t.id)).toBe(false);

    // None later.
    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
    expect(emitted).toHaveLength(1);
  });

  it('dispose clears the pending grace periods — nothing is emitted afterwards', () => {
    const t = chat.createThread('conversation');
    chat.settleTurn(t.id);
    expect(attention.isPending(t.id)).toBe(true);
    attention.dispose();
    vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
    expect(emitted).toEqual([]);
  });
});
