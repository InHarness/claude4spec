import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { threadsRouter } from './threads.js';
import { plansRouter } from './plans.js';
import { errorHandler } from './errors.js';
import type { AgentTurnDeps } from './agent-turn.js';
import { ChatService } from '../services/chat.js';
import type { PlanService } from '../services/plan.js';
import { runMigrations } from '../db/migrate.js';

/**
 * M05 (`vxt6l2bs`) over REST — `GET /api/threads` (operation `list_threads`)
 * takes only top-level `agent` threads (no workflow thread, no child), and
 * `GET /api/plans/:planId/last-thread` takes only top-level threads; `DELETE /api/threads/:id`
 * of a workflow thread cascades to its sub-threads.
 */
const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
const STEP_PIN = { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' };
const REVIEW_PIN = { runPath: RUN_PIN.runPath, node: 'reviewer', path: 'reviewer' };

describe('thread lists and cascade over REST (M05)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let app: express.Express;
  let agent: string;
  let wf: string;
  let reviewer: string;
  let sub: string;

  const exists = (id: string) => !!db.prepare('SELECT 1 FROM chat_thread WHERE id = ?').get(id);

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: process.cwd(),
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      contextTypes: ['chat', 'patch', 'pages_reader'],
    } as unknown as AgentTurnDeps;
    // `last-thread` is a pass-through to the chat service; the rest of PlanService is not reached.
    const plan = { findLastThreadIdForPlan: (p: string) => chat.findLastThreadIdForPlan(p) } as unknown as PlanService;
    app = express()
      .use(express.json())
      .use('/api/threads', threadsRouter(deps))
      .use('/api/plans', plansRouter(plan))
      .use(errorHandler);
    agent = chat.createThread('conversation').id;
    wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf, workflowStepPin: STEP_PIN, planPath: 'p.md' }).id;
    reviewer = chat.createThread('reviewer', { contextType: 'chat', parentThreadId: wf, workflowStepPin: REVIEW_PIN, planPath: 'p.md' }).id;
  });
  afterEach(() => db.close());

  it('[section:vxt6l2bs] [entity:chat-thread-meta] GET /api/threads carries only top-level agent threads, every row of kind agent; the workflow thread is not there, a delegated thread is', async () => {
    const delegated = chat.createThread('delegated', { contextType: 'chat', delegatedBy: `ws/proj/${agent}` }).id;
    const res = await request(app).get('/api/threads?limit=100');
    expect(res.status).toBe(200);
    const rows = res.body.data as Array<{ id: string; kind: string; parentThreadId: string | null }>;
    expect(rows.map((r) => r.id).sort()).toEqual([agent, delegated].sort());
    expect(rows.map((r) => r.id)).not.toContain(wf);
    for (const r of rows) expect(r).toMatchObject({ kind: 'agent', parentThreadId: null });
  });

  it('[ac:ac-podwatek-workflow-nie-pojawia-sie-w-g] GET /api/threads carries no workflow sub-thread', async () => {
    const res = await request(app).get('/api/threads?limit=100');
    const listed = (res.body.data as Array<{ id: string }>).map((r) => r.id);
    expect(listed).not.toContain(sub);
    expect(listed).not.toContain(reviewer);
  });

  it('[entity:get-api-plans-planid-last-thread] GET /api/plans/:planId/last-thread skips the workflow sub-threads that carry the plan', async () => {
    const none = await request(app).get('/api/plans/p.md/last-thread');
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual({ threadId: null });
    chat.attachPlanToThread(agent, 'p.md');
    const one = await request(app).get('/api/plans/p.md/last-thread');
    expect(one.body.data).toEqual({ threadId: agent });
  });

  it('[ac:ac-watek-zlecony-z-plan-path-moze-byc-os] a delegated thread with plan_path is top-level, so it can be the last thread of the plan', async () => {
    const delegated = chat.createThread('delegated', { contextType: 'chat', delegatedBy: `ws/proj/${agent}`, planPath: 'p.md' }).id;
    const res = await request(app).get('/api/plans/p.md/last-thread');
    expect(res.body.data).toEqual({ threadId: delegated });
  });

  it('[entity:delete-api-threads-id] DELETE /api/threads/:id of a workflow thread sweeps its sub-threads', async () => {
    chat.addMessage(sub, 'user', 'step prompt');
    const res = await request(app).delete(`/api/threads/${wf}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ deleted: true });
    expect(exists(wf)).toBe(false);
    expect(exists(sub)).toBe(false);
    expect(exists(reviewer)).toBe(false);
    expect(exists(agent)).toBe(true);
  });

  it('[entity:delete-api-threads-id] DELETE /api/threads/:id of an agent thread leaves the workflow thread and its sub-threads', async () => {
    const res = await request(app).delete(`/api/threads/${agent}`);
    expect(res.status).toBe(200);
    expect(exists(agent)).toBe(false);
    expect(exists(wf)).toBe(true);
    expect(exists(sub)).toBe(true);
    expect(exists(reviewer)).toBe(true);
    expect((await request(app).delete(`/api/threads/${agent}`)).status).toBe(404);
  });
});
