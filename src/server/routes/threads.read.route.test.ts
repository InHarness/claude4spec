import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { threadsRouter } from './threads.js';
import { errorHandler } from './errors.js';
import type { AgentTurnDeps } from './agent-turn.js';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import type { ThreadChange } from '../../shared/types.js';

const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
const STEP_PIN = { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' };

/**
 * M05 (`7jn1p21d`, `h0bp59vl`, `o4xar7b1`) — `POST /api/threads/:id/read`:
 * upserts the thread's read state, answers `{ data: ThreadReadState }`, leaves
 * the thread row (`updatedAt`) untouched, announces `thread:changed` with
 * `change: read`, and refuses an unknown id or a child thread with 404.
 */
describe('POST /api/threads/:id/read', () => {
  let db: Database.Database;
  let chat: ChatService;
  let clock: number;
  let announced: Array<{ threadId: string; change: ThreadChange }>;
  let app: express.Express;

  const tick = () => {
    clock += 1000;
  };
  const row = async (id: string) => {
    const res = await request(app).get('/api/threads?limit=100');
    expect(res.status).toBe(200);
    return (res.body.data as Array<{ id: string; updatedAt: string; hasUnread: boolean }>).find((r) => r.id === id);
  };

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    clock = Date.parse('2026-12-10T18:00:00.000Z');
    chat = new ChatService(db, () => false, () => false, () => new Date(clock));
    announced = [];
    chat.setThreadAnnouncer((threadId, change) => announced.push({ threadId, change }));
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: process.cwd(),
      roots: [],
    } as unknown as AgentTurnDeps;
    app = express().use(express.json()).use('/api/threads', threadsRouter(deps)).use(errorHandler);
  });
  afterEach(() => db.close());

  it('[entity:post-api-threads-id-read] answers 200 { data: ThreadReadState } and upserts last_read_at on every call', async () => {
    const t = chat.createThread('conversation');
    tick();
    const first = await request(app).post(`/api/threads/${t.id}/read`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ data: { threadId: t.id, lastReadAt: '2026-12-10T18:00:01.000Z' } });
    tick();
    const second = await request(app).post(`/api/threads/${t.id}/read`);
    expect(second.status).toBe(200);
    expect(second.body.data).toEqual({ threadId: t.id, lastReadAt: '2026-12-10T18:00:02.000Z' });
    const rows = db.prepare('SELECT thread_id, last_read_at FROM chat_thread_read').all();
    expect(rows).toEqual([{ thread_id: t.id, last_read_at: '2026-12-10T18:00:02.000Z' }]);
  });

  it('[entity:post-api-threads-id-read] answers 404 NOT_FOUND for an unknown id and for a child thread, writing nothing and announcing nothing', async () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf.id, workflowStepPin: STEP_PIN });
    announced = [];
    for (const id of ['ghost', sub.id]) {
      const res = await request(app).post(`/api/threads/${id}/read`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM chat_thread_read').get()).toEqual({ n: 0 });
    expect(announced).toEqual([]);
  });

  it('[entity:chat-thread] [entity:get-api-threads-id] GET /api/threads/:id carries neither childThreads nor spawnedByToolUseId', async () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf.id, workflowStepPin: STEP_PIN });
    const t = chat.createThread('conversation');
    for (const id of [wf.id, sub.id, t.id]) {
      const res = await request(app).get(`/api/threads/${id}`);
      expect(res.status).toBe(200);
      expect(res.body.data).not.toHaveProperty('childThreads');
      expect(res.body.data).not.toHaveProperty('spawnedByToolUseId');
    }
    const child = await request(app).get(`/api/threads/${sub.id}`);
    expect(child.body.data.parentThreadId).toBe(wf.id);
  });

  it('[ac:ac-post-api-threads-id-read-nie-zmienia] does not change the thread updatedAt in the GET /api/threads row', async () => {
    const t = chat.createThread('conversation');
    chat.markThreadSettled(t.id);
    const before = await row(t.id);
    tick();
    tick();
    expect((await request(app).post(`/api/threads/${t.id}/read`)).status).toBe(200);
    const after = await row(t.id);
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(after?.hasUnread).toBe(false);
  });

  it('[ac:ac-post-api-threads-id-read-emituje-w-ro] announces thread:changed with change read in the project room', async () => {
    const t = chat.createThread('conversation');
    announced = [];
    expect((await request(app).post(`/api/threads/${t.id}/read`)).status).toBe(200);
    expect(announced).toEqual([{ threadId: t.id, change: 'read' }]);
  });

  it('[ac:ac-wiersz-get-api-threads-watku-ktorego] a thread whose turn settled after the last read has hasUnread: true', async () => {
    const t = chat.createThread('conversation');
    chat.markThreadSettled(t.id);
    tick();
    expect((await request(app).post(`/api/threads/${t.id}/read`)).status).toBe(200);
    expect((await row(t.id))?.hasUnread).toBe(false);
    tick();
    chat.markThreadSettled(t.id);
    expect((await row(t.id))?.hasUnread).toBe(true);
  });
});
