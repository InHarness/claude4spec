import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import {
  deliverDispatchMessage,
  deliverToDispatcher,
  WAKE_LIMIT,
  WAKE_LIMIT_WARNING,
  WAKE_TURN_REFUSED_PREFIX,
  type DispatchDeliveryDeps,
} from './dispatch-delivery.js';
import { DomainError } from './tags.js';
import { DISPATCH_MESSAGE_CLOSING, renderDispatchMessage, renderDispatchPayload, type DispatchMessageContent } from './dispatch-message.js';
import type { ActiveAdapter } from '../routes/agent-turn.js';

/**
 * M05 — the dispatcher and the dispatch message (`ibcgjj8y`, `jv2cc0n7`,
 * `7eom6hnt`, `gniy0q4i`, `8yf0ktv2`), the wake limit (`c82l2zuv`) and the
 * message origin with the delivery journal (`h7z5ejrq`).
 */

const CONTENT: DispatchMessageContent = {
  sourceKind: 'local-run',
  project: 'proj',
  runId: 'run-1',
  workflow: 'plan-execution',
  artifact: 'plans/p.md',
  state: 'waiting',
  reason: 'question',
  question: 'Which option?',
  reportSummary: 'Two waves done.',
  answerHint: { tool: 'answerWorkflowRun', parameters: { runId: 'run-1' } },
};

function freshDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return db;
}

describe('delivery of a dispatch message (M05 8yf0ktv2)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let activeAdapters: Map<string, ActiveAdapter>;
  let started: Array<{ threadId: string; prompt: string }>;
  let emitted: Array<{ type: string }>;

  const deps = (): DispatchDeliveryDeps => ({
    chatService: chat,
    activeAdapters,
    startTurn: async (threadId, prompt, onTurnRegistered) => {
      started.push({ threadId, prompt });
      onTurnRegistered();
    },
  });

  const journal = (threadId: string) =>
    db
      .prepare(`SELECT event_key, source_kind, source_project_id, source_run_id, delivery, delivered_at FROM chat_dispatch_event WHERE thread_id = ? ORDER BY id`)
      .all(threadId) as Array<{ event_key: string; delivery: string; delivered_at: string | null; source_kind: string }>;

  beforeEach(() => {
    db = freshDb();
    // A ticking clock: a read and a later settle never share an instant.
    let tick = Date.parse('2026-12-01T00:00:00.000Z');
    chat = new ChatService(db, () => false, () => false, () => new Date((tick += 1000)));
    activeAdapters = new Map();
    started = [];
    emitted = [];
  });
  afterEach(() => db.close());

  const markActive = (threadId: string) =>
    activeAdapters.set(threadId, { emit: (e: { type: string }) => emitted.push(e) } as unknown as ActiveAdapter);

  it('[ac:ac-doreczenie-wiadomosci-zlecenia-do-wat] [ac:ac-wiersz-wiadomosci-zlecenia-w-historii] [section:8yf0ktv2] [entity:chat-message] a thread without a running turn starts a turn with the dispatch message as its input; the row has origin dispatch', async () => {
    const t = chat.createThread('dispatcher').id;
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'run-1#waiting#1', content: CONTENT })).toBe('turn');
    await Promise.resolve();
    const text = renderDispatchMessage(CONTENT);
    expect(started).toEqual([{ threadId: t, prompt: text }]);
    const messages = chat.getMessages(t);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'user', origin: 'dispatch' });
    expect(JSON.parse(messages[0]!.content)).toEqual({ text });
    expect(journal(t)).toEqual([
      expect.objectContaining({ event_key: 'run-1#waiting#1', delivery: 'turn', source_kind: 'local-run' }),
    ]);
    expect(journal(t)[0]!.delivered_at).not.toBeNull();
  });

  it('[ac:ac-doreczenie-wiadomosci-zlecenia-przy-t] [section:8yf0ktv2] [entity:chat-queued-message] a running turn gets the dispatch message in its queue', () => {
    const t = chat.createThread('dispatcher').id;
    markActive(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('queued');
    expect(started).toEqual([]);
    expect(chat.getMessages(t)).toEqual([]);
    expect(chat.listQueued(t).map((q) => q.text)).toEqual([renderDispatchMessage(CONTENT)]);
    expect(emitted.map((e) => e.type)).toEqual(['queue_updated']);
    expect(chat.popAllQueued(t).map((q) => q.origin)).toEqual(['dispatch']);
    expect(journal(t).map((r) => r.delivery)).toEqual(['queued']);
  });

  it('a delivery while the wake turn is still starting goes to the queue, not to a second turn', () => {
    const t = chat.createThread('dispatcher').id;
    const slow: DispatchDeliveryDeps = { ...deps(), startTurn: () => new Promise(() => {}) };
    expect(deliverDispatchMessage(slow, { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('turn');
    expect(deliverDispatchMessage(slow, { threadId: t, eventKey: 'k2', content: CONTENT })).toBe('queued');
  });

  it('[ac:ac-powtorzony-klucz-zdarzenia-nie-dodaje] [entity:chat-dispatch-event] a repeated event key adds no second dispatch message', async () => {
    const t = chat.createThread('dispatcher').id;
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('turn');
    await Promise.resolve();
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('duplicate');
    markActive(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('duplicate');
    expect(chat.getMessages(t)).toHaveLength(1);
    expect(chat.listQueued(t)).toEqual([]);
    expect(journal(t)).toHaveLength(1);
    expect(started).toHaveLength(1);
  });

  it('[ac:ac-doreczenie-wiadomosci-zlecenia-do-usu] [section:gniy0q4i] a deleted thread answers thread-gone', () => {
    const t = chat.createThread('dispatcher').id;
    chat.deleteThread(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('thread-gone');
    expect(started).toEqual([]);
  });

  it('[section:gniy0q4i] a project without a ready context answers not-ready and writes nothing', () => {
    const t = chat.createThread('dispatcher').id;
    expect(deliverToDispatcher(() => null, { project: 'proj', threadId: t }, 'k1', CONTENT)).toBe('not-ready');
    expect(journal(t)).toEqual([]);
    expect(
      deliverToDispatcher(
        () => ({ deliverDispatchMessage: (input) => deliverDispatchMessage(deps(), input) }),
        { project: 'proj', threadId: t },
        'k1',
        CONTENT,
      ),
    ).toBe('turn');
  });

  /** Ten wake turns since the last message of a person. */
  function exhaust(t: string): void {
    for (let i = 0; i < WAKE_LIMIT; i++) {
      expect(chat.recordDispatchTurnMessage(t, `wake ${i}`, false, {
        eventKey: `pre-${i}`,
        sourceKind: 'local-run',
        sourceProjectId: 'proj',
        sourceRunId: 'run-0',
        payloadJson: JSON.stringify({ ...CONTENT, runId: `run-${i}` }),
      })).not.toBeNull();
    }
  }

  it('[ac:ac-po-limicie-wybudzen-wiadomosc-zleceni] [ac:ac-po-limicie-wybudzen-watek-dostaje-wie] [section:c82l2zuv] after the wake limit the message starts no turn, waits held and the thread gets a warning row and the unread marker', () => {
    const t = chat.createThread('dispatcher').id;
    chat.addMessage(t, 'user', JSON.stringify({ text: 'a person' }));
    exhaust(t);
    expect(chat.countWakeTurns(t)).toBe(WAKE_LIMIT);
    chat.markThreadRead(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k-held', content: CONTENT })).toBe('held');
    expect(started).toEqual([]);
    const last = chat.getMessages(t).at(-1)!;
    expect(last.role).toBe('warning');
    expect(JSON.parse(last.content)).toEqual({ message: WAKE_LIMIT_WARNING });
    const held = journal(t).find((r) => r.event_key === 'k-held')!;
    expect(held).toMatchObject({ delivery: 'held', delivered_at: null });
    expect(chat.listThreads(100, 0).find((r) => r.id === t)?.hasUnread).toBe(true);
    // A repeated key of a held event is a duplicate too.
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k-held', content: CONTENT })).toBe('duplicate');
  });

  it('[ac:ac-wiadomosc-czlowieka-zeruje-licznik-wy] [section:c82l2zuv] a message of a person resets the wake counter, and the held messages are taken by it', () => {
    const t = chat.createThread('dispatcher').id;
    exhaust(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k-held', content: CONTENT })).toBe('held');
    // The `user` row of a person's turn takes the held messages (rendered) and marks them delivered.
    const { text } = chat.addUserMessageTakingHeld(t, 'go on', undefined, false);
    expect(text).toBe(['go on', renderDispatchPayload(JSON.stringify(CONTENT))].join('\n\n---\n\n'));
    expect(chat.takeHeldDispatches(t)).toEqual([]);
    expect(journal(t).find((r) => r.event_key === 'k-held')!.delivered_at).not.toBeNull();
    expect(chat.countWakeTurns(t)).toBe(0);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k-next', content: CONTENT })).toBe('turn');
  });

  it('[section:c82l2zuv] held while a turn runs neither settles the thread nor announces turn-settled', () => {
    const t = chat.createThread('dispatcher').id;
    exhaust(t);
    const changes: string[] = [];
    chat.setThreadAnnouncer((_id, change) => changes.push(change));
    const settledAt = () =>
      (db.prepare(`SELECT last_settled_at FROM chat_thread WHERE id = ?`).get(t) as { last_settled_at: string | null })
        .last_settled_at;
    const before = settledAt();
    markActive(t);
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k-held', content: CONTENT })).toBe('held');
    expect(changes).not.toContain('turn-settled');
    expect(settledAt()).toBe(before);
    expect(chat.getMessages(t).at(-1)!.role).toBe('warning');
  });

  it('[section:c82l2zuv] the dispatch entries waiting in the queue count as one wake turn', () => {
    const t = chat.createThread('dispatcher').id;
    chat.enqueueQueued(t, 'a', null, null, 'dispatch');
    chat.enqueueQueued(t, 'b', null, null, 'dispatch');
    chat.enqueueQueued(t, 'c', null, null, 'dispatch');
    expect(chat.countWakeTurns(t)).toBe(1);
  });

  it('[section:8yf0ktv2] a wake turn refused before it started, while a turn of a person runs, moves the message to that queue', async () => {
    const t = chat.createThread('dispatcher').id;
    const refusing: DispatchDeliveryDeps = {
      ...deps(),
      startTurn: async () => {
        // A person's turn registered in the window before the wake turn ran.
        markActive(t);
        throw new DomainError('STREAM_IN_PROGRESS', 'Thread already streaming');
      },
    };
    expect(deliverDispatchMessage(refusing, { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('turn');
    await new Promise((r) => setTimeout(r, 0));
    expect(chat.getMessages(t)).toEqual([]);
    expect(chat.listQueued(t).map((q) => q.text)).toEqual([renderDispatchMessage(CONTENT)]);
    expect(journal(t).map((r) => r.delivery)).toEqual(['queued']);
    expect(emitted.map((e) => e.type)).toEqual(['queue_updated']);
    expect(chat.countWakeTurns(t)).toBe(1);
  });

  it('[section:8yf0ktv2] a wake turn refused otherwise before it started leaves a warning row in the thread', async () => {
    const t = chat.createThread('dispatcher').id;
    const refusing: DispatchDeliveryDeps = {
      ...deps(),
      startTurn: async () => {
        throw new DomainError('RESUME_CONFIG_LOCKED', 'config locked');
      },
    };
    expect(deliverDispatchMessage(refusing, { threadId: t, eventKey: 'k1', content: CONTENT })).toBe('turn');
    await new Promise((r) => setTimeout(r, 0));
    const rows = chat.getMessages(t);
    expect(rows.map((m) => m.role)).toEqual(['user', 'warning']);
    expect(JSON.parse(rows[1]!.content)).toEqual({ message: `${WAKE_TURN_REFUSED_PREFIX}config locked` });
    // The wake slot is free again: the next delivery starts a turn.
    expect(deliverDispatchMessage(deps(), { threadId: t, eventKey: 'k2', content: CONTENT })).toBe('turn');
  });

  it('[section:h7z5ejrq] rows of other roles always carry origin human', () => {
    const t = chat.createThread('dispatcher').id;
    const m = chat.addMessage(t, 'assistant', JSON.stringify({ text: 'hi' }), null, null, null, false, 'complete', 'dispatch');
    expect(m.origin).toBe('human');
  });
});

describe('the wording of a dispatch message (M05 7eom6hnt)', () => {
  it('renders the lines in order and drops a line without a value', () => {
    expect(renderDispatchMessage(CONTENT).split('\n')).toEqual([
      'Run update: local workflow run run-1 in project proj',
      'Workflow: plan-execution · Artifact: plans/p.md',
      'State: waiting',
      'Waiting on: question',
      'Question: Which option?',
      'Report: Two waves done.',
      'To answer or continue: answerWorkflowRun with {"runId":"run-1"}',
      DISPATCH_MESSAGE_CLOSING,
    ]);
    expect(
      renderDispatchMessage({ sourceKind: 'remote-run', project: 'p2', runId: 'r9', state: 'finished', outcome: 'success', runState: 'done' }).split('\n'),
    ).toEqual(['Run update: Remote Run r9 in project p2', 'State: finished (success, run state done)', DISPATCH_MESSAGE_CLOSING]);
    expect(renderDispatchMessage({ sourceKind: 'remote-run', project: 'p2', runId: 'r9', state: 'unknown', reason: 'x' })).toContain(
      'State: unknown',
    );
  });
});
