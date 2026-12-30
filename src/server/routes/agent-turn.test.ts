/**
 * 2.1.128 (L15 `6jkqb2h4`): a row names the groups it KEEPS; every other group of the
 * library is taken away. No row keeps these — they are denied in every turn.
 */
const NEVER_KEPT_GROUPS: string[] = ALL_TOOL_GROUPS.filter((g) => !(KEEPABLE_GROUPS as readonly string[]).includes(g));
/** 2.1.128: the brief row keeps only `delegation` — it must still spawn diff-explore; file, shell and web are taken away. */
const BRIEF_DENIED_GROUPS = ['file-read', 'file-write', 'shell', 'web', ...NEVER_KEPT_GROUPS];
/**
 * 2.1.128 (M05 `tpyeltwu`): a turn hands the adapter a keep-list (`keepToolGroups`)
 * and the `planMode` preset, never `disallowedToolGroups`. The groups the turn takes
 * away are every library group outside `keepToolGroups` ∪ the plan preset when
 * `planMode` is set — the same set the adapter derives.
 */
function turnDeniedGroups(exec: Record<string, unknown> | null | undefined): string[] {
  const keep = (exec?.keepToolGroups ?? []) as string[];
  const denied = new Set<string>(ALL_TOOL_GROUPS.filter((g) => !keep.includes(g)));
  if (exec?.planMode === true) for (const g of PLAN_MODE_DENY_GROUPS) denied.add(g);
  return [...denied];
}
/**
 * The built-ins the adapter hands the SDK for the main turn of `exec`: the allow-list
 * `buildClaudeCodeToolPolicy` derives from the groups the turn takes away, or the SDK's
 * full catalog (minus the suppressed harness tools) when nothing is taken away.
 */
function mainTurnCatalog(exec: Record<string, unknown> | null): string[] {
  const policy = buildClaudeCodeToolPolicy(turnDeniedGroups(exec) as ToolGroup[]);
  return policy
    ? policy.allow
    : claudeCodeKnownBuiltins().filter((t: string) => !CLAUDE_CODE_SUPPRESSED_HARNESS_TOOLS.includes(t));
}
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { TOOL_RESULT_CEILING_TOKENS } from '../discovery/budget.js';
import path from 'node:path';

// 0.1.130: the resolver always folds the C4S artifact dirs (config defaults, resolved vs
// cwd) into the sandbox deny-set, so every turn is scoped even with no user config.
const ARTIFACT_ABS = [
  '.claude4spec/plans',
  '.claude4spec/patches',
  '.claude4spec/entities',
  '.claude4spec/releases',
  // M66 `zqxu0hmm`: the `workflow-runs` root (agentDirectFs = nie).
  '.claude4spec/workflow-runs',
  // 2.2.20 (M05 `nn4361ab`): the fixed dirs of the `code` kinds with agentDirectFs = nie,
  // from the enum — denied even though the rig's project (type spec, M58 `5ylk3vu8`:
  // no `briefs`, no `workflow`) has neither root.
  '.claude4spec/briefs',
  '.claude4spec/workflow',
].map((d) => path.resolve(process.cwd(), d));

/**
 * 0.2.13 item 28: the page roots, denied for WRITE only.
 *
 * The rig's project has the built-in `pages` root and no others. Kept as its own
 * constant rather than appended to `ARTIFACT_ABS`, because the two lists are now
 * governed by different rules and the tests below have to be able to say so: an
 * artifact dir is denied symmetrically, a page root is readable.
 */
const PAGE_ROOTS_ABS = [path.resolve(process.cwd(), 'pages')];

// 0.1.58: `answer` = the LAST assistant text block of the turn (final summary
// after the terminal `result`), not a concatenation of intermediate texts
// between tool calls. We drive the real runAgentTurn with a scripted event
// stream by mocking the adapter factory; everything else is a thin fake.
const hoisted = vi.hoisted(() => ({
  events: [] as Array<Record<string, unknown>>,
  lastExecute: null as Record<string, unknown> | null,
  /**
   * EVERY execute of the turn, in order. `lastExecute` answers "what did the turn
   * end up sending"; this answers "what did each SDK query get" — the distinction
   * the merged-dispatch drain loop made load-bearing (brief `0-2-23-to-next`).
   */
  executes: [] as Array<Record<string, unknown>>,
  // 0.1.103: lets tests control cfg.agent.{allowedPaths,disallowedPaths} without
  // a real config.json on disk — undefined mirrors "nothing configured".
  agent: undefined as
    | { allowedPaths?: string[]; disallowedPaths?: string[]; disableDirectFilesystemAccess?: boolean }
    | undefined,
  /**
   * Stands in for what the SDK does to an sdk-type server: bind it to a
   * transport. Runs inside `execute`, before any event is yielded, so a test can
   * decide which servers came up and which stayed dark — the difference the
   * mount guard reports on.
   */
  onExecute: null as ((opts: Record<string, unknown>) => void) | null,
  /**
   * Runs before each event is yielded — lets a test change the world mid-stream.
   * Awaited, so a test can also make a real request inside a window of the turn
   * (the hold between a `result` and its continuation).
   */
  beforeEvent: null as
    | ((event: Record<string, unknown>, opts: Record<string, unknown>) => unknown)
    | null,
  /** 2.1.89: overrides the static `pathScope` capability; null = the library's own. */
  pathScopeCapability: null as boolean | null,
  /** 2.1.89: how many times the turn called `adapter.abort()`. */
  aborts: 0,
  /**
   * 2.1.199 (M05 `snotvxlk`): the opts of every `TransagentDispatcher` built in
   * this file, in order — the turn builds its dispatcher internally, so this is
   * the only window onto what it handed over (`callerPlanMode`).
   */
  dispatcherOpts: [] as Array<Record<string, unknown>>,
  /**
   * 2.2.33 (M05 `iatop5pj`): the `transagent-tools` servers the turn built, in order —
   * the only window onto the parameters its `runTransagent` declares (`project`).
   */
  transagentServers: [] as Array<{ tools: ReadonlyArray<{ name: string; inputSchema: unknown }> }>,
}));

/**
 * The real `transagent-tools` factory, wrapped only to record the server it built;
 * the server itself is the original's.
 */
vi.mock('../mcp/transagent-tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcp/transagent-tools.js')>();
  return {
    ...actual,
    buildTransagentToolsServer: (...args: Parameters<typeof actual.buildTransagentToolsServer>) => {
      const server = actual.buildTransagentToolsServer(...args);
      hoisted.transagentServers.push(server);
      return server;
    },
  };
});

/**
 * The real dispatcher, subclassed only to record its opts; its behaviour is the
 * original's, so every test driving the real dispatcher here is unaffected.
 */
vi.mock('../services/transagent-dispatcher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/transagent-dispatcher.js')>();
  class RecordingTransagentDispatcher extends actual.TransagentDispatcher {
    constructor(...args: ConstructorParameters<typeof actual.TransagentDispatcher>) {
      super(...args);
      hoisted.dispatcherOpts.push(args[1] as unknown as Record<string, unknown>);
    }
  }
  return { ...actual, TransagentDispatcher: RecordingTransagentDispatcher };
});

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    architectureCapabilities: (arch: Parameters<typeof actual.architectureCapabilities>[0]) => ({
      ...actual.architectureCapabilities(arch),
      ...(hoisted.pathScopeCapability != null ? { pathScope: hoisted.pathScopeCapability } : {}),
    }),
    createAdapter: () => ({
      abort: () => {
        hoisted.aborts += 1;
      },
      // eslint-disable-next-line require-yield
      execute: async function* execute(opts: Record<string, unknown>) {
        hoisted.lastExecute = opts;
        hoisted.executes.push(opts);
        hoisted.onExecute?.(opts);
        for (const e of hoisted.events) {
          await hoisted.beforeEvent?.(e, opts);
          yield e;
        }
      },
    }),
  };
});

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return {
    ...actual,
    /**
     * 0.2.53: MERGE the override into the normalized branch instead of replacing
     * it. `readConfig` guarantees every field of `agent` (that is what
     * `NormalizedAgentConfig` is for), and consumers read them without `??`; a
     * mock that swapped the whole branch for a two-field literal was handing the
     * turn a shape the real reader can never produce.
     */
    readConfig: (cwd: string) => {
      const cfg = actual.readConfig(cwd);
      return { ...cfg, agent: { ...cfg.agent, ...hoisted.agent } };
    },
  };
});

import {
  AdapterAbortError,
  AdapterBackgroundHoldExpiredError,
  AdapterIdleTimeoutError,
  AdapterInitError,
  AdapterTimeoutError,
  AdapterToolPolicyError,
  ALL_TOOL_GROUPS,
  PLAN_MODE_DENY_GROUPS,
  type ToolGroup,
} from '@inharness-ai/agent-adapters';
import { KEEPABLE_GROUPS } from '../services/context-types/row.js';
import {
  abortChildTurns,
  missingRequiredArtifact,
  runAgentTurn,
  turnRemainingMs,
  type ActiveAdapter,
  type AgentTurnDeps,
  type AgentTurnInput,
} from './agent-turn.js';
import { DomainError } from '../services/tags.js';
import { SpecSkillTools } from '../mcp/spec-skill-tools.js';
import { PROFILES, mcpServerSetForProfile } from '../operations/profiles.js';
import { buildRunToolsServer, type RunToolsFactory } from '../mcp/run-tools.js';
import { REMOTE_RUNS_BLOCK } from '../services/system-prompt/blocks/m55-runs.js';
import type { RunnerHostStatus } from '../../shared/runner-hosts.js';
import { buildC4sToolsServer } from '../mcp/c4s-tools.js';
import { createMcpServer, mcpTool } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { CONTEXT_TYPE_REGISTRY, contextTypesFor } from '../services/chat-context.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import {
  CONTEXT_TYPE_ROWS,
  consultationContextType,
  rowRestoredTools,
  rowSelfPasses,
  validateContextTypeRegistry,
} from '../services/context-types/registry.js';
import { turnToolCell } from '../operations/profile-gate.js';
import { ChatService } from '../services/chat.js';
import { buildConsoleObserver } from './chat.js';
import { runMigrations } from '../db/migrate.js';
import { TransagentDispatcher } from '../services/transagent-dispatcher.js';
import {
  BACKGROUND_WAKEUP_GRACE_MS,
  buildClaudeCodeToolPolicy,
  claudeCodeKnownBuiltins,
  CLAUDE_CODE_SUPPRESSED_HARNESS_TOOLS,
  CLAUDE_CODE_TASK_TRACKING_TOOLS,
} from '@inharness-ai/agent-adapters/claude-code';
import {
  AgentTurnError,
  ASK_TURN_TIMEOUT_MS,
  assertTurnClockInvariants,
  BACKGROUND_HOLD_CAP_MS,
  IDLE_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
} from '../../shared/agent-turn.js';

/** The options `ProjectPluginHost.buildMcpServers` takes — fakes honour `include` like the real host. */
type HostBuildOpts = { strict?: boolean; include?: (name: string) => boolean };

afterEach(() => {
  hoisted.agent = undefined;
  hoisted.pathScopeCapability = null;
  hoisted.aborts = 0;
  hoisted.executes = [];
  hoisted.dispatcherOpts = [];
  hoisted.onExecute = null;
  hoisted.beforeEvent = null;
});

interface Recorded {
  role: string;
  text: string | null;
  toolName: string | null;
}

/**
 * 2.2.26 (M13 `m13plset`): make the stub host's active plugins contribute the given
 * subagents, through `listContributions('subagents')`.
 */
function contributeSubagents(pluginHost: unknown, contributions: unknown[]): void {
  (pluginHost as { listContributions: (slot: string) => unknown[] }).listContributions = (slot) =>
    slot === 'subagents' ? contributions.map((contribution) => ({ plugin: '@test/p', contribution })) : [];
}

/**
 * 2.2.8 (M44 `3f5ej79s`): real tool declarations for a hand-built pool entry — a server
 * is mounted only when one of its tools passes the turn's cell filter, and a tool needs
 * its input schema for the turn to read it. The entry keeps its own `config.instance`.
 */
function declaredTools(server: string, names: string[]) {
  return createMcpServer({
    name: server,
    tools: names.map((t) => mcpTool(t, `${t} fixture`, { x: z.string().optional() }, async () => ({ content: [] }))),
  }).tools;
}

/**
 * M01 `v878dqht`, `qp426hfl`: a project without a type is a Specification, so the
 * rig's default slug is `spec`. The deps carry what `project-context.ts` hands a
 * project of that type: the slug, the Capability Model read from the type
 * registry (M01 `u6mmds6k`) and the project's context-type registry
 * (M44 `tug9fzdn`: `contextTypesFor(capabilities)`).
 */
function makeDeps(slug = 'spec') {
  const capabilities = hostProjectTypeRegistry().typeOfCopy(slug)!.capabilities;
  const messages: Recorded[] = [];
  // 0.2.8 (C15): the turn-1 resume snapshot, captured instead of persisted.
  const snapshots: Array<Record<string, unknown>> = [];
  const storedSnapshot: { json?: string } = {};
  const rows: Array<{
    id: number;
    role: string;
    content: string;
    toolName: string | null;
    subagentTaskId: string | null;
  }> = [];
  let nextId = 1;
  const chatService = {
    addMessage: (_threadId: string, role: string, content: string, toolName: string | null = null) => {
      let text: string | null = null;
      try {
        text = JSON.parse(content).text ?? null;
      } catch {
        text = null;
      }
      messages.push({ role, text, toolName });
      const id = nextId++;
      rows.push({ id, role, content, toolName: toolName ?? null, subagentTaskId: null });
      return { id };
    },
    // 0.1.79: turn-message slicing for `output: 'full'`.
    latestMessageId: () => rows.at(-1)?.id ?? 0,
    getMessages: () => rows,
    updateTitle: () => {},
    setInitialSystemPrompt: () => {},
    setInitialArchitectureConfig: (_id: string, snapshot: Record<string, unknown>) => {
      snapshots.push(snapshot);
    },
    // 0.2.113: a resumed turn reads its session's snapshot back. `storedSnapshot`
    // seeds the one "already in the database"; none means a thread without one.
    getInitialArchitectureConfig: () => (storedSnapshot.json ?? null),
    setLastUsage: () => {},
    setLastSessionId: (_id: string, _sessionId: string) => {},
    recordSession(id: string, sessionId: string, snapshot: Record<string, unknown>) {
      this.setLastSessionId(id, sessionId);
      this.setInitialArchitectureConfig(id, snapshot);
    },
    attachTurnUsage: () => {},
    setLastContextSize: () => {},
    attachTurnContextSize: () => {},
    markToolUseComplete: () => {},
    startSubagentTask: () => {},
    updateSubagentTaskProgress: () => {},
    completeSubagentTask: () => {},
    // M17 background tasks (sibling to the subagent stubs above).
    startBackgroundTask: () => {},
    updateBackgroundTaskProgress: () => {},
    completeBackgroundTask: () => {},
    finalizeRunningBackgroundTasks: () => {},
    finalizeRunningSubagentTasks: () => {},
    updateCurrentTodoItems: () => {},
    finalizeStreamingRows: () => {},
    // M05 queue: the after-turn merged-dispatch loop drains the queue; an empty
    // queue means no extra turns.
    popAllQueued: () => [],
    // 2.1.88: the thread's origin — a consultation thread makes every turn a peer turn.
    isConsultationThread: (_id: string) => false,
    // The turn announces its start and settles its thread through the chat service.
    announceTurnStarted: vi.fn(),
    settleTurn: vi.fn(),
  };

  const deps = {
    pluginHost: {
      listEntities: () => [],
      buildMcpServers: () => [],
    },
    activeAdapters: new Map(),
    pendingInputs: new Map(),
    chatService,
    pagesService: { rootId: 'pages', read: async () => ({ body: '' }), listTree: async () => [] },
    tagsService: { list: () => [] },
    sectionsService: { count: () => 0 },
    planService: {
      // 0.1.127: stale-plan reminder pipeline removed (brief 0-1-126-to-0-1-127) —
      // getByThread is the only method the turn-loop still calls, and it's async now.
      getByThread: async () => null,
    },
    briefService: {},
    patchService: {},
    pageVersions: {},
    skillResolver: { resolve: () => [], resolveForContext: () => [] },
    skillRegistry: { has: () => false, resolve: () => { throw new Error('unexpected resolve() call'); } },
    ws: {},
    cwd: process.cwd(),
    roots: [
      {
        id: 'pages',
        name: 'Pages',
        dir: 'pages',
        kind: 'pages',
        builtin: true,
      },
    ],
    mode: 'dev',
    db: { handle: {} },
    projectType: slug,
    capabilities,
    contextTypes: contextTypesFor(capabilities),
  } as unknown as AgentTurnDeps;

  return { deps, messages, snapshots, storedSnapshot };
}

/**
 * M44 `tug9fzdn`: a context-type value exists only in a project whose type admits
 * it. The host project type (spec M58 `5ylk3vu8`, codebase M61 `ed29txvc`, agent
 * M76 `1ktdyl10`, workflow M69 `0pcdt4br`) whose registry holds `contextType`,
 * read from the type registry — the slug a test hands `makeDeps` for a thread of
 * that value.
 */
function typeOf(contextType: string): string {
  for (const slug of ['spec', 'codebase', 'agent', 'workflow']) {
    const capabilities = hostProjectTypeRegistry().typeOfCopy(slug)!.capabilities;
    if ((contextTypesFor(capabilities) as string[]).includes(contextType)) return slug;
  }
  throw new Error(`no host project type registers the context type ${contextType}`);
}

function makeInput(): AgentTurnInput {
  return {
    thread: {
      id: 't1',
      planMode: false,
      contextType: 'chat',
      title: 'existing',
      hasSystemPrompt: false,
      lastSessionId: null,
      briefPath: null,
      patchPath: null,
    } as unknown as AgentTurnInput['thread'],
    prompt: 'hi',
    model: 'claude-opus-5' as unknown as AgentTurnInput['model'],
    architectureConfig: {},
    requestId: 'r1',
    consoleObserver: null,
    onEvent: () => {},
  };
}

describe('runAgentTurn — answer collapse (0.1.58)', () => {
  it('returns only the final assistant block; intermediate text is still persisted', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Let me check that. ' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'u1', input: {} },
      { type: 'tool_result', toolUseId: 'u1', summary: 'ok', isError: false },
      { type: 'text_delta', text: 'Final summary of the answer.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();
    const result = await runAgentTurn(deps, makeInput());

    // answer = last assistant block only (no concatenation of the pre-tool text).
    expect(result.answer).toBe('Final summary of the answer.');

    // Both assistant texts were persisted as separate chat_message rows — the
    // intermediate one is in history, just excluded from `answer`.
    const assistantTexts = messages.filter((m) => m.role === 'assistant').map((m) => m.text);
    expect(assistantTexts).toEqual(['Let me check that. ', 'Final summary of the answer.']);
  });

  it('handles multiple tool calls — answer is the trailing block after the last tool', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'First I read. ' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'u1', input: {} },
      { type: 'tool_result', toolUseId: 'u1', summary: 'a', isError: false },
      { type: 'text_delta', text: 'Now I grep. ' },
      { type: 'tool_use', toolName: 'Grep', toolUseId: 'u2', input: {} },
      { type: 'tool_result', toolUseId: 'u2', summary: 'b', isError: false },
      { type: 'text_delta', text: 'Done — here is the conclusion.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const result = await runAgentTurn(deps, makeInput());
    expect(result.answer).toBe('Done — here is the conclusion.');
  });
});

describe('runAgentTurn — ask context posture (0.1.79)', () => {
  it('forces planMode=true even when the thread flag is false, and excludes c4s/transagent tools', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'read-only answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as unknown as { contextType: string; planMode: boolean }).contextType = 'pages_reader';
    (input.thread as unknown as { contextType: string; planMode: boolean }).planMode = false;

    const result = await runAgentTurn(deps, input);

    // Builtin posture: read-only regardless of the stored plan_mode flag.
    expect(hoisted.lastExecute?.planMode).toBe(true);
    // Recursion guards: a consulted peer cannot consult/delegate.
    const mcpKeys = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
    expect(mcpKeys).not.toContain('c4s-tools');
    expect(mcpKeys).not.toContain('transagent-tools');
    // plan-tools stay available — a peer can still leave a plan behind.
    expect(mcpKeys).toContain('plan-tools');
    // The turn's messages are returned for output:'full' callers.
    expect(Array.isArray(result.messages)).toBe(true);
  });
});

/**
 * 2.1.128 (M46 `tr4ndisp`, `20ik4oi7`; M05 `tpyeltwu`) — a banka founded by the
 * REAL dispatcher, its turn run by the REAL `runAgentTurn`.
 *
 * The dispatcher only founds the row (`plan_mode` from the call, default `false`,
 * never the parent's) and hands the thread to the shared turn; the group policy
 * — `keepToolGroups` from the row, the `planMode` preset on its own — comes from
 * the one builder every turn uses. So a banka's turn must hand the adapter
 * exactly what a hand-founded thread with the same row and flag gets.
 */
describe('runTransagent banka — plan mode through the shared turn policy (2.1.128)', () => {
  let db: Database.Database;
  let chat: ChatService;
  /** What the dispatcher handed the turn, in call order. */
  let turnInputs: AgentTurnInput[];

  const planModeOf = (threadId: string): number =>
    (db.prepare(`SELECT plan_mode FROM chat_thread WHERE id = ?`).get(threadId) as { plan_mode: number }).plan_mode;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
    turnInputs = [];
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    // Direct FS access allowed: the chat and patch rows then keep `file-write`
    // and `shell`, so only the plan preset can take them away.
    hoisted.agent = { disableDirectFilesystemAccess: false };
  });

  afterEach(() => db.close());

  /** Spawns one banka through the dispatcher and runs its turn on the rig's adapter. */
  const spawn = async (opts: {
    parentPlanMode: boolean;
    contextType: 'chat' | 'patch';
    planMode?: boolean;
  }) => {
    const parent = chat.createThread('parent', { contextType: 'chat', planMode: opts.parentPlanMode });
    const { deps: turnDeps } = makeDeps();
    const dispatcher = new TransagentDispatcher(
      {
        chatService: chat,
        briefService: {},
        patchService: { getPatch: async () => ({}) },
        activeAdapters: new Map(),
        // `AgentTurnDeps.pendingInputs` — the dispatcher walks it after the banka's turn.
        pendingInputs: new Map(),
      } as unknown as AgentTurnDeps,
      {
        model: 'claude-opus-5' as never,
        architectureConfig: {},
        takeToolUseId: async () => 'tu_1',
        // The caller's turn mode, as agent-turn.ts hands it: a plan-mode parent
        // is a plan-mode caller (M46 `iab5mauq`).
        callerPlanMode: opts.parentPlanMode,
        runTurn: (_deps: AgentTurnDeps, input: AgentTurnInput) => {
          turnInputs.push(input);
          return runAgentTurn(turnDeps, input);
        },
      },
    );
    const { threadId } = await dispatcher.run({
      callerThreadId: parent.id,
      contextType: opts.contextType,
      message: 'go',
      ...(opts.planMode !== undefined ? { planMode: opts.planMode } : {}),
      ...(opts.contextType === 'patch' ? { payload: { patchPath: 'patches/p.md' } } : {}),
    });
    const exec = hoisted.lastExecute as Record<string, unknown>;
    return { parentId: parent.id, threadId, exec, prompt: String(exec.systemPrompt) };
  };

  /** The group policy a hand-founded top-level thread of the same row and flag gets. */
  const policyOfHandFounded = async (contextType: 'chat' | 'patch', planMode: boolean) => {
    const { deps } = makeDeps();
    const input = makeInput();
    Object.assign(input.thread as object, {
      contextType,
      planMode,
      ...(contextType === 'patch' ? { patchPath: 'patches/p.md' } : {}),
    });
    await runAgentTurn(deps, input);
    return policyOf(hoisted.lastExecute as Record<string, unknown>);
  };

  const policyOf = (exec: Record<string, unknown>) => ({
    keepToolGroups: [...(exec.keepToolGroups as string[])].sort(),
    planMode: exec.planMode,
    subagentsExclusive: exec.subagentsExclusive,
  });

  it('[ac:ac-runtransagent-z-project-i-planmode-tr] runTransagent({ planMode: true }) founds the delegated thread with chat_thread.plan_mode = 1, and the turn gets that thread', async () => {
    const { threadId } = await spawn({ parentPlanMode: false, contextType: 'chat', planMode: true });

    expect(planModeOf(threadId)).toBe(1);
    expect(turnInputs).toHaveLength(1);
    expect(turnInputs[0]!.thread.id).toBe(threadId);
    expect(turnInputs[0]!.thread.planMode).toBe(true);
  });

  it('[ac:ac-tura-banki-zalozonej-przez-runtransag] the turn of a banka founded with planMode: true hands the adapter the planMode preset — the same policy as a hand-founded thread', async () => {
    const { exec } = await spawn({ parentPlanMode: false, contextType: 'chat', planMode: true });

    expect(exec.planMode).toBe(true);
    expect(exec).not.toHaveProperty('disallowedToolGroups');
    // The preset travels on its own: the keep-list is the row's, untouched by it…
    expect(exec.keepToolGroups as string[]).toEqual(expect.arrayContaining(['file-write', 'shell']));
    // …and still takes file-write and shell away in the turn.
    expect(turnDeniedGroups(exec)).toEqual(expect.arrayContaining(['file-write', 'shell']));
    // No branch of the dispatcher's own: the turn input carries no policy field,
    // and the policy equals the one the shared builder gives a hand-founded thread.
    for (const key of ['keepToolGroups', 'disallowedToolGroups', 'planMode', 'subagentsExclusive']) {
      expect(turnInputs[0], key).not.toHaveProperty(key);
    }
    const banka = policyOf(exec);
    expect(banka).toEqual(await policyOfHandFounded('chat', true));
  });

  it('[ac:ac-prompt-systemowy-tury-banki-zalozonej] the system prompt of the turn of a banka founded with planMode: true has the plan-mode section', async () => {
    const on = await spawn({ parentPlanMode: false, contextType: 'chat', planMode: true });
    expect(on.prompt).toContain('<claude4spec_plan_mode>');

    // The section follows the banka's own flag: a banka founded without
    // planMode by a caller outside plan mode has none.
    const off = await spawn({ parentPlanMode: false, contextType: 'chat' });
    expect(off.prompt).not.toContain('<claude4spec_plan_mode>');
  });

  it('[ac:ac-pominiety-planmode-w-wywolaniu-runtra] the turn of a patch banka founded without planMode by a caller outside plan mode runs without the planMode preset and keeps file-write', async () => {
    const { parentId, threadId, exec, prompt } = await spawn({ parentPlanMode: false, contextType: 'patch' });

    expect(planModeOf(parentId)).toBe(0);
    expect(planModeOf(threadId)).toBe(0);
    expect(exec.planMode).toBe(false);
    expect(exec).not.toHaveProperty('disallowedToolGroups');
    // The patch row keeps file-read and file-write (it edits the spec), and with
    // no preset nothing takes the write away; an inherited planMode would
    // (M46 `iab5mauq`). 2.2.41 (M23 `jbcb06l2`): the row no longer keeps
    // `shell` — a delegated patch child has no shell.
    expect(exec.keepToolGroups as string[]).toEqual(expect.arrayContaining(['file-write']));
    expect(exec.keepToolGroups as string[]).not.toContain('shell');
    expect(turnDeniedGroups(exec)).not.toContain('file-write');
    expect(prompt).not.toContain('<claude4spec_plan_mode>');
    expect(policyOf(exec)).toEqual(await policyOfHandFounded('patch', false));
  });
});

/**
 * 0.2.65 — the task family is opted into EXPLICITLY, and the test that matters
 * is the second one: the posture where the opt-in used to vanish.
 *
 * The library sets `options.tools` only when at least one group is denied, so a
 * project with direct FS access allowed denies nothing and — past SDK 0.3.233,
 * where these tools are off by default — would silently lose them. Asserting the
 * field only under the default posture would have passed against that bug.
 */
describe('runAgentTurn — task-tool opt-in (0.2.65)', () => {
  const settle = () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
  };
  const TASK_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList'];

  for (const disableDirectFilesystemAccess of [true, false]) {
    it(`names the whole task family with disableDirectFilesystemAccess=${disableDirectFilesystemAccess}`, async () => {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess };
      const { deps } = makeDeps();

      await runAgentTurn(deps, makeInput());

      // 2.2.41 (M05 `ucq47pqq`): beside the task family only the chat row's
      // restorations, whatever the flag.
      expect((hoisted.lastExecute?.autoApproveTools as string[]).filter((t) => !t.startsWith('mcp__'))).toEqual([
        ...TASK_TOOLS,
        ...rowRestoredTools(CONTEXT_TYPE_REGISTRY.chat),
      ]);
    });
  }

  /**
   * Pinned to the LIBRARY's constant, not to the five literals above. Spelling
   * them out here and in the source would let an upstream rename pass both — the
   * test would keep asserting the old names against a field the adapter no longer
   * recognizes, which is the exact failure mode this opt-in exists to prevent.
   */
  it('takes the family from the library rather than a local literal', async () => {
    settle();
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect((hoisted.lastExecute?.autoApproveTools as string[]).filter((t) => !t.startsWith('mcp__'))).toEqual([
      ...CLAUDE_CODE_TASK_TRACKING_TOOLS,
      ...rowRestoredTools(CONTEXT_TYPE_REGISTRY.chat),
    ]);
    // And the constant is what we think it is — a rename upstream fails HERE,
    // with a message naming the tools, rather than silently at runtime.
    expect(CLAUDE_CODE_TASK_TRACKING_TOOLS).toEqual(TASK_TOOLS);
  });
});

/**
 * 2.2.41 (M05 `ucq47pqq`, `bm9htlri`, `lr7b5blv`) — the turn's `autoApproveTools`
 * (task-tracking core + `mcp__<server>` of every mounted server + the row's
 * restorations), the path-aware pre-dispatch probe, and what a chat turn with
 * unlocked file access holds under the soft scope.
 */
describe('runAgentTurn — autoApproveTools, the scoped probe and unlocked file access (2.2.41)', () => {
  type ProbeOpts = NonNullable<Parameters<typeof import('@inharness-ai/agent-adapters').probeToolGating>[2]>;

  const runOf = async (
    contextType: 'chat' | 'patch',
    opts: { flag: boolean; planMode?: boolean },
  ): Promise<{ exec: Record<string, unknown>; emitted: Array<Record<string, unknown>> }> => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    hoisted.executes = [];
    hoisted.agent = { ...hoisted.agent, disableDirectFilesystemAccess: opts.flag };
    const { deps } = makeDeps(typeOf(contextType));
    const emitted: Array<Record<string, unknown>> = [];
    const input = { ...makeInput(), onEvent: (e: unknown) => emitted.push(e as Record<string, unknown>) };
    const t = input.thread as unknown as { contextType: string; patchPath: string | null; planMode: boolean };
    t.contextType = contextType;
    t.planMode = opts.planMode ?? false;
    if (contextType === 'patch') t.patchPath = 'p.md';
    await runAgentTurn(deps, input);
    return { exec: hoisted.lastExecute!, emitted };
  };

  const mountedOf = (exec: Record<string, unknown>): string[] =>
    Object.keys((exec.mcpServers ?? {}) as Record<string, unknown>).map((s) => `mcp__${s}`);

  it('[ac:ac-wywolanie-adapter-execute-dla-tury-gl-2] adapter.execute of a main-agent turn carries in autoApproveTools exactly the task-tracking core, the turn\'s MCP server prefixes and the row\'s restorations', async () => {
    // chat: restores `Bash` — in every turn of the thread, whatever the flag or plan mode.
    expect(rowRestoredTools(CONTEXT_TYPE_REGISTRY.chat)).toEqual(['Bash']);
    for (const flag of [false, true]) {
      for (const planMode of [false, true]) {
        const { exec } = await runOf('chat', { flag, planMode });
        const label = `chat flag=${flag} plan=${planMode}`;
        expect([...(exec.autoApproveTools as string[])].sort(), label).toEqual(
          [...CLAUDE_CODE_TASK_TRACKING_TOOLS, ...mountedOf(exec), 'Bash'].sort(),
        );
      }
    }
    // patch: no restoration — the core and the mounted servers only.
    expect(rowRestoredTools(CONTEXT_TYPE_REGISTRY.patch)).toEqual([]);
    const { exec } = await runOf('patch', { flag: false });
    const approved = exec.autoApproveTools as string[];
    expect([...approved].sort()).toEqual([...CLAUDE_CODE_TASK_TRACKING_TOOLS, ...mountedOf(exec)].sort());
    expect(approved).not.toContain('Bash');
  });

  it('[ac:ac-wywolanie-adapter-execute-dla-tury-gl] (deprecated in 2.2.41) adapter.execute of a main-agent turn DOES pass autoApproveTools', async () => {
    for (const contextType of ['chat', 'patch'] as const) {
      const { exec } = await runOf(contextType, { flag: false });
      expect(exec, contextType).toHaveProperty('autoApproveTools');
      expect((exec.autoApproveTools as string[]).length, contextType).toBeGreaterThan(0);
    }
  });

  it('[ac:ac-tura-chat-przy-odblokowanym-dostepie] a chat turn with unlocked file access starts without AdapterToolPolicyError', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const realProbe = probe.probeToolGating;
    const reports: Array<ReturnType<typeof realProbe>> = [];
    const spy = vi.spyOn(probe, 'probeToolGating').mockImplementation((arch, groups, opts) => {
      const r = realProbe(arch, groups, opts);
      reports.push(r);
      return r;
    });
    try {
      const { exec, emitted } = await runOf('chat', { flag: false });
      // The real probe, asked with the soft scope and the restorations, refuses nothing…
      expect(reports.length).toBeGreaterThan(0);
      expect(reports.at(-1)!.filter((r) => !r.enforceable)).toEqual([]);
      // …so the turn is dispatched and ends without a refusal.
      expect(hoisted.executes).toHaveLength(1);
      expect(exec.keepToolGroups as string[]).toContain('shell');
      expect(emitted.filter((e) => e.type === 'error')).toEqual([]);
      expect(emitted.some((e) => e.type === 'result')).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('[section:bm9htlri] the pre-dispatch probe receives pathScope soft, the turn\'s path fields and the same autoApproveTools adapter.execute gets', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const realProbe = probe.probeToolGating;
    const seen: ProbeOpts[] = [];
    const spy = vi.spyOn(probe, 'probeToolGating').mockImplementation((arch, groups, opts) => {
      if (opts) seen.push(opts);
      return realProbe(arch, groups, opts);
    });
    try {
      for (const contextType of ['chat', 'patch'] as const) {
        seen.length = 0;
        const { exec } = await runOf(contextType, { flag: false });
        const opts = seen.at(-1)!;
        expect(opts.pathScope, contextType).toBe('soft');
        // The deny-list is never empty (the artifact dirs); the allow-list is when nothing is configured.
        expect(exec.disallowedPaths as string[], contextType).not.toHaveLength(0);
        expect([...(opts.pathFields ?? [])], contextType).toEqual(
          (['allowedPaths', 'disallowedPaths'] as const).filter((f) => (exec[f] as string[]).length > 0),
        );
        expect([...(opts.autoApproveTools ?? [])], contextType).toEqual(exec.autoApproveTools);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses the turn as TOOL_POLICY_REFUSED when the probe throws AdapterToolPolicyError — exactly one error, then done', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const spy = vi.spyOn(probe, 'probeToolGating').mockImplementation(() => {
      throw new AdapterToolPolicyError('claude-code', { unenforceable: ['shell'], unknownGroups: [], enforceable: [] });
    });
    try {
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      hoisted.executes = [];
      const seen: Array<Record<string, unknown>> = [];
      await expect(
        runAgentTurn(makeDeps().deps, { ...makeInput(), onEvent: (e) => seen.push(e as never) }),
      ).rejects.toMatchObject({ code: 'TOOL_POLICY_REFUSED' });
      expect(hoisted.executes).toHaveLength(0);
      expect(seen.map((e) => e.type).filter((t) => t !== 'connected')).toEqual(['error', 'done']);
    } finally {
      spy.mockRestore();
    }
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow-3] with file access unlocked, WebFetch in a chat turn gets no permission refusal', async () => {
    const { exec } = await runOf('chat', { flag: false });
    // `web` is kept, so WebFetch is in the turn's catalog — the library admits
    // the web tools by name under the soft scope; no group removes it…
    expect(exec.keepToolGroups as string[]).toContain('web');
    expect(turnDeniedGroups(exec)).not.toContain('web');
    expect(mainTurnCatalog(exec)).toContain('WebFetch');
    // …and the path rules (the only deny rules the scope makes) are paths, never a tool name.
    for (const p of exec.disallowedPaths as string[]) expect(path.isAbsolute(p)).toBe(true);
  });

  it('[ac:ac-gdy-co-najmniej-jedna-z-list-path-sco] (deprecated in 2.2.41) with a non-empty path list under the soft gate, the turn does NOT strip pre-approval from its restored Bash nor take WebFetch/WebSearch away', async () => {
    const { exec } = await runOf('chat', { flag: false });
    expect(exec.disallowedPaths as string[]).not.toHaveLength(0);
    expect((exec.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    // The restored `Bash` keeps its auto-approval: the host strips nothing.
    expect(exec.autoApproveTools as string[]).toContain('Bash');
    // The web tools stay in the catalog of a row that keeps `web`.
    expect(mainTurnCatalog(exec)).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']));
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow-5] with file access unlocked, a built-in Read of a deny-listed directory inside cwd is refused', async () => {
    const { exec } = await runOf('chat', { flag: false });
    const cwd = path.resolve(process.cwd());
    const denied = exec.disallowedPaths as string[];
    // `file-read` is kept, so Read is in the catalog and reaches the path rules…
    expect(exec.keepToolGroups as string[]).toContain('file-read');
    expect(mainTurnCatalog(exec)).toContain('Read');
    // …and a directory of the deny-list that lies inside cwd is denied there,
    // absolute, so the library turns it into a Read deny rule.
    const plans = path.resolve(cwd, '.claude4spec/plans');
    expect(plans.startsWith(`${cwd}${path.sep}`)).toBe(true);
    expect(denied).toContain(plans);
    expect((exec.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow-6] with file access unlocked, Write in cwd outside the deny-list (and in agent.allowedPaths, also spelled after realpath) gets no permission refusal', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-allowed-'));
    try {
      hoisted.agent = { allowedPaths: [outside] };
      const { exec } = await runOf('chat', { flag: false });
      expect(exec.keepToolGroups as string[]).toContain('file-write');
      expect(mainTurnCatalog(exec)).toEqual(expect.arrayContaining(['Write', 'Edit']));
      const denied = exec.disallowedPaths as string[];
      const covers = (dir: string, target: string) => target === dir || target.startsWith(`${dir}${path.sep}`);
      const real = (p: string) => {
        try {
          return fs.realpathSync.native(p);
        } catch {
          return p;
        }
      };
      const isDenied = (target: string) => denied.some((d) => covers(d, target) || covers(real(d), target));
      const cwd = path.resolve(process.cwd());
      // A file in cwd outside the deny-list, in both spellings: no deny rule covers it.
      for (const target of [path.join(cwd, 'notes.md'), path.join(fs.realpathSync.native(cwd), 'notes.md')]) {
        expect(isDenied(target), target).toBe(false);
      }
      // agent.allowedPaths reaches the adapter's allow-list, and neither spelling is denied.
      expect((exec.allowedPaths as string[]).some((p) => p === outside || p === fs.realpathSync.native(outside))).toBe(true);
      for (const target of [path.join(outside, 'x.md'), path.join(fs.realpathSync.native(outside), 'x.md')]) {
        expect(isDenied(target), target).toBe(false);
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.128 (M05 `tpyeltwu`) — the group policy handed to `adapter.execute`.
 *
 * The turn sends `keepToolGroups` (the row's kept groups minus what the project
 * setting takes), the `planMode` preset on its own and `subagentsExclusive` —
 * never `disallowedToolGroups`. Plan mode never enters the keep-list.
 */
describe('runAgentTurn — group policy (keepToolGroups, planMode, subagentsExclusive)', () => {
  const settle = () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
  };

  it('[ac:ac-kazda-tura-agenta-przekazuje-adaptero-2] every agent turn hands the adapter keepToolGroups — and never disallowedToolGroups', async () => {
    for (const [ct, flag, planMode] of [
      ['chat', true, false],
      ['chat', false, false],
      ['chat', false, true],
      ['codebase_chat', false, false],
      ['patch', true, true],
      ['pages_reader', true, false],
    ] as const) {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      const { deps } = makeDeps(typeOf(ct));
      const input = makeInput();
      const t = input.thread as unknown as { contextType: string; briefPath: string | null; patchPath: string | null; planMode: boolean };
      t.contextType = ct;
      t.planMode = planMode;
      if (ct === 'codebase_chat') t.briefPath = 'b.md';
      if (ct === 'patch') t.patchPath = 'p.md';

      await runAgentTurn(deps, input);

      const label = `${ct} flag=${flag} plan=${planMode}`;
      expect(Array.isArray(hoisted.lastExecute?.keepToolGroups), label).toBe(true);
      expect(hoisted.lastExecute, label).not.toHaveProperty('disallowedToolGroups');
      expect(typeof hoisted.lastExecute?.subagentsExclusive, label).toBe('boolean');
    }
  });

  it('keeps no file-read, file-write or shell by default', async () => {
    settle();
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const keep = hoisted.lastExecute?.keepToolGroups as string[];
    for (const g of ['file-read', 'file-write', 'shell']) expect(keep).not.toContain(g);
    expect([...turnDeniedGroups(hoisted.lastExecute)].sort()).toEqual(
      ['file-read', 'file-write', 'shell', ...NEVER_KEPT_GROUPS].sort(),
    );
  });

  it('takes away only the groups no row keeps when the project allows direct FS access', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect([...(hoisted.lastExecute?.keepToolGroups as string[])].sort()).toEqual([...KEEPABLE_GROUPS].sort());
    expect([...turnDeniedGroups(hoisted.lastExecute)].sort()).toEqual([...NEVER_KEPT_GROUPS].sort());
  });

  /**
   * Plan mode travels as the preset alone: flipping it changes `planMode` and
   * leaves `keepToolGroups` exactly as it was — under either flag value.
   */
  it('[ac:ac-efektywne-disallowedtoolgroups-tury-t] toggling plan mode does not change the turn\'s keepToolGroups — plan mode reaches the adapter only as the planMode preset', async () => {
    for (const flag of [false, true]) {
      const keepFor = async (planMode: boolean) => {
        settle();
        hoisted.agent = { disableDirectFilesystemAccess: flag };
        const { deps } = makeDeps();
        const input = makeInput();
        (input.thread as { planMode: boolean }).planMode = planMode;
        await runAgentTurn(deps, input);
        expect(hoisted.lastExecute?.planMode, `flag=${flag}`).toBe(planMode);
        expect(hoisted.lastExecute, `flag=${flag}`).not.toHaveProperty('disallowedToolGroups');
        return [...(hoisted.lastExecute?.keepToolGroups as string[])].sort();
      };
      const off = await keepFor(false);
      const on = await keepFor(true);
      expect(on, `flag=${flag}`).toEqual(off);
    }
  });

  /**
   * The preset is never weakened by the keep-list: with the flag OFF the chat row
   * keeps `file-write` and `shell`, and plan mode still takes them away.
   */
  it('plan mode still takes file-write and shell when the flag is off and the row keeps them', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { planMode: boolean }).planMode = true;

    await runAgentTurn(deps, input);

    expect(hoisted.lastExecute?.keepToolGroups as string[]).toEqual(expect.arrayContaining(['file-write', 'shell']));
    expect([...turnDeniedGroups(hoisted.lastExecute)].sort()).toEqual(['file-write', 'shell', ...NEVER_KEPT_GROUPS].sort());
  });

  it('[ac:ac-tura-watku-ktorego-wiersz-wartosci-wn] a turn of a thread whose row brings a subagent hands the adapter subagentsExclusive: true', async () => {
    for (const [ct, opts] of [
      ['chat', {}],
      ['pages_reader', {}],
      ['patch', { patchPath: 'p.md' }],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      expect(CONTEXT_TYPE_REGISTRY[ct].subagent, ct).not.toBeNull();
      for (const flag of [true, false]) {
        settle();
        hoisted.agent = { disableDirectFilesystemAccess: flag };
        const { deps } = makeDeps(typeOf(ct));
        const input = makeInput();
        Object.assign(input.thread as object, { contextType: ct, ...opts });
        await runAgentTurn(deps, input);
        expect(hoisted.lastExecute?.subagentsExclusive, `${ct} flag=${flag}`).toBe(true);
        // …and the row's own definition rides the same call.
        const names = ((hoisted.lastExecute?.subagents ?? []) as { name: string }[]).map((s) => s.name);
        expect(names, `${ct} flag=${flag}`).toContain(CONTEXT_TYPE_REGISTRY[ct].subagent);
      }
    }
  });

  /** A row without a subagent: `subagentsExclusive` stays `false`. */
  it('hands the adapter subagentsExclusive: false for a row that brings no subagent', async () => {
    const row = CONTEXT_TYPE_REGISTRY.chat as { subagent: string | null };
    const declared = row.subagent;
    row.subagent = null;
    try {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps } = makeDeps();
      await runAgentTurn(deps, makeInput());
      expect(hoisted.lastExecute?.subagentsExclusive).toBe(false);
      expect(hoisted.lastExecute).not.toHaveProperty('disallowedToolGroups');
    } finally {
      row.subagent = declared;
    }
  });

  /**
   * 0.2.87 (M44): a brief thread holds no built-ins whatever the project flag says —
   * its content arrives through `get_brief`, so there is no path-traversal surface.
   */
  it('[ac:ac-grupa-z-grupy-wbudowane-wiersza-jest] a group in the row\'s Grupy wbudowane is denied also with the project setting unchecked — codebase_chat denies the file, shell and web groups', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps('codebase');
    const input = makeInput();
    (input.thread as unknown as { contextType: string; briefPath: string }).contextType = 'codebase_chat';
    (input.thread as unknown as { contextType: string; briefPath: string }).briefPath = 'b.md';

    await runAgentTurn(deps, input);

    expect(hoisted.lastExecute?.keepToolGroups).toEqual(['delegation']);
    expect([...turnDeniedGroups(hoisted.lastExecute)].sort()).toEqual([...BRIEF_DENIED_GROUPS].sort());
    // Plan mode still follows the thread flag — the built-in axis is separate.
    expect(hoisted.lastExecute?.planMode).toBe(false);
  });

  /**
   * 2.1.88 (M46 `tr4ndisp`) — a banka's turn runs the same builder: its
   * policy is the row's kept groups minus the project's groups, with the banka's
   * plan-mode preset on top. The dispatcher has no branch of its own and
   * cannot weaken the posture.
   */
  it('[section:tr4ndisp] a banka turn denies the project groups ∪ its row\'s built-in groups ∪ its plan-mode preset', async () => {
    const banka = (ct: 'chat' | 'codebase_chat', planMode: boolean) => {
      const input = makeInput();
      const t = input.thread as unknown as {
        id: string;
        contextType: string;
        briefPath: string | null;
        planMode: boolean;
        parentThreadId: string | null;
      };
      t.id = `child-${ct}`;
      t.contextType = ct;
      t.planMode = planMode;
      t.parentThreadId = 'parent-1';
      if (ct === 'codebase_chat') t.briefPath = 'b.md';
      return input;
    };
    const groupsOf = async (flag: boolean, input: AgentTurnInput) => {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      const { deps } = makeDeps(typeOf((input.thread as unknown as { contextType: string }).contextType));
      await runAgentTurn(deps, input);
      return [...turnDeniedGroups(hoisted.lastExecute)].sort();
    };

    // Plan preset alone (flag off, the chat row keeps every keepable group).
    expect(await groupsOf(false, banka('chat', true))).toEqual(['file-write', 'shell', ...NEVER_KEPT_GROUPS].sort());
    // Project groups alone.
    expect(await groupsOf(true, banka('chat', false))).toEqual(['file-read', 'file-write', 'shell', ...NEVER_KEPT_GROUPS].sort());
    // Project ∪ plan preset — a set, no duplicates.
    expect(await groupsOf(true, banka('chat', true))).toEqual(['file-read', 'file-write', 'shell', ...NEVER_KEPT_GROUPS].sort());
    // The row's `Grupy wbudowane` (codebase_chat: keeps only delegation) with the flag off.
    expect(await groupsOf(false, banka('codebase_chat', false))).toEqual([...BRIEF_DENIED_GROUPS].sort());
  });

  it('[ac:ac-grupa-narzedzi-wbudowanych-odebrana-u] a built-in group denied by the project setting is denied in every value of the registry', async () => {
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: true };
      const { deps } = makeDeps(typeOf(ct));
      const input = makeInput();
      const t = input.thread as unknown as { contextType: string; briefPath: string | null; patchPath: string | null };
      t.contextType = ct;
      if (ct === 'codebase_chat') t.briefPath = 'b.md';
      if (ct === 'patch') t.patchPath = 'p.md';
      await runAgentTurn(deps, input);
      expect(turnDeniedGroups(hoisted.lastExecute), ct).toEqual(
        expect.arrayContaining(['file-read', 'file-write', 'shell']),
      );
    }
  });

  it('[ac:ac-przy-odznaczonej-fladze-agent-disable] with the flag unchecked and outside plan mode, the main agent of a value keeping every keepable group has the full toolset', async () => {
    for (const ct of ['chat'] as const) {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps } = makeDeps();
      const input = makeInput();
      const t = input.thread as unknown as { contextType: string; patchPath: string | null; planMode: boolean };
      t.contextType = ct;
      t.planMode = false;
      await runAgentTurn(deps, input);
      expect([...turnDeniedGroups(hoisted.lastExecute)].sort(), ct).toEqual([...NEVER_KEPT_GROUPS].sort());
    }
  });

  /**
   * 0.2.87 (M44): background-task policy comes from the registry row, not an
   * inline `contextType === 'pages_reader'`. With FS access allowed the shell is not denied
   * by the project setting, so the row decides. 2.2.41 (M23 `jbcb06l2`): the `patch` row no
   * longer keeps `shell`, so its turn has no shell and no background shell either.
   */
  for (const [contextType, disallowed] of [
    ['chat', false],
    ['patch', true],
    ['pages_reader', true],
  ] as const) {
    it(`background tasks for ${contextType}: ${disallowed ? 'disabled' : 'allowed'} by the registry row`, async () => {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps } = makeDeps();
      const input = makeInput();
      (input.thread as unknown as { contextType: string; patchPath: string }).contextType = contextType;
      (input.thread as unknown as { contextType: string; patchPath: string }).patchPath = 'p.md';

      await runAgentTurn(deps, input);

      const arch = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
      expect(arch.claude_disallowBackgroundBash === true).toBe(disallowed);
    });
  }

  /**
   * 2.2.18 (M05 `057mv7pz`, M44 `haoz3kd0`): a consultation turn is NOT a case
   * beyond the row. The value with `Wejście: konsultacja` has `Zadania w tle:
   * wyłączone` in its own row (a start-up invariant, M44 `8rnqx0vu`), and that
   * row is what switches them off. To show that the origin alone no longer
   * decides, the second test makes the row one that ALLOWS them — `Zadania w
   * tle: dozwolone` and the default row's posture — for its duration.
   */
  it('[ac:ac-tura-peera-nie-moze-powolac-zadania-w] a consultation turn cannot start a background task: the value with `Wejście: konsultacja` has them disabled in its row', async () => {
    for (const value of CONTEXT_TYPE_ROWS.filter((r) => r.entry.includes('consultation')).map((r) => r.value)) {
      expect(CONTEXT_TYPE_REGISTRY[value].backgroundTasks, value).toBe('disabled');
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps } = makeDeps(typeOf(value));
      (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () => true;
      const input = makeInput();
      (input.thread as unknown as { contextType: string }).contextType = value;
      await runAgentTurn(deps, input);
      const arch = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
      expect(arch.claude_disallowBackgroundBash, value).toBe(true);
    }
  });

  describe('background tasks follow the row, not the thread\'s origin (2.2.18)', () => {
    const consultationValue = consultationContextType()!;
    const row = CONTEXT_TYPE_REGISTRY[consultationValue] as { backgroundTasks: string; posture: unknown; builtinGroups: unknown };
    let declared: { backgroundTasks: string; posture: unknown; builtinGroups: unknown };
    beforeEach(() => {
      declared = { backgroundTasks: row.backgroundTasks, posture: row.posture, builtinGroups: row.builtinGroups };
      row.backgroundTasks = 'allowed';
      row.posture = CONTEXT_TYPE_REGISTRY.chat.posture;
      // 2.2.41 (M02 `6exnmup9`): the consultation row no longer keeps `shell`, and a
      // turn without a shell has no background shell; the allowing row keeps the
      // default row's groups, so only the origin is left to test.
      row.builtinGroups = CONTEXT_TYPE_REGISTRY.chat.builtinGroups;
    });
    afterEach(() => {
      Object.assign(row, declared);
    });

    const turn = async (contextType: string, consultation: boolean) => {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps } = makeDeps();
      (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () =>
        consultation;
      const input = makeInput();
      (input.thread as unknown as { contextType: string }).contextType = contextType;
      await runAgentTurn(deps, input);
      return hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    };

    it('[ac:ac-watek-wartosci-z-wejscie-konsultacja] a thread of the `Wejście: konsultacja` value founded without `entry` is not a consultation thread: its turn may start a background task when the row allows it', async () => {
      const arch = await turn(consultationValue, false);
      expect(arch.claude_disallowBackgroundBash).toBeUndefined();
      // 2.2.18: the origin is no switch of its own — a row that allowed them would
      // allow them in a consultation thread too; the start-up check forbids such a row.
      expect((await turn(consultationValue, true)).claude_disallowBackgroundBash).toBeUndefined();
    });
  });

  /**
   * The snapshot records the FIELD, never the group policy the adapter gets —
   * the resume guard compares the flag and leaves plan mode a per-turn switch.
   */
  it('snapshots the config field rather than the group policy', async () => {
    settle();
    const { deps, snapshots } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const snapshot = snapshots.at(-1) as Record<string, unknown>;
    expect(snapshot.disableDirectFilesystemAccess).toBe(true);
    expect(snapshot).not.toHaveProperty('keepToolGroups');
    expect(snapshot).not.toHaveProperty('subagentsExclusive');
    expect(snapshot).not.toHaveProperty('disallowedToolGroups');
    expect(snapshot).not.toHaveProperty('planMode');
  });

  /**
   * 2.1.128 (M05 `tpyeltwu`): plan mode is the one field that changes between a
   * thread's turns, so the turn-1 snapshot must not pin it — under either value.
   */
  it('[ac:ac-snapshot-konfiguracji-pierwszej-tury] the turn-1 config snapshot of a thread does not contain planMode', async () => {
    for (const planMode of [false, true]) {
      settle();
      hoisted.agent = { disableDirectFilesystemAccess: false };
      const { deps, snapshots } = makeDeps();
      const input = makeInput();
      (input.thread as { planMode: boolean }).planMode = planMode;

      await runAgentTurn(deps, input);

      // The turn itself handed the preset to the adapter…
      expect(hoisted.lastExecute?.planMode, `plan=${planMode}`).toBe(planMode);
      // …and the snapshot it recorded with the session does not carry it.
      expect(snapshots, `plan=${planMode}`).toHaveLength(1);
      const snapshot = snapshots[0] as Record<string, unknown>;
      expect(snapshot, `plan=${planMode}`).not.toHaveProperty('planMode');
      expect(snapshot.architectureConfig as Record<string, unknown>, `plan=${planMode}`).not.toHaveProperty('planMode');
      expect(JSON.stringify(snapshot), `plan=${planMode}`).not.toContain('planMode');
    }
  });

  /**
   * 2.1.128 (M05 `z9g82hug`, `tpyeltwu`): the turn-1 snapshot of a thread leaves the
   * group policy out — no `keepToolGroups`, and no `disallowedToolGroups` either —
   * even when that first turn ran WITH groups taken away (plan mode on, the flag off).
   * The guard compares the project flag instead.
   */
  it('[ac:ac-plan-mode-pozostaje-przelaczalny-per-3] the turn-1 config snapshot of a thread does not contain keepToolGroups', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps, snapshots } = makeDeps();
    const input = makeInput();
    (input.thread as { planMode: boolean }).planMode = true;

    await runAgentTurn(deps, input);

    // The turn itself ran with a keep-list and groups taken away…
    expect(Array.isArray(hoisted.lastExecute?.keepToolGroups)).toBe(true);
    expect(turnDeniedGroups(hoisted.lastExecute)).toEqual(expect.arrayContaining([...PLAN_MODE_DENY_GROUPS]));
    // …and the one snapshot it recorded with the session carries none of the policy.
    expect(snapshots).toHaveLength(1);
    const snapshot = snapshots[0] as Record<string, unknown>;
    expect(snapshot).not.toHaveProperty('keepToolGroups');
    expect(snapshot.architectureConfig as Record<string, unknown>).not.toHaveProperty('keepToolGroups');
    expect(JSON.stringify(snapshot)).not.toContain('keepToolGroups');
    expect(snapshot).not.toHaveProperty('disallowedToolGroups');
    expect(snapshot.architectureConfig as Record<string, unknown>).not.toHaveProperty('disallowedToolGroups');
    expect(JSON.stringify(snapshot)).not.toContain('disallowedToolGroups');
  });
});

/**
 * 2.1.118 (M37) — where the native `Skill` tool is and is not in reach.
 *
 * The main turn's tool catalog is what the adapter derives from the
 * `adapter.execute` params: every group outside `keepToolGroups` ∪ the plan-mode preset when
 * `planMode` is set, turned into `options.tools` by `buildClaudeCodeToolPolicy`
 * (the adapter's own function; `undefined` = no `options.tools`, the SDK's full
 * catalog). 2.2.41 (M37 `dwz4slxh`): `Skill` belongs to the `skills` group, which no
 * row keeps, so it is absent from every turn's catalog — in plan mode and outside it,
 * with `shell` kept or removed.
 */
describe('runAgentTurn — the native Skill tool in the main turn and in a native subagent (M37)', () => {
  const settle = () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
  };

  async function runTurn(planMode: boolean, disableDirectFilesystemAccess: boolean): Promise<Record<string, unknown> | null> {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess };
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { planMode: boolean }).planMode = planMode;
    await runAgentTurn(deps, input);
    return hoisted.lastExecute;
  }

  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni] under the planMode preset the native Skill tool is absent from the main turn\'s tool catalog', async () => {
    // The preset carries `shell` (so no `Bash`); `Skill` is gone with the `skills`
    // group, which no row keeps.
    expect(PLAN_MODE_DENY_GROUPS).toContain('shell');
    for (const flag of [false, true]) {
      const exec = await runTurn(true, flag);
      expect(exec?.planMode, `flag=${flag}`).toBe(true);
      const catalog = mainTurnCatalog(exec);
      expect(catalog.length, `flag=${flag}`).toBeGreaterThan(0);
      expect(catalog, `flag=${flag}`).not.toContain('Skill');
      // Absent from the catalog, not merely discouraged: the catalog is an
      // explicit list (web stays, and reads too while the project allows them)
      // and only the removed families — the shell, and `Skill` with `skills` — are gone.
      expect(catalog, `flag=${flag}`).toContain('WebFetch');
      if (!flag) expect(catalog, `flag=${flag}`).toContain('Read');
      expect(catalog, `flag=${flag}`).not.toContain('Bash');
    }
  });

  /**
   * 2.2.41: `ac-pod-plan-mode-narzedzie-skill-jest-ni-2` (Skill present outside plan
   * mode) is deprecated. With the library's 0.21.0 catalog `Skill` is gone from the
   * main turn outside plan mode too — also in a chat turn that keeps `shell` (with
   * unlocked file access), where only the restored `Bash` returns.
   */
  it('[ac:ac-poza-trybem-planu-narzedzie-skill-jes] outside plan mode the native Skill tool is absent from the main turn\'s tool catalog', async () => {
    const exec = await runTurn(false, false);
    expect(exec?.planMode).toBe(false);
    expect(exec?.keepToolGroups as string[]).toContain('shell');
    expect(turnDeniedGroups(exec)).not.toContain('shell');
    expect(mainTurnCatalog(exec)).not.toContain('Skill');
  });

  /**
   * 2.1.128 (M37 `1qv5jepp`, M45 `hmz4m74c`): there is no road to `Skill` through a
   * subagent. The turn whose row brings a subagent runs with `subagentsExclusive`, so
   * the spawn tool takes only the turn's own definitions (no SDK type that could hold
   * `Skill`), and every definition — built-in or contributed, even one that lists it —
   * leaves the sanitizer without it. Holds in plan mode and outside it, with the
   * `shell` group kept and without it (the main turn has no `Skill` either way).
   */
  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-4] [section:jt5an1uu] no subagent spawned in a turn has the Skill tool, in plan mode or outside it', async () => {
    for (const planMode of [true, false]) {
      for (const flag of [false, true]) {
        settle();
        hoisted.agent = { disableDirectFilesystemAccess: flag };
        const { deps } = makeDeps();
        contributeSubagents(deps.pluginHost, [
          {
            name: 'skill-seeker',
            description: 'Wants the native Skill tool.',
            promptBody: 'Body.',
            tools: ['Skill', 'mcp__reference-tools__get_page'],
          },
        ]);
        const input = makeInput();
        (input.thread as { planMode: boolean }).planMode = planMode;
        await runAgentTurn(deps, input);
        const exec = hoisted.lastExecute;
        const label = `planMode=${planMode} flag=${flag}`;

        // Only the turn's own definitions can be spawned.
        expect(exec?.subagentsExclusive, label).toBe(true);
        const subs = exec?.subagents as { name: string; tools?: string[] }[];
        expect(subs.map((s) => s.name), label).toEqual(['spec-explore', 'skill-seeker']);
        for (const s of subs) {
          // Pinned toolsets: an omitted `tools` would inherit the run's residual list.
          expect(Array.isArray(s.tools), `${label} ${s.name}`).toBe(true);
          expect(s.tools, `${label} ${s.name}`).not.toContain('Skill');
        }
      }
    }
  });

  /**
   * 2.2.41 (M45 `w3ygu2or`, `ezbs54r0`): the chat row restores `Bash` for the MAIN turn,
   * so with file access unlocked and plan mode off the run surface holds it — and a
   * plugin subagent listing it still leaves the sanitizer without it, the turn starting
   * normally (a skipped entry, never a run error).
   */
  it('[ac:ac-subagent-pluginu-w-turze-chat-nie-ma] a plugin subagent in a chat turn has no Bash, though the main turn holds the restored Bash', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();
    contributeSubagents(deps.pluginHost, [
      {
        name: 'shell-seeker',
        description: 'Wants a shell.',
        promptBody: 'Body.',
        tools: ['Bash', 'mcp__reference-tools__get_page'],
      },
    ]);
    const emitted: Array<Record<string, unknown>> = [];
    const input = { ...makeInput(), onEvent: (e: unknown) => emitted.push(e as Record<string, unknown>) };
    (input.thread as { planMode: boolean }).planMode = false;
    await runAgentTurn(deps, input);
    const exec = hoisted.lastExecute;

    // The main turn holds the restored Bash…
    expect(mainTurnCatalog(exec)).toContain('Bash');
    // …the contributed definition does not, and the entry itself survives.
    const subs = exec?.subagents as { name: string; tools?: string[] }[];
    const seeker = subs.find((s) => s.name === 'shell-seeker');
    expect(seeker).toBeDefined();
    expect(Array.isArray(seeker!.tools)).toBe(true);
    expect(seeker!.tools).not.toContain('Bash');
    expect(emitted.filter((e) => e.type === 'error')).toEqual([]);
  });
});

/**
 * 2.1.128 (M45 `otdgxqdo`, `jlpkctbi`; `external/inharness-packages.md` `inhagents1`) —
 * the spawn tool in a turn whose row brings a subagent, and what the built-in
 * definitions do to the parent and take from the run.
 *
 * The refusal of an SDK built-in type (or of a call with no type) is the library's
 * `PreToolUse` hook under `subagentsExclusive: true`; that its refusal has the last
 * word is an assumption of the contract, not a measurement. What the host owns, and
 * what these cases pin, is (1) that such a turn runs exclusive with only its own
 * definitions, so the SDK type is not among them, and (2) that the refusal reaches
 * the turn as an ERROR tool result the model reads, while the turn goes on — no
 * abort, no failure, the final answer delivered.
 */
describe('runAgentTurn — exclusive spawn and the built-in subagents (M45)', () => {
  const SPAWN_TOOL = 'Agent';
  /** Every built-in some group of the adapter's catalog names. */
  const GROUPED_BUILTINS: ReadonlySet<string> = new Set(
    ALL_TOOL_GROUPS.flatMap((g) => buildClaudeCodeToolPolicy([g as ToolGroup])?.deny ?? []).filter(
      (t): t is string => typeof t === 'string',
    ),
  );
  /** The built-ins of the `delegation` group, as the adapter's catalog names them. */
  const DELEGATION_MEMBERS: string[] = (buildClaudeCodeToolPolicy(['delegation'])?.deny ?? []).filter(
    (t): t is string => typeof t === 'string',
  );

  /** Runs a chat turn in which the model calls the spawn tool with `input` and the hook refuses it. */
  async function refusedSpawn(input: Record<string, unknown>) {
    const refusal = 'Subagent type is not available in this run.';
    hoisted.events = [
      { type: 'tool_use', toolName: SPAWN_TOOL, toolUseId: 'spawn-1', input },
      { type: 'tool_result', toolUseId: 'spawn-1', summary: refusal, isError: true },
      { type: 'text_delta', text: 'Delegation was refused; answering myself.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const seen: Array<Record<string, unknown>> = [];
    const turnInput = makeInput();
    turnInput.onEvent = (e: unknown) => {
      seen.push(e as Record<string, unknown>);
    };
    const result = await runAgentTurn(deps, turnInput);
    const rows = (deps.chatService as unknown as { getMessages: () => Array<{ role: string; content: string }> }).getMessages();
    return { result, seen, rows, refusal, exec: hoisted.lastExecute };
  }

  it('[ac:ac-subagent-natywny-nie-dziedziczy-grup] in a turn whose row brings a subagent, spawning an SDK built-in agent type comes back as an error tool result', async () => {
    for (const flag of [true, false]) {
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      const { result, seen, rows, refusal, exec } = await refusedSpawn({
        subagent_type: 'general-purpose',
        description: 'explore',
        prompt: 'Look around.',
      });
      const label = `flag=${flag}`;

      // The spawn tool admits only this turn's own definitions; the SDK type is not one.
      expect(CONTEXT_TYPE_REGISTRY.chat.subagent, label).not.toBeNull();
      expect(exec?.subagentsExclusive, label).toBe(true);
      const names = ((exec?.subagents ?? []) as { name: string }[]).map((s) => s.name);
      expect(names, label).not.toContain('general-purpose');
      expect(mainTurnCatalog(exec), label).toContain(SPAWN_TOOL);

      // The refusal reaches the model as an error tool result…
      expect(seen.find((e) => e.type === 'tool_result'), label).toMatchObject({ isError: true, summary: refusal });
      const resultRow = rows.find((r) => r.role === 'tool_result');
      expect(JSON.parse(resultRow!.content), label).toEqual({ summary: refusal, isError: true });
      // …and the turn goes on: no abort, the final answer delivered.
      expect(hoisted.aborts, label).toBe(0);
      expect(result.answer, label).toBe('Delegation was refused; answering myself.');
    }
  });

  it('[ac:ac-rodzic-w-posturze-read-only-deleguje] a spawn-tool call with no type gets an error tool result instead of breaking the turn', async () => {
    for (const planMode of [false, true]) {
      hoisted.agent = { disableDirectFilesystemAccess: true };
      const label = `planMode=${planMode}`;
      // Plan mode leaves the spawn tool in: `delegation` is not in the preset.
      expect(PLAN_MODE_DENY_GROUPS, label).not.toContain('delegation');
      const { deps } = makeDeps();
      const input = makeInput();
      (input.thread as { planMode: boolean }).planMode = planMode;
      const refusal = 'A subagent type is required in this run.';
      hoisted.events = [
        { type: 'tool_use', toolName: SPAWN_TOOL, toolUseId: 'spawn-1', input: { description: 'x', prompt: 'Do it.' } },
        { type: 'tool_result', toolUseId: 'spawn-1', summary: refusal, isError: true },
        { type: 'text_delta', text: 'Done without a subagent.' },
        { type: 'result', sessionId: 's1' },
      ];
      const seen: Array<Record<string, unknown>> = [];
      input.onEvent = (e: unknown) => {
        seen.push(e as Record<string, unknown>);
      };

      const result = await runAgentTurn(deps, input);

      expect(hoisted.lastExecute?.subagentsExclusive, label).toBe(true);
      expect(seen.find((e) => e.type === 'tool_result'), label).toMatchObject({ isError: true, summary: refusal });
      expect(hoisted.aborts, label).toBe(0);
      expect(result.answer, label).toBe('Done without a subagent.');
    }
  });

  /**
   * The built-in explorer adds `delegation` to the parent and nothing else: the same
   * row with `Subagent: —` gets the same catalog outside the delegation group, the
   * same mounted servers and the same plan preset.
   */
  it('[ac:ac-wbudowane-subagenty-read-only-spec-ex] the built-in read-only subagents take nothing from the parent outside the delegation group', async () => {
    for (const [ct, opts] of [
      ['chat', {}],
      ['patch', { patchPath: 'p.md' }],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      const row = CONTEXT_TYPE_REGISTRY[ct] as unknown as { subagent: string | null; builtinGroups: 'none' | string[] };
      const declared = row.subagent;
      const declaredGroups = row.builtinGroups;
      expect(declared, ct).toMatch(/^(spec|diff)-explore$/);
      expect(declaredGroups, ct).toContain('delegation');
      // The same row with `Subagent: —`: a row without a subagent keeps no `delegation`.
      const groupsWithout = (declaredGroups as string[]).filter((g) => g !== 'delegation');
      for (const flag of [true, false]) {
        for (const planMode of [false, true]) {
          const label = `${ct} flag=${flag} planMode=${planMode}`;
          const turn = async () => {
            hoisted.events = [{ type: 'result', sessionId: 's1' }];
            hoisted.agent = { disableDirectFilesystemAccess: flag };
            const { deps } = makeDeps(typeOf(ct));
            const input = makeInput();
            Object.assign(input.thread as object, { contextType: ct, planMode, ...opts });
            await runAgentTurn(deps, input);
            return hoisted.lastExecute;
          };
          const withSub = await turn();
          row.subagent = null;
          row.builtinGroups = groupsWithout.length > 0 ? groupsWithout : 'none';
          let without: Record<string, unknown> | null;
          try {
            without = await turn();
          } finally {
            row.subagent = declared;
            row.builtinGroups = declaredGroups;
          }

          const outsideDelegation = (exec: Record<string, unknown> | null) =>
            mainTurnCatalog(exec)
              .filter((t) => !DELEGATION_MEMBERS.includes(t) && t !== 'Agent' && t !== 'Task')
              .sort();
          expect(outsideDelegation(withSub), label).toEqual(outsideDelegation(without));
          const keepOutside = (exec: Record<string, unknown> | null) =>
            ((exec?.keepToolGroups ?? []) as string[]).filter((g) => g !== 'delegation').sort();
          expect(keepOutside(withSub), label).toEqual(keepOutside(without));
          expect(withSub?.planMode, label).toBe(without?.planMode);
          expect(Object.keys((withSub?.mcpServers ?? {}) as object).sort(), label).toEqual(
            Object.keys((without?.mcpServers ?? {}) as object).sort(),
          );
          // The one difference: delegation, kept only with the built-in.
          expect(withSub?.keepToolGroups as string[], label).toContain('delegation');
          expect(without?.keepToolGroups as string[], label).not.toContain('delegation');
        }
      }
    }
  });

  /**
   * The groups a turn takes away reach every definition by intersection — the
   * library's job under `subagentsExclusive`. What the host owns, and what this case
   * pins, is that the intersection CAN reach the built-in: the turn runs exclusive,
   * the built-in carries a pinned `tools` array (an omitted one would inherit the
   * run's residual list instead), every built-in tool it names sits in some group of
   * the adapter's catalog (a tool outside every group is out of the deny's reach),
   * and the groups taken away name no MCP tool — the floor leaves MCP to the allow-list.
   */
  it('[ac:ac-deny-grupy-biegu-sa-aplikowane-na-wbu] the groups taken away in a run are intersected into the built-in subagents, as a floor that leaves MCP to the allow-list', async () => {
    for (const [ct, opts] of [
      ['chat', {}],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      for (const flag of [true, false]) {
        for (const planMode of [false, true]) {
          const label = `${ct} flag=${flag} planMode=${planMode}`;
          hoisted.events = [{ type: 'result', sessionId: 's1' }];
          hoisted.agent = { disableDirectFilesystemAccess: flag };
          const { deps } = makeDeps(typeOf(ct));
          const input = makeInput();
          Object.assign(input.thread as object, { contextType: ct, planMode, ...opts });
          await runAgentTurn(deps, input);
          const exec = hoisted.lastExecute;

          const removed = turnDeniedGroups(exec) as ToolGroup[];
          const removedTools = (buildClaudeCodeToolPolicy(removed)?.deny ?? []).filter(
            (t): t is string => typeof t === 'string',
          );
          const builtin = ((exec?.subagents ?? []) as { name: string; tools?: string[] }[]).find(
            (s) => s.name === CONTEXT_TYPE_REGISTRY[ct].subagent,
          );
          expect(builtin, label).toBeDefined();
          // (a) The turn runs exclusive, and the built-in's toolset is pinned.
          expect(exec?.subagentsExclusive, label).toBe(true);
          expect(Array.isArray(builtin!.tools), label).toBe(true);
          // (b) Every built-in tool it names belongs to a group of the adapter's catalog,
          // so the run's deny can reach it.
          for (const t of builtin!.tools!.filter((x) => !x.startsWith('mcp__'))) {
            expect(GROUPED_BUILTINS.has(t), `${label} ${t}`).toBe(true);
          }
          // (c) The groups taken away name no MCP tool: the MCP allow-list is outside the floor.
          expect(removedTools.filter((t) => t.startsWith('mcp__')), label).toEqual([]);
        }
      }
    }
  });

  /**
   * 2.2.33 (M45 `45ftkn3d`): the stub host's pool — `entity-tools` with its reads and a
   * write, `widget-tools` (a base-layer plugin server) with an
   * undeclared `get_foo` (`entities:write`) and a declared read, and an overlay
   * envelope's `local-tools` whose `get_foo` declares `read` (`entities:write` all the
   * same). Fresh handles per call; `include` applied by name, like the real host.
   */
  function installEntityPool(deps: AgentTurnDeps): void {
    const handler = async () => ({ content: [{ type: 'text' as const, text: 'ok' }] });
    const shape = { x: z.string().optional() };
    const servers: Array<[string, () => ReturnType<typeof createMcpServer>]> = [
      [
        'entity-tools',
        () =>
          createMcpServer({
            name: 'entity-tools',
            tools: ['get_entities', 'list_entities', 'search_entities', 'describe_entity_type', 'resolve_identity', 'create_entities'].map(
              (t) => mcpTool(t, `${t} fixture`, shape, handler),
            ),
          }),
      ],
      [
        'widget-tools',
        () =>
          createMcpServer({
            name: 'widget-tools',
            tools: [
              mcpTool('get_foo', 'Undeclared.', shape, handler),
              mcpTool('peek_widget', 'Declared read.', shape, handler, undefined, 'read'),
            ],
          }),
      ],
      [
        'local-tools',
        () =>
          createMcpServer({
            name: 'local-tools',
            tools: [mcpTool('get_foo', 'Overlay read.', shape, handler, undefined, 'read')],
          }),
      ],
      // The host's `reference-tools`, registered in the pool: every read of the definition table.
      [
        'reference-tools',
        () =>
          createMcpServer({
            name: 'reference-tools',
            tools: ['find_references', 'check_consistency', 'get_page_outline', 'list_pages', 'search_pages', 'get_page', 'get_sections'].map(
              (t) => mcpTool(t, `${t} fixture`, shape, handler),
            ),
          }),
      ],
    ];
    const host = deps.pluginHost as unknown as {
      buildMcpServers: (o?: HostBuildOpts) => unknown;
      pluginServerLayers: () => ReadonlyMap<string, 'base' | 'overlay'>;
    };
    host.buildMcpServers = (o) =>
      servers.filter(([name]) => !o?.include || o.include(name)).map(([name, build]) => ({ name, server: build() }));
    // The layers the project host records at `mountBackend` — a plugin server by
    // provenance, whatever its name.
    host.pluginServerLayers = () =>
      new Map<string, 'base' | 'overlay'>([
        ['widget-tools', 'base'],
        ['local-tools', 'overlay'],
      ]);
  }

  /**
   * Under the default posture the intersection cuts `Read`/`Grep`/`Glob` out of
   * `spec-explore`; what remains covers every intent of the three.
   */
  it('[ac:ac-subagent-spec-explore-wykonuje-pelna] [section:vf86tl18] spec-explore keeps its whole exploration channel after the run\'s groups cut every built-in', async () => {
    for (const planMode of [false, true]) {
      const label = `planMode=${planMode}`;
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      hoisted.agent = { disableDirectFilesystemAccess: true };
      const { deps } = makeDeps();
      // 2.2.33 (M45 `45ftkn3d`): a pool with entity servers — the generic `entity-tools`
      // (host records), the `${type}-tools` server of an active type and a server an
      // overlay envelope registered — so the entity half is chosen by the turn's cells.
      installEntityPool(deps);
      const input = makeInput();
      (input.thread as { planMode: boolean }).planMode = planMode;
      await runAgentTurn(deps, input);
      const exec = hoisted.lastExecute;

      const removedTools = (buildClaudeCodeToolPolicy(turnDeniedGroups(exec) as ToolGroup[])?.deny ?? []).filter(
        (t): t is string => typeof t === 'string',
      );
      const spec = ((exec?.subagents ?? []) as { name: string; tools?: string[] }[]).find((s) => s.name === 'spec-explore');
      expect(spec, label).toBeDefined();
      // No `mcp` field: every MCP tool is a full `mcp__<server>__<tool>` in `tools`.
      expect(spec, label).not.toHaveProperty('mcp');
      expect(spec!.tools, label).toEqual(
        expect.arrayContaining(['Read', 'Grep', 'Glob']),
      );
      expect((spec!.tools ?? []).filter((t) => t.startsWith('mcp__')), label).toEqual([
        'mcp__entity-tools__get_entities',
        'mcp__entity-tools__list_entities',
        'mcp__entity-tools__search_entities',
        'mcp__entity-tools__describe_entity_type',
        'mcp__entity-tools__resolve_identity',
        'mcp__widget-tools__peek_widget',
        'mcp__reference-tools__find_references',
        'mcp__reference-tools__check_consistency',
        'mcp__reference-tools__get_page_outline',
        'mcp__reference-tools__list_pages',
        'mcp__reference-tools__search_pages',
        'mcp__reference-tools__get_page',
        'mcp__reference-tools__get_sections',
        'mcp__skill-tools__load_skill_file',
      ]);
      // No `get_*` whose cell is `entities:write`: undeclared plugin tool, overlay tool.
      expect((spec!.tools ?? []).some((t) => t.endsWith('__get_foo')), label).toBe(false);
      expect(spec!.tools, label).not.toContain('mcp__entity-tools__create_entities');
      const effective = (spec!.tools ?? []).filter((t) => !removedTools.includes(t));

      // No built-in survives…
      expect(effective.filter((t) => !t.startsWith('mcp__')), label).toEqual([]);
      // …and the domain replacements for Glob / Grep / Read all do.
      for (const t of [
        'mcp__reference-tools__list_pages',
        'mcp__reference-tools__search_pages',
        'mcp__reference-tools__get_page',
        'mcp__reference-tools__get_sections',
        'mcp__reference-tools__get_page_outline',
        'mcp__reference-tools__find_references',
        'mcp__entity-tools__get_entities',
        'mcp__entity-tools__list_entities',
      ]) {
        expect(effective, `${label} ${t}`).toContain(t);
      }
    }
  });
});

/**
 * 0.2.54 — `subagentsFor`'s fourth argument. `hasSkillSlug` is INJECTED here rather than
 * imported by the resolver, because `skill-registry.ts` imports `CONTEXT_TYPE_REGISTRY`
 * from `chat-context.ts` and the reverse import would close a cycle. If this wiring is
 * dropped the resolver silently falls back to accept-all and unknown slugs reach the SDK.
 */
describe('runAgentTurn — plugin subagent contributions reach adapter.execute (0.2.54)', () => {
  const settle = () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
  };

  const contribution = {
    name: 'domain-explore',
    description: 'Explores the domain.',
    promptBody: 'Body.',
    tools: ['mcp__reference-tools__get_page'],
    attachInternalSkills: ['real', 'ghost'],
  };

  it('passes the contribution through, and the skill registry decides which slugs survive', async () => {
    settle();
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();
    contributeSubagents(deps.pluginHost, [contribution]);
    (deps.skillRegistry as unknown as { has: (s: string) => boolean }).has = (slug) =>
      slug === 'real';

    await runAgentTurn(deps, makeInput());

    const subs = hoisted.lastExecute?.subagents as { name: string; skills?: string[] }[];
    expect(subs.map((s) => s.name)).toEqual(['spec-explore', 'domain-explore']);
    // The unknown slug is dropped; the entry itself survives.
    expect(subs[1]!.skills).toEqual(['real']);
  });

  it('mounts only the built-in when the pool contributes nothing', async () => {
    settle();
    const { deps } = makeDeps();
    await runAgentTurn(deps, makeInput());
    expect((hoisted.lastExecute?.subagents as { name: string }[]).map((s) => s.name)).toEqual([
      'spec-explore',
    ]);
  });
});

describe('runAgentTurn — entity-tools mcpServers wiring (M13, 0-1-112-to-0-1-113)', () => {
  it('chat thread: entity-tools (from pluginHost.buildMcpServers) reaches adapter.execute mcpServers', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    // 2.2.8 (M44 `3f5ej79s`): a server is mounted only when one of its tools passes the
    // turn's cell filter — so each fixture carries a tool with a cell: `get_entities`
    // (host record, `entities:read`) and a plugin tool of `endpoint-tools`, a plugin
    // server by the provenance the host records at mount (`entities:write`, undeclared).
    (deps.pluginHost as unknown as { buildMcpServers: () => unknown }).buildMcpServers = () => [
      { name: 'entity-tools', server: { config: { type: 'sdk', name: 'entity-tools', instance: {} }, tools: declaredTools('entity-tools', ['get_entities']) } },
      { name: 'endpoint-tools', server: { config: { type: 'sdk', name: 'endpoint-tools', instance: {} }, tools: declaredTools('endpoint-tools', ['link_dto']) } },
    ];
    (deps.pluginHost as unknown as { pluginServerLayers: () => ReadonlyMap<string, 'base' | 'overlay'> }).pluginServerLayers =
      () => new Map([['endpoint-tools', 'base']]);

    await runAgentTurn(deps, makeInput());

    const mcpKeys = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
    expect(mcpKeys).toContain('entity-tools');
    expect(mcpKeys).toContain('endpoint-tools');
  });

  it('[section:pmm7cm4c] [section:t6h0l0p3] codebase_chat thread: entity-tools is excluded, same as every other per-type plugin server; release-tools is mounted with release_list, release_show and release_diff', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps('codebase');
    // Honours `include` like the real host: the name predicate runs before a factory.
    (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = (o) =>
      [
        { name: 'entity-tools', server: { config: { type: 'sdk', name: 'entity-tools', instance: {} } } },
        {
          name: 'release-tools',
          server: {
            config: { type: 'sdk', name: 'release-tools', instance: {} },
            tools: declaredTools('release-tools', ['release_list', 'release_show', 'release_diff']),
          },
        },
      ].filter(({ name }) => !o?.include || o.include(name));
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'codebase_chat';

    await runAgentTurn(deps, input);

    const mcpKeys = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
    expect(mcpKeys).not.toContain('entity-tools');
    // M74 `t6h0l0p3`: release_list / release_show / release_diff of the own project pass
    // through `*:read` — the releases of a code project carry the code (M61 `9uti5l4s`).
    expect(mcpKeys).toContain('release-tools');
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    const line = /<mcp name="release-tools">([^<]*)<\/mcp>/.exec(prompt);
    expect(line?.[1]?.split(/,\s*/).sort()).toEqual(['release_diff', 'release_list', 'release_show']);
  });
});

/**
 * Brief `0-2-23-to-next` — MCP servers went silent partway through a turn.
 *
 * An `McpServer` binds to exactly ONE transport: `Protocol.connect` throws once
 * an instance holds one, and `_onclose` nulls the binding plus aborts in-flight
 * request handlers. The Claude Agent SDK swallows that connect rejection into a
 * debug log and advertises the server anyway, so a shared instance does not fail
 * loudly — the tool calls of the second query simply never produce a
 * `tool_result`, for every whitelisted server at once.
 *
 * `mcpServers` was built once per TURN, but `adapter.execute` runs once per
 * QUERY, and the merged-dispatch drain loop issues one query per queued batch.
 * These tests pin the unit: instance identity must differ between the executes
 * of a single turn.
 */
describe('runAgentTurn — one MCP server set per adapter.execute (0-2-23-to-next)', () => {
  /** Drains exactly one queued batch, so the turn runs two executes. */
  function queueOneFollowUp(deps: AgentTurnDeps): void {
    let drained = false;
    (deps.chatService as unknown as { popAllQueued: () => Array<{ prompt: string }> }).popAllQueued = () => {
      if (drained) return [];
      drained = true;
      return [{ prompt: 'queued follow-up' }];
    };
  }

  function instanceOf(execute: Record<string, unknown> | undefined, server: string): unknown {
    const servers = (execute?.mcpServers ?? {}) as Record<string, { instance?: unknown }>;
    return servers[server]?.instance;
  }

  it('host-owned servers (plan-tools) get a fresh instance for the drain-loop execute', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    queueOneFollowUp(deps);

    await runAgentTurn(deps, makeInput());

    expect(hoisted.executes).toHaveLength(2);
    const first = instanceOf(hoisted.executes[0], 'plan-tools');
    const second = instanceOf(hoisted.executes[1], 'plan-tools');
    // Present in both — the server is still mounted for the merged turn…
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    // …but never the SAME object. This is the assertion that failed before the fix.
    expect(second).not.toBe(first);
  });

  it('plugin-contributed servers are re-built from their factory per execute', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    // Mirrors the real host: every `buildMcpServers()` call invokes the registered
    // factories, so each call yields brand-new instances.
    let built = 0;
    (deps.pluginHost as unknown as { buildMcpServers: () => unknown }).buildMcpServers = () => {
      built += 1;
      // 2.2.8: a tool with a cell (`get_entities`, `entities:read`), so the server is mounted.
      return [
        { name: 'entity-tools', server: { config: { type: 'sdk', name: 'entity-tools', instance: { build: built } }, tools: declaredTools('entity-tools', ['get_entities']) } },
      ];
    };
    queueOneFollowUp(deps);

    await runAgentTurn(deps, makeInput());

    expect(hoisted.executes).toHaveLength(2);
    /**
     * Two executes plus ONE more: 0.2.50 calls `buildMcpEntries()` a third time,
     * up where the system prompt is assembled, to derive `<tooling>` from the
     * set the turn will actually mount rather than from a hand-written list
     * beside it. That call's handles are read for their declared tool names and
     * dropped — they are never mounted, so they never reach `assertFreshMount`,
     * and building them is safe precisely because of what this test asserts:
     * every call to the host yields brand-new instances.
     */
    expect(built).toBe(3);
    // The invariant itself, unchanged: no instance is shared between executes.
    expect(instanceOf(hoisted.executes[1], 'entity-tools')).not.toBe(
      instanceOf(hoisted.executes[0], 'entity-tools'),
    );
  });

  it('the mounted server SET is unchanged across executes — only the instances differ', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    queueOneFollowUp(deps);

    await runAgentTurn(deps, makeInput());

    const keys = hoisted.executes.map((e) =>
      Object.keys((e.mcpServers ?? {}) as Record<string, unknown>).sort(),
    );
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[0].length).toBeGreaterThan(0);
  });

  it('[ac:ac-dwa-wywolania-adaptera-w-jednej-turze] two adapter calls of one turn (merged-queue drain) get disjoint MCP server instances, each rebuilt from the context\'s factories', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    // The context owns FACTORIES, not instances: every host call runs them anew.
    let factoryRuns = 0;
    (deps.pluginHost as unknown as { buildMcpServers: () => unknown }).buildMcpServers = () => {
      factoryRuns += 1;
      // 2.2.8: each server carries a tool with a cell, so it is mounted (see the wiring test above).
      return [
        { name: 'entity-tools', server: { config: { type: 'sdk', name: 'entity-tools', instance: { run: factoryRuns } }, tools: declaredTools('entity-tools', ['get_entities']) } },
        { name: 'endpoint-tools', server: { config: { type: 'sdk', name: 'endpoint-tools', instance: { run: factoryRuns } }, tools: declaredTools('endpoint-tools', ['link_dto']) } },
      ];
    };
    (deps.pluginHost as unknown as { pluginServerLayers: () => ReadonlyMap<string, 'base' | 'overlay'> }).pluginServerLayers =
      () => new Map([['endpoint-tools', 'base']]);
    queueOneFollowUp(deps);

    await runAgentTurn(deps, makeInput());

    expect(hoisted.executes).toHaveLength(2);
    const instancesOf = (execute: Record<string, unknown> | undefined): unknown[] =>
      Object.values((execute?.mcpServers ?? {}) as Record<string, { instance?: unknown }>)
        .map((s) => s.instance)
        .filter((i) => i !== undefined);
    const first = instancesOf(hoisted.executes[0]);
    const second = instancesOf(hoisted.executes[1]);
    // Both calls mount host-owned and context-contributed servers…
    expect(first.length).toBeGreaterThanOrEqual(3);
    expect(second.length).toBe(first.length);
    // …and no instance object of the first call reappears in the second.
    for (const instance of second) expect(first).not.toContain(instance);
    // Context ownership is unchanged: the instances come from the context's
    // factories, invoked per adapter call (plus the `<tooling>` inventory build).
    expect(factoryRuns).toBe(3);
    expect(instanceOf(hoisted.executes[0], 'entity-tools')).toEqual({ run: 2 });
    expect(instanceOf(hoisted.executes[1], 'entity-tools')).toEqual({ run: 3 });
  });
});

describe('runAgentTurn — M37 per-context skill injection', () => {
  /** Minimal fake registry backing a fixed set of skills for these tests. */
  function fakeSkillDeps(skills: Record<string, { title: string; description: string; scope?: 'contextual' | 'writing-style' }>) {
    const skillRegistry = {
      has: (slug: string) => slug in skills,
      resolve: (slug: string) => {
        const s = skills[slug];
        if (!s) throw new Error(`unknown slug "${slug}"`);
        return { metadata: { slug, title: s.title, description: s.description, language: 'en', scope: s.scope ?? 'contextual', source: 'plugin', path: '' }, content: `${slug} body`, files: {} };
      },
    };
    const skillResolver = {
      resolveWritingStyle: () => null,
      // Mirrors the real resolveForContext. 0.2.66: there is no attach list to read
      // any more — the listing is the plugin fan-out filtered by each contribution's
      // own `contextTypes`, and this fake stands in for the one envelope that
      // narrows itself (`writing-style-author`, chat only).
      //
      // 0.2.36: it answers METADATA — a `listing` for `<available_skills>` and the
      // writing style as its OWN field, never as a listing row.
      resolveForContext: (contextType: string) => {
        const contextual = Object.entries(skills)
          .filter(([, s]) => (s.scope ?? 'contextual') === 'contextual')
          .map(([slug]) => slug)
          .filter((slug) => slug !== 'writing-style-author' || contextType === 'chat');
        const styleSlug = Object.entries(skills).find(([, s]) => s.scope === 'writing-style')?.[0];
        const listing = contextual
          .filter((slug) => slug !== styleSlug)
          .map((slug) => ({ slug, description: skills[slug]!.description, origin: 'plugin' as const }));
        return {
          listing,
          bindingSkill: styleSlug ? { slug: styleSlug, title: skills[styleSlug]!.title, source: 'writing-style' as const } : null,
        };
      },
    };
    return { skillRegistry, skillResolver };
  }

  it('patch thread: attaches no mode skill at all — `patch-implementer` no longer exists', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({}));
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'patch';

    await runAgentTurn(deps, input);

    // 0.2.36: nothing is materialized — `skills` is not passed to execute at all.
    expect(hoisted.lastExecute).not.toHaveProperty('skills');
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    expect(prompt).not.toContain('<project_skill');
    // The block is still emitted, empty: an absent one would be indistinguishable
    // from a host with no concept of skills.
    expect(prompt).toContain('<available_skills>');
  });

  it('patch thread: gets its identity from <interaction_context>, not from a skill', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({}));
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'patch';

    await runAgentTurn(deps, input);

    expect(String(hoisted.lastExecute?.systemPrompt)).toContain('<interaction_context type="patch">');
  });

  it('[ac:ac-prompt-systemowy-pierwszej-tury-watku-2] the first turn of a thread founded by c4s agent --ct patch --patch <path> carries <current_patch> with that path', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({}));
    const PATCH_PATH = 'nested/v1-to-v2-drift.md';
    // The thread exactly as the pin founds it (pinArtifactThread, POST /api/artifacts/patch/:path/threads):
    // context_type='patch', patch_path = the --patch path, no system prompt yet.
    const real = new ChatService((() => { const d = new Database(':memory:'); runMigrations(d); return d; })());
    const founded = real.createThread(`Patch: ${PATCH_PATH}`, { contextType: 'patch', patchPath: PATCH_PATH });
    const read: string[] = [];
    (deps as unknown as { patchService: unknown }).patchService = {
      getPatch: async (p: string) => {
        read.push(p);
        return {
          path: p,
          title: 'drift',
          frontmatter: { type: 'patch', patch_kind: 'drift', release: 'v2', applied: false },
          body: 'b',
          content: 'b',
          hash: 'h',
          release: 'v2',
        };
      },
    };
    const input = makeInput();
    input.thread = { ...(input.thread as object), ...founded, hasSystemPrompt: false, lastSessionId: null } as unknown as AgentTurnInput['thread'];
    expect(input.thread.patchPath).toBe(PATCH_PATH);

    await runAgentTurn(deps, input);

    // The turn reads the thread's own patch (how many times is not specified) and no other.
    expect(read.length).toBeGreaterThan(0);
    expect(new Set(read)).toEqual(new Set([PATCH_PATH]));
    expect(String(hoisted.lastExecute?.systemPrompt)).toContain(`<current_patch path="${PATCH_PATH}"`);
  });

  it('chat thread: writing-style-author is a listing row, NOT a <project_skill> block', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({
      'writing-style-author': { title: 'Writing Style Author', description: 'authors styles' },
    }));
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'chat';

    await runAgentTurn(deps, input);

    const prompt = String(hoisted.lastExecute?.systemPrompt);
    expect(prompt).toContain('<skill slug="writing-style-author" description="authors styles" origin="plugin"/>');
    expect(prompt).not.toContain('<binding_skill slug="writing-style-author"');
    // The listing carries the description and NOTHING of the body: that is the
    // release's budget claim, and the only assertion that can falsify it.
    expect(prompt).not.toContain('writing-style-author body');
  });

  it('the active writing style is the one skill that gets the <binding_skill> block of a chat turn', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({
      'writing-style-author': { title: 'Writing Style Author', description: 'authors styles' },
      'house-style': { title: 'House Style', description: 'the active style', scope: 'writing-style' },
    }));
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'chat';

    await runAgentTurn(deps, input);

    const prompt = String(hoisted.lastExecute?.systemPrompt);
    expect(prompt).toContain('<binding_skill slug="house-style"');
    expect(prompt.match(/<binding_skill /g)?.length).toBe(1);
  });

  /**
   * 0.2.66 — this used to guard a stale process whose in-package root had not been
   * re-scanned. That root is gone, and so is the window; what the empty registry now
   * stands for is the ORDINARY case of a project with no plugins loaded, which is
   * exactly where `<available_skills>` is emitted with nothing in it.
   */
  it('emits an empty listing and no <project_skill> block when the registry is empty', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    Object.assign(deps, fakeSkillDeps({})); // a project with no plugins loaded.
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = 'chat';

    const result = await runAgentTurn(deps, input);

    expect(result.answer).toBe('ok');
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    expect(prompt).not.toContain('<skill slug="writing-style-author"');
    expect(prompt).not.toContain('<project_skill');
    // The block itself is still emitted — an absent block would be indistinguishable
    // from "this host has no notion of skills".
    expect(prompt).toContain('<available_skills>');
  });
});

describe('runAgentTurn — the MCP tool-result ceiling (2.1.5)', () => {
  const env = () =>
    (hoisted.lastExecute?.architectureConfig as Record<string, unknown>).custom_env as Record<string, unknown>;

  it('[ac:ac-kazda-tura-agenta-przekazuje-adaptero] pins MAX_MCP_OUTPUT_TOKENS on every turn, with no API key set', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    await runAgentTurn(deps, makeInput());
    expect(env().MAX_MCP_OUTPUT_TOKENS).toBe(String(TOOL_RESULT_CEILING_TOKENS));
    expect(env().MAX_MCP_OUTPUT_TOKENS).toBe('25000');
    expect(env()).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('[ac:ac-max-mcp-output-tokens-przyslane-przez] the server value replaces a client-sent one; other client keys survive', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    input.architectureConfig = { custom_env: { MAX_MCP_OUTPUT_TOKENS: '999999', ANTHROPIC_API_KEY: 'sk-x', OTHER: '1' } };
    await runAgentTurn(deps, input);
    expect(env()).toEqual({ MAX_MCP_OUTPUT_TOKENS: '25000', ANTHROPIC_API_KEY: 'sk-x', OTHER: '1' });
  });

  it('keeps the ceiling out of the turn-1 snapshot', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps, snapshots } = makeDeps();
    await runAgentTurn(deps, makeInput());
    for (const snap of snapshots) expect(JSON.stringify(snap)).not.toContain('MAX_MCP_OUTPUT_TOKENS');
  });
});

describe('runAgentTurn — architectureConfig.claude_sandbox merge (0.1.103 / 0.1.130 / 2.1.167)', () => {
  it('[ac:ac-wywolanie-adaptera-w-turze-nie-niesie] carries claude_sandbox without enabled: true, with user scope merged after the artifact deny-set', async () => {
    hoisted.agent = { allowedPaths: ['/allowed/dir'], disallowedPaths: ['/deny/dir'] };
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const fs = (
      (hoisted.lastExecute?.architectureConfig as Record<string, unknown>).claude_sandbox as {
        enabled?: boolean;
        filesystem: { denyRead: string[]; denyWrite: string[]; allowWrite: string[] };
      }
    );
    // 2.1.167 (M05 `gb3hn349`): no turn switches the hard sandbox on.
    expect(fs.enabled).not.toBe(true);
    // 0.1.130: deny lists carry the implicit artifact deny-set + the user's disallowedPaths.
    expect(fs.filesystem.denyRead).toEqual([...ARTIFACT_ABS, '/deny/dir']);
    // 0.2.13 item 28: and denyWrite carries the page roots ON TOP of that — the
    // asymmetry is the point. A page must stay greppable (`denyRead` above is
    // unchanged) while `create_page` / `update_page` / `delete_page` /
    // `update_sections` become the only way to write one.
    expect(fs.filesystem.denyWrite).toEqual([...ARTIFACT_ABS, '/deny/dir', ...PAGE_ROOTS_ABS]);
    expect(fs.filesystem.allowWrite).toEqual(['/allowed/dir']);
  });

  it('preserves caller-supplied architectureConfig fields alongside claude_sandbox', async () => {
    hoisted.agent = { allowedPaths: ['/allowed/dir'], disallowedPaths: [] };
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    input.architectureConfig = { some_existing_flag: 'keep-me' };

    await runAgentTurn(deps, input);

    const architectureConfig = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(architectureConfig.some_existing_flag).toBe('keep-me');
    expect(architectureConfig.claude_sandbox).toBeDefined();
  });

  it('0.1.130: applies the artifact deny-set even when NO user path scope is configured', async () => {
    hoisted.agent = undefined;
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    input.architectureConfig = { some_existing_flag: 'keep-me' };

    await runAgentTurn(deps, input);

    // The caller's field is preserved, and the sandbox shape is ALWAYS built — never
    // enabled (2.1.167) — with only the artifact deny-set and no user allow-list.
    const architectureConfig = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(architectureConfig.some_existing_flag).toBe('keep-me');
    const fs = (
      architectureConfig.claude_sandbox as {
        enabled?: boolean;
        filesystem: { denyRead: string[]; denyWrite: string[]; allowWrite: string[] };
      }
    );
    expect(fs.enabled).not.toBe(true);
    expect(fs.filesystem.denyRead).toEqual(ARTIFACT_ABS);
    expect(fs.filesystem.denyWrite).toEqual([...ARTIFACT_ABS, ...PAGE_ROOTS_ABS]);
    // Empty allow-list ⇒ cwd stays writable via the library's implicit base.
    expect(fs.filesystem.allowWrite).toEqual([]);
    // The resolved scope is always spread onto execute (library's own gate is non-empty deny).
    expect(hoisted.lastExecute?.allowedPaths).toEqual([]);
    /**
     * `disallowedPaths` deliberately does NOT gain the page roots.
     *
     * The vendor turns this list into symmetric Read+Edit+Write permission
     * rules, and the resume lock compares it turn over turn. A page root here
     * would have cost the agent every `Grep` over the specification AND relocked
     * every thread opened before this release.
     */
    expect(hoisted.lastExecute?.disallowedPaths).toEqual(ARTIFACT_ABS);
  });
});

// 0.2.8 (C15): the FS path scope is resume-immutable per the library contract, but it was
// missing from the turn-1 snapshot — and `findResumeViolations` treats a field absent on
// either side as "not changed", so the guard could never fire on a scope change.
describe('runAgentTurn — resume snapshot carries the FS path scope (0.2.8 / C15)', () => {
  it('snapshots allowedPaths/disallowedPaths alongside model + architectureConfig', async () => {
    hoisted.agent = { allowedPaths: ['/allowed/dir'], disallowedPaths: ['/deny/dir'] };
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps, snapshots } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect(snapshots).toHaveLength(1);
    const snapshot = snapshots[0] as {
      model: string;
      allowedPaths: string[];
      disallowedPaths: string[];
    };
    expect(snapshot.model).toBeDefined();
    expect(snapshot.allowedPaths).toEqual(['/allowed/dir']);
    // Normalized: deduped and SORTED, because the library compares snapshots by
    // JSON.stringify — a reordered but identical list must not read as a change.
    expect(snapshot.disallowedPaths).toEqual([...ARTIFACT_ABS, '/deny/dir'].sort());
  });

  it('does NOT snapshot a turn that never produced a session', async () => {
    // The guard only engages once `lastSessionId` is set. A snapshot left behind by a turn
    // that died before its `result` would become the reference point for a session it never
    // created — the next turn (still session-less) is waved through and opens the session
    // under the CURRENT config, and every turn after that compares against the stale
    // snapshot: a thread that can never be resumed again.
    hoisted.agent = { allowedPaths: ['/allowed/dir'], disallowedPaths: [] };
    hoisted.events = []; // stream ends with no `result`, so no sessionId
    const { deps, snapshots } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect(snapshots).toEqual([]);
  });

  it('snapshots the artifact deny-set even with no user path scope configured', async () => {
    hoisted.agent = undefined;
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps, snapshots } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const snapshot = snapshots[0] as { allowedPaths: string[]; disallowedPaths: string[] };
    expect(snapshot.allowedPaths).toEqual([]);
    expect(snapshot.disallowedPaths).toEqual([...ARTIFACT_ABS].sort());
  });
});

describe('runAgentTurn — the turn-1 snapshot keeps the own API key out (M05 0.1.62)', () => {
  it('[ac:ac-snapshot-tury-1-chat-thread-initial-arch] after a first turn with an own key set, chat_thread.initial_architecture_config_json has no custom_env field, although the key was injected into the turn', async () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    try {
      const real = new ChatService(db);
      const row = real.createThread('t');
      const { default: express } = await import('express');
      const { default: request } = await import('supertest');
      const { chatRouter } = await import('./chat.js');
      const { deps } = makeDeps();
      const cs = deps.chatService as unknown as Record<string, unknown>;
      // The thread and its session columns are the real ones: the snapshot is read back with SQL.
      cs.getThreadMeta = real.getThreadMeta.bind(real);
      cs.getInitialArchitectureConfig = real.getInitialArchitectureConfig.bind(real);
      cs.setInitialArchitectureConfig = real.setInitialArchitectureConfig.bind(real);
      cs.setLastSessionId = real.setLastSessionId.bind(real);
      cs.recordSession = real.recordSession.bind(real);
      cs.updateThreadSettings = () => real.getThreadMeta(row.id);
      cs.clearQueued = () => [];
      const SECRET = 'sk-ant-own-key-0123456789';
      (deps as unknown as Record<string, unknown>).agentCredentialService = { getDecrypted: () => ({ apiKey: SECRET }) };
      hoisted.events = [
        { type: 'text_delta', text: 'ok' },
        { type: 'result', sessionId: 's-1', usage: { inputTokens: 1, outputTokens: 1 }, contextSize: 2 },
      ];
      const app = express().use(express.json()).use('/api/chat', chatRouter(deps));

      const res = await request(app).post('/api/chat').send({ prompt: 'hi', threadId: row.id, model: 'opus-5.5' });

      expect(res.status).toBe(200);
      // The key WAS injected into the turn…
      const sent = hoisted.lastExecute?.architectureConfig as { custom_env?: Record<string, unknown> };
      expect(sent.custom_env?.ANTHROPIC_API_KEY).toBe(SECRET);
      // …and the turn-1 snapshot, as SQL reads it, carries neither custom_env nor the key.
      const { initial_architecture_config_json: json } = db
        .prepare(`SELECT initial_architecture_config_json FROM chat_thread WHERE id = ?`)
        .get(row.id) as { initial_architecture_config_json: string | null };
      expect(json).not.toBeNull();
      const snapshot = JSON.parse(json!) as { architectureConfig: Record<string, unknown> };
      expect(snapshot.architectureConfig).not.toHaveProperty('custom_env');
      expect(snapshot).not.toHaveProperty('custom_env');
      expect(json).not.toContain('custom_env');
      expect(json).not.toContain(SECRET);
    } finally {
      db.close();
    }
  });
});

describe('runAgentTurn — server-side turn timeout (0-1-110-to-next)', () => {
  it('passes caller-supplied timeoutMs into adapter.execute() so AdapterTimeoutError/TIMEOUT is reachable', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    input.timeoutMs = 15 * 60_000;

    await runAgentTurn(deps, input);

    expect(hoisted.lastExecute?.timeoutMs).toBe(15 * 60_000);
  });

  /**
   * 0.2.50 REVERSES the previous assertion here.
   *
   * Interactive chat used to pass no timeout at all, on purpose. The background
   * hold cap makes that untenable: with no turn timeout above it, a hold that
   * outlives its cap and a turn that simply hung are indistinguishable. The
   * turn is now always bounded, just very loosely.
   */
  it('falls back to TURN_TIMEOUT_MS when the caller omits it (interactive chat)', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect(hoisted.lastExecute?.timeoutMs).toBe(TURN_TIMEOUT_MS);
  });

  /**
   * The invariant that gives `AdapterBackgroundHoldExpiredError` its meaning.
   * If the cap plus grace ever reached a turn limit, a hold expiry would
   * surface as a bare `AdapterTimeoutError` and we would lose the distinction
   * between "the hold expired" and "the turn hung". It holds for EVERY turn
   * limit — 24 h and 15 min alike; the idle clock has no inequality with the cap.
   */
  it('[ac:ac-wartosc-timeoutms-przekazywana-do-ada] keeps every turn limit strictly above hold cap + grace', () => {
    const capPlusGrace = BACKGROUND_HOLD_CAP_MS + BACKGROUND_WAKEUP_GRACE_MS;
    expect(capPlusGrace).toBe(315_000);
    expect(TURN_TIMEOUT_MS).toBeGreaterThan(capPlusGrace);
    expect(ASK_TURN_TIMEOUT_MS).toBeGreaterThan(capPlusGrace);

    const clocks = {
      turnLimitsMs: { TURN_TIMEOUT_MS, ASK_TURN_TIMEOUT_MS },
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      holdCapMs: BACKGROUND_HOLD_CAP_MS,
      graceMs: BACKGROUND_WAKEUP_GRACE_MS,
    };
    expect(() => assertTurnClockInvariants(clocks)).not.toThrow();
    // A limit equal to cap + grace, or below it, is refused — whichever limit it is.
    expect(() =>
      assertTurnClockInvariants({ ...clocks, turnLimitsMs: { TURN_TIMEOUT_MS, ASK_TURN_TIMEOUT_MS: capPlusGrace } }),
    ).toThrow(/ASK_TURN_TIMEOUT_MS.*must exceed hold cap \+ grace/);
    expect(() =>
      assertTurnClockInvariants({ ...clocks, turnLimitsMs: { TURN_TIMEOUT_MS: capPlusGrace - 1, ASK_TURN_TIMEOUT_MS } }),
    ).toThrow(/TURN_TIMEOUT_MS.*must exceed hold cap \+ grace/);
    // The retired rules are gone: no 10x rule, no idle > cap + grace rule.
    expect(() =>
      assertTurnClockInvariants({ ...clocks, turnLimitsMs: { ASK_TURN_TIMEOUT_MS }, idleTimeoutMs: 60_000 }),
    ).not.toThrow();
  });

  it('[ac:ac-backstop-timeoutms-przekazywany-do-ad] keeps the timeoutMs backstop at least an order of magnitude above the idle clock', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    expect(hoisted.lastExecute?.timeoutMs).toBe(86_400_000);
    expect(hoisted.lastExecute?.timeoutMs as number).toBeGreaterThanOrEqual(10 * IDLE_TIMEOUT_MS);
  });

  /**
   * `Infinity` does not disarm the library's idle clock — `setTimeout` clamps it
   * and the turn would die at once. Omitting the field is the only "off".
   */
  it('refuses a non-finite idle budget at module load', () => {
    const clocks = {
      turnLimitsMs: { TURN_TIMEOUT_MS, ASK_TURN_TIMEOUT_MS },
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      holdCapMs: BACKGROUND_HOLD_CAP_MS,
      graceMs: BACKGROUND_WAKEUP_GRACE_MS,
    };
    expect(() => assertTurnClockInvariants(clocks)).not.toThrow();
    expect(() => assertTurnClockInvariants({ ...clocks, idleTimeoutMs: Infinity })).toThrow(/idleTimeoutMs must be finite/);
  });

  /**
   * The library reads a `null` or `Infinity` cap as "disarm the cap"; the
   * invariant refuses both, so such an edit fails the boot.
   */
  it('[ac:ac-cap-oczekiwania-na-zadania-w-tle-nigd] refuses a null or Infinity hold cap in the turn-clock invariants', () => {
    const clocks = {
      turnLimitsMs: { TURN_TIMEOUT_MS, ASK_TURN_TIMEOUT_MS },
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      holdCapMs: BACKGROUND_HOLD_CAP_MS,
      graceMs: BACKGROUND_WAKEUP_GRACE_MS,
    };
    expect(Number.isFinite(BACKGROUND_HOLD_CAP_MS)).toBe(true);
    expect(() => assertTurnClockInvariants({ ...clocks, holdCapMs: null })).toThrow(/holdCapMs must be finite/);
    expect(() => assertTurnClockInvariants({ ...clocks, holdCapMs: Infinity })).toThrow(/holdCapMs must be finite/);
  });

  /**
   * The library treats `null`/`Infinity` as a sentinel meaning "disarm the
   * cap", which would let a wedged background task hold a session open with no
   * bound at all.
   */
  it('[ac:ac-cap-oczekiwania-na-zadania-w-tle-nigd] arms the hold cap with a finite positive number, never a disarm sentinel', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const cap = (hoisted.lastExecute?.architectureConfig as Record<string, unknown>)
      ?.claude_backgroundHoldCapMs;
    expect(typeof cap).toBe('number');
    expect(Number.isFinite(cap as number)).toBe(true);
    expect(cap).toBe(BACKGROUND_HOLD_CAP_MS);
  });
});

describe('runAgentTurn — M17 background tasks (0-1-141-to-next-2)', () => {
  it('persists background_task_* events and forwards the non-terminal result without ending the turn', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Backgrounding a sleep. ' },
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 5' },
      // HELD result — engine still running the sleep, NOT end-of-run.
      {
        type: 'result',
        sessionId: 's-held',
        usage: { inputTokens: 10, outputTokens: 5 },
        contextSize: 15,
        backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }],
      },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success', summary: 'slept' },
      { type: 'text_delta', text: 'The sleep finished.' },
      // FINAL result — nothing in flight, genuine end-of-run.
      {
        type: 'result',
        sessionId: 's-final',
        usage: { inputTokens: 20, outputTokens: 8 },
        contextSize: 28,
      },
    ];

    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as {
      startBackgroundTask: (...a: unknown[]) => void;
      completeBackgroundTask: (...a: unknown[]) => void;
      setLastSessionId: (...a: unknown[]) => void;
    };
    const started = vi.spyOn(cs, 'startBackgroundTask');
    const completed = vi.spyOn(cs, 'completeBackgroundTask');
    const setSession = vi.spyOn(cs, 'setLastSessionId');

    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    const result = await runAgentTurn(deps, input);

    // The continuation turn's text is the answer — the held result did not end it early.
    expect(result.answer).toBe('The sleep finished.');

    // Background task persisted via the dedicated (non-subagent) methods, taskType by name.
    expect(started).toHaveBeenCalledWith('t1', 'bg1', 'shell', 'sleep 5');
    expect(completed).toHaveBeenCalledWith('t1', 'bg1', 'shell', 'success', null, 'slept');

    // 0.2.109: BOTH results reach the client — terminality is not read from the
    // payload, and since agent-chat 0.4.0 a `result` closes a block, not the turn.
    // The continuation opens with a `turn_start`, and the stream ends once, on
    // generator exhaustion.
    const types = emitted.map((e) => e.type);
    expect(emitted.filter((e) => e.type === 'result').map((e) => e.sessionId)).toEqual([
      's-held',
      's-final',
    ]);
    const heldIdx = types.indexOf('result');
    const contIdx = types.indexOf('turn_start');
    expect(contIdx).toBeGreaterThan(types.indexOf('background_task_completed'));
    expect(contIdx).toBeGreaterThan(heldIdx);
    expect(types.filter((t) => t === 'done')).toEqual(['done']);
    expect(types[types.length - 1]).toBe('done');

    // The background_task_* events themselves DO reach the client (rendered as a panel).
    expect(emitted.filter((e) => e.type === 'background_task_started')).toHaveLength(1);
    expect(emitted.filter((e) => e.type === 'background_task_completed')).toHaveLength(1);

    // Held result still advances the session anchor; final result advances it again.
    expect(setSession).toHaveBeenCalledWith('t1', 's-held');
    expect(setSession).toHaveBeenCalledWith('t1', 's-final');
  });

  /**
   * 0.2.109 — every `result` stamps usage onto its OWN segment's anchor row.
   *
   * Whether a `result` is terminal is unknowable at the time it arrives, so no
   * `result` can be treated as "the closing one". Each segment (before the
   * park, the continuation) stamps the row it produced, so neither overwrites
   * the other — which is what agent-chat 0.4.0 shows live: a message's usage
   * is the sum over every `result` it received.
   */
  it('stamps each segment\'s usage onto its own anchor row', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'working ' },
      // Usage reaches the turn through `assistant_message`, which is what
      // `attachTurnUsage` ultimately stamps.
      { type: 'assistant_message', message: { usage: { inputTokens: 10, outputTokens: 5 } } },
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'build' },
      {
        type: 'result',
        sessionId: 's-held',
        usage: { inputTokens: 10, outputTokens: 5 },
        contextSize: 15,
        backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }],
      },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'exited 0' },
      { type: 'text_delta', text: 'done' },
      { type: 'assistant_message', message: { usage: { inputTokens: 20, outputTokens: 8 } } },
      {
        type: 'result',
        sessionId: 's-final',
        usage: { inputTokens: 20, outputTokens: 8 },
        contextSize: 28,
      },
    ];
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as {
      attachTurnUsage: (...a: unknown[]) => void;
    };
    const attach = vi.spyOn(cs, 'attachTurnUsage');

    await runAgentTurn(deps, makeInput());

    expect(attach).toHaveBeenCalledTimes(2);
    const calls = attach.mock.calls as Array<[string, number, { outputTokens: number }]>;
    expect(calls.map(([, , u]) => u.outputTokens)).toEqual([5, 8]);
    // Two different anchors — the continuation did not overwrite the first segment.
    expect(calls[0][1]).not.toBe(calls[1][1]);
  });

  /**
   * 2.1.51: the anchors belong to the turn. A merged turn that produces no main
   * assistant row (and no tool_result) has nothing to stamp — it must not land
   * its usage on the previous turn's row.
   */
  it('does not stamp a merged turn\'s usage onto the previous turn\'s row', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'first turn' },
      { type: 'assistant_message', message: { usage: { inputTokens: 10, outputTokens: 5 } } },
      { type: 'result', sessionId: 's1', usage: { inputTokens: 10, outputTokens: 5 }, contextSize: 15 },
    ];
    const { deps } = makeDeps();
    let drained = false;
    (deps.chatService as unknown as { popAllQueued: () => Array<{ prompt: string }> }).popAllQueued = () => {
      if (drained) return [];
      drained = true;
      // The merged turn yields a bare `result` — no text, no tool output.
      hoisted.events = [
        { type: 'assistant_message', message: { usage: { inputTokens: 20, outputTokens: 8 } } },
        { type: 'result', sessionId: 's2', usage: { inputTokens: 20, outputTokens: 8 }, contextSize: 28 },
      ];
      return [{ prompt: 'queued follow-up' }];
    };
    const attach = vi.spyOn(deps.chatService as unknown as { attachTurnUsage: (...a: unknown[]) => void }, 'attachTurnUsage');

    await runAgentTurn(deps, makeInput());

    expect(hoisted.executes).toHaveLength(2);
    const calls = attach.mock.calls as Array<[string, number, { outputTokens: number }]>;
    expect(calls.map(([, , u]) => u.outputTokens)).toEqual([5]);
  });

  /**
   * A task abandoned by cap expiry or abort NEVER receives
   * `background_task_completed` — the contract has no failed/aborted variant. Its
   * row would otherwise read `running` forever, so after a reload the panel would
   * assert something false rather than merely lose detail.
   */
  it('finalizes still-running background tasks once the generator is exhausted', async () => {
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 900' },
      // Generator ends with bg1 still in flight — no completion event ever comes.
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as {
      finalizeRunningBackgroundTasks: (...a: unknown[]) => void;
    };
    const finalize = vi.spyOn(cs, 'finalizeRunningBackgroundTasks');

    await runAgentTurn(deps, makeInput());

    expect(finalize).toHaveBeenCalledWith('t1');
  });
});

/**
 * The background-task family driven through the REAL `chat_background_task`
 * statements: the stubbed `chatService` above proves the calls, this proves
 * what the turn leaves in the table once it has closed.
 */
describe('runAgentTurn — background tasks persisted in chat_background_task', () => {
  let db: Database.Database;
  let real: ChatService;
  let threadId: string;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    real = new ChatService(db);
    threadId = real.createThread('t').id;
  });
  afterEach(() => db.close());

  /** The stub rig, with the background-task family routed to the real service. */
  const rig = () => {
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as Record<string, unknown>;
    cs.startBackgroundTask = real.startBackgroundTask.bind(real);
    cs.updateBackgroundTaskProgress = real.updateBackgroundTaskProgress.bind(real);
    cs.completeBackgroundTask = real.completeBackgroundTask.bind(real);
    cs.finalizeRunningBackgroundTasks = real.finalizeRunningBackgroundTasks.bind(real);
    const input = makeInput();
    input.thread = { ...input.thread, id: threadId } as AgentTurnInput['thread'];
    return { deps, input };
  };

  const rows = () =>
    db
      .prepare(`SELECT task_id, status FROM chat_background_task WHERE thread_id = ? ORDER BY task_id`)
      .all(threadId) as Array<{ task_id: string; status: string }>;

  it('[ac:ac-dwa-rownolegle-zadania-w-tle-w-jednej] two parallel background tasks of one turn are stored as two chat_background_task rows, each under its own taskId', async () => {
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'npm run build' },
      { type: 'background_task_started', taskId: 'bg2', taskType: 'monitor', description: 'watch logs' },
      { type: 'background_task_progress', taskId: 'bg2', taskType: 'monitor', description: 'still watching' },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success' },
      { type: 'background_task_completed', taskId: 'bg2', taskType: 'monitor', status: 'success' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, input } = rig();

    await runAgentTurn(deps, input);

    expect(rows()).toEqual([
      { task_id: 'bg1', status: 'success' },
      { task_id: 'bg2', status: 'success' },
    ]);
  });

  it('[ac:ac-zadanie-ktore-nigdy-nie-dostalo-backg] a background task that never got background_task_completed has an abandoned row once the turn closes', async () => {
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 900' },
      { type: 'background_task_started', taskId: 'bg2', taskType: 'shell', description: 'npm run build' },
      { type: 'background_task_completed', taskId: 'bg2', taskType: 'shell', status: 'success' },
      // The generator ends with bg1 still in flight — its completion never comes.
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, input } = rig();

    await runAgentTurn(deps, input);

    // Only the unsettled task is closed out; a real outcome is not overwritten.
    expect(rows()).toEqual([
      { task_id: 'bg1', status: 'abandoned' },
      { task_id: 'bg2', status: 'success' },
    ]);
  });

  it('[ac:ac-pole-outputfile-renderuje-sie-jako-ni] the app neither reads nor tails the file a background task names in outputFile — it stores the path only', async () => {
    const { default: fs } = await import('node:fs');
    const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-bg-output-'));
    const outputFile = path.join(dir, 'bg1.log');
    const MARKER = 'BG-OUTPUT-NEVER-READ-7f3a';
    fs.writeFileSync(outputFile, MARKER);
    // Every fs entry point that could read or follow the file. Spied through, so
    // the rest of the turn (config, prompt) still reads what it needs; only a call
    // naming THIS path counts.
    const spies = [
      vi.spyOn(fs, 'readFileSync'),
      vi.spyOn(fs, 'readFile'),
      vi.spyOn(fs, 'createReadStream'),
      vi.spyOn(fs, 'openSync'),
      vi.spyOn(fs, 'open'),
      vi.spyOn(fs, 'watch'),
      vi.spyOn(fs, 'watchFile'),
      vi.spyOn(fs.promises, 'readFile'),
      vi.spyOn(fs.promises, 'open'),
    ];
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'npm run build' },
      { type: 'background_task_progress', taskId: 'bg1', taskType: 'shell', description: 'building', outputFile },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success', outputFile },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, input } = rig();
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    let touched: unknown[][] = [];
    try {
      await runAgentTurn(deps, input);
      touched = spies.flatMap((spy) =>
        (spy.mock.calls as unknown[][]).filter((args) => String(args[0]) === outputFile),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    expect(touched).toEqual([]);
    // The path is kept as data, and the file's content is nowhere — not on the
    // stream, not in the stored task.
    const stored = real.listBackgroundTasks(threadId);
    expect(stored.map((t) => t.outputFile)).toEqual([outputFile]);
    expect(JSON.stringify(stored)).not.toContain(MARKER);
    expect(JSON.stringify(emitted)).not.toContain(MARKER);
  });
});

/**
 * 0.2.109 — end of turn is read from the class and position of events, never
 * from the `result` payload. A live subagent delegation keeps the run open
 * after a `result` that carries no `backgroundTasks` at all.
 */
/**
 * M05 — the SSE wire of `POST /api/chat`, driven end to end: the real route, the
 * real `runAgentTurn`, a scripted adapter generator. What the client receives is
 * read back off the response body as `(event, data)` frames.
 */
describe('POST /api/chat — the SSE stream of a turn (M05)', () => {
  type Frame = { event: string; data: Record<string, unknown> };
  const USAGE = { inputTokens: 10, outputTokens: 5 };
  const parseFrames = (body: string): Frame[] => {
    const frames: Frame[] = [];
    let name: string | null = null;
    for (const line of body.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice('event: '.length).trim();
      else if (line.startsWith('data: ') && name) {
        frames.push({ event: name, data: JSON.parse(line.slice('data: '.length)) });
        name = null;
      }
    }
    return frames;
  };

  const postChat = async (setup?: (deps: AgentTurnDeps) => void): Promise<Frame[]> => {
    const { default: express } = await import('express');
    const { default: request } = await import('supertest');
    const { chatRouter } = await import('./chat.js');
    const { deps } = makeDeps();
    setup?.(deps);
    const thread = makeInput().thread;
    const cs = deps.chatService as unknown as Record<string, unknown>;
    cs.getThreadMeta = (id: string) => (id === thread.id ? thread : null);
    cs.updateThreadSettings = () => thread;
    cs.clearQueued = () => [];
    (deps as unknown as Record<string, unknown>).agentCredentialService = { getDecrypted: () => null };
    const app = express().use(express.json()).use('/api/chat', chatRouter(deps));
    const res = await request(app).post('/api/chat').send({ prompt: 'hi', threadId: thread.id, model: 'opus-5.5' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    return parseFrames(res.text);
  };

  it('[ac:ac-event-result-niosacy-niepuste-backgro] a `result` carrying non-empty backgroundTasks does NOT close the SSE stream: the client gets the continuation turn (its turn_start and the following assistant blocks) in the same response', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Backgrounding a build. ' },
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'npm run build' },
      { type: 'result', sessionId: 's-held', usage: USAGE, contextSize: 15, backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'exited 0' },
      { type: 'text_delta', text: 'The build passed.' },
      { type: 'result', sessionId: 's-final', usage: USAGE, contextSize: 28 },
    ];

    const frames = await postChat();
    const names = frames.map((f) => f.event);

    const held = frames.findIndex((f) => f.event === 'result' && f.data.sessionId === 's-held');
    expect(held).toBeGreaterThanOrEqual(0);
    expect((frames[held]!.data.backgroundTasks as unknown[]).length).toBe(1);
    // After the held result, in the SAME response: the continuation's turn_start…
    const cont = names.indexOf('turn_start', held + 1);
    expect(cont).toBeGreaterThan(held);
    // …and the continuation's assistant blocks.
    const contText = frames.findIndex((f, i) => i > cont && f.event === 'text_delta' && f.data.text === 'The build passed.');
    expect(contText).toBeGreaterThan(cont);
    // The stream did not end on the held result: `done` comes once, last.
    expect(names.filter((n) => n === 'done')).toEqual(['done']);
    expect(names.indexOf('done')).toBeGreaterThan(contText);
  });

  it('[ac:ac-strumien-sse-tury-konczy-sie-dopiero] the SSE stream of a turn ends only once the adapter generator is exhausted (`event: done`), never on the first `result`; one stream may carry several `result` events', async () => {
    let generatorExhausted = false;
    hoisted.events = [
      { type: 'text_delta', text: 'one ' },
      { type: 'result', sessionId: 's1', usage: USAGE, contextSize: 15, backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
      { type: 'text_delta', text: 'two ' },
      { type: 'result', sessionId: 's2', usage: USAGE, contextSize: 20 },
      // A third segment after a `result` with no backgroundTasks — still the same stream.
      { type: 'text_delta', text: 'three' },
      { type: 'result', sessionId: 's3', usage: USAGE, contextSize: 25 },
    ];
    hoisted.beforeEvent = (event) => {
      if (event.type === 'result' && event.sessionId === 's3') generatorExhausted = true;
    };

    const frames = await postChat();
    const names = frames.map((f) => f.event);

    expect(frames.filter((f) => f.event === 'result').map((f) => f.data.sessionId)).toEqual(['s1', 's2', 's3']);
    // Nothing of the turn is lost after any `result`.
    const deltas = frames.filter((f) => f.event === 'text_delta').map((f) => f.data.text);
    expect(deltas).toEqual(['one ', 'two ', 'three']);
    // `done` is the last frame, and the generator had yielded its last event by then.
    expect(names.at(-1)).toBe('done');
    expect(names.filter((n) => n === 'done')).toHaveLength(1);
    expect(names.lastIndexOf('result')).toBeLessThan(names.indexOf('done'));
    expect(generatorExhausted).toBe(true);
  });

  it('[ac:ac-po-evencie-result-z-niepusta-kolejka-ser-4] the merged prompt from the queue runs the next adapter.execute iteration with resumeSessionId, in the same SSE response', async () => {
    const FIRST = [{ type: 'text_delta', text: 'first answer' }, { type: 'result', sessionId: 's-first', usage: USAGE }];
    const MERGED = [{ type: 'text_delta', text: 'merged answer' }, { type: 'result', sessionId: 's-merged', usage: USAGE }];
    hoisted.onExecute = (opts) => {
      hoisted.events = opts.prompt === 'queued one\n\n---\n\nqueued two' ? MERGED : FIRST;
    };
    hoisted.events = FIRST;

    const frames = await postChat((deps) => {
      let drained = false;
      (deps.chatService as unknown as { popAllQueued: () => Array<{ prompt: string }> }).popAllQueued = () => {
        if (drained) return [];
        drained = true;
        return [{ prompt: 'queued one' }, { prompt: 'queued two' }];
      };
    });

    // A second adapter.execute, fed the merged prompt and resuming the first iteration's session.
    expect(hoisted.executes).toHaveLength(2);
    expect(hoisted.executes[1]!.prompt).toBe('queued one\n\n---\n\nqueued two');
    expect(hoisted.executes[1]!.resumeSessionId).toBe('s-first');
    // Both iterations travel in ONE response: the merged turn's frames come
    // before the single `done` that closes it.
    const names = frames.map((f) => f.event);
    const firstText = frames.findIndex((f) => f.event === 'text_delta' && f.data.text === 'first answer');
    const mergedStart = frames.findIndex((f) => f.event === 'turn_start' && f.data.prompt === 'queued one\n\n---\n\nqueued two');
    const mergedText = frames.findIndex((f) => f.event === 'text_delta' && f.data.text === 'merged answer');
    expect(firstText).toBeGreaterThanOrEqual(0);
    expect(mergedStart).toBeGreaterThan(firstText);
    expect(mergedText).toBeGreaterThan(mergedStart);
    expect(names.filter((n) => n === 'done')).toEqual(['done']);
    expect(names.indexOf('done')).toBeGreaterThan(mergedText);
  });
});

describe('runAgentTurn — 0.2.109 delegation holds the turn open', () => {
  const DELEGATION: Array<Record<string, unknown>> = [
    { type: 'text_delta', text: 'Delegating. ' },
    { type: 'subagent_started', taskId: 'sub_1', description: 'Explore M05', toolUseId: 'tool_q' },
    // Byte-for-byte a terminal result — no backgroundTasks — but NOT the end.
    { type: 'result', sessionId: 's-parked', usage: { inputTokens: 5, outputTokens: 2 }, contextSize: 192 },
    { type: 'subagent_completed', taskId: 'sub_1', status: 'completed' },
    { type: 'text_delta', text: 'The subagent reported back.' },
    { type: 'result', sessionId: 's-final', usage: { inputTokens: 9, outputTokens: 4 }, contextSize: 210 },
  ];

  it('[ac:ac-event-result-bez-backgroundtasks-wyem] a result without backgroundTasks during a live delegation does not close the SSE stream', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    const result = await runAgentTurn(deps, input);

    const types = emitted.map((e) => e.type);
    // The wire of the brief: subagent_started, result, subagent_completed,
    // turn_start (continuation, same stream), …, result, done.
    expect(types.filter((t) => ['subagent_started', 'result', 'subagent_completed', 'turn_start', 'done'].includes(t as string))).toEqual([
      'subagent_started',
      'result',
      'subagent_completed',
      'turn_start',
      'result',
      'done',
    ]);
    expect(result.answer).toBe('The subagent reported back.');
  });

  it('[ac:ac-subagent-nigdy-nie-pojawia-sie-w-resu] the subagent never appears in result.backgroundTasks, and has its own lifecycle events', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    for (const r of emitted.filter((e) => e.type === 'result')) {
      expect((r.backgroundTasks as unknown[] | undefined) ?? []).toEqual([]);
    }
    expect(emitted.some((e) => String(e.type).startsWith('background_task_'))).toBe(false);
    expect(emitted.filter((e) => e.type === 'subagent_completed')).toHaveLength(1);
  });

  it('the continuation turn_start reuses the iteration ids and lands in the replay after the result', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    let replaySnapshot: Array<{ type: string }> = [];
    let replayTurnStart: Record<string, unknown> | null = null;
    hoisted.beforeEvent = (event) => {
      if (event.type === 'text_delta' && event.text === 'The subagent reported back.') {
        // Right before the continuation's first delta is consumed.
        const active = (deps.activeAdapters as Map<string, { replay: { events: Array<{ type: string }>; turnStart: Record<string, unknown> } }>).get('t1')!;
        replaySnapshot = [...active.replay.events];
        replayTurnStart = active.replay.turnStart;
      }
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    const cont = emitted.find((e) => e.type === 'turn_start')!;
    expect(cont.assistantMessageId).toBe(replayTurnStart!.assistantMessageId);
    expect(cont.userMessageId).toBe(replayTurnStart!.userMessageId);
    // The replay still carries the parked segment (result, subagent_completed)
    // for a joiner — the continuation belongs to the same user prompt.
    expect(replaySnapshot.map((e) => e.type)).toEqual(
      expect.arrayContaining(['subagent_started', 'result', 'subagent_completed']),
    );
  });

  it('withholds the continuation turn_start once a mid-turn user_message was pushed in the iteration', async () => {
    // agent-chat opened a fresh assistant message for the push under an id the
    // server never learns; a turn_start with the iteration's original id would
    // read there as "a turn already on disk" and tear the live stream down.
    hoisted.events = [
      { type: 'text_delta', text: 'Delegating. ' },
      { type: 'subagent_started', taskId: 'sub_1', description: 'Explore M05', toolUseId: 'tool_q' },
      { type: 'result', sessionId: 's-parked', usage: { inputTokens: 5, outputTokens: 2 }, contextSize: 192 },
      { type: 'user_message', text: 'pushed while parked', timestamp: Date.now() },
      { type: 'subagent_completed', taskId: 'sub_1', status: 'completed' },
      { type: 'text_delta', text: 'The subagent reported back.' },
      { type: 'result', sessionId: 's-final', usage: { inputTokens: 9, outputTokens: 4 }, contextSize: 210 },
    ];
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    expect(emitted.filter((e) => e.type === 'turn_start')).toHaveLength(0);
    expect(emitted.at(-1)?.type).toBe('done');
  });

  it('[ac:ac-watek-ktorego-tura-po-result-czeka-wy] a thread whose turn waits only on a delegation after result stays live (activeAdapters → isLive)', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    const liveAfterResult: boolean[] = [];
    let sawParkedResult = false;
    hoisted.beforeEvent = (event) => {
      if (sawParkedResult) liveAfterResult.push(deps.activeAdapters.has('t1'));
      if (event.type === 'result' && event.sessionId === 's-parked') sawParkedResult = true;
    };

    await runAgentTurn(deps, makeInput());

    expect(liveAfterResult.length).toBeGreaterThan(0);
    expect(liveAfterResult.every(Boolean)).toBe(true);
    expect(deps.activeAdapters.has('t1')).toBe(false);
  });

  it('[ac:ac-w-watku-dziecku-zywa-delegacja-do-sub] in a child thread (runTransagent) a live delegation keeps the turn open after result', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { parentThreadId: string | null }).parentThreadId = 'parent-1';

    const result = await runAgentTurn(deps, input);

    // The bubble's summary is the text after the delegation — i.e. taken once
    // the generator is exhausted, not at the first `result`.
    expect(result.answer).toBe('The subagent reported back.');
    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBe(true);
  });

  it('[ac:ac-zadanie-ask-pozostaje-otwarte-dopoki] a pages_reader turn stays open while its delegation lives', async () => {
    hoisted.events = DELEGATION;
    const { deps } = makeDeps();
    let settled = false;
    const settledAtEvent: boolean[] = [];
    hoisted.beforeEvent = () => settledAtEvent.push(settled);
    const input = { ...makeInput(), timeoutMs: 15 * 60_000 };
    (input.thread as { contextType: string }).contextType = 'pages_reader';

    const result = await runAgentTurn(deps, input).then((r) => {
      settled = true;
      return r;
    });

    expect(settledAtEvent.every((s) => s === false)).toBe(true);
    expect(result.answer).toBe('The subagent reported back.');
  });

  it('closes still-running delegations as abandoned once the generator is exhausted', async () => {
    hoisted.events = [
      { type: 'subagent_started', taskId: 'sub_1', description: 'x' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as { finalizeRunningSubagentTasks: (...a: unknown[]) => void };
    const finalize = vi.spyOn(cs, 'finalizeRunningSubagentTasks');

    await runAgentTurn(deps, makeInput());

    expect(finalize).toHaveBeenCalledWith('t1');
  });

  describe('hold expiry', () => {
    const expired = (events: Array<Record<string, unknown>>) => [
      ...events,
      { type: 'error', error: new AdapterBackgroundHoldExpiredError('claude-code', 300_000), phase: 'runtime' },
    ];

    it('[ac:ac-delegacja-trwajaca-dluzej-niz-cap-hol] a delegation that outlives the cap ends the turn with BACKGROUND_HOLD_EXPIRED, with no background task in the turn', async () => {
      hoisted.events = expired([
        { type: 'subagent_started', taskId: 'sub_1', description: 'slow' },
        { type: 'result', sessionId: 's1' },
      ]);
      const { deps } = makeDeps();

      await expect(runAgentTurn(deps, makeInput())).rejects.toMatchObject({
        code: 'BACKGROUND_HOLD_EXPIRED',
      });
    });

    it('[ac:ac-przekroczenie-capa-oczekiwania-na-zad] background tasks outliving the hold cap end the turn with a terminal error carrying AdapterBackgroundHoldExpiredError as BACKGROUND_HOLD_EXPIRED', async () => {
      hoisted.events = expired([
        { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 900' },
        { type: 'result', sessionId: 's1', backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
      ]);
      const { deps } = makeDeps();
      const emitted: Array<Record<string, unknown>> = [];
      const input = makeInput();
      input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

      await expect(runAgentTurn(deps, input)).rejects.toMatchObject({
        name: 'AgentTurnError',
        code: 'BACKGROUND_HOLD_EXPIRED',
      });

      // One typed error frame on the wire, carrying the hold-expiry code…
      const errors = emitted.filter((e) => e.type === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ code: 'BACKGROUND_HOLD_EXPIRED' });
      expect(errors[0]!.error).toContain('1 background task(s)');
      // …and it is terminal: nothing but `done` follows it.
      expect(emitted.slice(emitted.indexOf(errors[0]!) + 1).map((e) => e.type)).toEqual(['done']);
    });

    it('[ac:ac-komunikat-wygasniecia-holdu-podaje-li] the message counts abandoned delegations from subagent_started minus subagent_completed', async () => {
      hoisted.events = expired([
        { type: 'subagent_started', taskId: 'sub_1', description: 'a' },
        { type: 'subagent_started', taskId: 'sub_2', description: 'b' },
        { type: 'subagent_started', taskId: 'sub_3', description: 'c' },
        { type: 'subagent_completed', taskId: 'sub_2', status: 'completed' },
        { type: 'result', sessionId: 's1' },
      ]);
      const { deps } = makeDeps();

      const err = await runAgentTurn(deps, makeInput()).catch((e: Error) => e);

      expect((err as Error).message).toContain('2 subagent delegation(s)');
      expect((err as Error).message).not.toContain('background task');
    });

    it('names each non-empty registry separately, never a sum', async () => {
      hoisted.events = expired([
        { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep' },
        { type: 'subagent_started', taskId: 'sub_1', description: 'a' },
        { type: 'result', sessionId: 's1', backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
      ]);
      const { deps } = makeDeps();

      const err = await runAgentTurn(deps, makeInput()).catch((e: Error) => e);

      expect((err as Error).message).toContain('1 background task(s) and 1 subagent delegation(s)');
    });

    it('[ac:ac-komunikat-wygasniecia-holdu-przy-obu] with both registries empty the message carries no count', async () => {
      hoisted.events = expired([{ type: 'result', sessionId: 's1' }]);
      const { deps } = makeDeps();

      const err = await runAgentTurn(deps, makeInput()).catch((e: Error) => e);

      expect((err as Error).message).toBe('background hold expired after 300000ms with no recognized cause');
      // The only number is the cap itself — no task or delegation count.
      expect((err as Error).message.replace('300000ms', '')).not.toMatch(/\d/);
    });
  });
});

describe('runAgentTurn — 0.2.50 turn-lifecycle contract', () => {
  /**
   * 2.1.51: `adapter_ready` is forwarded live and never replayed. The wire copy
   * carries the adapter name only — `sdkConfig` holds `custom_env` with a
   * decrypted API key.
   */
  it('forwards adapter_ready live as a name-only frame and keeps it out of the replay', async () => {
    hoisted.events = [
      {
        type: 'adapter_ready',
        adapter: 'claude-code',
        sdkConfig: { custom_env: { ANTHROPIC_API_KEY: 'sk-ant-super-secret' } },
      },
      { type: 'text_delta', text: 'hi' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const activeAdapters = new Map();
    (deps as unknown as { activeAdapters: Map<string, unknown> }).activeAdapters = activeAdapters;
    let replaySnapshot: Array<Record<string, unknown>> = [];
    hoisted.beforeEvent = () => {
      const active = activeAdapters.get('t1') as { replay: { events: unknown[] } } | undefined;
      if (active) replaySnapshot = active.replay.events as Array<Record<string, unknown>>;
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);
    hoisted.beforeEvent = null;

    const ready = emitted.filter((e) => e.type === 'adapter_ready');
    expect(ready).toEqual([{ type: 'adapter_ready', adapter: 'claude-code' }]);
    // Before the first text of the turn, never after it.
    expect(emitted.indexOf(ready[0]!)).toBeLessThan(emitted.findIndex((e) => e.type === 'text_delta'));
    expect(JSON.stringify(emitted)).not.toContain('sk-ant-super-secret');
    expect(replaySnapshot.some((e) => e.type === 'adapter_ready')).toBe(false);
  });

  /**
   * A refusal the adapter DELIVERS (`AdapterToolPolicyError`) is still exactly
   * `error` + `done` on the wire: the held `adapter_ready` is dropped.
   */
  it('[ac:ac-odmowa-polityki-narzedzi-produkuje-st] a tool-policy refusal (error, phase init) is a stream of one error and done, with no adapter_ready and no result', async () => {
    hoisted.events = [
      { type: 'adapter_ready', adapter: 'claude-code', sdkConfig: {} },
      {
        type: 'error',
        error: new AdapterToolPolicyError('claude-code', {
          unenforceable: ['shell'],
          unknownGroups: [],
          enforceable: [],
        }),
        phase: 'init',
      },
    ];
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await expect(runAgentTurn(deps, input)).rejects.toMatchObject({ code: 'TOOL_POLICY_REFUSED' });

    // `connected` is the transport's opening frame, not a turn event. Exactly one
    // `error` and `done` — so neither `adapter_ready` nor `result` is on the wire.
    expect(emitted.map((e) => e.type).filter((t) => t !== 'connected')).toEqual(['error', 'done']);
    expect(emitted.find((e) => e.type === 'error')).toMatchObject({ code: 'TOOL_POLICY_REFUSED' });
  });

  /**
   * `sdkConfig` is library-owned: it carries the whole host `process.env`
   * (under `env`), `custom_env` with a DECRYPTED api key, MCP server configs
   * with their own env, and whatever a future library release adds. Neither the
   * `[agent] adapter ready` line (every mode) nor the dev console observer may
   * print any of it — only the allow-listed projection.
   */
  describe('adapter_ready sdkConfig never leaks a secret into the server log', () => {
    const sdkConfigFixture = {
      model: 'claude-x',
      cwd: '/w',
      env: {
        DATABASE_URL: 'postgres://u:pw-db-secret@h/db',
        GH_PAT: 'ghp_gh-secret',
        OPENAI_KEY: 'sk-openai-secret',
        PATH: '/usr/bin',
      },
      custom_env: { ANTHROPIC_API_KEY: 'sk-ant-super-secret' },
      mcpServers: { c4s: { command: 'node', env: { TOKEN: 'mcp-secret' } } },
      somethingNew: { nested: 'future-secret' },
    };
    const forbidden = [
      'pw-db-secret',
      'ghp_gh-secret',
      'sk-openai-secret',
      'sk-ant-super-secret',
      'mcp-secret',
      'future-secret',
      'DATABASE_URL',
      'GH_PAT',
      'OPENAI_KEY',
    ];
    const required = ['claude-x', '/w', 'c4s', 'ANTHROPIC_API_KEY'];

    async function captureTurnOutput(consoleObserver: AgentTurnInput['consoleObserver']): Promise<string> {
      hoisted.events = [
        { type: 'adapter_ready', adapter: 'claude-code', sdkConfig: sdkConfigFixture },
        // A real `result` carries `usage`; the dev observer prints it.
        { type: 'result', sessionId: 's1', usage: { inputTokens: 1, outputTokens: 1 } },
      ];
      const { deps } = makeDeps();
      const captured: string[] = [];
      const record = (...args: unknown[]): void => {
        captured.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
      };
      const spies = [
        vi.spyOn(console, 'info').mockImplementation(record),
        vi.spyOn(console, 'log').mockImplementation(record),
        vi.spyOn(console, 'warn').mockImplementation(record),
        vi.spyOn(console, 'error').mockImplementation(record),
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
          captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
          return true;
        }),
      ];
      try {
        const input = makeInput();
        input.consoleObserver = consoleObserver;
        await runAgentTurn(deps, input);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      return captured.join('\n');
    }

    function expectNoLeak(all: string): void {
      for (const needle of forbidden) expect(all).not.toContain(needle);
      // The allowed diagnosis still shows: model, cwd, MCP server NAME and the
      // custom_env variable NAME (which vars were set is not itself the secret).
      for (const needle of required) expect(all).toContain(needle);
    }

    it('prod (consoleObserver: null): logs only the allow-listed projection', async () => {
      expectNoLeak(await captureTurnOutput(null));
    });

    it('dev (buildConsoleObserver("dev")): the observer does not print adapter_ready either', async () => {
      const observer = buildConsoleObserver('dev');
      expect(observer).not.toBeNull();
      expectNoLeak(await captureTurnOutput(observer));
    });
  });

  /**
   * A `warning` arriving AFTER the final `result` is legal: its position on the
   * stream carries no meaning. It must be accepted normally rather than treated
   * as a protocol error or as a second end-of-turn.
   */
  it('[ac:ac-zdarzenie-warning-ktore-przyszlo-po-o] a warning that arrives after the terminal result is persisted in the thread, not rejected and not a second end of turn', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
      { type: 'warning', message: 'scope degraded to soft enforcement' },
    ];
    const { deps, messages } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    // Resolves — no protocol error is thrown for the late event.
    const result = await runAgentTurn(deps, input);

    expect(result.answer).toBe('answer');
    // Persisted as its own `warning` row of the thread, after the answer.
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'warning']);
    expect(emitted.filter((e) => e.type === 'warning')).toHaveLength(1);
    // Neither a protocol error nor an end of turn: no `error` event, and the
    // stream's single `done` comes after the warning, not before it.
    expect(emitted.filter((e) => e.type === 'error')).toHaveLength(0);
    const types = emitted.map((e) => e.type);
    expect(types.filter((t) => t === 'done')).toHaveLength(1);
    expect(types.indexOf('warning')).toBeLessThan(types.indexOf('done'));
  });

  /**
   * `flush` is side-band too: an empty-payload context-compaction boundary. It
   * must not crash the loop and must not end the turn.
   */
  it('tolerates a flush event mid-turn without ending the turn', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'before ' },
      { type: 'flush' },
      { type: 'text_delta', text: 'after' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    const result = await runAgentTurn(deps, makeInput());

    expect(result.answer).toBe('before after');
  });

  /**
   * `UnifiedEvent` grows between library releases. An unknown member must be an
   * inert no-op, not an exception thrown from inside the turn loop.
   */
  it('ignores an unknown future event type instead of throwing', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'ok' },
      { type: 'hold_heartbeat', heldForMs: 1000 },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toMatchObject({ answer: 'ok' });
  });

  /**
   * A mid-turn push is persisted where the ADAPTER emitted `user_message`, not
   * where `pushMessage()` was called. The two differ: the SDK accepts the push
   * immediately but only surfaces the message once it actually reaches the
   * model. Ordering by the call site would leave the thread's row order
   * disagreeing with the order the model saw them in.
   */
  it('[ac:ac-wiadomosc-dostarczona-mid-turn-jest-p] persists a mid-turn user_message in STREAM order, not push order', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'first half ' },
      // The push happened earlier; the adapter surfaces it HERE.
      { type: 'user_message', text: 'pushed mid-turn', timestamp: Date.now() },
      { type: 'text_delta', text: 'second half' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const roles = messages.map((m) => m.role);
    const userIdx = roles.lastIndexOf('user');
    const assistantIdxs = roles.flatMap((r, i) => (r === 'assistant' ? [i] : []));
    // The pushed user row sits BETWEEN the two assistant blocks — i.e. exactly
    // where the adapter emitted it, not before the turn's first text.
    expect(assistantIdxs.some((i) => i < userIdx)).toBe(true);
    expect(assistantIdxs.some((i) => i > userIdx)).toBe(true);
  });

  /**
   * `pages_reader` (2.1.176: the retired `ask`, M02 `6exnmup9` `Zadania w tle:
   * wyłączone`) is headless and blocks its HTTP request until the turn ends — there
   * is no UI in which a hold could be shown, so background work is switched off.
   */
  it('[section:6exnmup9] disallows background bash for a pages_reader turn', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { contextType: string }).contextType = 'pages_reader';

    await runAgentTurn(deps, input);

    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBe(true);
  });

  /**
   * A transagent bubble must stay blocking and terminal — detach mode is
   * deliberately absent in v1. Without this flag a child's `result` could carry
   * `backgroundTasks` and break that decision as a side effect of the upgrade.
   */
  it('[ac:ac-w-watku-dziecku-parent-thread-id-is-n] disallows background bash for a child thread regardless of context type', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { parentThreadId: string | null }).parentThreadId = 'parent-1';

    await runAgentTurn(deps, input);

    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBe(true);
  });

  /**
   * 0.2.53: a top-level chat turn keeps background work available only where the
   * project left `agent.disableDirectFilesystemAccess` off. With the flag on —
   * the DEFAULT — the `shell` group is denied, so a background shell is not a
   * capability this turn has, and starting one is blocked at the source rather
   * than failing later.
   */
  /**
   * 2.1.193 (M44 `3f5ej79s`, "Tura zlecona"): the process that delegates a turn
   * switches background tasks off by the server function's parameter — in every
   * turn delegated by `runTransagent`, whatever the row and the FS posture, so
   * `result` never carries `backgroundTasks` and no `background_task_*` arises.
   */
  it('[ac:ac-w-turze-zleconej-przez-runtransagent] disallows background bash in a turn delegated by runTransagent, beyond the row', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();
    const input = makeInput();
    (input.thread as { delegatedBy: string | null }).delegatedBy = 'ws/proj/caller';
    (input as { disableBackgroundTasks?: boolean }).disableBackgroundTasks = true;

    await runAgentTurn(deps, input);

    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBe(true);
  });

  it('leaves background bash enabled for a top-level chat turn when direct FS access is allowed', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBeUndefined();
  });

  it('disallows background bash for a top-level chat turn under the default posture', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    const cfg = hoisted.lastExecute?.architectureConfig as Record<string, unknown>;
    expect(cfg.claude_disallowBackgroundBash).toBe(true);
  });
});

/**
 * 0.2.50 — the replay buffer is unbounded RAM held for the whole turn, and a
 * turn that reads many large files can push tens of MB of `tool_result`
 * summaries through it.
 */
describe('runAgentTurn — replay buffer byte budget', () => {
  /** One 1 MB tool_result payload; five of them clear the 4 MB budget. */
  const bigResult = (id: string) => ({
    type: 'tool_result',
    toolUseId: id,
    toolName: 'Read',
    summary: 'x'.repeat(1024 * 1024),
    isSubagent: false,
  });

  it('[ac:ac-bufor-replay-przekraczajacy-budzet-ba] degrades the oldest tool_result entries to a header instead of dropping them', async () => {
    const toolUse = (id: string) => ({ type: 'tool_use', toolUseId: id, toolName: 'Read', input: {}, isSubagent: false });
    hoisted.events = [
      toolUse('tu-1'),
      bigResult('tu-1'),
      toolUse('tu-2'),
      bigResult('tu-2'),
      toolUse('tu-3'),
      bigResult('tu-3'),
      toolUse('tu-4'),
      bigResult('tu-4'),
      toolUse('tu-5'),
      bigResult('tu-5'),
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const activeAdapters = new Map();
    (deps as unknown as { activeAdapters: Map<string, unknown> }).activeAdapters = activeAdapters;

    let replaySnapshot: Array<Record<string, unknown>> = [];
    hoisted.beforeEvent = () => {
      const active = activeAdapters.get('t1') as { replay: { events: unknown[] } } | undefined;
      if (active) replaySnapshot = active.replay.events as Array<Record<string, unknown>>;
    };

    await runAgentTurn(deps, makeInput());
    hoisted.beforeEvent = null;

    const toolResults = replaySnapshot.filter((e) => e.type === 'tool_result');
    // NOTHING is removed — a dropped `tool_result` would leave the paired
    // `tool_use` card spinning forever in a joiner's reducer, because the card
    // closes on the RESULT. Degraded still closes it, just without a body.
    expect(toolResults).toHaveLength(5);

    const degraded = toolResults.filter((e) => e.truncated === true);
    expect(degraded.length).toBeGreaterThan(0);
    // A degraded entry loses its PAYLOAD and keeps every routing field. Dropping
    // `isSubagent`/`subagentTaskId` would make a joiner append a subagent's
    // result to the main transcript and leave the subagent card spinning — the
    // very failure degradation exists to prevent — and dropping `isError` would
    // replay a failed tool as a successful one.
    for (const entry of degraded) {
      expect(entry.toolUseId).toBeTruthy();
      expect(entry.summary).toBe('');
      expect(entry).toHaveProperty('isSubagent');
    }
    // 2.1.51: the header names the tool — taken from the paired `tool_use`,
    // since the adapter's `tool_result` carries no name.
    expect(degraded[0]!.toolName).toBe('Read');
    // Oldest-first: the newest result is the one a joiner most likely still wants.
    expect(toolResults[0].truncated).toBe(true);
    expect(toolResults[toolResults.length - 1].truncated).toBeUndefined();
  });

  /**
   * Degrading the replay buffer must never reach into what gets PERSISTED.
   *
   * The whole design rests on "the full content stays recoverable from
   * `chat_message` after the turn". `emit` runs before the persistence switch
   * and degradation mutates in place, so buffering the live object would let a
   * budget overflow blank the very row that makes the degradation safe — the
   * cap would quietly destroy the copy it promises to fall back on.
   */
  it('never lets replay degradation blank the persisted tool_result row', async () => {
    // A SINGLE result larger than the whole budget is the case that bites:
    // degrading every older entry still leaves the buffer over, so the sweep
    // reaches the newest entry — the one the persistence switch has not read
    // yet. Five 1MB results do NOT reproduce it: degrading the first is enough
    // to get back under, so the newest is never touched.
    const payload = 'y'.repeat(5 * 1024 * 1024);
    hoisted.events = [
      { type: 'tool_result', toolUseId: 'tu-1', toolName: 'Read', summary: payload, isSubagent: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    // `messages` drops `content`; the row store keeps it, and content is the
    // whole point here.
    const stored = (
      deps.chatService as unknown as { getMessages: () => Array<{ role: string; content: string }> }
    ).getMessages();
    const rows = stored.filter((m) => m.role === 'tool_result');
    expect(rows).toHaveLength(1);
    // Every persisted row still carries its full body, however hard the replay
    // buffer had to degrade to stay under budget.
    for (const row of rows) {
      const parsed = JSON.parse(row.content) as { summary?: string };
      expect(parsed.summary).toBeTruthy();
      expect(parsed.summary).toHaveLength(payload.length);
    }
  });
});

/**
 * C21 — the adapter's `warning` event is the ONLY channel reporting a weakened
 * runtime guarantee: an FS scope that fell back from a hard OS sandbox to a soft
 * one, an execute param this architecture ignores. It used to reach a
 * `console.warn` on the server and nothing else — forwarded over SSE, but
 * swallowed by a client with no branch for it, absent from the replay buffer and
 * never written to history. A security notice nobody can see is not a notice.
 */
describe('runAgentTurn — adapter warnings reach the user (C21)', () => {
  it('[ac:ac-zdarzenie-warning-z-adaptera-jest-for] persists a warning as its own complete row, forwards it to the client and keeps it in the replay buffer', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Starting. ' },
      { type: 'warning', message: 'filesystem scope degraded to soft enforcement' },
      { type: 'text_delta', text: 'Done.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();
    // The buffer dies with the turn's registry entry, so read it while the turn
    // is still running — right before its last event.
    let replayed: Array<Record<string, unknown>> = [];
    hoisted.beforeEvent = (event) => {
      if (event.type !== 'result') return;
      const active = (deps.activeAdapters as Map<string, { replay: { events: Array<Record<string, unknown>> } }>).get('t1')!;
      replayed = [...active.replay.events];
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    const warnings = messages.filter((m) => m.role === 'warning');
    expect(warnings).toHaveLength(1);

    // Content is `{ message }`, not `{ text }` — the row is a warning, not prose.
    const row = (deps.chatService as unknown as { getMessages: () => Array<{ role: string; content: string }> })
      .getMessages()
      .find((r) => r.role === 'warning');
    expect(JSON.parse(row!.content)).toEqual({
      message: 'filesystem scope degraded to soft enforcement',
    });

    // It still reaches the live client too.
    expect(emitted.filter((e) => e.type === 'warning')).toHaveLength(1);
    // And a joiner gets it from the replay buffer, like every other turn event.
    expect(replayed.filter((e) => e.type === 'warning')).toEqual([
      { type: 'warning', message: 'filesystem scope degraded to soft enforcement' },
    ]);
  });

  it('lands between the assistant blocks it interrupted, not after the turn', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Before. ' },
      { type: 'warning', message: 'execute param ignored by this architecture' },
      { type: 'text_delta', text: 'After.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();

    await runAgentTurn(deps, makeInput());

    // The preceding assistant buffer is flushed first, so ordering in history
    // matches when the guarantee actually weakened.
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'warning', 'assistant']);
    expect(messages[1]!.text).toBe('Before. ');
    expect(messages[3]!.text).toBe('After.');
  });
});

/**
 * Brief `0-2-35-to-next` — a failed MCP mount must be loud and fatal.
 *
 * The production signature these pin: `tool_use` and `tool_result` in the same
 * second, `{"summary":"(mcp__brief-tools__update_brief completed with no
 * output)"}`, the handler never entered, and nobody — model or user — told
 * anything. The SDK swallows a rejected `connect()` and advertises the server
 * anyway, so the turn has to notice on its own.
 */
describe('runAgentTurn — mounting is loud (0-2-35-to-next)', () => {
  /** Marks every mounted server bound, as a healthy SDK connect would. */
  function bindAll(opts: Record<string, unknown>): void {
    for (const config of Object.values((opts.mcpServers ?? {}) as Record<string, { instance?: unknown }>)) {
      const instance = config.instance as { server?: { transport?: unknown } } | undefined;
      if (instance) instance.server = { transport: {} };
    }
  }

  /** Binds everything EXCEPT `except` — one server dark among healthy ones. */
  function bindAllExcept(except: string) {
    return (opts: Record<string, unknown>): void => {
      const servers = (opts.mcpServers ?? {}) as Record<string, { instance?: unknown }>;
      for (const [name, config] of Object.entries(servers)) {
        const instance = config.instance as { server?: { transport?: unknown } } | undefined;
        if (instance) instance.server = { transport: name === except ? undefined : {} };
      }
    };
  }

  /** A turn whose single MCP call comes back with nothing — the observed defect. */
  function emptyMcpCallEvents(toolName = 'mcp__plan-tools__update_plan') {
    return [
      { type: 'tool_use', toolName, toolUseId: 'u1', input: {} },
      {
        type: 'tool_result',
        toolUseId: 'u1',
        summary: `(${toolName} completed with no output)`,
        isError: false,
      },
      { type: 'result', sessionId: 's1' },
    ];
  }

  it('an empty MCP tool_result with every server unbound kills the turn (signature B)', async () => {
    hoisted.events = emptyMcpCallEvents();
    // No onExecute: nothing ever binds, exactly like a whole set going dark.
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).rejects.toThrow(/whole mounted set is dark/i);
  });

  it('distinguishes ONE dark server from the whole set going dark (signature A vs B)', async () => {
    hoisted.events = emptyMcpCallEvents();
    hoisted.onExecute = bindAllExcept('plan-tools');
    const { deps } = makeDeps();

    // Signature A names the single server and says the others mounted cleanly —
    // the "indistinguishable from the outside" half of the defect.
    const err = await runAgentTurn(deps, makeInput()).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/"plan-tools" is advertised but never bound/);
    expect((err as Error).message).toMatch(/other server\(s\) mounted cleanly/);
    expect((err as Error).message).not.toMatch(/whole mounted set is dark/i);
  });

  it('blames the server the call named, not a healthy bystander', async () => {
    // An empty result from brief-tools says nothing about release-tools. Blaming
    // a bystander is how this failure stayed unreadable in the first place.
    hoisted.events = emptyMcpCallEvents('mcp__c4s-tools__ask');
    hoisted.onExecute = bindAllExcept('plan-tools');
    const { deps } = makeDeps();

    // plan-tools is dark, but the call went to c4s-tools, which is bound.
    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('survives the SDK tearing its transports down while events still drain', async () => {
    // `Query.cleanup()` closes every sdk transport and clears the map, so after
    // a query ends EVERY instance reads as unbound. A late empty tool_result
    // must not be mistaken for a total mount failure and kill a turn that
    // already succeeded.
    hoisted.events = emptyMcpCallEvents();
    hoisted.onExecute = bindAll;
    // The call is issued while everything is bound; the SDK tears the transports
    // down before its result reaches us.
    hoisted.beforeEvent = (event, opts) => {
      if (event.type !== 'tool_result') return;
      for (const config of Object.values((opts.mcpServers ?? {}) as Record<string, { instance?: unknown }>)) {
        const instance = config.instance as { server?: { transport?: unknown } } | undefined;
        if (instance?.server) instance.server.transport = undefined;
      }
    };
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('a blank summary is not the no-output placeholder', async () => {
    // `tool_result.summary` carries the tool's full content and can legitimately
    // be empty; only the synthesized placeholder means "the handler never ran".
    hoisted.events = [
      { type: 'tool_use', toolName: 'mcp__plan-tools__update_plan', toolUseId: 'u1', input: {} },
      { type: 'tool_result', toolUseId: 'u1', summary: '', isError: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('the error reaches the client as an `error` event, not just as a rejection', async () => {
    hoisted.events = emptyMcpCallEvents();
    const { deps } = makeDeps();
    const events: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => events.push(e as unknown as Record<string, unknown>);

    await runAgentTurn(deps, input).catch(() => {});

    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(String(errorEvent?.error)).toMatch(/MCP mount failed/);
  });

  it('leaves a healthy turn alone — bound servers, empty result, no abort', async () => {
    // An empty result with LIVE bindings is not a mount failure. Per-call
    // observability is deliberately another brief's subject; this must not
    // become a second, speculative failure mode.
    hoisted.events = emptyMcpCallEvents();
    hoisted.onExecute = bindAll;
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('never probes a healthy turn that makes no MCP call', async () => {
    // sdk-type servers connect lazily, so "unbound" is normal until a call has
    // to reach one. A turn with no MCP traffic must never trip the guard.
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('a non-MCP tool returning no output is not a mount failure', async () => {
    hoisted.events = [
      { type: 'tool_use', toolName: 'Bash', toolUseId: 'u1', input: {} },
      { type: 'tool_result', toolUseId: 'u1', summary: '(Bash completed with no output)', isError: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toBeDefined();
  });

  it('refuses to mount the same McpServer instance twice in one turn', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    // A memoizing factory: one instance handed out under two names. Mounting it
    // twice is the 'Already connected to a transport' rejection the SDK hides.
    const shared = { server: {} };
    // 2.2.8 (M44 `3f5ej79s`): a server is mounted only when one of its tools passes the
    // turn's cell filter, so each entry declares a read with a host record.
    (deps.pluginHost as unknown as { buildMcpServers: () => unknown }).buildMcpServers = () => [
      { name: 'entity-tools', server: { config: { type: 'sdk', name: 'entity-tools', instance: shared }, tools: declaredTools('entity-tools', ['get_entities']) } },
      { name: 'release-tools', server: { config: { type: 'sdk', name: 'release-tools', instance: shared }, tools: declaredTools('release-tools', ['release_diff']) } },
    ];

    await expect(runAgentTurn(deps, makeInput())).rejects.toThrow(
      /SAME instance already mounted|already returned for another server/i,
    );
  });

  it('releases the thread when the mount fails — no 409 wedge, no pinned context', async () => {
    // The register/release pair now spans exactly one try/finally, so a throw
    // during setup can no longer strand an `activeAdapters` entry. A stranded
    // entry means `POST /api/chat` answers 409 STREAM_IN_PROGRESS for that
    // thread and `hasInFlightTurn()` pins the ProjectContext — until restart.
    hoisted.events = emptyMcpCallEvents();
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput()).catch(() => {});

    expect(deps.activeAdapters.size).toBe(0);
  });
});

/**
 * Brief `0-2-35-to-next` item 2 — L3's "the profile is the only hard gate" has
 * to be true of the WHOLE server map. The six inline servers used to be written
 * in after `gateServers` had run.
 */
describe('runAgentTurn — the profile gate covers the inline servers too', () => {
  async function mountedFor(contextType: string, patchPath: string | null = null): Promise<string[]> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(contextType));
    // The rig is built without a workspace, and workspace-tools mounts only when
    // one is present — supply it, since it is the server these tests are about.
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({
      projects: [],
    });
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = contextType;
    (input.thread as unknown as { patchPath: string | null }).patchPath = patchPath;
    await runAgentTurn(deps, input);
    return Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>).sort();
  }

  it('keeps the inline servers a profile admits — they pass THROUGH the gate, not around it', async () => {
    // Every inline tool's catalog opClass matches the coarse flag that mounts
    // its server, so routing them through the gate drops nothing.
    expect(await mountedFor('chat')).toEqual(
      ['c4s-tools', 'plan-tools', 'skill-tools', 'transagent-tools', 'workspace-tools'].sort(),
    );
  });

  it('0.2.36: skill-tools mounts in ALL FOUR context types, `codebase_chat` included', async () => {
    // The one server with no `ctx.mcp.*` dimension behind it and no catalog row.
    // `codebase_chat` is the case that matters: that frame runs with the FS built-ins off,
    // so `load_skill_file` is its ONLY route to the brief-authoring skill.
    for (const contextType of ['chat', 'codebase_chat', 'patch', 'pages_reader']) {
      expect(await mountedFor(contextType)).toContain('skill-tools');
    }
  });

  it('[ac:ac-w-watku-context-type-brief-serwer-ski] a brief thread mounts skill-tools and advertises load_skill_file while its FS built-ins are denied — the one route to a style\'s workflows/brief.md', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    // Even a project that ALLOWS direct FS access gets no built-ins in a brief thread.
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const { deps } = makeDeps('codebase');
    const input = makeInput();
    (input.thread as unknown as { contextType: string; briefPath: string }).contextType = 'codebase_chat';
    (input.thread as unknown as { contextType: string; briefPath: string }).briefPath = 'b.md';

    await runAgentTurn(deps, input);

    // No built-ins: Read/Glob/Grep (file-read) are off in this frame…
    expect(hoisted.lastExecute?.keepToolGroups as string[]).not.toContain('file-read');
    // …and skill-tools is mounted all the same, its tool named in the inventory.
    expect(Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>)).toContain('skill-tools');
    expect(String(hoisted.lastExecute?.systemPrompt)).toContain('<mcp name="skill-tools">load_skill_file</mcp>');
  });

  it('[ac:ac-w-turze-wewnetrznej-list-skills-nie-j] [ac:ac-w-turze-wewnetrznej-load-skill-file-j] 0.2.99: the turn gets load_skill_file and never list_skills, in every context type', async () => {
    // Mounting is per-server: a `list_skills` on the turn's skill-tools would reach
    // all four types at once, and the turn already has `<available_skills>`.
    for (const contextType of ['chat', 'codebase_chat', 'patch', 'pages_reader']) {
      expect(await mountedFor(contextType)).toContain('skill-tools');
      const prompt = String(hoisted.lastExecute?.systemPrompt);
      expect(prompt).toContain('<mcp name="skill-tools">load_skill_file</mcp>');
      expect(prompt).not.toContain('list_skills');
      expect(JSON.stringify(hoisted.lastExecute?.allowedTools ?? [])).not.toContain('list_skills');
    }
  });

  it('workspace-tools survives the gate for every profile — list_projects is read-class; 2.1.57: brief included (M44 row); 2.1.151: codebase_chat', async () => {
    for (const contextType of ['chat', 'pages_reader', 'patch', 'codebase_chat']) {
      expect(await mountedFor(contextType)).toContain('workspace-tools');
    }
  });

  it('[entity:szablon-tooling-patch-tools] 2.1.4: a patch thread mounts patch-tools (get_patch, mark_patch_applied, 2.2.47: mark_patch_rejected) on top of chat\'s set — 2.1.18: minus transagent-tools', async () => {
    expect(await mountedFor('patch', 'p.md')).toEqual(
      ['c4s-tools', 'patch-tools', 'plan-tools', 'skill-tools', 'workspace-tools'].sort(),
    );
    expect(String(hoisted.lastExecute?.systemPrompt)).toContain(
      '  <mcp name="patch-tools">get_patch, mark_patch_applied, mark_patch_rejected</mcp>',
    );
  });

  it('2.1.4: chat, codebase_chat and pages_reader threads never mount patch-tools', async () => {
    for (const contextType of ['chat', 'codebase_chat', 'pages_reader']) {
      expect(await mountedFor(contextType), contextType).not.toContain('patch-tools');
    }
  });

  it('pages_reader still gets neither the peer nor the delegation server', async () => {
    // The recursion guard is a property of the profile, and it survives the move
    // of the inline servers to the gated side of the map.
    const mounted = await mountedFor('pages_reader');
    expect(mounted).not.toContain('c4s-tools');
    expect(mounted).not.toContain('transagent-tools');
  });
});

/**
 * 2.1.18 (M44 `3f5ej79s`, M05 `iatop5pj`, M23 `jbcb06l2`) — `transagent-tools` is
 * mounted ONLY on a top-level `chat` thread (`parent_thread_id IS NULL`). The
 * `patch` thread lost it (and with it `runTransagent`) while keeping `c4s-tools`,
 * `spec-skill-tools` and `patch-tools`. The retired criterion
 * `ac-watki-context-type-chat-patch-maja-za` ("chat and patch both have
 * transagent-tools") is asserted nowhere.
 */
describe('runAgentTurn — transagent-tools only on a top-level chat thread (2.1.18)', () => {
  async function turnFor(
    contextType: string,
    opts: {
      patchPath?: string | null;
      parentThreadId?: string | null;
      briefPath?: string | null;
      delegatedBy?: string | null;
      /** The step pin of a workflow sub-thread (M05 `4paokjdg`), read by the turn from the chat service. */
      workflowStepPin?: Record<string, unknown> | null;
    } = {},
  ): Promise<{ mounted: string[]; servers: Record<string, unknown>; prompt: string }> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(contextType));
    if (opts.workflowStepPin !== undefined) {
      (deps.chatService as unknown as { getWorkflowStepPin: (id: string) => unknown }).getWorkflowStepPin = () =>
        opts.workflowStepPin;
    }
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({ projects: [] });
    (deps as unknown as { specSkillTools: SpecSkillTools }).specSkillTools = new SpecSkillTools(
      { skillsRoot: () => undefined },
      'p1',
    );
    const input = makeInput();
    const thread = input.thread as unknown as {
      contextType: string;
      patchPath: string | null;
      parentThreadId: string | null;
      briefPath: string | null;
      delegatedBy: string | null;
    };
    thread.contextType = contextType;
    thread.patchPath = opts.patchPath ?? null;
    thread.briefPath = opts.briefPath ?? null;
    thread.parentThreadId = opts.parentThreadId ?? null;
    thread.delegatedBy = opts.delegatedBy ?? null;
    await runAgentTurn(deps, input);
    const servers = (hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>;
    return { mounted: Object.keys(servers).sort(), servers, prompt: String(hoisted.lastExecute?.systemPrompt) };
  }

  it('[ac:ac-watek-context-type-chat-ma-zamontowan] a context_type=\'chat\' thread has c4s-tools mounted', async () => {
    const { mounted, prompt } = await turnFor('chat');
    expect(mounted).toContain('c4s-tools');
    expect(prompt).toMatch(/<mcp name="c4s-tools"/);
  });

  it('[ac:ac-watek-context-type-chat-z-parent-thre] a context_type=\'chat\' thread with parent_thread_id IS NULL and delegated_by IS NULL has transagent-tools mounted (runTransagent resolvable); a delegated chat thread does not', async () => {
    const top = await turnFor('chat', { parentThreadId: null, delegatedBy: null });
    expect(top.mounted).toContain('transagent-tools');
    // `<tooling>` is derived from the post-gate mount's own tool lists.
    // 2.1.18 — the server also carries the orchestrator's `list_patches`.
    expect(top.prompt).toMatch(/<mcp name="transagent-tools">[^<]*\brunTransagent\b[^<]*<\/mcp>/);

    // 2.1.193 (M44 `3f5ej79s`): a top-level thread carrying the delegation marker is stripped —
    // the delegated-thread modifier subtracts `threads:dispatch` and the companions follow it.
    const delegated = await turnFor('chat', { parentThreadId: null, delegatedBy: 'ws/proj/caller' });
    expect(delegated.mounted).not.toContain('transagent-tools');
    expect(delegated.prompt).not.toMatch(/<mcp name="transagent-tools"/);
  });

  /**
   * M05 `4paokjdg`: a thread with `parent_thread_id` is a workflow sub-thread — it carries
   * `workflow_step_pin` and its parent is a `workflow`-kind thread. A sub-thread of a node with
   * `enableTransagent: false` loses `threads:dispatch` (M44 `sf7rtxwi`, M72 `0n2vkgtm`), so the
   * child counterpart of the top-level chat thread has no transagent-tools.
   */
  it('[ac:ac-watek-context-type-chat-z-parent-thre] a context_type=\'chat\' workflow sub-thread of a node with enableTransagent: false has no transagent-tools mounted', async () => {
    const child = await turnFor('chat', {
      parentThreadId: 'workflow-thread-1',
      workflowStepPin: { runPath: 'r.json', node: 'n', path: 'n', enableTransagent: false },
    });
    expect(child.mounted).not.toContain('transagent-tools');
    expect(child.prompt).not.toMatch(/<mcp name="transagent-tools"/);
  });

  it('[ac:ac-runtransagent-wywolany-w-watku-dziecku] a top-level chat thread has transagent-tools; a child patch or codebase_chat thread has no runTransagent', async () => {
    for (const [contextType, opts] of [
      ['patch', { patchPath: 'p.md' }],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      const child = await turnFor(contextType, { ...opts, parentThreadId: 'parent-1' });
      expect(child.mounted, contextType).not.toContain('transagent-tools');
      // No mounted server lists the tool, and it is not an allowed tool: nothing to dispatch a call to.
      expect(child.prompt, contextType).not.toMatch(/<mcp name="[^"]*">[^<]*\brunTransagent\b/);
      expect(JSON.stringify(hoisted.lastExecute?.allowedTools ?? []), contextType).not.toContain('runTransagent');
    }
    // Depth 0 does have it.
    const top = await turnFor('chat', { parentThreadId: null });
    expect(top.mounted).toContain('transagent-tools');
  });

  // Depth of delegation is one (M44 `sf7rtxwi`, M05 `ihs99qec`): a delegated thread is top-level
  // (`delegated_by` set, `parent_thread_id` NULL) and the delegated-thread modifier subtracts `threads:dispatch`.
  it('[ac:ac-runtransagent-wywolany-w-watku-dziecku] runTransagent in a delegated chat thread is impossible: transagent-tools is not mounted', async () => {
    const child = await turnFor('chat', { parentThreadId: null, delegatedBy: 'ws/proj/caller' });
    expect(child.mounted).not.toContain('transagent-tools');
    expect(child.prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\brunTransagent\b/);
    expect(JSON.stringify(hoisted.lastExecute?.allowedTools ?? [])).not.toContain('runTransagent');
  });

  it('[ac:ac-watek-context-type-patch-ma-zamontowa-2] a context_type=\'patch\' thread has c4s-tools mounted', async () => {
    const { mounted, prompt } = await turnFor('patch', { patchPath: 'p.md' });
    expect(mounted).toContain('c4s-tools');
    expect(prompt).toMatch(/<mcp name="c4s-tools"/);
  });

  it('[ac:ac-watek-context-type-patch-nie-ma-zamon] a context_type=\'patch\' thread has no transagent-tools mounted — and keeps c4s-tools, spec-skill-tools and patch-tools', async () => {
    const { mounted, prompt } = await turnFor('patch', { patchPath: 'p.md' });
    expect(mounted).not.toContain('transagent-tools');
    expect(prompt).not.toMatch(/<mcp name="transagent-tools"/);
    // Only the orchestration server is subtracted.
    for (const kept of ['c4s-tools', 'spec-skill-tools', 'patch-tools']) {
      expect(mounted, kept).toContain(kept);
    }
  });

  it('[ac:ac-wywolanie-runtransagent-w-watku-conte] in a context_type=\'patch\' thread runTransagent is not registered with the runtime, so a call to it ends in a tool error (no handler to reach)', async () => {
    const { servers, prompt } = await turnFor('patch', { patchPath: 'p.md' });
    // The server is not registered in the runtime: `mcp__transagent-tools__runTransagent`
    // names a server absent from the map handed to `adapter.execute`, so the agent
    // runtime has nothing to dispatch the call to and answers it with its own
    // "tool not available" tool_result error (M44 `3f5ej79s`: servers outside the
    // whitelist are not registered in the runtime).
    // ASSUMPTION:dev-0001 — the error text is the agent runtime's own answer to a call
    // on an unregistered tool; the app guarantees the non-registration, not the wording.
    expect(Object.keys(servers)).not.toContain('transagent-tools');
    // No mounted server lists the tool either — `<tooling>` mirrors every mounted tool list.
    expect(prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\brunTransagent\b/);
    expect(JSON.stringify(hoisted.lastExecute?.allowedTools ?? [])).not.toContain('runTransagent');
  });

  it('[ac:ac-wywolanie-list-patches-w-watku-contex] in a context_type=\'patch\' thread list_patches is not registered with the runtime, so a call to it ends in a tool error; a top-level chat thread has it on transagent-tools', async () => {
    // The orchestrator's side: list_patches rides transagent-tools on a top-level chat thread.
    const top = await turnFor('chat', { parentThreadId: null });
    expect(top.prompt).toMatch(/<mcp name="transagent-tools">[^<]*\blist_patches\b[^<]*<\/mcp>/);

    // The patch thread: no server carrying it is handed to the runtime, and no
    // mounted server lists it — the agent runtime answers a call with its own
    // "tool not available" tool_result error (M44 `3f5ej79s`).
    // ASSUMPTION:dev-0002 — the error text is the agent runtime's answer to a call on an
    // unregistered tool; the app guarantees the non-registration, not the wording.
    const { servers, prompt } = await turnFor('patch', { patchPath: 'p.md' });
    expect(Object.keys(servers)).not.toContain('transagent-tools');
    expect(prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\blist_patches\b/);
    expect(JSON.stringify(hoisted.lastExecute?.allowedTools ?? [])).not.toContain('list_patches');
    // patch-tools itself carries only the thread's own three operations.
    expect(prompt).toContain('<mcp name="patch-tools">get_patch, mark_patch_applied, mark_patch_rejected</mcp>');
  });

  it('[section:iatop5pj] a top-level chat thread has list_plans on transagent-tools; a delegated chat thread and a patch thread do not, and plan-tools carries no list', async () => {
    // 2.1.18 (M10 `m10mcp00`, M44 `3f5ej79s`, M05 `iatop5pj`) — the orchestrator's plan picker.
    const top = await turnFor('chat', { parentThreadId: null });
    expect(top.prompt).toMatch(/<mcp name="transagent-tools">[^<]*\blist_plans\b[^<]*<\/mcp>/);
    expect(top.prompt).not.toMatch(/<mcp name="plan-tools">[^<]*\blist_plans\b/);

    // The companion follows `threads:dispatch` out through the delegated-thread modifier.
    const delegated = await turnFor('chat', { parentThreadId: null, delegatedBy: 'ws/proj/caller' });
    expect(delegated.prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\blist_plans\b/);

    const patch = await turnFor('patch', { patchPath: 'p.md' });
    expect(patch.prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\blist_plans\b/);
  });

  // M05 `iatop5pj`, M44 `sf7rtxwi`: the companion list_plans follows `threads:dispatch` out through the
  // workflow sub-thread modifier of a node with `enableTransagent: false` (M72 `0n2vkgtm`); the sub-thread
  // carries `workflow_step_pin` and a `workflow`-kind parent (M05 `4paokjdg`).
  it('[section:iatop5pj] a chat workflow sub-thread of a node with enableTransagent: false has no list_plans', async () => {
    const child = await turnFor('chat', {
      parentThreadId: 'workflow-thread-1',
      workflowStepPin: { runPath: 'r.json', node: 'n', path: 'n', enableTransagent: false },
    });
    expect(child.prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\blist_plans\b/);
  });

  it('[ac:ac-list-briefs-wywolane-w-watku-codebase] [section:01ytpznn] a codebase_chat thread — with a pinned brief or without one — has list_briefs on brief-tools, with the five brief operations; transagent-tools no longer carries it', async () => {
    // 2.1.151 (M21 `01ytpznn`): list_briefs moved from transagent-tools to brief-tools.
    for (const opts of [{ briefPath: 'b.md' }, {}]) {
      const { servers, prompt } = await turnFor('codebase_chat', opts);
      expect(Object.keys(servers), JSON.stringify(opts)).toContain('brief-tools');
      const briefTools = prompt.match(/<mcp name="brief-tools">([^<]*)<\/mcp>/);
      expect(briefTools, JSON.stringify(opts)).not.toBeNull();
      expect(briefTools![1]!.split(',').map((t) => t.trim()).sort()).toEqual([
        'get_brief',
        'get_brief_version',
        'list_brief_versions',
        'list_briefs',
        'update_brief',
      ]);
    }
    const top = await turnFor('chat', { parentThreadId: null });
    expect(top.prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\blist_briefs\b/);
  });
});

/**
 * 2.1.9 (M52 `9zio901p` / `6evgp041`, M02 `cg80qj0e`) — the turn derives the
 * open file's root KIND from the service it read it from: a `skills`-kind root
 * gives `<current_skill>` (shadowed when the slug's registry winner is another
 * source) and no `<current_page>`; the hit-translation line of
 * `<available_skills>` follows `skillsRootHasFiles`.
 */
describe('runAgentTurn — open skill file and skills-root lines (M52, 2.1.9)', () => {
  async function turnWithOpenFile(opts: {
    rootKind: 'pages' | 'skills';
    path: string;
    winner?: { slug: string; source: string };
    skillsRootHasFiles?: boolean;
  }): Promise<string> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const rootId = opts.rootKind === 'skills' ? 'skills' : 'pages';
    const service = { rootId, kind: opts.rootKind, read: async () => ({ body: 'one\ntwo' }), listTree: async () => [] };
    const d = deps as unknown as Record<string, unknown>;
    d.resolvePagesService = (id: string) => (id === rootId ? service : undefined);
    d.skillRegistry = {
      has: () => false,
      resolve: () => {
        throw new Error('unexpected resolve() call');
      },
      winnerOf: () => opts.winner,
    };
    d.skillsRootHasFiles = () => opts.skillsRootHasFiles ?? false;
    const input = makeInput();
    input.currentPage = opts.path;
    input.currentPageRootId = rootId;
    await runAgentTurn(deps, input);
    return String(hoisted.lastExecute?.systemPrompt);
  }

  it('[ac:9zio901p] an open file of the skills root yields <current_skill slug file/> and no <current_page>', async () => {
    const prompt = await turnWithOpenFile({ rootKind: 'skills', path: 'reviewer/workflows/brief.md' });
    expect(prompt).toContain('<current_skill slug="reviewer" file="workflows/brief.md"/>');
    expect(prompt).toContain('The user has this skill file open. Read it with load_skill_file(slug, file)');
    expect(prompt).not.toContain('<current_page ');
    expect(prompt).not.toContain('<current_page_handling>');
  });

  it('[ac:rkbsi6ky#13] an open file whose slug another source resolves is reported shadowed, naming the winner and its source', async () => {
    const prompt = await turnWithOpenFile({
      rootKind: 'skills',
      path: 'mockups/SKILL.md',
      winner: { slug: 'mockups', source: 'plugin' },
    });
    expect(prompt).toContain('<current_skill slug="mockups" file="SKILL.md"/>');
    expect(prompt).toContain('it is shadowed: the slug resolves to the skill "mockups" from source "plugin"');
    expect(prompt).toContain('You have no way to read this file');
  });

  it('[ac:cg80qj0e] an open page of a pages-kind root still yields <current_page>, and no <current_skill>', async () => {
    const prompt = await turnWithOpenFile({ rootKind: 'pages', path: 'guide.md' });
    expect(prompt).toContain('<current_page path="guide.md" root="pages" total_lines="2"/>');
    expect(prompt).not.toContain('<current_skill');
  });

  it('[ac:6evgp041] the hit-translation line follows whether the skills root has a file', async () => {
    const line = 'A find_references or check_consistency hit in the root "skills" at <slug>/<rest of path>';
    expect(await turnWithOpenFile({ rootKind: 'pages', path: 'guide.md', skillsRootHasFiles: true })).toContain(line);
    expect(await turnWithOpenFile({ rootKind: 'pages', path: 'guide.md', skillsRootHasFiles: false })).not.toContain(line);
  });
});

/**
 * 2.1.9 (M52 `hdkx97wq`, M44 `3f5ej79s`, M11 `6exnmup9`) — `spec-skill-tools`,
 * the write channel of the project's skill packages, is mounted in `chat` and
 * `patch` and never in `brief` or `ask`. The rig hands the turn the same
 * context-scoped element `project-context.ts` builds.
 */
describe('runAgentTurn — spec-skill-tools mounting (M52, 2.1.9)', () => {
  async function mountedWithSpecSkillTools(
    contextType: string,
    element: SpecSkillTools = new SpecSkillTools({ skillsRoot: () => undefined }, 'p1'),
    patchPath: string | null = null,
  ): Promise<string[]> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(contextType));
    (deps as unknown as { specSkillTools: SpecSkillTools }).specSkillTools = element;
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = contextType;
    (input.thread as unknown as { patchPath: string | null }).patchPath = patchPath;
    await runAgentTurn(deps, input);
    return Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>).sort();
  }

  it('[ac:ac-serwer-spec-skill-tools-jest-zamontow] spec-skill-tools is mounted in chat and patch turns, with update_skill_file advertised in the tooling inventory', async () => {
    for (const [contextType, patchPath] of [['chat', null], ['patch', 'p.md']] as const) {
      const mounted = await mountedWithSpecSkillTools(contextType, undefined, patchPath);
      expect(mounted, contextType).toContain('spec-skill-tools');
      expect(String(hoisted.lastExecute?.systemPrompt), contextType).toContain(
        '<mcp name="spec-skill-tools">update_skill_file</mcp>',
      );
    }
  });

  it('[ac:ac-watek-context-type-pages-reader-nie-m] a context_type=\'pages_reader\' thread has no spec-skill-tools mounted, and update_skill_file is not advertised', async () => {
    const mounted = await mountedWithSpecSkillTools('pages_reader');
    expect(mounted).not.toContain('spec-skill-tools');
    // The read server stays — only the write channel is subtracted.
    expect(mounted).toContain('skill-tools');
    expect(String(hoisted.lastExecute?.systemPrompt)).not.toContain('update_skill_file');
  });

  it('[section:t6h0l0p3] a codebase_chat thread mounts spec-skill-tools (2.1.151: the row names it) next to skill-tools', async () => {
    const mounted = await mountedWithSpecSkillTools('codebase_chat');
    expect(mounted).toContain('spec-skill-tools');
    expect(mounted).toContain('skill-tools');
  });

  it('2.2.8: the gate is the cell `skills:write` of the row: chat, patch and codebase_chat pass it, pages_reader does not', () => {
    for (const ct of ['chat', 'patch', 'codebase_chat'] as const) {
      expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY[ct], 'skills', 'write'), ct).toBe(true);
    }
    expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY.pages_reader, 'skills', 'write')).toBe(false);
  });

  it('M52 L10: once the context disposed its element, a turn mounts no spec-skill-tools', async () => {
    const element = new SpecSkillTools({ skillsRoot: () => undefined }, 'p1');
    element.dispose();
    expect(await mountedWithSpecSkillTools('chat', element)).not.toContain('spec-skill-tools');
  });
});

/**
 * 2.1.9 (`c4s-plugin-skill-author`, M52 `3nbgrss4`) — the `skill-author` skill
 * writes a package with `update_skill_file` and nothing else, so it works with
 * `agent.disableDirectFilesystemAccess` on. Asserted on a real chat turn under the
 * flag: the turn denies every built-in file and shell group, yet mounts
 * `spec-skill-tools`, and the very server the turn mounted writes the package the
 * skill describes into the project's `skills` root (mounted as `project-context.ts`
 * mounts it).
 */
describe('runAgentTurn — skill-author under a blocked file system (2.1.9)', () => {
  it('[ac:pkg-skill-author-writes-with-file-access-blocked] with direct file access blocked, a chat turn still mounts update_skill_file, and skill-author writes a skill package through it', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { FileWatchRuntime } = await import('../fs/watcher.js');
    const { RootRegistry } = await import('../roots/registry.js');
    const { registerCoreReactions } = await import('../workspace/core-reactions.js');
    const { mountRegistryRoots } = await import('../workspace/root-registry-runtime.js');
    const { skillAuthorSkill } = await import(
      '../../../plugins/c4s-plugin-skill-author/src/skills/skill-author.js'
    );

    // The skill names this tool as its ONLY write channel.
    expect(skillAuthorSkill.contextTypes).toContain('chat');
    expect(skillAuthorSkill.content).toContain('update_skill_file');

    registerCoreReactions();
    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-author-blocked-'));
    const runtime = new FileWatchRuntime({ fsEvents: false });
    try {
      const mounted = await mountRegistryRoots({
        cwd,
        registry: new RootRegistry(userRoots),
        userRoots,
        w: runtime.scoped('context:skill-author#1'),
      });
      const skillsRoot = mounted.rootRuntimes.find((rt) => rt.root.id === 'skills');
      expect(skillsRoot, 'the skills root has a facade').toBeDefined();
      const element = new SpecSkillTools({ skillsRoot: () => ({ pages: skillsRoot!.pages }) }, 'p1');
      let built = null as ReturnType<SpecSkillTools['build']>;

      hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
      hoisted.agent = { disableDirectFilesystemAccess: true };
      const { deps } = makeDeps();
      (deps as unknown as { specSkillTools: Pick<SpecSkillTools, 'build'> }).specSkillTools = {
        build: () => (built = element.build()),
      };
      await runAgentTurn(deps, makeInput());

      // The block is on: no built-in may read or write a file, no shell.
      const groups = turnDeniedGroups(hoisted.lastExecute);
      expect(groups).toEqual(expect.arrayContaining(['file-read', 'file-write', 'shell']));
      // …and the write channel is mounted all the same.
      expect(Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>)).toContain(
        'spec-skill-tools',
      );
      expect(built).not.toBeNull();

      // Write a package the way the skill instructs: SKILL.md with a non-empty
      // description, `expectedHash: ""` for a file that must not exist yet.
      const skillMd = [
        '---',
        'title: Release notes',
        'description: Open when writing a release note.',
        'version: 1',
        'language: en',
        'scope: contextual',
        '---',
        '',
        '# Release notes',
        '',
      ].join('\n');
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'skill-author-test', version: '0.0.0' });
      await built!.server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const res = await client.callTool({
          name: 'update_skill_file',
          arguments: { slug: 'release-notes', content: skillMd, expectedHash: '' },
        });
        expect(res.isError).toBeFalsy();
        const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
        expect(body).toMatchObject({ slug: 'release-notes', file: 'SKILL.md' });
        expect(fs.readFileSync(path.join(cwd, '.claude4spec/skills/release-notes/SKILL.md'), 'utf-8')).toBe(skillMd);
      } finally {
        await client.close();
      }
    } finally {
      await runtime.close();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.9 (M15 `m15wsauth`, `m15edg001`) — `writing-style-author` scaffolds a style
 * through `update_skill_file` into the project's `skills` root. Asserted on real
 * turns: the turn mounts (or, in `pages_reader`, does not mount) the write server the
 * project context hands it, and the very server the turn built writes the package
 * the skill describes. The skills root is mounted as `project-context.ts` mounts
 * it, and the project registry reads it through the `project-rooted` source.
 */
describe('runAgentTurn — writing-style-author scaffolds through update_skill_file (2.1.9)', () => {
  async function scaffoldRig() {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { FileWatchRuntime } = await import('../fs/watcher.js');
    const { RootRegistry } = await import('../roots/registry.js');
    const { registerCoreReactions } = await import('../workspace/core-reactions.js');
    const { mountRegistryRoots } = await import('../workspace/root-registry-runtime.js');
    const { SkillRegistry } = await import('../services/skill-registry.js');
    const { registerProjectRootedSkills } = await import('../services/project-rooted-skills.js');
    const { writingStyleAuthorSkill } = await import(
      '../../../plugins/c4s-plugin-writing-style-author/src/skills/writing-style-author.js'
    );
    registerCoreReactions();
    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-style-author-'));
    const runtime = new FileWatchRuntime({ fsEvents: false });
    const roots = new RootRegistry(userRoots);
    const mounted = await mountRegistryRoots({ cwd, registry: roots, userRoots, w: runtime.scoped('context:style-author#1') });
    const skillsRoot = mounted.rootRuntimes.find((rt) => rt.root.id === 'skills');
    expect(skillsRoot, 'the skills root has a facade').toBeDefined();
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registerProjectRootedSkills(registry, roots, cwd);
    const element = new SpecSkillTools({ skillsRoot: () => ({ pages: skillsRoot!.pages }) }, 'p1');
    const builds: Array<ReturnType<SpecSkillTools['build']>> = [];

    /** One turn of `contextType`, handed the context's write-server element. */
    const turn = async (contextType: string) => {
      hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
      const { deps } = makeDeps();
      (deps as unknown as { specSkillTools: Pick<SpecSkillTools, 'build'> }).specSkillTools = {
        build: () => {
          const b = element.build();
          builds.push(b);
          return b;
        },
      };
      const input = makeInput();
      (input.thread as unknown as { contextType: string }).contextType = contextType;
      await runAgentTurn(deps, input);
      return {
        mounted: Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>),
        prompt: String(hoisted.lastExecute?.systemPrompt),
      };
    };

    /** Call update_skill_file on the server the last turn built. */
    const write = async (args: Record<string, unknown>) => {
      const built = builds.at(-1);
      expect(built, 'the turn built spec-skill-tools').toBeTruthy();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'style-author-test', version: '0.0.0' });
      await built!.server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const res = await client.callTool({ name: 'update_skill_file', arguments: args });
        return { isError: res.isError === true, body: JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown> };
      } finally {
        await client.close();
      }
    };

    const styleMd = (title: string) =>
      ['---', `title: ${title}`, 'description: Terse, code-first specification prose.', 'version: 1', 'language: en', 'scope: writing-style', '---', '', `# ${title}`, ''].join('\n');

    const close = async () => {
      await runtime.close();
      fs.rmSync(cwd, { recursive: true, force: true });
    };
    const { rootDirAbs } = await import('../roots/registry.js');
    const pagesDir = rootDirAbs(cwd, roots.list().find((root) => root.id === 'pages')!);
    return { fs, cwd, pagesDir, registry, builds, turn, write, styleMd, skill: writingStyleAuthorSkill, close };
  }

  it('[ac:ac-scaffold-stylu-przy-aktywnym-agent-di] with agent.disableDirectFilesystemAccess on, the scaffold still ends with a SKILL.md package in the project\'s skills root', async () => {
    const r = await scaffoldRig();
    try {
      hoisted.agent = { disableDirectFilesystemAccess: true };
      const { mounted } = await r.turn('chat');
      // The flag is on: no built-in may read or write a file, no shell…
      const groups = turnDeniedGroups(hoisted.lastExecute);
      expect(groups).toEqual(expect.arrayContaining(['file-read', 'file-write', 'shell']));
      // …and the write channel the skill uses is mounted all the same.
      expect(mounted).toContain('spec-skill-tools');
      expect(r.skill.content).toContain('update_skill_file');

      const res = await r.write({ slug: 'terse-engineering', content: r.styleMd('Terse Engineering'), expectedHash: '' });
      expect(res.isError).toBe(false);
      expect(res.body).toMatchObject({ slug: 'terse-engineering', file: 'SKILL.md' });
      expect(r.fs.readFileSync(path.join(r.cwd, '.claude4spec/skills/terse-engineering/SKILL.md'), 'utf-8')).toBe(
        r.styleMd('Terse Engineering'),
      );
      // A package of the skills root: a selectable style of source project-rooted.
      const style = r.registry.listSelectable().find((s) => s.slug === 'terse-engineering');
      expect(style?.source).toBe('project-rooted');
    } finally {
      await r.close();
    }
  });

  it('[ac:ac-poproszenie-w-chacie-o-utworzenie-nowego] asked in chat for a new style for THIS project, the model opens writing-style-author (a chat listing row) and writes .claude4spec/skills/<slugify(title)>/SKILL.md with scope writing-style through update_skill_file', async () => {
    const r = await scaffoldRig();
    try {
      const { slugify } = await import('../../shared/slug.js');
      const matter = (await import('gray-matter')).default;
      // The skill: listed in chat only, and its instruction is this very write.
      expect(r.skill.contextTypes).toEqual(['chat']);
      // 2.1.77: the one route — a local style, a package of this project's skills
      // root written with update_skill_file.
      const local = /\*\*A style for other projects of the workspace\.\*\*([^\n]*)/.exec(r.skill.content)?.[1] ?? '';
      expect(local).toContain('What you write is always a local style');
      expect(r.skill.content).toContain("## A local style — a package in the project's skills root");
      expect(r.skill.content).toContain('update_skill_file');
      expect(r.skill.content).toContain('.claude4spec/skills/<slug>/');
      expect(r.skill.content).toContain('scope: writing-style');
      expect(r.skill.content).toContain('slug = slugify(title)');
      expect(r.skill.content).toContain('expectedHash: ""');

      const { mounted } = await r.turn('chat');
      expect(mounted).toContain('spec-skill-tools');
      const title = 'Krótki i rzeczowy';
      const slug = slugify(title);
      expect(slug).toBe('krotki-i-rzeczowy');
      expect((await r.write({ slug, content: r.styleMd(title), expectedHash: '' })).isError).toBe(false);
      expect((await r.write({ slug, file: 'workflows/brief.md', content: '# Brief\n', expectedHash: '' })).isError).toBe(false);
      const written = r.fs.readFileSync(path.join(r.cwd, `.claude4spec/skills/${slug}/SKILL.md`), 'utf-8');
      expect(matter(written, {}).data.scope).toBe('writing-style');
      expect(r.fs.existsSync(path.join(r.cwd, `.claude4spec/skills/${slug}/workflows/brief.md`))).toBe(true);
    } finally {
      await r.close();
    }
  });

  it('[ac:ac-po-scaffoldzie-stylu-przez-writing-st] after writing-style-author scaffolds a style, no page of the project has been created or changed', async () => {
    const r = await scaffoldRig();
    try {
      /** Every file under the pages root, with its content. */
      const snapshot = (dir: string, rel = ''): Record<string, string> => {
        const out: Record<string, string> = {};
        if (!r.fs.existsSync(dir)) return out;
        for (const e of r.fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) Object.assign(out, snapshot(p, `${rel}${e.name}/`));
          else out[`${rel}${e.name}`] = r.fs.readFileSync(p, 'utf-8');
        }
        return out;
      };
      // A project with pages already in it: an entry page and a nested one.
      r.fs.mkdirSync(path.join(r.pagesDir, 'notes'), { recursive: true });
      r.fs.writeFileSync(path.join(r.pagesDir, 'index.md'), '# Index\n\nThe project.\n');
      r.fs.writeFileSync(path.join(r.pagesDir, 'notes/draft.md'), '# Draft\n');
      const before = snapshot(r.pagesDir);
      expect(Object.keys(before).sort()).toEqual(['index.md', 'notes/draft.md']);

      // The skill's instruction: every write is a package file, never a page.
      expect(r.skill.content).toContain('Never write a page of the project — no `create_page`, no `update_sections`, no other page tool');
      expect(r.skill.content).toContain('At no step do you write a page of the project: the scaffold leaves every page as it was.');

      // The whole scaffold, the way the skill instructs it, through the turn's own server.
      const { mounted } = await r.turn('chat');
      expect(mounted).toContain('spec-skill-tools');
      const slug = 'terse-engineering';
      expect((await r.write({ slug, content: r.styleMd('Terse Engineering'), expectedHash: '' })).isError).toBe(false);
      expect((await r.write({ slug, file: 'workflows/brief.md', content: '# Brief\n', expectedHash: '' })).isError).toBe(false);
      expect((await r.write({ slug, file: 'workflows/patch.md', content: '# Patch\n', expectedHash: '' })).isError).toBe(false);
      expect(r.fs.existsSync(path.join(r.cwd, `.claude4spec/skills/${slug}/workflows/patch.md`))).toBe(true);

      // No page was created, and none was changed.
      expect(snapshot(r.pagesDir)).toEqual(before);
    } finally {
      await r.close();
    }
  });

  it('[ac:ac-skill-writing-style-author-otwarty-w] writing-style-author opened in a `pages_reader` turn writes no style package: the turn has no update_skill_file, and the skill says to write no package there', async () => {
    const r = await scaffoldRig();
    try {
      const { mounted, prompt } = await r.turn('pages_reader');
      expect(mounted).not.toContain('spec-skill-tools');
      // Whether the handler factory runs before the cell filter drops the server is an
      // implementation detail (M44 `3f5ej79s` speaks of the mount): the turn has no
      // update_skill_file, which is what the criterion states.
      expect(prompt).not.toContain('update_skill_file');
      // The read channel stays: the skill can be opened, it just has nothing to write with.
      expect(mounted).toContain('skill-tools');
      // The skill's own instruction for a pages_reader thread: no package, no other way.
      const where = /\*\*Where you can write\.\*\*([^\n]*)/.exec(r.skill.content)?.[1] ?? '';
      expect(where).toContain('In a `pages_reader` thread');
      expect(where).not.toContain('`ask`');
      expect(where).toContain('`update_skill_file` (server `spec-skill-tools`) not being among your tools');
      expect(where).toContain('write no style package');
      expect(where).toContain('no Write, no Bash, no `create_page`, no `update_sections`');
      expect(where).toContain('writing a style needs a `chat` or `patch` thread, and stop');
      expect(r.fs.existsSync(path.join(r.cwd, '.claude4spec/skills'))
        ? r.fs.readdirSync(path.join(r.cwd, '.claude4spec/skills')).filter((n) => !n.startsWith('.'))
        : []).toEqual([]);
      expect(r.registry.listSelectable()).toEqual([]);
    } finally {
      await r.close();
    }
  });

  it('the layered-vertical-slices read route names the reader thread `pages_reader`, never the retired `ask` thread (2.1.176)', async () => {
    const fs = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const dir = fileURLToPath(
      new URL('../../../plugins/c4s-plugin-layered-vertical-slices/src/skills/layered-vertical-slices/', import.meta.url),
    );
    const read = fs.readFileSync(path.join(dir, 'workflows/read.md'), 'utf8');
    const rationale = fs.readFileSync(path.join(dir, 'RATIONALE.md'), 'utf8');
    expect(read).toContain('In a `pages_reader` thread there is no such channel');
    expect(read).not.toContain('`ask` thread');
    expect(rationale).not.toContain('`ask` thread');
  });
});

/**
 * 2.1.9 (M15 `9fq44253`, edge case "Zmiana config.writingStyle przy uruchomionym
 * serwerze") — the style is settled on a thread's first turn: a resumed thread
 * keeps the writing style it started with, a new one takes the current config.
 */
describe('runAgentTurn — a thread keeps the writing style of its first turn (M15, 2.1.9)', () => {
  it('[ac:ac-edycja-config-json-null-slug-mie] after config.writingStyle changes from null to a slug, the next turn of an existing thread still carries no <binding_skill/> block', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { writeConfig } = await import('../config.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-style-frozen-'));
    try {
      // The config NOW says house-style…
      writeConfig(cwd, { writingStyle: 'house-style' });
      const resolveForContext = vi.fn((_ct: string, cfg: { writingStyle: string | null }) => ({
        listing: [],
        bindingSkill: cfg.writingStyle ? { slug: cfg.writingStyle, title: 'House Style', source: 'writing-style' as const } : null,
      }));
      // …but the thread's first turn ran under writingStyle: null.
      hoisted.events = [{ type: 'result', sessionId: 's-prev' }];
      const { deps, storedSnapshot } = makeDeps();
      (deps as unknown as { cwd: string }).cwd = cwd;
      (deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
      storedSnapshot.json = JSON.stringify({
        model: 'claude-opus-5',
        architectureConfig: {},
        allowedPaths: [],
        disallowedPaths: [],
        pageRootDirs: [path.join(cwd, 'pages')],
        lockedConfig: { 'agent.allowedPaths': [] },
        promptConfig: { name: 'Then', language: null, conversationalLanguage: null, writingStyle: null },
      });
      const input = makeInput();
      (input.thread as unknown as { lastSessionId: string }).lastSessionId = 's-prev';
      await runAgentTurn(deps, input);
      expect(resolveForContext).toHaveBeenLastCalledWith('chat', { writingStyle: null });
      expect(String(hoisted.lastExecute?.systemPrompt)).not.toContain('<binding_skill');

      // Contrast: a NEW thread under the same config gets the style.
      hoisted.events = [{ type: 'result', sessionId: 's-new' }];
      const fresh = makeDeps();
      (fresh.deps as unknown as { cwd: string }).cwd = cwd;
      (fresh.deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
      await runAgentTurn(fresh.deps, makeInput());
      expect(resolveForContext).toHaveBeenLastCalledWith('chat', { writingStyle: 'house-style' });
      expect(String(hoisted.lastExecute?.systemPrompt)).toContain('<binding_skill slug="house-style"');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.89 (L19 `Moduł wymaga`, M05 `9nf8klq0`) — M10 and M15 require `pages`: in a
 * project without it the turn carries neither `<current_plan>` nor
 * `<binding_skill>`, whatever the thread and the config say.
 */
describe('runAgentTurn — no M10 / M15 prompt block without `pages` (2.1.89)', () => {
  it('[goal:pages-capability] without `pages` the style slot is empty and the plan is not read; with `pages` both reach the prompt', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { writeConfig } = await import('../config.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-pages-cap-turn-'));
    try {
      writeConfig(cwd, { writingStyle: 'house-style' });
      const resolveForContext = vi.fn((_ct: string, cfg: { writingStyle: string | null }) => ({
        listing: [],
        bindingSkill: cfg.writingStyle ? { slug: cfg.writingStyle, title: 'House Style', source: 'writing-style' as const } : null,
      }));
      // The capabilities come from the type reading (M01 `u6mmds6k`): codebase (M61
      // `ed29txvc`) has no `pages`, spec (M58 `5ylk3vu8`) has it. Each turn runs the
      // default value its type registers (M44 `tug9fzdn`).
      const run = async (slug: string, contextType: string) => {
        hoisted.events = [{ type: 'result', sessionId: 's-cap' }];
        const getByThread = vi.fn(async () => ({ path: 'p.md', currentVersion: 3 }));
        const { deps } = makeDeps(slug);
        (deps as unknown as { cwd: string }).cwd = cwd;
        (deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
        (deps as unknown as { planService: { getByThread: unknown } }).planService.getByThread = getByThread;
        const input = makeInput();
        (input.thread as unknown as { contextType: string }).contextType = contextType;
        await runAgentTurn(deps, input);
        return { getByThread, prompt: String(hoisted.lastExecute?.systemPrompt) };
      };

      const none = await run('codebase', 'codebase_chat');
      expect(resolveForContext).toHaveBeenLastCalledWith('codebase_chat', { writingStyle: null });
      expect(none.prompt).not.toContain('<binding_skill');
      expect(none.getByThread).not.toHaveBeenCalled();
      expect(none.prompt).not.toContain('<current_plan');

      const spec = await run('spec', 'chat');
      expect(resolveForContext).toHaveBeenLastCalledWith('chat', { writingStyle: 'house-style' });
      expect(spec.prompt).toContain('<binding_skill slug="house-style"');
      expect(spec.getByThread).toHaveBeenCalled();
      expect(spec.prompt).toContain('<current_plan');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
  it('[section:kt5gesnm] `<spec_language>` goes away with the `language` key: without `pages` the block is absent, with `pages` it renders', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { writeConfig } = await import('../config.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-lang-cap-turn-'));
    try {
      writeConfig(cwd, { language: 'Polish' });
      // Capabilities from the type reading: codebase has no `pages`, spec has it.
      const run = async (slug: string, contextType: string) => {
        hoisted.events = [{ type: 'result', sessionId: 's-lang' }];
        const { deps } = makeDeps(slug);
        (deps as unknown as { cwd: string }).cwd = cwd;
        const input = makeInput();
        (input.thread as unknown as { contextType: string }).contextType = contextType;
        await runAgentTurn(deps, input);
        return String(hoisted.lastExecute?.systemPrompt);
      };
      expect(await run('codebase', 'codebase_chat')).not.toContain('<spec_language>');
      expect(await run('spec', 'chat')).toContain('<spec_language>');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

/**
 * M26 `#project` card → `PATCH /api/config { writingStyle }` (effect `new-thread`):
 * the settings save is read by the next NEW thread's first turn straight from
 * config.json — no server restart. 2.2.26: the save also rebuilds the context
 * (the key is read by the type's plugin activation filter).
 */
describe('runAgentTurn — a writingStyle saved on the settings page reaches the next new thread (M26)', () => {
  it('[ac:ac-zmiana-writingstyle-w-m26-sekcja-proje] after PATCH /api/config { writingStyle } the first turn of a new thread uses the new style, without a server restart', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { default: express } = await import('express');
    const { default: request } = await import('supertest');
    const { writeConfig } = await import('../config.js');
    const { configRouter } = await import('./config.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-style-patch-'));
    try {
      writeConfig(cwd, { writingStyle: 'old-style' });
      const titles: Record<string, string> = { 'old-style': 'Old Style', 'new-style': 'New Style' };
      const skillRegistry = {
        isSelectable: (slug: string) => slug in titles,
        unselectableReason: () => 'is not installed',
        listSelectable: () => [],
      };
      const resolveForContext = vi.fn((_ct: string, cfg: { writingStyle: string | null }) => ({
        listing: [],
        bindingSkill: cfg.writingStyle ? { slug: cfg.writingStyle, title: titles[cfg.writingStyle]!, source: 'writing-style' as const } : null,
      }));
      const onContextConfigChanged = vi.fn();
      // ONE server process for the whole test: the router and the turn deps are built once.
      const server = express()
        .use(express.json())
        .use(configRouter({ cwd, skillRegistry: skillRegistry as never, onContextConfigChanged }));
      const turnDeps = () => {
        const { deps } = makeDeps();
        (deps as unknown as { cwd: string }).cwd = cwd;
        (deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
        return deps;
      };

      // Before the change: a new thread runs under old-style.
      hoisted.events = [{ type: 'result', sessionId: 's-1' }];
      await runAgentTurn(turnDeps(), makeInput());
      expect(String(hoisted.lastExecute?.systemPrompt)).toContain('<binding_skill slug="old-style"');

      // The settings page's Project card saves the new style.
      const res = await request(server).patch('/config').send({ writingStyle: 'new-style' });
      expect(res.status).toBe(200);
      expect(res.body.writingStyle).toBe('new-style');
      // 2.2.26 (M26 `kkrparjf`, M13 `h1rio2i1`): `writingStyle` is both `new-thread`
      // and a key of the Specification type's activation filter — the save
      // invalidates the context (rebuild, with the page-reload contract), no restart.
      expect(onContextConfigChanged).toHaveBeenCalledTimes(1);
      expect(onContextConfigChanged).toHaveBeenCalledWith(undefined);

      // The first turn of a NEW thread, same process: the new style.
      hoisted.events = [{ type: 'result', sessionId: 's-2' }];
      await runAgentTurn(turnDeps(), makeInput());
      expect(resolveForContext).toHaveBeenLastCalledWith('chat', { writingStyle: 'new-style' });
      const prompt = String(hoisted.lastExecute?.systemPrompt);
      expect(prompt).toContain('<binding_skill slug="new-style"');
      expect(prompt).not.toContain('slug="old-style"');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

/**
 * TERMINAL ERROR DELIVERY (0.2.50).
 *
 * The contract is explicit that "the iterator never throws (M01/M13)" — every
 * adapter error, `AdapterTimeoutError` and `AdapterAbortError` included, arrives
 * as `{ type: 'error' }` and the generator then ends normally. An earlier draft
 * of the turn loop captured only the tool-policy and hold-cap classes and
 * assumed the other two were thrown, so a timed-out turn RESOLVED AS SUCCESS
 * with an empty answer while the client got an unshaped error frame with no
 * `code` on it. These cases pin every class to a code.
 */
describe('runAgentTurn — delivered terminal errors', () => {
  const cases: Array<{ name: string; error: Error; code: string }> = [
    {
      name: 'AdapterTimeoutError',
      error: new AdapterTimeoutError('claude-code', 1000),
      code: 'TIMEOUT',
    },
    { name: 'AdapterAbortError', error: new AdapterAbortError('claude-code'), code: 'ABORTED' },
    {
      name: 'AdapterIdleTimeoutError',
      error: new AdapterIdleTimeoutError('claude-code', IDLE_TIMEOUT_MS),
      code: 'IDLE_TIMEOUT',
    },
    {
      name: 'AdapterBackgroundHoldExpiredError',
      error: new AdapterBackgroundHoldExpiredError('claude-code', 1000),
      code: 'BACKGROUND_HOLD_EXPIRED',
    },
  ];

  for (const { name, error, code } of cases) {
    it(`fails the turn with ${code} when the stream delivers ${name}`, async () => {
      hoisted.events = [
        { type: 'text_delta', text: 'partial' },
        { type: 'error', error, phase: 'runtime' },
      ];
      const { deps } = makeDeps();
      const seen: Array<Record<string, unknown>> = [];

      // MUST reject. Resolving here is the actual bug this pins: the generator
      // ends normally after delivering the error, so nothing else stops the turn.
      await expect(
        runAgentTurn(deps, { ...makeInput(), onEvent: (e) => seen.push(e as never) }),
      ).rejects.toMatchObject({ name: 'AgentTurnError', code });

      // Exactly ONE error frame, and it is the typed one — the raw adapter event
      // (a live `Error` under `error`, no `code`) must never reach the wire.
      const errors = seen.filter((e) => e.type === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]!.code).toBe(code);
      expect(typeof errors[0]!.error).toBe('string');
    });
  }

  /**
   * The refusal path used to `emit` and then `throw`, and the catch emitted the
   * same frame again — two identical errors on the wire and two in the replay
   * buffer, since `error` is a replayed type.
   */
  it('emits exactly one error frame when plan mode is refused pre-dispatch', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const spy = vi
      .spyOn(probe, 'probeToolGating')
      .mockReturnValue([
        { group: 'shell', enforceable: false } as never,
        { group: 'file-write', enforceable: true, strength: 'soft' } as never,
      ]);
    try {
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      const { deps } = makeDeps();
      const seen: Array<Record<string, unknown>> = [];
      const input = { ...makeInput(), onEvent: (e: unknown) => seen.push(e as never) };
      (input.thread as { planMode: boolean }).planMode = true;

      await expect(runAgentTurn(deps, input)).rejects.toMatchObject({
        code: 'TOOL_POLICY_REFUSED',
      });

      expect(seen.filter((e) => e.type === 'error')).toHaveLength(1);
      // 2.1.51: exactly `error` + `done` — `done` ends the stream on the error
      // path too, with no `adapter_ready` and no `result`.
      expect(seen.map((e) => e.type).filter((t) => t !== 'connected')).toEqual(['error', 'done']);
      // Refused BEFORE dispatch: the adapter was never asked to run.
      expect(hoisted.executes).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * 2.1.56 (M05 `yazwev1g`) — the plan-mode preset's enforceability is asked of
 * the library SYNCHRONOUSLY, before dispatch: the probe answers with a value,
 * not a promise, and it runs before `adapter.execute`, so an unenforceable
 * preset is a refusal to start rather than a degradation learned from an event.
 */
describe('runAgentTurn — plan-mode enforceability probe before dispatch', () => {
  it('[ac:ac-toggle-plan-mode-jest-pokazywany-jako] probes the preset groups synchronously before execute, and refuses before the adapter starts', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    // Synchronous: the library answers with the reports themselves.
    const direct = probe.probeToolGating('claude-code', [...probe.PLAN_MODE_DENY_GROUPS], {
      pathScope: 'soft',
      pathFields: ['disallowedPaths'],
      autoApproveTools: ['Bash'],
    });
    expect(Array.isArray(direct)).toBe(true);
    expect(typeof (direct as unknown as { then?: unknown }).then).toBe('undefined');

    const order: string[] = [];
    const probedGroups: string[][] = [];
    const probedOpts: Array<Parameters<typeof probe.probeToolGating>[2]> = [];
    let enforceable = true;
    const realProbe = probe.probeToolGating;
    const spy = vi.spyOn(probe, 'probeToolGating').mockImplementation((arch, groups, opts) => {
      order.push('probe');
      probedGroups.push([...groups]);
      probedOpts.push(opts);
      const reports = realProbe(arch, groups, opts);
      return enforceable ? reports : reports.map((r) => ({ ...r, enforceable: false }) as unknown as typeof r);
    });
    hoisted.onExecute = () => order.push('execute');
    try {
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      const enforced = makeDeps();
      const okInput = makeInput();
      (okInput.thread as { planMode: boolean }).planMode = true;
      await runAgentTurn(enforced.deps, okInput);
      // Asked with the preset's groups, and before the adapter ran.
      expect(probedGroups.some((g) => probe.PLAN_MODE_DENY_GROUPS.every((p) => g.includes(p)))).toBe(true);
      // 2.2.41 (M05 `bm9htlri`): with the soft scope, the path fields and the turn's autoApproveTools.
      expect(probedOpts.at(-1)).toMatchObject({
        pathScope: 'soft',
        pathFields: expect.arrayContaining(['disallowedPaths']),
        autoApproveTools: hoisted.lastExecute!.autoApproveTools,
      });
      expect(order.indexOf('probe')).toBeGreaterThan(-1);
      expect(order.indexOf('probe')).toBeLessThan(order.indexOf('execute'));

      // Unenforceable → the caller refuses before the adapter is ever started.
      order.length = 0;
      hoisted.executes = [];
      enforceable = false;
      const refused = makeDeps();
      const refusedInput = makeInput();
      (refusedInput.thread as { planMode: boolean }).planMode = true;
      await expect(runAgentTurn(refused.deps, refusedInput)).rejects.toMatchObject({ code: 'TOOL_POLICY_REFUSED' });
      expect(order).toContain('probe');
      expect(order).not.toContain('execute');
      expect(hoisted.executes).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * M05 — the agent runs the local `claude` CLI; when it is missing or not logged
 * in the adapter reports `AdapterInitError`, and the turn ends
 * `AGENT_UNAVAILABLE`, which the turn routes answer as `503` (the route
 * deviation in M05 API (L4): an environment state, not a bad request).
 */
describe('runAgentTurn — claude CLI unavailable', () => {
  it('[ac:ac-claude-cli-niezainstalowane-lub-nieza] AdapterInitError ends the turn AGENT_UNAVAILABLE, answered 503', async () => {
    const { STATUS_FOR_TURN_ERROR } = await import('../operations/error-codes.js');
    hoisted.events = [{ type: 'error', error: new AdapterInitError('claude-code', new Error('spawn claude ENOENT')), phase: 'init' }];
    const { deps } = makeDeps();
    const seen: Array<Record<string, unknown>> = [];

    const failure = await runAgentTurn(deps, { ...makeInput(), onEvent: (e) => seen.push(e as never) }).then(
      () => null,
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(AgentTurnError);
    expect((failure as AgentTurnError).code).toBe('AGENT_UNAVAILABLE');
    expect((failure as AgentTurnError).message).toContain('claude login');
    const errors = seen.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe('AGENT_UNAVAILABLE');
    // The status every turn route answers this code with.
    expect(STATUS_FOR_TURN_ERROR.AGENT_UNAVAILABLE).toBe(503);
  });
});

/**
 * The idle clock is the LIBRARY's cumulative budget (`idleTimeoutMs`,
 * agent-adapters >= 0.9.11): it counts only time with nothing outstanding
 * (model generation included), stands during an open tool call, subagent and
 * background task, and is never reset. Its behaviour is the library's model;
 * what stays ours, and what these tests pin: the contract of the hand-over
 * (the budget, armed iff the turn limit exceeds it, never re-armed by the host
 * on an adapter event), mapping `AdapterIdleTimeoutError` to `IDLE_TIMEOUT`,
 * and the Stop-like side effects of an idle end — the queue cleared and
 * broadcast, the children stopped.
 */
describe('runAgentTurn — library idle clock', () => {
  function withQueue(deps: AgentTurnDeps, queued: string[]) {
    (deps.chatService as unknown as { clearQueued: () => string[] }).clearQueued = () => queued.splice(0);
  }

  it('[ac:ac-czas-generacji-odpowiedzi-modelu-licz] [ac:ac-zegar-bezczynnosci-stoi-dopoki-w-turz] [ac:ac-zegar-bezczynnosci-stoi-dopoki-w-turz-2] [ac:ac-zegar-bezczynnosci-stoi-dopoki-w-turz-3] hands a 24 h turn the library\'s cumulative idle budget next to the turn limit', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, makeInput());

    // The library's clock is the one that counts generation and stands while
    // a tool call, a subagent or a background task is open — the host only
    // hands it the budget, and does so once per adapter call.
    expect(hoisted.lastExecute?.idleTimeoutMs).toBe(IDLE_TIMEOUT_MS);
    expect(hoisted.lastExecute?.idleTimeoutMs).toBe(3_600_000);
    expect(hoisted.lastExecute?.timeoutMs).toBe(TURN_TIMEOUT_MS);
  });

  it('arms the idle clock by the limit\'s value, not the route: a server-function turn given the 24 h limit gets it', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, { ...makeInput(), timeoutMs: TURN_TIMEOUT_MS });

    expect(hoisted.lastExecute?.timeoutMs).toBe(TURN_TIMEOUT_MS);
    expect(hoisted.lastExecute?.idleTimeoutMs).toBe(IDLE_TIMEOUT_MS);
  });

  for (const limit of [15 * 60_000, IDLE_TIMEOUT_MS]) {
    it(`[ac:ac-tura-z-limitem-krotszym-niz-budzet-ze] gives a turn whose limit is not longer than the budget (${limit} ms) no idle clock`, async () => {
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      const { deps } = makeDeps();

      await runAgentTurn(deps, { ...makeInput(), timeoutMs: limit });

      expect(hoisted.lastExecute?.timeoutMs).toBe(limit);
      // No idle clock handed over — the library cannot end the turn with
      // `AdapterIdleTimeoutError`, so it never ends with IDLE_TIMEOUT.
      expect(hoisted.lastExecute).not.toHaveProperty('idleTimeoutMs');
    });
  }

  it('[ac:ac-tura-funkcji-serwera-bez-podanego-lim] a server-function turn with the default limit (ASK_TURN_TIMEOUT_MS, 15 min) gets adapter options with no idle clock', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();

    await runAgentTurn(deps, { ...makeInput(), timeoutMs: ASK_TURN_TIMEOUT_MS });

    expect(hoisted.lastExecute?.timeoutMs).toBe(900_000);
    expect(hoisted.lastExecute).not.toHaveProperty('idleTimeoutMs');
  });

  it('[ac:ac-zdarzenie-adaptera-nie-zeruje-budzetu] an adapter event does not reset the budget: the host never re-arms the clock mid-call', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'working…' },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'tu1', input: { file_path: 'a.md' } },
      { type: 'tool_result', toolUseId: 'tu1', summary: 'ok' },
      { type: 'text_delta', text: 'more…' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const deadlines: Array<number | undefined> = [];
    hoisted.beforeEvent = () => {
      deadlines.push(deps.activeAdapters.get('t1')?.turnDeadline);
    };

    await runAgentTurn(deps, makeInput());

    // One adapter call, one budget: no event leads to a second `execute` (the
    // only way the host could hand the library a fresh budget), and the turn
    // deadline stays where the call started.
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.executes[0]?.idleTimeoutMs).toBe(IDLE_TIMEOUT_MS);
    expect(new Set(deadlines).size).toBe(1);
  });

  it('[ac:ac-tura-z-wywolaniem-narzedzia-ktore-nie] a turn with a tool call that never returns ends only at the turn limit — TIMEOUT, not IDLE_TIMEOUT', async () => {
    hoisted.events = [
      { type: 'tool_use', toolName: 'mcp__wedged__call', toolUseId: 'tu1', input: {} },
      // No `tool_result` ever comes: the library's idle clock stands; only the
      // turn limit (`timeoutMs`) fires.
      { type: 'error', error: new AdapterTimeoutError('claude-code', TURN_TIMEOUT_MS), phase: 'runtime' },
    ];
    const { deps } = makeDeps();
    const events: Array<Record<string, unknown>> = [];

    const err = await runAgentTurn(deps, { ...makeInput(), onEvent: (e) => events.push(e as never) }).catch(
      (e: unknown) => e,
    );

    expect(hoisted.lastExecute?.timeoutMs).toBe(TURN_TIMEOUT_MS);
    expect((err as AgentTurnError).code).toBe('TIMEOUT');
    expect(events.filter((e) => e.type === 'error').map((e) => e.code)).toEqual(['TIMEOUT']);
  });

  it('[ac:ac-hold-ktorego-ostatni-postep-przypada] a hold without progress whose cap zero point falls within one cap of the end of the limit ends with the time-limit error, not BACKGROUND_HOLD_EXPIRED', async () => {
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 900' },
      { type: 'result', sessionId: 's1' },
      // Parked: the turn limit runs out before the hold cap does.
      { type: 'error', error: new AdapterTimeoutError('claude-code', 15 * 60_000), phase: 'runtime' },
    ];
    const { deps } = makeDeps();
    const events: Array<Record<string, unknown>> = [];

    const err = await runAgentTurn(deps, {
      ...makeInput(),
      timeoutMs: 15 * 60_000,
      onEvent: (e) => events.push(e as never),
    }).catch((e: unknown) => e);

    expect((err as AgentTurnError).code).toBe('TIMEOUT');
    expect((err as AgentTurnError).code).not.toBe('BACKGROUND_HOLD_EXPIRED');
    expect(events.filter((e) => e.type === 'error').map((e) => e.code)).toEqual(['TIMEOUT']);
  });

  it('stores the turn deadline (start of the adapter call + turn limit) in the registry entry, and the turn\'s tools read the time left from it', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'working…' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const limit = 15 * 60_000;
    let seen: { deadline?: number; remaining: number | null; before: number; after: number } | null = null;
    let before = 0;
    hoisted.beforeEvent = () => {
      if (seen) return;
      const now = Date.now();
      seen = {
        deadline: deps.activeAdapters.get('t1')?.turnDeadline,
        remaining: turnRemainingMs(deps.activeAdapters, 't1', now),
        before,
        after: now,
      };
    };
    before = Date.now();

    await runAgentTurn(deps, { ...makeInput(), timeoutMs: limit });

    expect(seen).not.toBeNull();
    const s = seen as unknown as { deadline: number; remaining: number; before: number; after: number };
    expect(s.deadline).toBeGreaterThanOrEqual(s.before + limit);
    expect(s.deadline).toBeLessThanOrEqual(s.after + limit);
    expect(s.remaining).toBe(s.deadline - s.after);
    expect(s.remaining).toBeLessThanOrEqual(limit);
  });

  it('turnRemainingMs: null without a turn or a deadline, floored at 0 past the deadline', () => {
    const registry = new Map<string, Pick<ActiveAdapter, 'turnDeadline'>>([
      ['running', { turnDeadline: 10_000 }],
      ['no-call-yet', {}],
    ]);
    expect(turnRemainingMs(registry, 'running', 4_000)).toBe(6_000);
    expect(turnRemainingMs(registry, 'running', 12_000)).toBe(0);
    expect(turnRemainingMs(registry, 'no-call-yet', 0)).toBeNull();
    expect(turnRemainingMs(registry, 'absent', 0)).toBeNull();
  });

  for (const how of ['delivered', 'thrown'] as const) {
    it(`[ac:ac-tura-ktorej-czas-bez-pracy-w-toku-sum] ends a turn whose no-work time reaches the budget with IDLE_TIMEOUT, clears the queue and stops the children (${how})`, async () => {
      const idle = new AdapterIdleTimeoutError('claude-code', IDLE_TIMEOUT_MS);
      hoisted.events = [{ type: 'text_delta', text: 'thinking about it…' }];
      if (how === 'delivered') hoisted.events.push({ type: 'error', error: idle, phase: 'runtime' });
      else hoisted.beforeEvent = () => {
        throw idle;
      };
      const { deps } = makeDeps();
      withQueue(deps, ['queued while idle']);
      const childAbort = vi.fn();
      deps.activeAdapters.set('child', {
        requestId: 'r-child',
        adapter: { abort: childAbort },
        parentThreadId: 't1',
      } as never);
      const events: Array<Record<string, unknown>> = [];
      const input = { ...makeInput(), onEvent: (e: Record<string, unknown>) => events.push(e) };

      const err = await runAgentTurn(deps, input).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AgentTurnError);
      expect((err as AgentTurnError).code).toBe('IDLE_TIMEOUT');
      const terminal = events.filter((e) => e.type === 'error');
      expect(terminal).toHaveLength(1);
      expect(terminal[0]?.code).toBe('IDLE_TIMEOUT');
      // No HTTP abort behind it: the turn clears the queue and broadcasts it itself.
      expect(events).toContainEqual({ type: 'queue_cleared', texts: ['queued while idle'] });
      expect(childAbort).toHaveBeenCalledTimes(1);
    });
  }

  it('keeps AdapterAbortError a user Stop — ABORTED, queue untouched', async () => {
    hoisted.events = [{ type: 'error', error: new AdapterAbortError('claude-code'), phase: 'runtime' }];
    const { deps } = makeDeps();
    const clearQueued = vi.fn(() => []);
    (deps.chatService as unknown as { clearQueued: () => string[] }).clearQueued = clearQueued;
    const events: Array<Record<string, unknown>> = [];
    const input = { ...makeInput(), onEvent: (e: Record<string, unknown>) => events.push(e) };

    const err = await runAgentTurn(deps, input).catch((e: unknown) => e);

    expect((err as AgentTurnError).code).toBe('ABORTED');
    expect(events.find((e) => e.type === 'error')?.code).toBe('ABORTED');
    // The Stop route clears the queue itself; the turn must not do it twice.
    expect(clearQueued).not.toHaveBeenCalled();
  });
});

describe('runAgentTurn — timeouts and cascades (0.2.107 review)', () => {
  for (const how of ['delivered', 'thrown'] as const) {
    it(`a TIMEOUT stops the children too, and names the caller's cap for \`ask\` (${how})`, async () => {
      const timeout = new AdapterTimeoutError('claude-code', 15 * 60_000);
      hoisted.events = [{ type: 'text_delta', text: 'still going…' }];
      if (how === 'delivered') hoisted.events.push({ type: 'error', error: timeout, phase: 'runtime' });
      else hoisted.beforeEvent = () => {
        throw timeout;
      };
      const { deps } = makeDeps();
      const child = { requestId: 'r-child', adapter: { abort: vi.fn() }, parentThreadId: 't1' } as Record<string, unknown>;
      deps.activeAdapters.set('child', child as never);

      const err = await runAgentTurn(deps, { ...makeInput(), timeoutMs: 15 * 60_000 }).catch((e: unknown) => e);

      expect((err as AgentTurnError).code).toBe('TIMEOUT');
      expect((err as AgentTurnError).message).toBe('Agent took too long to respond (15 min cap)');
      expect((child.adapter as { abort: ReturnType<typeof vi.fn> }).abort).toHaveBeenCalledTimes(1);
      expect(child.cascadeReason).toBe('parent-timeout');
    });
  }

  it('an idle end tags the children, grandchildren included, with the reason', async () => {
    hoisted.events = [
      { type: 'error', error: new AdapterIdleTimeoutError('claude-code', IDLE_TIMEOUT_MS), phase: 'runtime' },
    ];
    const { deps } = makeDeps();
    const child = { requestId: 'r-c', adapter: { abort: vi.fn() }, parentThreadId: 't1' } as Record<string, unknown>;
    const grandchild = { requestId: 'r-g', adapter: { abort: vi.fn() }, parentThreadId: 'child' } as Record<string, unknown>;
    deps.activeAdapters.set('child', child as never);
    deps.activeAdapters.set('grandchild', grandchild as never);

    await runAgentTurn(deps, makeInput()).catch(() => undefined);

    expect(child.cascadeReason).toBe('parent-idle');
    expect(grandchild.cascadeReason).toBe('parent-idle');
  });

  for (const [reason, code] of [
    ['parent-idle', 'IDLE_TIMEOUT'],
    ['parent-timeout', 'TIMEOUT'],
    [undefined, 'ABORTED'],
  ] as const) {
    it(`a child aborted by a cascade reports ${code}, not a Stop nobody pressed (${reason ?? 'human Stop'})`, async () => {
      const { deps } = makeDeps();
      hoisted.events = [{ type: 'text_delta', text: 'working…' }];
      hoisted.beforeEvent = () => {
        const entry = deps.activeAdapters.get('t1');
        if (entry && reason) entry.cascadeReason = reason;
        throw new AdapterAbortError('claude-code');
      };
      const events: Array<Record<string, unknown>> = [];

      const err = await runAgentTurn(deps, { ...makeInput(), onEvent: (e) => events.push(e as never) }).catch(
        (e: unknown) => e,
      );

      expect((err as AgentTurnError).code).toBe(code);
      expect(events.find((e) => e.type === 'error')?.code).toBe(code);
    });
  }

  it('[ac:ac-swiadomy-abort-tury-wolajacego-przery] [ac:ac-swiadomy-abort-watku-rodzica-post-api] the caller\'s conscious abort reaches a delegated turn through `abortSignal`: the reason caller-abort lands on its entry before adapter.abort(), and the turn ends ABORTED naming the calling turn', async () => {
    const { deps } = makeDeps();
    const callerAbort = new AbortController();
    const pendingReject = vi.fn();
    deps.pendingInputs.set('q-open', { resolve: () => {}, reject: pendingReject, requestIdsForRequest: 'r1' } as never);
    let reasonAtAbort: unknown = 'unset';
    hoisted.events = [{ type: 'text_delta', text: 'working…' }];
    hoisted.beforeEvent = () => {
      const entry = deps.activeAdapters.get('t1')!;
      const abort = entry.adapter.abort.bind(entry.adapter);
      entry.adapter.abort = () => {
        reasonAtAbort = deps.activeAdapters.get('t1')?.cascadeReason;
        abort();
      };
      callerAbort.abort();
      throw new AdapterAbortError('claude-code');
    };

    const err = await runAgentTurn(deps, { ...makeInput(), abortSignal: callerAbort.signal }).catch((e: unknown) => e);

    expect(reasonAtAbort).toBe('caller-abort');
    expect(hoisted.aborts).toBeGreaterThanOrEqual(1);
    // Its open questions were cancelled with it.
    expect(pendingReject).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(AgentTurnError);
    expect((err as AgentTurnError).code).toBe('ABORTED');
    expect((err as AgentTurnError).message).toMatch(/calling turn was aborted/);
  });

  it('[ac:ac-abort-tury-watku-wolajacego-nie-przer] a delegated turn whose caller\'s signal never fires is not aborted by it', async () => {
    const { deps } = makeDeps();
    const callerAbort = new AbortController();
    hoisted.events = [
      { type: 'text_delta', text: 'done' },
      { type: 'result', sessionId: 's1' },
    ];

    const result = await runAgentTurn(deps, { ...makeInput(), abortSignal: callerAbort.signal });

    expect(result.answer).toBe('done');
    expect(hoisted.aborts).toBe(0);
    // The listener is gone once the turn ended: a later abort of the caller touches nothing.
    callerAbort.abort();
    expect(hoisted.aborts).toBe(0);
  });
});

/**
 * agent-adapters 0.9.12: a subagent re-entered via SendMessage starts again
 * under the SAME task id (`resumed: true`); the last completion ends it.
 */
describe('runAgentTurn — subagent re-entry (agent-adapters 0.9.12)', () => {
  it('persists every cycle of a re-entered subagent and forwards the resumed start', async () => {
    hoisted.events = [
      { type: 'subagent_started', taskId: 'task1', description: 'explore', toolUseId: 'tu_task' },
      { type: 'subagent_completed', taskId: 'task1', status: 'completed', summary: 'first' },
      {
        type: 'subagent_started',
        taskId: 'task1',
        description: 'follow-up',
        toolUseId: 'tu_send',
        resumed: true,
      },
      { type: 'subagent_completed', taskId: 'task1', status: 'completed', summary: 'second' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const starts: unknown[][] = [];
    const completions: unknown[][] = [];
    Object.assign(deps.chatService, {
      startSubagentTask: (...args: unknown[]) => starts.push(args),
      completeSubagentTask: (...args: unknown[]) => completions.push(args),
    });
    const events: Array<Record<string, unknown>> = [];

    await runAgentTurn(deps, { ...makeInput(), onEvent: (e) => events.push(e as never) });

    expect(starts).toEqual([
      ['t1', 'task1', 'explore', 'tu_task'],
      ['t1', 'task1', 'follow-up', 'tu_send'],
    ]);
    expect(completions.at(-1)).toEqual(['t1', 'task1', 'completed', 'second']);
    const started = events.filter((e) => e.type === 'subagent_started');
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({ taskId: 'task1', resumed: true });
  });
});

/**
 * 0.2.111 (M46): a banka continuation founds a NEW row whose first turn resumes the
 * referenced banka's session. What the turn runner owes that row: no system-prompt
 * snapshot (the CLI ignores a system prompt on resume, so the column would claim
 * something the agent never saw), a registry entry naming the session it resumes
 * (the dispatcher refuses a second resume of it with STREAM_IN_PROGRESS), and the
 * caller as the cascade parent.
 */
describe('runAgentTurn — resuming turns (0.2.111)', () => {
  it('does not write initial_system_prompt on a turn that resumes a session', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'resumed' },
      { type: 'result', sessionId: 's-prev' },
    ];
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as { setInitialSystemPrompt: (...a: unknown[]) => void };
    const write = vi.spyOn(cs, 'setInitialSystemPrompt');
    const input = makeInput();
    (input.thread as unknown as { lastSessionId: string }).lastSessionId = 's-prev';

    await runAgentTurn(deps, input);

    expect(write).not.toHaveBeenCalled();
    expect(hoisted.lastExecute?.resumeSessionId).toBe('s-prev');
  });

  it('[ac:ac-wyrenderowany-system-prompt-pierwszej] still writes it on a turn that opens a session', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'fresh' },
      { type: 'result', sessionId: 's-new' },
    ];
    const { deps } = makeDeps();
    const cs = deps.chatService as unknown as { setInitialSystemPrompt: (...a: unknown[]) => void };
    const write = vi.spyOn(cs, 'setInitialSystemPrompt');

    await runAgentTurn(deps, makeInput());

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toBe('t1');
  });

  it('registers the session a turn runs in the live-adapter registry, refreshed when the adapter reports it', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'x' },
      { type: 'result', sessionId: 's-reported' },
      // Anything after the `result` observes the refreshed entry.
      { type: 'text_delta', text: 'y' },
    ];
    const { deps } = makeDeps();
    const seen: Array<string | null | undefined> = [];
    const input = makeInput();
    (input.thread as unknown as { lastSessionId: string }).lastSessionId = 's-prev';
    input.onEvent = (e) => {
      const entry = deps.activeAdapters.get('t1');
      if (entry && (e as { type: string }).type !== 'done') seen.push(entry.sessionId);
    };

    await runAgentTurn(deps, input);

    expect(seen[0]).toBe('s-prev');
    expect(seen.at(-1)).toBe('s-reported');
  });
});

describe('abortChildTurns — continuation rows (0.2.111)', () => {
  it("cascades to the caller's continuation row but not to earlier rows of the same session", () => {
    const aborted: string[] = [];
    const entry = (id: string, parentThreadId: string): ActiveAdapter =>
      ({
        requestId: `r-${id}`,
        parentThreadId,
        sessionId: 'sess-shared',
        adapter: { abort: () => aborted.push(id) },
      }) as unknown as ActiveAdapter;
    const activeAdapters = new Map<string, ActiveAdapter>([
      ['earlier-row', entry('earlier-row', 'other-top-level')],
      ['continuation-row', entry('continuation-row', 'caller')],
    ]);

    abortChildTurns(activeAdapters, new Map(), 'caller');

    expect(aborted).toEqual(['continuation-row']);
  });
});

/**
 * 0.2.113: the resume-config snapshot's config half. The scope and the `new-thread`
 * prompt inputs are settled by the turn that opens a session; a resumed turn reuses
 * them, whatever config says by then.
 */
describe('runAgentTurn — session config is settled on the first turn (0.2.113)', () => {
  it('records the declared locked fields, the prompt inputs and the page-root block on turn 1', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's-new' }];
    hoisted.agent = { allowedPaths: ['/extra'] };
    const { deps, snapshots } = makeDeps();
    await runAgentTurn(deps, makeInput());
    const snap = snapshots.at(-1)!;
    expect(snap.lockedConfig).toMatchObject({
      'agent.allowedPaths': ['/extra'],
      'agent.disallowedPaths': [],
    });
    // 2.1.8: the artifact dirs are fixed system roots — no `*Dir` config key is locked any more.
    for (const k of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir']) {
      expect(snap.lockedConfig).not.toHaveProperty(k);
    }
    expect(snap.promptConfig).toHaveProperty('writingStyle');
    expect(snap.pageRootDirs).toEqual(PAGE_ROOTS_ABS);
  });

  it('a resumed turn runs on the session scope, not on the current config', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's-prev' }];
    // Config moved on since the session opened — a new thread would get this.
    hoisted.agent = { allowedPaths: ['/moved-on'] };
    const { deps, storedSnapshot } = makeDeps();
    storedSnapshot.json = JSON.stringify({
      model: 'claude-opus-5',
      architectureConfig: {},
      allowedPaths: ['/frozen'],
      disallowedPaths: ['/deny'],
      pageRootDirs: ['/pages-then'],
      lockedConfig: { 'agent.allowedPaths': ['/frozen'] },
      promptConfig: { name: 'Then', language: null, conversationalLanguage: null, writingStyle: 'style-then' },
    });
    const input = makeInput();
    (input.thread as unknown as { lastSessionId: string }).lastSessionId = 's-prev';
    const resolveForContext = vi.fn(() => ({ listing: [], bindingSkill: null }));
    (deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };

    await runAgentTurn(deps, input);

    expect(hoisted.lastExecute?.allowedPaths).toEqual(['/frozen']);
    expect(hoisted.lastExecute?.disallowedPaths).toEqual(['/deny']);
    const sandbox = (hoisted.lastExecute?.architectureConfig as { claude_sandbox: { filesystem: Record<string, string[]> } })
      .claude_sandbox.filesystem;
    expect(sandbox.denyWrite).toEqual(['/deny', '/pages-then']);
    // The writing style the thread started with, not the one config holds now.
    expect(resolveForContext).toHaveBeenCalledWith('chat', { writingStyle: 'style-then' });
  });

  it('a snapshot from before 0.2.113 (no lockedConfig) keeps the per-turn scope', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's-prev' }];
    hoisted.agent = { allowedPaths: ['/current'] };
    const { deps, storedSnapshot } = makeDeps();
    storedSnapshot.json = JSON.stringify({ model: 'm', architectureConfig: {}, allowedPaths: ['/old'], disallowedPaths: [] });
    const input = makeInput();
    (input.thread as unknown as { lastSessionId: string }).lastSessionId = 's-prev';
    await runAgentTurn(deps, input);
    expect(hoisted.lastExecute?.allowedPaths).toContain('/current');
  });
});

/**
 * 0.2.114: `turn_start.turnStartedAt` — start of the turn or of the last merged
 * dispatch. One marker scopes both the replay buffer and the client's turn
 * clock: a merged dispatch resets both, a continuation (background task or
 * delegation) and a mid-turn push reset neither.
 */
describe('runAgentTurn — 0.2.114 turnStartedAt on turn_start', () => {
  type ReplayView = { replay: { events: Array<Record<string, unknown>>; turnStart: Record<string, unknown> } };
  const activeOf = (deps: AgentTurnDeps) => (deps.activeAdapters as Map<string, ReplayView>).get('t1')!;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Drains exactly one queued batch, so the turn runs a merged dispatch. */
  function queueOneFollowUp(deps: AgentTurnDeps): void {
    let drained = false;
    (deps.chatService as unknown as { popAllQueued: () => Array<{ prompt: string }> }).popAllQueued = () => {
      if (drained) return [];
      drained = true;
      return [{ prompt: 'queued follow-up' }];
    };
  }

  it('the turn start carries turnStartedAt equal to its timestamp, held on replay.turnStart', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'hi' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    let turnStart: Record<string, unknown> | null = null;
    hoisted.beforeEvent = () => {
      turnStart ??= { ...activeOf(deps).replay.turnStart };
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    expect(typeof turnStart!.turnStartedAt).toBe('string');
    expect(new Date(turnStart!.turnStartedAt as string).toISOString()).toBe(turnStart!.turnStartedAt);
    expect(turnStart!.turnStartedAt).toBe(turnStart!.timestamp);
    // Not sent live to the POST sender — joiners get it through the replay only.
    expect(emitted.some((e) => e.type === 'turn_start')).toBe(false);
  });

  it.each([
    [
      'a background task',
      [
        { type: 'text_delta', text: 'Backgrounding. ' },
        { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 5' },
        { type: 'result', sessionId: 's-held', backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
        { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success' },
        { type: 'text_delta', text: 'Continuation.' },
        { type: 'result', sessionId: 's-final' },
      ],
    ],
    [
      'a delegation',
      [
        { type: 'text_delta', text: 'Delegating. ' },
        { type: 'subagent_started', taskId: 'sub_1', description: 'Explore', toolUseId: 'tool_q' },
        { type: 'result', sessionId: 's-parked' },
        { type: 'subagent_completed', taskId: 'sub_1', status: 'completed' },
        { type: 'text_delta', text: 'Continuation.' },
        { type: 'result', sessionId: 's-final' },
      ],
    ],
  ])('[ac:ac-kontynuacja-po-zadaniu-w-tle-lub-dele] [ac:ac-turn-start-kontynuacji-niesie-turnsta] a continuation after %s inherits turnStartedAt and resets nothing', async (_label, events) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-25T10:12:03.000Z'));
    hoisted.events = events;
    const { deps } = makeDeps();
    let before: Record<string, unknown> | null = null;
    let replayAtEnd: Array<Record<string, unknown>> = [];
    let turnStartAtEnd: Record<string, unknown> | null = null;
    hoisted.beforeEvent = (event) => {
      before ??= { ...activeOf(deps).replay.turnStart };
      if (event.type === 'result') vi.setSystemTime(new Date('2026-09-25T10:14:52.000Z'));
      if (event.type === 'result' && event.sessionId === 's-final') {
        replayAtEnd = [...activeOf(deps).replay.events];
        turnStartAtEnd = { ...activeOf(deps).replay.turnStart };
      }
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    const cont = emitted.find((e) => e.type === 'turn_start')!;
    expect(cont.userMessageId).toBe(before!.userMessageId);
    expect(cont.assistantMessageId).toBe(before!.assistantMessageId);
    expect(cont.turnStartedAt).toBe('2026-09-25T10:12:03.000Z');
    expect(cont.timestamp).toBe('2026-09-25T10:14:52.000Z');
    // replay.turnStart untouched; the buffer holds BOTH segments, the
    // continuation's turn_start appended after the parked result.
    expect(turnStartAtEnd).toEqual(before);
    const types = replayAtEnd.map((e) => e.type);
    expect(types.indexOf('turn_start')).toBeGreaterThan(types.indexOf('result'));
    expect(replayAtEnd.find((e) => e.type === 'text_delta')?.text).toMatch(/^(Backgrounding|Delegating)/);
    expect(replayAtEnd.filter((e) => e.type === 'text_delta').at(-1)?.text).toBe('Continuation.');
  });

  it('[ac:ac-wiadomosc-wepchnieta-w-trakcie-pracy] a mid-turn push mints no turn_start and leaves replay.turnStart as is', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'Working. ' },
      { type: 'user_message', text: 'pushed mid-turn', timestamp: Date.now() },
      { type: 'text_delta', text: 'Still working.' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const seen: Array<Record<string, unknown>> = [];
    hoisted.beforeEvent = () => {
      seen.push(activeOf(deps).replay.turnStart);
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    expect(emitted.filter((e) => e.type === 'turn_start')).toHaveLength(0);
    expect(new Set(seen).size).toBe(1);
  });

  it('[ac:ac-merged-dispatch-zeruje-zegar-tury] [ac:ac-turn-start-po-merged-dispatch-niesie] a merged dispatch mints new ids and a new turnStartedAt, and resets the replay buffer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-25T10:00:00.000Z'));
    hoisted.events = [{ type: 'text_delta', text: 'first' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    queueOneFollowUp(deps);
    let first: Record<string, unknown> | null = null;
    let second: Record<string, unknown> | null = null;
    let eventsAtSecond: Array<Record<string, unknown>> = [];
    hoisted.beforeEvent = (event) => {
      const active = activeOf(deps);
      if (hoisted.executes.length === 1) {
        first ??= active.replay.turnStart;
        if (event.type === 'result') vi.setSystemTime(new Date('2026-09-25T10:05:00.000Z'));
      } else if (!second) {
        second = active.replay.turnStart;
        eventsAtSecond = [...active.replay.events];
      }
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await runAgentTurn(deps, input);

    expect(first!.turnStartedAt).toBe('2026-09-25T10:00:00.000Z');
    expect(second!.turnStartedAt).toBe('2026-09-25T10:05:00.000Z');
    expect(second!.timestamp).toBe(second!.turnStartedAt);
    expect(second!.assistantMessageId).not.toBe(first!.assistantMessageId);
    expect(second!.userMessageId).not.toBe(first!.userMessageId);
    // Sent live, and the buffer restarted with it.
    expect(emitted.find((e) => e.type === 'turn_start')).toEqual(second);
    expect(eventsAtSecond).toEqual([]);
  });
});

/**
 * 2.1.13 (M05 turn runtime `zbqomxbo`, M10 `bu7efowe` / `i1nvq4ju`, M48 `da1d88do`)
 * — the plan reaches the turn's prompt only as M10's `<current_plan>` (address and
 * version, never the body), the turn runtime has no plan block of its own any more,
 * and the `<tooling>` line of the plan server is derived from the REAL plan-tools
 * registration: six tools, `create_plan` among them.
 */
describe('runAgentTurn — plan in the prompt (2.1.13)', () => {
  const PINNED = {
    path: 'migracja-kontraktow-wire.md',
    frontmatter: { title: 'Migracja kontraktów wire', applied: false },
    body: '# Migracja\n\nUNIQUE-PLAN-BODY-LINE\n',
    content: '---\ntitle: Migracja kontraktów wire\n---\n# Migracja\n\nUNIQUE-PLAN-BODY-LINE\n',
    hash: 'plan-hash-85fa8219',
    currentVersion: 4,
    createdAt: '2026-08-14T09:12:00Z',
    updatedAt: '2026-08-19T12:35:00Z',
  };

  async function promptFor(opts: {
    plan?: unknown;
    contextType?: string;
    planMode?: boolean;
  }): Promise<{ prompt: string; askedFor: string[] }> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(opts.contextType ?? 'chat'));
    const askedFor: string[] = [];
    (deps as unknown as { planService: { getByThread: (id: string) => Promise<unknown> } }).planService = {
      getByThread: async (id: string) => {
        askedFor.push(id);
        return opts.plan ?? null;
      },
    };
    const input = makeInput();
    const thread = input.thread as unknown as { contextType: string; planMode: boolean };
    thread.contextType = opts.contextType ?? 'chat';
    thread.planMode = opts.planMode ?? false;
    await runAgentTurn(deps, input);
    return { prompt: String(hoisted.lastExecute?.systemPrompt), askedFor };
  }

  const SIX_TOOL_LINE =
    '<mcp name="plan-tools">create_plan, get_plan, update_plan, list_plan_versions, get_plan_version, mark_plan_applied</mcp>';

  it('[ac:zbqomxbo] a pinned plan reaches the prompt as M10\'s <current_plan> (path + version) — no "Current plan for this thread" block, no body, no hash; the content is left to get_plan', async () => {
    const { prompt, askedFor } = await promptFor({ plan: PINNED });
    // The turn asks the plan module for the thread's pinned plan…
    expect(askedFor).toEqual(['t1']);
    // …and hands it to the M10 block, whose shape is M10's.
    expect(prompt).toContain(
      '<current_plan path="migracja-kontraktow-wire.md" version="4">\n' +
        "The plan's content is NOT in this prompt — read it with get_plan.\n" +
        'This plan is a working document, not a source of truth: what the system does now is stated only by the specification, and what it did by its releases.\n' +
        '</current_plan>',
    );
    expect(prompt.split('<current_plan ').length - 1).toBe(1);
    // The runtime's own block of 2.1.12 is gone — its header and the content it carried.
    expect(prompt).not.toContain('Current plan for this thread');
    expect(prompt).not.toContain('UNIQUE-PLAN-BODY-LINE');
    expect(prompt).not.toContain('plan-hash-85fa8219');
    // The one way to the content is mounted in the same turn.
    expect(Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>)).toContain('plan-tools');
    expect(prompt).toMatch(/<mcp name="plan-tools">[^<]*\bget_plan\b[^<]*<\/mcp>/);
  });

  it('[ac:zbqomxbo] no plan pinned to the thread → the prompt carries no plan block at all', async () => {
    const { prompt } = await promptFor({ plan: null });
    expect(prompt).not.toContain('<current_plan');
    expect(prompt).not.toContain('Current plan for this thread');
  });

  it('[ac:da1d88do#plan-tools-szesc-narzedzi] with plan-tools mounted, the <mcp name="plan-tools"> line names six tools — get_plan, update_plan, list_plan_versions, get_plan_version, mark_plan_applied and create_plan', async () => {
    // ASSUMPTION:dev-0006 — six tools (the M48 rule), not the five of `szablon-tooling-plan-tools`.
    const { prompt } = await promptFor({});
    const line = prompt.split('\n').find((l) => l.includes('<mcp name="plan-tools">')) ?? '';
    const named = /<mcp name="plan-tools">([^<]*)<\/mcp>/.exec(line)?.[1].split(', ') ?? [];
    expect(named.sort()).toEqual(
      ['get_plan', 'update_plan', 'list_plan_versions', 'get_plan_version', 'mark_plan_applied', 'create_plan'].sort(),
    );
    expect(line.trim()).toBe(SIX_TOOL_LINE);
  });

  it('[ac:i1nvq4ju] the plan-tools line stands in <tooling> iff the plan server is registered in the turn, and plan mode does not remove it', async () => {
    const off = (await promptFor({ planMode: false })).prompt;
    const on = (await promptFor({ planMode: true })).prompt;
    expect(off).toContain(SIX_TOOL_LINE);
    expect(on).toContain(SIX_TOOL_LINE);
    // Inside the tooling block, not elsewhere.
    const tooling = on.slice(on.indexOf('<tooling>'), on.indexOf('</tooling>'));
    expect(tooling).toContain(SIX_TOOL_LINE);
    // A turn whose profile registers no plan server (codebase_chat) carries no plan-tools line.
    const brief = await promptFor({ contextType: 'codebase_chat' });
    expect(Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>)).not.toContain('plan-tools');
    expect(brief.prompt).not.toContain('<mcp name="plan-tools"');
  });
});


/**
 * 2.1.57 (M44 `317cwhlj` / `kegqwiy9` / `3f5ej79s`, M13 `mbladez6`, M11 `6exnmup9`,
 * M23 `m23akc01`) — the turn handler owns the whole `mcpServers` argument and
 * builds it in three steps: the host pool (entity servers, custom servers and the
 * host's `reference-tools` / `release-tools`, registered in the pool like a
 * plugin's server), the handler's own servers by context type, and the profile
 * gate. The pool here is what `ProjectPluginHost.buildMcpServers()` hands over,
 * built from real `createMcpServer` handles whose tool names are real catalog
 * rows, so the gate classifies them as it does in production.
 */
describe('runAgentTurn — the turn argument: host pool, handler servers, profile gate (2.1.57)', () => {
  function fixture(name: string, tools: string[]) {
    return createMcpServer({
      name,
      tools: tools.map((t) =>
        mcpTool(t, `${t} fixture`, { x: z.string().optional() }, async () => ({
          content: [{ type: 'text' as const, text: t }],
        })),
      ),
    });
  }

  const POOL_FACTORIES: ReadonlyArray<readonly [string, string[]]> = [
    ['entity-tools', ['get_entities', 'create_entities']],
    ['reference-tools', ['find_references', 'create_tag']],
    ['release-tools', ['release_diff']],
  ];

  /**
   * Fresh handles per call, like the real host's factories — and, like the real
   * host, `include` is applied by NAME before a factory runs. `built` records
   * every factory invocation of the turn.
   */
  function hostPool(built: string[] = [], extra: ReadonlyArray<readonly [string, string[]]> = []) {
    return (o?: HostBuildOpts) =>
      [...POOL_FACTORIES, ...extra]
        .filter(([name]) => !o?.include || o.include(name))
        .map(([name, tools]) => {
          built.push(name);
          return { name, server: fixture(name, tools) };
        });
  }

  async function turnFor(
    contextType: string,
    opts: {
      patchPath?: string | null;
      briefPath?: string | null;
      parentThreadId?: string | null;
      delegatedBy?: string | null;
      planMode?: boolean;
      events?: Array<Record<string, unknown>>;
      /** Last word on the rig before the turn runs (skill registry, resolver, …). */
      setup?: (deps: AgentTurnDeps) => void;
    } = {},
  ) {
    hoisted.events = opts.events ?? [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(contextType));
    const built: string[] = [];
    (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers =
      hostPool(built);
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({ projects: [] });
    (deps as unknown as { specSkillTools: SpecSkillTools }).specSkillTools = new SpecSkillTools(
      { skillsRoot: () => undefined },
      'p1',
    );
    const input = makeInput();
    const thread = input.thread as unknown as {
      contextType: string;
      patchPath: string | null;
      briefPath: string | null;
      parentThreadId: string | null;
      delegatedBy: string | null;
      planMode: boolean;
    };
    thread.contextType = contextType;
    thread.patchPath = opts.patchPath ?? null;
    thread.briefPath = opts.briefPath ?? null;
    thread.parentThreadId = opts.parentThreadId ?? null;
    thread.delegatedBy = opts.delegatedBy ?? null;
    thread.planMode = opts.planMode ?? false;
    opts.setup?.(deps);
    await runAgentTurn(deps, input);
    const servers = (hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>;
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    /** The declared tools of a mounted server, read off the `<tooling>` line the inventory derives from the mount. */
    const toolsOf = (server: string): string[] | null => {
      const m = new RegExp(`<mcp name="${server}">([^<]*)</mcp>`).exec(prompt);
      return m ? m[1]!.split(',').map((t) => t.trim()) : null;
    };
    return { deps, built, mounted: Object.keys(servers).sort(), servers, prompt, toolsOf };
  }

  const CHAT_SET = [
    'c4s-tools',
    'entity-tools',
    'plan-tools',
    'reference-tools',
    'release-tools',
    'skill-tools',
    'spec-skill-tools',
    'transagent-tools',
    'workspace-tools',
  ];

  it('[section:317cwhlj] [section:kegqwiy9] the handler assembles the whole mcpServers argument: pool servers (reference-tools, release-tools with the entity servers) plus its own, one map', async () => {
    const { mounted, prompt } = await turnFor('chat');
    expect(mounted).toEqual(CHAT_SET);
    // reference-tools / release-tools come from the pool — with an empty pool the
    // handler appends neither of them on its own.
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({ projects: [] });
    await runAgentTurn(deps, makeInput());
    const bare = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
    expect(bare).not.toContain('reference-tools');
    expect(bare).not.toContain('release-tools');
    // The inventory names the same set the adapter receives.
    for (const name of CHAT_SET) expect(prompt, name).toContain(`<mcp name="${name}"`);
  });

  it('[section:3f5ej79s] a pool entry colliding with a handler server name is replaced by the handler entry — mounted once, with the handler\'s tools', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const built: string[] = [];
    (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = hostPool(
      built,
      [['plan-tools', ['find_references']]],
    );
    await runAgentTurn(deps, makeInput());
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    const lines = prompt.match(/<mcp name="plan-tools"[^\n]*/g) ?? [];
    expect(lines).toHaveLength(1);
    // The handler's plan-tools (its own plan operations), not the pool's fixture.
    expect(lines[0]).not.toContain('find_references');
    expect(lines[0]).toContain('update_plan');
    // The shadowed pool factory is never even built.
    expect(built).not.toContain('plan-tools');
    expect(built).toContain('entity-tools');
  });

  it('[section:3f5ej79s] [section:6exnmup9] pages_reader = the pool plus plan-tools, skill-tools and workspace-tools; the profile gate cuts the write tools and leaves the reads', async () => {
    const { mounted, toolsOf } = await turnFor('pages_reader');
    expect(mounted).toEqual(
      ['entity-tools', 'plan-tools', 'reference-tools', 'release-tools', 'skill-tools', 'workspace-tools'].sort(),
    );
    expect(toolsOf('entity-tools')).toEqual(['get_entities']);
    expect(toolsOf('reference-tools')).toEqual(['find_references']);
    // The same pool under chat keeps the writes.
    const chat = await turnFor('chat');
    expect(chat.toolsOf('entity-tools')).toEqual(['get_entities', 'create_entities']);
    expect(chat.toolsOf('reference-tools')).toEqual(['find_references', 'create_tag']);
  });

  it('[section:m23akc01] a patch thread gets the full chat set without transagent-tools — c4s-tools and spec-skill-tools included — plus patch-tools', async () => {
    const { mounted } = await turnFor('patch', { patchPath: 'p.md' });
    expect(mounted).toEqual(
      [...CHAT_SET.filter((n) => n !== 'transagent-tools'), 'patch-tools'].sort(),
    );
  });

  it('[ac:ac-watek-wartosci-z-przypieta-postura-tr] a pages_reader turn runs with planMode=true whatever the thread flag says (the row\'s pinned posture), strips c4s-tools and transagent-tools, keeps plan-tools, and mutates no spec (write tools withheld)', async () => {
    const { mounted, toolsOf } = await turnFor('pages_reader', { planMode: false });
    expect(hoisted.lastExecute?.planMode).toBe(true);
    expect(mounted).not.toContain('c4s-tools');
    expect(mounted).not.toContain('transagent-tools');
    expect(mounted).toContain('plan-tools');
    expect(toolsOf('entity-tools')).not.toContain('create_entities');
    expect(toolsOf('reference-tools')).not.toContain('create_tag');
  });

  it('[ac:ac-mcp-server-c4s-tools-jest-whitelistowa] in a peer turn the ask tool is cut, although the value\'s row names c4s-tools', async () => {
    // M74 `t6h0l0p3`: the codebase_chat row of a Codebase project names `consultations:dispatch` …
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.cells.others).toContain('consultations:dispatch');
    const asPeer = (deps: AgentTurnDeps) => {
      (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () => true;
    };
    // … and in a peer turn (M44 `sf7rtxwi`) the consultation modifier cuts it, so the server is not mounted.
    const peer = await turnFor('codebase_chat', { briefPath: 'b.md', setup: asPeer });
    expect(peer.mounted).not.toContain('c4s-tools');
    expect(peer.prompt).not.toContain('<mcp name="c4s-tools"');
    // Outside a peer turn the same value mounts it.
    expect((await turnFor('codebase_chat', { briefPath: 'b.md' })).mounted).toContain('c4s-tools');
  });

  it('[ac:ac-prompt-nie-niesie-osobnego-bloku-inst] the prompt carries no separate consultation-instruction block: c4s-tools appears as an inventory line, and the call contract only in the tool description', async () => {
    const { prompt } = await turnFor('chat');
    expect(prompt).toContain('<mcp name="c4s-tools">ask</mcp>');
    expect(prompt).not.toContain('<c4s_tools_usage');
    // The contract lives in the operation's own description, which the prompt does not repeat.
    const description = buildC4sToolsServer('default').tools[0]!.description;
    expect(description.length).toBeGreaterThan(40);
    expect(prompt).not.toContain(description.slice(0, 40));
  });

  it('[ac:ac-serwer-skill-tools-jest-zamontowany-w] skill-tools is mounted in all four context types — brief included, with no filesystem built-in', async () => {
    for (const [contextType, opts] of [
      ['chat', {}],
      ['patch', { patchPath: 'p.md' }],
      ['pages_reader', {}],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      expect((await turnFor(contextType, opts)).mounted, contextType).toContain('skill-tools');
    }
    // The last turn was brief: no file built-ins there at all.
    const groups = turnDeniedGroups(hoisted.lastExecute);
    expect(groups).toEqual(expect.arrayContaining(['file-read', 'file-write', 'shell']));
  });

  /** 2.1.121 (M21 `m21ctxreg`): a brief turn's code-tools, from a stand-in factory of the project context. */
  const withCodeTools = (deps: AgentTurnDeps) => {
    (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () => fixture('code-tools', ['spec_project_release_diff']) as never,
    };
  };

  /**
   * M74 `t6h0l0p3`: the pool's release-tools carrying every release tool, so the turn's
   * cell filter decides which of them a codebase_chat turn keeps; plus the stand-in code-tools.
   */
  const withCodeToolsAndReleasePool = (deps: AgentTurnDeps) => {
    withCodeTools(deps);
    const pool: ReadonlyArray<readonly [string, string[]]> = [
      ...POOL_FACTORIES.filter(([name]) => name !== 'release-tools'),
      ['release-tools', ['release_list', 'release_show', 'release_diff', 'release_create', 'release_update']],
    ];
    (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = (o) =>
      pool
        .filter(([name]) => !o?.include || o.include(name))
        .map(([name, tools]) => ({ name, server: fixture(name, tools) }));
  };
  /**
   * The own-project release tools a codebase_chat turn keeps: the reads through `*:read`
   * and, since 2.2.38 (M74 `t6h0l0p3`, `aaico1m4`), `release_create` / `release_update`
   * through `releases:write` in `self` (the turn's effective plan mode is always off).
   */
  const CODEBASE_RELEASE_TOOLS = ['release_create', 'release_diff', 'release_list', 'release_show', 'release_update'];

  it('[ac:ac-watek-brief-w-projekcie-codebase-ma-s] [section:t6h0l0p3] a codebase_chat thread with a brief mounts brief-tools, code-tools, skill-tools and release-tools with the release reads and writes — no entity servers, no reference-tools, no plan-tools, no transagent-tools', async () => {
    const { mounted, toolsOf } = await turnFor('codebase_chat', { briefPath: 'b.md', setup: withCodeToolsAndReleasePool });
    // ASSUMPTION:dev-0014 — the M44 row adds workspace-tools to every type, codebase_chat included.
    for (const name of ['brief-tools', 'code-tools', 'skill-tools', 'workspace-tools']) expect(mounted, name).toContain(name);
    // Since 2.2.38 (M74 `t6h0l0p3`, `aaico1m4`) `releases:write` in `self` brings
    // `release_create` and `release_update` next to the reads of `*:read`.
    expect(mounted).toContain('release-tools');
    expect([...(toolsOf('release-tools') ?? [])].sort()).toEqual(CODEBASE_RELEASE_TOOLS);
    for (const name of ['entity-tools', 'reference-tools', 'plan-tools', 'transagent-tools', 'workflow-tools']) {
      expect(mounted, name).not.toContain(name);
    }
  });

  it('[section:3f5ej79s] [section:pmm7cm4c] [section:dcb29sjo] [section:t6h0l0p3] a codebase_chat turn mounts neither the entity-tools nor the reference-tools pool server, but mounts release-tools with the own-project release reads and writes', async () => {
    const { mounted, prompt, toolsOf } = await turnFor('codebase_chat', { briefPath: 'b.md', setup: withCodeToolsAndReleasePool });
    // Whether a pool factory runs before the cell filter drops its server is not specified;
    // the mount is (M44 `3f5ej79s`).
    for (const name of ['entity-tools', 'reference-tools']) {
      expect(mounted, name).not.toContain(name);
      expect(prompt, name).not.toContain(`<mcp name="${name}"`);
    }
    // M74 `t6h0l0p3`: release-tools stays; since 2.2.38 (`aaico1m4`) `releases:write`
    // in `self` brings `release_create` and `release_update` next to the reads.
    expect(mounted).toContain('release-tools');
    expect(prompt).toContain('<mcp name="release-tools"');
    expect([...(toolsOf('release-tools') ?? [])].sort()).toEqual(CODEBASE_RELEASE_TOOLS);
    // A chat turn, by contrast, builds the whole pool.
    const chat = await turnFor('chat');
    expect(new Set(chat.built)).toEqual(new Set(['entity-tools', 'reference-tools', 'release-tools']));
  });

  /**
   * 2.1.139 (M70 `spsrlmu3`, M05 `9nf8klq0`): the `workflow_editor` row names
   * `release-tools` next to `workflow-description-tools` — by name, not through
   * the pool position — and `release-tools` is not gated by `pages`, so a
   * Workflow project (capability `workflow`, no `pages`) mounts it.
   */
  const RELEASE_TOOLS = ['release_list', 'release_show', 'release_diff', 'release_create', 'release_update'];
  const workflowEditorTurn = async () => {
    const built: string[] = [];
    const result = await turnFor('workflow_editor', {
      // The project type is workflow (M69 `0pcdt4br`), read from the type registry by `turnFor`.
      setup: (deps) => {
        (deps as unknown as { workflowDescriptionTools: { build: () => unknown } }).workflowDescriptionTools = {
          build: () => fixture('workflow-description-tools', ['get_workflow_description', 'update_workflow_description']),
        };
        (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = (o) =>
          (
            [
              ['entity-tools', ['get_entities', 'create_entities']],
              ['reference-tools', ['find_references', 'create_tag']],
              ['release-tools', RELEASE_TOOLS],
            ] as const
          )
            .filter(([name]) => !o?.include || o.include(name))
            .map(([name, tools]) => {
              built.push(name);
              return { name, server: fixture(name, [...tools]) };
            });
      },
    });
    return { ...result, built };
  };

  it('[ac:ac-tura-workflow-editor-ma-zamontowany-s] [section:spsrlmu3] a workflow_editor turn has release-tools mounted, next to workflow-description-tools, with every release tool through the profile gate', async () => {
    const { mounted, toolsOf } = await workflowEditorTurn();
    expect(mounted).toContain('workflow-description-tools');
    expect(mounted).toContain('release-tools');
    // Named in the row, not the pool: nothing else the pool carries is mounted.
    expect(mounted).not.toContain('entity-tools');
    expect(mounted).not.toContain('reference-tools');
    // release_create / release_update are `write`, the rest `read`: the row's `read, write` admits them all.
    expect([...(toolsOf('release-tools') ?? [])].sort()).toEqual([...RELEASE_TOOLS].sort());
  });

  it('[ac:ac-w-projekcie-bez-mozliwosci-pages-pula] in a project without pages, the workflow_editor turn\'s server pool contains release-tools', async () => {
    const { built, deps } = await workflowEditorTurn();
    expect((deps as { capabilities?: ReadonlySet<string> }).capabilities?.has('pages')).toBe(false);
    // The criterion: the pool contains release-tools. Which other pool factories run before
    // the cell filter drops their servers is not specified (M44 `3f5ej79s` speaks of the mount).
    expect(built).toContain('release-tools');
  });

  it('a codebase_chat thread with a brief carries its tool posture (no file built-ins, the brief saved through update_brief, no plan/entity tools) inside <interaction_context type="codebase_chat">', async () => {
    const { prompt } = await turnFor('codebase_chat', { briefPath: 'b.md' });
    const block = /<interaction_context type="codebase_chat">([\s\S]*?)<\/interaction_context>/.exec(prompt)?.[1];
    expect(block).toBeDefined();
    // 2.1.151 (M74 `szablon-interaction-context-codebase-chat`): no file built-ins at all; the brief is saved through update_brief.
    expect(block).toContain('You hold no file, shell or web built-in tools.');
    expect(block).toContain('A brief is not edited on disk: you take its body from get_brief and save it through update_brief.');
    expect(block).toContain('You have NO plan tools and NO entity tools.');
  });

  it('[ac:ac-watek-context-type-patch-ma-zamontowa] a patch thread has patch-tools mounted', async () => {
    const { mounted, toolsOf } = await turnFor('patch', { patchPath: 'p.md' });
    expect(mounted).toContain('patch-tools');
    expect(toolsOf('patch-tools')).toEqual(['get_patch', 'mark_patch_applied', 'mark_patch_rejected']);
  });

  it('[ac:ac-watek-chat-nie-ma-narzedzia-mark-patc] P-CT1: a chat thread has no mark_patch_rejected — neither mounted nor named in <tooling>', async () => {
    const { mounted, toolsOf, prompt } = await turnFor('chat');
    expect(mounted).not.toContain('patch-tools');
    for (const server of mounted) expect(toolsOf(server) ?? [], server).not.toContain('mark_patch_rejected');
    expect(prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\bmark_patch_rejected\b/);
  });

  // ── 2.1.88 (M21 `m21bauth` / `m21ctxreg`, M23 `m23pctx1` / `jbcb06l2`) — the brief
  // and patch threads derive their surface from their rows; their domain rules are
  // the body of `<interaction_context>`, and their methodology is a subfile of the
  // active writing style, read through skill-tools.

  /** The body of `<interaction_context type="…">` in a prompt, or `undefined`. */
  const interactionBody = (prompt: string, type: string): string | undefined =>
    new RegExp(`<interaction_context type="${type}">\\n([\\s\\S]*?)\\n</interaction_context>`).exec(prompt)?.[1];

  /** A real skill registry holding one writing style whose package carries both workflow subfiles. */
  async function styleRig(opts: { styleActive: boolean; extraContextual?: { slug: string; content: string } }) {
    const { SkillRegistry } = await import('../services/skill-registry.js');
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.addPluginStyle({
      slug: 'house-style',
      title: 'House Style',
      description: 'The house writing style.',
      language: 'en',
      content: '# House Style\n\nRead workflows/brief.md or workflows/patch.md for the genre you write.\n',
      files: {
        'workflows/brief.md': 'BRIEF METHODOLOGY — partition the diff by module, then narrate.\n',
        'workflows/patch.md': 'PATCH METHODOLOGY — verify the spec state before every write.\n',
      },
    });
    if (opts.extraContextual) {
      registry.addPluginSkill({
        slug: opts.extraContextual.slug,
        title: opts.extraContextual.slug,
        description: `The ${opts.extraContextual.slug} skill.`,
        language: 'en',
        scope: 'contextual',
        content: opts.extraContextual.content,
      });
    }
    const skillResolver = {
      resolveWritingStyle: () => null,
      resolveForContext: () => ({
        listing: opts.extraContextual
          ? [{ slug: opts.extraContextual.slug, description: `The ${opts.extraContextual.slug} skill.`, origin: 'plugin' as const }]
          : [],
        bindingSkill: opts.styleActive ? { slug: 'house-style', title: 'House Style', source: 'writing-style' as const } : null,
      }),
    };
    return (deps: AgentTurnDeps) => {
      (deps as unknown as { skillRegistry: unknown }).skillRegistry = registry;
      (deps as unknown as { skillResolver: unknown }).skillResolver = skillResolver;
    };
  }

  /**
   * 2.1.121 (M21 `r3fozhs4`, `7do85jgj`) — the styleRig registry plus the host skill
   * `brief-authoring` (registerBriefAuthoringSkill), answered by the REAL SkillResolver,
   * whose `Wiążący skill` declarations are the rows of the registry. The resolver is
   * pinned to the style the rig makes active (or to none), so a turn of a
   * `writing-style` row would bind `house-style` — the brief row must not.
   */
  async function briefAuthoringRig(opts: { styleActive: boolean }) {
    const { SkillRegistry, SkillResolver } = await import('../services/skill-registry.js');
    const { registerBriefAuthoringSkill } = await import('../services/brief-authoring-skill.js');
    const os = await import('node:os');
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.addPluginStyle({
      slug: 'house-style',
      title: 'House Style',
      description: 'The house writing style.',
      language: 'en',
      content: '# House Style\n\nRead workflows/brief.md or workflows/patch.md for the genre you write.\n',
      files: {
        'workflows/brief.md': 'BRIEF METHODOLOGY — partition the diff by module, then narrate.\n',
        'workflows/patch.md': 'PATCH METHODOLOGY — verify the spec state before every write.\n',
      },
    });
    registerBriefAuthoringSkill(registry);
    const real = new SkillResolver(registry, os.tmpdir());
    const style = opts.styleActive ? 'house-style' : null;
    const skillResolver = {
      resolveWritingStyle: () => real.resolveWritingStyle(style),
      resolveForContext: (contextType: Parameters<typeof real.resolveForContext>[0]) =>
        real.resolveForContext(contextType, { writingStyle: style }),
    };
    return {
      real,
      style,
      setup: (deps: AgentTurnDeps) => {
        (deps as unknown as { skillRegistry: unknown }).skillRegistry = registry;
        (deps as unknown as { skillResolver: unknown }).skillResolver = skillResolver;
      },
    };
  }

  /** Connects a client to a server the turn mounted (its sdk instance), through a linked in-memory pair. */
  async function connectMounted(servers: Record<string, unknown>, server: string) {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const instance = (servers[server] as { instance: { connect: (t: unknown) => Promise<void> } }).instance;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'methodology-test', version: '0.0.0' });
    await instance.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  /** The tool names a server the turn mounted really exposes — `listTools()` on its instance. */
  async function listMounted(servers: Record<string, unknown>, server: string): Promise<string[]> {
    const client = await connectMounted(servers, server);
    try {
      return (await client.listTools()).tools.map((t) => t.name);
    } finally {
      await client.close();
    }
  }

  /** Calls one tool on a server the turn mounted (its sdk instance). */
  async function callMounted(servers: Record<string, unknown>, server: string, name: string, args: Record<string, unknown>) {
    const client = await connectMounted(servers, server);
    try {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), body: JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown> };
    } finally {
      await client.close();
    }
  }

  it('[ac:ac-reguly-domenowe-watku-brief-sa-cialem] the domain rules of a thread with a brief are the body of <interaction_context type="codebase_chat"> — with or without a writing style', async () => {
    const { INTERACTION_RULES } = await import('../services/interaction-rules.js');
    // 2.1.151 (M74 `t6h0l0p3`): the value `brief` is retired.
    expect(Object.keys(INTERACTION_RULES)).not.toContain('brief');
    expect(Object.keys(CONTEXT_TYPE_REGISTRY)).not.toContain('brief');
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.interactionRules).toBe(INTERACTION_RULES.codebase_chat);
    for (const styleActive of [true, false]) {
      const { prompt } = await turnFor('codebase_chat', { briefPath: 'b.md', setup: await styleRig({ styleActive }) });
      // The whole body, verbatim — the composition renders the rules, it does not rewrite them.
      expect(interactionBody(prompt, 'codebase_chat'), `style=${styleActive}`).toBe(INTERACTION_RULES.codebase_chat.trim());
      // 2.2.26 (M02): it stands right behind <project>, which opens the composition, and the rules do not appear a second time elsewhere.
      expect(prompt.startsWith('<project ')).toBe(true);
      expect(prompt.indexOf('<interaction_context type="codebase_chat">')).toBe(prompt.indexOf('</project>\n\n') + '</project>\n\n'.length);
      expect(prompt.split('Defect triage:').length - 1).toBe(1);
      // 2.1.151: the self-containment invariant is content of brief-authoring, not of the prompt.
      expect(prompt).not.toContain('THE SELF-CONTAINMENT INVARIANT');
    }
  });

  it('[ac:ac-reguly-domenowe-watku-patch-sa-cialem] the domain rules of a patch thread are the body of <interaction_context type="patch"> — with or without a writing style', async () => {
    const { INTERACTION_RULES } = await import('../services/interaction-rules.js');
    expect(CONTEXT_TYPE_REGISTRY.patch.interactionRules).toBe(INTERACTION_RULES.patch);
    for (const styleActive of [true, false]) {
      const { prompt } = await turnFor('patch', { patchPath: 'p.md', setup: await styleRig({ styleActive }) });
      expect(interactionBody(prompt, 'patch'), `style=${styleActive}`).toBe(INTERACTION_RULES.patch.trim());
      // 2.2.26 (M02): right behind <project>, which opens the composition.
      expect(prompt.startsWith('<project ')).toBe(true);
      expect(prompt.indexOf('<interaction_context type="patch">')).toBe(prompt.indexOf('</project>\n\n') + '</project>\n\n'.length);
      expect(prompt.split('In this thread you fold ONE filed patch back into this project.').length - 1).toBe(1);
    }
  });

  it('[ac:ac-watek-context-type-brief-nie-dokleja] a thread with a brief attaches no brief skill — no skill body in the prompt, no skills handed to the adapter', async () => {
    const { prompt } = await turnFor('codebase_chat', {
      briefPath: 'b.md',
      setup: await styleRig({ styleActive: true, extraContextual: { slug: 'brief-author', content: 'BRIEF-AUTHOR SKILL BODY' } }),
    });
    expect(hoisted.lastExecute).not.toHaveProperty('skills');
    expect(prompt).not.toContain('<project_skill');
    expect(prompt).not.toContain('BRIEF-AUTHOR SKILL BODY');
    // Neither the style's package nor its brief workflow is pasted in: the agent opens them itself.
    expect(prompt).not.toContain('BRIEF METHODOLOGY');
    // The row attaches no skill body and binds no skill (2.1.151, M74 `t6h0l0p3`): brief-authoring is a catalog entry the agent opens itself.
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.bindingSkill.kind).toBe('none');
  });

  it('[ac:ac-watek-context-type-patch-nie-dokleja] a patch thread attaches no patch skill — no skill body in the prompt, no skills handed to the adapter', async () => {
    const { prompt } = await turnFor('patch', {
      patchPath: 'p.md',
      setup: await styleRig({ styleActive: true, extraContextual: { slug: 'patch-implementer', content: 'PATCH-IMPLEMENTER SKILL BODY' } }),
    });
    expect(hoisted.lastExecute).not.toHaveProperty('skills');
    expect(prompt).not.toContain('<project_skill');
    expect(prompt).not.toContain('PATCH-IMPLEMENTER SKILL BODY');
    expect(prompt).not.toContain('PATCH METHODOLOGY');
    // 2.1.121: the row's only skill source is the project writing style (`Wiążący skill`), never a patch skill.
    expect(CONTEXT_TYPE_REGISTRY.patch.bindingSkill).toEqual({ kind: 'writing-style' });
  });

  it('[ac:ac-agent-watku-brief-czyta-metodologie-b] [ac:ac-blok-available-skills-w-turze-codebas-2] the brief agent reads the brief methodology from the host skill brief-authoring, an entry of the skill catalog whatever the writing style, through the mounted skill-tools', async () => {
    const { BRIEF_AUTHORING_SKILL } = await import('../services/brief-authoring-skill.js');
    for (const styleActive of [true, false]) {
      const rig = await briefAuthoringRig({ styleActive });
      // The rig's style is really active where a `writing-style` row asks for it…
      expect(rig.real.resolveForContext('patch', { writingStyle: rig.style }).bindingSkill?.slug ?? null, `style=${styleActive}`).toBe(
        rig.style,
      );
      const { prompt, servers, toolsOf } = await turnFor('codebase_chat', { briefPath: 'b.md', setup: rig.setup });
      // …yet the codebase_chat turn binds nothing: brief-authoring is a row of the skill catalog.
      expect(prompt, `style=${styleActive}`).toContain(`<skill slug="brief-authoring" description="${BRIEF_AUTHORING_SKILL.description}"`);
      expect(prompt, `style=${styleActive}`).not.toContain('<binding_skill');
      // The rules point at the catalog entry and route to no subfile of a style.
      const rules = interactionBody(prompt, 'codebase_chat');
      expect(rules, `style=${styleActive}`).toContain('load the brief-authoring skill with load_skill_file');
      expect(rules, `style=${styleActive}`).not.toContain('<binding_skill>');
      expect(rules, `style=${styleActive}`).not.toContain('workflows/brief.md');
      // The one road to it is skill-tools (the thread has no built-ins), and it serves the methodology.
      expect(toolsOf('skill-tools'), `style=${styleActive}`).toEqual(['load_skill_file']);
      const read = await callMounted(servers, 'skill-tools', 'load_skill_file', { slug: 'brief-authoring' });
      expect(read.isError, `style=${styleActive}`).toBe(false);
      const body = JSON.stringify(read.body);
      expect(body).toContain('Brief authoring — the methodology of a brief');
      expect(body).toContain('System substance enters the brief');
      expect(body).not.toContain('BRIEF METHODOLOGY');
    }
  });

  it('[ac:ac-agent-watku-patch-czyta-metodologie-p] the patch agent reads the patch methodology from workflows/patch.md of the active writing style, through the mounted skill-tools', async () => {
    const { prompt, servers, toolsOf } = await turnFor('patch', { patchPath: 'p.md', setup: await styleRig({ styleActive: true }) });
    expect(prompt).toContain('<binding_skill slug="house-style" title="House Style">');
    expect(interactionBody(prompt, 'patch')).toContain('`workflows/patch.md` of the binding skill of this turn');
    expect(toolsOf('skill-tools')).toEqual(['load_skill_file']);
    const read = await callMounted(servers, 'skill-tools', 'load_skill_file', { slug: 'house-style', file: 'workflows/patch.md' });
    expect(read.isError).toBe(false);
    expect(JSON.stringify(read.body)).toContain('PATCH METHODOLOGY — verify the spec state before every write.');
    const bare = await turnFor('patch', { patchPath: 'p.md', setup: await styleRig({ styleActive: false }) });
    expect(bare.prompt).not.toContain('<binding_skill');
    expect(interactionBody(bare.prompt, 'patch')).toBeDefined();
  });

  it('[ac:ac-watek-context-type-brief-nie-dokleja] the codebase_chat agent reads the briefing methodology from the host skill brief-authoring through the skill read operation — the prompt carries none of it', async () => {
    const { BRIEF_AUTHORING_SKILL } = await import('../services/brief-authoring-skill.js');
    const rig = await briefAuthoringRig({ styleActive: true });
    const { prompt, servers, toolsOf } = await turnFor('codebase_chat', { briefPath: 'b.md', setup: rig.setup });
    // The prompt does not carry the methodology: no workflow block, no skill body, no style subfile.
    expect(prompt).not.toContain('<writing_style_brief_workflow');
    expect(prompt).not.toContain('Brief authoring — the methodology of a brief');
    expect(prompt).not.toContain('System substance enters the brief');
    expect(prompt).not.toContain('BRIEF METHODOLOGY');
    // It names the host skill that holds the methodology, as an entry of the skill catalog…
    expect(prompt).toContain(`<skill slug="brief-authoring" description="${BRIEF_AUTHORING_SKILL.description}"`);
    expect(prompt).not.toContain('<binding_skill');
    expect(prompt).toContain('load_skill_file');
    // …and the skill read operation is the road to it: no built-in can read files in this thread.
    expect(turnDeniedGroups(hoisted.lastExecute)).toEqual(expect.arrayContaining(['file-read', 'shell']));
    expect(toolsOf('skill-tools')).toEqual(['load_skill_file']);
    const read = await callMounted(servers, 'skill-tools', 'load_skill_file', { slug: 'brief-authoring' });
    expect(read.isError).toBe(false);
    expect(JSON.stringify(read.body)).toContain(JSON.stringify(BRIEF_AUTHORING_SKILL.content.trimStart()).slice(1, -1));
  });

  it('[ac:ac-wpis-rejestru-kontekstow-dla-brief-ni] [section:m21ctxreg] a thread with a brief has no file, shell or web built-in tools whatever agent.disableDirectFilesystemAccess says — its row keeps only delegation', async () => {
    for (const flag of [true, false]) {
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      await turnFor('codebase_chat', { briefPath: 'b.md' });
      const denied = turnDeniedGroups(hoisted.lastExecute);
      // The file, shell and web groups are taken away — under either flag value — and delegation is kept.
      expect(denied, `flag=${flag}`).toEqual(expect.arrayContaining(['file-read', 'file-write', 'shell', 'web']));
      expect(denied, `flag=${flag}`).not.toContain('delegation');
    }
    // The denial is the row's, not the project's: a chat thread with the flag off keeps them.
    hoisted.agent = { disableDirectFilesystemAccess: false };
    await turnFor('chat');
    const chatDenied = turnDeniedGroups(hoisted.lastExecute);
    for (const g of ['file-read', 'file-write', 'shell', 'web', 'delegation']) expect(chatDenied).not.toContain(g);
    // The brief's content still arrives through brief-tools' get_brief.
    const { toolsOf } = await turnFor('codebase_chat', { briefPath: 'b.md' });
    expect(toolsOf('brief-tools')).toContain('get_brief');
  });

  it('[ac:ac-watek-brief-moze-powolac-subagenta-di] a thread with a brief can spawn the diff-explore subagent: the turn carries its definition and keeps the delegation group', async () => {
    /**
     * 2.2.33 (M45 `hmz4m74c`): the built-in is sanitized with the turn's cell lookup, so
     * its delta tools survive only where the turn MOUNTS them — as a brief turn of a
     * project with a `sources` root does. The stand-in factory renders both.
     */
    const withDeltaTools = (deps: AgentTurnDeps) => {
      (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
        build: () => fixture('code-tools', ['spec_project_release_diff', 'spec_project_release_show']) as never,
      };
    };
    for (const flag of [true, false]) {
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      await turnFor('codebase_chat', { briefPath: 'b.md', setup: withDeltaTools });
      const subs = (hoisted.lastExecute?.subagents ?? []) as { name: string; tools?: string[] }[];
      // The row's subagent is in the turn…
      expect(subs.map((s) => s.name), `flag=${flag}`).toContain('diff-explore');
      // …reading the delta of the attached specification with the M64 delta tools,
      // without the entity graph and without the code reads (2.1.121).
      expect(subs.find((s) => s.name === 'diff-explore')!.tools, `flag=${flag}`).toEqual([
        'mcp__code-tools__spec_project_release_diff',
        'mcp__code-tools__spec_project_release_show',
        'mcp__skill-tools__load_skill_file',
      ]);
      // …and the tool that spawns it (Agent/Task, the `delegation` group) is not taken away.
      expect(hoisted.lastExecute?.keepToolGroups as string[], `flag=${flag}`).toContain('delegation');
      expect(hoisted.lastExecute?.subagentsExclusive, `flag=${flag}`).toBe(true);
    }
    // The registry refuses at start-up a row that injects a subagent and denies delegation.
    expect(() =>
      validateContextTypeRegistry(
        [{ slug: 't', capabilities: { subjects: ['sources', 'briefs'], switches: [] } }],
        [{ ...CONTEXT_TYPE_REGISTRY.codebase_chat, builtinGroups: 'none' }],
      ),
    ).toThrow(/must keep the delegation group/);
  });

  /**
   * 2.2.8 (M45 `37ogwcgx`) — the turn assembly reads the project's subjects: without
   * `briefs` no turn's `subagents` carries `diff-explore`; without `entities` the
   * `spec-explore` allow-list keeps only the `reference-tools` reads of the definition
   * table (and the skill channel), no entity-server tool.
   */
  it('[section:37ogwcgx] without the subject briefs no turn carries diff-explore; without entities spec-explore names no entity-server tool', async () => {
    hoisted.agent = { disableDirectFilesystemAccess: false };
    const noBriefs = (deps: AgentTurnDeps) => {
      deps.hasBriefs = false;
    };
    // The same opts as the positive cases: the negative case differs from them only in `hasBriefs`.
    const cases: Array<[string, { patchPath?: string; briefPath?: string }]> = [
      ['chat', {}],
      ['patch', { patchPath: 'p.md' }],
      ['codebase_chat', { briefPath: 'b.md' }],
    ];
    for (const [ct, opts] of cases) {
      hoisted.lastExecute = null;
      await turnFor(ct, { ...opts, setup: noBriefs });
      // This turn really ran — the assertion below does not read a previous turn's list.
      expect(hoisted.lastExecute, ct).not.toBeNull();
      const names = ((hoisted.lastExecute?.subagents ?? []) as { name: string }[]).map((s) => s.name);
      expect(names, ct).not.toContain('diff-explore');
      // The `codebase_chat` row's `Subagent` column names `diff-explore` (M74): without
      // `briefs` that built-in is not built, and no other takes its place.
      if (ct === 'codebase_chat') expect(names, ct).not.toContain('spec-explore');
    }
    // Control: with the subject the brief row's turn carries it.
    await turnFor('codebase_chat', { briefPath: 'b.md' });
    expect(((hoisted.lastExecute?.subagents ?? []) as { name: string }[]).map((s) => s.name)).toContain('diff-explore');

    const specExploreTools = () =>
      ((hoisted.lastExecute?.subagents ?? []) as { name: string; tools?: string[] }[]).find(
        (s) => s.name === 'spec-explore',
      )?.tools ?? [];
    const specExploreDef = () =>
      ((hoisted.lastExecute?.subagents ?? []) as { name: string; tools?: string[] }[]).find(
        (s) => s.name === 'spec-explore',
      );
    /**
     * 2.2.33 (M45 `45ftkn3d`, `hmz4m74c`): the built-in passes the turn's cell lookup,
     * so `spec-explore` keeps exactly the reads the turn MOUNTED. This pool mounts every
     * `reference-tools` read of its definition table, plus an entity read and a write.
     */
    const SPEC_EXPLORE_POOL: ReadonlyArray<readonly [string, string[]]> = [
      ['entity-tools', ['get_entities', 'create_entities']],
      [
        'reference-tools',
        ['find_references', 'check_consistency', 'get_page_outline', 'list_pages', 'search_pages', 'get_page', 'get_sections', 'create_tag'],
      ],
      ['release-tools', ['release_diff']],
    ];
    const withSpecExplorePool = (deps: AgentTurnDeps) => {
      (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = (o) =>
        SPEC_EXPLORE_POOL.filter(([name]) => !o?.include || o.include(name)).map(([name, tools]) => ({
          name,
          server: fixture(name, tools),
        }));
    };
    hoisted.lastExecute = null;
    await turnFor('chat', {
      setup: (deps) => {
        withSpecExplorePool(deps);
        deps.hasEntities = false;
      },
    });
    expect(hoisted.lastExecute).not.toBeNull();
    expect(specExploreDef()).toBeDefined();
    const without = specExploreTools();
    expect(without.filter((t) => t.startsWith('mcp__entity-tools__'))).toEqual([]);
    expect(without).not.toContain('mcp__reference-tools__find_references');
    expect(without.filter((t) => t.startsWith('mcp__'))).toEqual([
      'mcp__reference-tools__check_consistency',
      'mcp__reference-tools__get_page_outline',
      'mcp__reference-tools__list_pages',
      'mcp__reference-tools__search_pages',
      'mcp__reference-tools__get_page',
      'mcp__reference-tools__get_sections',
      'mcp__skill-tools__load_skill_file',
    ]);
    // Control: with `entities` the allow-list reads the entity graph — 2.2.33 (M45
    // `45ftkn3d`): the mounted entity-server tools whose effective cell is
    // `entities:read` (`get_entities`), never one with `entities:write` (`create_entities`).
    hoisted.lastExecute = null;
    await turnFor('chat', { setup: withSpecExplorePool });
    expect(hoisted.lastExecute).not.toBeNull();
    expect(specExploreDef()).toBeDefined();
    expect(specExploreDef()).not.toHaveProperty('mcp');
    expect(specExploreTools().filter((t) => t.startsWith('mcp__'))).toEqual([
      'mcp__entity-tools__get_entities',
      'mcp__reference-tools__find_references',
      'mcp__reference-tools__check_consistency',
      'mcp__reference-tools__get_page_outline',
      'mcp__reference-tools__list_pages',
      'mcp__reference-tools__search_pages',
      'mcp__reference-tools__get_page',
      'mcp__reference-tools__get_sections',
      'mcp__skill-tools__load_skill_file',
    ]);
    expect(specExploreTools()).not.toContain('mcp__entity-tools__create_entities');
  });

  it('[ac:ac-liczba-encji-mcp-tool-serwera-brief-t] the number of brief-tools mcp-tool entities equals the number of tools mounted in a codebase_chat thread — with a brief and without one', async () => {
    /** The `mcp-tool` entities whose server is `brief-tools` (M21, 2.1.151). */
    const BRIEF_TOOL_ENTITIES = [
      'brief-tools-get-brief',
      'brief-tools-get-brief-version',
      'brief-tools-list-brief-versions',
      'brief-tools-list-briefs',
      'brief-tools-update-brief',
    ];
    for (const briefPath of ['b.md', null]) {
      const { mounted, servers } = await turnFor('codebase_chat', { briefPath });
      expect(mounted, `briefPath=${briefPath}`).toContain('brief-tools');
      // The surface the turn really mounted: listTools() on the brief-tools instance, not the <tooling> line.
      const tools = await listMounted(servers, 'brief-tools');
      expect(tools, `briefPath=${briefPath}`).toHaveLength(BRIEF_TOOL_ENTITIES.length);
      expect(
        BRIEF_TOOL_ENTITIES.map((slug) => slug.replace(/^brief-tools-/, '').replace(/-/g, '_')).sort(),
        `briefPath=${briefPath}`,
      ).toEqual([...tools].sort());
    }
  });

  it('[ac:ac-liczba-encji-mcp-tool-serwera-patch-t] the number of patch-tools mcp-tool entities equals the number of tools mounted in a patch thread — patch-tools only where a row names it', async () => {
    const PATCH_TOOL_ENTITIES = ['patch-tools-get-patch', 'patch-tools-mark-patch-applied', 'patch-tools-mark-patch-rejected'];
    const { mounted, servers } = await turnFor('patch', { patchPath: 'p.md' });
    expect(mounted).toContain('patch-tools');
    // The surface the turn really mounted: listTools() on the patch-tools instance, not the <tooling> line.
    const tools = await listMounted(servers, 'patch-tools');
    expect(tools).toHaveLength(PATCH_TOOL_ENTITIES.length);
    expect(PATCH_TOOL_ENTITIES.map((slug) => slug.replace(/^patch-tools-/, '').replace(/-/g, '_')).sort()).toEqual([...tools].sort());
    // 2.2.8: the server is mounted only where a tool of it is left — the patch row, and no other.
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      const turn = await turnFor(ct, { patchPath: 'p.md', briefPath: ct === 'codebase_chat' ? 'b.md' : null });
      expect(turn.mounted.includes('patch-tools'), ct).toBe(ct === 'patch');
    }
  });

  it('[ac:ac-watek-dziecko-w-typie-ktorego-wiersz] a delegated thread of a type whose row names the orchestrator (chat) has transagent-tools stripped — delegated_by describes the thread, and the thread marker wins over the row', async () => {
    // The row: chat has the cell `threads:dispatch`.
    expect(CONTEXT_TYPE_REGISTRY.chat.cells.self).toContain('threads:dispatch');
    const top = await turnFor('chat', { parentThreadId: null });
    expect(top.mounted).toContain('transagent-tools');
    // The thread: a delegated top-level thread of the same type does not get it.
    const delegated = await turnFor('chat', { parentThreadId: null, delegatedBy: 'ws/proj/caller' });
    expect(delegated.mounted).not.toContain('transagent-tools');
    expect(delegated.prompt).not.toMatch(/<mcp name="transagent-tools"/);
  });

  // M05 `4paokjdg`: a thread delegated by a workflow sub-thread has no parent — `delegated_by` points at the
  // sub-thread and `parent_thread_id` is NULL; the delegated-thread modifier strips it (M44 `sf7rtxwi`).
  it('[ac:ac-watek-dziecko-w-typie-ktorego-wiersz] a chat thread delegated by a workflow sub-thread has transagent-tools stripped', async () => {
    const child = await turnFor('chat', { parentThreadId: null, delegatedBy: 'ws/proj/workflow-sub-thread-1' });
    expect(child.mounted).not.toContain('transagent-tools');
  });

  it('[ac:ac-wywolanie-narzedzia-spoza-whitelisty] a call to a tool whose cell did not pass presence in the turn: its server is not registered in the runtime, and the runtime\'s answer reaches the model as a tool_result error, not as a refusal or an empty result', async () => {
    // A codebase_chat thread calling an entity tool: entity-tools is in the pool, but no cell of its tools
    // passes presence in the turn (M44 `3f5ej79s`), so the server is not mounted.
    const { mounted, prompt, deps } = await turnFor('codebase_chat', {
      briefPath: 'b.md',
      events: [
        { type: 'tool_use', toolName: 'mcp__entity-tools__get_entities', toolUseId: 'u1', input: {} },
        { type: 'tool_result', toolUseId: 'u1', summary: 'Tool not available in this context', isError: true },
        { type: 'text_delta', text: 'done' },
        { type: 'result', sessionId: 's1' },
      ],
    });
    expect(mounted).not.toContain('entity-tools');
    expect(prompt).not.toMatch(/<mcp name="[^"]*">[^<]*\bget_entities\b/);
    // ASSUMPTION:dev-0014 — the wording is the agent runtime's own answer to a call on an
    // unregistered tool; the app guarantees the non-registration and passes the error on.
    const rows = (deps.chatService as unknown as {
      getMessages: () => Array<{ role: string; content: string }>;
    }).getMessages();
    const result = rows.find((r) => r.role === 'tool_result');
    expect(result).toBeDefined();
    expect(JSON.parse(result!.content)).toEqual({ summary: 'Tool not available in this context', isError: true });
  });

  it('[section:kaasgyj8] [section:55dy5doq] <tooling> is an inventory of names derived from the mount alone — it states no schema, and the turn passes the adapter no deferral control, in any context type', async () => {
    for (const [contextType, opts] of [
      ['chat', {}],
      ['patch', { patchPath: 'p.md' }],
      ['pages_reader', {}],
      ['codebase_chat', { briefPath: 'b.md' }],
    ] as const) {
      const { mounted, prompt } = await turnFor(contextType, opts);
      // Anchored on the block's own lines: rule text (BRIEF_RULES) mentions `<tooling>` inline.
      const tooling = /(?:^|\n)<tooling>\n([\s\S]*?)\n<\/tooling>/.exec(prompt)?.[1] ?? '';
      expect(tooling, contextType).not.toBe('');
      // One <mcp> line per mounted server, in the mount — nothing else, no schema.
      const named = [...tooling.matchAll(/<mcp name="([^"]+)"/g)].map((m) => m[1]).sort();
      expect(named, contextType).toEqual(mounted);
      expect(tooling, contextType).not.toMatch(/inputSchema|"type":\s*"object"/);
      // No execute parameter steers schema deferral (the SDK decides it on its own).
      expect(Object.keys(hoisted.lastExecute ?? {}).filter((k) => /defer|lazy|toolsearch/i.test(k)), contextType).toEqual([]);
    }
  });
});

/**
 * 2.1.56 (M05 Agent Runtime, `4fc4hute` / `c47xltl5`) — what the turn stream
 * carries, and the hold window as a running turn. Driven through `runAgentTurn`
 * with the stream the claude-code adapter produces; the transport (SSE of
 * `POST /api/chat`) is `input.onEvent`, a live joiner is the registry emitter.
 */
describe('runAgentTurn — the turn stream (2.1.56)', () => {
  type LiveView = {
    emitter: { on: (name: string, fn: (e: Record<string, unknown>) => void) => void };
    replay: { events: Array<Record<string, unknown>> };
  };
  const activeOf = (deps: AgentTurnDeps, threadId = 't1') =>
    (deps.activeAdapters as unknown as Map<string, LiveView>).get(threadId)!;

  /** Records what the POST sender gets, what a joiner gets, and the replay at the last event. */
  function capture(deps: AgentTurnDeps, input: AgentTurnInput) {
    const live: Array<Record<string, unknown>> = [];
    const joined: Array<Record<string, unknown>> = [];
    const view = { replay: [] as Array<Record<string, unknown>> };
    input.onEvent = (e) => live.push(e as Record<string, unknown>);
    let attached = false;
    hoisted.beforeEvent = (event) => {
      const active = activeOf(deps);
      if (!attached) {
        active.emitter.on('event', (e) => joined.push(e));
        attached = true;
      }
      if (event.type === 'result') view.replay = [...active.replay.events];
    };
    return { live, joined, view };
  }

  it('[ac:ac-zdarzenia-background-task-started-pro] forwards background_task_started, _progress and _completed over the stream', async () => {
    hoisted.events = [
      { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'npm run build' },
      { type: 'background_task_progress', taskId: 'bg1', taskType: 'shell', description: 'compiling' },
      { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success', summary: 'built' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const input = makeInput();
    const { live, joined } = capture(deps, input);

    await runAgentTurn(deps, input);

    const background = (events: Array<Record<string, unknown>>) =>
      events.filter((e) => String(e.type).startsWith('background_task_'));
    for (const stream of [live, joined]) {
      expect(background(stream).map((e) => [e.type, e.taskId])).toEqual([
        ['background_task_started', 'bg1'],
        ['background_task_progress', 'bg1'],
        ['background_task_completed', 'bg1'],
      ]);
    }
    expect(background(live)[1]).toMatchObject({ description: 'compiling' });
    expect(background(live)[2]).toMatchObject({ status: 'success', summary: 'built' });
  });

  it('[ac:ac-zmiany-listy-zadan-modelu-docieraja-d] model task-list changes reach the client as todo_list_updated carrying the ready list', async () => {
    // What the adapter emits for the two shapes of the family: `Task*` merged per
    // item (the event already carries the merged list), `TodoWrite` replacing it.
    const merged = [
      { id: 'toolu_a', content: 'Read M05', status: 'completed' },
      { id: 'toolu_b', content: 'Write the tests', status: 'in_progress' },
    ];
    const replaced = [{ id: 'todo-0', content: 'Ship it', status: 'pending' }];
    hoisted.events = [
      { type: 'todo_list_updated', items: merged, source: 'model-tool', isSubagent: false },
      { type: 'text_delta', text: 'Working.' },
      { type: 'todo_list_updated', items: replaced, source: 'model-tool', isSubagent: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const persisted = vi.spyOn(
      deps.chatService as unknown as { updateCurrentTodoItems: (...a: unknown[]) => void },
      'updateCurrentTodoItems',
    );
    const input = makeInput();
    const { live, joined, view } = capture(deps, input);

    await runAgentTurn(deps, input);

    // Each change is its own event with the whole list — the client never merges.
    for (const stream of [live, joined, view.replay]) {
      expect(stream.filter((e) => e.type === 'todo_list_updated').map((e) => e.items)).toEqual([merged, replaced]);
    }
    expect(persisted.mock.calls).toEqual([
      ['t1', merged],
      ['t1', replaced],
    ]);
  });

  it('[ac:ac-echo-tool-result-rodziny-task-nie-tra] the tool_result echo of the Task* family does not reach the turn stream', async () => {
    // A `TaskCreate` round-trip as the claude-code adapter delivers it: the call
    // becomes `todo_list_updated`, and its tool_result echo is swallowed — while an
    // ordinary tool keeps its tool_use / tool_result pair.
    expect(CLAUDE_CODE_TASK_TRACKING_TOOLS).toContain('TaskCreate');
    hoisted.events = [
      {
        type: 'todo_list_updated',
        items: [{ id: 'toolu_task', content: 'Read M05', status: 'pending' }],
        source: 'model-tool',
        isSubagent: false,
      },
      { type: 'tool_use', toolName: 'Read', toolUseId: 'toolu_read', input: { file_path: 'a.md' }, isSubagent: false },
      { type: 'tool_result', toolUseId: 'toolu_read', summary: 'contents', isSubagent: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const input = makeInput();
    const { live, joined, view } = capture(deps, input);

    await runAgentTurn(deps, input);

    for (const stream of [live, joined, view.replay]) {
      // No card and no result for the task call — not even a synthesized one.
      expect(stream.filter((e) => e.toolUseId === 'toolu_task')).toEqual([]);
      expect(stream.filter((e) => e.type === 'tool_result').map((e) => e.toolUseId)).toEqual(['toolu_read']);
      expect(stream.filter((e) => e.type === 'todo_list_updated')).toHaveLength(1);
    }
    // Nor is a tool row persisted for it, so nothing waits on a result that never comes.
    const rows = (deps.chatService as unknown as { getMessages: () => Array<{ role: string; content: string }> })
      .getMessages()
      .filter((r) => r.role === 'tool_use' || r.role === 'tool_result');
    expect(rows.map((r) => r.role)).toEqual(['tool_use', 'tool_result']);
  });

  it('[ac:ac-zdarzenia-rodziny-scheduling-schedule] events of the scheduling family (ScheduleWakeup, Cron*, /loop) never reach the SSE stream', async () => {
    // The adapter the turn runs on denies the family outright — the contract the
    // stream relies on, pinned here so a library upgrade that drops it fails.
    expect([...CLAUDE_CODE_SUPPRESSED_HARNESS_TOOLS].sort()).toEqual(
      ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'].sort(),
    );
    hoisted.events = [
      { type: 'text_delta', text: 'Polling the build. ' },
      { type: 'tool_use', toolName: 'Monitor', toolUseId: 'toolu_mon', input: { command: 'tail -f build.log' }, isSubagent: false },
      { type: 'tool_result', toolUseId: 'toolu_mon', summary: 'started', isSubagent: false },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const input = makeInput();
    const { live, joined } = capture(deps, input);

    await runAgentTurn(deps, input);

    const scheduling = /ScheduleWakeup|Cron(Create|List|Delete)|\/loop/;
    for (const stream of [live, joined]) {
      expect(stream.length).toBeGreaterThan(0);
      expect(stream.filter((e) => scheduling.test(JSON.stringify(e)))).toEqual([]);
    }
  });

  describe('the hold window is a running turn for the queue', () => {
    let db: Database.Database;
    let real: ChatService;
    let threadId: string;

    beforeEach(() => {
      db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      runMigrations(db);
      real = new ChatService(db);
      threadId = real.createThread('t').id;
    });
    afterEach(() => db.close());

    it('[ac:ac-post-api-chat-queue-threadid-na-watek-2] POST /api/chat/queue/:threadId is 409 NO_ACTIVE_STREAM with no turn, and 202 between a held result and its continuation', async () => {
      const { default: express } = await import('express');
      const { default: request } = await import('supertest');
      const { chatRouter } = await import('./chat.js');
      const { deps } = makeDeps();
      const cs = deps.chatService as unknown as Record<string, unknown>;
      cs.countQueued = real.countQueued.bind(real);
      cs.enqueueQueued = real.enqueueQueued.bind(real);
      cs.listQueued = real.listQueued.bind(real);
      cs.removeQueued = real.removeQueued.bind(real);
      // M05: with no turn running the route reads the thread's kind first.
      cs.getThreadMeta = real.getThreadMeta.bind(real);
      // One process: the queue route and the turn share the registry of active turns.
      const app = express().use(express.json()).use('/api/chat', chatRouter(deps));
      const enqueue = (prompt: string) => request(app).post(`/api/chat/queue/${threadId}`).send({ prompt });

      hoisted.events = [
        { type: 'text_delta', text: 'Backgrounding. ' },
        { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'sleep 5' },
        { type: 'result', sessionId: 's-held', backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
        { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success' },
        { type: 'text_delta', text: 'Continuation.' },
        { type: 'result', sessionId: 's-final' },
      ];
      let heldResultSeen = false;
      let inHold: Awaited<ReturnType<typeof enqueue>> | null = null;
      hoisted.beforeEvent = async (event) => {
        // Runs once the held `result` has been consumed and before the
        // continuation starts: the hold window.
        if (heldResultSeen && !inHold) inHold = await enqueue('sent while held');
        if (event.type === 'result' && event.sessionId === 's-held') heldResultSeen = true;
      };
      const input = makeInput();
      input.thread = { ...input.thread, id: threadId } as AgentTurnInput['thread'];

      const before = await enqueue('no turn yet');
      await runAgentTurn(deps, input);
      const after = await enqueue('turn over');

      expect(before.status).toBe(409);
      expect(before.body.error.code).toBe('NO_ACTIVE_STREAM');
      expect(inHold).not.toBeNull();
      expect(inHold!.status).toBe(202);
      expect(inHold!.body.queued.map((q: { text: string }) => q.text)).toEqual(['sent while held']);
      expect(after.status).toBe(409);
      expect(after.body.error.code).toBe('NO_ACTIVE_STREAM');
    });
  });
});

/**
 * 2.1.64 (M44 `3f5ej79s`, M55 `7bo43wak`) — `run-tools` (`run_remote`, `get_run`,
 * `cancel_run`) is mounted ONLY in a `chat` thread with `parent_thread_id IS NULL`,
 * whatever its plan mode, under the same gate as `transagent-tools`. `patch`, `ask`,
 * `brief` and every child thread do not get it. The server is built fresh per query
 * for the calling thread by the context's factory.
 */
describe('runAgentTurn — run-tools only on a top-level chat thread (2.1.64)', () => {
  const RUN_TOOLS = ['cancel_run', 'get_run', 'run_remote'];

  async function turnFor(
    contextType: string,
    opts: { patchPath?: string | null; parentThreadId?: string | null; briefPath?: string | null; planMode?: boolean } = {},
  ): Promise<{ mounted: string[]; prompt: string; builtFor: string[]; tools: string[] | null }> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(typeOf(contextType));
    const builtFor: string[] = [];
    const factory: RunToolsFactory = {
      build: (threadId) => {
        builtFor.push(threadId);
        // The real server; its handlers are never called here, so the deps are inert.
        return buildRunToolsServer({
          deps: {} as unknown as Parameters<typeof buildRunToolsServer>[0]['deps'],
          readDeps: {} as unknown as Parameters<typeof buildRunToolsServer>[0]['readDeps'],
          threadId,
        });
      },
    };
    (deps as unknown as { runTools: RunToolsFactory }).runTools = factory;
    const input = makeInput();
    const thread = input.thread as unknown as {
      contextType: string;
      patchPath: string | null;
      parentThreadId: string | null;
      briefPath: string | null;
      planMode: boolean;
    };
    thread.contextType = contextType;
    thread.patchPath = opts.patchPath ?? null;
    thread.briefPath = opts.briefPath ?? null;
    thread.parentThreadId = opts.parentThreadId ?? null;
    thread.planMode = opts.planMode ?? false;
    await runAgentTurn(deps, input);
    const servers = (hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>;
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    const listed = prompt.match(/<mcp name="run-tools">([^<]*)<\/mcp>/);
    return {
      mounted: Object.keys(servers).sort(),
      prompt,
      builtFor,
      tools: listed ? listed[1]!.split(',').map((t) => t.trim()).sort() : null,
    };
  }

  /**
   * 2.2.8 (M44 `3f5ej79s`, M55 `7bo43wak`): `run_remote` and `cancel_run` take the cell
   * `remote-runs:dispatch`, which no row has (the test below), and `get_run` rides them
   * as their companion — so no shipped row's turn has a run-tools tool. Whether the
   * factory runs before the cell filter drops the server is not specified.
   */
  const expectNoRunTools = (t: { mounted: string[]; prompt: string; tools: string[] | null }, label: string) => {
    expect(t.mounted, label).not.toContain('run-tools');
    expect(t.prompt, label).not.toMatch(/<mcp name="run-tools"/);
    expect(t.tools ?? [], label).not.toContain('run_remote');
    expect(t.tools ?? [], label).not.toContain('cancel_run');
  };

  it('[section:3f5ej79s] [section:7bo43wak] a top-level chat thread has neither run_remote nor cancel_run — no row has `remote-runs:dispatch`', async () => {
    expectNoRunTools(await turnFor('chat', { parentThreadId: null }), 'chat');
    expect(RUN_TOOLS).toContain('run_remote');
  });

  it('[section:3f5ej79s] [section:7bo43wak] in plan mode too, a top-level chat thread has neither run_remote nor cancel_run', async () => {
    expectNoRunTools(await turnFor('chat', { parentThreadId: null, planMode: true }), 'chat planMode');
  });

  it('[section:7bo43wak] a child chat thread does not get run-tools', async () => {
    for (const planMode of [false, true]) {
      expectNoRunTools(await turnFor('chat', { parentThreadId: 'parent-1', planMode }), `child planMode=${planMode}`);
    }
  });

  it('[section:3f5ej79s] patch, pages_reader and codebase_chat threads do not get run-tools, whatever their plan mode', async () => {
    const cases: Array<[string, { patchPath?: string; briefPath?: string }]> = [
      ['patch', { patchPath: 'p.md' }],
      ['pages_reader', {}],
      ['codebase_chat', { briefPath: 'b.md' }],
    ];
    for (const [contextType, extra] of cases) {
      for (const planMode of [false, true]) {
        expectNoRunTools(await turnFor(contextType, { ...extra, planMode }), `${contextType} planMode=${planMode}`);
      }
    }
  });

  it('[section:3f5ej79s] patch keeps the rest of the chat set (c4s-tools, patch-tools) without transagent-tools and without run-tools', async () => {
    const patch = await turnFor('patch', { patchPath: 'p.md' });
    expect(patch.mounted).toEqual(expect.arrayContaining(['c4s-tools', 'patch-tools']));
    expect(patch.mounted).not.toContain('transagent-tools');
    expect(patch.mounted).not.toContain('run-tools');
  });

  it('[section:7bo43wak] 2.2.8: run_remote and cancel_run take `remote-runs:dispatch`, which no row has', () => {
    for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
      expect([...row.cells.self, ...row.cells.others], row.value).not.toContain('remote-runs:dispatch');
      expect(rowSelfPasses(row, 'remote-runs', 'dispatch'), row.value).toBe(false);
    }
  });
});

/**
 * 2.1.70 (M55, L16) — `<remote_runs>` (2.1.121; formerly `<remote_execution>`) in the composed prompt of a real turn.
 * 2.2.8 (M55 `0mkhmlts`): emitted iff the workspace has ≥ 1 runner-host record (M54)
 * AND the turn has the cell `remote-runs:dispatch` — read from the turn's own mount,
 * whatever the hosts' connection status. No shipped row has that cell, so a case
 * that needs it gives the `chat` row the cell for the duration of the turn.
 */
describe('runAgentTurn — <remote_runs> (M55, 2.1.70)', () => {
  type HostFixture = { id: string; status: RunnerHostStatus; capabilities: string[] };

  async function promptFor(opts: { hosts: HostFixture[]; dispatchCell: boolean }): Promise<string> {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const extra = deps as unknown as { runTools?: RunToolsFactory; runnerHosts?: () => readonly unknown[] };
    extra.runnerHosts = () => opts.hosts;
    extra.runTools = {
      build: (threadId) =>
        buildRunToolsServer({
          deps: {} as unknown as Parameters<typeof buildRunToolsServer>[0]['deps'],
          readDeps: {} as unknown as Parameters<typeof buildRunToolsServer>[0]['readDeps'],
          threadId,
        }),
    };
    const input = makeInput();
    const thread = input.thread as unknown as { contextType: string; parentThreadId: string | null };
    thread.contextType = 'chat';
    thread.parentThreadId = null;
    const registry = CONTEXT_TYPE_REGISTRY as unknown as Record<string, (typeof CONTEXT_TYPE_REGISTRY)['chat']>;
    const original = registry.chat!;
    if (opts.dispatchCell) {
      registry.chat = {
        ...original,
        cells: {
          ...original.cells,
          self: [...original.cells.self, 'remote-runs:dispatch' as (typeof original.cells.self)[number]],
        },
      };
    }
    try {
      await runAgentTurn(deps, input);
    } finally {
      registry.chat = original;
    }
    const mounted = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
    expect(mounted.includes('run-tools')).toBe(opts.dispatchCell);
    return String(hoisted.lastExecute?.systemPrompt);
  }

  const connected: HostFixture = { id: 'h1', status: 'connected', capabilities: ['run'] };

  it('[ac:ac-przy-co-najmniej-jednym-rekordzie-hos] with ≥ 1 runner-host record and the cell remote-runs:dispatch, the prompt carries <remote_runs> verbatim', async () => {
    const prompt = await promptFor({ hosts: [connected], dispatchCell: true });
    expect(prompt).toContain(REMOTE_RUNS_BLOCK);
  });

  it('[ac:ac-bez-rekordu-hosta-runnera-prompt-tury] with no runner-host record, a turn with remote-runs:dispatch has no <remote_runs>', async () => {
    const prompt = await promptFor({ hosts: [], dispatchCell: true });
    expect(prompt).toMatch(/<mcp name="run-tools"/);
    expect(prompt).not.toContain('<remote_runs>');
  });

  it('[section:0mkhmlts] with a runner-host record but no remote-runs:dispatch (every shipped row), the prompt has no <remote_runs>', async () => {
    const prompt = await promptFor({ hosts: [connected], dispatchCell: false });
    expect(prompt).not.toContain('<remote_runs>');
    expect(prompt).not.toContain('<workflow_dispatch>');
    // `<tooling>` lists only what passed the turn's cell filter: no run-tools line.
    expect(prompt).not.toMatch(/<mcp name="run-tools"/);
    expect(prompt).not.toContain('run_remote');
  });

  it('[ac:ac-blok-remote-execution-jest-w-prompcie] the block is there even when the only runner-host record is not connected (no status/capabilities filter)', async () => {
    for (const status of ['unreachable', 'stopped', 'token-rejected'] as const) {
      const prompt = await promptFor({ hosts: [{ id: 'h1', status, capabilities: [] }], dispatchCell: true });
      expect(prompt, status).toContain(REMOTE_RUNS_BLOCK);
    }
  });
});

/**
 * 2.2.8 (criterion 3.6-11; M02 `6exnmup9`, M13 `yyq2ywp9`, M33 `sxzegart`) — in a
 * `pages_reader` thread (2.1.176; formerly `ask`) a plugin tool is in the turn
 * when its CELL passes the row: a plugin tool's cell is `entities:<action>`, the
 * action being what a BASE-layer envelope declared with
 * `mcpTool(..., operationClass)`. The `pages_reader` row's `self` passes
 * `entities:read` and not `entities:write`, so:
 * - no declaration → `entities:write` → unavailable;
 * - a project-local overlay declaring `read` → `entities:write` → unavailable;
 * - `readOnlyHint: true` alone → `entities:write` (annotations are no gate input) → unavailable;
 * - a server not named `${type}-tools`, tool without a declaration → `entities:write` → unavailable;
 * - a base envelope declaring `read` → `entities:read` → available.
 * Each case runs a real `pages_reader` turn, reads what the adapter got, and
 * pins the cell the tool got from the one cell definition (`turnToolCell`).
 */
describe('runAgentTurn — plugin tool cells in a pages_reader thread (2.2.8, criterion 3.6-11)', () => {
  const handler = async () => ({ content: [{ type: 'text' as const, text: 'ok' }] });
  const shape = { slug: z.string().optional() };
  type Tools = NonNullable<Parameters<typeof createMcpServer>[0]['tools']>;
  type Tool = Tools[number];

  /** The cell the turn's filter reads for a tool of a plugin server of the given layer. */
  function cellOf(tool: Tool, layer: 'base' | 'overlay', server = 'sheet-tools'): string {
    const cell = turnToolCell(tool, { server, plugin: true, overlay: layer === 'overlay' });
    return cell ? `${cell.przedmiot}:${cell.dzialanie}` : 'none';
  }

  it('the pages_reader row passes entities:read and not entities:write', () => {
    expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY.pages_reader, 'entities', 'read')).toBe(true);
    expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY.pages_reader, 'entities', 'write')).toBe(false);
  });

  async function askTurnWith(
    tools: Tools,
    layer: 'base' | 'overlay',
    opts: { serverName?: string; contextType?: string; planMode?: boolean } = {},
  ) {
    const serverName = opts.serverName ?? 'sheet-tools';
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const host = deps.pluginHost as unknown as {
      buildMcpServers: (o?: HostBuildOpts) => unknown;
      pluginServerLayers: () => ReadonlyMap<string, 'base' | 'overlay'>;
    };
    // The plugin server, built fresh per call like the real host's factory.
    host.buildMcpServers = (o) =>
      [{ name: serverName, server: createMcpServer({ name: serverName, tools }) }].filter(
        ({ name }) => !o?.include || o.include(name),
      );
    // The layer the project host records at `mountBackend` — for EVERY server an
    // envelope registered while mounting, whatever its name. No active entity
    // type names it: it is a plugin server by provenance, not by `${type}-tools`.
    host.pluginServerLayers = () => new Map([[serverName, layer]]);
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({ projects: [] });
    const input = makeInput();
    (input.thread as unknown as { contextType: string }).contextType = opts.contextType ?? 'pages_reader';
    (input.thread as unknown as { planMode: boolean }).planMode = opts.planMode ?? false;
    await runAgentTurn(deps, input);
    const servers = (hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>;
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    const line = new RegExp(`<mcp name="${serverName}">([^<]*)</mcp>`).exec(prompt);
    return {
      mounted: Object.keys(servers),
      tools: line ? line[1]!.split(',').map((t) => t.trim()) : [],
      prompt,
    };
  }

  it('[ac:ac-w-watku-context-type-pages-reader-nar-5] a tool of a plugin server registered under a name other than ${type}-tools, without operationClass, is not available to the agent (2.1.79)', async () => {
    // `acme-insights` is no `${type}-tools`: an escape-hatch `registerMcpServer`.
    expect(cellOf(mcpTool('poke_insights', 'Undeclared.', shape, handler), 'base', 'acme-insights')).toBe('entities:write');
    expect(cellOf(mcpTool('peek_insights', 'Declared read.', shape, handler, undefined, 'read'), 'base', 'acme-insights')).toBe(
      'entities:read',
    );
    const out = await askTurnWith(
      [
        mcpTool('peek_insights', 'Declared read.', shape, handler, undefined, 'read'),
        mcpTool('poke_insights', 'Undeclared.', shape, handler),
      ],
      'base',
      { serverName: 'acme-insights' },
    );
    expect(out.mounted).toContain('acme-insights');
    expect(out.tools).toEqual(['peek_insights']);
    const only = await askTurnWith([mcpTool('poke_insights', 'Undeclared.', shape, handler)], 'base', { serverName: 'acme-insights' });
    expect(only.mounted).not.toContain('acme-insights');
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-6] a plugin tool without operationClass whose operation has a spec-operation record with no write effects is not available to the agent (2.1.79)', async () => {
    // `release_list` has a host `spec-operation` record (effects: none, class
    // `read`). On a PLUGIN server the record is not an input: undeclared → entities:write.
    expect(cellOf(mcpTool('release_list', 'Plugin tool.', shape, handler), 'base', 'acme-insights')).toBe('entities:write');
    const out = await askTurnWith(
      [
        mcpTool('read_cells', 'Declared read.', shape, handler, undefined, 'read'),
        mcpTool('release_list', 'Plugin tool under a recorded read name.', shape, handler),
      ],
      'base',
      { serverName: 'acme-insights' },
    );
    expect(out.tools).toEqual(['read_cells']);
  });

  /*
   * 2.2.8 (M48 `n7gxj8yo`, brief §9): the "Do not call" list is retired — plan
   * mode narrows the turn's MCP tools through its modifier, so the block names
   * no plugin tool at all.
   */
  it('[section:n7gxj8yo] in a plan-mode turn <claude4spec_plan_mode> names no plugin tool and carries no "Do not call" line', async () => {
    const out = await askTurnWith(
      [
        mcpTool('read_cells', 'Declared read.', shape, handler, undefined, 'read'),
        mcpTool('poke_cells', 'Undeclared.', shape, handler),
      ],
      'base',
      { serverName: 'acme-insights', contextType: 'chat', planMode: true },
    );
    const block = /<claude4spec_plan_mode>[\s\S]*?<\/claude4spec_plan_mode>/.exec(out.prompt)?.[0] ?? '';
    expect(block).not.toBe('');
    expect(block).not.toContain('Do not call');
    expect(block).not.toContain('read_cells');
    expect(block).not.toContain('poke_cells');
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar] a base-envelope plugin tool declared operationClass: read (entities:read) is available to the agent', async () => {
    expect(cellOf(mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read'), 'base')).toBe('entities:read');
    const out = await askTurnWith([mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read')], 'base');
    expect(out.mounted).toContain('sheet-tools');
    expect(out.tools).toEqual(['read_cells']);
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-2] a plugin tool with no operationClass declaration (entities:write) is not available to the agent', async () => {
    expect(cellOf(mcpTool('poke_cells', 'Undeclared.', shape, handler), 'base')).toBe('entities:write');
    const out = await askTurnWith(
      [
        mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read'),
        mcpTool('poke_cells', 'Undeclared.', shape, handler),
      ],
      'base',
    );
    expect(out.tools).toEqual(['read_cells']);
    // A server left with nothing but undeclared tools is not mounted at all.
    const only = await askTurnWith([mcpTool('poke_cells', 'Undeclared.', shape, handler)], 'base');
    expect(only.mounted).not.toContain('sheet-tools');
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-3] a project-local overlay plugin tool declared operationClass: read (entities:write) is not available to the agent', async () => {
    expect(cellOf(mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read'), 'overlay')).toBe('entities:write');
    const out = await askTurnWith([mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read')], 'overlay');
    expect(out.mounted).not.toContain('sheet-tools');
    expect(out.tools).toEqual([]);
    // The same declaration on a base envelope is honoured.
    const base = await askTurnWith([mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read')], 'base');
    expect(base.tools).toEqual(['read_cells']);
  });

  it('[ac:ac-w-watku-context-type-pages-reader-nar-4] a plugin tool annotated readOnlyHint: true with no operationClass (entities:write) is not available to the agent', async () => {
    expect(cellOf(mcpTool('hinted_read', 'Hinted only.', shape, handler, { readOnlyHint: true }), 'base')).toBe('entities:write');
    const out = await askTurnWith(
      [
        mcpTool('read_cells', 'Read cells.', shape, handler, undefined, 'read'),
        mcpTool('hinted_read', 'Hinted only.', shape, handler, { readOnlyHint: true }),
      ],
      'base',
    );
    expect(out.tools).toEqual(['read_cells']);
    expect(out.tools).not.toContain('hinted_read');
  });
});

/**
 * Montowanie komórkami (M44 `3f5ej79s`, `7q3ny9bb`; M77 `n9aokqj2`, `v11xnvt3`;
 * AC `ac-serwer-spoza-zestawu-bazowego-ktorego`) — the servers of one turn, per
 * row × project type. A server is in the turn when at least one of its tools
 * survives the project type (subjects, the mode towards others), the row
 * (`self` / `others` / `except`) and the turn's modifiers. Replaces the 2.1.83
 * snapshot, which no page or AC required.
 *
 * The pool carries the real host servers (`entity-tools`, `reference-tools`,
 * `page-tools`, `release-tools`) — their declarations, not their handlers, are
 * what the gate reads — and honours `include` like the real host.
 */
describe('runAgentTurn — servers of a turn per row × project type', () => {
  async function inventoryFor(
    contextType: string,
    opts: {
      parentThreadId?: string | null;
      delegatedBy?: string | null;
      planMode?: boolean;
      slug?: string;
      briefPath?: string | null;
      /** The step pin of a workflow sub-thread (M05 `4paokjdg`), read by the turn from the chat service. */
      workflowStepPin?: Record<string, unknown> | null;
    } = {},
  ): Promise<Map<string, string[]>> {
    const { createEntityToolsServer } = await import('../mcp/entity-tools.js');
    const { createReferenceToolsServer } = await import('../mcp/reference-tools.js');
    const { createPageToolsServer } = await import('../mcp/page-tools.js');
    const { createReleaseToolsServer } = await import('../mcp/release-tools/index.js');
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps(opts.slug ?? 'spec');
    if (opts.workflowStepPin !== undefined) {
      (deps.chatService as unknown as { getWorkflowStepPin: (id: string) => unknown }).getWorkflowStepPin = () =>
        opts.workflowStepPin;
    }
    (deps as unknown as { listWorkspaceProjects: () => unknown }).listWorkspaceProjects = () => ({ projects: [] });
    (deps as unknown as { specSkillTools: SpecSkillTools }).specSkillTools = new SpecSkillTools(
      { skillsRoot: () => undefined },
      'p1',
    );
    const any = {} as never;
    const pool = [
      { name: 'entity-tools', server: createEntityToolsServer(any) },
      { name: 'reference-tools', server: createReferenceToolsServer(any) },
      { name: 'page-tools', server: createPageToolsServer(any) },
      { name: 'release-tools', server: createReleaseToolsServer(any) },
    ];
    (deps.pluginHost as unknown as { buildMcpServers: (o?: HostBuildOpts) => unknown }).buildMcpServers = (o) =>
      pool.filter(({ name }) => !o?.include || o.include(name));
    // The project context's own factories, offered in every turn: the cell filter decides.
    const server = (name: string, tools: string[]) =>
      createMcpServer({
        name,
        tools: tools.map((t) => mcpTool(t, `${t} fixture`, { x: z.string().optional() }, async () => ({ content: [] }))),
      });
    const { buildCodeToolsServer } = await import('../mcp/code-tools.js');
    const extra = deps as unknown as Record<string, unknown>;
    // M62 `hi30kf0r`: the code-tools factory exists exactly when a `sources` root does;
    // M70 `eaej3gkh`: workflow-description-tools exactly when a `workflow` root does.
    const has = (subject: string) => deps.capabilities!.has(subject);
    if (has('sources')) extra.codeTools = {
      build: () =>
        buildCodeToolsServer({
          reader: {} as never,
          projectId: 'p1',
          specProjects: {
            currentProjectId: 'p1',
            readAccess: () => ({}),
            workspaceProjects: () => [],
            states: () => new Map(),
            readyName: () => null,
            capabilitiesOfCopy: () => null,
            withReleasedSource: async () => ({ state: null }),
          },
        }),
    };
    extra.dispatchTools = { build: () => server('dispatch-tools', ['run_workflow', 'stop_workflow', 'get_run_overview']) };
    if (has('workflow')) extra.workflowDescriptionTools = {
      build: () => server('workflow-description-tools', ['get_workflow_description', 'update_workflow_description']),
    };
    const input = makeInput();
    const thread = input.thread as unknown as {
      contextType: string;
      patchPath: string | null;
      briefPath: string | null;
      parentThreadId: string | null;
      delegatedBy: string | null;
      planMode: boolean;
    };
    thread.contextType = contextType;
    thread.patchPath = contextType === 'patch' ? 'p.md' : null;
    thread.briefPath = contextType === 'codebase_chat' ? (opts.briefPath === undefined ? 'b.md' : opts.briefPath) : null;
    thread.parentThreadId = opts.parentThreadId ?? null;
    thread.delegatedBy = opts.delegatedBy ?? null;
    thread.planMode = opts.planMode ?? false;
    await runAgentTurn(deps, input);
    const prompt = String(hoisted.lastExecute?.systemPrompt);
    return new Map(
      [...prompt.matchAll(/<mcp name="([^"]+)">([^<]*)<\/mcp>/g)].map(([, server, tools]) => [
        server!,
        tools!.split(/,\s*/).sort(),
      ]),
    );
  }

  /** Asserts the servers present and absent in one turn. */
  const expectServers = (inv: Map<string, string[]>, present: string[], absent: string[]) => {
    const servers = [...inv.keys()];
    for (const s of present) expect(servers, s).toContain(s);
    for (const s of absent) expect(servers, s).not.toContain(s);
  };

  /** The parameters `runTransagent` declares on the `transagent-tools` server the last turn built. */
  const runTransagentParams = (): string[] | undefined => {
    const declared = hoisted.transagentServers.at(-1)?.tools.find((t) => t.name === 'runTransagent');
    if (!declared) return undefined;
    const schema = declared.inputSchema as unknown;
    const shape = schema instanceof z.ZodObject ? schema.shape : ((schema as { shape?: object }).shape ?? (schema as object));
    return Object.keys(shape).sort();
  };

  it('[section:iatop5pj] [ac:ac-watek-context-type-chat-ma-zamontowan] [ac:ac-w-turze-chat-projektu-typu-spec-dekla] chat × spec: ask, runTransagent without `project` with list_plans and list_patches, entity/reference/release/spec-skill tools; no brief, dispatch, patch, code or implementation tools', async () => {
    hoisted.transagentServers.length = 0;
    const inv = await inventoryFor('chat');
    expectServers(
      inv,
      ['c4s-tools', 'transagent-tools', 'entity-tools', 'reference-tools', 'release-tools', 'spec-skill-tools'],
      ['brief-tools', 'dispatch-tools', 'patch-tools', 'code-tools', 'implementation-tools'],
    );
    expect(inv.get('c4s-tools')).toContain('ask');
    expect(inv.get('transagent-tools')).toEqual(expect.arrayContaining(['runTransagent', 'list_plans', 'list_patches']));
    expect(inv.get('transagent-tools')).not.toContain('list_briefs');
    const params = runTransagentParams();
    expect(params).toBeDefined();
    expect(params).not.toContain('project');
  });

  it('[section:sf7rtxwi] chat × spec in plan mode: ask, transagent-tools and read servers stay; spec-skill-tools goes', async () => {
    const inv = await inventoryFor('chat', { planMode: true });
    expectServers(
      inv,
      ['c4s-tools', 'transagent-tools', 'entity-tools', 'reference-tools', 'release-tools'],
      ['spec-skill-tools', 'brief-tools', 'dispatch-tools', 'patch-tools', 'code-tools', 'implementation-tools'],
    );
    expect(inv.get('c4s-tools')).toContain('ask');
    expect(inv.get('transagent-tools')).toContain('runTransagent');
  });

  it('[section:sf7rtxwi] [ac:ac-watek-dziecko-w-typie-ktorego-wiersz] a delegated thread of chat × spec keeps ask and has no transagent-tools or dispatch-tools', async () => {
    const inv = await inventoryFor('chat', { delegatedBy: 'ws/proj/caller' });
    expectServers(inv, ['c4s-tools'], ['transagent-tools', 'dispatch-tools']);
    expect(inv.get('c4s-tools')).toContain('ask');
  });

  it('[section:sf7rtxwi] a child thread of chat × spec keeps ask and has no dispatch-tools', async () => {
    const inv = await inventoryFor('chat', { parentThreadId: 'parent-1' });
    expectServers(inv, ['c4s-tools'], ['dispatch-tools']);
    expect(inv.get('c4s-tools')).toContain('ask');
  });

  // M44 `sf7rtxwi`, M72 `0n2vkgtm`: a workflow sub-thread (`workflow_step_pin`, `workflow`-kind parent —
  // M05 `4paokjdg`) of a node with `enableTransagent: false` loses `threads:dispatch` and its companions.
  it('[section:sf7rtxwi] [ac:ac-watek-dziecko-w-typie-ktorego-wiersz] a workflow sub-thread of chat × spec of a node with enableTransagent: false has no transagent-tools with its companions', async () => {
    const inv = await inventoryFor('chat', {
      parentThreadId: 'workflow-thread-1',
      workflowStepPin: { runPath: 'r.json', node: 'n', path: 'n', enableTransagent: false },
    });
    expectServers(inv, [], ['transagent-tools']);
  });

  it('[section:iatop5pj] [ac:ac-w-turze-chat-projektu-typu-agent-z-pu] chat × agent: ask, runTransagent with `project` and list_plans, dispatch-tools; no list_patches, no brief-tools', async () => {
    hoisted.transagentServers.length = 0;
    const inv = await inventoryFor('chat', { slug: 'agent' });
    expectServers(inv, ['c4s-tools', 'transagent-tools', 'dispatch-tools'], ['brief-tools']);
    expect(inv.get('c4s-tools')).toContain('ask');
    expect(inv.get('transagent-tools')).toEqual(expect.arrayContaining(['runTransagent', 'list_plans']));
    expect(inv.get('transagent-tools')).not.toContain('list_patches');
    expect(runTransagentParams()).toContain('project');
    expect(inv.get('dispatch-tools')).toEqual(expect.arrayContaining(['run_workflow', 'stop_workflow', 'get_run_overview']));
  });

  it('[section:t6h0l0p3] [ac:ac-liczba-encji-mcp-tool-serwera-brief-t] [ac:ac-tura-codebase-chat-nie-ma-narzedzia-r] codebase_chat × codebase: ask, brief-tools with five tools (with and without a brief), code-tools, spec-skill-tools, release-tools with the release reads and writes; no transagent, dispatch, implementation, entity or reference tools', async () => {
    for (const briefPath of ['b.md', null]) {
      const inv = await inventoryFor('codebase_chat', { slug: 'codebase', briefPath });
      const label = `briefPath=${briefPath}`;
      expectServers(
        inv,
        ['c4s-tools', 'brief-tools', 'code-tools', 'spec-skill-tools'],
        ['transagent-tools', 'dispatch-tools', 'implementation-tools', 'entity-tools', 'reference-tools'],
      );
      expect(inv.get('c4s-tools'), label).toContain('ask');
      expect(inv.get('brief-tools'), label).toEqual(
        ['get_brief', 'get_brief_version', 'list_brief_versions', 'list_briefs', 'update_brief'].sort(),
      );
      // M74 `t6h0l0p3`: the real release-tools server, cut to the own project's reads by `*:read`
      // plus, since 2.2.38 (`aaico1m4`), release_create / release_update through `releases:write`.
      expect(inv.get('release-tools'), label).toEqual([
        'release_create',
        'release_diff',
        'release_list',
        'release_show',
        'release_update',
      ]);
    }
  });

  it('[section:0pcdt4br] [ac:ac-tura-workflow-editor-ma-zamontowany-s] workflow_editor × workflow: release-tools; no ask, dispatch-tools or transagent-tools', async () => {
    const inv = await inventoryFor('workflow_editor', { slug: 'workflow' });
    expectServers(inv, ['release-tools'], ['c4s-tools', 'dispatch-tools', 'transagent-tools']);
  });

  it('[section:jbcb06l2] [ac:ac-watek-context-type-patch-ma-zamontowa] [ac:ac-watek-context-type-patch-ma-zamontowa-2] [ac:ac-watek-context-type-patch-nie-ma-zamon] patch × spec: ask and patch-tools; no transagent, brief or dispatch tools', async () => {
    const inv = await inventoryFor('patch');
    expectServers(inv, ['c4s-tools', 'patch-tools'], ['transagent-tools', 'brief-tools', 'dispatch-tools']);
    expect(inv.get('c4s-tools')).toContain('ask');
  });

  it('[section:6exnmup9] [ac:ac-mcp-server-c4s-tools-jest-whitelistowa] [ac:ac-watek-context-type-pages-reader-nie-m] pages_reader × spec: read tools only; no ask, spec-skill, transagent, dispatch, brief or patch tools', async () => {
    const inv = await inventoryFor('pages_reader');
    expectServers(
      inv,
      ['reference-tools'],
      ['c4s-tools', 'spec-skill-tools', 'transagent-tools', 'dispatch-tools', 'brief-tools', 'patch-tools'],
    );
  });
});

/**
 * 2.1.167 (M05 `nn4361ab`, `gb3hn349`, `lr7b5blv`) — a turn whose base (`cwd`)
 * stands on its deny-list puts the directory in the soft scope's deny rules and
 * does NOT switch the hard sandbox on; nothing requires it. The rig's base goes
 * onto the deny-list through `agent.disallowedPaths` — the rule reads the list,
 * not what put the base there. Whatever the thread's row keeps, a degradation
 * warning is only a warning and an architecture without a native sandbox is not
 * refused.
 */
describe('runAgentTurn — base on the deny-list, soft scope only (2.1.167)', () => {
  /** A thread whose row keeps no built-in group (`code_reader`), in a rig that serves it. */
  const exemptTurn = () => {
    expect(CONTEXT_TYPE_REGISTRY.code_reader.builtinGroups).toBe('none');
    // A Codebase project (M61 `ed29txvc`), read from the type registry.
    const made = makeDeps('codebase');
    const input = makeInput();
    (input.thread as { contextType: string }).contextType = 'code_reader';
    return { ...made, input };
  };
  const CLAUDE_CODE_DEGRADED =
    'claude-code: claude_sandbox.enabled was requested but this host has no OS sandbox (bubblewrap on Linux / seatbelt on macOS) \u2014 filesystem path scope degraded hard\u2192soft. The gate is model-visible permission rules only, NOT OS-syscall enforced.';

  it('2.1.167 (M05 `lr7b5blv`): a sandbox-degradation warning in a turn with the base on the deny-list whose row keeps a built-in group does not end that turn', async () => {
    expect(CONTEXT_TYPE_REGISTRY.chat.builtinGroups).not.toBe('none');
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.events = [
      { type: 'text_delta', text: 'Starting. ' },
      { type: 'warning', message: CLAUDE_CODE_DEGRADED },
      { type: 'text_delta', text: 'read on' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();
    // The replay buffer dies with the turn, so read it when the warning row is written.
    let replayed: Array<Record<string, unknown>> = [];
    const chatService = deps.chatService as unknown as { addMessage: (...a: unknown[]) => unknown };
    const addMessage = chatService.addMessage.bind(chatService);
    chatService.addMessage = (...args: unknown[]) => {
      if (args[1] === 'warning') {
        const active = (deps.activeAdapters as Map<string, { replay: { events: Array<Record<string, unknown>> } }>).get('t1');
        replayed = [...(active?.replay.events ?? [])];
      }
      return addMessage(...args);
    };
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    // The turn runs on to its result…
    await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
    // …without the hard sandbox ever being asked for.
    expect((hoisted.lastExecute!.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    expect(hoisted.aborts).toBe(0);
    expect(emitted.some((e) => e.type === 'text_delta' && e.text === 'read on')).toBe(true);
    expect(emitted.some((e) => e.type === 'result')).toBe(true);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
    // The warning itself is persisted, forwarded and kept for replay like any other.
    expect(messages.filter((m) => m.role === 'warning')).toHaveLength(1);
    expect(emitted.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: CLAUDE_CODE_DEGRADED }]);
    expect(replayed.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: CLAUDE_CODE_DEGRADED }]);
  });

  it('the same warning does not end a turn whose base is not on the deny-list, and an unrelated warning does not end one whose base is', async () => {
    // Base not on the deny-list: the warning is reported and the turn goes on.
    hoisted.events = [
      { type: 'warning', message: CLAUDE_CODE_DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const first = makeDeps();
    await expect(runAgentTurn(first.deps, makeInput())).resolves.toMatchObject({ answer: 'answer' });
    expect(hoisted.aborts).toBe(0);

    // Base on the deny-list, a warning about something else: no sandbox fault.
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.events = [
      { type: 'warning', message: 'execute param ignored by this architecture' },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const second = makeDeps();
    await expect(runAgentTurn(second.deps, makeInput())).resolves.toMatchObject({ answer: 'answer' });
    expect(hoisted.aborts).toBe(0);
  });

  it('a sandbox-degradation warning in a turn with the base on the deny-list whose row keeps no built-in group does not end that turn', async () => {
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.events = [
      { type: 'text_delta', text: 'Starting. ' },
      { type: 'warning', message: CLAUDE_CODE_DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages, input } = exemptTurn();
    // The replay buffer dies with the turn, so read it when the warning row is written.
    let replayed: Array<Record<string, unknown>> = [];
    const chatService = deps.chatService as unknown as { addMessage: (...a: unknown[]) => unknown };
    const addMessage = chatService.addMessage.bind(chatService);
    chatService.addMessage = (...args: unknown[]) => {
      if (args[1] === 'warning') {
        const active = (deps.activeAdapters as Map<string, { replay: { events: Array<Record<string, unknown>> } }>).get('t1');
        replayed = [...(active?.replay.events ?? [])];
      }
      return addMessage(...args);
    };
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    // The turn runs on to its result…
    await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
    // …and the hard sandbox is not switched on.
    expect((hoisted.lastExecute!.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    expect(hoisted.lastExecute!.disallowedPaths as string[]).toContain(path.resolve(process.cwd()));
    expect(hoisted.aborts).toBe(0);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
    expect(emitted.some((e) => e.type === 'text_delta' && e.text === 'answer')).toBe(true);
    expect(emitted.some((e) => e.type === 'result')).toBe(true);
    // The warning is persisted, forwarded and kept for replay like any other.
    expect(messages.filter((m) => m.role === 'warning')).toHaveLength(1);
    expect(emitted.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: CLAUDE_CODE_DEGRADED }]);
    expect(replayed.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: CLAUDE_CODE_DEGRADED }]);
  });

  it('a turn with the base on the deny-list whose row keeps no built-in group starts on an architecture without a native sandbox', async () => {
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.pathScopeCapability = false;
    hoisted.lastExecute = null;
    hoisted.events = [{ type: 'text_delta', text: 'answer' }, { type: 'result', sessionId: 's1' }];
    const { deps, input } = exemptTurn();
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
    // Dispatched: the adapter ran, with the base on its deny-list and no hard sandbox.
    expect(hoisted.lastExecute).not.toBeNull();
    expect(hoisted.lastExecute!.disallowedPaths as string[]).toContain(path.resolve(process.cwd()));
    expect((hoisted.lastExecute!.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
  });

  it('2.1.167 (M05 `lr7b5blv`): a turn whose row keeps a built-in group, with the base on the deny-list, starts on an architecture without a native sandbox — no SANDBOX_REQUIRED refusal', async () => {
    expect(CONTEXT_TYPE_REGISTRY.chat.builtinGroups).not.toBe('none');
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.pathScopeCapability = false;
    hoisted.lastExecute = null;
    hoisted.events = [{ type: 'text_delta', text: 'answer' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
    expect(hoisted.lastExecute).not.toBeNull();
    expect((hoisted.lastExecute!.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
  });

  /**
   * 2.1.167 (M05 `gb3hn349`, `lr7b5blv`) — per registry row, on a host without
   * bubblewrap or seatbelt: an architecture without a native sandbox
   * (`pathScopeCapability = false`) AND the adapter's in-stream degradation
   * warning. The base is on the deny-list in every case; no row's turn is
   * refused or ended for it.
   */
  const turnOfRow = (contextType: 'code_reader' | 'brief_implementation' | 'workflow_editor' | 'codebase_chat') => {
    // The project of the type whose registry holds the value (codebase or workflow), read from the type registry.
    const made = makeDeps(typeOf(contextType));
    // M62 `hi30kf0r`: the project context's code-tools factory over its `sources` root.
    (made.deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () =>
        createMcpServer({
          name: 'code-tools',
          tools: [mcpTool('get_code_file', 'Read a file.', { x: z.string().optional() }, async () => ({ content: [] }), undefined, 'read')],
        }) as never,
    };
    const input = makeInput();
    const thread = input.thread as unknown as { contextType: string; briefPath: string | null };
    thread.contextType = contextType;
    if (contextType === 'codebase_chat') thread.briefPath = 'b.md';
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);
    return { ...made, input, emitted };
  };
  const onHostWithoutSandbox = () => {
    hoisted.agent = { disallowedPaths: [process.cwd()] };
    hoisted.pathScopeCapability = false;
    hoisted.lastExecute = null;
    hoisted.executes = [];
    hoisted.events = [
      { type: 'warning', message: CLAUDE_CODE_DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
  };
  const expectTurnRuns = async (contextType: 'code_reader' | 'brief_implementation' | 'workflow_editor' | 'codebase_chat') => {
    onHostWithoutSandbox();
    const { deps, input, emitted, messages } = turnOfRow(contextType);

    // The turn starts (no pre-dispatch refusal) and runs on to its result.
    await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.aborts).toBe(0);
    // The base is on the turn's deny-list and the hard sandbox is not switched on.
    expect(hoisted.lastExecute!.disallowedPaths as string[]).toContain(path.resolve(process.cwd()));
    expect((hoisted.lastExecute!.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    // No SANDBOX_REQUIRED: the degradation is only a warning, persisted and forwarded.
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
    expect(emitted.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: CLAUDE_CODE_DEGRADED }]);
    expect(messages.filter((m) => m.role === 'warning')).toHaveLength(1);
    expect(emitted.some((e) => e.type === 'text_delta' && e.text === 'answer')).toBe(true);
    expect(emitted.some((e) => e.type === 'result')).toBe(true);
  };

  it('[ac:ac-tura-code-reader-w-projekcie-codebase] a code_reader turn (the value of workflow node sub-threads) in a Codebase project on a host without bubblewrap or seatbelt ends without SANDBOX_REQUIRED', async () => {
    await expectTurnRuns('code_reader');
  });

  it('[ac:ac-tura-brief-implementation-na-hoscie-b] a brief_implementation turn on a host without bubblewrap or seatbelt ends without SANDBOX_REQUIRED', async () => {
    await expectTurnRuns('brief_implementation');
  });

  it('[ac:ac-tura-workflow-editor-w-projekcie-work] a workflow_editor turn in a Workflow project on a host without bubblewrap or seatbelt ends without SANDBOX_REQUIRED', async () => {
    await expectTurnRuns('workflow_editor');
  });

  /**
   * 2.1.167 (M05 `gb3hn349`, inharness-packages `o6q60z0m`): the scope always
   * runs soft, and with a non-empty list the adapter uses
   * `permissionMode: 'dontAsk'`, which refuses every tool not pre-approved —
   * its path rules approve only `Read`/`Edit`/`Write`. So the turn approves each
   * MCP server it mounts, by the `mcp__<server>` prefix that covers every
   * `mcp__<server>__<tool>` — also with the project base on the deny-list,
   * whatever the row keeps.
   */
  for (const contextType of ['code_reader', 'codebase_chat'] as const) {
    it(`[ac:ac-wywolanie-narzedzia-serwera-mcp-w-tur-2] an MCP server tool call in a ${contextType} turn with the project base on the deny-list is not refused`, async () => {
      onHostWithoutSandbox();
      const { deps, input, emitted } = turnOfRow(contextType);

      await expect(runAgentTurn(deps, input)).resolves.toBeDefined();
      expect(emitted.some((e) => e.type === 'error')).toBe(false);
      expect(hoisted.lastExecute!.disallowedPaths as string[]).toContain(path.resolve(process.cwd()));

      const mounted = Object.keys((hoisted.lastExecute?.mcpServers ?? {}) as Record<string, unknown>);
      expect(mounted).toContain('code-tools');
      const approved = hoisted.lastExecute!.autoApproveTools as string[];
      // Every server the turn mounts is pre-approved, so `dontAsk` lets its tools through…
      for (const server of mounted) expect(approved).toContain(`mcp__${server}`);
      // …and nothing the turn does not mount is.
      expect(approved.filter((t) => t.startsWith('mcp__')).sort()).toEqual(mounted.map((s) => `mcp__${s}`).sort());
      // The task family stays approved alongside.
      for (const tool of CLAUDE_CODE_TASK_TRACKING_TOOLS) expect(approved).toContain(tool);
    });
  }

  it('[ac:ac-tura-codebase-chat-na-hoscie-bez-bubb] a codebase_chat turn in a Codebase project on a host without bubblewrap or seatbelt ends with the turn result', async () => {
    // The row keeps `delegation` (it brings `diff-explore`); that no longer matters.
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.builtinGroups).toContain('delegation');
    await expectTurnRuns('codebase_chat');

    // A native sandbox the host cannot provide (the in-stream degradation warning): still a result.
    onHostWithoutSandbox();
    hoisted.pathScopeCapability = true;
    const during = turnOfRow('codebase_chat');
    await expect(runAgentTurn(during.deps, during.input)).resolves.toBeDefined();
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.aborts).toBe(0);
    expect(during.emitted.some((e) => e.type === 'result')).toBe(true);
    expect(during.emitted.some((e) => e.type === 'error')).toBe(false);
  });
});

/**
 * 2.1.89 (unit code-reader-context) — the `code_reader` turn: the probe counts the
 * row's `Grupy wbudowane` (M05 `yazwev1g`), and a native subagent of such a turn
 * cannot write into the project (M62 `m62ctxreg`/`hi30kf0r`).
 */
describe('runAgentTurn — code_reader (2.1.89)', () => {
  const codeReaderInput = () => {
    const input = makeInput();
    (input.thread as { contextType: string }).contextType = 'code_reader';
    return input;
  };
  /** A Codebase project (M61 `ed29txvc`), read from the type registry. */
  const codeRootDeps = () => makeDeps('codebase');
  afterEach(() => {
    hoisted.agent = undefined;
    hoisted.pathScopeCapability = null;
  });

  it('[ac:ac-sonda-egzekwowalnosci-przed-dispatche] the pre-dispatch probe refuses a turn whose unenforceable group only the row\'s Grupy wbudowane withholds', async () => {
    const probe = await import('@inharness-ai/agent-adapters');
    const probed: string[][] = [];
    const probedOpts: Array<Parameters<typeof probe.probeToolGating>[2]> = [];
    // `delegation` is unenforceable here; neither the project setting nor plan mode withholds it.
    const spy = vi.spyOn(probe, 'probeToolGating').mockImplementation((_arch, groups, opts) => {
      probed.push([...groups]);
      probedOpts.push(opts);
      return groups.map((group) => ({ group, enforceable: group !== 'delegation', strength: 'soft' }) as never);
    });
    try {
      hoisted.agent = { disableDirectFilesystemAccess: true };
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      hoisted.executes = [];
      // A `chat` thread (row adds no group, plan mode off): the same probe lets the turn start.
      await runAgentTurn(makeDeps().deps, makeInput());
      expect(hoisted.executes).toHaveLength(1);
      expect(probed.at(-1)).not.toContain('delegation');
      // 2.2.41 (M05 `bm9htlri`): the probe knows the scope and the turn's autoApproveTools.
      expect(probedOpts.at(-1)).toMatchObject({
        pathScope: 'soft',
        pathFields: expect.arrayContaining(['disallowedPaths']),
        autoApproveTools: hoisted.lastExecute!.autoApproveTools,
      });

      // A `code_reader` thread: `Grupy wbudowane: wszystkie` adds `delegation` to the sum → refused before dispatch.
      hoisted.executes = [];
      const seen: Array<Record<string, unknown>> = [];
      await expect(
        runAgentTurn(codeRootDeps().deps, { ...codeReaderInput(), onEvent: (e) => seen.push(e as never) }),
      ).rejects.toMatchObject({ code: 'TOOL_POLICY_REFUSED' });
      expect(probed.at(-1)).toContain('delegation');
      expect(hoisted.executes).toHaveLength(0);
      expect(seen.map((e) => e.type).filter((t) => t !== 'connected')).toEqual(['error', 'done']);
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * 2.1.96 (M15 `m15edg001`, M01 `7yzu5k8u`): in a project without `pages` (the
   * Codebase type) the `writingStyle` key is not the project's — a `code_reader`
   * turn carries no `<binding_skill/>` block even though `config.json`
   * names a style the resolver would render.
   */
  it('[ac:ac-prompt-tury-code-reader-w-projekcie-z] the prompt of a code_reader turn in a project with `writingStyle` in config.json has no <binding_skill/> block', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { writeConfig } = await import('../config.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-code-reader-style-'));
    try {
      writeConfig(cwd, { writingStyle: 'house-style' });
      expect(JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')).writingStyle).toBe('house-style');
      // A resolver that renders the style whenever it is handed a slug.
      const resolveForContext = vi.fn((_ct: string, cfg: { writingStyle: string | null }) => ({
        listing: [],
        bindingSkill: cfg.writingStyle ? { slug: cfg.writingStyle, title: 'House Style', source: 'writing-style' as const } : null,
      }));
      hoisted.events = [{ type: 'result', sessionId: 's-code-style' }];
      hoisted.executes = [];
      hoisted.pathScopeCapability = true;
      const { deps } = codeRootDeps();
      (deps as unknown as { cwd: string }).cwd = cwd;
      (deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
      await runAgentTurn(deps, codeReaderInput());
      expect(hoisted.executes).toHaveLength(1);
      // The turn hands the resolver no style, and the prompt carries no style block.
      expect(resolveForContext).toHaveBeenLastCalledWith('code_reader', { writingStyle: null });
      const prompt = String(hoisted.executes.at(-1)!.systemPrompt);
      expect(prompt.length).toBeGreaterThan(0);
      expect(prompt).not.toContain('<binding_skill');

      // Control: the same config and resolver in a project with `pages` do render the block.
      hoisted.events = [{ type: 'result', sessionId: 's-spec-style' }];
      const spec = makeDeps('spec');
      (spec.deps as unknown as { cwd: string }).cwd = cwd;
      (spec.deps as unknown as { skillResolver: unknown }).skillResolver = { resolveForContext };
      await runAgentTurn(spec.deps, makeInput());
      expect(String(hoisted.lastExecute?.systemPrompt)).toContain('<binding_skill slug="house-style"');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('[ac:ac-natywny-subagent-w-turze-code-reader] a native subagent of a code_reader turn cannot write a file in the project directory', async () => {
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    hoisted.executes = [];
    hoisted.pathScopeCapability = true;
    const { deps } = codeRootDeps();
    await runAgentTurn(deps, codeReaderInput());
    const opts = hoisted.executes.at(-1)!;
    // What holds: the turn keeps no built-in group at all, `delegation` (the spawn
    // tool) included, so its catalogue has no tool that spawns a subagent; and plan
    // mode never on. No `disallowedToolGroups` is sent — the keep-list is the policy.
    expect(opts.keepToolGroups).toEqual([]);
    expect(opts).not.toHaveProperty('disallowedToolGroups');
    expect(opts.subagentsExclusive).toBe(false);
    expect(turnDeniedGroups(opts)).toEqual(expect.arrayContaining(['shell', 'file-read', 'file-write', 'web', 'delegation']));
    expect(opts.planMode).toBe(false);
    // The catalogue the adapter derives holds neither spawn-tool literal.
    const policy = buildClaudeCodeToolPolicy(turnDeniedGroups(opts) as ToolGroup[]);
    expect(policy).toBeDefined();
    expect(policy!.allow).not.toContain('Agent');
    expect(policy!.allow).not.toContain('Task');
    // Besides: the project base is on the deny-list (the `sources` root, dir `.`),
    // and (2.1.167, M05 `gb3hn349`) the turn does not switch the hard sandbox on —
    // the base lands in the soft scope's deny rules; the denied `delegation` is the guarantee.
    const sandbox = (opts.architectureConfig as { claude_sandbox: { enabled?: boolean; filesystem: { denyWrite: string[] } } }).claude_sandbox;
    expect(sandbox.enabled).not.toBe(true);
    expect(sandbox.filesystem.denyWrite).toContain(path.resolve(deps.cwd));
    expect(opts.disallowedPaths as string[]).toContain(path.resolve(deps.cwd));

    // 2.1.167 (M05 `gb3hn349`): no hard-sandbox requirement — without a native
    // sandbox the turn still starts, its spawn tool still withheld.
    hoisted.executes = [];
    hoisted.pathScopeCapability = false;
    await expect(runAgentTurn(codeRootDeps().deps, codeReaderInput())).resolves.toBeDefined();
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.executes[0]!.keepToolGroups).toEqual([]);
  });

  /**
   * 2.1.128 (M05 `tpyeltwu`, M45 `uomqh1pu`): a plugin contribution naming a value
   * whose row brings no subagent changes nothing in the turn's group policy —
   * `delegation` stays out of the keep-list and `subagentsExclusive` stays `false`.
   */
  it('[ac:ac-keeptoolgroups-tury-watku-ktorego-wie] the keepToolGroups of a turn whose row brings no subagent hold no delegation — also when a plugin subagent contribution names the value in contextTypes', async () => {
    expect(CONTEXT_TYPE_REGISTRY.code_reader.subagent).toBeNull();
    for (const flag of [true, false]) {
      hoisted.events = [{ type: 'result', sessionId: 's1' }];
      hoisted.executes = [];
      hoisted.pathScopeCapability = true;
      hoisted.agent = { disableDirectFilesystemAccess: flag };
      const { deps } = codeRootDeps();
      contributeSubagents(deps.pluginHost, [
        {
          name: 'plugin-explore',
          description: 'A plugin subagent that names a value whose row brings none.',
          promptBody: 'Explore.',
          tools: ['mcp__code-tools__get_code_file'],
          contextTypes: ['code_reader'],
        },
      ]);
      await runAgentTurn(deps, codeReaderInput());
      expect(hoisted.executes, `flag=${flag}`).toHaveLength(1);
      const opts = hoisted.executes.at(-1)!;
      expect(opts.keepToolGroups as string[], `flag=${flag}`).not.toContain('delegation');
      expect(opts.subagentsExclusive, `flag=${flag}`).toBe(false);
      // The contribution is skipped there: no definition rides the call.
      expect(((opts.subagents ?? []) as { name: string }[]).map((s) => s.name), `flag=${flag}`).not.toContain('plugin-explore');
    }
  });

  /**
   * 2.1.95 (M62 `hi30kf0r`, M64 `ygpbjnpf`): the consultation turn of a code
   * project — a `code_reader` thread founded as a consultation thread — mounts
   * `code-tools` built from the catalog, the three spec-project reads on it, and
   * the profile gate (class `read`) lets them through.
   */
  it('a code_reader turn whose thread is marked a consultation still has the spec-project read tools', async () => {
    const { buildCodeToolsServer, CODE_TOOLS_SERVER } = await import('../mcp/code-tools.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    // 2.1.121 (M64 `ygpbjnpf`): the spec-project reads over released states.
    const SPEC_READS = ['get_spec_project_scope', 'spec_project_release_diff', 'spec_project_release_show'];
    hoisted.events = [{ type: 'result', sessionId: 's1' }];
    hoisted.executes = [];
    hoisted.pathScopeCapability = true;
    const { deps } = codeRootDeps();
    const specProjects = {
      currentProjectId: 'p1',
      readAccess: () => ({}),
      workspaceProjects: () => [],
      states: () => new Map(),
      readyName: () => null,
      capabilitiesOfCopy: () => null,
      withReleasedSource: async () => ({ state: null }),
    };
    (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () => buildCodeToolsServer({ reader: {} as never, projectId: 'p1', specProjects }),
    };
    (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () => true;
    await runAgentTurn(deps, codeReaderInput());

    const opts = hoisted.executes.at(-1)!;
    const servers = (opts.mcpServers ?? {}) as Record<string, { instance?: { connect: (t: unknown) => Promise<void> } }>;
    expect(Object.keys(servers)).toContain(CODE_TOOLS_SERVER);
    // The mounted server really exposes the three reads …
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'consultation-test', version: '0.0.0' });
    await servers[CODE_TOOLS_SERVER]!.instance!.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = (await client.listTools()).tools.map((t) => t.name);
      for (const tool of SPEC_READS) expect(listed, tool).toContain(tool);
    } finally {
      await client.close();
    }
    // … and the turn's <tooling> line announces them.
    const line = /<mcp name="code-tools">([^<]*)<\/mcp>/.exec(String(opts.systemPrompt));
    expect(line).not.toBeNull();
    for (const tool of SPEC_READS) expect(line![1]!.split(', '), tool).toContain(tool);
  });

  /**
   * 2.1.151 (M62 `m62ctxreg`, `k5oiyjgd`) — the `code_reader` row is the light
   * value of workflow nodes: `+ code-tools + workflow-tools`, class `read` only.
   * It names neither `spec-skill-tools` nor `transagent-tools` nor `brief-tools`,
   * so no turn of it — peer or not — mounts `update_skill_file`, `runTransagent`
   * or a brief operation (2.1.96–2.1.121 it had the first two; moved to M74).
   */
  async function codeReaderSkillTurn(peer: boolean) {
    hoisted.events = [{ type: 'result', sessionId: peer ? 's-peer' : 's-own' }];
    hoisted.executes = [];
    hoisted.pathScopeCapability = true;
    const { deps } = codeRootDeps();
    let built = null as ReturnType<SpecSkillTools['build']>;
    const element = new SpecSkillTools({ skillsRoot: () => undefined }, 'p1');
    (deps as unknown as { specSkillTools: Pick<SpecSkillTools, 'build'> }).specSkillTools = {
      build: () => (built = element.build()),
    };
    // The code reads, as the context builds them over the `sources` root.
    const { buildCodeToolsServer } = await import('../mcp/code-tools.js');
    const specProjects = {
      currentProjectId: 'p1',
      readAccess: () => ({}),
      workspaceProjects: () => [],
      states: () => new Map(),
      readyName: () => null,
      capabilitiesOfCopy: () => null,
      withReleasedSource: async () => ({ state: null }),
    };
    (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () => buildCodeToolsServer({ reader: {} as never, projectId: 'p1', specProjects }),
    };
    (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () => peer;
    await runAgentTurn(deps, codeReaderInput());
    const opts = hoisted.executes.at(-1)!;
    const servers = (opts.mcpServers ?? {}) as Record<string, { instance?: { connect: (t: unknown) => Promise<void> } }>;
    const prompt = String(opts.systemPrompt);
    const availableSkills = /^<available_skills>\n[\s\S]*?\n<\/available_skills>$/m.exec(prompt)?.[0] ?? null;
    return { servers, prompt, availableSkills, built: () => built };
  }

  /**
   * 2.1.151 (M74 `t6h0l0p3`, M52 `hdkx97wq`) — the write channel of the project's
   * own skill packages moved from `code_reader` to the `codebase_chat` row: outside
   * a peer turn it mounts `spec-skill-tools` and the M52 line names it; in a peer
   * turn (a thread founded as a consultation thread) the profile gate cuts it.
   */
  async function codebaseChatSkillTurn(peer: boolean) {
    hoisted.events = [{ type: 'result', sessionId: peer ? 's-cc-peer' : 's-cc-own' }];
    hoisted.executes = [];
    hoisted.pathScopeCapability = true;
    const { deps } = codeRootDeps();
    let built = null as ReturnType<SpecSkillTools['build']>;
    const element = new SpecSkillTools({ skillsRoot: () => undefined }, 'p1');
    (deps as unknown as { specSkillTools: Pick<SpecSkillTools, 'build'> }).specSkillTools = {
      build: () => (built = element.build()),
    };
    const { buildCodeToolsServer } = await import('../mcp/code-tools.js');
    const specProjects = {
      currentProjectId: 'p1',
      readAccess: () => ({}),
      workspaceProjects: () => [],
      states: () => new Map(),
      readyName: () => null,
      capabilitiesOfCopy: () => null,
      withReleasedSource: async () => ({ state: null }),
    };
    (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () => buildCodeToolsServer({ reader: {} as never, projectId: 'p1', specProjects }),
    };
    (deps.chatService as unknown as { isConsultationThread: (id: string) => boolean }).isConsultationThread = () => peer;
    const input = makeInput();
    const thread = input.thread as unknown as { contextType: string; briefPath: string | null };
    thread.contextType = 'codebase_chat';
    thread.briefPath = 'b.md';
    await runAgentTurn(deps, input);
    const opts = hoisted.executes.at(-1)!;
    const servers = (opts.mcpServers ?? {}) as Record<string, { instance?: { connect: (t: unknown) => Promise<void> } }>;
    const prompt = String(opts.systemPrompt);
    const availableSkills = /^<available_skills>\n[\s\S]*?\n<\/available_skills>$/m.exec(prompt)?.[0] ?? null;
    return { servers, prompt, availableSkills, built: () => built };
  }

  /** The tool names a mounted server really exposes over MCP. */
  async function listedTools(instance: { connect: (t: unknown) => Promise<void> }): Promise<string[]> {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'code-reader-skill-test', version: '0.0.0' });
    await instance.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      return (await client.listTools()).tools.map((t) => t.name);
    } finally {
      await client.close();
    }
  }

  const M52_UPDATE_LINE = "Write the files of this project's own skills with update_skill_file.";

  it('[ac:ac-tura-code-reader-nie-ma-narzedzia-upd] a code_reader turn has no update_skill_file tool', async () => {
    for (const peer of [false, true]) {
      const { servers, prompt, availableSkills, built } = await codeReaderSkillTurn(peer);
      // The row has no write cell …
      const cr = CONTEXT_TYPE_REGISTRY.code_reader.cells;
      expect([...cr.self, ...cr.others].filter((c) => !c.endsWith(':read'))).toEqual([]);
      expect(PROFILES.code_reader.specSkillTools).toBe(false);
      // … so the turn never mounts it, and no line names the tool. (Whether the handler
      // factory runs before the cell filter drops the server is not specified.)
      void built;
      expect(Object.keys(servers), `peer=${peer}`).not.toContain('spec-skill-tools');
      for (const name of Object.keys(servers)) {
        const instance = servers[name]!.instance;
        if (instance) expect(await listedTools(instance), `${name} peer=${peer}`).not.toContain('update_skill_file');
      }
      expect(prompt, `peer=${peer}`).not.toContain('update_skill_file');
      expect(availableSkills ?? '', `peer=${peer}`).not.toContain(M52_UPDATE_LINE);
      // The code reads stay.
      expect(prompt).toMatch(/<mcp name="code-tools">/);
    }
  });

  it('[ac:ac-tura-code-reader-nie-ma-zadnego-narze] a code_reader turn has no tool of the brief-tools server', async () => {
    const { servers, prompt } = await codeReaderSkillTurn(false);
    // No `briefs:write` cell in the row, so no brief tool …
    expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY.code_reader, 'briefs', 'write')).toBe(false);
    expect(mcpServerSetForProfile('code_reader').briefTools).toBe(false);
    // … and the turn mounts and announces none — nor runTransagent.
    expect(Object.keys(servers)).not.toContain('brief-tools');
    expect(Object.keys(servers)).not.toContain('transagent-tools');
    expect(prompt).not.toContain('<mcp name="brief-tools"');
    expect(prompt).not.toContain('runTransagent');
    expect(PROFILES.code_reader.transagentTools).toBe(false);
  });

  it('[ac:ac-w-turze-code-reader-poza-tura-peera-n] in a codebase_chat turn the update_skill_file tool is available', async () => {
    const { servers, prompt, built } = await codebaseChatSkillTurn(false);
    // The row passes the cell `skills:write` …
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.cells.self).toContain('skills:write');
    // … so the turn mounts it, and the mounted server really exposes the tool.
    expect(Object.keys(servers)).toContain('spec-skill-tools');
    expect(built()).not.toBeNull();
    expect(await listedTools(servers['spec-skill-tools']!.instance!)).toEqual(['update_skill_file']);
    // The inventory announces it.
    expect(prompt).toContain('<mcp name="spec-skill-tools">update_skill_file</mcp>');
  });

  it('[ac:ac-blok-available-skills-w-turze-code-re] the <available_skills> block of a codebase_chat turn contains the update_skill_file line', async () => {
    const { availableSkills } = await codebaseChatSkillTurn(false);
    expect(availableSkills).not.toBeNull();
    // Body lines stand indented by two spaces inside the frame.
    expect(availableSkills!.split('\n')).toContain(`  ${M52_UPDATE_LINE}`);
  });

  it('[ac:ac-w-turze-peera-projektu-codebase-narze] [ac:ac-tura-konsultacji-w-projekcie-codebase] a consultation turn of a Codebase project runs in code_reader: no update_skill_file, no runTransagent, no ask, no write tool', async () => {
    // 2.2.18 (M62 `m62ctxreg`): the consultation value of a Codebase project is code_reader.
    expect(CONTEXT_TYPE_REGISTRY.code_reader.entry).toEqual(['consultation']);
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.entry).toEqual(['default']);
    const { servers, prompt } = await codeReaderSkillTurn(true);
    // No server carrying those tools is mounted …
    for (const server of ['spec-skill-tools', 'transagent-tools', 'c4s-tools', 'brief-tools', 'plan-tools']) {
      expect(Object.keys(servers), server).not.toContain(server);
      expect(prompt, server).not.toContain(`<mcp name="${server}"`);
    }
    // … no mounted server exposes them, and the inventory names none, while the code reads stay.
    for (const name of Object.keys(servers)) {
      const instance = servers[name]!.instance;
      if (!instance) continue;
      const listed = await listedTools(instance);
      for (const tool of ['update_skill_file', 'runTransagent', 'ask', 'update_brief', 'update_plan']) {
        expect(listed, `${name}.${tool}`).not.toContain(tool);
      }
    }
    const tooling = /^<tooling>\n[\s\S]*?\n<\/tooling>$/m.exec(prompt)?.[0] ?? '';
    expect(tooling).toContain('<mcp name="code-tools">');
    expect(tooling).not.toContain('update_skill_file');
    expect(tooling).not.toContain('runTransagent');
    expect(Object.keys(servers)).toContain('code-tools');
  });

  /**
   * 2.1.151 (M74 `t6h0l0p3`, M44 `3f5ej79s`) — the tool posture of `codebase_chat`:
   * 2.2.8: the row's cells give it the code reads, the brief tools, `update_skill_file`
   * and `ask`, never `runTransagent` nor the code writes. 2.2.18: `codebase_chat`
   * is the human's conversation (`Wejście: domyślny`); a consultation of the
   * project runs in `code_reader`, where the consultation-turn modifier keeps only
   * `*:read` — the spec-project reads stay.
   */
  const SPEC_PROJECT_READS = ['get_spec_project_scope', 'spec_project_release_diff', 'spec_project_release_show'];
  const toolingOf = (prompt: string, server: string): string[] | null => {
    const m = new RegExp(`<mcp name="${server}">([^<]*)</mcp>`).exec(prompt);
    return m ? m[1]!.split(',').map((t) => t.trim()) : null;
  };

  it('[section:m62ctxreg] in a consultation turn of a Codebase project (code_reader) the agent has the spec-project read tools', async () => {
    const { servers, prompt } = await codeReaderSkillTurn(true);
    expect(Object.keys(servers)).toContain('code-tools');
    const listed = await listedTools(servers['code-tools']!.instance!);
    for (const tool of SPEC_PROJECT_READS) expect(listed, tool).toContain(tool);
    const line = toolingOf(prompt, 'code-tools');
    expect(line).not.toBeNull();
    for (const tool of SPEC_PROJECT_READS) expect(line!, tool).toContain(tool);
  });

  it('[ac:ac-w-turze-code-reader-poza-tura-peera-n-3] in a codebase_chat turn the ask tool is available', async () => {
    const { servers, prompt } = await codebaseChatSkillTurn(false);
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.cells.others).toContain('consultations:dispatch');
    expect(Object.keys(servers)).toContain('c4s-tools');
    expect(await listedTools(servers['c4s-tools']!.instance!)).toEqual(['ask']);
    expect(prompt).toContain('<mcp name="c4s-tools">ask</mcp>');
  });


  it('[ac:ac-tura-codebase-chat-nie-ma-narzedzia-r] a codebase_chat turn has no runTransagent tool', async () => {
    expect([...CONTEXT_TYPE_REGISTRY.codebase_chat.cells.self, ...CONTEXT_TYPE_REGISTRY.codebase_chat.cells.others]).not.toContain('threads:dispatch');
    expect(PROFILES.codebase_chat.transagentTools).toBe(false);
    for (const peer of [false, true]) {
      const { servers, prompt } = await codebaseChatSkillTurn(peer);
      expect(Object.keys(servers), `peer=${peer}`).not.toContain('transagent-tools');
      expect(prompt, `peer=${peer}`).not.toContain('<mcp name="transagent-tools"');
      for (const name of Object.keys(servers)) {
        const instance = servers[name]!.instance;
        if (instance) expect(await listedTools(instance), `${name} peer=${peer}`).not.toContain('runTransagent');
      }
    }
  });

  it('[ac:ac-watek-brief-nie-ma-narzedzi-zapisu-ko] [ac:ac-watek-brief-nie-ma-narzedzia-mark-bri] a codebase_chat thread has no code-write tools and no mark_brief_implemented', async () => {
    const CODE_WRITES = ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file'];
    expect(rowSelfPasses(CONTEXT_TYPE_REGISTRY.codebase_chat, 'sources', 'write')).toBe(false);
    for (const peer of [false, true]) {
      const { servers, prompt } = await codebaseChatSkillTurn(peer);
      expect(Object.keys(servers), `peer=${peer}`).not.toContain('implementation-tools');
      expect(prompt, `peer=${peer}`).not.toContain('<mcp name="implementation-tools"');
      for (const name of Object.keys(servers)) {
        const instance = servers[name]!.instance;
        if (!instance) continue;
        const listed = await listedTools(instance);
        for (const tool of [...CODE_WRITES, 'mark_brief_implemented']) {
          expect(listed, `${name}/${tool} peer=${peer}`).not.toContain(tool);
        }
      }
      for (const tool of [...CODE_WRITES, 'mark_brief_implemented']) {
        for (const server of ['code-tools', 'brief-tools']) {
          expect(toolingOf(prompt, server) ?? [], `${server}/${tool} peer=${peer}`).not.toContain(tool);
        }
      }
    }
  });

  it('[ac:ac-blok-available-skills-w-turze-peera-c] the <available_skills> block of a code_reader consultation turn does not contain the update_skill_file line', async () => {
    // 2.2.18 (M62 `9wwk2bto`, M52 `6evgp041`): a consultation of a Codebase project runs in
    // code_reader; `skills:write` fails the presence check, so the M52 line is absent.
    const { availableSkills, prompt, servers } = await codeReaderSkillTurn(true);
    expect(Object.keys(servers)).not.toContain('spec-skill-tools');
    expect(prompt).not.toContain('<workspace_projects');
    // The block stands (the skill_ref line is unconditional) …
    expect(availableSkills).not.toBeNull();
    expect(availableSkills).toContain('<skill_ref slug="x"/>');
    // … without the M52 write line.
    expect(availableSkills).not.toContain('update_skill_file');
    expect(prompt).not.toContain(M52_UPDATE_LINE);
  });
});

/**
 * 2.1.103 (unit role-context) — the `brief_implementation` turn (M65 `pj3hrslu`,
 * `iwlvtnj7`, `8042q158`, `rcs4dsha`; M44 `k3gkrn09`): the row mounts
 * `implementation-tools` (2.1.122: the whole set, whatever the node) and
 * `code-tools`, and the rules body is the type's, one for every node (2.1.122).
 * 2.1.106 (unit u9): no role thread has built-in file tools or a shell, whatever
 * `agent.disableDirectFilesystemAccess` says; the builder changes code with the
 * server's code-write tools; no role gets a path scope of its own.
 */
describe('runAgentTurn — brief_implementation (2.1.103)', () => {
  afterEach(() => {
    hoisted.agent = undefined;
    hoisted.pathScopeCapability = null;
  });

  async function roleTurn(
    role: 'planner' | 'builder' | 'verifier' | 'reviewer' | 'fixer' | 'finalize',
    /** Subjects taken out of the Codebase type's Capability Model (M61 `ed29txvc`); none by default. */
    withoutSubjects: string[] = [],
    turnOpts: {
      blockDirectFs?: boolean;
      codeRoot?: string;
      contextType?: 'brief_implementation' | 'code_reader';
      /** 2.1.122: collects the turn's abort signals handed to `build`, and the turn's active-adapter registry. */
      capture?: { signals: AbortSignal[]; activeAdapters?: Map<string, ActiveAdapter> };
    } = {},
  ) {
    hoisted.events = [{ type: 'result', sessionId: `s-${role}` }];
    hoisted.executes = [];
    hoisted.pathScopeCapability = true;
    // By default the project lets built-ins through, so what is withheld is the row's alone.
    hoisted.agent = { disableDirectFilesystemAccess: turnOpts.blockDirectFs ?? false };
    // A Codebase project (M61 `ed29txvc`): its capabilities read from the type registry.
    const made = makeDeps('codebase');
    const deps = made.deps;
    if (turnOpts.capture) turnOpts.capture.activeAdapters = deps.activeAdapters;
    if (withoutSubjects.length > 0) {
      const reduced = new Set([...deps.capabilities!].filter((c) => !withoutSubjects.includes(c)));
      (deps as { capabilities?: ReadonlySet<string> }).capabilities = reduced;
      (deps as { contextTypes?: string[] }).contextTypes = contextTypesFor(reduced);
    }
    // 2.1.115 (M65 `u8q0d4zj`): a role is a sub-thread pinned by the engine's step pin (`runPath` relative to the `workflow-runs` root).
    const pin = { runPath: 'v1-to-v2.json', role, ...(role === 'planner' || role === 'finalize' ? {} : { stepId: 'u1' }) };
    (deps.chatService as unknown as { getWorkflowStepPin: (id: string) => unknown }).getWorkflowStepPin = () => pin;
    const { buildImplementationToolsServer } = await import('../mcp/implementation-tools.js');
    const codeRoot = turnOpts.codeRoot ?? process.cwd();
    const built: string[][] = [];
    const servers: Array<ReturnType<typeof buildImplementationToolsServer>> = [];
    (deps as { implementationTools?: AgentTurnDeps['implementationTools'] }).implementationTools = {
      codeRoot,
      build: ({ threadId, pin: p, signal }) => {
        if (signal) turnOpts.capture?.signals.push(signal);
        const server = buildImplementationToolsServer({
          threadId,
          pin: p,
          ...(signal ? { signal } : {}),
          codeRoot,
          projectDir: codeRoot,
          roots: { byKind: () => [], list: () => [] } as never,
          projectId: 'p1',
          // 2.1.122: no brief read on this server (`get_brief` removed).
          sources: {},
        });
        built.push(server.tools.map((t) => t.name));
        servers.push(server);
        return server;
      },
    };
    const { buildCodeToolsServer } = await import('../mcp/code-tools.js');
    (deps as { codeTools?: AgentTurnDeps['codeTools'] }).codeTools = {
      build: () =>
        buildCodeToolsServer({
          reader: {} as never,
          projectId: 'p1',
          specProjects: {
            currentProjectId: 'p1',
            readAccess: () => ({}),
            workspaceProjects: () => [],
            states: () => new Map(),
            readyName: () => null,
            capabilitiesOfCopy: () => null,
            withReleasedSource: async () => ({ state: null }),
          },
        }),
    };
    const input = makeInput();
    (input.thread as { contextType: string }).contextType = turnOpts.contextType ?? 'brief_implementation';
    await runAgentTurn(deps, input);
    const opts = hoisted.executes.at(-1)!;
    return {
      opts,
      prompt: String(opts.systemPrompt),
      servers: Object.keys((opts.mcpServers ?? {}) as Record<string, unknown>),
      built,
      mounted: servers.at(-1),
      codeRoot,
    };
  }

  it('[section:pj3hrslu] [section:217rn60s] [section:1zgve19j] a brief_implementation turn mounts implementation-tools with the whole set, whatever the node of the pin, and code-tools', async () => {
    // 2.1.106 (M65 `qcaf58bk`, `eyds5h71`): the code changes; 2.1.115: the loop's own tools are the
    // engine's (`workflow-tools`); 2.1.121 (M23 `m23mcp01`, M21 `mb8v7ra9`): `create_patch` and
    // `mark_brief_implemented`; 2.1.122 (M65 `1zgve19j`): one set for every node, no `get_brief`,
    // the command tools `list_commands` and `run_command` included; 2.2.47: `get_command_output` next to them.
    const WHOLE = [
      'get_dependencies',
      'write_code_file',
      'smart_replace',
      'move_code_file',
      'delete_code_file',
      'list_commands',
      'run_command',
      'get_command_output',
      'create_patch',
      'mark_brief_implemented',
    ];
    for (const node of ['builder', 'fixer', 'finalize'] as const) {
      const turn = await roleTurn(node);
      expect(turn.servers, node).toEqual(expect.arrayContaining(['implementation-tools', 'code-tools', 'skill-tools']));
      // `buildMcpEntries` runs twice per turn by design (the `<tooling>` inventory and
      // the mount, each with fresh handles), so every build carries the whole set.
      expect(turn.built.length, node).toBeGreaterThan(0);
      for (const tools of turn.built) expect(tools, node).toEqual(WHOLE);
      // The `<tooling>` line names exactly what is mounted — the same line for every node.
      expect(turn.prompt, node).toContain(`  <mcp name="implementation-tools">${WHOLE.join(', ')}</mcp>`);
    }
  });

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-przerwanie-tury-roli-w-trakcie-komend] the turn hands implementation-tools its abort: an interrupted turn (`adapter.abort()`, the path of Stop, the cascade and a closed sub-thread) while a command of `run_command` runs kills the command\'s whole process tree',
    async () => {
      const fs = await import('node:fs');
      const os = await import('node:os');
      const { runGrantedCommand } = await import('../implementations/run-commands.js');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-turn-abort-'));
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const waitFor = async (cond: () => boolean, ms = 5_000) => {
        const until = Date.now() + ms;
        while (Date.now() < until && !cond()) await new Promise((r) => setTimeout(r, 25));
        return cond();
      };
      const capture: { signals: AbortSignal[]; activeAdapters?: Map<string, ActiveAdapter> } = { signals: [] };
      let outcome: { exitCode: number | null; timedOut: boolean } | null = null;
      let child = 0;
      let shell = 0;
      let abortedBeforeStop: boolean | null = null;
      hoisted.beforeEvent = async () => {
        const signal = capture.signals.at(-1)!;
        abortedBeforeStop = signal.aborted;
        // What `run_command` does with the turn's signal: the granted command through the executor.
        const command = { id: 'tree', kind: 'other', run: 'sleep 30 & echo $! > child.pid; echo $$ > shell.pid; wait', timeoutSeconds: 60 } as const;
        const pending = runGrantedCommand([command], 'tree', { cwd: dir, signal });
        const shellFile = path.join(dir, 'shell.pid');
        await waitFor(() => fs.existsSync(shellFile) && fs.readFileSync(shellFile, 'utf8').trim() !== '');
        child = Number(fs.readFileSync(path.join(dir, 'child.pid'), 'utf8'));
        shell = Number(fs.readFileSync(shellFile, 'utf8'));
        expect(alive(child)).toBe(true);
        // A Stop: the route aborts the turn's adapter from the active-adapter registry.
        capture.activeAdapters!.get('t1')!.adapter.abort();
        outcome = await pending;
      };
      await roleTurn('builder', undefined, { codeRoot: dir, capture });
      expect(capture.signals.length).toBeGreaterThan(0);
      expect(abortedBeforeStop).toBe(false);
      expect(hoisted.aborts).toBe(1);
      expect(outcome).toMatchObject({ exitCode: null, timedOut: false });
      expect(await waitFor(() => !alive(child) && !alive(shell))).toBe(true);
      fs.rmSync(dir, { recursive: true, force: true });
    },
    15_000,
  );

  it('[ac:ac-przerwanie-tury-roli-w-trakcie-komend] the turn\'s abort signal handed to implementation-tools stays open while the turn runs and is aborted when the turn ends', async () => {
    const capture: { signals: AbortSignal[]; activeAdapters?: Map<string, ActiveAdapter> } = { signals: [] };
    const during: boolean[] = [];
    hoisted.beforeEvent = () => {
      during.push(...capture.signals.map((s) => s.aborted));
    };
    await roleTurn('builder', undefined, { capture });
    expect(during.length).toBeGreaterThan(0);
    expect(during.every((a) => a === false)).toBe(true);
    expect(capture.signals.every((s) => s.aborted)).toBe(true);
    expect(hoisted.aborts).toBe(0);
  });

  it('[section:1zgve19j] [section:m62ctxreg] the reading nodes (planner, verifier, reviewer) run in code_reader: their step-pinned turn mounts code-tools but no implementation-tools', async () => {
    // 2.1.129 (M66 `j50xaclv`): the context types are the template's nodes' — no code declaration.
    const { BRIEF_IMPLEMENTATION_DESCRIPTION } = await import('../implementations/workflow.js');
    const { describedNodes } = await import('../workflows/description.js');
    const contextTypeOf = (name: string) => {
      const node = describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === name)?.node;
      return node?.type === 'context-agent' ? node.contextType : undefined;
    };
    for (const node of ['planner', 'verifier', 'reviewer'] as const) {
      expect(contextTypeOf(node), node).toBe('code_reader');
      const turn = await roleTurn(node, undefined, { contextType: 'code_reader' });
      expect(turn.servers, node).toContain('code-tools');
      expect(turn.servers, node).not.toContain('implementation-tools');
      expect(turn.built, node).toEqual([]);
      // The `<tooling>` inventory names no code-write, patch or brief-flag tool.
      expect(turn.prompt, node).not.toContain('<mcp name="implementation-tools"');
    }
    // The writing node stays a brief_implementation thread with the whole set.
    expect(contextTypeOf('builder')).toBe('brief_implementation');
  });

  it('[section:pj3hrslu] [section:u8q0d4zj] [ac:ac-projekt-bez-run-commands-nie-ma-mozli] a Codebase project without `commands` and `briefs` has no brief_implementation value, so no turn of it mounts implementation-tools', async () => {
    // M65 `u8q0d4zj`, M44 `tug9fzdn`: the value requires `commands` and `briefs`; without them it
    // does not exist in the project's registry …
    const codebase = hostProjectTypeRegistry().typeOfCopy('codebase')!.capabilities;
    expect(contextTypesFor(codebase)).toContain('brief_implementation');
    const reduced = new Set([...codebase].filter((c) => c !== 'commands' && c !== 'briefs'));
    expect(contextTypesFor(reduced)).not.toContain('brief_implementation');
    // … so a thread of it has no turn: refused before any query, nothing is mounted.
    await expect(roleTurn('builder', ['commands', 'briefs'])).rejects.toThrow(/brief_implementation/);
    expect(hoisted.executes).toEqual([]);
  });

  it('[ac:ac-katalog-narzedzi-watku-roli-builder-n] the tool catalog of a builder role thread holds no built-in file tools — also when the project lets them through', async () => {
    for (const blockDirectFs of [false, true]) {
      const builder = await roleTurn('builder', undefined, { blockDirectFs });
      const groups = turnDeniedGroups(builder.opts);
      expect(groups, `block=${blockDirectFs}`).toEqual(expect.arrayContaining(['file-read', 'file-write']));
      // The prompt names no built-in file tool either: no filesystem-access block, no path scope.
      expect(builder.prompt).not.toContain('<agent_filesystem_access');
      expect(builder.prompt).not.toContain('<agent_path_scope');
    }
  });

  it('[ac:ac-katalog-narzedzi-watku-roli-builder-n-2] the tool catalog of a builder role thread holds no shell — also when the project lets it through', async () => {
    for (const blockDirectFs of [false, true]) {
      const builder = await roleTurn('builder', undefined, { blockDirectFs });
      expect(turnDeniedGroups(builder.opts), `block=${blockDirectFs}`).toContain('shell');
    }
  });

  it('[section:pj3hrslu] [section:k3gkrn09] every role withholds every built-in group: one value of the row for all roles', async () => {
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      const turn = await roleTurn(role);
      expect(turn.opts.keepToolGroups, role).toEqual([]);
      expect(turnDeniedGroups(turn.opts), role).toEqual(
        expect.arrayContaining(['shell', 'file-read', 'file-write', 'web', 'delegation']),
      );
    }
  });

  it('[ac:ac-builder-przy-wlaczonym-block-direct-f] with "Block direct file access" on, the builder changes a code file of its portion — through write_code_file of the mounted implementation-tools', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { execFileSync } = await import('node:child_process');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-builder-blocked-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      git('init', '-q');
      git('config', 'user.email', 't@example.com');
      git('config', 'user.name', 't');
      fs.mkdirSync(path.join(root, 'src'));
      fs.writeFileSync(path.join(root, 'src', 'portion.ts'), 'export const v = 1;\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');

      const builder = await roleTurn('builder', undefined, { blockDirectFs: true, codeRoot: root });
      // The flag holds: the project's groups are withheld …
      expect(turnDeniedGroups(builder.opts)).toEqual(expect.arrayContaining(['file-read', 'file-write', 'shell']));
      // … and the turn still mounts the server's code-write tools.
      expect(builder.servers).toContain('implementation-tools');
      expect(builder.mounted!.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['write_code_file', 'smart_replace']));

      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
      const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'builder-blocked-test', version: '0.0.0' });
      await builder.mounted!.server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const res = await client.callTool({
          name: 'smart_replace',
          // 2.1.169 (M65 `ws0n3s0l`): the file is `(rootId, path)`; a server built without `codeRoots` has the one root `sources`.
          arguments: { rootId: 'sources', path: 'src/portion.ts', textEdits: [{ find: 'export const v = 1;', replaceWith: 'export const v = 2;' }] },
        });
        expect(res.isError).not.toBe(true);
      } finally {
        await client.close();
      }
      expect(fs.readFileSync(path.join(root, 'src', 'portion.ts'), 'utf8')).toBe('export const v = 2;\n');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('[section:rcs4dsha] [section:mn0svltc] the rules body is the type\'s, one variant for every node: nothing is filled from the pin', async () => {
    const { INTERACTION_RULES } = await import('../services/interaction-rules.js');
    const block = `<interaction_context type="brief_implementation">\n${INTERACTION_RULES.brief_implementation}\n</interaction_context>`;
    for (const node of ['planner', 'builder', 'verifier', 'reviewer', 'finalize'] as const) {
      const turn = await roleTurn(node);
      // 2.2.26 (M02): <project> opens the composition; the mode block stands right behind it.
      expect(turn.prompt.startsWith('<project '), node).toBe(true);
      const afterProject = turn.prompt.indexOf('</project>\n\n') + '</project>\n\n'.length;
      expect(turn.prompt.slice(afterProject).startsWith(block), node).toBe(true);
      expect(turn.prompt, node).toContain('In this turn you act as one node of a brief-implementation workflow run by c4s');
      expect(turn.prompt, node).not.toContain('{role');
      expect(turn.prompt, node).not.toContain('modes/');
    }
  });

  it('[section:8042q158] no node gets <agent_path_scope> or <agent_filesystem_access>; no discovery, plan-mode block or skill listing; <project> stands', async () => {
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      const turn = await roleTurn(role);
      expect(turn.prompt, role).not.toContain('<agent_path_scope');
      expect(turn.prompt, role).not.toContain('<agent_filesystem_access');
      // 2.1.122: the value attaches no skill.
      for (const tag of ['<discovery_and_impact', '<claude4spec_plan_mode', '<available_skills']) {
        expect(turn.prompt, role).not.toContain(tag);
      }
      // 2.2.26 (M48 `ctuh3exj`): the role stands in `<project>`, the old identity block is gone.
      expect(turn.prompt, role).toMatch(/^<project name="[^"]*" cwd="[^"]*" type="[^"]*">$/m);
    }
  });
});

/**
 * 2.1.118 (M05, unit ac-m05-stream) — a path-scope degradation signal. The
 * adapter reports it as a `warning` event (the library side is proven in
 * `services/agent-adapter-stream.contract.test.ts`); here, what the runtime
 * does with it: a log line, the soft `<agent_path_scope>` layer kept, and the
 * event handled like any other wherever it lands on the stream.
 */
describe('runAgentTurn — path-scope degradation warning (2.1.118)', () => {
  const DEGRADED =
    'opencode adapter: allowedPaths/disallowedPaths are not supported — the OpenCode SDK has no filesystem path sandbox. The run proceeds UNSCOPED.';

  /** The replay buffer dies with the turn, so read it when the warning row is written. */
  const captureReplayAtWarning = (deps: AgentTurnDeps): { events: Array<Record<string, unknown>> } => {
    const captured = { events: [] as Array<Record<string, unknown>> };
    const chatService = deps.chatService as unknown as { addMessage: (...a: unknown[]) => unknown };
    const addMessage = chatService.addMessage.bind(chatService);
    chatService.addMessage = (...args: unknown[]) => {
      const result = addMessage(...args);
      if (args[1] === 'warning') {
        const active = (deps.activeAdapters as Map<string, { replay: { events: Array<Record<string, unknown>> } }>).get('t1');
        captured.events = [...(active?.replay.events ?? [])];
      }
      return result;
    };
    return captured;
  };

  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode-2] the runtime records a path-scope degradation signal as a warning in the log', async () => {
    hoisted.events = [
      { type: 'warning', message: DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await runAgentTurn(deps, makeInput());
      expect(warn).toHaveBeenCalledWith('[agent warning]', DEGRADED);
    } finally {
      warn.mockRestore();
    }
  });

  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode-3] on a path-scope degradation the turn still gets the <agent_path_scope> block in its system prompt', async () => {
    // An architecture without a native sandbox (the static signal) AND the
    // in-stream warning — the base is not on the deny-list, so the turn runs.
    hoisted.pathScopeCapability = false;
    hoisted.events = [
      { type: 'warning', message: DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps } = makeDeps();

    await expect(runAgentTurn(deps, makeInput())).resolves.toMatchObject({ answer: 'answer' });

    expect(hoisted.executes).toHaveLength(1);
    const systemPrompt = String(hoisted.executes[0]!.systemPrompt);
    expect(systemPrompt).toContain('<agent_path_scope>');
    expect(systemPrompt).toContain('</agent_path_scope>');
  });

  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode-4] a path-scope degradation warning arriving before the first content is handled like any other stream event (accepted, persisted, rendered)', async () => {
    hoisted.events = [
      { type: 'warning', message: DEGRADED },
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
    ];
    const { deps, messages } = makeDeps();
    const replayed = captureReplayAtWarning(deps);
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    // Accepted: the turn resolves, no error.
    await expect(runAgentTurn(deps, input)).resolves.toMatchObject({ answer: 'answer' });
    expect(emitted.filter((e) => e.type === 'error')).toHaveLength(0);
    // Persisted: its own `warning` row, before the answer it preceded.
    expect(messages.map((m) => m.role)).toEqual(['user', 'warning', 'assistant']);
    // Rendered: forwarded to the client ahead of the first content, and kept for a joiner's replay.
    const types = emitted.map((e) => e.type);
    expect(emitted.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: DEGRADED }]);
    expect(types.indexOf('warning')).toBeLessThan(types.indexOf('text_delta'));
    expect(replayed.events.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: DEGRADED }]);
  });

  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode-5] a path-scope degradation warning arriving after the last result is handled like any other stream event (accepted, persisted, rendered)', async () => {
    hoisted.events = [
      { type: 'text_delta', text: 'answer' },
      { type: 'result', sessionId: 's1' },
      { type: 'warning', message: DEGRADED },
    ];
    const { deps, messages } = makeDeps();
    const replayed = captureReplayAtWarning(deps);
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    // Accepted: no protocol error for the late event, and not a second end of turn.
    await expect(runAgentTurn(deps, input)).resolves.toMatchObject({ answer: 'answer' });
    expect(emitted.filter((e) => e.type === 'error')).toHaveLength(0);
    // Persisted: its own `warning` row, after the answer.
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'warning']);
    // Rendered: forwarded after the result and before the single `done`, and kept for replay.
    const types = emitted.map((e) => e.type);
    expect(emitted.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: DEGRADED }]);
    expect(types.indexOf('warning')).toBeGreaterThan(types.indexOf('result'));
    expect(types.filter((t) => t === 'done')).toHaveLength(1);
    expect(types.indexOf('warning')).toBeLessThan(types.indexOf('done'));
    expect(replayed.events.filter((e) => e.type === 'warning')).toEqual([{ type: 'warning', message: DEGRADED }]);
  });
});

/**
 * 2.1.118 (M05, unit ac-m05-stream) — the refusal the adapter delivers for an
 * unenforceable deny group, as the turn handles it. The adapter side (first
 * `next()` is `{ type: 'error', phase: 'init' }`, the iterator does not throw,
 * the stream is `error` + `done`) is proven against the real library in
 * `services/agent-adapter-stream.contract.test.ts`; the script below is that
 * stream, with the `adapter_ready` the turn must drop.
 */
describe('runAgentTurn — unenforceable deny group delivered by the adapter (2.1.118)', () => {
  const refusalStream = (): Array<Record<string, unknown>> => [
    { type: 'adapter_ready', adapter: 'claude-code', sdkConfig: {} },
    {
      type: 'error',
      error: new AdapterToolPolicyError('claude-code', { unenforceable: ['shell'], unknownGroups: [], enforceable: [] }),
      phase: 'init',
    },
  ];

  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite-4] a turn with an unenforceable deny group ends with the refusal-to-start error envelope, not a turn failure', async () => {
    hoisted.events = refusalStream();
    const { deps } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    const err = await runAgentTurn(deps, input).then(
      () => null,
      (e: unknown) => e,
    );
    // The typed refusal, not the generic turn failure.
    expect(err).toBeInstanceOf(AgentTurnError);
    expect((err as AgentTurnError).code).toBe('TOOL_POLICY_REFUSED');
    expect((err as AgentTurnError).code).not.toBe('AGENT_ERROR');
    // Its envelope status is the refusal's 422, not the failure's 500.
    const { STATUS_FOR_TURN_ERROR } = await import('../operations/error-codes.js');
    expect(STATUS_FOR_TURN_ERROR.TOOL_POLICY_REFUSED).toBe(422);
    expect(STATUS_FOR_TURN_ERROR.AGENT_ERROR).toBe(500);
    // The wire carries the same envelope: one `error` with the refusal code, then `done`.
    expect(emitted.filter((e) => e.type === 'error')).toEqual([
      expect.objectContaining({ type: 'error', code: 'TOOL_POLICY_REFUSED' }),
    ]);
    expect(emitted.map((e) => e.type).slice(-2)).toEqual(['error', 'done']);
  });

  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite-5] after a refusal to start on an unenforceable deny group the thread has no persisted assistant message and no content event', async () => {
    hoisted.events = refusalStream();
    const { deps, messages } = makeDeps();
    const emitted: Array<Record<string, unknown>> = [];
    const input = makeInput();
    input.onEvent = (e) => emitted.push(e as Record<string, unknown>);

    await expect(runAgentTurn(deps, input)).rejects.toMatchObject({ code: 'TOOL_POLICY_REFUSED' });

    // Nothing but the user's own prompt was written to the thread.
    expect(messages.filter((m) => m.role !== 'user')).toEqual([]);
    expect(messages.some((m) => m.role === 'assistant')).toBe(false);
    // No content event reached the client either.
    const CONTENT = ['text_delta', 'thinking', 'assistant_message', 'tool_use', 'tool_result', 'result', 'warning'];
    expect(emitted.filter((e) => CONTENT.includes(String(e.type)))).toEqual([]);
  });
});

/**
 * 2.2.41 (brief 9.3, form 2 — the server half; M05 `bm9htlri`, M53 `ie5g78h8`):
 * a tool-policy refusal the adapter DELIVERS reaches the client over the real
 * route. The real `POST /api/chat` SSE handler, the real `runAgentTurn`; only
 * `createAdapter` is substituted, so `execute()` delivers
 * `{ type: 'error', error: new AdapterToolPolicyError(...) }` — the 0.21.0
 * refusal of a kept `shell` the soft file scope hides without a restoration.
 *
 * The unenforceable list and the message are the ones recorded on the real
 * 0.21.0 library in `services/agent-adapter-stream.contract.test.ts`; the hook
 * test (`client/chat/useChat.turn-state.test.ts`) feeds the same text.
 */
describe('POST /api/chat — a delivered tool-policy refusal on the wire (2.2.41, brief 9.3)', () => {
  /** Recorded on 0.21.0 (contract test, brief 9.3). */
  const RECORDED_UNENFORCEABLE: string[] = [];
  const RECORDED_MESSAGE = 'tool policy not enforceable on this architecture: unknown group';

  type Frame = { event: string; data: Record<string, unknown> };
  const parseFrames = (body: string): Frame[] => {
    const frames: Frame[] = [];
    let name: string | null = null;
    for (const line of body.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice('event: '.length).trim();
      else if (line.startsWith('data: ') && name) {
        frames.push({ event: name, data: JSON.parse(line.slice('data: '.length)) });
        name = null;
      }
    }
    return frames;
  };

  it('the HTTP stream carries exactly one SSE error with code TOOL_POLICY_REFUSED and the recorded text, then done; no assistant message is persisted', async () => {
    hoisted.events = [
      { type: 'adapter_ready', adapter: 'claude-code', sdkConfig: {} },
      {
        type: 'error',
        error: new AdapterToolPolicyError('claude-code', {
          unenforceable: RECORDED_UNENFORCEABLE as ToolGroup[],
          unknownGroups: [],
          enforceable: [],
        }),
        phase: 'init',
      },
    ];
    const { default: express } = await import('express');
    const { default: request } = await import('supertest');
    const { chatRouter } = await import('./chat.js');
    const { deps, messages } = makeDeps();
    const thread = makeInput().thread;
    const cs = deps.chatService as unknown as Record<string, unknown>;
    cs.getThreadMeta = (id: string) => (id === thread.id ? thread : null);
    cs.updateThreadSettings = () => thread;
    cs.clearQueued = () => [];
    (deps as unknown as Record<string, unknown>).agentCredentialService = { getDecrypted: () => null };
    const app = express().use(express.json()).use('/api/chat', chatRouter(deps));

    const res = await request(app).post('/api/chat').send({ prompt: 'hi', threadId: thread.id, model: 'opus-5.5' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    const frames = parseFrames(res.text);
    const names = frames.map((f) => f.event);

    // Exactly one `error`, with the refusal code and the recorded text — then `done`, last.
    const errors = frames.filter((f) => f.event === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.data).toMatchObject({ type: 'error', code: 'TOOL_POLICY_REFUSED', error: RECORDED_MESSAGE });
    expect(names.filter((n) => n === 'done')).toEqual(['done']);
    expect(names.slice(-2)).toEqual(['error', 'done']);
    // No content reached the client, and no assistant message was written.
    const CONTENT = ['text_delta', 'thinking', 'assistant_message', 'tool_use', 'tool_result', 'result', 'warning', 'adapter_ready'];
    expect(names.filter((n) => CONTENT.includes(n))).toEqual([]);
    expect(messages.some((m) => m.role === 'assistant')).toBe(false);
    expect(messages.filter((m) => m.role !== 'user')).toEqual([]);
    // The frame names in order — what the hook test replays.
    expect(names).toEqual(['connected', 'error', 'done']);
  });
});

/**
 * 2.1.118 (M05, unit ac-m05-stream) — the after-turn queue check, driven
 * through the REAL `chat_queued_message` statements: the decision point is the
 * exhaustion of the adapter generator, never a `result` event.
 */
describe('runAgentTurn — queue checked after generator exhaustion (2.1.118)', () => {
  let db: Database.Database;
  let real: ChatService;
  let threadId: string;
  let otherThreadId: string;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    real = new ChatService(db);
    threadId = real.createThread('t').id;
    otherThreadId = real.createThread('other').id;
  });
  afterEach(() => db.close());

  /** The stub rig, with the queue routed to the real service; `pops` logs each check. */
  const rig = () => {
    const { deps, messages } = makeDeps();
    const pops: number[] = [];
    const cs = deps.chatService as unknown as Record<string, unknown>;
    cs.popAllQueued = (id: string) => {
      const batch = real.popAllQueued(id);
      pops.push(batch.length);
      return batch;
    };
    const input = makeInput();
    input.thread = { ...input.thread, id: threadId } as AgentTurnInput['thread'];
    return { deps, messages, input, pops };
  };

  it('[ac:ac-po-evencie-result-z-niepusta-kolejka-ser] the server checks the thread\'s queue after the adapter generator is exhausted, not after the result event', async () => {
    real.enqueueQueued(threadId, 'queued while running');
    const { deps, input, pops } = rig();
    // The first iteration yields a `result` and then keeps going; what the
    // queue looked like at each later event is recorded.
    const atTail: Array<{ pops: number; queued: number }> = [];
    let iteration = 0;
    hoisted.onExecute = () => {
      iteration += 1;
      hoisted.events =
        iteration === 1
          ? [
              { type: 'text_delta', text: 'answer' },
              { type: 'result', sessionId: 's1' },
              { type: 'text_delta', text: ' tail after result' },
            ]
          : [{ type: 'text_delta', text: 'merged' }, { type: 'result', sessionId: 's2' }];
    };
    hoisted.beforeEvent = (event) => {
      if (iteration === 1 && event.type === 'text_delta' && event.text === ' tail after result') {
        atTail.push({ pops: pops.length, queued: real.countQueued(threadId) });
      }
    };

    await runAgentTurn(deps, input);

    // After the `result`, while the generator was still yielding: no check yet.
    expect(atTail).toEqual([{ pops: 0, queued: 1 }]);
    // The check came once the generator was exhausted, and found the message.
    expect(pops[0]).toBe(1);
    expect(hoisted.executes).toHaveLength(2);
  });

  it('[ac:ac-po-evencie-result-z-niepusta-kolejka-ser-2] with a non-empty queue after the generator is exhausted the server removes every chat_queued_message row of the thread', async () => {
    real.enqueueQueued(threadId, 'one');
    real.enqueueQueued(threadId, 'two');
    real.enqueueQueued(threadId, 'three');
    real.enqueueQueued(otherThreadId, 'someone else');
    const { deps, input } = rig();
    hoisted.events = [{ type: 'text_delta', text: 'answer' }, { type: 'result', sessionId: 's1' }];

    await runAgentTurn(deps, input);

    const left = db
      .prepare(`SELECT thread_id, prompt FROM chat_queued_message ORDER BY id`)
      .all() as Array<{ thread_id: string; prompt: string }>;
    // Every row of THIS thread is gone; another thread's queue is untouched.
    expect(left.filter((r) => r.thread_id === threadId)).toEqual([]);
    expect(left).toEqual([{ thread_id: otherThreadId, prompt: 'someone else' }]);
  });

  it('[ac:ac-po-evencie-result-z-niepusta-kolejka-ser-3] the removed queue messages reach the model as one prompt, their blocks split by a separator', async () => {
    real.enqueueQueued(threadId, 'first block');
    real.enqueueQueued(threadId, 'second block');
    real.enqueueQueued(threadId, 'third block');
    const { deps, messages, input } = rig();
    hoisted.events = [{ type: 'text_delta', text: 'answer' }, { type: 'result', sessionId: 's1' }];

    await runAgentTurn(deps, input);

    // ONE extra execute for all three rows — not one per row.
    expect(hoisted.executes).toHaveLength(2);
    expect(hoisted.executes[1]!.prompt).toBe('first block\n\n---\n\nsecond block\n\n---\n\nthird block');
    // The thread records the same single merged user message.
    const users = messages.filter((m) => m.role === 'user').map((m) => m.text);
    expect(users.at(-1)).toBe('first block\n\n---\n\nsecond block\n\n---\n\nthird block');
  });

  it('[ac:ac-po-evencie-result-z-niepusta-kolejka-ser-5] a result carrying non-empty backgroundTasks does not trigger the queue check', async () => {
    real.enqueueQueued(threadId, 'queued during the hold');
    const { deps, input, pops } = rig();
    const afterHeld: Array<{ pops: number; queued: number }> = [];
    let iteration = 0;
    hoisted.onExecute = () => {
      iteration += 1;
      hoisted.events =
        iteration === 1
          ? [
              { type: 'text_delta', text: 'Backgrounding. ' },
              { type: 'background_task_started', taskId: 'bg1', taskType: 'shell', description: 'npm run build' },
              { type: 'result', sessionId: 's-held', backgroundTasks: [{ taskId: 'bg1', taskType: 'shell' }] },
              { type: 'background_task_completed', taskId: 'bg1', taskType: 'shell', status: 'success' },
              { type: 'text_delta', text: 'Continuation.' },
              { type: 'result', sessionId: 's-final' },
            ]
          : [{ type: 'text_delta', text: 'merged' }, { type: 'result', sessionId: 's-merged' }];
    };
    hoisted.beforeEvent = (event) => {
      if (iteration !== 1) return;
      if (event.type === 'background_task_completed' || (event.type === 'text_delta' && event.text === 'Continuation.')) {
        afterHeld.push({ pops: pops.length, queued: real.countQueued(threadId) });
      }
    };

    await runAgentTurn(deps, input);

    // Between the held result and the end of the generator the queue was never
    // checked and its row stayed in place.
    expect(afterHeld).toEqual([
      { pops: 0, queued: 1 },
      { pops: 0, queued: 1 },
    ]);
    // The continuation ran inside the first execute; the queue was delivered only after it.
    expect(hoisted.executes).toHaveLength(2);
    expect(hoisted.executes[1]!.prompt).toBe('queued during the hold');
    expect(hoisted.executes[1]!.resumeSessionId).toBe('s-final');
  });
});

/**
 * 2.1.199 (M05 `snotvxlk`, M46 `tr4ndisp`): the turn's EFFECTIVE plan mode is
 * fixed once at the turn's start and handed to the owners of the servers that
 * decide by it — the transagent dispatcher (`callerPlanMode`) and the
 * `dispatch-tools` factory (`build(threadId, turnPlanMode)`). Toggling the
 * thread's plan mode mid-turn changes nothing until the next turn.
 */
describe('runAgentTurn — turn-start effective plan mode to the dispatcher and dispatch-tools (2.1.199)', () => {
  async function toggledMidTurn(startPlanMode: boolean) {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    const { deps } = makeDeps();
    // A drained follow-up batch: the turn runs a second execute AFTER the toggle,
    // so a fresh `dispatch-tools` build happens with the thread already flipped.
    let drained = false;
    (deps.chatService as unknown as { popAllQueued: () => Array<{ prompt: string }> }).popAllQueued = () => {
      if (drained) return [];
      drained = true;
      return [{ prompt: 'queued follow-up' }];
    };
    const builds: Array<{ threadId: string; turnPlanMode: unknown; argCount: number }> = [];
    (deps as unknown as { dispatchTools: { build: (...args: unknown[]) => unknown } }).dispatchTools = {
      build: (...args: unknown[]) => {
        builds.push({ threadId: String(args[0]), turnPlanMode: args[1], argCount: args.length });
        return createMcpServer({ name: 'dispatch-tools', tools: [] });
      },
    };
    const input = makeInput();
    const thread = input.thread as unknown as { planMode: boolean; parentThreadId: null; delegatedBy: null };
    thread.planMode = startPlanMode;
    thread.parentThreadId = null;
    thread.delegatedBy = null;
    // The user toggles the caller's thread mid-turn: the thread the turn holds
    // (the same object the turn was handed) now says the opposite.
    hoisted.beforeEvent = () => {
      thread.planMode = !startPlanMode;
    };

    await runAgentTurn(deps, input);
    return { builds, thread };
  }

  for (const start of [false, true]) {
    it(`[ac:ac-przelaczenie-trybu-planowania-watku-w] a turn started with plan mode ${start} hands ${start} to the transagent dispatcher and to every dispatch-tools build, though the thread is toggled mid-turn`, async () => {
      const { builds, thread } = await toggledMidTurn(start);

      // The toggle did happen, and the turn ran a query after it.
      expect(thread.planMode).toBe(!start);
      expect(hoisted.executes).toHaveLength(2);

      // The turn's dispatcher was built once, with the turn-start value.
      expect(hoisted.dispatcherOpts).toHaveLength(1);
      expect(hoisted.dispatcherOpts[0]!.callerPlanMode).toBe(start);

      // Every dispatch-tools build of the turn gets the thread and the turn-start value as
      // its second argument. How many builds a turn makes the specification does not fix
      // (M05 `m05l10001`, AC `ac-dwa-wywolania-adaptera-w-jednej-turze`) — at least one.
      expect(builds.length).toBeGreaterThanOrEqual(1);
      for (const b of builds) {
        // The thread and the turn-start plan mode are the first two arguments.
        expect(b.argCount).toBeGreaterThanOrEqual(2);
        expect(b.threadId).toBe('t1');
        expect(b.turnPlanMode).toBe(start);
      }

      // The turn's own plan-mode preset stays the turn-start value, too.
      expect(hoisted.executes.map((e) => e.planMode)).toEqual([start, start]);
    });
  }
});

/**
 * 2.2.8 (M36 `m36bind01`, criterion 6-01) — the one vanish rule on the turn:
 * the reference stays; a thread whose row declares REQUIRED anchoring (only
 * `patch`) takes no new turn while its file is missing and turns again once it
 * is back; optional anchoring (`plan`, `brief`) keeps turning without it.
 */
describe('the one vanish rule — required anchoring blocks turns (2.2.8)', () => {
  const patchDetail = (p: string) => ({
    path: p,
    title: 'drift',
    frontmatter: { type: 'patch', patch_kind: 'drift', release: 'v2', applied: false },
    body: 'b',
    content: 'b',
    hash: 'h',
    release: 'v2',
  });

  it('[section:m36bind01] a patch thread whose file is missing refuses a new turn (ARTIFACT_MISSING, nothing persisted) and turns again once the file is back', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    hoisted.executes = [];
    const { deps, messages } = makeDeps();
    let present = false;
    (deps as unknown as { patchService: unknown }).patchService = {
      getPatch: async (p: string) => {
        if (!present) throw new DomainError('PATCH_NOT_FOUND', `patch '${p}' not found`);
        return patchDetail(p);
      },
    };
    const input = makeInput();
    Object.assign(input.thread as object, { contextType: 'patch', patchPath: 'gone.md' });
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e);

    await expect(runAgentTurn(deps, input)).rejects.toMatchObject({ code: 'ARTIFACT_MISSING' });
    // Refusal to START: no adapter call, no user row, one `error` then `done`.
    expect(hoisted.executes).toHaveLength(0);
    expect(messages).toEqual([]);
    const errors = emitted.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'ARTIFACT_MISSING' });
    expect(String(errors[0]!.error)).toContain("'gone.md'");
    expect(String(errors[0]!.error)).toContain('until the file is back');
    expect(emitted.at(-1)).toEqual({ type: 'done' });
    // The reference stays on the thread.
    expect((input.thread as unknown as { patchPath: string }).patchPath).toBe('gone.md');
    const { STATUS_FOR_TURN_ERROR } = await import('../operations/error-codes.js');
    expect(STATUS_FOR_TURN_ERROR.ARTIFACT_MISSING).toBe(409);

    // The file is back at the same path: the thread turns again.
    present = true;
    emitted.length = 0;
    await runAgentTurn(deps, input);
    expect(hoisted.executes).toHaveLength(1);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
    expect(messages.some((m) => m.role === 'user')).toBe(true);
  });

  it('[section:m36bind01] a plan thread whose plan file was moved or deleted still turns, without <current_plan>', async () => {
    hoisted.events = [{ type: 'text_delta', text: 'ok' }, { type: 'result', sessionId: 's1' }];
    hoisted.executes = [];
    const { deps } = makeDeps();
    (deps as unknown as { planService: unknown }).planService = {
      getByThread: async () => {
        throw new DomainError('NOT_FOUND', "plan 'gone.md' not found");
      },
      assertPlanExists: async () => {
        throw new DomainError('PLAN_NOT_FOUND', "plan 'gone.md' not found");
      },
    };
    const input = makeInput();
    Object.assign(input.thread as object, { contextType: 'chat', planPath: 'gone.md' });
    const emitted: Array<Record<string, unknown>> = [];
    input.onEvent = (e) => emitted.push(e);

    const result = await runAgentTurn(deps, input);

    expect(hoisted.executes).toHaveLength(1);
    expect(emitted.some((e) => e.type === 'error')).toBe(false);
    expect(result.answer).toBe('ok');
    expect(String(hoisted.lastExecute?.systemPrompt)).not.toContain('<current_plan');
  });

  it('[section:m36bind01] the block follows the row\'s anchoring: only `patch` (required) blocks, `plan` and `brief` (optional) never do', async () => {
    const gone = async () => {
      throw new DomainError('NOT_FOUND', 'gone');
    };
    const deps = {
      planService: { assertPlanExists: gone },
      briefService: { getBrief: gone },
      patchService: { getPatch: gone },
    } as unknown as AgentTurnDeps;
    const thread = { planPath: 'p.md', briefPath: 'b.md', patchPath: 'x.md' };

    expect(CONTEXT_TYPE_REGISTRY.patch!.threadAnchoring).toBe('required');
    expect(await missingRequiredArtifact(deps, CONTEXT_TYPE_REGISTRY.patch!, thread)).toEqual({ column: 'patch_path', path: 'x.md' });
    expect(await missingRequiredArtifact(deps, CONTEXT_TYPE_REGISTRY.chat!, thread)).toBeNull();
    expect(await missingRequiredArtifact(deps, CONTEXT_TYPE_REGISTRY.codebase_chat!, thread)).toBeNull();
    expect(await missingRequiredArtifact(deps, CONTEXT_TYPE_REGISTRY.pages_reader!, thread)).toBeNull();

    // A read failure other than a missing file (the file exists) does not block.
    const malformed = {
      ...deps,
      patchService: {
        getPatch: async () => {
          throw new DomainError('PATCH_INVALID_FRONTMATTER', 'bad');
        },
      },
    } as unknown as AgentTurnDeps;
    expect(await missingRequiredArtifact(malformed, CONTEXT_TYPE_REGISTRY.patch!, thread)).toBeNull();
    // A file missing at the OS level (ENOENT) blocks as well.
    const enoent = {
      ...deps,
      patchService: {
        getPatch: async () => {
          throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
        },
      },
    } as unknown as AgentTurnDeps;
    expect(await missingRequiredArtifact(enoent, CONTEXT_TYPE_REGISTRY.patch!, thread)).toEqual({ column: 'patch_path', path: 'x.md' });
  });
});
