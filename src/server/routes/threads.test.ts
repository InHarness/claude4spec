import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { threadsRouter } from './threads.js';
import type { AgentTurnDeps } from './agent-turn.js';
import type { ChatThreadMeta } from '../../shared/entities.js';
import { ASK_TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { CONTEXT_TYPE_ROWS, defaultContextType } from '../services/context-types/registry.js';
import { normalizeResumePathScope, resolveAgentExecutionScope } from '../services/agent-execution-scope.js';
import { reasoningToArchitectureConfig } from './reasoning.js';
import { errorHandler } from './errors.js';
import type { AccessConfig } from '../config.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import type { ProjectAddressingDeps } from '../workspace/project-addressing.js';
import type { ProjectRecord } from '../workspace/types.js';

// 0.1.107: threads.ts's `POST /:id/ask` now branches on model adaptivity (mirrors
// the client's `thinkingToConfig`) instead of only setting `claude_effort`.
// `runAgentTurn` does a huge amount of unrelated work (system prompt, MCP wiring,
// persistence) so it's mocked here — only the `architectureConfig` it receives is
// under test. `findResumeViolations`/`resolveModel`/`ADAPTIVE_THINKING_ONLY` stay
// real (pure, cheap) so the resume-guard interaction is exercised for real.
const runAgentTurnMock = vi.hoisted(() =>
  vi.fn(async (_deps: unknown, input: { thread: { id: string }; architectureConfig: Record<string, unknown> }) => ({
    threadId: input.thread.id,
    answer: 'ok',
    messages: [],
  })),
);
vi.mock('./agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent-turn.js')>();
  return { ...actual, runAgentTurn: runAgentTurnMock };
});
// 2.2.8 (criterion 5.6-05): the consultation engine, real by default; one describe
// points it at the peer's create-thread route under test.
const runAgentMock = vi.hoisted(() => vi.fn());
vi.mock('../../core/agent/run-agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/agent/run-agent.js')>();
  runAgentMock.mockImplementation(actual.runAgent);
  return { ...actual, runAgent: runAgentMock };
});

function makeThread(overrides: Partial<ChatThreadMeta> = {}): ChatThreadMeta {
  return {
    id: 't1',
    title: null,
    lastSessionId: null,
    initialArchitectureConfig: null,
    currentTodoItems: null,
    planMode: false,
    usage: null,
    contextSize: null,
    planPath: null,
    hasSystemPrompt: false,
    contextType: 'pages_reader',
    briefPath: null,
    patchPath: null,
    parentThreadId: null,
    spawnedByToolUseId: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    awaitingInput: false,
    hasUnread: false,
    messageCount: 0,
    ...overrides,
  };
}

describe('POST /:id/ask — server-side reasoning resolution (0.1.107)', () => {
  let dir: string;
  let thread: ChatThreadMeta;
  let initialArchitectureConfigSnapshot: string | null;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-route-'));
    thread = makeThread();
    initialArchitectureConfigSnapshot = null;
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = (capabilities?: ReadonlySet<string>) => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        getInitialArchitectureConfig: () => initialArchitectureConfigSnapshot,
        isConsultationThread: () => false,
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      // 0.2.8 (C15): the resume guard resolves the turn's FS scope, which folds in the
      // page roots. No roots configured in this fixture — the artifact deny-set alone.
      roots: [],
      ...(capabilities ? { capabilities } : {}),
    } as unknown as AgentTurnDeps;
    const router = threadsRouter(deps);
    return express().use(express.json()).use('/threads', router);
  };

  const lastArchitectureConfig = () => runAgentTurnMock.mock.calls.at(-1)?.[1].architectureConfig;

  // 2.1.118 (M05, atomized `ac-pole-askrequest-effort-jest-pass-throu`): each model-class
  // branch sets `claude_effort` next to its thinking fields, so it is there on every class.
  it('[ac:ac-pole-askrequest-effort-jest-pass-throu] a /ask turn with effort carries claude_effort equal to the level, whatever the model class', async () => {
    for (const model of ['opus-5.5', 'fable-5.1', 'sonnet-5', 'haiku-4.5']) {
      for (const effort of ['low', 'medium', 'high'] as const) {
        const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model, effort });
        expect(res.status, `${model}/${effort}`).toBe(200);
        expect(lastArchitectureConfig()?.claude_effort, `${model}/${effort}`).toBe(effort);
      }
    }
  });

  // The adaptive-only aliases of the selectable list (`fable-5.1`, `opus-5.5`, `sonnet-5`)
  // and the default model when none is asked for (`DEFAULT_MODEL` = `opus-5.5`).
  it("[ac:ac-pole-askrequest-effort-jest-pass-throu-2] a /ask turn with effort on an adaptive model (also the default one) has claude_thinking = 'adaptive'", async () => {
    for (const model of ['fable-5.1', 'sonnet-5', 'opus-5.5', undefined]) {
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', effort: 'low', ...(model ? { model } : {}) });
      expect(res.status, String(model)).toBe(200);
      expect(runAgentTurnMock.mock.calls.at(-1)?.[1] as unknown as { model: string }).toMatchObject({ model: model ?? 'opus-5.5' });
      expect(lastArchitectureConfig()?.claude_thinking, String(model)).toBe('adaptive');
      expect(lastArchitectureConfig(), String(model)).not.toHaveProperty('claude_thinking_budget');
    }
  });

  it("[ac:ac-pole-askrequest-effort-jest-pass-throu-3] a /ask turn with effort on a non-adaptive model (haiku-4.5) has claude_thinking = 'enabled'", async () => {
    for (const effort of ['low', 'medium', 'high'] as const) {
      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model: 'haiku-4.5', effort });
      expect(res.status).toBe(200);
      expect(lastArchitectureConfig()?.claude_thinking, effort).toBe('enabled');
    }
  });

  it.each([
    ['low', 2048],
    ['medium', 8192],
    ['high', 24000],
  ] as const)(
    "[ac:ac-pole-askrequest-effort-jest-pass-throu-4] a /ask turn with effort '%s' on a non-adaptive model has claude_thinking_budget %i",
    async (effort, budget) => {
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'haiku-4.5', effort });
      expect(res.status).toBe(200);
      expect(lastArchitectureConfig()?.claude_thinking_budget).toBe(budget);
    },
  );

  // `max` is outside the criterion's levels and outside the effort values a non-adaptive
  // model declares (low/medium/high): it shares the `high` row of the budget table and is
  // sent as `claude_effort: 'high'`.
  it("non-adaptive model (haiku-4.5) + effort 'max' -> budget 24000, claude_effort 'high'", async () => {
    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model: 'haiku-4.5', effort: 'max' });
    expect(res.status).toBe(200);
    expect(lastArchitectureConfig()).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 24000, claude_effort: 'high' });
    expect(lastArchitectureConfig()?.claude_effort).not.toBe('max');
  });

  it("[ac:ac-zadanie-z-poziomem-off-dla-modelu-kto] non-adaptive model (haiku-4.5) + effort 'off' -> a turn without thinking", async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({ message: 'hi', model: 'haiku-4.5', effort: 'off' });
    expect(res.status).toBe(200);
    expect(lastArchitectureConfig()).toMatchObject({ claude_thinking: 'disabled' });
    expect(lastArchitectureConfig()).not.toHaveProperty('claude_thinking_budget');
    expect(lastArchitectureConfig()).not.toHaveProperty('claude_effort');
  });

  it("[ac:ac-zadanie-z-poziomem-off-dla-modelu-ada] adaptive-only model (opus-5.5) + effort 'off' -> 400 before dispatch", async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({ message: 'hi', model: 'opus-5.5', effort: 'off' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it("adaptive model (opus-5.5) + effort 'max' -> claude_thinking: 'adaptive', claude_effort: 'max'", async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({ message: 'hi', model: 'opus-5.5', effort: 'max' });
    expect(res.status).toBe(200);
    expect(lastArchitectureConfig()).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'max' });
    expect(lastArchitectureConfig()).not.toHaveProperty('claude_thinking_budget');
  });

  it('[ac:ac-handler-merguje-architectureconfig-z] reasoning fields of a client architectureConfig are dropped; the level-mapped ones are kept', async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({
        message: 'hi',
        model: 'haiku-4.5',
        effort: 'low',
        architectureConfig: { claude_thinking: 'adaptive', claude_effort: 'high', claude_thinking_budget: 1, claude_usePreset: true },
      });
    expect(res.status).toBe(200);
    const cfg = lastArchitectureConfig();
    // The client's `claude_effort: 'high'` is dropped; the server's comes from `effort: 'low'`.
    expect(cfg).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 2048, claude_effort: 'low', claude_usePreset: false });
  });

  it("adaptive model (sonnet-5) + effort -> claude_thinking: 'adaptive', no budget", async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({ message: 'hi', model: 'sonnet-5', effort: 'medium' });
    expect(res.status).toBe(200);
    expect(lastArchitectureConfig()).toMatchObject({
      claude_effort: 'medium',
      claude_thinking: 'adaptive',
    });
    expect(lastArchitectureConfig()).not.toHaveProperty('claude_thinking_budget');
  });

  /**
   * The default is `opus-5.5`, which is ADAPTIVE — so this case flipped branches
   * in 0.2.17. It used to assert the budget path, because the default was the
   * mid-tier non-adaptive model; `haiku-4.5` is the only non-adaptive alias
   * left, and nothing resolves to it implicitly.
   */
  it('no explicit model (defaults to opus-5.5) + effort behaves like the adaptive case', async () => {
    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', effort: 'low' });
    expect(res.status).toBe(200);
    expect(lastArchitectureConfig()).toMatchObject({
      claude_effort: 'low',
      claude_thinking: 'adaptive',
    });
    expect(lastArchitectureConfig()).not.toHaveProperty('claude_thinking_budget');
  });

  // 2.1.108 (M05 `rwyp2283`): the server resolves the default level on the first turn.
  it("[ac:ac-pierwsza-tura-watku-bez-podanego-pozi] first turn without effort runs at 'medium' (adaptive model)", async () => {
    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model: 'opus-5.5' });
    expect(res.status).toBe(200);
    const cfg = lastArchitectureConfig();
    expect(cfg).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
    expect(cfg).not.toHaveProperty('claude_thinking_budget');
  });

  it("[ac:ac-pierwsza-tura-watku-bez-podanego-pozi] first turn without effort runs at 'medium' (non-adaptive model)", async () => {
    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model: 'haiku-4.5' });
    expect(res.status).toBe(200);
    const cfg = lastArchitectureConfig();
    expect(cfg).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 8192, claude_effort: 'medium' });
  });

  it('[ac:ac-pierwsza-tura-watku-bez-podanego-mode] first turn without model and effort runs on the default model at medium', async () => {
    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi' });
    expect(res.status).toBe(200);
    const input = runAgentTurnMock.mock.calls.at(-1)?.[1] as unknown as { model: string; architectureConfig: Record<string, unknown> };
    expect(input.model).toBe('opus-5.5');
    expect(input.architectureConfig).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
  });

  it('invalid effort value -> 400 VALIDATION, runAgentTurn never invoked', async () => {
    const res = await request(app())
      .post(`/threads/${thread.id}/ask`)
      .send({ message: 'hi', model: 'haiku-4.5', effort: 'ultra' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  describe('resume guard interaction', () => {
    beforeEach(() => {
      thread = makeThread({ lastSessionId: 'sess-1' });
    });

    it('409 RESUME_CONFIG_LOCKED when resuming with a different effort (different budget) on the same non-adaptive model', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'haiku-4.5',
        architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 8192 },
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'haiku-4.5', effort: 'high' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
      expect(res.body.error.violations.length).toBeGreaterThan(0);
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('[ac:ac-pole-askrequest-effort-jest-pass-throu-5] a resuming /ask turn with an effort different from turn 1 ends 409 RESUME_CONFIG_LOCKED', async () => {
      // Turn 1 as the recipe records it, on both model classes.
      for (const [model, turn1] of [
        ['opus-5.5', reasoningToArchitectureConfig('low', 'opus-5.5')],
        ['haiku-4.5', reasoningToArchitectureConfig('low', 'haiku-4.5')],
      ] as const) {
        runAgentTurnMock.mockClear();
        initialArchitectureConfigSnapshot = JSON.stringify({ model, architectureConfig: turn1 });
        const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model, effort: 'high' });
        expect(res.status, model).toBe(409);
        expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
        expect(res.body.error.violations.map((v: { path: string }) => v.path).join(' '), model).toContain('claude_effort');
        expect(runAgentTurnMock).not.toHaveBeenCalled();
        // The same level as turn 1 goes through.
        const same = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model, effort: 'low' });
        expect(same.status, model).toBe(200);
      }
    });

    // 2.1.53 — the lock covers the model too, not only the reasoning level.
    it('[section:g24dkd8t] 409 RESUME_CONFIG_LOCKED when resuming with a different model at the same effort', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'haiku-4.5',
        architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 8192 },
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'sonnet-5', effort: 'medium' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] resuming without model and effort runs on the turn-1 model and level instead of 409', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'haiku-4.5',
        architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 24000 },
      });
      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi' });
      expect(res.status).toBe(200);
      const input = runAgentTurnMock.mock.calls.at(-1)?.[1] as unknown as { model: string; architectureConfig: Record<string, unknown> };
      expect(input.model).toBe('haiku-4.5');
      expect(input.architectureConfig).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 24000 });
      expect(input.architectureConfig).not.toHaveProperty('claude_effort');
    });

    it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] resuming a thread whose turn 1 ran without any level adds no reasoning fields (not the default)', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });
      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi' });
      expect(res.status).toBe(200);
      const cfg = lastArchitectureConfig();
      expect(cfg).not.toHaveProperty('claude_effort');
      expect(cfg).not.toHaveProperty('claude_thinking');
      expect(cfg).not.toHaveProperty('claude_thinking_budget');
    });

    it('resuming with an explicit model but no effort keeps the turn-1 level', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'opus-5.5',
        architectureConfig: { claude_thinking: 'adaptive', claude_effort: 'high' },
      });
      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(200);
      expect(lastArchitectureConfig()).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'high' });
    });

    it('no violation (200) when resuming with the same effort/model', async () => {
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'haiku-4.5',
        architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 8192 },
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'haiku-4.5', effort: 'medium' });
      expect(res.status).toBe(200);
      expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
    });
  });

  // 0.2.108: the selectable list is a server contract — outside it is a 400 before
  // dispatch, never the old silent fallback to the default.
  describe('selectable-model gate (0.2.108)', () => {
    it('400s a model outside the selectable list, even one the library still knows', async () => {
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('400s (not 409s) a resumed thread whose turn-1 snapshot pinned a retired alias', async () => {
      thread = makeThread({ lastSessionId: 'sess-1' });
      initialArchitectureConfigSnapshot = JSON.stringify({ model: 'opus-5', architectureConfig: {} });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('new conversation');
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('runs a model-less request on the default', async () => {
      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'hi' });
      expect(res.status).toBe(200);
      expect(runAgentTurnMock.mock.calls.at(-1)?.[1].model).toBe('opus-5.5');
    });
  });

  // 0.2.8 (C15): the FS path scope is resume-immutable too. Before this, changing
  // `agent.allowedPaths` in Settings and resuming a thread silently ran the turn under a
  // different scope than the session was created with — the guard had nothing to compare.
  describe('resume guard — FS path scope (C15)', () => {
    /** Write `.claude4spec/config.json` into the fixture cwd. */
    const writeConfig = (cfg: Record<string, unknown>) => {
      fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify(cfg));
    };
    const snapshotWith = (paths: { allowedPaths?: string[]; disallowedPaths?: string[] }) =>
      JSON.stringify({ model: 'opus-5.5', architectureConfig: {}, ...paths });

    beforeEach(() => {
      thread = makeThread({ lastSessionId: 'sess-1' });
    });

    it('409 RESUME_CONFIG_LOCKED when agent.allowedPaths changed since turn 1', async () => {
      writeConfig({ agent: { allowedPaths: ['new'] } });
      initialArchitectureConfigSnapshot = snapshotWith({
        allowedPaths: [path.join(dir, 'old')],
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
      // `violations[]` names the field, so the UI can lock the right control; `message`
      // stays the one static string, identical here and on POST /api/chat.
      expect(res.body.error.violations.map((v: { path: string }) => v.path)).toContain(
        'allowedPaths',
      );
      expect(res.body.error.message).toBe(
        'Model, reasoning and filesystem scope are locked for the lifetime of a session. Start a new conversation to use the new settings.',
      );
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('409 when agent.disallowedPaths changed since turn 1', async () => {
      writeConfig({ agent: { disallowedPaths: ['secrets'] } });
      // Snapshot holds only the artifact deny-set — the user entry is new.
      initialArchitectureConfigSnapshot = snapshotWith({
        disallowedPaths: ['plans', 'briefs', 'patches', 'entities', 'releases', 'workflow-runs']
          .map((d) => path.join(dir, '.claude4spec', d))
          .sort(),
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(409);
      expect(res.body.error.violations.map((v: { path: string }) => v.path)).toContain(
        'disallowedPaths',
      );
    });

    it('no 409 when the same paths are merely REORDERED (set comparison, not array)', async () => {
      // The user reordered the list in Settings: turn 1 ran with ['a','b'], the config now
      // says ['b','a']. The snapshot holds turn 1's value in the canonical (sorted) form
      // the writer produces. Without `normalizeResumePathScope` on the current-turn side
      // the guard would compare ['/a','/b'] against ['/b','/a'] — the library diffs by
      // JSON.stringify — and raise a bogus 409. Do NOT sort the snapshot literal here:
      // that would make this test pass with the normalization removed.
      writeConfig({ agent: { allowedPaths: ['b', 'a'] } });
      initialArchitectureConfigSnapshot = snapshotWith({
        allowedPaths: [path.join(dir, 'a'), path.join(dir, 'b')],
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(200);
      expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
    });

    it('no 409 for a pre-0.2.8 snapshot that has no path fields (back-compat)', async () => {
      writeConfig({ agent: { allowedPaths: ['anything'] } });
      initialArchitectureConfigSnapshot = JSON.stringify({
        model: 'opus-5.5',
        architectureConfig: {},
      });
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(200);
    });

    it('a NEW thread (no session yet) starts on the current scope with no error', async () => {
      writeConfig({ agent: { allowedPaths: ['whatever'] } });
      thread = makeThread({ lastSessionId: null });
      initialArchitectureConfigSnapshot = null;
      const res = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(res.status).toBe(200);
      expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
    });

    // 2.1.89 (rev-0001, round 3; M62 `m62ctxreg`): the guard recomputes the scope with the
    // project's capability set (`deps.capabilities`), as `POST /api/chat` does. A
    // Codebase session recorded the `sources` root (the base) on its deny-list; resolved
    // without the set the current scope would lack it and every resume would be a 409.
    it('[goal:codebase-type] a Codebase session resumes: the guard resolves the scope with the project capabilities (sources root on the deny-list)', async () => {
      // 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`.
      writeConfig({ projectType: 'codebase', roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }] });
      const codebase = new Set(['sources']);
      const recorded = resolveAgentExecutionScope({ cwd: dir, roots: [], capabilities: codebase });
      expect(recorded.disallowedPaths).toContain(path.resolve(dir));
      initialArchitectureConfigSnapshot = snapshotWith({
        allowedPaths: normalizeResumePathScope(recorded.allowedPaths),
        disallowedPaths: normalizeResumePathScope(recorded.disallowedPaths),
      });
      const ok = await request(app(codebase))
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(ok.status).toBe(200);
      expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
      // The same snapshot against a scope resolved without the set differs on disallowedPaths.
      const without = await request(app())
        .post(`/threads/${thread.id}/ask`)
        .send({ message: 'hi', model: 'opus-5.5' });
      expect(without.status).toBe(409);
      expect(without.body.error.violations.map((v: { path: string }) => v.path)).toContain('disallowedPaths');
    });
  });
});

describe('POST /:id/ask — headless-only turn timeout (0-1-110-to-next)', () => {
  let dir: string;
  let thread: ChatThreadMeta;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-route-'));
    thread = makeThread();
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('passes ASK_TURN_TIMEOUT_MS into runAgentTurn — unlike interactive POST /api/chat, no human is present to keep a stuck turn alive', async () => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        getInitialArchitectureConfig: () => null,
        isConsultationThread: () => false,
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      // 0.2.8 (C15): the resume guard resolves the turn's FS scope, which folds in the
      // page roots. No roots configured in this fixture — the artifact deny-set alone.
      roots: [],
    } as unknown as AgentTurnDeps;
    const app = express().use(express.json()).use('/threads', threadsRouter(deps));

    const res = await request(app).post(`/threads/${thread.id}/ask`).send({ message: 'hi' });

    expect(res.status).toBe(200);
    expect(runAgentTurnMock.mock.calls.at(-1)?.[1].timeoutMs).toBe(ASK_TURN_TIMEOUT_MS);
  });
});

/**
 * 0.2.52: DETAIL-ONLY projection. `subagentTasks` / `backgroundTasks` ride the
 * detail handler, exactly like `queuedMessages` — deliberately NOT
 * `hydrateThread()`. The rule binds both ways, so both directions are pinned
 * here: the detail response carries them, and the list response neither carries
 * them nor reads their table.
 *
 * Moving either into `hydrateThread()` would subject it to the list's
 * performance contract — one extra query per listed row, for no reader at all.
 *
 * Unlike the mocked fixtures above, these run against a real ChatService over a
 * real in-memory DB: the point is what the projection ACTUALLY queries.
 */
describe('GET /threads — detail-only projection of task collections (0.2.52)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-detail-'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns backgroundTasks on the detail route, oldest first', async () => {
    const t = chat.createThread('t');
    chat.startBackgroundTask(t.id, 'bg1', 'shell', 'npm run build');
    chat.startBackgroundTask(t.id, 'bg2', 'monitor', 'watch');
    // Backdate the SECOND-inserted row: created_at order must differ from
    // insertion order, or an unsorted projection passes this case unchanged
    // (SQLite hands back rowid order when no ORDER BY applies).
    db.prepare(
      `UPDATE chat_background_task SET created_at = datetime('now', '-1 hour')
        WHERE thread_id = ? AND task_id = 'bg2'`,
    ).run(t.id);
    chat.completeBackgroundTask(t.id, 'bg1', 'shell', 'exited 0', '/tmp/bg1.log', 'built');

    const res = await request(app()).get(`/threads/${t.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.backgroundTasks).toEqual([
      expect.objectContaining({ taskId: 'bg2', taskType: 'monitor', status: 'running' }),
      expect.objectContaining({
        taskId: 'bg1',
        taskType: 'shell',
        // Verbatim, not classified — the wire type is a bare undocumented string.
        status: 'exited 0',
        outputFile: '/tmp/bg1.log',
        summary: 'built',
      }),
    ]);
    expect(res.body.data.subagentTasks).toEqual([]);
  });

  it('returns an empty array for a thread that never backgrounded anything', async () => {
    const t = chat.createThread('t');
    const res = await request(app()).get(`/threads/${t.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.backgroundTasks).toEqual([]);
  });

  it('omits both collections from the list, and never reads the table for it', async () => {
    const t = chat.createThread('t');
    chat.startBackgroundTask(t.id, 'bg1', 'shell', 'npm run build');
    const listBackgroundTasks = vi.spyOn(chat, 'listBackgroundTasks');
    const listSubagentTasks = vi.spyOn(chat, 'listSubagentTasks');

    const res = await request(app()).get('/threads');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    // Absent, not empty: a list consumer must not be able to reach for them.
    expect(res.body.data[0]).not.toHaveProperty('backgroundTasks');
    expect(res.body.data[0]).not.toHaveProperty('subagentTasks');
    expect(listBackgroundTasks).not.toHaveBeenCalled();
    expect(listSubagentTasks).not.toHaveBeenCalled();
  });

  it('[ac:ac-get-api-threads-id-zwraca-backgroundt] GET /api/threads/:id returns backgroundTasks, and GET /api/threads does not carry the field — the list projection never touches the background-task table', async () => {
    const t = chat.createThread('t');
    chat.startBackgroundTask(t.id, 'bg1', 'shell', 'npm run build');

    const detail = await request(app()).get(`/threads/${t.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.backgroundTasks).toEqual([
      expect.objectContaining({ taskId: 'bg1', taskType: 'shell', status: 'running' }),
    ]);

    const listBackgroundTasks = vi.spyOn(chat, 'listBackgroundTasks');
    const sqlSeen: string[] = [];
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      sqlSeen.push(sql);
      return prepare(sql);
    }) as typeof db.prepare);

    const list = await request(app()).get('/threads');

    expect(list.status).toBe(200);
    expect(list.body.data.map((r: { id: string }) => r.id)).toEqual([t.id]);
    expect(list.body.data[0]).not.toHaveProperty('backgroundTasks');
    expect(listBackgroundTasks).not.toHaveBeenCalled();
    // The spy does see the list's own statements — the absence below is real.
    expect(sqlSeen.some((q) => q.includes('FROM chat_thread'))).toBe(true);
    expect(sqlSeen.some((q) => q.includes('chat_background_task'))).toBe(false);
  });

  it('[ac:ac-get-api-threads-id-zwraca-queuedmessag] returns queuedMessages from the persisted chat_queued_message rows, also after a server restart', async () => {
    // A file-backed DB: the "restart" closes the handle and the service and
    // opens fresh ones, so nothing in-memory can carry the queue across.
    const file = path.join(dir, 'restart.db');
    const first = new Database(file);
    runMigrations(first);
    const before = new ChatService(first);
    const t = before.createThread('t');
    const a = before.enqueueQueued(t.id, 'first queued');
    const b = before.enqueueQueued(t.id, 'second queued');
    first.close();

    // Restart: a new handle + service, and the boot sweeps production runs on
    // project open (`project-context.ts`) — none of them may touch the queue.
    const reopened = new Database(file);
    runMigrations(reopened);
    chat = new ChatService(reopened);
    chat.finalizeAllStreamingRows();
    chat.finalizeAllRunningBackgroundTasks();
    chat.finalizeAllRunningSubagentTasks();
    try {
      const res = await request(app()).get(`/threads/${t.id}`);

      expect(res.status).toBe(200);
      // QueuedMessage wire shape: id = String(row id), text = prompt, createdAt.
      expect(res.body.data.queuedMessages).toEqual([
        { id: a.id, text: 'first queued', createdAt: a.createdAt },
        { id: b.id, text: 'second queued', createdAt: b.createdAt },
      ]);
    } finally {
      reopened.close();
    }
  });

  it('[ac:ac-po-przeladowaniu-watku-delegacja-prze] after the turn closes, a delegation cut before subagent_completed comes back abandoned', async () => {
    const t = chat.createThread('t');
    chat.startSubagentTask(t.id, 'sub_1', 'Explore M05', 'tu_task');
    // No `subagent_completed` ever arrives; closing the turn runs its finalizer
    // (`runAgentTurn`'s finally → `finalizeRunningSubagentTasks`).
    chat.finalizeRunningSubagentTasks(t.id);

    const res = await request(app()).get(`/threads/${t.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.subagentTasks).toEqual([
      expect.objectContaining({ taskId: 'sub_1', status: 'abandoned' }),
    ]);
    expect(res.body.data.subagentTasks[0].status).not.toBe('running');
  });
});

/**
 * 0.2.87 (M44): `chat_thread.context_type` has no CHECK, so an unknown literal can sit in
 * the database. Reads stay resilient (the raw value is hydrated, never mapped to `chat`),
 * but a turn is an application error and never reaches `runAgentTurn`.
 */
describe('unknown context_type is an application error (0.2.87)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-ctx-'));
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = (overrides: Record<string, unknown> = {}) => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
      ...overrides,
    } as unknown as AgentTurnDeps;
    return express()
      .use(express.json())
      .use('/threads', threadsRouter(deps))
      .use((err: { code?: string; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(500).json({ error: { code: err.code ?? 'INTERNAL', message: err.message } });
      });
  };

  it('hydrates the raw value instead of silently falling back to chat', () => {
    const t = chat.createThread('t');
    db.prepare(`UPDATE chat_thread SET context_type = 'bogus' WHERE id = ?`).run(t.id);

    expect(chat.getThreadMeta(t.id)?.contextType).toBe('bogus');
  });

  it('POST /:id/ask refuses the turn without calling runAgentTurn', async () => {
    const t = chat.createThread('t');
    db.prepare(`UPDATE chat_thread SET context_type = 'bogus' WHERE id = ?`).run(t.id);

    const res = await request(app()).post(`/threads/${t.id}/ask`).send({ message: 'hi' });

    expect(res.status).toBe(500);
    expect(res.body.error.message).toContain("unknown context_type 'bogus'");
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('a keyring that cannot decrypt the stored key answers 503 AGENT_UNAVAILABLE', async () => {
    const { AgentTurnError } = await import('../../shared/agent-turn.js');
    const t = chat.createThread('t');

    const res = await request(
      app({
        agentCredentialService: {
          getDecrypted: () => {
            throw new AgentTurnError('AGENT_UNAVAILABLE', 'Stored Anthropic API key cannot be decrypted');
          },
        },
      }),
    )
      .post(`/threads/${t.id}/ask`)
      .send({ message: 'hi' });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AGENT_UNAVAILABLE');
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('GET /:id returns childThreads resolved from the column pair', async () => {
    const parent = chat.createThread('parent');
    const child = chat.createThread('child', { parentThreadId: parent.id, spawnedByToolUseId: 'tu_1' });

    const res = await request(app()).get(`/threads/${parent.id}`);

    expect(res.body.data.childThreads).toEqual([{ id: child.id, spawnedByToolUseId: 'tu_1', contextType: 'chat' }]);
  });
});

/**
 * 2.1.9 (M11 `m11askrul`) — the `answer` of an `ask` turn, as the peer's
 * endpoint returns it to every transport (`c4s ask`, `c4s agent --ct ask`, MCP
 * `c4s-tools.ask`). `runAgentTurn` is mocked; the plans root is a stub whose
 * listing changes "during" the turn, exactly as a `create_plan` call would.
 */
/**
 * 2.1.88 (M05 `za3t91al`): the processing belongs to a CONSULTATION TURN — a turn
 * of a thread founded as a consultation thread (`chat_thread.consultation`) —
 * not to a value. The fixture thread is one; a turn outside consultation gets
 * its answer unchanged, whatever its value.
 */
describe('POST /:id/ask — the answer names the plan by its project-relative path (2.1.9)', () => {
  let dir: string;
  let thread: ChatThreadMeta;
  let consultation: boolean;
  let plans: Array<{ path: string; hash: string }>;
  let briefs: Array<{ path: string; hash: string }>;
  let briefListings: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-ask-answer-'));
    thread = makeThread({ contextType: 'pages_reader' });
    consultation = true;
    plans = [{ path: 'older-plan.md', hash: 'h-old' }];
    briefs = [{ path: 'older-brief.md', hash: 'b-old' }];
    briefListings = 0;
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        getInitialArchitectureConfig: () => null,
        isConsultationThread: (id: string) => id === thread.id && consultation,
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
      planService: {
        rootDir: path.join(dir, '.claude4spec', 'plans'),
        listPlans: () => plans.map((p) => ({ ...p })),
      },
      briefService: {
        rootDir: path.join(dir, '.claude4spec', 'briefs'),
        listBriefs: () => {
          briefListings += 1;
          return briefs.map((b) => ({ ...b }));
        },
      },
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };

  /** The mocked turn leaves a plan (as `create_plan` would) and answers `answer`. */
  const turnLeavesPlan = (answer: string) =>
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      plans.push({ path: 'rename-the-endpoint.md', hash: 'h-new' });
      return { threadId: input.thread.id, answer, messages: [] };
    });

  it('[ac:ac-answer-tury-ask-ktora-zostawila-plan] a turn that left a plan answers with that plan\'s path relative to the peer project', async () => {
    turnLeavesPlan('I cannot edit the specification, so I left a plan for its author.');

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.status).toBe(200);
    expect(res.body.answer).toContain('I cannot edit the specification, so I left a plan for its author.');
    expect(res.body.answer).toContain('.claude4spec/plans/rename-the-endpoint.md');
    // Only the plan THIS turn left — an untouched older plan is not reported.
    expect(res.body.answer).not.toContain('older-plan.md');
  });

  it('[ac:ac-answer-tury-ask-ktora-zostawila-plan] an answer that already names the plan relatively is returned as is — the path is not repeated', async () => {
    const answer = 'Left a plan: `.claude4spec/plans/rename-the-endpoint.md`.';
    turnLeavesPlan(answer);

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.body.answer).toBe(answer);
  });

  it('[ac:ac-answer-tury-ask-ktora-zostawila-plan] a turn that left no plan gets no plan line', async () => {
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => ({
      threadId: input.thread.id,
      answer: 'The endpoint returns 404 for an unknown id.',
      messages: [],
    }));

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'What does it return?' });

    expect(res.body.answer).toBe('The endpoint returns 404 for an unknown id.');
  });

  it('[ac:ac-answer-tury-ask-nie-zawiera-sciezki-b] the answer carries the peer project directory neither bare nor as the prefix of an absolute path — under its given and its real spelling', async () => {
    const real = fs.realpathSync(dir);
    turnLeavesPlan(
      `I left the plan at ${path.join(dir, '.claude4spec', 'plans', 'rename-the-endpoint.md')}; ` +
        `the page is ${path.join(real, 'pages', 'api.md')}. The project lives in ${dir}, also known as ${real}.`,
    );

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.status).toBe(200);
    // Neither spelling survives — not bare, not as a prefix.
    expect(res.body.answer).not.toContain(dir);
    expect(res.body.answer).not.toContain(real);
    // `<cwd>/x` → `x`, bare `<cwd>` → `.`.
    expect(res.body.answer).toBe(
      'I left the plan at .claude4spec/plans/rename-the-endpoint.md; the page is pages/api.md. ' +
        'The project lives in ., also known as ..',
    );
    // Rewritten in place, so the plan is named once — no appended duplicate line.
    expect(res.body.answer).not.toContain('Plan: `');
  });

  it('[ac:ac-answer-tury-ask-nie-zawiera-sciezki-b] the persisted message is not processed — only the HTTP answer is', async () => {
    const raw = `See ${path.join(dir, 'pages', 'api.md')}.`;
    const messages = [{ id: 'm1', role: 'assistant', content: raw }];
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => ({
      threadId: input.thread.id,
      answer: raw,
      messages: messages as never[],
    }));

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Where is it?' });

    expect(res.body.answer).toBe('See pages/api.md.');
    // What the turn stored (and returns as its messages) stays as the agent wrote it.
    expect(res.body.messages[0].content).toBe(raw);
  });

  it('[ac:ac-gdy-answer-tury-ask-nie-wymienia-plan] an answer that does not name the plan the turn created ends with the line Plan: `<path relative to the peer project>`', async () => {
    turnLeavesPlan('I cannot edit the specification, so I left a plan for its author.');

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.status).toBe(200);
    const lines = (res.body.answer as string).split('\n');
    expect(lines[0]).toBe('I cannot edit the specification, so I left a plan for its author.');
    // The LAST line, exactly in this form, relative to the project — never the directory.
    expect(lines[lines.length - 1]).toBe('Plan: `.claude4spec/plans/rename-the-endpoint.md`');
    expect(res.body.answer).not.toContain(dir);
    // Only the plan this turn left — the untouched older plan gets no line.
    expect(res.body.answer).not.toContain('older-plan.md');
  });

  it('[ac:ac-gdy-answer-tury-ask-nie-wymienia-plan] a plan CHANGED in the turn (content hash differs) gets its line too, one line per plan', async () => {
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      plans[0] = { path: 'older-plan.md', hash: 'h-old-edited' };
      plans.push({ path: 'rename-the-endpoint.md', hash: 'h-new' });
      return { threadId: input.thread.id, answer: 'Updated one plan and wrote another.', messages: [] };
    });

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    const lines = (res.body.answer as string).split('\n');
    expect(lines.slice(-2)).toEqual([
      'Plan: `.claude4spec/plans/older-plan.md`',
      'Plan: `.claude4spec/plans/rename-the-endpoint.md`',
    ]);
    expect((res.body.answer as string).match(/^Plan: `/gm)).toHaveLength(2);
  });

  it('[ac:ac-gdy-answer-tury-ask-nie-wymienia-plan] a plan the answer already names gets no second line', async () => {
    const answer = 'Left a plan: `.claude4spec/plans/rename-the-endpoint.md`.';
    turnLeavesPlan(answer);

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.body.answer).toBe(answer);
    expect(res.body.answer).not.toContain('Plan: `');
  });

  it('[ac:ac-sciezka-bezwzgledna-spoza-katalogu-pr] an absolute path outside the peer project passes through the answer unchanged', async () => {
    const outside = [
      '/etc/hosts',
      path.join(os.tmpdir(), 'some-other-project', 'pages', 'a.md'),
      // A sibling whose name starts with the project directory's name.
      `${dir}-old/pages/a.md`,
      // A path that merely CONTAINS the project directory's spelling.
      `/mnt/backup${dir}/pages/a.md`,
    ];
    const answer = `Compare ${outside.join(', ')} with ${path.join(dir, 'pages', 'a.md')}.`;
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => ({ threadId: input.thread.id, answer, messages: [] }));

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Where else is it?' });

    expect(res.status).toBe(200);
    expect(res.body.answer).toBe(`Compare ${outside.join(', ')} with pages/a.md.`);
  });

  it('a turn outside consultation gets its answer unchanged — no scrub, no plan line — whatever its value', async () => {
    consultation = false;
    for (const contextType of ['chat', 'pages_reader'] as const) {
      // `ask` here is the consultation VALUE opened directly, not a consultation thread.
      thread = makeThread({ contextType });
      const answer = `The page is ${path.join(dir, 'pages', 'api.md')}.`;
      turnLeavesPlan(answer);

      const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

      expect(res.status, contextType).toBe(200);
      expect(res.body.answer, contextType).toBe(answer);
    }
  });

  it('a consultation thread of another value gets the processing too — the origin decides, not the value', async () => {
    thread = makeThread({ contextType: 'chat' });
    turnLeavesPlan(`See ${path.join(dir, 'pages', 'api.md')}.`);

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please rename the endpoint.' });

    expect(res.body.answer).toBe('See pages/api.md.\n\nPlan: `.claude4spec/plans/rename-the-endpoint.md`');
  });

  it('[ac:ac-answer-tury-konsultacji-projektu-code] a consultation turn of a codebase project that created a brief and did not name it ends with the line Brief: `.claude4spec/briefs/<slug>.md`', async () => {
    thread = makeThread({ contextType: 'codebase_chat' });
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      briefs.push({ path: 'brief-2026-12-12-fix-404.md', hash: 'b-new' });
      return { threadId: input.thread.id, answer: 'code-fix: the route ignores the id. I left a brief.', messages: [] };
    });

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Please write a brief for it.' });

    expect(res.status).toBe(200);
    const lines = (res.body.answer as string).split('\n');
    expect(lines[lines.length - 1]).toBe('Brief: `.claude4spec/briefs/brief-2026-12-12-fix-404.md`');
    // No plan line in a codebase consultation, and the untouched brief gets no line.
    expect(res.body.answer).not.toContain('Plan: `');
    expect(res.body.answer).not.toContain('older-brief.md');
  });

  it('[ac:ac-answer-tury-konsultacji-projektu-code] a CHANGED brief gets its line too; a brief the answer already names gets none', async () => {
    thread = makeThread({ contextType: 'codebase_chat' });
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      briefs[0] = { path: 'older-brief.md', hash: 'b-old-edited' };
      briefs.push({ path: 'named.md', hash: 'b-named' });
      return { threadId: input.thread.id, answer: 'See `.claude4spec/briefs/named.md`.', messages: [] };
    });

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Refine it.' });

    expect(res.body.answer).toBe('See `.claude4spec/briefs/named.md`.\n\nBrief: `.claude4spec/briefs/older-brief.md`');
  });

  it('[ac:ac-answer-tury-konsultacji-projektu-code] a consultation turn of a spec project (`ask`) gets no Brief: line even when the briefs listing changes during the turn — and does not list the briefs', async () => {
    thread = makeThread({ contextType: 'pages_reader' });
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      // Another thread of the same project writes a brief while this turn runs.
      briefs.push({ path: 'from-another-thread.md', hash: 'b-other' });
      return { threadId: input.thread.id, answer: 'The endpoint returns 404.', messages: [] };
    });

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'What does it return?' });

    expect(res.status).toBe(200);
    expect(res.body.answer).toBe('The endpoint returns 404.');
    expect(res.body.answer).not.toContain('Brief: `');
    // A value without the `brief` class does not pay for listing the briefs.
    expect(briefListings).toBe(0);
  });

  it('a turn outside consultation gets no Brief: line even when it wrote a brief', async () => {
    consultation = false;
    thread = makeThread({ contextType: 'codebase_chat' });
    runAgentTurnMock.mockImplementationOnce(async (_deps, input) => {
      briefs.push({ path: 'from-ui.md', hash: 'b-ui' });
      return { threadId: input.thread.id, answer: 'Saved.', messages: [] };
    });

    const res = await request(app()).post(`/threads/${thread.id}/ask`).send({ message: 'Yes, write it.' });

    expect(res.body.answer).toBe('Saved.');
  });
});

/**
 * M05 DB (L1) — the thread and its messages live in the project's SQLite
 * database: they survive a restart (a new connection on the same file) and
 * `GET /api/threads/:id` hands them back, whole by default and page by page when
 * the caller asks for a window.
 *
 * ASSUMPTION:dev-0002 — without `limit` the route returns every message (what the
 * persistence criterion asks for); the M05 API deviation row "limit defaults to
 * 100" is not applied.
 */
describe('GET /threads/:id — persisted history (M05 L1)', () => {
  let dir: string;
  let dbFile: string;

  const app = (chat: ChatService) => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };

  const open = (): { db: Database.Database; chat: ChatService } => {
    const db = new Database(dbFile);
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    return { db, chat: new ChatService(db) };
  };

  const seed = (count: number): string => {
    const { db, chat } = open();
    const t = chat.createThread('long');
    for (let i = 1; i <= count; i++) {
      chat.addMessage(t.id, i % 2 ? 'user' : 'assistant', JSON.stringify({ text: `m${i}` }));
    }
    db.close();
    return t.id;
  };

  const texts = (messages: Array<{ content: string }>): string[] =>
    messages.map((m) => (JSON.parse(m.content) as { text: string }).text);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-history-'));
    dbFile = path.join(dir, 'chat.db');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-watki-czatu-sa-persystowane-w-sqlite] returns the thread and all its messages after reopening the SQLite file', async () => {
    const threadId = seed(130);

    // A fresh connection on the same file — nothing is held in memory.
    const { db, chat } = open();
    try {
      const res = await request(app(chat)).get(`/threads/${threadId}`);
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(threadId);
      expect(res.body.data.title).toBe('long');
      expect(res.body.data.messages).toHaveLength(130);
      expect(texts(res.body.data.messages)).toEqual(Array.from({ length: 130 }, (_, i) => `m${i + 1}`));
    } finally {
      db.close();
    }
  });

  it('[ac:ac-watek-z-bardzo-dluga-historia-get-api] pages the messages of a long thread with ?limit=50&offset=0', async () => {
    const threadId = seed(120);
    const { db, chat } = open();
    try {
      const first = await request(app(chat)).get(`/threads/${threadId}?limit=50&offset=0`);
      expect(first.status).toBe(200);
      expect(first.body.data.messages).toHaveLength(50);
      expect(texts(first.body.data.messages)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 1}`));

      const next = await request(app(chat)).get(`/threads/${threadId}?limit=50&offset=50`);
      expect(texts(next.body.data.messages)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 51}`));

      const last = await request(app(chat)).get(`/threads/${threadId}?limit=50&offset=100`);
      expect(last.body.data.messages).toHaveLength(20);
    } finally {
      db.close();
    }
  });
});

/**
 * 2.1.74 — `create_thread`'s `zachowanie`: a context other than chat / ask is
 * refused with VALIDATION, because a brief or patch thread needs an existing
 * artifact file — the artifact kind's owner or the bubble dispatcher founds it,
 * not this operation. Nothing is inserted on a refusal.
 */
describe('POST /threads — create_thread refuses brief / patch contexts (2.1.74)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-create-'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rowCount = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

  it('[entity:create-thread] a patch context is 400 VALIDATION naming the existing artifact file and its founders (the kind\'s owner route, the bubble dispatcher); the retired brief is 400 VALIDATION as a value outside the registry; no row is inserted', async () => {
    // 2.1.151 (M44 `3f5ej79s`, M74 `t6h0l0p3`): `brief` is no value of the registry any more.
    const retired = await request(app()).post('/threads').send({ title: 't', context_type: 'brief' });
    expect(retired.status).toBe(400);
    expect(retired.body.error.code).toBe('VALIDATION');
    expect(retired.body.error.message).toMatch(/is not a value of this project's context-type registry/);
    for (const contextType of ['patch']) {
      const res = await request(app()).post('/threads').send({ title: 't', context_type: contextType });
      expect(res.status, contextType).toBe(400);
      expect(res.body.error.code, contextType).toBe('VALIDATION');
      expect(res.body.error.message, contextType).toMatch(/existing artifact file/);
      expect(res.body.error.message, contextType).toContain('/api/artifacts/:kind/:path/threads');
      expect(res.body.error.message, contextType).toMatch(/bubble dispatcher/);
    }
    expect(rowCount()).toBe(0);
  });

  it('[ac:ac-post-api-threads-z-context-type-pages] [entity:create-thread] chat (the default) and pages_reader are founded here with 201; the retired ask is refused', async () => {
    const plain = await request(app()).post('/threads').send({ title: 'plain' });
    expect(plain.status).toBe(201);
    const reader = await request(app()).post('/threads').send({ context_type: 'pages_reader' });
    expect(reader.status).toBe(201);
    expect(reader.body.data.contextType).toBe('pages_reader');
    // 2.1.176 (M44 `3f5ej79s`): `ask` is retired without an alias.
    const retired = await request(app()).post('/threads').send({ context_type: 'ask' });
    expect(retired.status).toBe(400);
    expect(retired.body.error.code).toBe('VALIDATION');
    const types = (db.prepare('SELECT context_type FROM chat_thread ORDER BY context_type').all() as Array<{ context_type: string }>).map((r) => r.context_type);
    expect(types).toEqual(['chat', 'pages_reader']);
  });
});

/**
 * 2.1.88 (M05 `6vum1iqz`, `post-api-threads`, `create-thread-request`) — the
 * generic create-thread route reads THIS project's context-type registry:
 * `context_type` takes a value with `Wejście: nowy wątek` (`domyślny` contains
 * it), none gives the `domyślny` value, and `entry: "consultation"` founds a
 * consultation thread in the `konsultacja` value, the origin recorded on the row.
 */
describe('POST /threads — values of the project registry and the consultation entry (2.1.88)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  const app = (contextTypes?: readonly string[]) => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
      ...(contextTypes ? { contextTypes } : {}),
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-entry-'));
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

  const rows = () =>
    db.prepare('SELECT id, context_type, consultation FROM chat_thread ORDER BY created_at, rowid').all() as Array<{
      id: string;
      context_type: string;
      consultation: number;
    }>;
  /** The registry rows by entry, read from the code map — not spelled out here. */
  const withoutNewThread = CONTEXT_TYPE_ROWS.filter((r) => !r.entry.includes('new-thread') && !r.entry.includes('default')).map(
    (r) => r.value,
  );
  const opensNewThread = CONTEXT_TYPE_ROWS.filter((r) => r.entry.includes('new-thread') || r.entry.includes('default')).map(
    (r) => r.value,
  );

  /** The `chat-thread-meta` response DTO: its required fields, `messageCount` included. */
  const expectThreadMeta = (data: Record<string, unknown>) => {
    for (const field of ['id', 'title', 'lastSessionId', 'initialArchitectureConfig', 'createdAt', 'updatedAt']) {
      expect(data, field).toHaveProperty(field);
    }
    expect(typeof data.id).toBe('string');
    expect(typeof data.createdAt).toBe('string');
    expect(typeof data.updatedAt).toBe('string');
  };

  it('[ac:ac-post-api-threads-bez-pola-context-typ] without context_type the thread gets the value with `Wejście: domyślny`', async () => {
    const res = await request(app()).post('/threads').send({ title: 'plain' });
    expect(res.status).toBe(201);
    const defaultValue = CONTEXT_TYPE_ROWS.find((r) => r.entry.includes('default'))!.value;
    expect(defaultValue).toBe(defaultContextType());
    expect(res.body.data.contextType).toBe(defaultValue);
    expect(rows()).toEqual([{ id: res.body.data.id, context_type: defaultValue, consultation: 0 }]);
  });

  it('[ac:ac-post-api-threads-z-wartoscia-bez-wejscia] a value without `Wejście: nowy wątek` is 400 VALIDATION, and no row is founded', async () => {
    expect(withoutNewThread.length).toBeGreaterThan(0);
    for (const value of withoutNewThread) {
      const res = await request(app()).post('/threads').send({ context_type: value });
      expect(res.status, value).toBe(400);
      expect(res.body.error.code, value).toBe('VALIDATION');
    }
    // A value outside the project's registry is refused the same way.
    const outside = await request(app(['chat', 'patch'])).post('/threads').send({ context_type: 'pages_reader' });
    expect(outside.status).toBe(400);
    expect(outside.body.error.code).toBe('VALIDATION');
    const bogus = await request(app()).post('/threads').send({ context_type: 'bogus' });
    expect(bogus.status).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('[entity:post-api-threads] every value with `nowy wątek` is founded with 201 and a chat-thread-meta body; nothing else is', async () => {
    for (const value of opensNewThread) {
      const res = await request(app()).post('/threads').send({ context_type: value, title: `t-${value}` });
      expect(res.status, value).toBe(201);
      expectThreadMeta(res.body.data);
      expect(res.body.data.contextType, value).toBe(value);
      expect(res.body.data.title, value).toBe(`t-${value}`);
    }
    expect(rows().map((r) => [r.context_type, r.consultation])).toEqual(opensNewThread.map((v) => [v, 0]));
  });

  it('[ac:ac-post-api-threads-z-entry-consultation] `entry: "consultation"` founds the thread in the registry\'s `Wejście: konsultacja` value, recorded as a consultation thread', async () => {
    const res = await request(app()).post('/threads').send({ entry: 'consultation' });
    expect(res.status).toBe(201);
    const value = CONTEXT_TYPE_ROWS.find((r) => r.entry.includes('consultation'))!.value;
    expect(res.body.data.contextType).toBe(value);
    expectThreadMeta(res.body.data);
    expect(rows()).toEqual([{ id: res.body.data.id, context_type: value, consultation: 1 }]);
    expect(chat.isConsultationThread(res.body.data.id)).toBe(true);
  });

  it('[ac:ac-post-api-threads-z-entry-i-context-ty] `entry` and `context_type` together are 400 VALIDATION, and no row is founded', async () => {
    for (const ct of ['chat', 'pages_reader']) {
      const res = await request(app()).post('/threads').send({ entry: 'consultation', context_type: ct });
      expect(res.status, ct).toBe(400);
      expect(res.body.error.code, ct).toBe('VALIDATION');
    }
    expect(rows()).toHaveLength(0);
  });

  it('[entity:create-thread-request] `entry` takes only "consultation"; a non-string context_type is refused', async () => {
    const other = await request(app()).post('/threads').send({ entry: 'peer' });
    expect(other.status).toBe(400);
    expect(other.body.error.code).toBe('VALIDATION');
    const notString = await request(app()).post('/threads').send({ context_type: 7 });
    expect(notString.status).toBe(400);
    expect(notString.body.error.code).toBe('VALIDATION');
    expect(rows()).toHaveLength(0);
    // The three fields, all optional: an empty body is valid.
    expect((await request(app()).post('/threads').send({})).status).toBe(201);
  });

  it('[ac:ac-konsultacja-projektu-bez-wartosci-z-w] a registry without a `Wejście: konsultacja` value answers 422 PROJECT_WITHOUT_CONSULTATION, and no thread is founded', async () => {
    const res = await request(app(['chat', 'patch'])).post('/threads').send({ entry: 'consultation' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PROJECT_WITHOUT_CONSULTATION');
    expect(rows()).toHaveLength(0);
  });

  it('[ac:ac-post-api-threads-id-ask-dziala-dla-wa] POST /:id/ask runs a turn in a thread of every value of the registry', async () => {
    const threads = CONTEXT_TYPE_ROWS.map((r) =>
      chat.createThread(null, {
        contextType: r.value,
        ...(r.value === 'codebase_chat' ? { briefPath: 'v1.md' } : {}),
        ...(r.value === 'patch' ? { patchPath: 'p.md' } : {}),
        // 2.1.115: a role thread is founded with its workflow step pin (the store's invariant).
        ...(r.value === 'brief_implementation' ? { workflowStepPin: { runPath: 'v1-to-v2.json', node: 'planner', path: 'planner' } } : {}),
      }),
    );
    for (const t of threads) {
      const res = await request(app()).post(`/threads/${t.id}/ask`).send({ message: 'hi' });
      expect(res.status, t.contextType).toBe(200);
      expect(res.body.threadId, t.contextType).toBe(t.id);
    }
    expect(runAgentTurnMock.mock.calls.map((c) => (c[1] as unknown as { thread: { contextType: string } }).thread.contextType)).toEqual(
      CONTEXT_TYPE_ROWS.map((r) => r.value),
    );
  });
});

/**
 * M05 (`cux4nyp4`, "Stan wątku na liście") — every `GET /api/threads` row carries
 * the thread's list state: plan mode and file, the work indicators `isLive` and
 * `awaitingInput` read off the in-memory registries (injected predicates), and
 * `hasUnread` from the 1:1 join with `chat_thread_read`.
 */
describe('GET /threads — list state of a row (M05 `cux4nyp4`)', () => {
  const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;
  let live: Set<string>;
  let awaiting: Set<string>;
  let clockMs: number;

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };
  const listRow = async (id: string): Promise<ChatThreadMeta> => {
    const res = await request(app()).get('/threads?limit=100');
    expect(res.status).toBe(200);
    const row = (res.body.data as ChatThreadMeta[]).find((r) => r.id === id);
    expect(row, id).toBeDefined();
    return row!;
  };
  const tick = (ms = 1000) => {
    clockMs += ms;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-list-state-'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    live = new Set();
    awaiting = new Set();
    clockMs = Date.parse('2026-12-10T18:00:00.000Z');
    chat = new ChatService(
      db,
      (id) => live.has(id),
      (id) => awaiting.has(id),
      () => new Date(clockMs),
    );
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-wiersz-get-api-threads-watku-w-ktorym] a thread with a turn in progress has isLive: true; the others false', async () => {
    const working = chat.createThread('working');
    const idle = chat.createThread('idle');
    live.add(working.id);

    expect((await listRow(working.id)).isLive).toBe(true);
    expect((await listRow(idle.id)).isLive).toBe(false);
    expect((await listRow(working.id)).awaitingInput).toBe(false);
  });

  it('[ac:ac-wiersz-get-api-threads-watku-w-ktorym-2] a thread where the agent waits for an answer has awaitingInput: true, and isLive with it', async () => {
    const asking = chat.createThread('asking');
    const other = chat.createThread('other');
    live.add(asking.id);
    awaiting.add(asking.id);
    live.add(other.id);

    const row = await listRow(asking.id);
    expect(row.awaitingInput).toBe(true);
    expect(row.isLive).toBe(true);
    expect((await listRow(other.id)).awaitingInput).toBe(false);
  });

  it('[entity:chat-thread-meta] [section:vxt6l2bs] a workflow thread has no row, even when settled; every row has kind agent', async () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const conversation = chat.createThread('conversation');
    chat.markThreadSettled(wf.id);

    const res = await request(app()).get('/threads?limit=100');
    expect(res.status).toBe(200);
    const rows = res.body.data as ChatThreadMeta[];
    expect(rows.map((r) => r.id)).toEqual([conversation.id]);
    for (const r of rows) expect(r.kind).toBe('agent');
  });

  it('[ac:ac-wiersz-get-api-threads-watku-z-przypi] a thread with an attached plan has the plan file path in planPath; the row carries planMode, planPosture and usage', async () => {
    const planned = chat.createThread('planned');
    chat.attachPlanToThread(planned.id, 'feature/cleanup.md');
    chat.updateThreadSettings(planned.id, { planMode: true });
    chat.setLastUsage(planned.id, { inputTokens: 10, outputTokens: 5 } as Parameters<ChatService['setLastUsage']>[1]);
    const bare = chat.createThread('bare');

    const row = await listRow(planned.id);
    expect(row.planPath).toBe('feature/cleanup.md');
    expect(row.planMode).toBe(true);
    expect(row.planPosture).toBe(chat.getThreadMeta(planned.id)!.planPosture);
    expect(row.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    const bareRow = await listRow(bare.id);
    expect(bareRow).toMatchObject({ planPath: null, planMode: false, usage: null });
    for (const key of ['planMode', 'planPosture', 'planPath', 'usage', 'isLive', 'awaitingInput', 'hasUnread']) {
      expect(bareRow, key).toHaveProperty(key);
    }
  });

  it('[ac:ac-watek-ktory-nigdy-nie-spoczal-ma-w-wi] a thread that never settled has hasUnread: false, without a read-state row', async () => {
    const t = chat.createThread('fresh');
    chat.addMessage(t.id, 'user', JSON.stringify({ text: 'hi' }));

    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread_read`).get()).toEqual({ n: 0 });
    expect((await listRow(t.id)).hasUnread).toBe(false);
  });

  it('[entity:chat-thread-meta] a thread whose turn settled after its last read has hasUnread: true; a read after the settle clears it', async () => {
    const t = chat.createThread('t');
    chat.markThreadSettled(t.id);
    // Settled, never read — unread.
    expect((await listRow(t.id)).hasUnread).toBe(true);

    tick();
    chat.markThreadRead(t.id);
    expect((await listRow(t.id)).hasUnread).toBe(false);

    tick();
    chat.markThreadSettled(t.id);
    expect((await listRow(t.id)).hasUnread).toBe(true);
  });

  it('markThreadSettled writes last_settled_at in ISO from the app clock, bumps updated_at and moves the thread to the top', async () => {
    const older = chat.createThread('older');
    const newer = chat.createThread('newer');
    db.prepare(`UPDATE chat_thread SET created_at = '2026-12-10 17:00:00', updated_at = '2026-12-10 17:00:00' WHERE id = ?`).run(older.id);
    db.prepare(`UPDATE chat_thread SET created_at = '2026-12-10 17:30:00', updated_at = '2026-12-10 17:30:00' WHERE id = ?`).run(newer.id);

    chat.markThreadSettled(older.id);

    expect(db.prepare(`SELECT last_settled_at, updated_at FROM chat_thread WHERE id = ?`).get(older.id)).toEqual({
      last_settled_at: '2026-12-10T18:00:00.000Z',
      updated_at: '2026-12-10 18:00:00',
    });
    const res = await request(app()).get('/threads');
    expect(res.body.data.map((r: { id: string }) => r.id)).toEqual([older.id, newer.id]);
    expect(() => chat.markThreadSettled('ghost')).toThrow(/not found/);
  });

  it('markThreadRead upserts chat_thread_read with an ISO last_read_at and leaves the thread row (updatedAt) untouched', async () => {
    const t = chat.createThread('t');
    chat.markThreadSettled(t.id);
    const before = await listRow(t.id);

    tick();
    expect(chat.markThreadRead(t.id)).toEqual({ threadId: t.id, lastReadAt: '2026-12-10T18:00:01.000Z' });
    tick();
    expect(chat.markThreadRead(t.id)).toEqual({ threadId: t.id, lastReadAt: '2026-12-10T18:00:02.000Z' });

    expect(db.prepare(`SELECT thread_id, last_read_at FROM chat_thread_read`).all()).toEqual([
      { thread_id: t.id, last_read_at: '2026-12-10T18:00:02.000Z' },
    ]);
    expect((await listRow(t.id)).updatedAt).toBe(before.updatedAt);
  });

  it('markThreadRead refuses an unknown thread and a child thread with NOT_FOUND, writing no read row', () => {
    const parent = chat.createThread('parent');
    const banka = chat.createThread('banka', { parentThreadId: parent.id, spawnedByToolUseId: 'tu_1' });

    const codeOf = (fn: () => unknown): string | undefined => {
      try {
        fn();
      } catch (err) {
        return (err as { code?: string }).code;
      }
      return undefined;
    };
    expect(codeOf(() => chat.markThreadRead('ghost'))).toBe('NOT_FOUND');
    expect(codeOf(() => chat.markThreadRead(banka.id))).toBe('NOT_FOUND');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread_read`).get()).toEqual({ n: 0 });
  });

  it('the read-state join adds no rows and keeps the list sort and pagination', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const t = chat.createThread(`t${i}`);
      db.prepare(`UPDATE chat_thread SET created_at = ? WHERE id = ?`).run(`2026-12-10 1${i}:00:00`, t.id);
      chat.markThreadRead(t.id);
      ids.unshift(t.id);
    }
    const page1 = await request(app()).get('/threads?limit=2&offset=0');
    const page2 = await request(app()).get('/threads?limit=2&offset=2');
    expect([...page1.body.data, ...page2.body.data].map((r: { id: string }) => r.id)).toEqual(ids);
  });

  // M05 (`arz8g6uj`, "Kolejność na liście"): the list stands on the listing
  // moment — `last_settled_at`, or `created_at` for a thread that never settled.
  const setCreatedAt = (id: string, at: string) =>
    db.prepare(`UPDATE chat_thread SET created_at = ? WHERE id = ?`).run(at, id);
  const listIds = async (): Promise<string[]> => {
    const res = await request(app()).get('/threads?limit=100');
    expect(res.status).toBe(200);
    return (res.body.data as ChatThreadMeta[]).map((r) => r.id);
  };

  it('[ac:ac-get-api-threads-zwraca-wiersze-w-kole] GET /api/threads returns the rows by listedAt DESC, ties by id DESC; updated_at orders nothing', async () => {
    const a = chat.createThread('a');
    const b = chat.createThread('b');
    const c = chat.createThread('c');
    setCreatedAt(a.id, '2026-12-10 10:00:00');
    setCreatedAt(b.id, '2026-12-10 11:00:00');
    setCreatedAt(c.id, '2026-12-10 12:00:00');
    // The freshest updated_at of all — it must not lift `b`.
    db.prepare(`UPDATE chat_thread SET updated_at = '2099-01-01 00:00:00' WHERE id = ?`).run(b.id);
    // `a` settles at 2026-12-10T18:00:00Z, after every creation.
    chat.markThreadSettled(a.id);

    const res = await request(app()).get('/threads?limit=100');
    const rows = res.body.data as ChatThreadMeta[];
    expect(rows.map((r) => r.id)).toEqual([a.id, c.id, b.id]);
    const moments = rows.map((r) => Date.parse(r.listedAt));
    expect([...moments].sort((x, y) => y - x)).toEqual(moments);

    // A tie on the listing moment is broken by id DESC.
    const d = chat.createThread('d');
    const e = chat.createThread('e');
    for (const id of [b.id, c.id, d.id, e.id]) setCreatedAt(id, '2026-12-10 09:00:00');
    const tied = [b.id, c.id, d.id, e.id].sort().reverse();
    expect(await listIds()).toEqual([a.id, ...tied]);
  });

  it('[ac:ac-wiersz-get-api-threads-watku-ktory-sp] the row of a settled thread carries listedAt equal to its last settle', async () => {
    const t = chat.createThread('t');
    setCreatedAt(t.id, '2026-12-10 08:00:00');
    chat.markThreadSettled(t.id);
    expect((await listRow(t.id)).listedAt).toBe('2026-12-10T18:00:00.000Z');

    tick(60_000);
    chat.markThreadSettled(t.id);
    const row = await listRow(t.id);
    expect(row.listedAt).toBe('2026-12-10T18:01:00.000Z');
    expect(row.listedAt).toBe(
      (db.prepare(`SELECT last_settled_at FROM chat_thread WHERE id = ?`).get(t.id) as { last_settled_at: string })
        .last_settled_at,
    );
  });

  it('[ac:ac-wiersz-get-api-threads-watku-ktory-ni] the row of a thread that never settled carries listedAt equal to createdAt, in ISO', async () => {
    const t = chat.createThread('fresh');
    setCreatedAt(t.id, '2026-12-10 09:30:15');

    const row = await listRow(t.id);
    expect(row.listedAt).toBe('2026-12-10T09:30:15.000Z');
    // `created_at` is SQLite's UTC `YYYY-MM-DD HH:MM:SS`: the same instant.
    expect(row.createdAt).toBe('2026-12-10 09:30:15');
    expect(Date.parse(row.listedAt)).toBe(Date.parse(`${row.createdAt.replace(' ', 'T')}Z`));
  });

  it('[ac:ac-wiadomosc-zapisana-w-trakcie-tury-nie] a message written during a turn does not change the thread listedAt nor its place', async () => {
    const working = chat.createThread('working');
    const other = chat.createThread('other');
    setCreatedAt(working.id, '2026-12-10 10:00:00');
    setCreatedAt(other.id, '2026-12-10 11:00:00');
    const before = await listRow(working.id);
    const orderBefore = await listIds();
    expect(orderBefore).toEqual([other.id, working.id]);

    live.add(working.id);
    tick();
    chat.addMessage(working.id, 'user', JSON.stringify({ text: 'go' }));
    chat.addMessage(working.id, 'assistant', JSON.stringify({ text: 'working on it' }), null, null, null, false, 'streaming');

    const after = await listRow(working.id);
    expect(after.isLive).toBe(true);
    expect(after.messageCount).toBe(2);
    expect(after.listedAt).toBe(before.listedAt);
    expect(await listIds()).toEqual(orderBefore);
  });

  it('[ac:ac-zmiana-tytulu-watku-nie-zmienia-liste] a title change does not change the thread listedAt nor its place', async () => {
    const renamed = chat.createThread('old title');
    const other = chat.createThread('other');
    setCreatedAt(renamed.id, '2026-12-10 10:00:00');
    setCreatedAt(other.id, '2026-12-10 11:00:00');
    chat.markThreadSettled(other.id);
    const before = await listRow(renamed.id);
    const orderBefore = await listIds();

    tick();
    const res = await request(app()).patch(`/threads/${renamed.id}`).send({ title: 'new title' });
    expect(res.status).toBe(200);

    const after = await listRow(renamed.id);
    expect(after.title).toBe('new title');
    expect(after.listedAt).toBe(before.listedAt);
    expect(await listIds()).toEqual(orderBefore);
  });

  it('[ac:ac-wiersz-get-api-threads-watku-briefu-n] the row of a brief thread carries the briefPath of its brief', async () => {
    const brief = chat.createThread('brief', { contextType: 'codebase_chat', briefPath: '2-1-158-to-2-1-161.md' });
    const bare = chat.createThread('bare');

    expect((await listRow(brief.id)).briefPath).toBe('2-1-158-to-2-1-161.md');
    expect((await listRow(bare.id)).briefPath).toBeNull();
  });

  it('[ac:ac-wiersz-get-api-threads-watku-patcha-n] the row of a patch thread carries the patchPath of its patch', async () => {
    const patch = chat.createThread('patch', { contextType: 'patch', patchPath: 'drift/listed-at.md' });
    const bare = chat.createThread('bare');

    expect((await listRow(patch.id)).patchPath).toBe('drift/listed-at.md');
    expect((await listRow(bare.id)).patchPath).toBeNull();
  });
});

/**
 * 2.1.151 (M21 `gll5xhtr`, invariant L2) — `PATCH /threads/:id` with
 * `briefPath: null` is the repair behind the "Malformed thread context" banner:
 * it clears `brief_path` and nothing else. Any other `briefPath` value is refused.
 */
describe('PATCH /threads/:id — briefPath: null clears a malformed brief pin (2.1.151)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps)).use(errorHandler);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-brief-path-'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A `chat` thread with `brief_path` set by hand — the L2 break the banner reports. */
  const malformedThread = (): string => {
    const t = chat.createThread('malformed');
    db.prepare(`UPDATE chat_thread SET brief_path = ? WHERE id = ?`).run('v1.md', t.id);
    return t.id;
  };
  const rowOf = (id: string) => db.prepare('SELECT * FROM chat_thread WHERE id = ?').get(id) as Record<string, unknown>;
  const withoutRepairColumns = (row: Record<string, unknown>) => {
    const { brief_path: _b, updated_at: _u, ...rest } = row;
    return rest;
  };

  it('[ac:ac-watek-z-brief-path-not-null-ale-conte] briefPath: null answers 200 with briefPath null and leaves every other column as it was', async () => {
    const id = malformedThread();
    const before = rowOf(id);
    expect(before.brief_path).toBe('v1.md');

    const res = await request(app()).patch(`/threads/${id}`).send({ briefPath: null });
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(id);
    expect(res.body.data.briefPath).toBeNull();

    const after = rowOf(id);
    expect(after.brief_path).toBeNull();
    expect(withoutRepairColumns(after)).toEqual(withoutRepairColumns(before));
  });

  it('[ac:ac-watek-z-brief-path-not-null-ale-conte] any briefPath other than null is 400 VALIDATION, and the row is untouched', async () => {
    const id = malformedThread();
    const before = rowOf(id);

    const res = await request(app()).patch(`/threads/${id}`).send({ briefPath: 'x.md' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toBe('briefPath accepts only null');
    expect(rowOf(id)).toEqual(before);
  });

  it('[ac:ac-watek-z-brief-path-not-null-ale-conte] an empty body is 400 VALIDATION naming title, planMode or briefPath', async () => {
    const id = malformedThread();
    const before = rowOf(id);

    const res = await request(app()).patch(`/threads/${id}`).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toBe('title, planMode or briefPath required');
    expect(rowOf(id)).toEqual(before);
  });

  it('[ac:ac-watek-z-brief-path-not-null-ale-conte] briefPath: null on an unknown thread is 404 NOT_FOUND', async () => {
    const res = await request(app()).patch('/threads/ghost').send({ briefPath: null });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

/**
 * 2.2.8 — criterion 5.6-05 (M11 `m11askdsc`, `m11krit0`; M77 `tz2eshcu`,
 * `q7663nq1`, `3wkpfj2n`): consulting a project excluded by a `deny` entry for
 * `consultations:dispatch` ends with ACCESS_DENIED, and the peer's
 * create-thread route (`POST /threads` with `entry: "consultation"`) founds no
 * thread. The relation is the caller's own (the peer has no entry and does not
 * know who may consult it), so the refusal comes before the route: the caller's
 * `ask` is driven through the real admission, its engine pointed at this route.
 */
describe('POST /threads (entry: consultation) — a peer excluded by a deny entry founds no thread (2.2.8)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let dir: string;

  const peerApp = (contextTypes?: readonly string[]) => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      cwd: dir,
      roots: [],
      ...(contextTypes ? { contextTypes } : {}),
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/threads', threadsRouter(deps));
  };
  const rows = () => db.prepare('SELECT id, consultation FROM chat_thread').all() as Array<{ id: string; consultation: number }>;

  const record = (id: string): ProjectRecord => ({ id, cwd: `/projects/${id}`, projectType: 'spec' });
  const capabilitiesOfCopy = () => projectCapabilitySet(['pages', 'entities']);
  /** The caller A in the peer's workspace; `consultations:dispatch` toward others is `open`. */
  const callerDeps = (access?: AccessConfig): ProjectAddressingDeps => ({
    currentProjectId: 'A',
    currentCapabilities: capabilitiesOfCopy(),
    currentOthers: { 'consultations:dispatch': 'open' },
    readAccess: () => access,
    workspaceProjects: () => [record('A'), record('peer')],
    capabilitiesOfCopy,
  });

  /** The caller's `ask` (MCP tool, wired as the turn wires it), its engine posting to the peer's route. */
  async function ask(
    contextTypes: readonly string[] | undefined,
    access?: AccessConfig,
  ): Promise<Record<string, unknown>> {
    const app = peerApp(contextTypes);
    runAgentMock.mockImplementation(async () => {
      const res = await request(app).post('/threads').send({ entry: 'consultation' });
      if (res.status !== 201) {
        const { AgentError } = await import('../../core/agent/run-agent.js');
        throw new AgentError(res.body.error.code, res.body.error.message);
      }
      return { threadId: res.body.data.id, answer: 'ok' };
    });
    const { createCrossProjectReader } = await import('../workspace/project-addressing.js');
    const { buildC4sToolsServer } = await import('../mcp/c4s-tools.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const reader = createCrossProjectReader(callerDeps(access));
    const { server } = buildC4sToolsServer('ws', {
      admitConsultation: (project, outsideWorkspace) => reader.admitConsultation(project, undefined, { outsideWorkspace }),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const res = await client.callTool({ name: 'ask', arguments: { message: 'q', project: 'peer' } });
    return JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-threads-deny-'));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    runAgentMock.mockClear();
  });
  afterEach(async () => {
    const actual = await vi.importActual<typeof import('../../core/agent/run-agent.js')>('../../core/agent/run-agent.js');
    runAgentMock.mockImplementation(actual.runAgent);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:m11krit0] [section:q7663nq1] [section:3wkpfj2n] a deny entry → ACCESS_DENIED (level 2), the route is never reached and no thread is founded', async () => {
    const body = await ask(undefined, { peer: { deny: ['consultations:dispatch'] } });
    expect(body.code).toBe('ACCESS_DENIED');
    expect(body.details).toMatchObject({ level: 2, cell: 'consultations:dispatch', target: 'peer' });
    expect(runAgentMock).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
  });

  it('[section:tz2eshcu] without the deny entry the same route founds the consultation thread', async () => {
    const body = await ask(undefined);
    expect(body.code).toBeUndefined();
    expect(rows()).toEqual([{ id: body.threadId, consultation: 1 }]);
  });

  it('[section:3wkpfj2n] toward a peer without a consultation value the deny entry still comes first: ACCESS_DENIED, not 422 PROJECT_WITHOUT_CONSULTATION', async () => {
    const denied = await ask(['chat', 'patch'], { peer: { deny: ['consultations:dispatch'] } });
    expect(denied.code).toBe('ACCESS_DENIED');
    expect(runAgentMock).not.toHaveBeenCalled();
    // Without the entry the route answers with its own refusal.
    const refused = await ask(['chat', 'patch']);
    expect(refused.code).toBe('PROJECT_WITHOUT_CONSULTATION');
    expect(rows()).toHaveLength(0);
  });
});
