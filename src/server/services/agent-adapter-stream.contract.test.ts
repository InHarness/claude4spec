/**
 * M05 — the adapter-stream contract the turn loop builds on, read off the REAL
 * `@inharness-ai/agent-adapters` library (no mock of the module in this file).
 *
 * `agent-turn.test.ts` mocks `createAdapter` and scripts the event stream; this
 * file proves the library actually produces what those scripts assume:
 *
 * - a path-scope degradation is signalled by the static capability
 *   (`architectureCapabilities(arch).pathScope`) before the run, or by a
 *   `{ type: 'warning' }` event inside `execute()`;
 * - 2.1.128 (M05 `tpyeltwu`): the pre-dispatch probe is asked about EVERY group
 *   a turn's policy takes away — `(ALL_TOOL_GROUPS \ keepToolGroups) ∪ plan
 *   preset`, plus what the library implies — with `subagentsExclusive` along,
 *   so a group removed only by the thread's row is probed too, and no turn
 *   policy carries a delegation escape surface;
 * - the library's own handling of an unenforceable group, background for the
 *   probe: delivered as an `error` EVENT on the first `next()`, never thrown.
 *
 * No case spawns a process: each is answered before the adapter reaches its
 * SDK import.
 */
import { describe, it, expect } from 'vitest';
import {
  ALL_TOOL_GROUPS,
  AdapterToolPolicyError,
  PLAN_MODE_DENY_GROUPS,
  architectureCapabilities,
  createAdapter,
  probeToolGating,
  type RuntimeExecuteParams,
  type ToolGroup,
} from '@inharness-ai/agent-adapters';
import { hardSandboxRequired, sandboxRequiredRefusal } from './agent-execution-scope.js';
import {
  DIRECT_FILESYSTEM_DENY_GROUPS,
  toolGroupsRemovedBy,
  unenforceableToolGroups,
  type AgentToolPolicy,
} from './agent-tool-posture.js';
import { CONTEXT_TYPE_REGISTRY, rowKeptGroups } from './context-types/registry.js';
import type { ContextTypeRow } from './context-types/row.js';

type StreamEvent = { type: string; [key: string]: unknown };

/** Execute params of a run that asks `codex` to deny `shell` — a group codex cannot enforce. */
const codexDenyShell = (): RuntimeExecuteParams =>
  ({
    prompt: 'hi',
    systemPrompt: '',
    model: 'gpt-5-codex',
    cwd: process.cwd(),
    disallowedToolGroups: ['shell'],
  }) as unknown as RuntimeExecuteParams;

const iteratorOf = (params: RuntimeExecuteParams, architecture: Parameters<typeof createAdapter>[0]) => {
  const adapter = createAdapter(architecture);
  return { adapter, it: adapter.execute(params)[Symbol.asyncIterator]() as AsyncIterator<StreamEvent> };
};

/**
 * The policy a turn of `row` gets — the same composition as
 * `resolveAgentToolPolicy`, without a project directory: the row's kept groups,
 * minus the direct-filesystem groups when the project flag is on.
 */
const policyOf = (row: ContextTypeRow, opts: { flag: boolean; planMode: boolean }): AgentToolPolicy => ({
  keepToolGroups: rowKeptGroups(row).filter((g) => !(opts.flag && DIRECT_FILESYSTEM_DENY_GROUPS.includes(g))),
  planMode: opts.planMode,
  subagentsExclusive: row.subagent !== null,
});

/** Every turn policy the registry can produce: each row × project flag × plan mode. */
const everyTurnPolicy = (): Array<{ label: string; policy: AgentToolPolicy }> =>
  Object.values(CONTEXT_TYPE_REGISTRY).flatMap((row) =>
    [true, false].flatMap((flag) =>
      [true, false].map((planMode) => ({
        label: `${row.value} flag=${flag} planMode=${planMode}`,
        policy: policyOf(row, { flag, planMode }),
      })),
    ),
  );

describe('agent-adapters — path-scope degradation signal (M05)', () => {
  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode] an adapter without a native sandbox (OpenCode) signals it through architectureCapabilities(arch).pathScope before the run, or through a { type: \'warning\' } event in the execute() stream', async () => {
    // Channel 1 — the static capability, read before the run.
    expect(architectureCapabilities('opencode').pathScope).toBe(false);
    expect(architectureCapabilities('opencode-openrouter').pathScope).toBe(false);
    expect(architectureCapabilities('claude-code').pathScope).toBe(true);
    // The runtime reads that capability before dispatch: a turn that requires the
    // hard sandbox (base on the deny-list, row keeping a built-in group) is refused
    // on opencode and allowed on claude-code; a turn exempt from it passes on both.
    const disallowedPaths = [process.cwd()];
    const required = hardSandboxRequired(CONTEXT_TYPE_REGISTRY.chat, disallowedPaths, process.cwd());
    expect(required).toBe(true);
    expect(sandboxRequiredRefusal('opencode', required)).toMatchObject({ code: 'SANDBOX_REQUIRED' });
    expect(sandboxRequiredRefusal('claude-code', required)).toBeNull();
    const exempt = hardSandboxRequired(CONTEXT_TYPE_REGISTRY.code_reader, disallowedPaths, process.cwd());
    expect(exempt).toBe(false);
    expect(sandboxRequiredRefusal('opencode', exempt)).toBeNull();

    // Channel 2 — a `warning` event in the execute() stream, before anything runs.
    const { adapter, it: stream } = iteratorOf(
      {
        prompt: 'hi',
        systemPrompt: '',
        model: 'openrouter/some-model',
        cwd: process.cwd(),
        disallowedPaths: [`${process.cwd()}/secret`],
        architectureConfig: { opencode_apiKey: 'test-key-not-used' },
      } as unknown as RuntimeExecuteParams,
      'opencode',
    );
    try {
      const first = await stream.next();
      expect(first.done).toBe(false);
      expect(first.value).toMatchObject({ type: 'warning' });
      expect(String((first.value as StreamEvent).message)).toMatch(/path sandbox/);
    } finally {
      // Stop before the adapter reaches its SDK import / server spawn.
      adapter.abort();
      await stream.return?.();
    }
  });
});

/**
 * 2.1.128 (M05 `tpyeltwu`, `xkyowcpq`) — the pre-dispatch enforceability probe
 * of a turn's group policy, against the real library.
 */
describe('unenforceableToolGroups — the probe of every removed group (M05)', () => {
  it('asks about (ALL_TOOL_GROUPS \\ keepToolGroups) ∪ the plan preset — the preset is never weakened by the keep-list', () => {
    const keepAll: AgentToolPolicy = { keepToolGroups: [...ALL_TOOL_GROUPS], planMode: false, subagentsExclusive: false };
    expect(toolGroupsRemovedBy(keepAll)).toEqual([]);

    const keepAllPlan: AgentToolPolicy = { ...keepAll, planMode: true };
    expect([...toolGroupsRemovedBy(keepAllPlan)].sort()).toEqual([...PLAN_MODE_DENY_GROUPS].sort());

    const keepNone: AgentToolPolicy = { keepToolGroups: [], planMode: false, subagentsExclusive: false };
    expect([...toolGroupsRemovedBy(keepNone)].sort()).toEqual([...ALL_TOOL_GROUPS].sort());
  });

  it('[ac:ac-sonda-egzekwowalnosci-przed-dispatche] refuses a policy whose unenforceable group only the row\'s keep-list withholds', () => {
    // `shell` has no primitive on codex (the library's own report).
    expect(probeToolGating('codex', ['shell'])).toEqual([expect.objectContaining({ group: 'shell', enforceable: false })]);

    // Neither plan mode nor the project setting removes `shell` here — only the
    // keep-list does, by leaving it out. The probe still reports it.
    const rowWithholdsShell: AgentToolPolicy = {
      keepToolGroups: ALL_TOOL_GROUPS.filter((g) => g !== 'shell'),
      planMode: false,
      subagentsExclusive: false,
    };
    expect(unenforceableToolGroups('codex', rowWithholdsShell)).toContain('shell');

    // The same architecture with `shell` kept: nothing removed, nothing to refuse.
    const keepAll: AgentToolPolicy = { keepToolGroups: [...ALL_TOOL_GROUPS], planMode: false, subagentsExclusive: false };
    expect(unenforceableToolGroups('codex', keepAll)).toEqual([]);
  });

  it('lets every registry turn policy start on claude-code — every removed and implied group is enforceable there', () => {
    for (const { label, policy } of everyTurnPolicy()) {
      expect(unenforceableToolGroups('claude-code', policy), label).toEqual([]);
    }
  });

  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-5] the tool-gating probe reports no delegation escape surface for any turn policy', () => {
    for (const { label, policy } of everyTurnPolicy()) {
      const removed: ToolGroup[] = toolGroupsRemovedBy(policy);
      const reports = probeToolGating('claude-code', removed, { subagentsExclusive: policy.subagentsExclusive });
      for (const report of reports.filter((r) => r.group === 'delegation')) {
        expect(report.escapeSurfaces, label).toEqual([]);
      }
    }
  });
});

/**
 * The library's delivery of an unenforceable group — background for the probe
 * above, which refuses the turn before the adapter is ever asked to run.
 */
describe('agent-adapters — unenforceable group delivery (library contract)', () => {
  it('the first next() of the adapter stream yields { type: \'error\', phase: \'init\' } carrying AdapterToolPolicyError', async () => {
    const { it: stream } = iteratorOf(codexDenyShell(), 'codex');
    const first = await stream.next();
    expect(first.done).toBe(false);
    const event = first.value as StreamEvent;
    expect(event).toMatchObject({ type: 'error', phase: 'init' });
    expect(event.error).toBeInstanceOf(AdapterToolPolicyError);
    expect((event.error as AdapterToolPolicyError).unenforceable).toEqual(['shell']);
  });

  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite-2] the adapter stream iterator does not throw on an unenforceable deny group', async () => {
    const { it: stream } = iteratorOf(codexDenyShell(), 'codex');
    // Every `next()` resolves — the refusal is delivered, not thrown.
    await expect(stream.next()).resolves.toMatchObject({ done: false, value: { type: 'error' } });
    await expect(stream.next()).resolves.toMatchObject({ done: true });

    // And a plain `for await` over a fresh run completes without an exception.
    const drain = async (): Promise<number> => {
      let n = 0;
      for await (const event of createAdapter('codex').execute(codexDenyShell())) {
        if (event) n += 1;
      }
      return n;
    };
    await expect(drain()).resolves.toBe(1);
  });
});
