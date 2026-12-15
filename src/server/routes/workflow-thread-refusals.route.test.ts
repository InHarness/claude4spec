import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { chatRouter } from './chat.js';
import { threadsRouter } from './threads.js';
import { errorHandler } from './errors.js';
import type { ActiveAdapter, AgentTurnDeps, AgentTurnInput, PendingInput } from './agent-turn.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';

/**
 * M05 (`hnlgssmw`) — a `workflow` thread has no turns. Every route that starts,
 * queues, answers, aborts or asks in a turn refuses it with
 * `409 WORKFLOW_THREAD_NO_TURN` before a stream opens and before anything is
 * written; plan mode does not exist in it (`PATCH` with `planMode` is
 * `400 PLAN_MODE_UNAVAILABLE`, nothing written).
 */
const rig = vi.hoisted(() => ({ turns: 0 }));

vi.mock('./agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent-turn.js')>();
  return {
    ...actual,
    runAgentTurn: vi.fn(async (_deps: unknown, input: AgentTurnInput) => {
      rig.turns += 1;
      input.onEvent({ type: 'result', sessionId: 's1' } as never);
      input.onEvent({ type: 'done' } as never);
      return { threadId: input.thread.id, answer: '', messages: [] };
    }),
  };
});

const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };

describe('turn routes refuse a workflow thread (M05)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  let pendingInputs: Map<string, PendingInput>;
  let activeAdapters: Map<string, ActiveAdapter>;
  let app: express.Express;
  let wfId: string;

  const messageCount = (id: string) => chat.getMessages(id).length;
  const planModeOf = (id: string) =>
    (db.prepare('SELECT plan_mode FROM chat_thread WHERE id = ?').get(id) as { plan_mode: number }).plan_mode;
  const titleOf = (id: string) =>
    (db.prepare('SELECT title FROM chat_thread WHERE id = ?').get(id) as { title: string | null }).title;
  const threadCount = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

  const expectRefused = (res: request.Response) => {
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('WORKFLOW_THREAD_NO_TURN');
    expect(typeof res.body.error.message).toBe('string');
    // Answered as JSON, never as an opened event stream.
    expect(res.headers['content-type']).toMatch(/json/);
  };

  beforeEach(() => {
    rig.turns = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wf-refusals-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    pendingInputs = new Map();
    activeAdapters = new Map();
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters,
      pendingInputs,
      cwd: dir,
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      contextTypes: ['chat', 'patch', 'pages_reader'],
    } as unknown as AgentTurnDeps;
    app = express()
      .use(express.json())
      .use('/api/chat', chatRouter(deps))
      .use('/api/threads', threadsRouter(deps))
      .use(errorHandler);
    wfId = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-post-api-chat-z-threadid-watku-rodzaj] [entity:post-api-chat] POST /api/chat with a workflow threadId is 409 WORKFLOW_THREAD_NO_TURN without a stream', async () => {
    const before = threadCount();
    const res = await request(app).post('/api/chat').send({ prompt: 'hi', threadId: wfId, planMode: true });
    expectRefused(res);
    expect(rig.turns).toBe(0);
    expect(messageCount(wfId)).toBe(0);
    expect(planModeOf(wfId)).toBe(0);
    expect(threadCount()).toBe(before);
  });

  it('[ac:ac-post-api-chat-queue-threadid-na-watku] [entity:post-api-chat-queue-threadid] POST /api/chat/queue/:threadId on a workflow thread is 409 WORKFLOW_THREAD_NO_TURN with no queue row', async () => {
    const res = await request(app).post(`/api/chat/queue/${wfId}`).send({ prompt: 'later' });
    expectRefused(res);
    expect(chat.countQueued(wfId)).toBe(0);
    expect(chat.listQueued(wfId)).toEqual([]);

    // An agent thread with no turn keeps its own refusal.
    const agent = chat.createThread('a');
    const idle = await request(app).post(`/api/chat/queue/${agent.id}`).send({ prompt: 'later' });
    expect(idle.status).toBe(409);
    expect(idle.body.error.code).toBe('NO_ACTIVE_STREAM');
  });

  it('[ac:ac-post-api-chat-user-input-z-threadid-w] [entity:post-api-chat-user-input] POST /api/chat/user-input with a workflow threadId is 409 WORKFLOW_THREAD_NO_TURN; nothing is consumed or written', async () => {
    const resolve = vi.fn();
    pendingInputs.set('q-1', { resolve, reject: vi.fn(), requestIdsForRequest: 'r-1' } as unknown as PendingInput);
    const res = await request(app)
      .post('/api/chat/user-input')
      .send({ requestId: 'q-1', response: { action: 'accept' }, threadId: wfId });
    expectRefused(res);
    expect(pendingInputs.has('q-1')).toBe(true);
    expect(resolve).not.toHaveBeenCalled();
    expect(messageCount(wfId)).toBe(0);
  });

  it('[ac:ac-post-api-chat-abort-threadid-na-watku] [entity:post-api-chat-abort-threadid] [entity:abort-turn] POST /api/chat/abort/:threadId on a workflow thread is 409 WORKFLOW_THREAD_NO_TURN, not a no-op success', async () => {
    const res = await request(app).post(`/api/chat/abort/${wfId}`).send({});
    expectRefused(res);

    // An idle agent thread is still an idempotent no-op; an unknown one is 404.
    const agent = chat.createThread('a');
    const idle = await request(app).post(`/api/chat/abort/${agent.id}`).send({});
    expect(idle.status).toBe(200);
    expect(idle.body.data.aborted).toBe(false);
    const missing = await request(app).post('/api/chat/abort/nope').send({});
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('THREAD_NOT_FOUND');
  });

  it('[ac:ac-post-api-threads-id-ask-na-watku-rodz] [entity:post-api-threads-id-ask] [entity:ask] POST /api/threads/:id/ask on a workflow thread is 409 WORKFLOW_THREAD_NO_TURN without a message', async () => {
    const res = await request(app).post(`/api/threads/${wfId}/ask`).send({ message: 'what now?' });
    expectRefused(res);
    expect(rig.turns).toBe(0);
    expect(messageCount(wfId)).toBe(0);
  });

  it('[ac:ac-patch-api-threads-id-z-polem-planmode] [entity:patch-api-threads-id] PATCH /api/threads/:id with planMode on a workflow thread is 400 PLAN_MODE_UNAVAILABLE with nothing written', async () => {
    for (const planMode of [true, false]) {
      const res = await request(app).patch(`/api/threads/${wfId}`).send({ title: 'renamed', planMode });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PLAN_MODE_UNAVAILABLE');
      expect(planModeOf(wfId)).toBe(0);
      expect(titleOf(wfId)).toBe('run');
    }
    // A title alone still renames it.
    const renamed = await request(app).patch(`/api/threads/${wfId}`).send({ title: 'renamed' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.title).toBe('renamed');
    expect(renamed.body.data.planMode).toBe(false);
  });

  it('[ac:ac-watek-zalozony-przez-post-api-threads] [entity:post-api-threads] [entity:create-thread] POST /api/threads founds an agent thread only', async () => {
    const plain = await request(app).post('/api/threads').send({ title: 't' });
    expect(plain.status).toBe(201);
    expect(plain.body.data.kind).toBe('agent');
    // No field of the request asks for a workflow thread.
    const asked = await request(app).post('/api/threads').send({ title: 't', kind: 'workflow', thread_kind: 'workflow' });
    expect(asked.status).toBe(201);
    expect(asked.body.data.kind).toBe('agent');
    expect(chat.getThreadKind(asked.body.data.id)).toBe('agent');
  });
});
