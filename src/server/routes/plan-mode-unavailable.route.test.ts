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
import { contextTypesFor } from '../services/chat-context.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';
import { validateContextTypeRegistry } from '../services/context-types/registry.js';
import type { ChatThread } from '../../shared/entities.js';

/**
 * 2.1.89 (M05 `yazwev1g`, M44 `zvy49ysg`, unit code-reader-context) — posture
 * `niedostępna` refuses plan mode on input. `POST /api/chat` and
 * `PATCH /api/threads/:id` answer `400 PLAN_MODE_UNAVAILABLE` for `planMode: true`
 * in a thread of such a value (`code_reader`), the flag stays `0` and no turn
 * starts; `ChatThread.planPosture` carries the row's posture to the client.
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

describe('plan mode refused for posture `niedostępna` (2.1.89)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;

  /** A project with `code-root` (its registry: `pages_reader`, `code_reader`), or a spec project. */
  const app = (contextTypes: string[] = ['pages_reader', 'code_reader']) => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map<string, ActiveAdapter>(),
      pendingInputs: new Map<string, PendingInput>(),
      cwd: dir,
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      contextTypes,
    } as unknown as AgentTurnDeps;
    return express()
      .use(express.json())
      .use('/api/chat', chatRouter(deps))
      .use('/api/threads', threadsRouter(deps))
      .use(errorHandler);
  };
  const planModeOf = (id: string) =>
    (db.prepare('SELECT plan_mode FROM chat_thread WHERE id = ?').get(id) as { plan_mode: number }).plan_mode;
  const threadCount = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

  beforeEach(() => {
    rig.turns = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-plan-unavailable-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-planmode-true-w-watku-wartosci-o-post] [entity:post-api-chat] [entity:chat-request] planMode: true in a code_reader thread is 400 PLAN_MODE_UNAVAILABLE and the thread flag stays 0', async () => {
    const t = chat.createThread('reader', { contextType: 'code_reader' });
    const res = await request(app()).post('/api/chat').send({ prompt: 'hi', threadId: t.id, planMode: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PLAN_MODE_UNAVAILABLE');
    expect(typeof res.body.error.message).toBe('string');
    expect(res.headers['content-type']).toMatch(/json/);
    expect(planModeOf(t.id)).toBe(0);
    expect(rig.turns).toBe(0);

    // A new thread whose `domyślny` value is `code_reader`: refused before it is founded.
    const before = threadCount();
    const fresh = await request(app()).post('/api/chat').send({ prompt: 'hi', planMode: true });
    expect(fresh.status).toBe(400);
    expect(fresh.body.error.code).toBe('PLAN_MODE_UNAVAILABLE');
    expect(threadCount()).toBe(before);
    expect(rig.turns).toBe(0);

    // `planMode: false` (or absent) is a normal turn.
    const ok = await request(app()).post('/api/chat').send({ prompt: 'hi', threadId: t.id, planMode: false });
    expect(ok.status).toBe(200);
    expect(rig.turns).toBe(1);
    expect(planModeOf(t.id)).toBe(0);
  });

  it('[entity:post-api-chat] a value whose posture knows plan mode still takes planMode: true per turn', async () => {
    const t = chat.createThread('chat', { contextType: 'chat' });
    const res = await request(app(['chat', 'pages_reader'])).post('/api/chat').send({ prompt: 'hi', threadId: t.id, planMode: true });
    expect(res.status).toBe(200);
    expect(planModeOf(t.id)).toBe(1);
  });

  it('[entity:patch-api-threads-id] [entity:patch-thread-request] PATCH planMode: true on a code_reader thread is 400 PLAN_MODE_UNAVAILABLE with nothing written; false and the title pass', async () => {
    const t = chat.createThread('reader', { contextType: 'code_reader' });
    const refused = await request(app()).patch(`/api/threads/${t.id}`).send({ title: 'renamed', planMode: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('PLAN_MODE_UNAVAILABLE');
    expect(planModeOf(t.id)).toBe(0);
    expect(chat.getThreadMeta(t.id)?.title).toBe('reader');

    const off = await request(app()).patch(`/api/threads/${t.id}`).send({ planMode: false });
    expect(off.status).toBe(200);
    expect(off.body.data.planMode).toBe(false);
    const renamed = await request(app()).patch(`/api/threads/${t.id}`).send({ title: 'renamed' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.title).toBe('renamed');

    // A `chat` thread toggles plan mode as before.
    const c = chat.createThread('chat', { contextType: 'chat' });
    const on = await request(app(['chat', 'pages_reader'])).patch(`/api/threads/${c.id}`).send({ planMode: true });
    expect(on.status).toBe(200);
    expect(on.body.data.planMode).toBe(true);
    expect(planModeOf(c.id)).toBe(1);
    // Neither field → VALIDATION, as before.
    expect((await request(app()).patch(`/api/threads/${c.id}`).send({})).status).toBe(400);
  });

  it('[entity:chat-thread] planPosture rides the list projection and the detail: tracks, pinned, unavailable from the row', async () => {
    const c = chat.createThread('chat', { contextType: 'chat' });
    const a = chat.createThread('pages_reader', { contextType: 'pages_reader' });
    const r = chat.createThread('reader', { contextType: 'code_reader' });
    const list = await request(app(['chat', 'patch', 'pages_reader', 'code_reader'])).get('/api/threads');
    expect(list.status).toBe(200);
    const rows = (list.body.data.threads ?? list.body.data) as ChatThread[];
    const posture = (id: string) => rows.find((t) => t.id === id)?.planPosture;
    expect(posture(c.id)).toBe('tracks');
    expect(posture(a.id)).toBe('pinned');
    expect(posture(r.id)).toBe('unavailable');
    const detail = await request(app()).get(`/api/threads/${r.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.planPosture).toBe('unavailable');
    expect(detail.body.data.planMode).toBe(false);
  });

  it('[ac:ac-rejestr-typow-kontekstu-projektu-spec] [ac:ac-w-projekcie-typu-skill-rejestr-typow] [ac:ac-w-projekcie-typu-writing-style-rejest] [section:3f5ej79s] the Specification registry is chat, patch, pages_reader; skill: chat, patch, pages_reader; writing-style carries pages_reader; no registry has ask', () => {
    const registryOf = (slug: string) => {
      const type = HOST_PROJECT_TYPE_ENTRIES.find((t) => t.slug === slug)!;
      expect(type, slug).toBeDefined();
      return contextTypesFor(new Set(typeItemsOf(type)));
    };
    // 2.1.176 (M44 `3f5ej79s`): `pages_reader` replaces the retired `ask`, without an alias.
    expect(registryOf('spec')).toEqual(['chat', 'patch', 'pages_reader']);
    // 2.2.8 (brief §1.4, §3.1): the `patch` row requires `patches`, which the
    // skill type has, so the skill registry carries `patch` too.
    expect(registryOf('skill')).toEqual(['chat', 'patch', 'pages_reader']);
    expect(registryOf('writing-style')).toContain('pages_reader');
    for (const type of HOST_PROJECT_TYPE_ENTRIES) {
      expect(contextTypesFor(new Set(typeItemsOf(type))) as string[], type.slug).not.toContain('ask');
    }
    // 2.1.89: only the Codebase type (M61) carries `code-root`; every other host registry stays without `code_reader`.
    for (const type of HOST_PROJECT_TYPE_ENTRIES.filter((t) => t.slug !== 'codebase')) {
      expect(contextTypesFor(new Set(typeItemsOf(type))), type.slug).not.toContain('code_reader');
    }
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
  });
});
