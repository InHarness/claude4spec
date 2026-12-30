import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import {
  TransagentDispatcher,
  TransagentTurnFailedError,
  type TransagentRunInput,
} from './transagent-dispatcher.js';
import { buildTransagentToolsServer } from '../mcp/transagent-tools.js';
import { turnDeclaresTargetParam, turnOperationPresent } from './turn-mcp-servers.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { CONTEXT_TYPE_REGISTRY } from './context-types/registry.js';
import type { AgentTurnDeps, AgentTurnInput } from '../routes/agent-turn.js';
import { DomainError } from './tags.js';
import { accessDenied } from '../access/access-denied.js';
import { AgentTurnError, BACKGROUND_HOLD_CAP_MS, IDLE_TIMEOUT_MS, TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import { BACKGROUND_WAKEUP_GRACE_MS } from '@inharness-ai/agent-adapters/claude-code';
import { abortChildTurns } from '../routes/agent-turn.js';
import { DEFAULT_MODEL } from '../../core/agent/models.js';
import { reasoningToArchitectureConfig } from '../routes/reasoning.js';

/**
 * 2.1.193 (M46 `4sbakmtp`, `tr4nchld`, `tr4ndisp`, `dk7owafc`, `oyrhae1t`) — one
 * path of `runTransagent` for every value of `project`: a delegated top-level
 * thread with `delegated_by`, continued in the same row, in the current project
 * or in a released target. The turn itself is a stub that writes the turn's
 * first message row synchronously, as `runAgentTurn` does, and records its input.
 */

const WS = 'ws';
const CALLER_PROJECT = 'projA';
const TARGET_PROJECT = 'projB';

interface Store {
  db: Database.Database;
  chat: ChatService;
  deps: AgentTurnDeps;
}

const rowCount = (db: Database.Database): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

describe('TransagentDispatcher — one delegation path (2.1.193)', () => {
  let caller: Store;
  let target: Store;
  let turnInputs: AgentTurnInput[];
  let failTurn: unknown;
  let afterTurn: ((thread: AgentTurnInput['thread'], store: Store) => void) | null;
  /** 2.2.8 (M46 `tr4ndisp` step 1): the evaluation of `threads:dispatch` toward the target refuses. */
  let dispatchDenied: boolean;
  /** The targets `threads:dispatch` was evaluated toward, and the releases that followed. */
  let admitted: string[];
  let releases: string[];
  const plans = new Set<string>();
  const patches = new Set<string>();
  /** 2.2.36 (M74 `t6h0l0p3`): briefs that exist; `null` = every brief exists. */
  let briefs: Set<string> | null = null;

  const makeStore = (projectId: string, capabilities?: Set<string>): Store => {
    const db = new Database(':memory:');
    runMigrations(db);
    const chat = new ChatService(db);
    const deps = {
      chatService: chat,
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      workspaceName: WS,
      projectId,
      cwd: '/tmp',
      roots: [],
      ...(capabilities ? { capabilities } : {}),
      planService: {
        assertPlanExists: async (p: string) => {
          if (!plans.has(p)) throw new DomainError('NOT_FOUND', `plan '${p}' not found`);
        },
      },
      patchService: {
        getPatch: async (p: string) => {
          if (!patches.has(p)) throw new DomainError('NOT_FOUND', `patch '${p}' not found`);
          return {};
        },
      },
      briefService: {
        getBrief: async (p: string) => {
          if (briefs && !briefs.has(p)) throw new DomainError('BRIEF_NOT_FOUND', `brief '${p}' not found`);
          return {};
        },
      },
    } as unknown as AgentTurnDeps;
    return { db, chat, deps };
  };

  const storeOf = (deps: AgentTurnDeps): Store => (deps === target.deps ? target : caller);

  const makeDispatcher = (opts: { abortSignal?: AbortSignal; callerPlanMode?: boolean } = {}): TransagentDispatcher =>
    new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
      ...(opts.callerPlanMode !== undefined ? { callerPlanMode: opts.callerPlanMode } : {}),
      runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => {
        const store = storeOf(deps);
        // `runAgentTurn` writes the turn's first message row before its first await.
        store.chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        turnInputs.push(input);
        return (async () => {
          if (failTurn) throw failTurn;
          afterTurn?.(input.thread, store);
          return { threadId: input.thread.id, answer: 'done', messages: [] };
        })();
      },
    });

  const callerThread = (planMode = false): string => caller.chat.createThread('caller', { contextType: 'chat', planMode }).id;

  const run = (input: Partial<TransagentRunInput> & { callerThreadId: string }) =>
    makeDispatcher().run({ message: 'do the thing', ...input } as TransagentRunInput);

  /** A run from a calling turn in effective plan mode (fixed at its start, M05 `snotvxlk`). */
  const runInPlanMode = (input: Partial<TransagentRunInput> & { callerThreadId: string }) =>
    makeDispatcher({ callerPlanMode: true }).run({ message: 'do the thing', ...input } as TransagentRunInput);

  const toolFor = (
    callerThreadId: string,
    extra: { crossProjectTransagent?: boolean } = {},
    dispatcherOpts: { callerPlanMode?: boolean; abortSignal?: AbortSignal } = {},
  ) =>
    buildTransagentToolsServer({ parentThreadId: callerThreadId, dispatcher: makeDispatcher(dispatcherOpts), ...extra }).tools.find(
      (t) => t.name === 'runTransagent',
    )!;

  const callTool = async (
    callerThreadId: string,
    args: Record<string, unknown>,
    dispatcherOpts: { callerPlanMode?: boolean; abortSignal?: AbortSignal } = {},
  ) => {
    const res = (await toolFor(callerThreadId, { crossProjectTransagent: true }, dispatcherOpts).handler({ message: 'go', ...args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
  };

  beforeEach(() => {
    plans.clear();
    patches.clear();
    briefs = null;
    caller = makeStore(CALLER_PROJECT, new Set(['pages', 'plans']));
    target = makeStore(TARGET_PROJECT);
    dispatchDenied = false;
    admitted = [];
    releases = [];
    // 2.2.8 (brief §5.4): `PROJECT_DELEGATION_DENIED` is gone — the access
    // evaluation of `threads:dispatch` toward the target precedes the release.
    caller.deps.crossProjectReader = {
      admitDispatch: (project, subject) => {
        admitted.push(project);
        if (dispatchDenied) throw accessDenied({ level: 2, cell: `${subject}:dispatch`, target: project });
      },
      forDelegatedTurn: async (project, call) => {
        releases.push(project);
        if (project !== TARGET_PROJECT) {
          throw new DomainError('PROJECT_NOT_IN_WORKSPACE', `project '${project}' is not in the workspace`);
        }
        return call({ agentTurnDeps: target.deps } as never, new AbortController().signal);
      },
    };
    turnInputs = [];
    failTurn = null;
    afterTurn = null;
  });

  afterEach(() => {
    caller.db.close();
    target.db.close();
  });

  it('[ac:ac-watek-zalozony-przez-runtransagent-be-2] without `project` the delegated thread is top-level, of kind agent, with delegated_by = the caller\'s address', async () => {
    const callerId = callerThread();
    const result = await run({ callerThreadId: callerId });
    const row = caller.chat.getThreadMeta(result.threadId)!;
    expect(row).toMatchObject({ kind: 'agent', parentThreadId: null, delegatedBy: `${WS}/${CALLER_PROJECT}/${callerId}` });
    expect(result.project).toBe(CALLER_PROJECT);
  });

  it('[ac:ac-runtransagent-z-project-rownym-biezac] `project` equal to the current one founds a top-level delegated thread in this project', async () => {
    const callerId = callerThread();
    const result = await run({ callerThreadId: callerId, project: CALLER_PROJECT });
    expect(caller.chat.getThreadMeta(result.threadId)).toMatchObject({
      parentThreadId: null,
      delegatedBy: `${WS}/${CALLER_PROJECT}/${callerId}`,
    });
    expect(rowCount(target.db)).toBe(0);
  });

  it('[ac:ac-watek-zalozony-przez-runtransagent-be] the delegated thread stands on the thread list of the current project', async () => {
    const callerId = callerThread();
    const { threadId } = await run({ callerThreadId: callerId });
    expect(caller.chat.listThreads(100, 0).map((t) => t.id)).toContain(threadId);
  });

  it('[ac:ac-tura-zlecona-przez-runtransagent-z-pr] the delegated turn starts no background tasks, in this and in another project', async () => {
    const callerId = callerThread();
    await run({ callerThreadId: callerId });
    await run({ callerThreadId: callerId, project: TARGET_PROJECT });
    expect(turnInputs.map((i) => i.disableBackgroundTasks)).toEqual([true, true]);
  });

  it('[ac:ac-zwrot-runtransagent-dla-watku-bez-art] the answer carries project, threadId, turnMessageId and summary, with artifact null for a thread without an artifact', async () => {
    const callerId = callerThread();
    const result = await run({ callerThreadId: callerId });
    expect(result).toMatchObject({ project: CALLER_PROJECT, summary: 'done', artifact: null });
    expect(typeof result.turnMessageId).toBe('number');
    expect(caller.chat.latestMessageId(result.threadId)).toBe(result.turnMessageId);
  });

  it('[ac:ac-zwrot-runtransagent-po-turze-banki-ch] [ac:ac-zwrot-runtransagent-niesie-artifact-z] a chat turn that created a plan answers artifact { kind: plan, path } from the thread row after the turn', async () => {
    const callerId = callerThread();
    afterTurn = (thread, store) => {
      store.db.prepare('UPDATE chat_thread SET plan_path = ? WHERE id = ?').run('new-plan.md', thread.id);
    };
    const result = await run({ callerThreadId: callerId, contextType: 'chat' });
    expect(result.artifact).toEqual({ kind: 'plan', path: 'new-plan.md' });
  });

  describe('continuation', () => {
    it('[ac:ac-kontynuacja-bez-project-toczy-ture-w] [ac:ac-kontynuacja-bez-project-zwraca-to-sam] runs the next turn in the same row and returns the same threadId', async () => {
      const callerId = callerThread();
      const first = await run({ callerThreadId: callerId });
      const rows = rowCount(caller.db);
      const again = await run({ callerThreadId: callerId, threadId: first.threadId });
      expect(again.threadId).toBe(first.threadId);
      expect(turnInputs[1]!.thread.id).toBe(first.threadId);
      expect(rowCount(caller.db)).toBe(rows);
    });

    it('[ac:ac-banke-zrodzona-w-innym-watku-top-leve] a thread delegated by another thread of this project can be continued; delegated_by keeps the first caller', async () => {
      const first = callerThread();
      const second = callerThread();
      const { threadId } = await run({ callerThreadId: first });
      await run({ callerThreadId: second, threadId });
      expect(caller.chat.getThreadMeta(threadId)!.delegatedBy).toBe(`${WS}/${CALLER_PROJECT}/${first}`);
    });

    it('[ac:ac-kontynuacja-banki-przez-runtransagent] [ac:ac-contexttype-niezgodny-z-typem-konteks] ignores planMode and contextType: the thread keeps its plan_mode and value', async () => {
      const callerId = callerThread();
      const { threadId } = await run({ callerThreadId: callerId, contextType: 'chat', planMode: false });
      await run({ callerThreadId: callerId, threadId, planMode: true, contextType: 'patch' });
      expect(caller.chat.getThreadMeta(threadId)).toMatchObject({ planMode: false, contextType: 'chat' });
      expect(turnInputs[1]!.thread.contextType).toBe('chat');
    });

    it('[ac:ac-threadid-watku-top-level-konczy-sie-o] a thread whose delegated_by does not start with the caller\'s <workspace>/<project> is INVALID_ARGS, with no turn', async () => {
      const callerId = callerThread();
      const plain = callerThread();
      const foreign = caller.chat.createThread('foreign', { contextType: 'chat', delegatedBy: `${WS}/${TARGET_PROJECT}/t-x` }).id;
      for (const threadId of [plain, foreign]) {
        const res = await callTool(callerId, { threadId });
        expect(res).toMatchObject({ isError: true, body: { code: 'INVALID_ARGS' } });
      }
      expect(turnInputs).toHaveLength(0);
    });

    it('[ac:ac-kontynuacja-runtransagent-z-project-i-2] with `project`, a target thread without the caller\'s marker is INVALID_ARGS', async () => {
      const callerId = callerThread();
      const t = target.chat.createThread('user thread', { contextType: 'chat' }).id;
      const res = await callTool(callerId, { project: TARGET_PROJECT, threadId: t });
      expect(res).toMatchObject({ isError: true, body: { code: 'INVALID_ARGS' } });
    });

    it('an unknown threadId is NOT_FOUND and founds no thread in its place', async () => {
      const callerId = callerThread();
      const rows = rowCount(caller.db);
      const res = await callTool(callerId, { threadId: 'nope' });
      expect(res).toMatchObject({ isError: true, body: { code: 'NOT_FOUND' } });
      expect(rowCount(caller.db)).toBe(rows);
    });

    it('[ac:ac-kontynuacja-sesji-wznawianej-przez-wi] [ac:ac-kontynuacja-runtransagent-z-project-n] a thread with a turn in flight is STREAM_IN_PROGRESS, not queued', async () => {
      const callerId = callerThread();
      const here = await run({ callerThreadId: callerId });
      const there = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      caller.deps.activeAdapters.set(here.threadId, {} as never);
      target.deps.activeAdapters.set(there.threadId, {} as never);
      expect(await callTool(callerId, { threadId: here.threadId })).toMatchObject({ body: { code: 'STREAM_IN_PROGRESS' } });
      expect(
        await callTool(callerId, { project: TARGET_PROJECT, threadId: there.threadId }),
      ).toMatchObject({ body: { code: 'STREAM_IN_PROGRESS' } });
      expect(turnInputs).toHaveLength(2);
    });

    it('[ac:ac-kontynuacja-banki-ktorej-brief-albo-p] a thread whose patch no longer exists is NOT_FOUND', async () => {
      const callerId = callerThread();
      patches.add('p.md');
      const { threadId } = await run({ callerThreadId: callerId, contextType: 'patch', payload: { patchPath: 'p.md' } });
      patches.delete('p.md');
      expect(await callTool(callerId, { threadId })).toMatchObject({ isError: true, body: { code: 'NOT_FOUND' } });
      expect(turnInputs).toHaveLength(1);
    });

    it('[ac:ac-kontynuacja-banki-z-model-roznym-od-m] [ac:ac-odmowa-resume-config-locked-nie-uruch] a `model` different from the thread\'s is RESUME_CONFIG_LOCKED and no turn runs in the delegated thread', async () => {
      const callerId = callerThread();
      const { threadId } = await run({ callerThreadId: callerId });
      // The first turn left a session and its turn-1 config snapshot on the row.
      caller.db
        .prepare('UPDATE chat_thread SET last_session_id = ?, initial_architecture_config_json = ? WHERE id = ?')
        .run(
          'sess-1',
          JSON.stringify({ model: turnInputs[0]!.model, architectureConfig: turnInputs[0]!.architectureConfig }),
          threadId,
        );
      const messagesBefore = caller.chat.latestMessageId(threadId);
      const otherModel = turnInputs[0]!.model === 'sonnet-5' ? 'haiku-4.5' : 'sonnet-5';

      const res = await callTool(callerId, { threadId, model: otherModel });

      expect(res).toMatchObject({ isError: true, body: { code: 'RESUME_CONFIG_LOCKED' } });
      expect(turnInputs).toHaveLength(1);
      expect(caller.chat.latestMessageId(threadId)).toBe(messagesBefore);

      // Control: the same continuation without `model` runs on the thread's own config.
      const again = await run({ callerThreadId: callerId, threadId });
      expect(again.threadId).toBe(threadId);
      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[1]!.model).toBe(turnInputs[0]!.model);
    });
  });

  describe('value and payload', () => {
    it('[ac:ac-runtransagent-contexttype-patch-bez-p] [ac:ac-odmowa-runtransagent-contexttype-patc] patch without payload.patchPath is INVALID_ARGS and founds nothing', async () => {
      const callerId = callerThread();
      const rows = rowCount(caller.db);
      expect(await callTool(callerId, { contextType: 'patch' })).toMatchObject({ isError: true, body: { code: 'INVALID_ARGS' } });
      expect(rowCount(caller.db)).toBe(rows);
    });

    it('[ac:ac-runtransagent-z-contexttype-patch-bez] patch with an existing patchPath founds a patch thread in the current project', async () => {
      const callerId = callerThread();
      patches.add('p.md');
      const { threadId } = await run({ callerThreadId: callerId, contextType: 'patch', payload: { patchPath: 'p.md' } });
      expect(caller.chat.getThreadMeta(threadId)).toMatchObject({ contextType: 'patch', patchPath: 'p.md', parentThreadId: null });
    });

    it('[ac:ac-runtransagent-z-project-i-kluczem-pay] a payload key outside the value\'s Thread column is INVALID_ARGS, with and without project', async () => {
      const callerId = callerThread();
      expect(await callTool(callerId, { contextType: 'chat', payload: { patchPath: 'p.md' } })).toMatchObject({
        body: { code: 'INVALID_ARGS' },
      });
      expect(await callTool(callerId, { project: TARGET_PROJECT, contextType: 'chat', payload: { briefPath: 'b.md' } })).toMatchObject({
        body: { code: 'INVALID_ARGS' },
      });
      expect(rowCount(target.db)).toBe(0);
    });

    it('a planPath naming no plan is NOT_FOUND before anything is founded', async () => {
      const callerId = callerThread();
      const rows = rowCount(caller.db);
      expect(await callTool(callerId, { contextType: 'chat', payload: { planPath: 'ghost.md' } })).toMatchObject({
        body: { code: 'NOT_FOUND' },
      });
      expect(rowCount(caller.db)).toBe(rows);
    });

    /**
     * 2.2.36 (M46 `exchr4q9`, M74 `t6h0l0p3`): `briefPath` is the commission key
     * of `codebase_chat` (column `brief_path`). The target is a code project: its
     * registry has `codebase_chat` as the default value.
     */
    it('[ac:ac-zlecenie-runtransagent-z-contexttype] [entity:mcp-tool:transagent-tools-runtransagent] codebase_chat with the briefPath of an existing brief founds a thread with that brief pinned in brief_path', async () => {
      const callerId = callerThread();
      (target.deps as { contextTypes?: readonly string[] }).contextTypes = ['codebase_chat', 'code_reader'];
      briefs = new Set(['briefs/b.md']);
      const res = await callTool(callerId, {
        project: TARGET_PROJECT,
        contextType: 'codebase_chat',
        payload: { briefPath: 'briefs/b.md' },
      });
      expect(res.isError).toBe(false);
      const threadId = res.body.threadId as string;
      expect(target.chat.getThreadMeta(threadId)).toMatchObject({
        contextType: 'codebase_chat',
        briefPath: 'briefs/b.md',
        parentThreadId: null,
      });
      expect(turnInputs[0]!.thread.briefPath).toBe('briefs/b.md');
      // Without the key the thread has no brief.
      const bare = await run({ callerThreadId: callerId, project: TARGET_PROJECT, contextType: 'codebase_chat' });
      expect(target.chat.getThreadMeta(bare.threadId)!.briefPath ?? null).toBeNull();
    });

    it('[ac:ac-zlecenie-runtransagent-z-payload-brie] [entity:mcp-tool:transagent-tools-runtransagent] a briefPath naming no brief is NOT_FOUND and founds no thread', async () => {
      const callerId = callerThread();
      (target.deps as { contextTypes?: readonly string[] }).contextTypes = ['codebase_chat', 'code_reader'];
      briefs = new Set();
      const callerRows = rowCount(caller.db);
      const res = await callTool(callerId, {
        project: TARGET_PROJECT,
        contextType: 'codebase_chat',
        payload: { briefPath: 'briefs/ghost.md' },
      });
      expect(res).toMatchObject({ isError: true, body: { code: 'NOT_FOUND' } });
      expect(res.body.threadId).toBeUndefined();
      expect(rowCount(target.db)).toBe(0);
      expect(rowCount(caller.db)).toBe(callerRows);
      expect(turnInputs).toHaveLength(0);
    });

    it('[ac:ac-runtransagent-z-project-i-payload-pla] with `project` and payload.planPath the target\'s plan is pinned in plan_path of the target thread', async () => {
      const callerId = callerThread();
      plans.add('plan-b.md');
      const { threadId } = await run({ callerThreadId: callerId, project: TARGET_PROJECT, payload: { planPath: 'plan-b.md' } });
      expect(target.chat.getThreadMeta(threadId)!.planPath).toBe('plan-b.md');
    });

    it('[ac:ac-runtransagent-z-project-i-contexttype] a contextType outside the values open to delegation in the target registry is INVALID_ARGS, with project and without', async () => {
      const callerId = callerThread();
      (target.deps as { contextTypes?: readonly string[] }).contextTypes = ['codebase_chat', 'code_reader'];
      (caller.deps as { contextTypes?: readonly string[] }).contextTypes = ['chat', 'pages_reader'];
      expect(await callTool(callerId, { project: TARGET_PROJECT, contextType: 'chat' })).toMatchObject({ body: { code: 'INVALID_ARGS' } });
      expect(await callTool(callerId, { contextType: 'patch', payload: { patchPath: 'p.md' } })).toMatchObject({
        body: { code: 'INVALID_ARGS' },
      });
      expect(rowCount(target.db)).toBe(0);
    });

    it('[ac:ac-runtransagent-z-project-bez-contextty] without contextType the thread is founded in the value with Wejście: domyślny of the target registry', async () => {
      const callerId = callerThread();
      const { threadId } = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      const defaultValue = Object.values(CONTEXT_TYPE_REGISTRY).find((r) => r.entry.includes('default'))!.value;
      expect(target.chat.getThreadMeta(threadId)!.contextType).toBe(defaultValue);
    });
  });

  describe('planMode, model and effort', () => {
    it('[ac:ac-runtransagent-z-project-i-planmode-tr] [ac:ac-dispatcher-runtransagent-ustawia-plan] planMode: true founds the delegated thread with plan_mode 1, with project and without', async () => {
      const callerId = callerThread();
      const here = await run({ callerThreadId: callerId, planMode: true });
      const there = await run({ callerThreadId: callerId, project: TARGET_PROJECT, planMode: true });
      expect(caller.chat.getThreadMeta(here.threadId)!.planMode).toBe(true);
      expect(target.chat.getThreadMeta(there.threadId)!.planMode).toBe(true);
    });

    it('[ac:ac-pominiety-planmode-w-wywolaniu-runtra] without planMode, from a turn outside plan mode, the thread has plan_mode false', async () => {
      const callerId = callerThread();
      patches.add('p.md');
      const chat = await run({ callerThreadId: callerId });
      const patch = await makeDispatcher({ callerPlanMode: false }).run({
        callerThreadId: callerId,
        message: 'do the thing',
        contextType: 'patch',
        payload: { patchPath: 'p.md' },
      });
      expect(caller.chat.getThreadMeta(chat.threadId)!.planMode).toBe(false);
      expect(caller.chat.getThreadMeta(patch.threadId)!.planMode).toBe(false);
      expect(turnInputs.map((i) => i.thread.planMode)).toEqual([false, false]);
    });

    it('[section:snotvxlk] the decision reads the turn-start plan mode, not the caller thread\'s live plan_mode column', async () => {
      // The caller's thread was toggled into plan mode mid-turn; the turn started outside it.
      const callerId = callerThread(true);
      const { threadId } = await makeDispatcher({ callerPlanMode: false }).run({ callerThreadId: callerId, message: 'go' });
      expect(caller.chat.getThreadMeta(threadId)!.planMode).toBe(false);
    });

    it('[ac:ac-runtransagent-z-project-i-planmode-tr-2] planMode: true for a value with posture niedostępna is PLAN_MODE_UNAVAILABLE, with project and without', async () => {
      const callerId = callerThread();
      const row = CONTEXT_TYPE_REGISTRY.chat as { posture: unknown };
      const saved = row.posture;
      row.posture = { kind: 'unavailable', reason: 'test' };
      try {
        expect(await callTool(callerId, { planMode: true })).toMatchObject({ body: { code: 'PLAN_MODE_UNAVAILABLE' } });
        expect(await callTool(callerId, { project: TARGET_PROJECT, planMode: true })).toMatchObject({
          body: { code: 'PLAN_MODE_UNAVAILABLE' },
        });
        expect(rowCount(target.db)).toBe(0);
        expect(turnInputs).toHaveLength(0);
      } finally {
        row.posture = saved;
      }
    });

    it('[ac:ac-banka-zalozona-bez-model-biegnie-na-m] a new thread without model runs on the default model, not the caller\'s', async () => {
      const callerId = callerThread();
      await run({ callerThreadId: callerId });
      expect(turnInputs[0]!.model).toBe(DEFAULT_MODEL);
    });

    it('[ac:ac-banka-zalozona-z-model-i-effort-biegn] a new thread founded with model and effort runs its turn on that model and level', async () => {
      const callerId = callerThread();
      await run({ callerThreadId: callerId, model: 'sonnet-5', effort: 'high' });
      expect(turnInputs[0]!.model).toBe('sonnet-5');
      expect(turnInputs[0]!.architectureConfig).toMatchObject(reasoningToArchitectureConfig('high', 'sonnet-5'));
    });
  });

  describe('from a turn in plan mode (rule plan-mode-delegation, 2.1.199)', () => {
    const withChatPosture = async (posture: unknown, body: () => Promise<void>): Promise<void> => {
      const row = CONTEXT_TYPE_REGISTRY.chat as { posture: unknown };
      const saved = row.posture;
      row.posture = posture;
      try {
        await body();
      } finally {
        row.posture = saved;
      }
    };

    it('[ac:ac-wywolanie-runtransagent-z-planmode-tr] planMode: true founds the delegated thread with plan_mode true, with project and without', async () => {
      const callerId = callerThread(true);
      const here = await runInPlanMode({ callerThreadId: callerId, planMode: true });
      const there = await runInPlanMode({ callerThreadId: callerId, project: TARGET_PROJECT, planMode: true });
      expect(caller.chat.getThreadMeta(here.threadId)!.planMode).toBe(true);
      expect(target.chat.getThreadMeta(there.threadId)!.planMode).toBe(true);
      expect(turnInputs.map((i) => i.thread.planMode)).toEqual([true, true]);
    });

    it('[ac:ac-wywolanie-runtransagent-bez-planmode] [ac:ac-wywolanie-runtransagent-bez-planmode-2] without planMode: true the call is PLAN_MODE_DELEGATION_DENIED and founds no thread, binding or turn', async () => {
      const callerId = callerThread(true);
      patches.add('p.md');
      const callerRows = rowCount(caller.db);
      const plan = { callerPlanMode: true };
      for (const args of [
        {},
        { planMode: false },
        { contextType: 'patch', payload: { patchPath: 'p.md' } },
        { project: TARGET_PROJECT },
        { project: TARGET_PROJECT, planMode: false },
      ]) {
        expect(await callTool(callerId, args, plan), JSON.stringify(args)).toMatchObject({
          isError: true,
          body: { code: 'PLAN_MODE_DELEGATION_DENIED' },
        });
      }
      expect(rowCount(caller.db)).toBe(callerRows);
      expect(rowCount(target.db)).toBe(0);
      expect(turnInputs).toHaveLength(0);
    });

    it('[ac:ac-wywolanie-runtransagent-bez-planmode-3] in a value with posture niedostępna: without planMode PLAN_MODE_DELEGATION_DENIED, with planMode: true PLAN_MODE_UNAVAILABLE', async () => {
      const callerId = callerThread(true);
      await withChatPosture({ kind: 'unavailable', reason: 'test' }, async () => {
        const plan = { callerPlanMode: true };
        expect(await callTool(callerId, {}, plan)).toMatchObject({ body: { code: 'PLAN_MODE_DELEGATION_DENIED' } });
        expect(await callTool(callerId, { project: TARGET_PROJECT }, plan)).toMatchObject({
          body: { code: 'PLAN_MODE_DELEGATION_DENIED' },
        });
        expect(await callTool(callerId, { planMode: true }, plan)).toMatchObject({ body: { code: 'PLAN_MODE_UNAVAILABLE' } });
        expect(rowCount(target.db)).toBe(0);
        expect(turnInputs).toHaveLength(0);
      });
    });

    it('a value whose posture is pinned on true founds the thread without planMode', async () => {
      const callerId = callerThread(true);
      await withChatPosture({ kind: 'pinned', planMode: true }, async () => {
        const { threadId } = await runInPlanMode({ callerThreadId: callerId });
        expect(caller.chat.getThreadMeta(threadId)).toBeTruthy();
        expect(turnInputs).toHaveLength(1);
      });
    });

    it('[ac:ac-kontynuacja-przez-runtransagent-watku] [ac:ac-kontynuacja-przez-runtransagent-watku-2] continuing a delegated thread outside plan mode is PLAN_MODE_DELEGATION_DENIED and runs no turn in it', async () => {
      const callerId = callerThread(true);
      const here = await run({ callerThreadId: callerId });
      const there = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      const hereBefore = caller.chat.latestMessageId(here.threadId);
      const thereBefore = target.chat.latestMessageId(there.threadId);
      const plan = { callerPlanMode: true };
      expect(await callTool(callerId, { threadId: here.threadId, planMode: true }, plan)).toMatchObject({
        isError: true,
        body: { code: 'PLAN_MODE_DELEGATION_DENIED' },
      });
      expect(await callTool(callerId, { project: TARGET_PROJECT, threadId: there.threadId }, plan)).toMatchObject({
        isError: true,
        body: { code: 'PLAN_MODE_DELEGATION_DENIED' },
      });
      expect(turnInputs).toHaveLength(2);
      expect(caller.chat.latestMessageId(here.threadId)).toBe(hereBefore);
      expect(target.chat.latestMessageId(there.threadId)).toBe(thereBefore);
      expect(caller.chat.getThreadMeta(here.threadId)!.planMode).toBe(false);
    });

    it('[ac:ac-kontynuacja-przez-runtransagent-watku-3] continuing a delegated thread in plan mode runs its turn in plan mode, the mode the check read', async () => {
      const callerId = callerThread(true);
      const { threadId } = await runInPlanMode({ callerThreadId: callerId, planMode: true });
      const again = await runInPlanMode({ callerThreadId: callerId, threadId });
      expect(again.threadId).toBe(threadId);
      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[1]!.thread.id).toBe(threadId);
      expect(turnInputs[1]!.thread.planMode).toBe(true);
    });

    it('a turn in flight in the delegated thread is still STREAM_IN_PROGRESS', async () => {
      const callerId = callerThread(true);
      const { threadId } = await runInPlanMode({ callerThreadId: callerId, planMode: true });
      caller.deps.activeAdapters.set(threadId, {} as never);
      expect(await callTool(callerId, { threadId }, { callerPlanMode: true })).toMatchObject({
        body: { code: 'STREAM_IN_PROGRESS' },
      });
    });
  });

  describe('another project', () => {
    it('[ac:ac-runtransagent-z-project-innym-niz-bie] [ac:ac-runtransagent-z-project-innym-niz-bie-2] [ac:ac-watek-zalozony-przez-runtransagent-z] founds the thread in the target with parent NULL and the caller\'s address, nothing in the caller\'s store', async () => {
      const callerId = callerThread();
      const rows = rowCount(caller.db);
      const result = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      expect(target.chat.getThreadMeta(result.threadId)).toMatchObject({
        parentThreadId: null,
        delegatedBy: `${WS}/${CALLER_PROJECT}/${callerId}`,
      });
      expect(rowCount(caller.db)).toBe(rows);
      expect(caller.chat.getThreadMeta(result.threadId)).toBeNull();
    });

    it('[ac:ac-zwrot-runtransagent-z-project-niesie] [ac:ac-kontynuacja-runtransagent-z-project-i] [ac:ac-zwrot-kontynuacji-runtransagent-z-pro] the answer names the target and its thread; a continuation with project runs in the same target thread', async () => {
      const callerId = callerThread();
      const first = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      expect(first.project).toBe(TARGET_PROJECT);
      const again = await run({ callerThreadId: callerId, project: TARGET_PROJECT, threadId: first.threadId });
      expect(again).toMatchObject({ project: TARGET_PROJECT, threadId: first.threadId });
      expect(turnInputs[1]!.thread.id).toBe(first.threadId);
    });

    it('[ac:ac-runtransagent-z-project-innym-niz-bie-3] [criterion:5.6-02] without threads:dispatch toward the target another project is ACCESS_DENIED: no thread, no context release', async () => {
      const callerId = callerThread();
      const callerRows = rowCount(caller.db);
      dispatchDenied = true;
      const res = await callTool(callerId, { project: TARGET_PROJECT });
      expect(res).toMatchObject({ isError: true, body: { code: 'ACCESS_DENIED' } });
      expect(res.body).not.toHaveProperty('threadId');
      expect(admitted).toEqual([TARGET_PROJECT]);
      expect(releases).toEqual([]);
      expect(rowCount(target.db)).toBe(0);
      // The denial founds nothing in the caller's store either, and no turn ran.
      expect(rowCount(caller.db)).toBe(callerRows);
      expect(turnInputs).toHaveLength(0);
    });

    it('[section:dk7owafc] [criterion:5.6-02] the evaluation of threads:dispatch runs on every continuation of a thread in another project: ACCESS_DENIED, no new thread, no context release', async () => {
      const callerId = callerThread();
      const first = await run({ callerThreadId: callerId, project: TARGET_PROJECT });
      expect(admitted).toEqual([TARGET_PROJECT]);
      const targetRows = rowCount(target.db);
      const callerRows = rowCount(caller.db);
      const targetMessage = target.chat.latestMessageId(first.threadId);
      dispatchDenied = true;
      const res = await callTool(callerId, { project: TARGET_PROJECT, threadId: first.threadId });
      expect(res).toMatchObject({ isError: true, body: { code: 'ACCESS_DENIED' } });
      expect(admitted).toEqual([TARGET_PROJECT, TARGET_PROJECT]);
      expect(releases).toEqual([TARGET_PROJECT]);
      expect(turnInputs).toHaveLength(1);
      // No chat_thread row anywhere, and the continued thread got no new turn.
      expect(rowCount(target.db)).toBe(targetRows);
      expect(rowCount(caller.db)).toBe(callerRows);
      expect(target.chat.latestMessageId(first.threadId)).toBe(targetMessage);
    });

    it('a call in the current project evaluates nothing and releases nothing', async () => {
      const callerId = callerThread();
      dispatchDenied = true;
      await run({ callerThreadId: callerId, project: CALLER_PROJECT });
      expect(admitted).toEqual([]);
      expect(releases).toEqual([]);
    });

    it('the release of the target context mid-turn aborts the delegated turn and the failure carries the target thread ids', async () => {
      const callerId = callerThread();
      const release = new AbortController();
      caller.deps.crossProjectReader = {
        admitDispatch: () => {},
        // As `withContextForDelegatedTurn`: the release rejects at once with
        // PROJECT_NOT_READY / disposed, without waiting for the call.
        forDelegatedTurn: <T,>(_project: string, call: (ctx: never, signal: AbortSignal) => Promise<T>) =>
          new Promise<T>((resolve, reject) => {
            release.signal.addEventListener('abort', () =>
              reject(new DomainError('PROJECT_NOT_READY', `project '${TARGET_PROJECT}' is not ready (disposed)`)),
            );
            call({ agentTurnDeps: target.deps } as never, release.signal).then(resolve, reject);
          }),
      };
      let turnSignal: AbortSignal | undefined;
      const dispatcher = new TransagentDispatcher(caller.deps, {
        model: 'claude-opus-5' as never,
        architectureConfig: {},
        takeToolUseId: async () => 'tu_1',
        runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => {
          storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
          turnSignal = input.abortSignal;
          return new Promise((_resolve, reject) => {
            input.abortSignal?.addEventListener('abort', () => reject(new AgentTurnError('ABORTED', 'aborted')));
            setTimeout(() => release.abort(), 0);
          });
        },
      });
      const err = await dispatcher.run({ callerThreadId: callerId, message: 'go', project: TARGET_PROJECT }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(turnSignal?.aborted).toBe(true);
      expect(err).toBeInstanceOf(TransagentTurnFailedError);
      const failed = err as TransagentTurnFailedError;
      expect(failed.project).toBe(TARGET_PROJECT);
      expect(target.chat.getThreadMeta(failed.threadId)).not.toBeNull();
      expect(typeof failed.turnMessageId).toBe('number');
      expect((failed.failure as DomainError).code).toBe('PROJECT_NOT_READY');
    });

    it('[ac:ac-m46-zwolnienie-kontekstu-celu-po-zalozeniu-watku] [section:eexh96s5] [section:oyrhae1t] the release of the target context after the thread was founded ends runTransagent with project as isError with the target threadId, never a partial result — even when the turn still ended', async () => {
      const callerId = callerThread();
      const release = new AbortController();
      caller.deps.crossProjectReader = {
        admitDispatch: () => {},
        forDelegatedTurn: <T,>(_project: string, call: (ctx: never, signal: AbortSignal) => Promise<T>) =>
          new Promise<T>((resolve, reject) => {
            release.signal.addEventListener('abort', () =>
              reject(new DomainError('PROJECT_NOT_READY', `project '${TARGET_PROJECT}' is not ready (disposed)`)),
            );
            call({ agentTurnDeps: target.deps } as never, release.signal).then(resolve, reject);
          }),
      };
      const dispatcher = new TransagentDispatcher(caller.deps, {
        model: 'claude-opus-5' as never,
        architectureConfig: {},
        takeToolUseId: async () => 'tu_1',
        runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => {
          storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
          // The context leaves service mid-turn, yet the turn still ends with an answer.
          release.abort();
          return Promise.resolve({ threadId: input.thread.id, answer: 'partial', messages: [] });
        },
      });
      const tool = buildTransagentToolsServer({ parentThreadId: callerId, dispatcher, crossProjectTransagent: true }).tools.find(
        (t) => t.name === 'runTransagent',
      )!;
      const res = (await tool.handler({ message: 'go', project: TARGET_PROJECT })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      const body = JSON.parse(res.content[0]!.text) as Record<string, unknown>;
      expect(res.isError).toBe(true);
      expect(body).toMatchObject({ code: 'PROJECT_NOT_READY', project: TARGET_PROJECT });
      expect(body).not.toHaveProperty('summary');
      // The id is the target thread's: it stays in the target and can be continued.
      expect(typeof body.threadId).toBe('string');
      expect(target.chat.getThreadMeta(body.threadId as string)).not.toBeNull();
      expect(caller.chat.getThreadMeta(body.threadId as string) ?? null).toBeNull();
      expect(typeof body.turnMessageId).toBe('number');
    });

    it('a project outside the workspace is refused by the release, before anything is founded', async () => {
      const callerId = callerThread();
      expect(await callTool(callerId, { project: 'ghost' })).toMatchObject({ body: { code: 'PROJECT_NOT_IN_WORKSPACE' } });
      expect(turnInputs).toHaveLength(0);
    });
  });

  it('a failure after the thread was founded returns isError with project, threadId and turnMessageId', async () => {
    const callerId = callerThread();
    failTurn = new AgentTurnError('ABORTED', 'Aborted by user');
    const res = await callTool(callerId, {});
    expect(res.isError).toBe(true);
    expect(res.body).toMatchObject({ code: 'ABORTED', project: CALLER_PROJECT });
    expect(typeof res.body.threadId).toBe('string');
    expect(typeof res.body.turnMessageId).toBe('number');
  });

  it('[ac:ac-maksymalnie-jedna-banka-transagenta-j] two calls of one caller turn run one after the other, never side by side', async () => {
    const callerId = callerThread();
    const dispatcher = makeDispatcher();
    const a = dispatcher.run({ callerThreadId: callerId, message: 'a' });
    const b = dispatcher.run({ callerThreadId: callerId, message: 'b' });
    await Promise.all([a, b]);
    expect(turnInputs.map((i) => i.prompt)).toEqual(['a', 'b']);
  });

  it('[ac:ac-pytanie-agenta-zgloszone-w-watku-zlec] [ac:ac-elicitation-zgloszone-przez-watek-dzi] a question of the delegated turn in another project lives in the delegated thread: its row, its pendingInputs, nothing in the caller', async () => {
    const callerId = callerThread();
    const question = { requestId: 'q_1', source: 'model-tool', questions: [] } as never;
    let answered: unknown = null;
    const dispatcher = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      runTurn: async (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        const pending = input.onUserInput!(question);
        // Answered through the pending entry of the project the thread lies in.
        const entry = target.deps.pendingInputs.get('q_1');
        expect(entry?.requestIdsForRequest).toBe(input.requestId);
        expect(caller.deps.pendingInputs.has('q_1')).toBe(false);
        entry!.resolve({ answers: {} } as never);
        answered = await pending;
        return { threadId: input.thread.id, answer: 'done', messages: [] };
      },
    });
    const result = await dispatcher.run({ callerThreadId: callerId, message: 'go', project: TARGET_PROJECT });
    expect(answered).toEqual({ answers: {} });
    const rows = (db: Database.Database, threadId: string) =>
      JSON.stringify(db.prepare('SELECT * FROM chat_message WHERE thread_id = ?').all(threadId));
    expect(rows(target.db, result.threadId)).toContain('user_input_request');
    expect(rows(caller.db, callerId)).not.toContain('user_input_request');
  });

  it('a question left open when the delegated turn ends is rejected', async () => {
    const callerId = callerThread();
    let pending: Promise<unknown> | null = null;
    const dispatcher = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      runTurn: async (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        pending = input.onUserInput!({ requestId: 'q_2', source: 'model-tool', questions: [] } as never);
        pending.catch(() => {});
        return { threadId: input.thread.id, answer: 'done', messages: [] };
      },
    });
    await dispatcher.run({ callerThreadId: callerId, message: 'go' });
    await expect(pending!).rejects.toThrow();
    expect(caller.deps.pendingInputs.has('q_2')).toBe(false);
  });

  it('[ac:ac-banka-milczaca-dluzej-niz-zegar-idle] [section:tr4ndisp] [section:aq7y2c83] the dispatcher hands the delegated turn the 24 h backstop as its turn limit, in the current and in another project, so the delegated turn arms its own idle clock', async () => {
    const callerId = callerThread();
    await run({ callerThreadId: callerId });
    await run({ callerThreadId: callerId, project: TARGET_PROJECT });
    expect(turnInputs).toHaveLength(2);
    for (const input of turnInputs) {
      expect(input.timeoutMs).toBe(TURN_TIMEOUT_MS);
      // The runtime arms `idleTimeoutMs` iff the limit exceeds the idle budget (M05 `cfxw2emz`).
      expect(input.timeoutMs!).toBeGreaterThan(IDLE_TIMEOUT_MS);
    }
    // A continuation gets the same limit.
    const first = await run({ callerThreadId: callerId });
    await run({ callerThreadId: callerId, threadId: first.threadId });
    expect(turnInputs[3]!.timeoutMs).toBe(TURN_TIMEOUT_MS);
  });

  it('[ac:ac-gdy-tura-zlecona-ginie-od-watchdoga-w] [ac:ac-gdy-tura-zlecona-ginie-od-watchdoga-w-2] [ac:ac-banka-milczaca-dluzej-niz-zegar-idle] [section:tizku246] [section:eexh96s5] the delegated turn ended by its own idle clock returns isError IDLE_TIMEOUT with the thread id; the caller\'s turn goes on', async () => {
    const callerId = callerThread();
    const callerAbort = new AbortController();
    failTurn = new AgentTurnError('IDLE_TIMEOUT', 'Agent went idle');
    // The failing delegation runs on the caller's signal, so the check below means something.
    const res = await callTool(callerId, {}, { abortSignal: callerAbort.signal });
    expect(res).toMatchObject({ isError: true, body: { code: 'IDLE_TIMEOUT', project: CALLER_PROJECT } });
    expect(typeof res.body.threadId).toBe('string');
    // The delegated turn died by its own clock: it ran with the 24 h limit, so its idle clock was armed.
    expect(turnInputs[0]!.timeoutMs).toBe(TURN_TIMEOUT_MS);
    // The caller's turn goes on: the failure is a tool result, the caller is not aborted,
    // and the next delegation of the same turn runs (and may continue the same thread).
    expect(callerAbort.signal.aborted).toBe(false);
    failTurn = null;
    const next = await makeDispatcher({ abortSignal: callerAbort.signal }).run({
      callerThreadId: callerId,
      message: 'pick it up',
      threadId: res.body.threadId as string,
    });
    expect(next.threadId).toBe(res.body.threadId);
    expect(callerAbort.signal.aborted).toBe(false);
  });

  it('[ac:ac-delegacja-trwajaca-dluzej-niz-cap-hol] [section:y3k4hcxg] the delegated turn\'s limit leaves more than the hold cap, so a delegation outliving the cap ends with hold expiry — surfaced to the caller as isError BACKGROUND_HOLD_EXPIRED with the thread id', async () => {
    const callerId = callerThread();
    failTurn = new AgentTurnError('BACKGROUND_HOLD_EXPIRED', 'hold expired');
    const res = await callTool(callerId, {});
    expect(turnInputs[0]!.timeoutMs).toBe(TURN_TIMEOUT_MS);
    expect(TURN_TIMEOUT_MS).toBeGreaterThan(BACKGROUND_HOLD_CAP_MS + BACKGROUND_WAKEUP_GRACE_MS);
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('BACKGROUND_HOLD_EXPIRED');
    expect(typeof res.body.threadId).toBe('string');
  });

  it('[ac:ac-po-aborcie-tury-w-watku-zleconym-wola] [ac:ac-abort-tury-w-watku-zleconym-nie-przer] an abort in the delegated thread itself returns isError ABORTED with the thread id and leaves the caller\'s signal untouched', async () => {
    const callerId = callerThread();
    const callerAbort = new AbortController();
    failTurn = new AgentTurnError('ABORTED', 'Aborted by user');
    const err = await makeDispatcher({ abortSignal: callerAbort.signal })
      .run({ callerThreadId: callerId, message: 'go', project: TARGET_PROJECT })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(TransagentTurnFailedError);
    expect((err as TransagentTurnFailedError).threadId).toBeTruthy();
    expect(callerAbort.signal.aborted).toBe(false);
  });

  it('under a headless caller a question of the delegated turn is declined at once and never parked in pendingInputs', async () => {
    const callerId = callerThread();
    let answer: unknown = null;
    let headless: boolean | undefined;
    const dispatcher = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      callerHeadless: true,
      runTurn: async (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        headless = input.headless;
        const pending = input.onUserInput!({ requestId: 'q_h', source: 'model-tool', questions: [] } as never);
        expect(storeOf(deps).deps.pendingInputs.has('q_h')).toBe(false);
        answer = await pending;
        return { threadId: input.thread.id, answer: 'done', messages: [] };
      },
    });
    const result = await dispatcher.run({ callerThreadId: callerId, message: 'go' });
    expect(headless).toBe(true);
    expect(answer).toMatchObject({ action: 'decline' });
    const rows = JSON.stringify(caller.db.prepare('SELECT * FROM chat_message WHERE thread_id = ?').all(result.threadId));
    expect(rows).toContain('user_input_request');
    expect(rows).toContain('user_input_response');
  });

  it('under an interactive caller a question of the delegated turn waits in pendingInputs', async () => {
    const callerId = callerThread();
    const dispatcher = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      runTurn: async (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        expect(input.headless).toBeUndefined();
        const pending = input.onUserInput!({ requestId: 'q_i', source: 'model-tool', questions: [] } as never);
        expect(storeOf(deps).deps.pendingInputs.has('q_i')).toBe(true);
        storeOf(deps).deps.pendingInputs.get('q_i')!.resolve({ answers: {} } as never);
        await pending;
        return { threadId: input.thread.id, answer: 'done', messages: [] };
      },
    });
    await dispatcher.run({ callerThreadId: callerId, message: 'go' });
  });

  it('[ac:ac-m46-zatrzymanie-przebiegu-przerywa-ture-zlecona-z-wezla] [section:hpts6yqk] [section:eexh96s5] a stop of the workflow run during a turn delegated from a workflow sub-thread aborts the delegated turn; the delegated thread stays and can be continued', async () => {
    const workflowThreadId = 'workflow-thread-1';
    const subThreadId = callerThread();
    // The sub-thread turn as `runAgentTurn` registers it: its `adapter.abort()`
    // fires the turn's own abort signal, the one handed to the dispatcher.
    const subTurnAbort = new AbortController();
    caller.deps.activeAdapters.set(subThreadId, {
      requestId: 'req_sub',
      parentThreadId: workflowThreadId,
      adapter: { abort: () => subTurnAbort.abort() },
      emit: () => {},
    } as never);
    let delegatedSignal: AbortSignal | undefined;
    let started!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const dispatcher = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      abortSignal: subTurnAbort.signal,
      runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        delegatedSignal = input.abortSignal;
        return new Promise((_resolve, reject) => {
          input.abortSignal?.addEventListener('abort', () => reject(new AgentTurnError('ABORTED', 'The calling turn was aborted')));
          started();
        });
      },
    });
    const pending = dispatcher.run({ callerThreadId: subThreadId, message: 'go', project: TARGET_PROJECT });
    await turnStarted;
    // `stop_workflow` → `abortSubThreadTurns` of the run's workflow thread (the project-context wiring).
    abortChildTurns(caller.deps.activeAdapters, caller.deps.pendingInputs, workflowThreadId);
    const err = await pending.then(
      () => null,
      (e: unknown) => e,
    );
    expect(subTurnAbort.signal.aborted).toBe(true);
    expect(delegatedSignal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(TransagentTurnFailedError);
    const failed = err as TransagentTurnFailedError;
    expect((failed.failure as AgentTurnError).code).toBe('ABORTED');
    expect(failed.project).toBe(TARGET_PROJECT);
    // The delegated thread stays in the target.
    expect(target.chat.getThreadMeta(failed.threadId)).not.toBeNull();
  });

  it('[ac:ac-m46-zatrzymanie-przebiegu-przerywa-ture-zlecona-z-wezla] the delegated thread a stopped run left behind is continued by a later call', async () => {
    const workflowThreadId = 'workflow-thread-2';
    const subThreadId = callerThread();
    const subTurnAbort = new AbortController();
    caller.deps.activeAdapters.set(subThreadId, {
      requestId: 'req_sub2',
      parentThreadId: workflowThreadId,
      adapter: { abort: () => subTurnAbort.abort() },
      emit: () => {},
    } as never);
    const stopped = new TransagentDispatcher(caller.deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      abortSignal: subTurnAbort.signal,
      runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => {
        storeOf(deps).chat.addMessage(input.thread.id, 'user', JSON.stringify({ text: input.prompt }));
        return new Promise((_resolve, reject) => {
          input.abortSignal?.addEventListener('abort', () => reject(new AgentTurnError('ABORTED', 'aborted')));
          queueMicrotask(() => abortChildTurns(caller.deps.activeAdapters, caller.deps.pendingInputs, workflowThreadId));
        });
      },
    });
    const err = (await stopped
      .run({ callerThreadId: subThreadId, message: 'go', project: TARGET_PROJECT })
      .then(
        () => null,
        (e: unknown) => e,
      )) as TransagentTurnFailedError;
    expect(err).toBeInstanceOf(TransagentTurnFailedError);
    caller.deps.activeAdapters.delete(subThreadId);
    // A later caller of the same project continues the same delegated thread.
    const next = await run({ callerThreadId: callerThread(), project: TARGET_PROJECT, threadId: err.threadId });
    expect(next.threadId).toBe(err.threadId);
    expect(next.summary).toBe('done');
  });

  it('passes the caller\'s abort signal to the delegated turn', async () => {
    const callerId = callerThread();
    const abort = new AbortController();
    await makeDispatcher({ abortSignal: abort.signal }).run({ callerThreadId: callerId, message: 'go' });
    expect(turnInputs[0]!.abortSignal).toBe(abort.signal);
  });
});

describe('transagent-tools — declaration and mount (2.1.193)', () => {
  const dispatcher = {} as unknown as TransagentDispatcher;

  it('[ac:ac-w-turze-projektu-z-cross-project-tran] [ac:ac-w-turze-projektu-bez-cross-project-tr] the declaration has `project` only when threads:dispatch toward others passes presence evaluation', () => {
    const shapeOf = (crossProjectTransagent: boolean) =>
      buildTransagentToolsServer({ parentThreadId: 't', dispatcher, crossProjectTransagent }).tools.find(
        (t) => t.name === 'runTransagent',
      )!.inputSchema as Record<string, unknown>;
    expect(shapeOf(true)).toHaveProperty('project');
    expect(shapeOf(false)).not.toHaveProperty('project');
  });

  it('[section:tr4ndisp] `chat` declares `project` exactly when the project type\'s threads:dispatch toward others passes presence evaluation', () => {
    registerCoreOperations();
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(turnDeclaresTargetParam(chat, { parentThreadId: null, delegatedBy: null }, 'spawn_child_turn', 'project')).toBe(false);
    expect(
      turnDeclaresTargetParam(
        chat,
        { parentThreadId: null, delegatedBy: null, others: { 'threads:dispatch': 'open' } },
        'spawn_child_turn',
        'project',
      ),
    ).toBe(true);
  });

  it('[ac:ac-runtransagent-wywolany-w-watku-dziecku] [section:exchr4q9] [section:tr4nchld] [section:sf7rtxwi] a delegated thread never has runTransagent — also one delegated from a workflow sub-thread (no parent, delegated_by naming the sub-thread)', () => {
    registerCoreOperations();
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(turnOperationPresent(chat, { parentThreadId: null, delegatedBy: null }, 'spawn_child_turn')).toBe(true);
    expect(turnOperationPresent(chat, { parentThreadId: null, delegatedBy: 'ws/p/t' }, 'spawn_child_turn')).toBe(false);
    // 2.2.18 (M72 `0n2vkgtm`): the workflow sub-thread of a node without `enableTransagent: false` dispatches turns —
    // and the thread it delegates to is an ordinary delegated thread: the modifier subtracts all four dispatch cells.
    expect(turnOperationPresent(chat, { parentThreadId: 'p', delegatedBy: null, workflowStep: true }, 'spawn_child_turn')).toBe(true);
    expect(turnOperationPresent(chat, { parentThreadId: null, delegatedBy: 'ws/p/workflow-sub-thread-1' }, 'spawn_child_turn')).toBe(false);
    // The plan-mode posture the caller passes on changes nothing (depth 1).
    expect(turnOperationPresent(chat, { parentThreadId: null, delegatedBy: 'ws/p/workflow-sub-thread-1', planMode: true }, 'spawn_child_turn')).toBe(false);
  });
});
