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
 * - 2.2.41 (brief 9.2): the turn catalog matrix — removal, hiding by the soft
 *   file scope, restoration through `autoApproveTools` — for a non-empty and an
 *   empty path scope, read off the three-argument probe record and
 *   `buildClaudeCodeToolPolicy`;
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
import {
  buildClaudeCodeToolPolicy,
  CLAUDE_CODE_TASK_TRACKING_TOOLS,
  CLAUDE_CODE_TOOL_GROUPS,
} from '@inharness-ai/agent-adapters/claude-code';
import {
  DIRECT_FILESYSTEM_DENY_GROUPS,
  toolGroupsRemovedBy,
  unenforceableToolGroups,
  type AgentToolPolicy,
} from './agent-tool-posture.js';
import { CONTEXT_TYPE_REGISTRY, effectivePlanMode, rowKeptGroups, rowRestoredTools } from './context-types/registry.js';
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
  restoredTools: rowRestoredTools(row),
});

/**
 * 2.2.41 (M05 `ucq47pqq`): the turn's `autoApproveTools` as `agent-turn.ts`
 * composes it — the task-tracking core plus the row's restorations (the
 * `mcp__<server>` prefixes are MCP, outside the gating, and play no part in the
 * built-in catalog this file reads).
 */
const autoApproveToolsOf = (policy: AgentToolPolicy): string[] => [
  ...new Set<string>([...CLAUDE_CODE_TASK_TRACKING_TOOLS, ...policy.restoredTools]),
];

type ProbeOptions = NonNullable<Parameters<typeof probeToolGating>[2]>;
type PathField = NonNullable<ProbeOptions['pathFields']>[number];

/**
 * 2.2.41 (brief 9.2, M05 `lr7b5blv`, inharness `o6q60z0m`) — the two path
 * scopes every matrix case runs under:
 *
 *  - non-empty: soft, `disallowedPaths: [<cwd>/secret]` — the app's real case,
 *    its deny-list is never empty;
 *  - empty: both lists empty — the library's no-op, which covers
 *    `permissionMode` and group hiding too, so nothing is hidden.
 *
 * `pathFields` are the NAMES of the non-empty path lists, as the probe takes them.
 */
const PATH_SCOPES = [
  {
    name: 'non-empty',
    allowedPaths: [] as string[],
    disallowedPaths: [`${process.cwd()}/secret`],
    pathFields: ['disallowedPaths'] as PathField[],
  },
  {
    name: 'empty',
    allowedPaths: [] as string[],
    disallowedPaths: [] as string[],
    pathFields: [] as PathField[],
  },
] as const;
type PathScope = (typeof PATH_SCOPES)[number];
const NON_EMPTY_SCOPE: PathScope = PATH_SCOPES[0];

/** What the turn hands `unenforceableToolGroups` beside its policy, for one path scope. */
const turnFieldsOf = (policy: AgentToolPolicy, scope: PathScope) => ({
  allowedPaths: scope.allowedPaths,
  disallowedPaths: scope.disallowedPaths,
  autoApproveTools: autoApproveToolsOf(policy),
});

const membersOf = (group: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(CLAUDE_CODE_TOOL_GROUPS, group)
    ? CLAUDE_CODE_TOOL_GROUPS[group as ToolGroup]
    : [];

/**
 * Every path-list field name the probe can report as a hiding origin. Hiding is
 * detected against this FIXED set, not against the scope's own `pathFields`, so
 * that a library still hiding a group under an empty scope is caught, not
 * filtered out by the test itself.
 */
const PATH_FIELD_NAMES = new Set<string>(['allowedPaths', 'disallowedPaths']);

/**
 * The built-in catalog of ONE turn, read off the real library for a path scope:
 *
 *  - the three-argument probe record (`pathScope: 'soft'`, the scope's path
 *    fields, the turn's `autoApproveTools`, `subagentsExclusive`);
 *  - removal (`odebranie`, implied removals included): the allow-list
 *    `buildClaudeCodeToolPolicy` derives from the removed groups — the same
 *    function the adapter turns them into the SDK's `options.tools` with;
 *  - hiding (`ukrycie`): a group the probe reports with a path field among its
 *    `impliedBy` leaves the catalog, except the identifiers the report names
 *    in `restoredBy.tools` (`przywrócenie`; 0.21.0 records it as
 *    `{ field: 'autoApproveTools', tools: [...] }`).
 */
const turnCatalogOf = (policy: AgentToolPolicy, scope: PathScope) => {
  const removed = toolGroupsRemovedBy(policy);
  const reports = probeToolGating('claude-code', removed, {
    pathScope: 'soft',
    pathFields: [...scope.pathFields],
    autoApproveTools: autoApproveToolsOf(policy),
    subagentsExclusive: policy.subagentsExclusive,
  });
  const toolPolicy = buildClaudeCodeToolPolicy(removed);
  const afterRemoval = (toolPolicy?.allow ?? []).filter((t): t is string => typeof t === 'string');
  const hiddenReports = reports.filter((r) => (r.impliedBy ?? []).some((origin) => PATH_FIELD_NAMES.has(origin)));
  const hidden = new Set<string>(hiddenReports.flatMap((r) => [...membersOf(r.group)]));
  const restored = new Set<string>(hiddenReports.flatMap((r) => [...(r.restoredBy?.tools ?? [])]));
  const catalog = afterRemoval.filter((t) => !hidden.has(t) || restored.has(t));
  return { reports, catalog };
};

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
    // 2.1.167 (M05 `lr7b5blv`): the runtime refuses no turn on it — an adapter
    // without native support stays on the prompt block alone.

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
    const keepAll: AgentToolPolicy = { keepToolGroups: [...ALL_TOOL_GROUPS], planMode: false, subagentsExclusive: false, restoredTools: [] };
    expect(toolGroupsRemovedBy(keepAll)).toEqual([]);

    const keepAllPlan: AgentToolPolicy = { ...keepAll, planMode: true };
    expect([...toolGroupsRemovedBy(keepAllPlan)].sort()).toEqual([...PLAN_MODE_DENY_GROUPS].sort());

    const keepNone: AgentToolPolicy = { keepToolGroups: [], planMode: false, subagentsExclusive: false, restoredTools: [] };
    expect([...toolGroupsRemovedBy(keepNone)].sort()).toEqual([...ALL_TOOL_GROUPS].sort());
  });

  it('[ac:ac-sonda-egzekwowalnosci-przed-dispatche] refuses a policy whose unenforceable group only the row\'s keep-list withholds', () => {
    // `shell` has no primitive on codex (the library's own report).
    // (0.21.0 also reports `skills`, implied by `shell`.)
    expect(
      probeToolGating('codex', ['shell'], { pathScope: 'soft', pathFields: [], autoApproveTools: [] }),
    ).toContainEqual(expect.objectContaining({ group: 'shell', enforceable: false }));

    // Neither plan mode nor the project setting removes `shell` here — only the
    // keep-list does, by leaving it out. The probe still reports it.
    const rowWithholdsShell: AgentToolPolicy = {
      keepToolGroups: ALL_TOOL_GROUPS.filter((g) => g !== 'shell'),
      planMode: false,
      subagentsExclusive: false,
      restoredTools: [],
    };
    expect(unenforceableToolGroups('codex', rowWithholdsShell, turnFieldsOf(rowWithholdsShell, PATH_SCOPES[1]))).toContain('shell');

    // The same architecture with `shell` kept: nothing removed, nothing to refuse.
    const keepAll: AgentToolPolicy = { keepToolGroups: [...ALL_TOOL_GROUPS], planMode: false, subagentsExclusive: false, restoredTools: [] };
    expect(unenforceableToolGroups('codex', keepAll, turnFieldsOf(keepAll, PATH_SCOPES[1]))).toEqual([]);
  });

  it('lets every registry turn policy start on claude-code — every removed, implied and scope-hidden group is enforceable there', () => {
    for (const { label, policy } of everyTurnPolicy()) {
      // 2.2.41 (M05 `bm9htlri`): the probe always gets the scope and the turn's
      // autoApproveTools (task-tracking core + the row's restorations) — over the
      // empty scope and over the non-empty one, the app's real case.
      expect(unenforceableToolGroups('claude-code', policy, turnFieldsOf(policy, PATH_SCOPES[1])), label).toEqual([]);
      expect(
        unenforceableToolGroups('claude-code', policy, turnFieldsOf(policy, NON_EMPTY_SCOPE)),
        `${label} scoped`,
      ).toEqual([]);
    }
  });


  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-5] the tool-gating probe reports no delegation escape surface for any turn policy', () => {
    for (const { label, policy } of everyTurnPolicy()) {
      const removed: ToolGroup[] = toolGroupsRemovedBy(policy);
      // 0.21.0 attaches the "`delegation` kept" surface also to a REMOVED
      // `delegation` of a policy without `subagentsExclusive` (a row without a
      // subagent): the spawn tool is not in that turn's catalog at all, so the
      // surface the report names does not exist there. Pinned: such a policy
      // does remove `delegation`; every policy that keeps it runs exclusive and
      // carries no delegation escape surface.
      if (!policy.keepToolGroups.includes('delegation')) {
        expect(removed, label).toContain('delegation');
        continue;
      }
      expect(policy.subagentsExclusive, label).toBe(true);
      const reports = probeToolGating('claude-code', removed, {
        pathScope: 'soft',
        pathFields: [...NON_EMPTY_SCOPE.pathFields],
        autoApproveTools: autoApproveToolsOf(policy),
        subagentsExclusive: policy.subagentsExclusive,
      });
      for (const report of reports.filter((r) => r.group === 'delegation')) {
        expect(report.escapeSurfaces, label).toEqual([]);
      }
    }
  });
});

/**
 * 2.2.41 (brief 9.2; M05 `25mntsy2`, `tpyeltwu`, `ucq47pqq`, `qf9ef1jb`,
 * `yazwev1g`, `bm9htlri`, `lr7b5blv`; inharness `xkyowcpq`, `o6q60z0m`) — the
 * turn catalog matrix on the real 0.21.0 library, for a non-empty and an empty
 * path scope. No process is spawned: the catalog comes from the probe record
 * and `buildClaudeCodeToolPolicy`.
 */
describe('agent-adapters 0.21.0 — turn catalog matrix under both path scopes (2.2.41)', () => {
  const SHELL_MEMBERS = membersOf('shell');
  const { chat, patch, pages_reader: pagesReader } = CONTEXT_TYPE_REGISTRY;

  /** No refusal: the probe returns (does not throw), every reported group is enforceable, the host wrapper agrees. */
  const expectNoRefusal = (
    policy: AgentToolPolicy,
    scope: PathScope,
    reports: ReturnType<typeof probeToolGating>,
    label: string,
  ) => {
    expect(reports.filter((r) => !r.enforceable).map((r) => r.group), label).toEqual([]);
    expect(unenforceableToolGroups('claude-code', policy, turnFieldsOf(policy, scope)), label).toEqual([]);
  };

  it('the shell group holds Bash and at least one other member (e.g. Monitor) in the library catalog', () => {
    expect(SHELL_MEMBERS).toContain('Bash');
    expect(SHELL_MEMBERS.filter((t) => t !== 'Bash').length).toBeGreaterThan(0);
    expect(chat.posture.kind).not.toBe('pinned');
    expect(rowRestoredTools(chat)).toEqual(['Bash']);
  });

  for (const scope of PATH_SCOPES) {
    describe(`${scope.name} path scope`, () => {
      it('chat, file access unlocked, plan off: Bash present, Skill absent, no refusal', () => {
        const policy = policyOf(chat, { flag: false, planMode: false });
        expect(autoApproveToolsOf(policy)).toContain('Bash');
        const { reports, catalog } = turnCatalogOf(policy, scope);
        expect(catalog).toContain('Bash');
        expect(catalog).not.toContain('Skill');
        expectNoRefusal(policy, scope, reports, scope.name);
        if (scope.name === 'non-empty') {
          // The scope hides `shell`; the row's restoration brings back Bash — and only Bash.
          const shellReport = reports.find((r) => r.group === 'shell');
          expect(shellReport?.impliedBy).toContain('disallowedPaths');
          expect(shellReport?.restoredBy).toEqual({ field: 'autoApproveTools', tools: ['Bash'] });
          for (const t of SHELL_MEMBERS.filter((m) => m !== 'Bash')) expect(catalog, t).not.toContain(t);
        } else {
          // Empty scope (inharness `o6q60z0m`): the library is a no-op — no group is
          // hidden by a path field, so the kept `shell` keeps ALL its members
          // (Monitor included) and a restoration has nothing to undo (`restoredBy`
          // is not asserted). This is why "no other shell member" is asserted only
          // in the non-empty scope (brief 9.2, "Expected, empty scope" column).
          expect(
            reports.filter((r) => (r.impliedBy ?? []).some((o) => PATH_FIELD_NAMES.has(o))).map((r) => r.group),
          ).toEqual([]);
          expect(catalog).toEqual(expect.arrayContaining([...SHELL_MEMBERS]));
        }
      });

      it('chat, unlocked, plan on, autoApproveTools containing Bash: Bash absent, no refusal (the plan preset removes shell)', () => {
        const policy = policyOf(chat, { flag: false, planMode: true });
        expect(autoApproveToolsOf(policy)).toContain('Bash');
        const { reports, catalog } = turnCatalogOf(policy, scope);
        expect(catalog).not.toContain('Bash');
        expect(catalog).not.toContain('Skill');
        expectNoRefusal(policy, scope, reports, scope.name);
      });

      it('chat, file access blocked (agent.disableDirectFilesystemAccess on), plan off: Bash absent, no refusal', () => {
        const policy = policyOf(chat, { flag: true, planMode: false });
        expect(autoApproveToolsOf(policy)).toContain('Bash');
        const { reports, catalog } = turnCatalogOf(policy, scope);
        expect(catalog).not.toContain('Bash');
        expectNoRefusal(policy, scope, reports, scope.name);
      });

      it('patch, unlocked, plan off: Bash absent, no refusal', () => {
        const policy = policyOf(patch, { flag: false, planMode: false });
        const { reports, catalog } = turnCatalogOf(policy, scope);
        expect(catalog).not.toContain('Bash');
        expectNoRefusal(policy, scope, reports, scope.name);
      });

      it('pages_reader in its pinned plan posture: Bash absent, no refusal', () => {
        expect(pagesReader.posture.kind).toBe('pinned');
        for (const flag of [false, true]) {
          const policy = policyOf(pagesReader, { flag, planMode: effectivePlanMode(pagesReader, false) });
          expect(policy.planMode).toBe(true);
          const { reports, catalog } = turnCatalogOf(policy, scope);
          expect(catalog, `flag=${flag}`).not.toContain('Bash');
          expectNoRefusal(policy, scope, reports, `${scope.name} flag=${flag}`);
        }
      });
    });
  }
});

/**
 * 2.2.41 (brief 9.3; M05 `bm9htlri`, inharness `xkyowcpq`, `o6q60z0m`) — the NEW
 * 0.21.0 refusal, provoked on the real library and its text recorded: a
 * `claude-code` turn under a soft, non-empty file scope that KEEPS `shell`
 * (the `chat` row) but does not restore anything through `autoApproveTools`.
 * The host probe cannot see it (it is asked about removed groups only), so the
 * adapter delivers it as an `error` event, and `agent-turn.ts` maps it to
 * `TOOL_POLICY_REFUSED` with `… ${err.unenforceable.join(', ') || 'unknown group'}`.
 *
 * `RECORDED_TOOL_POLICY_REFUSAL_*` pin what 0.21.0 actually produces; the route
 * test (`agent-turn.test.ts`, POST /api/chat) and the hook test
 * (`useChat.turn-state.test.ts`) feed the same text, copied verbatim (a test
 * file is not imported by another one).
 */
const RECORDED_TOOL_POLICY_REFUSAL_UNENFORCEABLE: readonly string[] = [];
const RECORDED_TOOL_POLICY_REFUSAL_MESSAGE = 'tool policy not enforceable on this architecture: unknown group';

describe('agent-adapters 0.21.0 — a kept, scope-hidden group without restoration is refused (brief 9.3)', () => {
  it('delivers AdapterToolPolicyError on the first next(); its unenforceable list and the TOOL_POLICY_REFUSED text are pinned', async () => {
    const { chat } = CONTEXT_TYPE_REGISTRY;
    const keepToolGroups = rowKeptGroups(chat);
    expect(keepToolGroups).toContain('shell');
    const adapter = createAdapter('claude-code');
    const stream = adapter
      .execute({
        prompt: 'hi',
        systemPrompt: '',
        model: 'opus-5.5',
        cwd: process.cwd(),
        allowedPaths: [],
        disallowedPaths: [`${process.cwd()}/secret`],
        keepToolGroups,
        planMode: false,
        // Off, and no `subagents` passed: `subagentsExclusive: true` without
        // definitions is a refusal of its own (0.21.0), which would blur the one
        // recorded here.
        subagentsExclusive: false,
        // The task-tracking core only — no restoration of the hidden `shell`.
        autoApproveTools: [...CLAUDE_CODE_TASK_TRACKING_TOOLS],
      } as unknown as RuntimeExecuteParams)
      [Symbol.asyncIterator]() as AsyncIterator<StreamEvent>;
    let first: IteratorResult<StreamEvent>;
    try {
      first = await stream.next();
    } finally {
      adapter.abort();
      await stream.return?.();
    }
    expect(first.done).toBe(false);
    const event = first.value;
    expect(event).toMatchObject({ type: 'error' });
    expect(event.error).toBeInstanceOf(AdapterToolPolicyError);
    const err = event.error as AdapterToolPolicyError;
    expect([...err.unenforceable]).toEqual([...RECORDED_TOOL_POLICY_REFUSAL_UNENFORCEABLE]);
    // The text `agent-turn.ts` builds from it (not reworded here, no label added).
    const message = `tool policy not enforceable on this architecture: ${err.unenforceable.join(', ') || 'unknown group'}`;
    expect(message).toBe(RECORDED_TOOL_POLICY_REFUSAL_MESSAGE);
    // Finding (brief 9.3): 0.21.0 names the refused group only in its own
    // `message`, never in `unenforceable` (nor in `unknownGroups`), so the user
    // sees `unknown group`. Recorded, not worked around here.
    expect([...err.unknownGroups]).toEqual([]);
    expect(err.message).toContain('cannot keep `shell`');
    expect(err.message).toContain('`autoApproveTools` restores no identifier of it');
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
