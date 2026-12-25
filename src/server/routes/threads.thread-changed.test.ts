import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { threadsRouter } from './threads.js';
import type { AgentTurnDeps } from './agent-turn.js';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import type { ThreadChange, WsEvent } from '../../shared/types.js';

/**
 * M05 (`h0bp59vl`), M49 (`7xmafzkd`): a change of a top-level thread visible on
 * the list is announced in the project room as `thread:changed { threadId,
 * change }` — `created`, `updated` (title, plan mode, attached plan, a new
 * message) and `deleted`. A child thread never announces.
 */
describe('thread:changed — created / updated / deleted of top-level threads', () => {
  let db: Database.Database;
  let chat: ChatService;
  let events: WsEvent[];

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: process.cwd(),
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };
  const changes = (): Array<{ threadId: string; change: ThreadChange }> =>
    events.flatMap((e) => (e.kind === 'thread:changed' ? [{ threadId: e.threadId, change: e.change }] : []));

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    events = [];
    // As `ProjectContext` wires it: the announcer broadcasts to the project room.
    chat.setThreadAnnouncer((threadId, change) => events.push({ kind: 'thread:changed', threadId, change }));
  });
  afterEach(() => db.close());

  it('[ac:ac-zalozenie-watku-top-level-emituje-w-r] POST /api/threads emits created for the new thread', async () => {
    const res = await request(app()).post('/threads').send({ title: 'new' });
    expect(res.status).toBe(201);
    expect(changes()).toEqual([{ threadId: res.body.data.id, change: 'created' }]);
  });

  it('[ac:ac-zalozenie-watku-top-level-emituje-w-r] a consultation thread emits created', async () => {
    const res = await request(app()).post('/threads').send({ entry: 'consultation' });
    expect(res.status).toBe(201);
    expect(changes()).toEqual([{ threadId: res.body.data.id, change: 'created' }]);
  });

  it('[ac:ac-zalozenie-watku-top-level-emituje-w-r] a thread founded outside the route (terminal, workflow, artifact) emits created', () => {
    const terminal = chat.createThread(null, { contextType: 'chat' });
    const wf = chat.createThread('run', {
      threadKind: 'workflow',
      workflowRunPin: { runPath: 'runs/r1.json', workflow: 'plan-execution', input: {} },
    });
    expect(changes()).toEqual([
      { threadId: terminal.id, change: 'created' },
      { threadId: wf.id, change: 'created' },
    ]);
  });

  it('[ac:ac-zmiana-watku-top-level-wiadomosc-tytu] PATCH title and plan mode emit updated', async () => {
    const t = chat.createThread('t', { contextType: 'chat' });
    events = [];
    const title = await request(app()).patch(`/threads/${t.id}`).send({ title: 'renamed' });
    expect(title.status).toBe(200);
    expect(changes()).toEqual([{ threadId: t.id, change: 'updated' }]);
    events = [];
    const plan = await request(app()).patch(`/threads/${t.id}`).send({ planMode: true });
    expect(plan.status).toBe(200);
    expect(changes()).toEqual([{ threadId: t.id, change: 'updated' }]);
  });

  it('[ac:ac-zmiana-watku-top-level-wiadomosc-tytu] a new message and an attached plan emit updated', () => {
    const t = chat.createThread('t');
    events = [];
    chat.addMessage(t.id, 'user', 'hello');
    chat.attachPlanToThread(t.id, 'p.md');
    expect(changes()).toEqual([
      { threadId: t.id, change: 'updated' },
      { threadId: t.id, change: 'updated' },
    ]);
  });

  it('[ac:ac-zmiana-watku-top-level-wiadomosc-tytu] a refused PATCH emits nothing', async () => {
    const res = await request(app()).patch('/threads/missing').send({ title: 'x' });
    expect(res.status).not.toBe(200);
    expect(changes()).toEqual([]);
  });

  it('[ac:ac-usuniecie-watku-top-level-emituje-w-r] DELETE /api/threads/:id emits deleted', async () => {
    const t = chat.createThread('t');
    events = [];
    const res = await request(app()).delete(`/threads/${t.id}`);
    expect(res.status).toBe(200);
    expect(changes()).toEqual([{ threadId: t.id, change: 'deleted' }]);
  });

  it('[ac:ac-usuniecie-watku-top-level-emituje-w-r] DELETE of an unknown thread emits nothing', async () => {
    const res = await request(app()).delete('/threads/missing');
    expect(res.status).not.toBe(200);
    expect(changes()).toEqual([]);
  });

  it('a child thread never emits thread:changed — founded, written to, renamed or deleted', () => {
    const parent = chat.createThread('run', {
      threadKind: 'workflow',
      workflowRunPin: { runPath: 'runs/r1.json', workflow: 'plan-execution', input: {} },
    });
    events = [];
    const sub = chat.createThread('builder', {
      parentThreadId: parent.id,
      workflowStepPin: { runPath: 'runs/r1.json', node: 'builder', path: 'builder' },
    });
    chat.addMessage(sub.id, 'user', 'hi');
    chat.updateTitle(sub.id, 'renamed');
    chat.updateThreadSettings(sub.id, { planMode: true });
    chat.attachPlanToThread(sub.id, 'p.md');
    chat.deleteThread(sub.id);
    expect(changes()).toEqual([]);
  });

  it('without an announcer nothing is emitted and writes still work', () => {
    chat.setThreadAnnouncer(null);
    const t = chat.createThread('t');
    chat.addMessage(t.id, 'user', 'hi');
    chat.deleteThread(t.id);
    expect(changes()).toEqual([]);
  });
});
