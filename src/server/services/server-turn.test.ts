import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import { openThreadAndRunTurn, type ServerTurnRunner } from './server-turn.js';
import { AgentTurnError, type ActiveAdapter, type AgentTurnDeps, type AgentTurnInput } from '../routes/agent-turn.js';
import { ASK_TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import type { ImplementationPin } from '../../shared/implementations.js';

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
  const pin: ImplementationPin = { implementationPath: '.claude4spec/implementations/v1-to-v2.json', role: 'builder', unitId: 'u1', portionId: 'p1' };

  const deps = (): AgentTurnDeps =>
    ({
      chatService: chat,
      agentCredentialService: { getDecrypted: async () => null },
      activeAdapters,
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
      capabilities: new Set(['code-root', 'code-write']),
      contextTypes: ['code_reader', 'brief_implementation'],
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
      { thread: { contextType: 'brief_implementation', title: 'builder u1', implementationPin: pin }, prompt: 'build your portion' },
      ok,
    );
    expect(result.outcome).toEqual({ status: 'completed' });
    const thread = chat.getThreadMeta(result.threadId)!;
    expect(thread.contextType).toBe('brief_implementation');
    expect(chat.getImplementationPin(result.threadId)).toEqual(pin);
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

  it('[section:nue74ncb] takes an existing thread to continue, without founding another', async () => {
    const first = await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go' }, ok);
    const again = await openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'your result was refused; submit again' }, ok);
    expect(again.threadId).toBe(first.threadId);
    expect(calls.map((c) => c.thread.id)).toEqual([first.threadId, first.threadId]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(1);
  });

  it('[section:nue74ncb] the founding validation: a value outside the project registry, an artifact-founded value, or a pin breaking the invariant is refused and founds nothing', async () => {
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'chat' }, prompt: 'x' }, ok),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    const withBriefs = { ...deps(), contextTypes: ['chat', 'brief', 'patch', 'ask'] } as unknown as AgentTurnDeps;
    await expect(openThreadAndRunTurn(withBriefs, { thread: { contextType: 'brief' }, prompt: 'x' }, ok)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    // The store's invariant: `brief_implementation` without a pin.
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation' }, prompt: 'x' }, ok),
    ).rejects.toThrow(/implementation_pin/);
    await expect(openThreadAndRunTurn(deps(), { thread: { threadId: 'nope' }, prompt: 'x' }, ok)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[section:nue74ncb] a busy thread is refused with STREAM_IN_PROGRESS, the same guard as the other turn routes', async () => {
    const first = await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go' }, ok);
    activeAdapters.set(first.threadId, { requestId: 'r-live' } as unknown as ActiveAdapter);
    await expect(openThreadAndRunTurn(deps(), { thread: { threadId: first.threadId }, prompt: 'again' }, ok)).rejects.toMatchObject({
      code: 'STREAM_IN_PROGRESS',
    });
    expect(calls).toHaveLength(1);
  });

  it('[ac:ac-watek-roli-ma-workflow-step-pin-z-run] [section:nue74ncb] founds a thread with the step pin, writes it once and keeps it on a continuation; the prompt is the first message', async () => {
    const stepPin = { runPath: 'r1.json', role: 'builder', stepId: 's1' };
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
    const plain = await openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader' }, prompt: 'go' }, ok);
    expect(chat.getWorkflowStepPin(plain.threadId)).toBeNull();
  });

  it('[ac:ac-watek-roli-nie-uruchamia-zadan-w-tle] [section:nue74ncb] background tasks: off on request, always off in a workflow sub-thread, untouched otherwise', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader' }, prompt: 'go', disableBackgroundTasks: true }, ok);
    expect(calls[0]!.disableBackgroundTasks).toBe(true);
    const step = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'code_reader', workflowStepPin: { runPath: 'r1.json', role: 'verifier' } }, prompt: 'go' },
      ok,
    );
    expect(calls[1]!.disableBackgroundTasks).toBe(true);
    await openThreadAndRunTurn(deps(), { thread: { threadId: step.threadId }, prompt: 'nudge', disableBackgroundTasks: false }, ok);
    expect(calls[2]!.disableBackgroundTasks).toBe(true);
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader' }, prompt: 'go' }, ok);
    expect(calls[3]!.disableBackgroundTasks).toBeUndefined();
  });

  it('[section:nue74ncb] a broken step pin is refused and founds nothing', async () => {
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader', workflowStepPin: { runPath: '', role: 'x' } }, prompt: 'go' }, ok),
    ).rejects.toThrow(/workflow_step_pin/);
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[ac:ac-pierwsza-tura-watku-bez-podanego-mode] [ac:ac-pierwsza-tura-watku-bez-podanego-pozi] a first turn without model and level runs on the default model at medium', async () => {
    await openThreadAndRunTurn(deps(), { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go' }, ok);
    expect(calls[0]!.model).toBe('opus-5.5');
    expect(calls[0]!.architectureConfig).toMatchObject({ claude_thinking: 'adaptive', claude_effort: 'medium' });
    expect(calls[0]!.architectureConfig).not.toHaveProperty('claude_thinking_budget');
  });

  it('[ac:ac-tura-roli-petli-implementacji-biegnie] [section:9db3elwt] a role turn of the implementation loop — founded without model and level, as the loop founds it — runs at medium; its nudge keeps the turn-1 level', async () => {
    const roles = ['planner', 'builder', 'verifier', 'reviewer'] as const;
    for (const role of roles) {
      const rolePin: ImplementationPin =
        role === 'planner' ? { implementationPath: pin.implementationPath, role } : { ...pin, role };
      const before = calls.length;
      // Exactly the input the loop hands its `runTurn`: no `model`, no `effort`.
      const first = await openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'brief_implementation', title: `${role} — u1`, implementationPin: rolePin }, prompt: 'go' },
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
      { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'low' },
      ok,
    );
    expect(calls[0]!.model).toBe('haiku-4.5');
    expect(calls[0]!.architectureConfig).toMatchObject({ claude_thinking: 'enabled', claude_thinking_budget: 2048 });
  });

  it("[section:nue74ncb] effort 'off' for an adaptive-only model is refused before a thread is founded", async () => {
    await expect(
      openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go', model: 'opus-5.5', effort: 'off' },
        ok,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('[ac:ac-tura-wznawiajaca-bez-modelu-i-bez-poz] continuing a thread without model and level runs on the turn-1 model and level', async () => {
    const first = await openThreadAndRunTurn(
      deps(),
      { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'high' },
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
      { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go', model: 'haiku-4.5', effort: 'high' },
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
      { thread: { contextType: 'brief_implementation', implementationPin: pin }, prompt: 'go' },
      failing,
    );
    expect(result.outcome).toEqual({ status: 'error', code: 'TIMEOUT', message: 'turn timed out' });
    expect(chat.getThreadMeta(result.threadId)).not.toBeNull();
  });
});
