import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import type { UserInputRequest, UserInputResponse } from '@inharness-ai/agent-adapters';

/**
 * M05 (`7jn1p21d`, `1ia670sq`, `h0bp59vl`), M49 (`7xmafzkd`): the settle of a
 * turn and the `turn-started` / `turn-settled` announcements.
 *
 * - A turn starts when its entry is added to the active-turn registry, and
 *   again when an agent question gets the answer the turn goes on with.
 * - A turn settles when its entry leaves the registry and when it writes an
 *   agent question: `chat_thread.last_settled_at` is written and
 *   `thread:changed { change: 'turn-settled' }` announced.
 * - A child thread records and announces nothing.
 *
 * Drives the REAL `runAgentTurn` with only the adapter faked; the chat service
 * stand-in delegates the settle and the announcements to a real `ChatService`.
 */
const QUESTION = {
  requestId: 'q-1',
  source: 'model-tool',
  origin: 'claude-code',
  questions: [{ question: 'Which module first?', options: [{ label: 'M05' }] }],
} as unknown as UserInputRequest;

const hoisted = vi.hoisted(() => ({
  ask: false,
  onAsk: null as null | (() => void),
}));

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    createAdapter: () => ({
      abort: () => {},
      execute: async function* execute(opts: Record<string, unknown>) {
        const onUserInput = opts.onUserInput as ((r: UserInputRequest) => Promise<UserInputResponse>) | undefined;
        if (hoisted.ask && onUserInput) {
          hoisted.onAsk?.();
          await onUserInput(QUESTION);
        }
        yield { type: 'text_delta', text: 'Done.' };
        yield { type: 'result', sessionId: 's1' };
      },
    }),
  };
});

import { runAgentTurn, type ActiveAdapter, type AgentTurnDeps, type AgentTurnInput, type PendingInput } from './agent-turn.js';
import { createHeadlessUserInputHandler } from './headless-user-input.js';
import { chatRouter } from './chat.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';
import type { ThreadChange } from '../../shared/types.js';

let db: Database.Database;
let chat: ChatService;
let changes: Array<{ threadId: string; change: ThreadChange; live: boolean }>;
let activeAdapters: Map<string, ActiveAdapter>;
let clockMs: number;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  clockMs = Date.parse('2026-12-10T18:00:00.000Z');
  activeAdapters = new Map();
  chat = new ChatService(db, (id) => activeAdapters.has(id), () => false, () => new Date(clockMs));
  changes = [];
  chat.setThreadAnnouncer((threadId, change) =>
    changes.push({ threadId, change, live: activeAdapters.has(threadId) }),
  );
  hoisted.ask = false;
  hoisted.onAsk = null;
});
afterEach(() => db.close());

const turnChanges = () => changes.filter((c) => c.change === 'turn-started' || c.change === 'turn-settled');
const settledAt = (id: string) =>
  (db.prepare(`SELECT last_settled_at FROM chat_thread WHERE id = ?`).get(id) as { last_settled_at: string | null })
    .last_settled_at;
const listRow = (id: string) => chat.listThreads(100).find((r) => r.id === id)!;

/** The fake chat service of a real turn; the settle and the announcements go to the real one. */
function makeDeps() {
  let nextId = 1;
  const chatService = {
    addMessage: () => ({ id: nextId++ }),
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
    popAllQueued: () => [],
    isConsultationThread: () => false,
    settleTurn: (id: string) => chat.settleTurn(id),
    announceTurnStarted: (id: string) => chat.announceTurnStarted(id),
  };
  const deps = {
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
  return { deps, chatService };
}

function turnInput(threadId: string): AgentTurnInput {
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
    } as unknown as AgentTurnInput['thread'],
    prompt: 'Go',
    model: 'claude-opus-5' as unknown as AgentTurnInput['model'],
    architectureConfig: {},
    requestId: 'r1',
    consoleObserver: null,
    onEvent: () => {},
  };
}

describe('runAgentTurn — turn start and settle of a top-level thread', () => {
  it('[ac:ac-start-tury-w-watku-top-level-emituje] adding the registry entry announces turn-started', async () => {
    const t = chat.createThread('t');
    changes = [];
    const { deps } = makeDeps();

    await runAgentTurn(deps, turnInput(t.id));

    expect(turnChanges()[0]).toEqual({ threadId: t.id, change: 'turn-started', live: true });
  });

  it('[ac:ac-spoczecie-tury-znikniecie-wpisu-watku] the entry leaving the registry writes last_settled_at', async () => {
    const t = chat.createThread('t');
    expect(settledAt(t.id)).toBeNull();
    const { deps } = makeDeps();

    await runAgentTurn(deps, turnInput(t.id));

    expect(activeAdapters.has(t.id)).toBe(false);
    expect(settledAt(t.id)).toBe('2026-12-10T18:00:00.000Z');
  });

  it('[ac:ac-spoczecie-tury-w-watku-top-level-emit] the settle announces turn-settled once the entry is gone', async () => {
    const t = chat.createThread('t');
    changes = [];
    const { deps } = makeDeps();

    await runAgentTurn(deps, turnInput(t.id));

    expect(turnChanges()).toEqual([
      { threadId: t.id, change: 'turn-started', live: true },
      { threadId: t.id, change: 'turn-settled', live: false },
    ]);
  });

  it('[ac:ac-tura-ktora-spoczywa-gdy-zaden-klient] a headless turn nobody watches leaves the thread unread', async () => {
    const t = chat.createThread('t');
    chat.markThreadRead(t.id);
    expect(listRow(t.id).hasUnread).toBe(false);
    clockMs += 1000;
    const { deps, chatService } = makeDeps();

    await runAgentTurn(deps, {
      ...turnInput(t.id),
      headless: true,
      onUserInput: createHeadlessUserInputHandler({ chat: chatService as never, threadId: t.id, activeAdapters }),
    });

    expect(listRow(t.id).hasUnread).toBe(true);
  });

  it('[ac:ac-zadanie-pytania-przez-agenta-zapisuje] an agent question in a headless turn settles the turn while it still lives; the answer starts it again', async () => {
    const t = chat.createThread('t');
    changes = [];
    hoisted.ask = true;
    hoisted.onAsk = () => {
      clockMs += 1000;
    };
    const { deps, chatService } = makeDeps();
    const handler = createHeadlessUserInputHandler({ chat: chatService as never, threadId: t.id, activeAdapters });
    let settledWhileLive: string | null = null;

    await runAgentTurn(deps, {
      ...turnInput(t.id),
      headless: true,
      onUserInput: async (q) => {
        const answer = await handler(q);
        settledWhileLive = activeAdapters.has(t.id) ? settledAt(t.id) : null;
        clockMs += 1000;
        return answer;
      },
    });

    expect(settledWhileLive).toBe('2026-12-10T18:00:01.000Z');
    expect(turnChanges()).toEqual([
      { threadId: t.id, change: 'turn-started', live: true },
      { threadId: t.id, change: 'turn-settled', live: true },
      { threadId: t.id, change: 'turn-started', live: true },
      { threadId: t.id, change: 'turn-settled', live: false },
    ]);
    expect(settledAt(t.id)).toBe('2026-12-10T18:00:02.000Z');
  });
});

/** M05 (`4paokjdg`): the only child thread — a workflow sub-thread under a workflow thread. */
function workflowSubThread() {
  const parent = chat.createThread('run', {
    threadKind: 'workflow',
    workflowRunPin: { runPath: `runs/${Math.random().toString(36).slice(2)}.json`, workflow: 'plan-execution', input: null },
  });
  return chat.createThread('builder', {
    parentThreadId: parent.id,
    workflowStepPin: { runPath: 'runs/r1.json', node: 'builder', path: 'builder' },
  });
}

describe('ChatService — settle and turn announcements', () => {
  it('settleTurn of a top-level thread writes last_settled_at and announces turn-settled', () => {
    const t = chat.createThread('t');
    changes = [];
    chat.settleTurn(t.id);
    expect(settledAt(t.id)).toBe('2026-12-10T18:00:00.000Z');
    expect(changes).toEqual([{ threadId: t.id, change: 'turn-settled', live: false }]);
    expect(listRow(t.id).hasUnread).toBe(true);
  });

  it('a child thread records and announces nothing on start or settle', () => {
    const sub = workflowSubThread();
    changes = [];
    chat.announceTurnStarted(sub.id);
    chat.settleTurn(sub.id);
    expect(settledAt(sub.id)).toBeNull();
    expect(changes).toEqual([]);
  });

  it('an unknown thread (deleted mid-turn) is a no-op', () => {
    expect(() => chat.settleTurn('ghost')).not.toThrow();
    expect(() => chat.announceTurnStarted('ghost')).not.toThrow();
    expect(changes).toEqual([]);
  });
});

describe('POST /api/chat/user-input — the answer resumes the turn', () => {
  const TURN_REQUEST_ID = 'turn-req-1';
  const ANSWER = { action: 'accept', answers: { 'Which module first?': 'M05' } } as unknown as UserInputResponse;

  const setup = (threadId: string) => {
    activeAdapters.set(threadId, {
      requestId: TURN_REQUEST_ID,
      adapter: { abort: () => {} } as unknown as ActiveAdapter['adapter'],
      emitter: new EventEmitter(),
      replay: { turnStart: { type: 'turn_start', prompt: 'hi' }, events: [], bytes: 0 } as unknown as ActiveAdapter['replay'],
      emit: () => {},
    } as ActiveAdapter);
    const resolved: UserInputResponse[] = [];
    const pendingInputs = new Map<string, PendingInput>([
      ['q-1', { resolve: (r) => resolved.push(r), reject: () => {}, requestIdsForRequest: TURN_REQUEST_ID }],
    ]);
    const deps = {
      chatService: chat,
      activeAdapters,
      pendingInputs,
      cwd: process.cwd(),
      roots: [],
    } as unknown as AgentTurnDeps;
    return { app: express().use(express.json()).use('/chat', chatRouter(deps)), resolved };
  };

  it('[ac:ac-start-tury-w-watku-top-level-emituje] answering the agent question announces turn-started for the thread of the turn', async () => {
    const t = chat.createThread('t');
    const { app, resolved } = setup(t.id);
    changes = [];

    const res = await request(app).post('/chat/user-input').send({ requestId: 'q-1', response: ANSWER, threadId: t.id });

    expect(res.status).toBe(200);
    expect(resolved).toEqual([ANSWER]);
    expect(turnChanges()).toEqual([{ threadId: t.id, change: 'turn-started', live: true }]);
  });

  it('an answer in a child thread announces nothing', async () => {
    const sub = workflowSubThread();
    const { app } = setup(sub.id);
    changes = [];

    const res = await request(app).post('/chat/user-input').send({ requestId: 'q-1', response: ANSWER, threadId: sub.id });

    expect(res.status).toBe(200);
    expect(turnChanges()).toEqual([]);
  });
});
