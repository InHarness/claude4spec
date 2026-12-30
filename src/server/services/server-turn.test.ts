import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import { createWorkflowThread, openThreadAndRunTurn, userInputQuestionText, type ServerTurnRunner } from './server-turn.js';
import { AgentTurnError, type ActiveAdapter, type AgentTurnDeps, type AgentTurnInput } from '../routes/agent-turn.js';
import { ASK_TURN_TIMEOUT_MS, IDLE_TIMEOUT_MS, TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import type { WorkflowStepPin } from '../../shared/workflow-runs.js';
import type { UserInputRequest, UserInputResponse } from '@inharness-ai/agent-adapters';

/**
 * 2.1.103 — unit `role-context`: the server function "open thread and run turn"
 * (M05 `nue74ncb`; M65 `u8q0d4zj` "Wspólna funkcja tury", `m65-requires-m05`).
 * The role turn is a fake runner: no model is called.
 */
describe('openThreadAndRunTurn (M05 nue74ncb)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  let activeAdapters: Map<string, ActiveAdapter>;
  const calls: AgentTurnInput[] = [];
  // 2.1.115: a `brief_implementation` role thread is a workflow sub-thread pinned by its step pin.
  const pin: WorkflowStepPin = { runPath: 'v1-to-v2.json', node: 'builder', path: 'units[0]/builder' };

  const deps = (): AgentTurnDeps =>
    ({
      chatService: chat,
      agentCredentialService: { getDecrypted: async () => null },
      activeAdapters,
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
      capabilities: new Set(['sources', 'commands', 'briefs']),
      // `code_reader` opens no plain thread (`Wejście: konsultacja`, M62 `m62ctxreg`); a thread
      // founded without a step pin takes `codebase_chat` (`Wejście: domyślny`, M74 `t6h0l0p3`).
      contextTypes: ['code_reader', 'brief_implementation', 'codebase_chat'],
    }) as unknown as AgentTurnDeps;

  const ok: ServerTurnRunner = async (_deps, input) => {
    calls.push(input);
    return { threadId: input.thread.id, answer: 'done', messages: [] };
  };

  beforeEach(() => {
    calls.length = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-server-turn-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    activeAdapters = new Map();
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:nue74ncb] founds a thread of the value with its pin and runs one headless turn in it; returns the thread id and the end of the turn', async () => {
    const result = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', title: 'builder u1', workflowStepPin: pin }, prompt: 'build your portion' },
      ok,
    );
    expect(result.outcome).toEqual({ status: 'completed' });
    const thread = chat.getThreadMeta(result.threadId)!;
    expect(thread.contextType).toBe('brief_implementation');
    expect(chat.getWorkflowStepPin(result.threadId)).toEqual(pin);
    // The headless runtime: one turn, no client, its questions declined, the headless bound.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.thread.id).toBe(result.threadId);
    expect(calls[0]!.prompt).toBe('build your portion');
    expect(calls[0]!.headless).toBe(true);
    expect(typeof calls[0]!.onUserInput).toBe('function');
    expect(calls[0]!.timeoutMs).toBe(ASK_TURN_TIMEOUT_MS);
    // The answer's text is not the result: the function hands back only id and end.
    expect(Object.keys(result).sort()).toEqual(['outcome', 'threadId']);
  });

  it('[ac:ac-tura-funkcji-serwera-bez-podanego-lim] [section:nswa9jpt] [section:cfxw2emz] a server-function turn with no limit given runs with the 15 min limit, shorter than the idle budget — no idle clock is armed', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go' }, ok);
    expect(calls[0]!.timeoutMs).toBe(ASK_TURN_TIMEOUT_MS);
    expect(calls[0]!.timeoutMs).toBe(900_000);
    // The "no idle clock" half of the AC follows from this limit being not longer than the
    // idle budget together with the route's arming rule (`armIdleClock = turnLimitMs > IDLE_TIMEOUT_MS`,
    // M05 `cfxw2emz`): `AgentTurnInput` never carries `idleTimeoutMs`. That a turn with
    // `timeoutMs: ASK_TURN_TIMEOUT_MS` gets adapter options without `idleTimeoutMs` is asserted in
    // src/server/routes/agent-turn.test.ts ('[ac:ac-tura-funkcji-serwera-bez-podanego-lim] … no idle clock').
    expect(calls[0]!.timeoutMs!).toBeLessThanOrEqual(IDLE_TIMEOUT_MS);
  });

  it('[section:nswa9jpt] a turn limit given by the caller is handed to the runtime as the turn limit', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go', timeoutMs: TURN_TIMEOUT_MS }, ok);
    expect(calls[0]!.timeoutMs).toBe(TURN_TIMEOUT_MS);
    expect(calls[0]!.timeoutMs!).toBeGreaterThan(IDLE_TIMEOUT_MS);
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go', timeoutMs: 1_200_000 }, ok);
    expect(calls[1]!.timeoutMs).toBe(1_200_000);
  });

  it('[section:nue74ncb] takes an existing thread to continue, without founding another', async () => {
    const first = await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go' }, ok);
    const again = await openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'your result was refused; submit again' }, ok);
    expect(again.threadId).toBe(first.threadId);
    expect(calls.map((c) => c.thread.id)).toEqual([first.threadId, first.threadId]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(1);
  });

  it('[section:nue74ncb] the founding validation: a value outside the project registry, an artifact-founded value, or a pin breaking the invariant is refused and founds nothing', async () => {
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'chat' }, prompt: 'x' }, ok),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    // 2.1.151: `brief` is retired; `patch` is the artifact-founded value of this registry.
    const withBriefs = { ...deps(), contextTypes: ['chat', 'patch', 'pages_reader'] } as unknown as AgentTurnDeps;
    await expect(openThreadAndRunTurn(withBriefs, { thread: { contextType: 'patch' }, prompt: 'x' }, ok)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    // `brief_implementation` exists only as a workflow sub-thread (M65 `pj3hrslu`): without a step pin it is refused.
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation' }, prompt: 'x' }, ok),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(openThreadAndRunTurn(deps(), { thread: { threadId: 'nope' }, prompt: 'x' }, ok)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[section:nue74ncb] a busy thread is refused with STREAM_IN_PROGRESS, the same guard as the other turn routes', async () => {
    const first = await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go' }, ok);
    activeAdapters.set(first.threadId, { requestId: 'r-live' } as unknown as ActiveAdapter);
    await expect(openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'again' }, ok)).rejects.toMatchObject({
      code: 'STREAM_IN_PROGRESS',
    });
    expect(calls).toHaveLength(1);
  });

  it('[ac:ac-watek-roli-ma-workflow-step-pin-z-run] [section:nue74ncb] founds a thread with the step pin, writes it once and keeps it on a continuation; the prompt is the first message', async () => {
    const stepPin = { runPath: 'r1.json', node: 'builder', path: 'units[0]/builder' };
    const first = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'code_reader', workflowStepPin: stepPin }, prompt: 'the step instruction' },
      ok,
    );
    expect(chat.getWorkflowStepPin(first.threadId)).toEqual(stepPin);
    expect(calls[0]!.prompt).toBe('the step instruction');
    await openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'nudge' }, ok);
    expect(chat.getWorkflowStepPin(first.threadId)).toEqual(stepPin);
    // A thread founded without a step pin has none.
    const plain = await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go' }, ok);
    expect(chat.getWorkflowStepPin(plain.threadId)).toBeNull();
  });

  it('[ac:ac-watek-roli-nie-uruchamia-zadan-w-tle] [section:nue74ncb] background tasks: off on request, always off in a workflow sub-thread, untouched otherwise', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go', disableBackgroundTasks: true }, ok);
    expect(calls[0]!.disableBackgroundTasks).toBe(true);
    const step = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'code_reader', workflowStepPin: { runPath: 'r1.json', node: 'verifier', path: 'verifier' } }, prompt: 'go' },
      ok,
    );
    expect(calls[1]!.disableBackgroundTasks).toBe(true);
    await openThreadAndRunTurn(deps(), { thread: { threadId: step.threadId }, prompt: 'nudge', disableBackgroundTasks: false }, ok);
    expect(calls[2]!.disableBackgroundTasks).toBe(true);
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go' }, ok);
    expect(calls[3]!.disableBackgroundTasks).toBeUndefined();
  });

  it('[section:nue74ncb] a broken step pin is refused and founds nothing', async () => {
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader', workflowStepPin: { runPath: '', node: 'x', path: 'x' } }, prompt: 'go' }, ok),
    ).rejects.toThrow(/workflow_step_pin/);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[section:8icfbtzp] a sub-thread is founded with the brief or patch its value pins (`brief_path`, `patch_path`); a path the value does not carry is refused and founds nothing', async () => {
    const withArtifacts = { ...deps(), contextTypes: ['code_reader', 'codebase_chat', 'patch'] } as unknown as AgentTurnDeps;
    const brief = await openThreadAndRunTurn(
      withArtifacts,
      { thread: { contextType: 'codebase_chat', workflowStepPin: pin, briefPath: 'v1-to-v2.md' }, prompt: 'go' },
      ok,
    );
    expect(chat.getThreadMeta(brief.threadId)).toMatchObject({ contextType: 'codebase_chat', briefPath: 'v1-to-v2.md', patchPath: null });
    const patch = await openThreadAndRunTurn(
      withArtifacts,
      { thread: { contextType: 'patch', workflowStepPin: { ...pin, path: 'units[1]/builder' }, patchPath: 'p.md' }, prompt: 'go' },
      ok,
    );
    expect(chat.getThreadMeta(patch.threadId)).toMatchObject({ contextType: 'patch', patchPath: 'p.md', briefPath: null });
    const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
    const before = rows();
    await expect(
      openThreadAndRunTurn(withArtifacts, { thread: { contextType: 'codebase_chat', workflowStepPin: pin, patchPath: 'p.md' }, prompt: 'go' }, ok),
    ).rejects.toThrow(/carries no patch_path/);
    await expect(
      openThreadAndRunTurn(withArtifacts, { thread: { contextType: 'code_reader', workflowStepPin: pin, briefPath: 'b.md' }, prompt: 'go' }, ok),
    ).rejects.toThrow(/carries no brief_path/);
    expect(rows()).toBe(before);
  });

  it('[ac:ac-pierwsza-tura-watku-bez-podanego-mode] [ac:ac-pierwsza-tura-watku-bez-podanego-pozi] a first turn without model and level runs on the default model at medium', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go' }, ok);
    expect(calls[0]!.model).toBe('opus-5.5');
    expect(calls[0]!.architectureConfig).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
    expect(calls[0]!.architectureConfig).not.toHaveProperty('claude_thinking_budget');
  });

  it('[ac:ac-tura-roli-petli-implementacji-biegnie] [section:9db3elwt] a role turn of the implementation loop — founded without model and level, as the loop founds it — runs at medium; its nudge keeps the turn-1 level', async () => {
    const roles = ['planner', 'builder', 'verifier', 'reviewer'] as const;
    for (const role of roles) {
      const rolePin: WorkflowStepPin =
        role === 'planner' ? { runPath: pin.runPath, node: role, path: role } : { ...pin, node: role, path: `units[0]/${role}` };
      const before = calls.length;
      // Exactly the input the loop hands its `runTurn`: no `model`, no `effort`.
      const first = await openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'brief_implementation', title: `${role} — u1`, workflowStepPin: rolePin }, prompt: 'go' },
        ok,
      );
      expect(calls[before]!.model, role).toBe('opus-5.5');
      expect(calls[before]!.architectureConfig, role).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
      const { custom_env: _env, ...recorded } = calls[before]!.architectureConfig;
      chat.recordSession(first.threadId, `sess-${role}`, { model: calls[before]!.model, architectureConfig: recorded });
      // The nudge, as the loop sends it: the thread id and a prompt, nothing else.
      const again = await openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'submit your result' }, ok);
      expect(again.outcome, role).toEqual({ status: 'completed' });
      expect(calls[before + 1]!.model, role).toBe('opus-5.5');
      expect(calls[before + 1]!.architectureConfig, role).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
    }
    expect(calls).toHaveLength(roles.length * 2);
  });

  it('[section:nue74ncb] a given model and level are mapped by the one recipe', async () => {
    await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'low' },
      ok,
    );
    expect(calls[0]!.model).toBe('haiku-4.5');
    expect(calls[0]!.architectureConfig).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 2048 });
  });

  it("[section:nue74ncb] effort 'off' for an adaptive-only model is refused before a thread is founded", async () => {
    await expect(
      openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go', model: 'opus-5.5', effort: 'off' },
        ok,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] continuing a thread without model and level runs on the turn-1 model and level', async () => {
    const first = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'high' },
      ok,
    );
    // What the runtime records after turn 1: the session and the turn-1 snapshot.
    const { custom_env: _env, ...recorded } = calls[0]!.architectureConfig;
    chat.recordSession(first.threadId, 'sess-1', { model: calls[0]!.model, architectureConfig: recorded });
    const again = await openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'again' }, ok);
    expect(again.outcome).toEqual({ status: 'completed' });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.model).toBe('haiku-4.5');
    expect(calls[1]!.architectureConfig).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 24000 });
  });

  it('[section:nue74ncb] continuing with an explicit level different from turn 1 is RESUME_CONFIG_LOCKED', async () => {
    const first = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'high' },
      ok,
    );
    const { custom_env: _env, ...recorded } = calls[0]!.architectureConfig;
    chat.recordSession(first.threadId, 'sess-1', { model: calls[0]!.model, architectureConfig: recorded });
    await expect(
      openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'again', effort: 'low' }, ok),
    ).rejects.toMatchObject({ code: 'RESUME_CONFIG_LOCKED' });
    expect(calls).toHaveLength(1);
  });

  it('[section:nue74ncb] a turn ending in the turn family\'s error is reported as the end of the turn, not thrown', async () => {
    const failing: ServerTurnRunner = async () => {
      throw new AgentTurnError('TIMEOUT', 'turn timed out');
    };
    const result = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', workflowStepPin: pin }, prompt: 'go' },
      failing,
    );
    expect(result.outcome).toEqual({ status: 'error', code: 'TIMEOUT', message: 'turn timed out' });
    expect(chat.getThreadMeta(result.threadId)).not.toBeNull();
  });

  const runPin = { runPath: '.claude4spec/workflow-runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

  it('[section:nue74ncb] [ac:ac-rodzicem-podwatku-workflow-wiersza-z] with a workflow thread as parent it founds a workflow sub-thread: the parent and the step pin on the row, background tasks off', async () => {
    const parent = createWorkflowThread(chat, { title: 'run r1', workflowRunPin: runPin });
    const stepPin = { runPath: runPin.runPath, node: 'builder', path: 'units[0]/builder' };
    const result = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'code_reader', workflowStepPin: stepPin, parentThreadId: parent }, prompt: 'the step instruction' },
      ok,
    );
    const sub = chat.getThreadMeta(result.threadId)!;
    expect(sub.parentThreadId).toBe(parent);
    expect(sub.kind).toBe('agent');
    // A workflow sub-thread: an `agent` row whose parent is a `workflow` thread (M05 `6sj17ahs`).
    expect(chat.getThreadKind(sub.id)).toBe('agent');
    expect(chat.getThreadKind(parent)).toBe('workflow');
    expect(chat.getWorkflowStepPin(sub.id)).toEqual(stepPin);
    expect(calls[0]!.thread.id).toBe(sub.id);
    expect(calls[0]!.disableBackgroundTasks).toBe(true);
    // Continued with background tasks explicitly allowed — still off: the row is a child.
    await openThreadAndRunTurn(deps(), { thread: { threadId: sub.id }, prompt: 'nudge', disableBackgroundTasks: false }, ok);
    expect(calls[1]!.disableBackgroundTasks).toBe(true);
    // The parent's deletion sweeps the sub-thread by cascade.
    chat.deleteThread(parent);
    expect(chat.getThreadMeta(sub.id)).toBeNull();
  });

  it('[section:nue74ncb] [ac:ac-rodzicem-podwatku-workflow-wiersza-z] a parent that is not a workflow thread, a missing parent or a parent without a step pin is refused and founds no row', async () => {
    const parent = createWorkflowThread(chat, { workflowRunPin: runPin });
    const agent = await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go' }, ok);
    const before = count();
    const stepPin = { runPath: runPin.runPath, node: 'builder', path: 'builder' };
    await expect(
      openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'code_reader', workflowStepPin: stepPin, parentThreadId: agent.threadId }, prompt: 'go' },
        ok,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader', parentThreadId: parent }, prompt: 'go' }, ok),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'code_reader', workflowStepPin: stepPin, parentThreadId: 'nope' }, prompt: 'go' },
        ok,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(count()).toBe(before);
    expect(calls).toHaveLength(1);
  });

  it('[section:hnlgssmw] a workflow thread is never continued with a turn: WORKFLOW_THREAD_NO_TURN, nothing written', async () => {
    const wf = createWorkflowThread(chat, { workflowRunPin: runPin });
    await expect(openThreadAndRunTurn(deps(), { thread: { threadId: wf }, prompt: 'go' }, ok)).rejects.toMatchObject({
      code: 'WORKFLOW_THREAD_NO_TURN',
    });
    expect(calls).toHaveLength(0);
    expect(chat.getMessages(wf)).toHaveLength(0);
  });
});

/**
 * M05 `c11y42w7` — the server function "found a workflow thread without a turn",
 * and the kind and parent the thread projections (dto `chat-thread`,
 * `chat-thread-meta`) carry.
 */
describe('createWorkflowThread (M05 c11y42w7)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let live: Set<string>;
  const runPin = { runPath: '.claude4spec/workflow-runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    live = new Set();
    chat = new ChatService(db, (id) => live.has(id));
  });
  afterEach(() => db.close());

  it('[section:c11y42w7] founds a workflow row with its title and run pin — no context type, parent or artifact path — and returns its id', () => {
    const id = createWorkflowThread(chat, { title: 'plan-execution — p.md', workflowRunPin: runPin });
    expect(typeof id).toBe('string');
    const row = db
      .prepare(
        `SELECT title, thread_kind, context_type, parent_thread_id, plan_path, brief_path, patch_path, plan_mode, workflow_run_pin
           FROM chat_thread WHERE id = ?`,
      )
      .get(id);
    expect(row).toEqual({
      title: 'plan-execution — p.md',
      thread_kind: 'workflow',
      context_type: null,
      parent_thread_id: null,
      plan_path: null,
      brief_path: null,
      patch_path: null,
      plan_mode: 0,
      workflow_run_pin: JSON.stringify(runPin),
    });
    expect(chat.getWorkflowRunPin(id)).toEqual(runPin);
  });

  it('[section:c11y42w7] starts no turn: writes no message', () => {
    const id = createWorkflowThread(chat, { workflowRunPin: runPin });
    expect(chat.getMessages(id)).toHaveLength(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_message').get() as { n: number }).n).toBe(0);
  });

  it('[section:c11y42w7] a broken pin and a second thread of the same run are refused, with no row written', () => {
    expect(() => createWorkflowThread(chat, { workflowRunPin: { ...runPin, runPath: '' } })).toThrow(/workflow_run_pin/);
    createWorkflowThread(chat, { workflowRunPin: runPin });
    expect(() => createWorkflowThread(chat, { workflowRunPin: { ...runPin, workflow: 'other' } })).toThrow(/UNIQUE/);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(1);
  });

  it('[entity:chat-thread] [ac:ac-get-api-threads-id-watku-rodzaju-work] the projection of a workflow thread: kind workflow, no parent, isLive false, planMode false, planPosture null', () => {
    const id = createWorkflowThread(chat, { workflowRunPin: runPin });
    // Even a (stray) registry entry under its id does not make it live: it has no turns.
    live.add(id);
    expect(chat.getThreadMeta(id)).toMatchObject({
      id,
      kind: 'workflow',
      parentThreadId: null,
      isLive: false,
      planMode: false,
      planPosture: null,
    });
  });

  it('[entity:chat-thread-meta] the list carries only agent threads: neither a workflow thread nor its sub-threads are listed', () => {
    const wf = createWorkflowThread(chat, { workflowRunPin: runPin });
    const agent = chat.createThread('talk', { contextType: 'chat' });
    const sub = chat.createThread('step', {
      contextType: 'chat',
      parentThreadId: wf,
      workflowStepPin: { runPath: runPin.runPath, node: 'builder', path: 'builder' },
    });
    const rows = chat.listThreads(50, 0);
    expect(rows.map((r) => r.id)).toEqual([agent.id]);
    expect(rows.find((r) => r.id === agent.id)).toMatchObject({ kind: 'agent', parentThreadId: null, planPosture: 'tracks' });
    // The detail of the sub-thread carries its kind and its parent.
    expect(chat.getThreadMeta(sub.id)).toMatchObject({ kind: 'agent', parentThreadId: wf });
  });
});

/**
 * 2.1.114 — M66 `4wjznbrz`: a role's question in its turn does not wait for a
 * person — with `endTurnOnQuestion` the server turn declines it, aborts the
 * turn and hands the question's text back.
 */
describe('openThreadAndRunTurn with endTurnOnQuestion (M66 4wjznbrz)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  let activeAdapters: Map<string, ActiveAdapter>;
  let aborts: number;
  let responses: UserInputResponse[];

  const QUESTION = {
    requestId: 'q-1',
    source: 'model-tool',
    origin: 'AskUserQuestion',
    questions: [{ question: 'Which module first?', header: 'Module', options: [{ label: 'M05' }] }],
  } as unknown as UserInputRequest;

  const deps = (): AgentTurnDeps =>
    ({
      chatService: chat,
      agentCredentialService: { getDecrypted: async () => null },
      activeAdapters,
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
      capabilities: new Set(['sources', 'commands', 'briefs']),
      contextTypes: ['codebase_chat'],
    }) as unknown as AgentTurnDeps;

  /** A turn that asks once; an abort of its adapter ends it with `ABORTED`. */
  const asking: ServerTurnRunner = async (_deps, input) => {
    let aborted = false;
    activeAdapters.set(input.thread.id, {
      // The live-join buffer every registered turn has; the headless decline marks its question resolved there.
      replay: { events: [] },
      emit: () => {},
      adapter: {
        abort: () => {
          aborts++;
          aborted = true;
        },
      },
    } as unknown as ActiveAdapter);
    try {
      responses.push(await input.onUserInput!(QUESTION));
    } finally {
      activeAdapters.delete(input.thread.id);
    }
    if (aborted) throw new AgentTurnError('ABORTED', 'Aborted by user');
    return { threadId: input.thread.id, answer: 'carried on', messages: [] };
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-server-turn-q-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    activeAdapters = new Map();
    aborts = 0;
    responses = [];
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('declines the question, aborts the turn and returns the question text', async () => {
    const result = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'codebase_chat' }, prompt: 'go', endTurnOnQuestion: true },
      asking,
    );
    expect(aborts).toBe(1);
    expect(responses).toEqual([expect.objectContaining({ action: 'decline' })]);
    expect(result.question).toBe('Which module first?');
    expect(result.outcome).toMatchObject({ status: 'error', code: 'ABORTED' });
  });

  it('without the flag the question is declined and the turn goes on', async () => {
    const result = await openThreadAndRunTurn(deps(), { thread: { contextType: 'codebase_chat' }, prompt: 'go' }, asking);
    expect(aborts).toBe(0);
    expect(responses).toEqual([expect.objectContaining({ action: 'decline' })]);
    expect(result).not.toHaveProperty('question');
    expect(result.outcome).toEqual({ status: 'completed' });
  });

  it('userInputQuestionText joins the questions, else takes the message, else names the origin', () => {
    expect(userInputQuestionText(QUESTION)).toBe('Which module first?');
    const two = { ...QUESTION, questions: [{ question: 'A?' }, { question: ' B? ' }] } as unknown as UserInputRequest;
    expect(userInputQuestionText(two)).toBe('A?\nB?');
    const elicitation = { requestId: 'e', source: 'mcp-elicitation', origin: 'srv', questions: [], message: 'Pick a file' } as unknown as UserInputRequest;
    expect(userInputQuestionText(elicitation)).toBe('Pick a file');
    const bare = { requestId: 'b', source: 'mcp-elicitation', origin: 'srv', questions: [] } as unknown as UserInputRequest;
    expect(userInputQuestionText(bare)).toContain('srv');
  });
});
