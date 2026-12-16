import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { chatRouter } from './chat.js';
import { threadsRouter } from './threads.js';
import type { ActiveAdapter, AgentTurnDeps, AgentTurnInput, PendingInput } from './agent-turn.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';

/**
 * 2.1.193 (M46 `hpts6yqk`, `auumb53o`; M05 `abort_turn`) — which stops of the
 * CALLING turn reach the turn it delegated, at the routes:
 *
 *   - a conscious abort (`POST /api/chat/abort/:threadId`) and the deletion of
 *     the calling thread (`DELETE /api/threads/:id`) abort the caller's adapter,
 *     whose turn signal aborts the delegated turn;
 *   - a disconnect of the caller's client (`res` of `POST /api/chat` closed)
 *     fires nothing — both turns keep running.
 *
 * The calling turn is a stand-in for `runAgentTurn` wired as the real one: its
 * registry entry's `adapter.abort()` aborts the turn's own signal, and the
 * delegated turn (a registry entry of another thread) listens to that signal as
 * `runAgentTurn` does with `input.abortSignal` — the reason `caller-abort` set
 * before its own `adapter.abort()`. The real wiring of that listener is tested
 * in `agent-turn.test.ts`.
 */
const turn = vi.hoisted(() => ({
  turnSignal: null as AbortSignal | null,
  delegatedAbort: 0,
  delegated: null as Record<string, unknown> | null,
  release: null as (() => void) | null,
}));

const DELEGATED_THREAD = 'delegated-thread';

vi.mock('./agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent-turn.js')>();
  return {
    ...actual,
    runAgentTurn: vi.fn(async (deps: AgentTurnDeps, input: AgentTurnInput) => {
      const turnAbort = new AbortController();
      turn.turnSignal = turnAbort.signal;
      const done = new Promise<void>((resolve) => {
        turn.release = resolve;
        turnAbort.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      const emitted: unknown[] = [];
      deps.activeAdapters.set(input.thread.id, {
        requestId: input.requestId,
        adapter: { abort: () => turnAbort.abort() },
        emit: (e: unknown) => emitted.push(e),
        parentThreadId: null,
      } as unknown as ActiveAdapter);
      // The delegated turn, running under the caller's signal.
      const delegated: Record<string, unknown> = {
        requestId: 'r-delegated',
        adapter: { abort: () => (turn.delegatedAbort += 1) },
        emit: () => {},
        parentThreadId: null,
      };
      turn.delegated = delegated;
      deps.activeAdapters.set(DELEGATED_THREAD, delegated as unknown as ActiveAdapter);
      turnAbort.signal.addEventListener(
        'abort',
        () => {
          delegated.cascadeReason = 'caller-abort';
          (delegated.adapter as { abort: () => void }).abort();
        },
        { once: true },
      );
      input.onEvent({ type: 'text_delta', text: 'working', isSubagent: false } as never);
      await done;
      deps.activeAdapters.delete(input.thread.id);
      input.onEvent({ type: 'done' } as never);
      return { threadId: input.thread.id, answer: '', messages: [] };
    }),
  };
});

describe('abort of the calling turn and its delegated turn — routes (2.1.193)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  let callerId: string;
  let delegatedId: string;
  let deps: AgentTurnDeps;
  let app: express.Express;
  let server: http.Server;

  beforeEach(async () => {
    turn.turnSignal = null;
    turn.delegatedAbort = 0;
    turn.delegated = null;
    turn.release = null;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-transagent-abort-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    callerId = chat.createThread('caller').id;
    delegatedId = chat.createThread('delegated', { contextType: 'chat', delegatedBy: `ws/p/${callerId}` }).id;
    deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map<string, ActiveAdapter>(),
      pendingInputs: new Map<string, PendingInput>(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    app = express().use(express.json()).use('/api/chat', chatRouter(deps)).use('/api/threads', threadsRouter(deps));
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
  });

  afterEach(async () => {
    turn.release?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Starts the calling turn over a real socket; resolves once its first frame arrived. */
  const startCallerTurn = () =>
    new Promise<http.ClientRequest>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      const body = JSON.stringify({ prompt: 'delegate it', threadId: callerId });
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/chat',
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        },
        (res) => {
          res.once('data', () => resolve(req));
          res.on('error', () => {});
        },
      );
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
      });
      req.end(body);
    });

  it('[ac:ac-rozlaczenie-klienta-watku-wolajacego] [ac:ac-abort-tury-watku-wolajacego-nie-przer] a disconnect of the caller\'s client fires no signal: the calling and the delegated turn keep running', async () => {
    const req = await startCallerTurn();
    req.destroy();
    // Give the server time to see the closed socket.
    await new Promise((r) => setTimeout(r, 50));
    expect(turn.turnSignal?.aborted).toBe(false);
    expect(turn.delegatedAbort).toBe(0);
    expect(deps.activeAdapters.has(callerId)).toBe(true);
    expect(deps.activeAdapters.has(DELEGATED_THREAD)).toBe(true);
  });

  it('[ac:ac-swiadomy-abort-tury-wolajacego-przery] [ac:ac-swiadomy-abort-watku-rodzica-post-api] POST /api/chat/abort/:threadId of the caller aborts the delegated turn, with the reason caller-abort', async () => {
    const req = await startCallerTurn();
    const res = await request(app).post(`/api/chat/abort/${callerId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ aborted: true });
    expect(turn.turnSignal?.aborted).toBe(true);
    expect(turn.delegatedAbort).toBe(1);
    expect(turn.delegated?.cascadeReason).toBe('caller-abort');
    req.destroy();
  });

  it('[ac:ac-usuniecie-watku-wolajacego-w-trakcie] DELETE of the calling thread mid-turn stops its turn and the delegated one before the row goes, clears its queue, and leaves the delegated thread', async () => {
    const req = await startCallerTurn();
    const caller = deps.activeAdapters.get(callerId)!;
    const emitted: unknown[] = [];
    caller.emit = ((e: unknown) => emitted.push(e)) as ActiveAdapter['emit'];
    chat.enqueueQueued(callerId, 'queued during the turn');
    let rowAtAbort: unknown = 'unset';
    const abort = caller.adapter.abort.bind(caller.adapter);
    caller.adapter.abort = () => {
      rowAtAbort = chat.getThreadMeta(callerId);
      abort();
    };

    const res = await request(app).delete(`/api/threads/${callerId}`);

    expect(res.status).toBe(200);
    // The turn was stopped while its row still existed.
    expect(rowAtAbort).not.toBeNull();
    expect(turn.turnSignal?.aborted).toBe(true);
    expect(turn.delegatedAbort).toBe(1);
    expect(turn.delegated?.cascadeReason).toBe('caller-abort');
    expect(emitted).toContainEqual({ type: 'queue_cleared', texts: ['queued during the turn'] });
    expect(chat.getThreadMeta(callerId)).toBeNull();
    expect(chat.getThreadMeta(delegatedId)).not.toBeNull();
    req.destroy();
  });
});
