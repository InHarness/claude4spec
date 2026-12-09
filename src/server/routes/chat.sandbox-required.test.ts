import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { chatRouter } from './chat.js';
import type { ActiveAdapter, AgentTurnDeps, AgentTurnInput, PendingInput } from './agent-turn.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';

/**
 * 2.1.89 (M05 `lr7b5blv`, endpoint `post-api-chat`) — the pre-dispatch sandbox
 * gate of `POST /api/chat`. A turn whose base (`cwd`) stands on its deny-list,
 * on an architecture without a native sandbox in its static capability, is
 * refused `400 SANDBOX_REQUIRED` before the stream opens.
 */
const rig = vi.hoisted(() => ({ pathScope: true, turns: 0 }));

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    architectureCapabilities: (arch: Parameters<typeof actual.architectureCapabilities>[0]) => ({
      ...actual.architectureCapabilities(arch),
      pathScope: rig.pathScope,
    }),
  };
});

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

describe('POST /api/chat — base on the deny-list needs a native sandbox (2.1.89)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map<string, ActiveAdapter>(),
      pendingInputs: new Map<string, PendingInput>(),
      cwd: dir,
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/api/chat', chatRouter(deps));
  };
  const writeDisallowed = (paths: string[]) => {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ agent: { disallowedPaths: paths } }));
  };

  beforeEach(() => {
    rig.pathScope = true;
    rig.turns = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-sandbox-required-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-tura-z-baza-projektu-na-liscie-odmow] a turn with the project base on the deny-list, on an architecture without a native sandbox, gets 400 SANDBOX_REQUIRED before the stream opens', async () => {
    writeDisallowed([dir]);
    rig.pathScope = false;

    const res = await request(app()).post('/api/chat').send({ prompt: 'hello' });

    expect(res.status).toBe(400);
    // A JSON refusal, not an event stream: the stream never opened.
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.error).toMatchObject({ code: 'SANDBOX_REQUIRED' });
    expect(res.body.error.message).toContain('This conversation needs a hard file sandbox (seatbelt or bubblewrap) to run its agent.');
    // No turn was dispatched, and no empty thread is left behind.
    expect(rig.turns).toBe(0);
    expect(chat.listThreads().length).toBe(0);
  });

  it('[ac:ac-tura-z-baza-projektu-na-liscie-odmow] the gate needs both halves — base on the deny-list AND no native sandbox', async () => {
    // A native sandbox in the static capability: the turn streams.
    writeDisallowed([dir]);
    rig.pathScope = true;
    const withSandbox = await request(app()).post('/api/chat').send({ prompt: 'hello' });
    expect(withSandbox.status).toBe(200);
    expect(withSandbox.headers['content-type']).toMatch(/text\/event-stream/);

    // No native sandbox, but the base is not on the deny-list (a carve-out inside it is not the base).
    writeDisallowed([path.join(dir, 'secret')]);
    rig.pathScope = false;
    const noBase = await request(app()).post('/api/chat').send({ prompt: 'hello' });
    expect(noBase.status).toBe(200);
    expect(rig.turns).toBe(2);
  });

  it('[ac:ac-tura-z-baza-projektu-na-liscie-odmow-2] 2.1.130 (M05 `gb3hn349`): a thread whose row keeps no built-in group is exempt — base on the deny-list, no native sandbox, and the stream still opens', async () => {
    writeDisallowed([dir]);
    rig.pathScope = false;
    // `code_reader` keeps no built-in group (`Grupy wbudowane: —`).
    const thread = chat.createThread(null, { contextType: 'code_reader' });

    const res = await request(app()).post('/api/chat').send({ prompt: 'hello', threadId: thread.id });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(rig.turns).toBe(1);
  });

  it('[ac:ac-tura-z-baza-projektu-na-liscie-odmow] 2.1.130 (M05 `gb3hn349`): an existing thread whose row keeps a built-in group stays under the requirement', async () => {
    writeDisallowed([dir]);
    rig.pathScope = false;
    const thread = chat.createThread(null, { contextType: 'chat' });

    const res = await request(app()).post('/api/chat').send({ prompt: 'hello', threadId: thread.id });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'SANDBOX_REQUIRED' });
    expect(rig.turns).toBe(0);
  });
});
