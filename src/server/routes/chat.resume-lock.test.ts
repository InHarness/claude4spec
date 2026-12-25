import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { chatRouter } from './chat.js';
import { threadsRouter } from './threads.js';
import { DEFAULT_MODEL } from '../../core/agent/models.js';
import type { AgentTurnDeps } from './agent-turn.js';
import type { ChatThreadMeta } from '../../shared/entities.js';
import { codeKindDeniedDirs } from '../../shared/root-kinds.js';

/**
 * M05 item 33 requires BOTH turn-starting routes to carry their own coverage of the
 * session lock — not just the shared helper and not just `POST /api/threads/:id/ask`.
 * The guard was once two byte-identical inline copies of which only one was tested, and
 * the untested one (headless `c4s ask`) was quietly unguarded for a while. A shared
 * helper removes the drift but not the need to prove each route actually calls it, in
 * the right place: the 409 must be produced BEFORE the SSE headers are flushed, because
 * after the flush the status can no longer be set and the client would see a 200 stream
 * carrying an error event instead.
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

const STATIC_MESSAGE =
  'Model, reasoning and filesystem scope are locked for the lifetime of a session. Start a new conversation to use the new settings.';

function makeThread(overrides: Partial<ChatThreadMeta> = {}): ChatThreadMeta {
  return {
    id: 't1',
    title: null,
    lastSessionId: 'sess-1',
    initialArchitectureConfig: null,
    currentTodoItems: null,
    planMode: false,
    usage: null,
    contextSize: null,
    planPath: null,
    hasSystemPrompt: false,
    contextType: 'chat',
    briefPath: null,
    patchPath: null,
    parentThreadId: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    awaitingInput: false,
    hasUnread: false,
    messageCount: 0,
    ...overrides,
  };
}

describe('POST /api/chat — RESUME_CONFIG_LOCKED wiring (M05 item 33)', () => {
  let dir: string;
  let thread: ChatThreadMeta;
  let snapshot: string | null;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-chat-resume-')));
    thread = makeThread();
    snapshot = null;
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        createThread: () => thread,
        getInitialArchitectureConfig: () => snapshot,
        updateThreadSettings: () => thread,
        clearQueued: () => [],
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/chat', chatRouter(deps));
  };

  const post = (body: Record<string, unknown>) =>
    request(app()).post('/chat').send({ prompt: 'hi', threadId: thread.id, ...body });

  it('409s with the static message and a dynamic violations[] when the FS scope changed', async () => {
    writeConfig({ agent: { allowedPaths: ['new'] } });
    snapshot = JSON.stringify({
      model: 'opus-5.5',
      architectureConfig: {},
      allowedPaths: [path.join(dir, 'old')],
    });

    const res = await post({ model: 'opus-5.5' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
    expect(res.body.error.message).toBe(STATIC_MESSAGE);
    expect(res.body.error.violations.map((v: { path: string }) => v.path)).toContain(
      'allowedPaths',
    );
    // A JSON 409, not an SSE stream — proof the guard ran before the headers flushed.
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  /**
   * 0.2.50 item 11 — a DELIBERATE omission, guarded here because it looks like a
   * bug to anyone tidying the snapshot.
   *
   * 2.1.128 (M05 `tpyeltwu`): the turn hands the adapter a group policy —
   * `keepToolGroups` and the `planMode` preset — and claude4spec deliberately
   * keeps both out of the turn-1 config snapshot, so the Plan Mode toggle keeps
   * working on a resumed thread, in BOTH directions. Adding either field "for
   * consistency" would silently turn every plan-mode toggle on an existing
   * conversation into a 409.
   *
   * The accepted risk is named rather than hidden: turning plan mode OFF
   * mid-thread hands the model shell access after it has already read the
   * transcript.
   */
  it('[ac:ac-plan-mode-pozostaje-przelaczalny-per] turning Plan Mode ON on a thread with last_session_id != null goes through without 409 RESUME_CONFIG_LOCKED', async () => {
    thread = makeThread({ lastSessionId: 'sess-1', planMode: false });
    snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });

    const res = await post({ model: 'opus-5.5', planMode: true });

    expect(res.status).not.toBe(409);
    expect(res.body?.error?.code).not.toBe('RESUME_CONFIG_LOCKED');
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
  });

  it('[ac:ac-plan-mode-pozostaje-przelaczalny-per-2] turning Plan Mode OFF on a thread with last_session_id != null goes through without 409 RESUME_CONFIG_LOCKED', async () => {
    thread = makeThread({ lastSessionId: 'sess-1', planMode: true });
    snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });

    const res = await post({ model: 'opus-5.5', planMode: false });

    expect(res.status).not.toBe(409);
    expect(res.body?.error?.code).not.toBe('RESUME_CONFIG_LOCKED');
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
  });

  /**
   * 0.2.53 — the pair that makes the guard's design decision observable.
   *
   * `agent.disableDirectFilesystemAccess` and `planMode` take away OVERLAPPING
   * groups, so a guard that compared the group policy handed to the adapter
   * could not tell them apart: it would 409 on a plan-mode toggle. The guard
   * compares the CONFIG FIELD from the turn-1 snapshot instead, and these two
   * tests pin both halves of that — the flag locks, the toggle does not.
   *
   * 2.1.128: `ac-flip-plan-mode-w-srodku-watku-nie-pow` is deprecated — its tag is
   * retired from the second test, which stays as a regression guard; the toggle's
   * behaviour is covered by `ac-plan-mode-pozostaje-przelaczalny-per` / `-2` above.
   */
  it('[ac:ac-wznowienie-watku-zalozonego-przy-inne] 409s when disableDirectFilesystemAccess changed since turn 1', async () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    snapshot = JSON.stringify({
      model: 'opus-5.5',
      architectureConfig: {},
      disableDirectFilesystemAccess: true,
    });

    const res = await post({ model: 'opus-5.5' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RESUME_CONFIG_LOCKED');
    expect(res.body.error.violations.map((v: { path: string }) => v.path)).toContain(
      'agent.disableDirectFilesystemAccess',
    );
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('does NOT 409 on a plan-mode flip while the flag is unchanged', async () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    snapshot = JSON.stringify({
      model: 'opus-5.5',
      architectureConfig: {},
      disableDirectFilesystemAccess: true,
    });
    thread = makeThread({ lastSessionId: 'sess-1', planMode: false });

    const res = await post({ model: 'opus-5.5', planMode: true });

    expect(res.status).not.toBe(409);
    expect(runAgentTurnMock).toHaveBeenCalled();
  });

  /**
   * A thread started before the field existed has no value to compare against,
   * so nothing is locked — the same "absent ⇒ not comparable" rule the library
   * applies to every other constraint. Without this, shipping 0.2.53 would make
   * every pre-existing conversation unresumable in one step.
   */
  it('does not lock a pre-0.2.53 snapshot that has no flag recorded', async () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });

    const res = await post({ model: 'opus-5.5' });

    expect(res.status).not.toBe(409);
    expect(runAgentTurnMock).toHaveBeenCalled();
  });

  /** The architecture config a resuming turn dispatches carries no group-policy field. */
  it('keeps planMode, keepToolGroups and disallowedToolGroups out of the dispatched architecture config', async () => {
    thread = makeThread({ lastSessionId: 'sess-1' });
    snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });

    await post({ model: 'opus-5.5', planMode: true });

    const [, input] = runAgentTurnMock.mock.calls.at(-1) as [
      unknown,
      { architectureConfig?: Record<string, unknown> },
    ];
    expect(input.architectureConfig ?? {}).not.toHaveProperty('planMode');
    expect(input.architectureConfig ?? {}).not.toHaveProperty('keepToolGroups');
    expect(input.architectureConfig ?? {}).not.toHaveProperty('disallowedToolGroups');
  });


  it('409s on a model change', async () => {
    snapshot = JSON.stringify({ model: 'haiku-4.5', architectureConfig: {} });

    // Must be selectable — anything else is a 400 before the resume guard runs.
    const res = await post({ model: 'opus-5.5' });

    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe(STATIC_MESSAGE);
    expect(res.body.error.violations.map((v: { path: string }) => v.path)).toContain('model');
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('lets a turn through when nothing locked has changed', async () => {
    writeConfig({ agent: { allowedPaths: ['same'] } });
    snapshot = JSON.stringify({
      model: 'opus-5.5',
      architectureConfig: {},
      allowedPaths: [path.join(dir, 'same')],
    });

    const res = await post({ model: 'opus-5.5' });

    expect(res.status).not.toBe(409);
    expect(runAgentTurnMock).toHaveBeenCalled();
  });

  it('does not lock a thread that is not resuming', async () => {
    thread = makeThread({ lastSessionId: null });
    writeConfig({ agent: { allowedPaths: ['whatever'] } });
    snapshot = JSON.stringify({ model: 'haiku-4.5', architectureConfig: {} });

    const res = await post({ model: 'opus-5.5' });

    expect(res.status).not.toBe(409);
  });

  /**
   * 0.2.112 — `claude_usePreset` is server-driven and read per request: absent
   * `agent.claudeUsePreset` now means `false`, and the server wins over the body.
   */
  describe('0.2.112 — claude_usePreset default false, server wins', () => {
    const dispatched = () => {
      const [, input] = runAgentTurnMock.mock.calls.at(-1) as [
        unknown,
        { architectureConfig?: Record<string, unknown> },
      ];
      return input.architectureConfig ?? {};
    };

    beforeEach(() => {
      thread = makeThread({ lastSessionId: null });
    });

    it('no agent.claudeUsePreset in config.json ⇒ claude_usePreset: false, even if the body asks for true', async () => {
      writeConfig({ agent: { conversationalLanguage: 'Polish' } });
      await post({ model: 'opus-5.5', effort: 'high', architectureConfig: { claude_usePreset: true } });
      expect(dispatched()).toMatchObject({ claude_usePreset: false, claude_effort: 'high' });
    });

    it('explicit true ⇒ claude_usePreset: true', async () => {
      writeConfig({ agent: { claudeUsePreset: true } });
      await post({ model: 'opus-5.5', architectureConfig: { claude_usePreset: false } });
      expect(dispatched().claude_usePreset).toBe(true);
    });

    it('re-reads the config per request (hot-reload, no restart)', async () => {
      writeConfig({ agent: { claudeUsePreset: true } });
      await post({ model: 'opus-5.5' });
      expect(dispatched().claude_usePreset).toBe(true);
      writeConfig({});
      await post({ model: 'opus-5.5' });
      expect(dispatched().claude_usePreset).toBe(false);
    });
  });

  describe('0.2.108 — the selectable list is enforced before dispatch', () => {
    it('400s a model outside the selectable list, even one the library still knows', async () => {
      const res = await post({ model: 'opus-5' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(res.body.error.message).toContain("'opus-5'");
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('400s (not 409s) a resumed thread whose turn-1 snapshot pinned a retired alias', async () => {
      snapshot = JSON.stringify({ model: 'opus-5', architectureConfig: {} });

      const res = await post({ model: 'opus-5.5' });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('new conversation');
      expect(runAgentTurnMock).not.toHaveBeenCalled();
    });

    it('does not refuse a retired snapshot alias on a thread with no session', async () => {
      thread = makeThread({ lastSessionId: null });
      snapshot = JSON.stringify({ model: 'opus-5', architectureConfig: {} });

      const res = await post({ model: 'opus-5.5' });

      expect(res.status).not.toBe(400);
      expect(runAgentTurnMock).toHaveBeenCalled();
    });

    it('runs a model-less request on the default', async () => {
      thread = makeThread({ lastSessionId: null });

      await post({});

      const [, input] = runAgentTurnMock.mock.calls.at(-1) as [unknown, { model: string }];
      expect(input.model).toBe(DEFAULT_MODEL);
    });
  });
});

/**
 * Both turn-starting routes on ONE fixture: `POST /api/chat` (interactive, SSE) and
 * `POST /api/threads/:id/ask` (headless). The same resuming request goes to each, and
 * what each answers is compared — the shared-helper contract, seen from the wire.
 */
describe('POST /api/chat and POST /api/threads/:id/ask — one session lock, one model gate', () => {
  let dir: string;
  let thread: ChatThreadMeta;
  let snapshot: string | null;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-two-routes-')));
    thread = makeThread();
    snapshot = null;
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        createThread: () => thread,
        getInitialArchitectureConfig: () => snapshot,
        updateThreadSettings: () => thread,
        clearQueued: () => [],
        isConsultationThread: () => false,
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express()
      .use(express.json())
      .use('/api/chat', chatRouter(deps))
      .use('/api/threads', threadsRouter(deps));
  };

  /** The same request on both routes: `{ chat, ask }` responses. */
  const both = async (body: Record<string, unknown>) => {
    const a = app();
    const chat = await request(a).post('/api/chat').send({ prompt: 'hi', threadId: thread.id, ...body });
    const ask = await request(a).post(`/api/threads/${thread.id}/ask`).send({ message: 'hi', ...body });
    return { chat, ask };
  };

  it('[ac:ac-guard-resume-config-locked-odpala-tak-sa] a resuming request with a changed model, effort or allowedPaths gets 409 RESUME_CONFIG_LOCKED with an identical body on POST /api/chat and on POST /api/threads/:id/ask', async () => {
    const cases: Array<{ name: string; arrange: () => void; body: Record<string, unknown>; field: string }> = [
      {
        name: 'model',
        arrange: () => {
          snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {} });
        },
        body: { model: 'sonnet-5' },
        field: 'model',
      },
      {
        name: 'claude_effort',
        arrange: () => {
          snapshot = JSON.stringify({
            model: 'opus-5.5',
            architectureConfig: { claude_thinking: 'adaptive', claude_effort: 'low' },
          });
        },
        body: { model: 'opus-5.5', effort: 'high' },
        field: 'claude_effort',
      },
      {
        name: 'allowedPaths',
        arrange: () => {
          writeConfig({ agent: { allowedPaths: ['new'] } });
          snapshot = JSON.stringify({ model: 'opus-5.5', architectureConfig: {}, allowedPaths: [path.join(dir, 'old')] });
        },
        body: { model: 'opus-5.5' },
        field: 'allowedPaths',
      },
    ];
    for (const c of cases) {
      c.arrange();
      const { chat, ask } = await both(c.body);
      expect(chat.status, c.name).toBe(409);
      expect(ask.status, c.name).toBe(409);
      expect(chat.body.error.code, c.name).toBe('RESUME_CONFIG_LOCKED');
      // One helper, one body: violations[] and the static message are byte-identical.
      expect(ask.body, c.name).toEqual(chat.body);
      expect(chat.body.error.violations.map((v: { path: string }) => v.path).join(','), c.name).toContain(c.field);
      fs.rmSync(path.join(dir, '.claude4spec'), { recursive: true, force: true });
    }
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-ten-sam-model-i-ten-sam-poziom-rozumo] the same model and the same level give the same adapter configuration on POST /api/chat and on POST /api/threads/:id/ask', async () => {
    thread = makeThread({ lastSessionId: null });
    const dispatchedConfigs = () =>
      runAgentTurnMock.mock.calls
        .slice(-2)
        .map((call) => (call as unknown as [unknown, { architectureConfig?: Record<string, unknown> }])[1].architectureConfig);
    for (const model of ['opus-5.5', 'haiku-4.5']) {
      for (const effort of ['off', 'low', 'medium', 'high', 'max']) {
        if (effort === 'off' && model === 'opus-5.5') continue;
        runAgentTurnMock.mockClear();
        const { chat, ask } = await both({ model, effort });
        expect(chat.status, `${model}/${effort}`).not.toBe(400);
        expect(ask.status, `${model}/${effort}`).toBe(200);
        const [chatCfg, askCfg] = dispatchedConfigs();
        expect(chatCfg, `${model}/${effort}`).toEqual(askCfg);
      }
    }
  });

  it('[ac:ac-pierwsza-tura-watku-bez-podanego-pozi] [ac:ac-pierwsza-tura-watku-bez-podanego-mode] a first turn without model and effort runs on the default model at medium, on both routes', async () => {
    thread = makeThread({ lastSessionId: null });
    await both({});
    const inputs = runAgentTurnMock.mock.calls.map(
      (c) => c[1] as unknown as { model: string; architectureConfig: Record<string, unknown> },
    );
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.model).toBe(DEFAULT_MODEL);
      expect(input.architectureConfig).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
    }
  });

  it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] a resuming turn without model and effort runs on the turn-1 model and level instead of 409, on both routes', async () => {
    snapshot = JSON.stringify({
      model: 'haiku-4.5',
      architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 2048 },
    });
    const { chat, ask } = await both({});
    expect(chat.status, JSON.stringify(chat.body)).not.toBe(409);
    expect(ask.status, JSON.stringify(ask.body)).toBe(200);
    const inputs = runAgentTurnMock.mock.calls.map(
      (c) => c[1] as unknown as { model: string; architectureConfig: Record<string, unknown> },
    );
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.model).toBe('haiku-4.5');
      expect(input.architectureConfig).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 2048 });
    }
  });

  it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] an explicit value different from turn 1 is still 409 on both routes', async () => {
    snapshot = JSON.stringify({
      model: 'haiku-4.5',
      architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 2048 },
    });
    const { chat, ask } = await both({ effort: 'high' });
    expect(chat.status).toBe(409);
    expect(ask.status).toBe(409);
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-zadanie-z-poziomem-off-dla-modelu-ada] effort off for an adaptive-only model is a 400 before dispatch on both routes', async () => {
    thread = makeThread({ lastSessionId: null });
    const { chat, ask } = await both({ model: 'opus-5.5', effort: 'off' });
    for (const res of [chat, ask]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-przetasowanie-kolejnosci-tych-samych-sci] reshuffling the same allowedPaths / disallowedPaths entries does not raise 409 RESUME_CONFIG_LOCKED on either route', async () => {
    // Turn 1 ran with ['a','b'] / ['x','y'] (snapshot in the canonical form the writer
    // stores); Settings now lists the same entries reversed.
    writeConfig({ agent: { allowedPaths: ['b', 'a', 'b'], disallowedPaths: ['y', 'x'] } });
    // The implicit deny-set is the fixed dir of every `code` kind with
    // `agentDirectFs: nie` (M05 `nn4361ab`) — read from the enum, not hard-coded.
    const deny = [
      ...codeKindDeniedDirs().map((d) => path.join(dir, d)),
      path.join(dir, 'x'),
      path.join(dir, 'y'),
    ];
    snapshot = JSON.stringify({
      model: 'opus-5.5',
      architectureConfig: {},
      allowedPaths: [path.join(dir, 'a'), path.join(dir, 'b')],
      // Deliberately NOT sorted: the comparison must normalize both sides.
      disallowedPaths: [...deny].reverse(),
    });

    const { chat, ask } = await both({ model: 'opus-5.5' });

    expect(chat.status, JSON.stringify(chat.body)).not.toBe(409);
    expect(ask.status).toBe(200);
    expect(chat.headers['content-type']).toMatch(/text\/event-stream/);
    expect(runAgentTurnMock).toHaveBeenCalledTimes(2);
  });

  it('[ac:ac-tura-na-watku-ktorego-snapshot-tury-1] a turn on a thread whose turn-1 snapshot carries an alias outside the selectable list ends 400 before dispatch, on both routes', async () => {
    snapshot = JSON.stringify({ model: 'opus-5', architectureConfig: {} });

    // Whatever the request asks for — a selectable model, or none at all.
    for (const body of [{ model: 'opus-5.5' }, {}]) {
      const { chat, ask } = await both(body);
      for (const res of [chat, ask]) {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION');
        // The only way out is a new conversation.
        expect(res.body.error.message).toContain('new conversation');
        expect(res.headers['content-type']).toMatch(/application\/json/);
      }
    }
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-domyslnym-modelem-tury-czatu-tury-hea] the default model of a chat turn and of a headless turn is opus-5.5, resolved in one place (DEFAULT_MODEL) for every channel', async () => {
    thread = makeThread({ lastSessionId: null });

    await both({});

    expect(DEFAULT_MODEL).toBe('opus-5.5');
    const models = runAgentTurnMock.mock.calls.map((c) => (c[1] as unknown as { model: string }).model);
    expect(models).toEqual([DEFAULT_MODEL, DEFAULT_MODEL]);
  });
});

/**
 * M05 — a turn may carry only annotations: an empty `prompt` (the message field
 * of `ChatRequest`) is accepted when at least one annotation rides along, and the
 * annotations reach the turn. Neither one → `400 VALIDATION`.
 *
 * ASSUMPTION:dev-0001 — the criterion says "field `message`"; the request DTO
 * (`chat-request`) names the message field `prompt`, so `prompt` is what is sent.
 */
describe('POST /api/chat — empty message with annotations', () => {
  let dir: string;
  const thread = makeThread({ lastSessionId: null });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-chat-annot-')));
    runAgentTurnMock.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const app = () => {
    const deps = {
      chatService: {
        getThreadMeta: (id: string) => (id === thread.id ? thread : null),
        createThread: () => thread,
        getInitialArchitectureConfig: () => null,
        updateThreadSettings: () => thread,
        clearQueued: () => [],
      },
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
    } as unknown as AgentTurnDeps;
    return express().use(express.json()).use('/chat', chatRouter(deps));
  };

  it('[ac:ac-wyslanie-wiadomosci-z-pustym-polem-me] accepts an empty prompt when annotations are attached', async () => {
    const annotations = [{ page: 'a.md', text: 'selected sentence', comment: 'tighten this' }];

    const res = await request(app()).post('/chat').send({ prompt: '', threadId: thread.id, annotations });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1);
    const [, input] = runAgentTurnMock.mock.calls[0] as unknown as [unknown, { prompt: string; annotations: unknown[] }];
    expect(input.prompt).toBe('');
    expect(input.annotations).toEqual(annotations);
  });

  it('refuses an empty prompt with no annotations as 400 VALIDATION', async () => {
    const res = await request(app()).post('/chat').send({ prompt: '', threadId: thread.id });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(runAgentTurnMock).not.toHaveBeenCalled();
  });
});
