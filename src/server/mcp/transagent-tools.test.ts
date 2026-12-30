import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildTransagentToolsServer } from './transagent-tools.js';
import { turnOperationPresent } from '../services/turn-mcp-servers.js';
import { ResumeConfigLockedError, TransagentDispatcher, TransagentTurnFailedError } from '../services/transagent-dispatcher.js';
import type { AgentTurnDeps, AgentTurnInput } from '../routes/agent-turn.js';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { CATALOG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { AgentTurnError } from '../../shared/agent-turn.js';
import { DomainError } from '../services/tags.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/chat-context.js';
import { PROFILES } from '../operations/profiles.js';

/**
 * `runTransagent`'s error taxonomy — the boundary where a CHILD turn's failure
 * becomes the parent's `tool_result`.
 *
 * Every case here is about a distinction that used to be lost. The handler
 * narrowed on `DomainError` alone, so the child turn's own `AgentTurnError`
 * codes — the ones that say whether a human stopped it, whether it ran out of
 * time, or whether it never started — all fell through to the default and
 * reached the parent agent as an undifferentiated `AGENT_ERROR`. A parent
 * cannot decide whether to retry from that.
 *
 * The tool is exercised through its real handler rather than through a spy on
 * the mapping helper: the collapse happened in the `catch`, which is the part
 * a unit test of the helper would not have run.
 */
describe('runTransagent — error taxonomy', () => {
  /** The tool, wired to a dispatcher that does nothing but throw `err`. */
  const toolThatThrows = (err: unknown) => {
    const dispatcher = {
      run: async () => {
        throw err;
      },
    } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const tool = server.tools.find((t) => t.name === 'runTransagent');
    if (!tool) throw new Error('runTransagent not registered');
    return tool;
  };

  const callAndParse = async (err: unknown) => {
    const result = (await toolThatThrows(err).handler({
      contextType: 'chat',
      message: 'go',
      planMode: false,
    })) as { isError?: boolean; content: Array<{ text: string }> };
    return {
      isError: result.isError,
      body: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
    };
  };

  /**
   * The headline. `ABORTED` means a human pressed stop — retrying is the wrong
   * response, and `AGENT_ERROR` invites exactly that.
   */
  it('surfaces a child ABORTED as ABORTED, not AGENT_ERROR', async () => {
    const { isError, body } = await callAndParse(new AgentTurnError('ABORTED', 'Aborted by user'));
    expect(isError).toBe(true);
    expect(body.code).toBe('ABORTED');
    expect(body.error).toBe('Aborted by user');
  });

  /**
   * 0.2.107: a bubble that went silent is stopped by ITS OWN idle clock and comes
   * back as a tool error — the parent's turn is not ended by it. 2.2.47: the
   * delegated turn arms that clock because the dispatcher hands it the 24 h
   * limit (M46 `tr4ndisp`); the limit itself is asserted in the dispatcher's test.
   */
  it('[ac:ac-gdy-tura-zlecona-ginie-od-watchdoga-w] [ac:ac-gdy-tura-zlecona-ginie-od-watchdoga-w-2] [ac:ac-banka-milczaca-dluzej-niz-zegar-idle] a delegated IDLE_TIMEOUT after founding is a tool result isError with the thread id — returned, not thrown, so the caller\'s turn goes on', async () => {
    const tool = toolThatThrows(
      new TransagentTurnFailedError(new AgentTurnError('IDLE_TIMEOUT', 'Agent went idle'), 'projA', 'thr_child', 7),
    );
    const result = (await tool.handler({ contextType: 'chat', message: 'go', planMode: false })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBe(true);
    const body = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    expect(body).toMatchObject({ code: 'IDLE_TIMEOUT', threadId: 'thr_child', project: 'projA', turnMessageId: 7 });
  });

  it('[ac:ac-banka-milczaca-dluzej-niz-zegar-idle] surfaces a child stopped by its own idle clock as isError IDLE_TIMEOUT', async () => {
    const { isError, body } = await callAndParse(
      new AgentTurnError('IDLE_TIMEOUT', 'Agent went idle for 60 min with nothing in flight — the turn was stopped'),
    );
    expect(isError).toBe(true);
    expect(body.code).toBe('IDLE_TIMEOUT');
    expect(body.code).not.toBe('ABORTED');
  });

  it('surfaces a child TIMEOUT as TIMEOUT', async () => {
    const { body } = await callAndParse(new AgentTurnError('TIMEOUT', 'Agent took too long to respond'));
    expect(body.code).toBe('TIMEOUT');
  });

  /**
   * Not in the brief's list, and passed through deliberately: a child that
   * never started is the one failure worth retrying unchanged, and folding it
   * into `AGENT_ERROR` is what hides that. `ask` reports it for the same reason.
   */
  it('surfaces AGENT_UNAVAILABLE rather than folding it into AGENT_ERROR', async () => {
    const { body } = await callAndParse(new AgentTurnError('AGENT_UNAVAILABLE', 'no runtime'));
    expect(body.code).toBe('AGENT_UNAVAILABLE');
  });

  it('keeps a dispatcher NOT_FOUND as NOT_FOUND', async () => {
    const { body } = await callAndParse(new DomainError('NOT_FOUND', "child thread 'x' not found"));
    expect(body.code).toBe('NOT_FOUND');
  });

  /**
   * `VALIDATION` is the repo-wide SERVICE code for a bad argument; this tool's
   * documented contract says `INVALID_ARGS`. The rename happens at the tool
   * boundary so the service's vocabulary — shared with tags, entities and
   * everything else — is left alone.
   */
  it('renames a dispatcher VALIDATION to INVALID_ARGS', async () => {
    const { body } = await callAndParse(
      new DomainError('VALIDATION', "contextType='patch' requires payload.patchPath"),
    );
    expect(body.code).toBe('INVALID_ARGS');
  });

  /**
   * 0.2.111: the two continuation refusals reach the parent under their own codes —
   * one says "wait for the running turn", the other "spawn a fresh banka".
   */
  it('passes STREAM_IN_PROGRESS and RESUME_CONFIG_LOCKED through with their hint', async () => {
    const busy = await callAndParse(new DomainError('STREAM_IN_PROGRESS', 'banka busy'));
    expect(busy.isError).toBe(true);
    expect(busy.body.code).toBe('STREAM_IN_PROGRESS');
    const locked = await callAndParse(
      new DomainError('RESUME_CONFIG_LOCKED', 'config changed', 'Spawn a fresh banka (omit `threadId`)'),
    );
    expect(locked.body.code).toBe('RESUME_CONFIG_LOCKED');
    expect(locked.body.hint).toMatch(/fresh banka/);
  });

  it('carries RESUME_CONFIG_LOCKED violations structured in the tool error', async () => {
    const violations = [{ path: 'model', reason: 'immutable on resume' }];
    const { body } = await callAndParse(
      new ResumeConfigLockedError('config changed', 'Spawn a fresh banka', violations as ResumeConfigLockedError['violations']),
    );
    expect(body.violations).toEqual(violations);
  });

  /** A hint is the half of the error that says which call would have worked. */
  it('forwards a DomainError hint, which the handler used to drop', async () => {
    const { body } = await callAndParse(
      new DomainError('NOT_FOUND', 'no such thread', 'runTransagent({ threadId: "…" })'),
    );
    expect(body.hint).toBe('runTransagent({ threadId: "…" })');
  });

  /**
   * The default has to stay `AGENT_ERROR` rather than becoming `INTERNAL`: an
   * unrecognised throw from a child turn is still the child failing, not this
   * server faulting.
   */
  it('defaults an unrecognised error to AGENT_ERROR', async () => {
    const { body } = await callAndParse(new Error('kaboom'));
    expect(body.code).toBe('AGENT_ERROR');
    expect(body.error).toBe('kaboom');
  });

  it('reports a non-Error throw without losing its text', async () => {
    const { body } = await callAndParse('plain string failure');
    expect(body.code).toBe('AGENT_ERROR');
    expect(body.error).toBe('plain string failure');
  });

  /** The success path still returns the dispatcher's result verbatim. */
  it('returns { threadId, summary } unchanged when the child succeeds', async () => {
    const dispatcher = {
      run: async () => ({ threadId: 'child_1', summary: 'did the thing' }),
    } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const tool = server.tools.find((t) => t.name === 'runTransagent')!;
    const result = (await tool.handler({ contextType: 'chat', message: 'go', planMode: false })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      threadId: 'child_1',
      summary: 'did the thing',
    });
  });
});

/**
 * Brief 0-2-89-to-next M46: the description string is the only place a parent
 * agent can learn that `contextType='chat'` takes a payload at all. The binding
 * being implemented in the dispatcher is half the fix — an undocumented key is
 * one nobody passes.
 */
describe('runTransagent — documented chat payload', () => {
  const description = (): string => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const tool = server.tools.find((t) => t.name === 'runTransagent');
    if (!tool) throw new Error('runTransagent not registered');
    return tool.description ?? '';
  };

  it('names planPath as the chat payload key, alongside the patch payload', () => {
    const text = description();
    expect(text).toContain('planPath');
    expect(text).not.toContain('fromReleaseName');
    expect(text).toContain('patchPath');
  });

  it('states both outcomes: omitted ⇒ the delegated thread makes a new plan; a missing artifact ⇒ NOT_FOUND', () => {
    const text = description();
    expect(text).toMatch(/creates a new plan file/);
    expect(text).toMatch(/NOT_FOUND — .*artifact named in payload/s);
  });
});

/**
 * 2.2.36 (M46 `exchr4q9`, M74 `t6h0l0p3`, brief §2): `codebase_chat` takes
 * `payload.briefPath` — an existing brief pinned to the new delegated thread.
 * The tool text is where a caller agent learns it.
 */
describe('runTransagent — documented codebase_chat payload (2.2.36)', () => {
  const tool = () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const t = server.tools.find((x) => x.name === 'runTransagent');
    if (!t) throw new Error('runTransagent not registered');
    return t;
  };

  const PAYLOAD_TEXT =
    "Binding-specific fields: keys of the chosen value's artifact column, relative to the project the thread lives in. For `chat`: optional `planPath`, the path of an existing plan file; without it the delegated thread creates a new plan file. For `patch`: **required** `patchPath` when creating the thread — a call without it is refused before anything is created. For `codebase_chat`: optional `briefPath`, the path of an existing brief relative to the code project; the new thread starts with that brief attached, as `c4s agent --brief` does. A brief that does not exist is refused with `NOT_FOUND` before anything is created. Without it the delegated thread has no brief and may found one with its first `update_brief`. The parameter itself stays `required: false`, because the requirement depends on `contextType`. Ignored on continuation, where the binding comes from the delegated thread.";

  it('[entity:mcp-tool:transagent-tools-runtransagent] [ac:ac-zlecenie-runtransagent-z-contexttype] the description names three artifacts and the codebase_chat briefPath key', () => {
    const text = tool().description ?? '';
    expect(text).toContain('a plan, a patch or a brief — or a release of its project.');
    expect(text).not.toContain('a plan or a patch');
    expect(text).toContain("contextType='codebase_chat': optional payload.briefPath");
    expect(text).toMatch(/c4s agent --brief/);
  });

  it('[entity:mcp-tool:transagent-tools-runtransagent] [ac:ac-zlecenie-runtransagent-z-payload-brie] the payload parameter carries the brief §2 text verbatim', () => {
    const shape = tool().inputSchema as Record<string, { description?: string }>;
    expect(shape.payload?.description).toBe(PAYLOAD_TEXT);
  });
});

/**
 * 2.2.38 (M46 `h6cinyxk`, brief §2): the delegated thread may release its own
 * project on the human's consent quoted in `message`, and a workflow node's
 * instruction is never that consent. The description joins its lines, so the
 * assertions run on the composed text with whitespace collapsed.
 */
describe('runTransagent — release by delegation (2.2.38)', () => {
  const composed = () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const t = server.tools.find((x) => x.name === 'runTransagent');
    if (!t) throw new Error('runTransagent not registered');
    return (t.description ?? '').replace(/\s+/g, ' ');
  };

  it('[entity:mcp-tool:transagent-tools-runtransagent] [ac:ac-opis-runtransagent-mowi-ze-watek-zlec] says the delegated thread may release its own project on the consent quoted in `message`', () => {
    const text = composed();
    expect(text).toContain('a plan, a patch or a brief — or a release of its project.');
    expect(text).toContain(
      "The delegated thread may release its own project on the human's consent quoted in `message`; that consent may leave the release name and description to the delegated thread.",
    );
  });

  it('[entity:mcp-tool:transagent-tools-runtransagent] [ac:ac-opis-runtransagent-mowi-ze-instrukcja] says a workflow node instruction is not a human consent', () => {
    const text = composed();
    expect(text).toContain("A workflow node's instruction is not a human's consent and is never quoted as one.");
  });

  it('keeps the artifact return shape plan|patch|brief or null', () => {
    const text = composed();
    expect(text).toContain('{ kind: plan|patch|brief, path } or null');
  });
});

/**
 * 2.1.193 (M46 `tr4nchld`): the contract a caller agent reads — a continuation
 * runs the next turn in the same delegated thread and returns the same id.
 */
describe('runTransagent — continuation contract (2.1.193)', () => {
  const tool = () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    const t = server.tools.find((x) => x.name === 'runTransagent');
    if (!t) throw new Error('runTransagent not registered');
    return t;
  };

  it('describes continuation in the same thread and its refusals', () => {
    const text = tool().description ?? '';
    expect(text).toContain('Resumable: pass `threadId` to run the next turn in the same delegated thread; the same id comes');
    expect(text).toContain('Only a thread delegated from this project can be continued');
    expect(text).toContain('STREAM_IN_PROGRESS');
    expect(text).toContain('RESUME_CONFIG_LOCKED');
    expect(text).not.toMatch(/banka/);
  });
});

/**
 * 2.1.199 (M46 `iab5mauq`, `dk7owafc`, rule `plan-mode-delegation`): from a turn
 * in plan mode a delegation must run in plan mode. The tool texts are where the
 * caller agent learns it; the refusal reaches it under its own code.
 */
describe('runTransagent — delegation from a plan-mode turn (2.1.199)', () => {
  const tool = (opts: { crossProjectTransagent?: boolean; err?: unknown } = {}) => {
    const dispatcher = {
      run: async () => {
        if (opts.err) throw opts.err;
        return { threadId: 'c', summary: '' };
      },
    } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({
      parentThreadId: 'parent_1',
      dispatcher,
      ...(opts.crossProjectTransagent ? { crossProjectTransagent: true } : {}),
    });
    const t = server.tools.find((x) => x.name === 'runTransagent');
    if (!t) throw new Error('runTransagent not registered');
    return t;
  };
  const paramDescription = (name: string, opts: { crossProjectTransagent?: boolean } = {}): string =>
    ((tool(opts).inputSchema as Record<string, { description?: string }>)[name]?.description ?? '');

  it('[entity:transagent-tools-runtransagent] planMode states the plan-mode requirement, the pinned exception and both refusal codes', () => {
    const text = paramDescription('planMode');
    expect(text).toMatch(/When this turn runs in plan mode, a new delegated thread requires `planMode: true`/);
    expect(text).toMatch(/unless the chosen value is pinned to plan mode/);
    expect(text).toMatch(/PLAN_MODE_DELEGATION_DENIED` before anything is created/);
    expect(text).toMatch(/use `ask`/);
    expect(text).toMatch(/PLAN_MODE_UNAVAILABLE/);
    expect(text).toMatch(/never inherited from this thread/);
  });

  it('[entity:transagent-tools-runtransagent] planMode carries the specification text verbatim', () => {
    expect(paramDescription('planMode')).toBe(
      'Plan mode of a new delegated thread: its turns run with the plan-mode tool posture and get a plan-mode section in their system prompt; the posture is described in one place, not here. ' +
        "Ignored on continuation, where the thread keeps its own plan mode, and never inherited from this thread: the delegated turn is a separate run, and keeping that boundary is a claude4spec decision, not the adapter library's. " +
        'When this turn runs in plan mode, a new delegated thread requires `planMode: true` (unless the chosen value is pinned to plan mode); ' +
        'otherwise the call is refused with `PLAN_MODE_DELEGATION_DENIED` before anything is created — to consult a project, use `ask`. ' +
        "Honoured when the chosen value's row allows the plan posture; otherwise `planMode: true` is refused with `PLAN_MODE_UNAVAILABLE`.",
    );
    expect(paramDescription('planMode')).not.toMatch(/Top-level rather than part of `payload`/);
  });

  it('[entity:transagent-tools-runtransagent] threadId states that from a plan-mode turn only a delegated thread in plan mode can be continued', () => {
    const text = paramDescription('threadId');
    expect(text).toMatch(/only a delegated thread in plan mode can be continued; any other is refused with `PLAN_MODE_DELEGATION_DENIED`/);
    expect(text).toMatch(/not delegated from this project, or that is busy, is refused/);
    expect(text).not.toMatch(/same `project`/);
    expect(paramDescription('threadId', { crossProjectTransagent: true })).toMatch(/with the same `project` when it lives elsewhere/);
  });

  it('[entity:transagent-tools-runtransagent] the description lists PLAN_MODE_DELEGATION_DENIED among the refusals', () => {
    const text = tool().description ?? '';
    expect(text).toMatch(/- PLAN_MODE_DELEGATION_DENIED — this turn runs in plan mode and the delegated turn would not/);
    expect(text).toMatch(/When THIS turn runs in plan mode, only a delegated thread in plan mode can be continued/);
    expect(text).toMatch(/When THIS turn runs in plan mode, a new delegated thread requires\s+`planMode: true`/);
  });

  it('[ac:ac-wywolanie-runtransagent-bez-planmode] surfaces the dispatcher refusal as isError PLAN_MODE_DELEGATION_DENIED with its hint and no thread id', async () => {
    const t = tool({ err: new DomainError('PLAN_MODE_DELEGATION_DENIED', 'caller in plan mode', 'pass planMode: true') });
    const res = (await t.handler({ message: 'go' })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBe(true);
    const body = JSON.parse(res.content[0]!.text) as Record<string, unknown>;
    expect(body.code).toBe('PLAN_MODE_DELEGATION_DENIED');
    expect(body.hint).toBe('pass planMode: true');
    expect(body).not.toHaveProperty('threadId');
  });
});

/**
 * 2.1.18 (M44 `3f5ej79s`, M23 `jbcb06l2`) — the tool's contract as registered, and
 * the mount boundary its `logic` names: "tool only in a top-level 'chat' thread".
 * The boundary is held by the mount (the registry's declared `transagentTools`
 * column + the child-thread strip in agent-turn.ts), not by the handler; the
 * per-turn half is asserted in agent-turn.test.ts.
 */
describe('transagent-tools · runTransagent — contract (2.1.18)', () => {
  const tool = () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: 's' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    return { server, tool: server.tools.find((x) => x.name === 'runTransagent') };
  };

  it('[entity:transagent-tools-runtransagent] registers runTransagent on transagent-tools with its seven params (eight with `project`), mounted only by the chat row of the registry', async () => {
    const { server, tool: t } = tool();
    // A rig without the patch set mounts runTransagent alone; the turn handler
    // also passes `patches` and `plans`, adding `list_patches` / `list_plans` (asserted in their own files).
    expect(server.tools.map((x) => x.name)).toEqual(['runTransagent']);
    expect(t).toBeDefined();

    // Params: contextType + message required; payload, planMode, model, effort, threadId optional.
    const shape = t!.inputSchema as Record<string, { isOptional(): boolean; options?: string[] }>;
    expect(Object.keys(shape).sort()).toEqual([
      'contextType',
      'effort',
      'message',
      'model',
      'payload',
      'planMode',
      'threadId',
    ]);
    // 2.1.108: `effort` is the one set of levels, `off` and `max` included.
    const effortEnum = shape.effort as unknown as { options?: string[]; unwrap?: () => { options?: string[] } };
    const effortOptions = effortEnum.options?.length ? effortEnum.options : (effortEnum.unwrap?.().options ?? []);
    expect([...effortOptions].sort()).toEqual(['high', 'low', 'max', 'medium', 'off']);
    const required = Object.keys(shape).filter((k) => !shape[k]!.isOptional()).sort();
    // 2.1.193 (M46 `qq84x14h`): `contextType` is optional — omitted means the default value.
    expect(required).toEqual(['message']);
    // 2.1.193: `project` only when the project may delegate to others (2.2.8: the capability
    // `cross-project-transagent` is gone; the turn passes `crossProjectTransagent`).
    const withProject = buildTransagentToolsServer({
      parentThreadId: 'parent_1',
      dispatcher: {} as unknown as TransagentDispatcher,
      crossProjectTransagent: true,
    }).tools.find((x) => x.name === 'runTransagent')!.inputSchema as Record<string, unknown>;
    expect(Object.keys(withProject).sort()).toEqual([...Object.keys(shape), 'project'].sort());
    // The entity declares no hints (readOnly/destructive/idempotent/openWorld all null).
    expect(t!.annotations).toBeUndefined();

    // Returns { threadId, summary } — only the summary of the child re-enters.
    const res = (await t!.handler({ contextType: 'chat', message: 'go' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toEqual({ threadId: 'c', summary: 's' });

    // 2.2.8 (M46 `exchr4q9`): `runTransagent` is in a turn whose row has the cell
    // `threads:dispatch` — `chat` only; the delegated-thread modifier subtracts it
    // (the depth guard), the workflow sub-thread modifier only for a node with
    // `enableTransagent: false` (2.2.18, M72 `0n2vkgtm`).
    registerCoreOperations();
    expect(CONTEXT_TYPE_REGISTRY.chat.cells.self).toContain('threads:dispatch');
    expect(PROFILES.code_reader.operationClasses.has('transagent')).toBe(false);
    expect(PROFILES.code_reader.transagentTools).toBe(false);
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: null }, 'spawn_child_turn')).toBe(true);
    expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: null, delegatedBy: 'ws/p/t' }, 'spawn_child_turn')).toBe(false);
    expect(
      turnOperationPresent(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: 'parent_1', workflowStep: true }, 'spawn_child_turn'),
    ).toBe(true);
    expect(
      turnOperationPresent(
        CONTEXT_TYPE_REGISTRY.chat,
        { parentThreadId: 'parent_1', workflowStep: true, workflowStepNoTransagent: true },
        'spawn_child_turn',
      ),
    ).toBe(false);
    for (const ct of ['patch', 'codebase_chat', 'pages_reader', 'code_reader', 'brief_implementation'] as const) {
      expect(turnOperationPresent(CONTEXT_TYPE_REGISTRY[ct], { parentThreadId: null }, 'spawn_child_turn'), ct).toBe(false);
    }
    // Refusal: a contextType outside the set is stopped by the input schema.
    expect(() => (t!.inputSchema as Record<string, { parse(v: unknown): unknown }>).contextType!.parse('pages_reader')).toThrow();
    expect(() => (t!.inputSchema as Record<string, { parse(v: unknown): unknown }>).contextType!.parse('brief')).toThrow();
    // Declared, not derived: `patch` admits the `transagent` class and still does not mount it.
    expect(PROFILES.patch.operationClasses.has('transagent')).toBe(true);
    expect(PROFILES.patch.transagentTools).toBe(false);
  });

  it('[goal:plans-capability] M10 `sr593wes`: `list_plans` follows `plans`, not `pages`; `list_patches` follows `pages`', () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: 's' }) } as unknown as TransagentDispatcher;
    const patches = { listPatches: async () => ({ items: [], hasMore: false }) } as never;
    const plans = { listPlans: () => ({ items: [], hasMore: false }) } as never;
    const names = (flags: { hasPages?: boolean; hasPlans?: boolean }) =>
      buildTransagentToolsServer({ parentThreadId: null, dispatcher, patches, plans, ...flags }).tools.map((x) => x.name);
    expect(names({ hasPages: false, hasPlans: true })).toEqual(['runTransagent', 'list_plans']);
    expect(names({ hasPages: true, hasPlans: false })).toEqual(['runTransagent', 'list_patches']);
    expect(names({ hasPages: false, hasPlans: false })).toEqual(['runTransagent']);
    expect(names({})).toEqual(['runTransagent', 'list_patches', 'list_plans']);
  });
});

/**
 * 2.1.108 (M46) — `model` and `effort` reach the dispatcher as the caller gave them,
 * and are absent (not defaulted at this boundary) when omitted: the defaults are the
 * server's, resolved by the dispatcher, never the parent's.
 */
describe('runTransagent — model and effort pass through (2.1.108)', () => {
  const captured = () => {
    const calls: Array<Record<string, unknown>> = [];
    const dispatcher = {
      run: async (input: Record<string, unknown>) => {
        calls.push(input);
        return { threadId: 'c', summary: 's' };
      },
    } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    return { calls, tool: server.tools.find((x) => x.name === 'runTransagent')! };
  };

  it('[ac:ac-banka-zalozona-z-model-i-effort-biegn] forwards model and effort to the dispatcher', async () => {
    const { calls, tool } = captured();
    await tool.handler({ contextType: 'chat', message: 'go', model: 'haiku-4.5', effort: 'high' });
    expect(calls[0]).toMatchObject({ model: 'haiku-4.5', effort: 'high' });
  });

  it('[ac:ac-banka-zalozona-bez-model-biegnie-na-m] [ac:ac-banka-zalozona-bez-effort-biegnie-z-p] leaves model and effort absent when omitted', async () => {
    const { calls, tool } = captured();
    await tool.handler({ contextType: 'chat', message: 'go' });
    expect(calls[0]).not.toHaveProperty('model');
    expect(calls[0]).not.toHaveProperty('effort');
  });

  it('rejects an effort outside the one set of levels at the schema', () => {
    const { tool } = captured();
    const shape = tool.inputSchema as Record<string, { parse(v: unknown): unknown }>;
    expect(() => shape.effort!.parse('extreme')).toThrow();
    expect(shape.effort!.parse('off')).toBe('off');
  });

  it('documents that the child does not inherit the parent\'s model or level', () => {
    const { tool } = captured();
    expect(tool.description ?? '').toMatch(/server's defaults — NOT on your\s+model or level/);
  });
});

/**
 * 2.1.18 (M46 `9w7zk9as`, `katalog-operacji-m46`) — the relaxed concurrency rule:
 * at most one banka in flight AT A TIME (no longer one per parent turn), further
 * calls in the same turn allowed once the previous one has returned, and the
 * artifact address of a fresh banka taken from `payload`. Exercised through the
 * real tool handler over a REAL dispatcher (one per parent turn, as agent-turn.ts
 * builds it) on a migrated in-memory schema; only the child turn is a stub whose
 * end the test controls.
 */
describe('runTransagent — one banka in flight at a time, a series in one turn (2.1.18)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let parentThreadId: string;
  /** Child turns started and not yet finished — their resolvers, in start order. */
  let running: Array<{ threadId: string; finish: () => void }>;
  /** Highest number of child turns observed running side by side. */
  let maxConcurrent: number;
  let toolUseSeq: number;

  /** 2.1.193: the delegated threads of this caller — top-level rows with its marker. */
  const childRows = () =>
    db
      .prepare(
        `SELECT id, context_type, patch_path, plan_path, parent_thread_id
           FROM chat_thread WHERE delegated_by = ? ORDER BY rowid`,
      )
      .all(`ws/proj/${parentThreadId}`) as Array<{
      id: string;
      context_type: string;
      patch_path: string | null;
      plan_path: string | null;
      parent_thread_id: string | null;
    }>;

  /** One caller turn: one dispatcher, one transagent-tools server. */
  const parentTurn = () => {
    const planService = { assertPlanExists: async () => undefined };
    const patchService = { getPatch: async () => ({}) };
    const deps = {
      chatService: chat,
      planService,
      patchService,
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      workspaceName: 'ws',
      projectId: 'proj',
    } as unknown as AgentTurnDeps;
    const dispatcher = new TransagentDispatcher(deps, {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => `tu_${++toolUseSeq}`,
      runTurn: (_deps: AgentTurnDeps, input: AgentTurnInput) =>
        new Promise((resolve) => {
          running.push({ threadId: input.thread.id, finish: () => resolve({ answer: `done ${input.thread.id}` } as never) });
          maxConcurrent = Math.max(maxConcurrent, running.length);
        }).finally(() => {
          running = running.filter((r) => r.threadId !== input.thread.id);
        }) as never,
    });
    const server = buildTransagentToolsServer({ parentThreadId, dispatcher });
    const t = server.tools.find((x) => x.name === 'runTransagent');
    if (!t) throw new Error('runTransagent not registered');
    return (input: Record<string, unknown>) =>
      t.handler(input) as Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
  };

  /** Lets every pending microtask / timer-free await settle. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  /** Finishes the one child turn in flight, asserting there is exactly one. */
  const finishTheOneInFlight = async () => {
    await settle();
    expect(running).toHaveLength(1);
    running[0]!.finish();
    await settle();
  };

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
    parentThreadId = chat.createThread('orchestrator', { contextType: 'chat' }).id;
    running = [];
    maxConcurrent = 0;
    toolUseSeq = 0;
  });

  afterEach(() => db.close());

  it('[ac:ac-maksymalnie-jedna-banka-transagenta-j] never runs two bubbles side by side: a second call issued while one is in flight founds nothing until the first returns', async () => {
    const call = parentTurn();
    // Two tool_use(runTransagent) issued together — the parallel case the
    // invariant forbids.
    const first = call({ contextType: 'patch', message: 'apply 1', payload: { patchPath: 'patches/p-1.md' } });
    const second = call({ contextType: 'patch', message: 'apply 2', payload: { patchPath: 'patches/p-2.md' } });

    await settle();
    // Only the first banka exists and runs; the second has founded no row yet.
    expect(running).toHaveLength(1);
    expect(childRows().map((r) => r.patch_path)).toEqual(['patches/p-1.md']);

    await finishTheOneInFlight(); // the first returns → the second starts
    expect((await first).isError).toBeFalsy();
    expect(childRows().map((r) => r.patch_path)).toEqual(['patches/p-1.md', 'patches/p-2.md']);

    await finishTheOneInFlight();
    expect((await second).isError).toBeFalsy();
    // At no point were two child turns in flight at once.
    expect(maxConcurrent).toBe(1);
  });

  it('[entity:katalog-operacji-m46#spawn_child_turn] declares spawn_child_turn internal-only with its error codes, takes the artifact address from payload, and lets one turn run a series of bubbles one after another', async () => {
    // Catalog row: internal = direct, cli / mcp / rest = n/a; the declared error codes.
    registerCoreOperations();
    const row = CATALOG.require('spawn_child_turn');
    expect(row.channels.internal.kind).toBe('direct');
    expect([row.channels.cli.kind, row.channels.mcp.kind, row.channels.rest.kind]).toEqual(['na', 'na', 'na']);
    expect(row.mediation).toBe('agent-mediated');
    expect(row.scope).toBe('project');
    expect(row.idempotent).toBe(false);
    expect(row.sideEffects).toEqual(['file', 'db', 'ui-notify']);
    expect(row.errorCodes).toEqual(
      expect.arrayContaining([
        'AGENT_ERROR',
        'TIMEOUT',
        'ABORTED',
        'INVALID_ARGS',
        'NOT_FOUND',
        'STREAM_IN_PROGRESS',
        'RESUME_CONFIG_LOCKED',
      ]),
    );
    expect(row.errorCodes).toEqual(expect.arrayContaining(['PLAN_MODE_UNAVAILABLE', 'PLAN_MODE_DELEGATION_DENIED']));
    // 2.2.8 (brief §4.4): the record no longer lists PROJECT_DELEGATION_DENIED.
    expect(row.errorCodes).not.toContain('PROJECT_DELEGATION_DENIED');
    // Multiplicity: at most one in flight; sequential calls in one turn allowed.
    expect(row.summary).toMatch(/At most one delegation in flight at a time; sequential calls in one turn are allowed/);

    // A series in ONE parent turn: each call awaited before the next.
    const call = parentTurn();
    const results: Array<{ threadId: string; summary: string }> = [];
    const series: Array<Record<string, unknown>> = [
      { contextType: 'patch', message: 'apply p-1', payload: { patchPath: 'patches/p-1.md' } },
      { contextType: 'patch', message: 'apply p-2', payload: { patchPath: 'patches/p-2.md' } },
      { contextType: 'chat', message: 'continue plan', payload: { planPath: 'plans/a.md' } },
      { contextType: 'chat', message: 'new plan' },
    ];
    for (const input of series) {
      const pending = call(input);
      await finishTheOneInFlight();
      const res = await pending;
      expect(res.isError, String(input.message)).toBeFalsy();
      results.push(JSON.parse(res.content[0]!.text) as { threadId: string; summary: string });
    }
    expect(maxConcurrent).toBe(1);

    // Every new call of the series founded its own top-level delegated thread.
    const rows = childRows();
    expect(rows.map((r) => r.id)).toEqual(results.map((r) => r.threadId));
    expect(rows.every((r) => r.parent_thread_id === null)).toBe(true);

    // Addressing: the artifact address comes from `payload` — patchPath for patch,
    // planPath (optional; without it no plan is bound) for chat.
    expect(rows.map((r) => [r.context_type, r.patch_path ?? r.plan_path])).toEqual([
      ['patch', 'patches/p-1.md'],
      ['patch', 'patches/p-2.md'],
      ['chat', 'plans/a.md'],
      ['chat', null],
    ]);

    // A fresh patch banka without its address is refused before any row exists.
    const before = childRows().length;
    const refused = await call({ contextType: 'patch', message: 'no address' });
    expect(refused.isError).toBe(true);
    expect((JSON.parse(refused.content[0]!.text) as { code: string }).code).toBe('INVALID_ARGS');
    expect(childRows()).toHaveLength(before);
  });

  it('[entity:transagent-tools-runtransagent] states the relaxed rule in the description the model reads: one in flight at a time, further calls in the same turn allowed', () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const text =
      buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher }).tools.find((x) => x.name === 'runTransagent')
        ?.description ?? '';
    expect(text).toMatch(/only one delegation is\s+in flight at a time/);
    expect(text).toMatch(/further calls in the same turn are allowed once\s+the previous one has returned/);
    expect(text).not.toMatch(/per turn/);
  });
});
