import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { readConfig, writeConfig } from '../config.js';
import { captureLockedConfig, captureThreadPromptConfig } from '../services/session-config.js';
import { normalizeResumePathScope, resolveAgentExecutionScope } from '../services/agent-execution-scope.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import type { AgentTurnDeps } from './agent-turn.js';
import { configRouter } from './config.js';
import { reasoningToArchitectureConfig } from './reasoning.js';
import { threadsRouter } from './threads.js';

/**
 * 2.1.118 (M05, atomized `ac-zakres-fs-jest-resume-immutable-projek`) — the agent's file
 * scope is resume-immutable PROJECT-WIDE. The Settings write goes through the real
 * `PATCH /api/config`; the existing threads are real `chat_thread` rows whose turn-1
 * snapshot is recorded the way `runAgentTurn` records it (`recordSession`, with the
 * declared `lockedConfig`); the next turn goes through the real `POST /api/threads/:id/ask`
 * and its resume guard. Only the agent turn itself is mocked — it does not run an adapter.
 */
const runAgentTurnMock = vi.hoisted(() =>
  vi.fn(async (_deps: unknown, input: { thread: { id: string } }) => ({
    threadId: input.thread.id,
    answer: 'ok',
    messages: [],
  })),
);
vi.mock('./agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent-turn.js')>();
  return { ...actual, runAgentTurn: runAgentTurnMock };
});

describe('M05 — the file scope is resume-immutable project-wide (PATCH /api/config → next turn)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;

  /** The turn-1 snapshot as `runAgentTurn` writes it with the session id, from the config as it stands now. */
  const recordTurn1 = (threadId: string, sessionId: string) => {
    const cfg = readConfig(dir);
    const scope = resolveAgentExecutionScope({ cwd: dir, roots: [], capabilities: undefined });
    chat.recordSession(threadId, sessionId, {
      model: 'opus-5.5',
      architectureConfig: { ...reasoningToArchitectureConfig('medium', 'opus-5.5'), claude_usePreset: cfg.agent.claudeUsePreset },
      allowedPaths: normalizeResumePathScope(scope.allowedPaths),
      disallowedPaths: normalizeResumePathScope(scope.disallowedPaths),
      disableDirectFilesystemAccess: cfg.agent.disableDirectFilesystemAccess,
      lockedConfig: captureLockedConfig(cfg),
      promptConfig: captureThreadPromptConfig(cfg),
      pageRootDirs: scope.pageRootDirs,
    });
  };

  /** Two existing conversations of the project, each with a session. */
  const seedThreadsWithSessions = () => {
    const a = chat.createThread('a');
    const b = chat.createThread('b');
    recordTurn1(a.id, 'sess-a');
    recordTurn1(b.id, 'sess-b');
    return [a.id, b.id];
  };

  const app = () => {
    const turnDeps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express()
      .use(express.json())
      .use('/api', configRouter({ cwd: dir, skillRegistry: {} as unknown as SkillRegistry }))
      .use('/api/threads', threadsRouter(turnDeps));
  };

  const ask = (threadId: string) =>
    request(app()).post(`/api/threads/${threadId}/ask`).send({ message: 'next turn', model: 'opus-5.5', effort: 'medium' });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-fs-scope-resume-')));
    writeConfig(dir, { name: 'X' });
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['allowedPaths', { allowedPaths: ['/opt/extra-scope'] }],
    ['disallowedPaths', { disallowedPaths: ['/opt/secret-scope'] }],
  ] as const)(
    '[ac:ac-zakres-fs-jest-resume-immutable-projek] after a Settings write of agent.%s the next turn of EVERY existing thread with a session ends 409 RESUME_CONFIG_LOCKED',
    async (_field, agent) => {
      const threads = seedThreadsWithSessions();
      // Before the write both conversations resume.
      for (const id of threads) expect((await ask(id)).status, id).toBe(200);
      runAgentTurnMock.mockClear();

      expect((await request(app()).patch('/api/config').send({ agent })).status).toBe(200);

      for (const id of threads) {
        const res = await ask(id);
        expect(res.status, id).toBe(409);
        expect(res.body.error.code, id).toBe('RESUME_CONFIG_LOCKED');
      }
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['allowedPaths', { allowedPaths: ['/opt/extra-scope'] }],
    ['disallowedPaths', { disallowedPaths: ['/opt/secret-scope'] }],
  ] as const)(
    '[ac:ac-zakres-fs-jest-resume-immutable-projek-2] the refusal after a change of agent.%s names that field in violations[].path',
    async (field, agent) => {
      const [id] = seedThreadsWithSessions();
      await request(app()).patch('/api/config').send({ agent });

      const res = await ask(id!);

      expect(res.status).toBe(409);
      const paths = (res.body.error.violations as { path: string }[]).map((v) => v.path);
      // `agent.allowedPaths` / `agent.disallowedPaths` (the declared field), or the bare
      // name on a snapshot that predates the declarations.
      const names = (name: string) => (p: string) => p === name || p.endsWith(`.${name}`);
      expect(paths.some(names(field)), paths.join(',')).toBe(true);
      // Only the field that changed — the other one stays out of the refusal.
      const other = field === 'allowedPaths' ? 'disallowedPaths' : 'allowedPaths';
      expect(paths.some(names(other)), paths.join(',')).toBe(false);
    },
  );

  it('[ac:ac-zakres-fs-jest-resume-immutable-projek-3] a new thread founded after the file scope changed starts on the current scope without an error', async () => {
    seedThreadsWithSessions();
    await request(app())
      .patch('/api/config')
      .send({ agent: { allowedPaths: ['/opt/extra-scope'], disallowedPaths: ['/opt/secret-scope'] } });

    const fresh = chat.createThread('after the change');
    const first = await ask(fresh.id);
    expect(first.status).toBe(200);
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1);

    // Its session is recorded under the current scope, so its own next turn resumes too.
    recordTurn1(fresh.id, 'sess-fresh');
    const snapshot = JSON.parse(chat.getInitialArchitectureConfig(fresh.id)!) as { lockedConfig: Record<string, unknown> };
    expect(snapshot.lockedConfig['agent.allowedPaths']).toEqual(['/opt/extra-scope']);
    expect(snapshot.lockedConfig['agent.disallowedPaths']).toEqual(['/opt/secret-scope']);
    const second = await ask(fresh.id);
    expect(second.status).toBe(200);
  });

  it('[ac:ac-zakres-fs-jest-resume-immutable-projek-4] PATCH /api/config with a file-scope change goes through although threads with a session exist', async () => {
    const threads = seedThreadsWithSessions();
    for (const id of threads) expect(chat.getThreadMeta(id)?.lastSessionId).toBeTruthy();

    const res = await request(app())
      .patch('/api/config')
      .send({ agent: { allowedPaths: ['/opt/extra-scope'], disallowedPaths: ['/opt/secret-scope'] } });

    expect(res.status).toBe(200);
    expect(res.body.agent.allowedPaths).toEqual(['/opt/extra-scope']);
    expect(res.body.agent.disallowedPaths).toEqual(['/opt/secret-scope']);
    // Written to the project's config, not held back for the conversations' sake.
    expect(readConfig(dir).agent.allowedPaths).toEqual(['/opt/extra-scope']);
    // The threads are left as they were — the write does not touch them.
    for (const id of threads) expect(chat.getThreadMeta(id)?.lastSessionId).toBeTruthy();
  });
});
