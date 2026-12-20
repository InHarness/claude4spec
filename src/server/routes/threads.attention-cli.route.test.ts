import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { threadsRouter } from './threads.js';
import { errorHandler } from './errors.js';
import type { AgentTurnDeps } from './agent-turn.js';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { ATTENTION_GRACE_MS, ThreadAttention } from '../services/thread-attention.js';
import type { WsEvent } from '../../shared/types.js';

/**
 * M05 (`zyaxeyh8`, „Rozmowa osoby”; `6vum1iqz`): a thread founded from the
 * command line (`c4s agent` → `POST /api/projects/:id/threads` with `{}` or
 * `{ context_type }`, then `POST /threads/:id/ask`) carries the same evidence
 * as a person's conversation — kind `agent`, no parent, no delegation marker,
 * no caller — so its unread settle without an active turn emits one
 * `thread:attention` after the grace period.
 */
describe('[ac:ac-spoczecie-rozmowy-osoby-zalozonej-z-w] a thread founded through the CLI create-thread route', () => {
  let db: Database.Database;
  let chat: ChatService;
  let attention: ThreadAttention;
  let emitted: WsEvent[];
  let live: Set<string>;
  let app: express.Express;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    live = new Set();
    chat = new ChatService(db, (id) => live.has(id), () => false);
    emitted = [];
    attention = new ThreadAttention({
      db,
      projectId: 'proj-cli',
      projectName: () => 'CLI Project',
      isThreadLive: (id) => live.has(id),
      isThreadAwaitingInput: () => false,
      emit: (event) => emitted.push(event),
    });
    chat.setSettleScheduler((id) => attention.schedule(id));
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

  afterEach(() => {
    attention.dispose();
    db.close();
    vi.useRealTimers();
  });

  /** The columns the attention rule reads as evidence of a person's conversation. */
  const evidence = (id: string) =>
    db
      .prepare(
        'SELECT thread_kind, context_type, parent_thread_id, delegated_by, consultation FROM chat_thread WHERE id = ?',
      )
      .get(id) as {
      thread_kind: string | null;
      context_type: string | null;
      parent_thread_id: string | null;
      delegated_by: string | null;
      consultation: number | null;
    };

  for (const [label, body] of [
    ['without --ct (body {})', {}],
    ['with --ct pages_reader (body { context_type })', { context_type: 'pages_reader' }],
  ] as const) {
    it(`${label}: after its settle and 3 s exactly one thread:attention, none before`, async () => {
      const created = await request(app).post('/api/threads').send(body);
      expect(created.status).toBe(201);
      const threadId = created.body.data.id as string;

      // The same evidence as a person's conversation — nothing excludes it.
      const row = evidence(threadId);
      expect(row.thread_kind ?? 'agent').toBe('agent');
      expect(row.context_type).not.toBeNull();
      expect(row.parent_thread_id).toBeNull();
      expect(row.delegated_by).toBeNull();
      expect(row.consultation ? 1 : 0).toBe(0);

      vi.useFakeTimers();
      // The headless `ask` turn ends: the thread leaves the active-turn registry and settles.
      chat.settleTurn(threadId);
      const settledAt = (
        db.prepare('SELECT last_settled_at FROM chat_thread WHERE id = ?').get(threadId) as { last_settled_at: string }
      ).last_settled_at;

      vi.advanceTimersByTime(ATTENTION_GRACE_MS - 1);
      expect(emitted).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        kind: 'thread:attention',
        projectId: 'proj-cli',
        projectName: 'CLI Project',
        threadId,
        awaitingInput: false,
        settledAt,
      });

      vi.advanceTimersByTime(ATTENTION_GRACE_MS * 10);
      expect(emitted).toHaveLength(1);
    });
  }
});
