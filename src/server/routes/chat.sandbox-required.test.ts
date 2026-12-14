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
 * 2.1.167 (M05 `gb3hn349`, `lr7b5blv`, endpoint `post-api-chat`) — `POST /api/chat`
 * has no pre-dispatch sandbox gate any more. No turn switches the hard sandbox on
 * and none requires it, so a turn whose base (`cwd`) stands on its deny-list, on
 * an architecture without a native sandbox in its static capability, opens its
 * stream like any other — whatever the thread's row keeps.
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

describe('POST /api/chat — base on the deny-list, no native sandbox: no refusal (2.1.167)', () => {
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
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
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

  it('a new thread with the project base on the deny-list, on an architecture without a native sandbox, opens its stream', async () => {
    writeDisallowed([dir]);
    rig.pathScope = false;

    const res = await request(app()).post('/api/chat').send({ prompt: 'hello' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(res.text).not.toContain('SANDBOX_REQUIRED');
    expect(rig.turns).toBe(1);
  });

  for (const contextType of ['chat', 'code_reader'] as const) {
    it(`an existing ${contextType} thread with the project base on the deny-list, on an architecture without a native sandbox, opens its stream`, async () => {
      writeDisallowed([dir]);
      rig.pathScope = false;
      const thread = chat.createThread(null, { contextType });

      const res = await request(app()).post('/api/chat').send({ prompt: 'hello', threadId: thread.id });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      expect(rig.turns).toBe(1);
    });
  }
});
