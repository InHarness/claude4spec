import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

/**
 * M05 (`8yf0ktv2`, `c82l2zuv`, `h7z5ejrq`): the dispatch message inside the
 * turn runtime — a wake turn whose `user` row is already persisted, the held
 * dispatch messages taken by a turn of a person, and the origin of a merged
 * continuation.
 *
 * Drives the REAL `runAgentTurn` with only the adapter faked; the chat service
 * stand-in delegates the message and queue writes to a real `ChatService`.
 */
const hoisted = vi.hoisted(() => ({
  prompts: [] as string[],
  /** Called when the adapter starts executing a turn. */
  entered: null as null | (() => void),
  /** While set, the adapter waits on it before it ends the turn. */
  gate: null as null | Promise<void>,
}));

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    createAdapter: () => ({
      execute: async function* execute(opts: Record<string, unknown>) {
        hoisted.prompts.push(String(opts.prompt ?? ''));
        hoisted.entered?.();
        if (hoisted.gate) await hoisted.gate;
        yield { type: 'text_delta', text: 'Done.' };
        yield { type: 'result', sessionId: 's1' };
      },
    }),
  };
});

import { runAgentTurn, type ActiveAdapter, type AgentTurnDeps, type AgentTurnInput } from './agent-turn.js';
import { ChatService, type DispatchJournalEntry } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';
import { deliverDispatchMessage, WAKE_LIMIT } from '../services/dispatch-delivery.js';
import { renderDispatchMessage, type DispatchMessageContent } from '../services/dispatch-message.js';
import { ATTENTION_GRACE_MS, ThreadAttention } from '../services/thread-attention.js';
import type { WsEvent } from '../../shared/types.js';

const CONTENT: DispatchMessageContent = {
  sourceKind: 'local-run',
  project: 'proj',
  runId: 'run-1',
  state: 'done',
  reportSummary: 'All done.',
};

let db: Database.Database;
let chat: ChatService;
let activeAdapters: Map<string, ActiveAdapter>;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  activeAdapters = new Map();
  let tick = Date.parse('2026-12-10T18:00:00.000Z');
  chat = new ChatService(db, (id) => activeAdapters.has(id), () => false, () => new Date((tick += 1000)));
  hoisted.prompts = [];
  hoisted.entered = null;
  hoisted.gate = null;
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

function makeDeps(): AgentTurnDeps {
  const chatService = {
    addMessage: (...args: Parameters<ChatService['addMessage']>) => chat.addMessage(...args),
    addUserMessageTakingHeld: (...args: Parameters<ChatService['addUserMessageTakingHeld']>) =>
      chat.addUserMessageTakingHeld(...args),
    popAllQueued: (id: string) => chat.popAllQueued(id),
    latestMessageId: () => 0,
    getMessages: () => [],
    updateTitle: () => {},
    setInitialSystemPrompt: () => {},
    setInitialArchitectureConfig: () => {},
    getInitialArchitectureConfig: () => null,
    setLastUsage: () => {},
    setLastSessionId: () => {},
    recordSession: () => {},
    attachTurnUsage: () => {},
    setLastContextSize: () => {},
    attachTurnContextSize: () => {},
    markToolUseComplete: () => {},
    startSubagentTask: () => {},
    updateSubagentTaskProgress: () => {},
    completeSubagentTask: () => {},
    startBackgroundTask: () => {},
    updateBackgroundTaskProgress: () => {},
    completeBackgroundTask: () => {},
    finalizeRunningBackgroundTasks: () => {},
    finalizeRunningSubagentTasks: () => {},
    updateCurrentTodoItems: () => {},
    finalizeStreamingRows: () => {},
    isConsultationThread: () => false,
    settleTurn: (id: string) => chat.settleTurn(id),
    announceTurnStarted: (id: string) => chat.announceTurnStarted(id),
  };
  return {
    pluginHost: { listEntities: () => [], buildMcpServers: () => [] },
    activeAdapters,
    pendingInputs: new Map(),
    chatService,
    pagesService: { rootId: 'pages', read: async () => ({ body: '' }), listTree: async () => [] },
    tagsService: { list: () => [] },
    sectionsService: { count: () => 0 },
    planService: { getByThread: async () => null },
    briefService: {},
    patchService: {},
    pageVersions: {},
    skillResolver: { resolve: () => [], resolveForContext: () => [] },
    skillRegistry: { has: () => false, resolve: () => { throw new Error('unexpected resolve() call'); } },
    ws: {},
    cwd: process.cwd(),
    roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
    mode: 'dev',
    db: { handle: {} },
  } as unknown as AgentTurnDeps;
}

function turnInput(threadId: string, prompt: string, extra: Partial<AgentTurnInput> = {}): AgentTurnInput {
  return {
    thread: {
      id: threadId,
      planMode: false,
      contextType: 'pages_reader',
      title: 'existing',
      hasSystemPrompt: false,
      lastSessionId: null,
      briefPath: null,
      patchPath: null,
      parentThreadId: null,
    } as unknown as AgentTurnInput['thread'],
    prompt,
    model: 'claude-opus-5' as unknown as AgentTurnInput['model'],
    architectureConfig: {},
    requestId: 'r1',
    consoleObserver: null,
    onEvent: () => {},
    ...extra,
  };
}

const userRows = (threadId: string) =>
  db
    .prepare(`SELECT content, origin FROM chat_message WHERE thread_id = ? AND role = 'user' ORDER BY id`)
    .all(threadId) as Array<{ content: string; origin: string }>;

const entry = (eventKey: string): DispatchJournalEntry => ({
  eventKey,
  sourceKind: 'local-run',
  sourceProjectId: 'proj',
  sourceRunId: 'run-1',
  payloadJson: JSON.stringify(CONTENT),
});

describe('runAgentTurn — dispatch messages (M05 8yf0ktv2, c82l2zuv, h7z5ejrq)', () => {
  it('[section:8yf0ktv2] a wake turn whose message is already persisted writes no second user row', async () => {
    const t = chat.createThread('t').id;
    const text = renderDispatchMessage(CONTENT);
    expect(chat.recordDispatchTurnMessage(t, text, false, entry('k1'))).not.toBeNull();

    await runAgentTurn(makeDeps(), turnInput(t, text, { userMessagePersisted: true }));

    expect(userRows(t)).toEqual([{ content: JSON.stringify({ text }), origin: 'dispatch' }]);
    expect(hoisted.prompts[0]).toContain(text);
  });

  it('[ac:ac-wiadomosc-zlecenia-renderuje-sie-belk] the turn_start of a wake turn names origin dispatch, a turn of a person origin human — for a tab that joins the turn', async () => {
    const seen: Array<{ origin?: unknown }> = [];
    const set = activeAdapters.set.bind(activeAdapters);
    activeAdapters.set = (key: string, value: ActiveAdapter) => {
      seen.push((value as unknown as { replay: { turnStart: { origin?: unknown } } }).replay.turnStart);
      return set(key, value);
    };
    const t = chat.createThread('t').id;
    const text = renderDispatchMessage(CONTENT);
    chat.recordDispatchTurnMessage(t, text, false, entry('k-origin'));

    await runAgentTurn(makeDeps(), turnInput(t, text, { userMessagePersisted: true }));
    await runAgentTurn(makeDeps(), turnInput(t, 'Thanks'));

    expect(seen.map((s) => s.origin)).toEqual(['dispatch', 'human']);
  });

  it('[ac:ac-wiadomosc-czlowieka-zeruje-licznik-wy] [section:c82l2zuv] a turn of a person after a held message carries it in its human row and marks it delivered', async () => {
    const t = chat.createThread('t').id;
    for (let i = 0; i < WAKE_LIMIT; i++) {
      chat.recordDispatchTurnMessage(t, `wake ${i}`, false, entry(`pre-${i}`));
    }
    const deliveryDeps = { chatService: chat, activeAdapters, startTurn: async () => {} };
    expect(deliverDispatchMessage(deliveryDeps, { threadId: t, eventKey: 'k-held', content: CONTENT })).toBe('held');

    await runAgentTurn(makeDeps(), turnInput(t, 'Go on'));

    const last = userRows(t).at(-1)!;
    expect(last.origin).toBe('human');
    const text = (JSON.parse(last.content) as { text: string }).text;
    expect(text).toBe(['Go on', renderDispatchMessage(CONTENT)].join('\n\n---\n\n'));
    expect(hoisted.prompts[0]).toContain(renderDispatchMessage(CONTENT));
    const held = db
      .prepare(`SELECT delivered_at FROM chat_dispatch_event WHERE thread_id = ? AND event_key = 'k-held'`)
      .get(t) as { delivered_at: string | null };
    expect(held.delivered_at).not.toBeNull();
    expect(chat.countWakeTurns(t)).toBe(0);
  });

  it('[section:h7z5ejrq] a merged continuation of dispatch entries only is a dispatch row', async () => {
    const t = chat.createThread('t').id;
    chat.enqueueQueued(t, 'update A', null, null, 'dispatch');
    chat.enqueueQueued(t, 'update B', null, null, 'dispatch');

    await runAgentTurn(makeDeps(), turnInput(t, 'Hello'));

    const rows = userRows(t);
    expect(rows.map((r) => r.origin)).toEqual(['human', 'dispatch']);
    expect(JSON.parse(rows[1]!.content)).toEqual({ text: 'update A\n\n---\n\nupdate B' });
  });

  it('[section:h7z5ejrq] a merged continuation with an entry of a person is a human row', async () => {
    const t = chat.createThread('t').id;
    chat.enqueueQueued(t, 'update A', null, null, 'dispatch');
    chat.enqueueQueued(t, 'from a person', null, null, 'human');

    await runAgentTurn(makeDeps(), turnInput(t, 'Hello'));

    const rows = userRows(t);
    expect(rows.map((r) => r.origin)).toEqual(['human', 'human']);
    expect(JSON.parse(rows[1]!.content)).toEqual({ text: 'update A\n\n---\n\nfrom a person' });
  });
});

/**
 * M05 (`zyaxeyh8`, `8yf0ktv2`, `gniy0q4i`): a delivery of a dispatch message
 * to a person's conversation without a running turn answers `turn` and wakes
 * it with a server-ordered turn. The delivery itself is no settle; the wake
 * turn leaves the active-turn registry at its end and settles like every turn,
 * which starts the grace period. After 3 s the unread person conversation
 * without an active turn gets exactly one `thread:attention`.
 */
describe('[ac:ac-wybudzenie-rozmowy-osoby-doreczeniem] a person conversation woken by a dispatch delivery', () => {
  it('emits no thread:attention during the wake turn and exactly one 3 s after the wake turn settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const emitted: WsEvent[] = [];
    const attention = new ThreadAttention({
      db,
      projectId: 'proj',
      projectName: () => 'Project',
      isThreadLive: (id) => activeAdapters.has(id),
      isThreadAwaitingInput: () => false,
      emit: (event) => emitted.push(event),
    });
    chat.setSettleScheduler((id) => attention.schedule(id));
    try {
      const t = chat.createThread('My conversation').id;
      let openGate!: () => void;
      hoisted.gate = new Promise<void>((resolve) => (openGate = resolve));
      const entered = new Promise<void>((resolve) => (hoisted.entered = resolve));

      let turn: Promise<unknown> | null = null;
      const deliveryDeps = {
        chatService: chat,
        activeAdapters,
        startTurn: (threadId: string, prompt: string, onTurnRegistered: () => void) => {
          turn = runAgentTurn(makeDeps(), turnInput(threadId, prompt, { userMessagePersisted: true }));
          onTurnRegistered();
          return turn;
        },
      };
      expect(deliverDispatchMessage(deliveryDeps, { threadId: t, eventKey: 'k-wake', content: CONTENT })).toBe('turn');
      await entered;

      // The wake turn runs: the thread is in the active-turn registry, the
      // delivery started no grace period, and time passing emits nothing.
      expect(activeAdapters.has(t)).toBe(true);
      expect(attention.isPending(t)).toBe(false);
      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 2);
      expect(emitted).toEqual([]);

      // The wake turn ends: its entry leaves the registry and the thread settles.
      openGate();
      await turn;
      expect(activeAdapters.has(t)).toBe(false);
      expect(attention.isPending(t)).toBe(true);
      const settledAt = (
        db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(t) as { last_settled_at: string }
      ).last_settled_at;
      expect(settledAt).not.toBeNull();

      vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1);
      expect(emitted).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        kind: 'thread:attention',
        projectId: 'proj',
        projectName: 'Project',
        threadId: t,
        awaitingInput: false,
        settledAt,
      });

      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
      expect(emitted).toHaveLength(1);
    } finally {
      attention.dispose();
    }
  });
});
