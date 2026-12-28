import { describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { turnToolCell, type ToolCell } from '../operations/profile-gate.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildDispatchToolsServer,
  DISPATCH_TOOLS,
  DISPATCH_TOOLS_SERVER,
  INVALID_ARGS,
  runWorkflowRequest,
  type DispatchToolsContext,
} from './dispatch-tools.js';
import type { DispatchTarget } from '../workspace/project-addressing.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { AgentWorkflowStartRequest, WorkflowRunsAgentChannel } from '../workflows/run-agent-channel.js';
import type { Dispatcher } from '../services/dispatch-delivery.js';
import { DomainError } from '../services/tags.js';
import { WORKFLOW_RUN_NOT_DISPATCHED } from '../workflows/run-dispatch.js';
import type { WorkflowRunOverviewResponse } from '../../shared/workflow-runs.js';
import { CONTEXT_TYPE_REGISTRY, buildSystemPrompt, type SystemPromptInput } from '../services/chat-context.js';
import { turnOperationPresent } from '../services/turn-mcp-servers.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { WORKFLOW_DISPATCH_BLOCK } from '../services/system-prompt/blocks/m66-workflow-dispatch.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { CATALOG } from '../operations/catalog.js';
import { resolveHostToolRecord } from '../operations/host-tool-record.js';
import { resolveProjectType } from '../project-types/resolve.js';
import { REMOTE_RUNS_BLOCK } from '../services/system-prompt/blocks/m55-runs.js';
import { createCrossProjectReader } from '../workspace/project-addressing.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import type { RowCells } from '../services/context-types/row.js';
import type { AccessConfig } from '../config.js';
import { toolPresent, type AccessSource } from '../access/evaluate.js';
import { turnCellFilter, type ConcreteCell, type TurnModifierFacts } from '../access/turn-modifiers.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { cellModeOf } from '../../shared/project-types.js';
import { rowCells } from '../services/context-types/row.js';

/**
 * 2.1.193 — M66 `dispatch-tools` (`vk0kul02`, `8icfbtzp`, `drq85i8v`;
 * mcp-tools `dispatch-tools-run-workflow`, `dispatch-tools-stop-workflow`,
 * `dispatch-tools-get-run-overview`).
 */

interface FakeRuns extends WorkflowRunsAgentChannel {
  starts: Array<{ request: AgentWorkflowStartRequest; dispatcher: Dispatcher }>;
  stops: Array<{ runId: string; turnProjectId: string }>;
  overviews: Array<{ runId: string; turnProjectId: string }>;
}

function fakeRuns(projectId: string, refuse?: string): FakeRuns {
  const starts: FakeRuns['starts'] = [];
  const stops: FakeRuns['stops'] = [];
  const overviews: FakeRuns['overviews'] = [];
  const maybeRefuse = (runId: string) => {
    if (refuse) throw new DomainError(refuse, `Workflow run ${runId} refused.`);
  };
  return {
    projectId,
    starts,
    stops,
    overviews,
    async start(request, dispatcher) {
      if (request.kind === 'resume') maybeRefuse(request.id);
      starts.push({ request, dispatcher });
      return { id: request.kind === 'resume' ? request.id : 'run-new', threadId: 'wf-thread' };
    },
    async stop(runId, turnProjectId) {
      maybeRefuse(runId);
      stops.push({ runId, turnProjectId });
      return { id: runId, state: 'interrupted' };
    },
    async overview(runId, _opts, turnProjectId) {
      maybeRefuse(runId);
      overviews.push({ runId, turnProjectId });
      return { id: runId, state: 'waiting' } as unknown as WorkflowRunOverviewResponse;
    },
    async readUpdate() {
      return { kind: 'gone' };
    },
  };
}

function context(own: FakeRuns | null, foreign: Record<string, FakeRuns> = {}): DispatchToolsContext {
  return {
    projectId: 'spec',
    threadId: 'thread-1',
    ownRuns: own,
    dispatchIn: async <T>(project: string | undefined, call: (target: DispatchTarget) => Promise<T>) => {
      if (project === undefined || project === 'spec') return call({ foreign: false, projectId: 'spec' });
      const runs = foreign[project];
      const ctx = { workflowRunsAgentChannel: runs ?? null } as unknown as ProjectContext;
      return call({ foreign: true, projectId: project, context: ctx, signal: new AbortController().signal });
    },
  };
}

async function connect(ctx: DispatchToolsContext): Promise<Client> {
  const { server } = buildDispatchToolsServer(ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
}

describe('M66 dispatch-tools — run_workflow arguments', () => {
  it('[entity:dispatch-tools-run-workflow] draft and releaseSha are refused, never stripped', () => {
    for (const args of [{ workflowProject: 'wf', input: { path: 'a.md' }, draft: true }, { runId: 'r1', releaseSha: 'abc' }]) {
      expect(() => runWorkflowRequest(args)).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
    }
  });

  it('[entity:dispatch-tools-run-workflow] runId excludes workflowProject, input, settings and new; answer goes only with runId', () => {
    for (const k of ['workflowProject', 'input', 'settings', 'new']) {
      expect(() => runWorkflowRequest({ runId: 'r1', [k]: k === 'new' ? true : k === 'workflowProject' ? 'wf' : {} }), k).toThrow(
        expect.objectContaining({ code: INVALID_ARGS }),
      );
    }
    expect(() => runWorkflowRequest({ workflowProject: 'wf', input: { path: 'a.md' }, answer: 'yes' })).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
    expect(() => runWorkflowRequest({ runId: 'r1', answer: '  ' })).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
    expect(() => runWorkflowRequest({})).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
    expect(() => runWorkflowRequest({ workflowProject: 'wf', input: {} })).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
    expect(() => runWorkflowRequest({ workflowProject: 'wf', input: { path: 'a.md' }, settings: [] })).toThrow(expect.objectContaining({ code: INVALID_ARGS }));
  });

  it('[entity:dispatch-tools-run-workflow] a valid start and a valid answer', () => {
    expect(runWorkflowRequest({ workflowProject: 'wf', input: { kind: 'plans', path: 'a.md' }, settings: { k: 1 }, new: true })).toEqual({
      kind: 'new',
      workflowProject: 'wf',
      input: { kind: 'plans', projectId: '', path: 'a.md' },
      settings: { k: 1 },
      forceNew: true,
    });
    expect(runWorkflowRequest({ runId: 'r1', answer: 'yes' })).toEqual({ kind: 'resume', id: 'r1', answer: 'yes' });
    expect(runWorkflowRequest({ runId: 'r1' })).toEqual({ kind: 'resume', id: 'r1' });
  });
});

describe('M66 dispatch-tools — presence by cells (2.2.8)', () => {
  it('[section:8icfbtzp] [section:7bo43wak] [section:v11xnvt3] no row has `remote-runs:dispatch` and no row has `workflow-runs:dispatch` in `self`: run_workflow and stop_workflow come only through `others`, so level 1 decides — none in a type whose mode is `none`, in chat of an Agent project yes; run_remote and cancel_run in no turn', () => {
    registerCoreOperations();
    for (const slug of ['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']) {
      const { capabilities } = resolveProjectType({ fileType: slug });
      expect(capabilities.has('workflow-runs'), slug).toBe(true);
      expect(capabilities.has('remote-runs'), slug).toBe(true);
      const others = hostProjectTypeRegistry().get(slug)!.capabilities.others;
      const runsToward = cellModeOf(others, 'workflow-runs', 'dispatch') !== 'none';
      expect(runsToward, slug).toBe(slug === 'agent');
      for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
        const turn = { parentThreadId: null, delegatedBy: null, capabilities, others, projectId: `${slug}-1` };
        for (const op of ['run_remote', 'cancel_run']) {
          expect(turnOperationPresent(row, turn, op), `${slug} / ${row.value} / ${op}`).toBe(false);
        }
        const expected = runsToward && (row.cells.others as readonly string[]).includes('workflow-runs:dispatch');
        for (const op of ['run_workflow', 'stop_workflow']) {
          expect(turnOperationPresent(row, turn, op), `${slug} / ${row.value} / ${op}`).toBe(expected);
        }
      }
    }
    // The one row with the cell toward others is chat; in an Agent project its turn has the tools.
    const agent = resolveProjectType({ fileType: 'agent' }).capabilities;
    const agentOthers = hostProjectTypeRegistry().get('agent')!.capabilities.others;
    expect(
      turnOperationPresent(CONTEXT_TYPE_REGISTRY.chat, { parentThreadId: null, capabilities: agent, others: agentOthers, projectId: 'a' }, 'run_workflow'),
    ).toBe(true);
  });

  it('[section:qys4shys] without the servers mounted <remote_runs> and <workflow_dispatch> are not rendered', () => {
    const without = new Set<string>();
    const prompt = buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'My Spec',
      cwd: '/tmp/my-spec',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'chat',
      runnerHostCount: 1,
      mcpInventory: [...without].map((name) => ({ name, tools: [] })),
    });
    expect(prompt).not.toContain(REMOTE_RUNS_BLOCK);
    expect(prompt).not.toContain(WORKFLOW_DISPATCH_BLOCK);
  });

  it('[section:vk0kul02] the server lists its three tools', async () => {
    expect(DISPATCH_TOOLS_SERVER).toBe('dispatch-tools');
    const client = await connect(context(fakeRuns('spec')));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...DISPATCH_TOOLS].sort());
  });
});

describe('M66 dispatch-tools — the prompt (<workflow_dispatch>, <tooling>, plan mode)', () => {
  const SERVER = buildDispatchToolsServer(context(fakeRuns('spec')));
  // 2.2.8 (M66 `k9z3melm`): the inventory carries each tool's cell as the turn's
  // cell filter computes it (`turnToolCell`) — the block reads the cell from there.
  const inventory: NonNullable<SystemPromptInput['mcpInventory']> = [
    {
      name: DISPATCH_TOOLS_SERVER,
      tools: SERVER.tools.map((t) => t.name),
      toolCells: Object.fromEntries(
        SERVER.tools.flatMap((t) => {
          const cell = turnToolCell(t, { server: DISPATCH_TOOLS_SERVER });
          return cell ? [[t.name, cell] as const] : [];
        }),
      ) as Record<string, ToolCell>,
    },
  ];

  function prompt(mcpInventory: NonNullable<SystemPromptInput['mcpInventory']>, planMode = false): string {
    return buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'My Spec',
      cwd: '/tmp/my-spec',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'chat',
      planMode,
      mcpInventory,
    });
  }

  it('[section:k9z3melm] the <workflow_dispatch> block is emitted verbatim when the turn has `workflow-runs:dispatch`, and never without it', () => {
    expect(inventory[0]!.toolCells?.run_workflow).toEqual({ przedmiot: 'workflow-runs', dzialanie: 'dispatch' });
    expect(prompt(inventory)).toContain(WORKFLOW_DISPATCH_BLOCK);
    expect(prompt([])).not.toContain('<workflow_dispatch>');
  });

  it('[section:k9z3melm] the condition is the cell, not the server name: dispatch-tools mounted with only get_run_overview, or without cells, gives no block', () => {
    const overviewOnly = [{ name: DISPATCH_TOOLS_SERVER, tools: ['get_run_overview'], toolCells: { get_run_overview: inventory[0]!.toolCells!.get_run_overview! } }];
    expect(prompt(overviewOnly)).not.toContain('<workflow_dispatch>');
    expect(prompt([{ name: DISPATCH_TOOLS_SERVER, tools: SERVER.tools.map((t) => t.name) }])).not.toContain('<workflow_dispatch>');
  });

  it('[section:k9z3melm] the block does not depend on the runner-host registry', () => {
    const noHosts = buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'My Spec',
      cwd: '/tmp/my-spec',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'chat',
      runnerHostCount: 0,
      mcpInventory: inventory,
    });
    expect(noHosts).toContain(WORKFLOW_DISPATCH_BLOCK);
  });

  it('[entity:szablon-tooling-dispatch-tools] the <tooling> line names the server and its three tools in order', () => {
    expect(prompt(inventory)).toContain('  <mcp name="dispatch-tools">run_workflow, stop_workflow, get_run_overview</mcp>');
  });

  /*
   * 2.2.8 (M48 `n7gxj8yo`, brief §9): the plan-mode block lists no "Do not
   * call" tools — the turn's cell filter already narrowed the MCP tools. The
   * dispatch tools' records cite no `plan-mode-delegation`, so none of them is
   * on the "Call only with planMode: true" line either.
   */
  it('[section:cza7dl76] in plan mode no dispatch tool is named by <claude4spec_plan_mode>: no "Do not call" line, and none cites plan-mode-delegation', () => {
    const record = resolveHostToolRecord('run_workflow', { server: DISPATCH_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('run_workflow');
    expect(operationClassOf(record)).toBe('runs');
    expect(CATALOG.require('run_workflow').renderings?.internal).toContain('dispatch-tools.run_workflow');
    expect(record?.rules?.some((r) => r.id === 'plan-mode-delegation') ?? false).toBe(false);
    const text = prompt(inventory, true);
    expect(text).toContain('<claude4spec_plan_mode>');
    expect(text).not.toContain('Do not call');
    expect(text).toContain('  - Call only with planMode: true: (none mounted this turn).');
  });
});

describe('M66 dispatch-tools — calls', () => {
  it('[ac:ac-zlecenie-przebiegu-kanalem-agenta-zap] run_workflow starts a run with the turn thread as its dispatcher and returns project, runId, threadId', async () => {
    const own = fakeRuns('spec');
    const client = await connect(context(own));
    const res = await call(client, 'run_workflow', { workflowProject: 'wf', input: { path: 'a.md' } });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ project: 'spec', runId: 'run-new', threadId: 'wf-thread' });
    expect(own.starts[0]!.dispatcher).toEqual({ project: 'spec', threadId: 'thread-1' });
    // The input artifact's project defaults to the run's project.
    expect(own.starts[0]!.request).toMatchObject({ kind: 'new', input: { projectId: 'spec', path: 'a.md' } });
  });

  it('[ac:ac-zlecenie-przebiegu-kanalem-agenta-zap] run_workflow in another project runs there and names it in the answer', async () => {
    const code = fakeRuns('code');
    const client = await connect(context(fakeRuns('spec'), { code }));
    const res = await call(client, 'run_workflow', { project: 'code', workflowProject: 'wf', input: { path: 'a.md' } });
    expect(res.body).toMatchObject({ project: 'code', runId: 'run-new' });
    expect(code.starts[0]!.request).toMatchObject({ input: { projectId: 'code' } });
    expect(code.starts[0]!.dispatcher).toEqual({ project: 'spec', threadId: 'thread-1' });
  });

  it('[ac:ac-odpowiedz-na-waiting-dana-narzedziem] run_workflow with runId and answer resumes the run with the answer', async () => {
    const own = fakeRuns('spec');
    const client = await connect(context(own));
    const res = await call(client, 'run_workflow', { runId: 'r1', answer: 'go on' });
    expect(res.body).toEqual({ project: 'spec', runId: 'r1', threadId: 'wf-thread' });
    expect(own.starts[0]!.request).toEqual({ kind: 'resume', id: 'r1', answer: 'go on' });
  });

  it('[ac:ac-wznowienie-narzedziem-run-workflow-se] a refusal of the run project (WORKFLOW_RUN_NOT_DISPATCHED) comes back under its own code', async () => {
    const client = await connect(context(fakeRuns('spec'), { code: fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED) }));
    for (const [name, args] of [
      ['run_workflow', { project: 'code', runId: 'r1', answer: 'x' }],
      ['stop_workflow', { project: 'code', runId: 'r1' }],
      ['get_run_overview', { project: 'code', runId: 'r1' }],
    ] as const) {
      const res = await call(client, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe(WORKFLOW_RUN_NOT_DISPATCHED);
    }
  });

  it('[entity:dispatch-tools-run-workflow] draft is refused by the tool with INVALID_ARGS before any start', async () => {
    const own = fakeRuns('spec');
    const client = await connect(context(own));
    const res = await call(client, 'run_workflow', { workflowProject: 'wf', input: { path: 'a.md' }, draft: true });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe(INVALID_ARGS);
    expect(own.starts).toEqual([]);
  });

  it('[entity:dispatch-tools-stop-workflow] stop_workflow returns project, runId and state, with the turn project as the asker', async () => {
    const own = fakeRuns('spec');
    const client = await connect(context(own));
    const res = await call(client, 'stop_workflow', { runId: 'r1' });
    expect(res.body).toEqual({ project: 'spec', runId: 'r1', state: 'interrupted' });
    expect(own.stops).toEqual([{ runId: 'r1', turnProjectId: 'spec' }]);
  });

  it('[ac:ac-get-run-overview-z-dispatch-tools-dla] get_run_overview carries project in the envelope', async () => {
    const code = fakeRuns('code');
    const client = await connect(context(fakeRuns('spec'), { code }));
    const res = await call(client, 'get_run_overview', { project: 'code', runId: 'r1', stat: true });
    expect(res.body).toMatchObject({ project: 'code', id: 'r1', state: 'waiting' });
    expect(code.overviews).toEqual([{ runId: 'r1', turnProjectId: 'spec' }]);
  });

  /*
   * 2.2.18 (M44 `sf7rtxwi`): run_workflow has no plan-mode step of its own —
   * the plan-mode turn modifier takes the tool off such a turn (see the
   * presence tests below), so the tool never answers PLAN_MODE_DELEGATION_DENIED.
   */
  it('[section:sf7rtxwi] [entity:dispatch-tools-run-workflow] the tool has no plan-mode refusal: a start, a resume and an answer go through the usual steps whatever the turn\'s plan mode', async () => {
    const own = fakeRuns('spec');
    const client = await connect({ ...context(own), turnPlanMode: true });
    for (const args of [{ workflowProject: 'wf', input: { path: 'a.md' } }, { runId: 'r1' }, { runId: 'r1', answer: 'go on' }]) {
      const res = await call(client, 'run_workflow', args);
      expect(res.isError, JSON.stringify(args)).toBe(false);
      expect(res.body.code, JSON.stringify(args)).toBeUndefined();
    }
    expect(own.starts).toHaveLength(3);
    // A malformed call is refused by its own code, not by a plan-mode one.
    const bad = await call(client, 'run_workflow', { workflowProject: 'wf', input: { path: 'a.md' }, draft: true });
    expect(bad.body.code).toBe(INVALID_ARGS);
  });

  it('[section:vk0kul02] [entity:dispatch-tools-run-workflow] a plan-mode turn leaves stop_workflow and get_run_overview as they are; outside plan mode run_workflow starts', async () => {
    const own = fakeRuns('spec');
    const client = await connect({ ...context(own), turnPlanMode: true });
    expect((await call(client, 'stop_workflow', { runId: 'r1' })).body).toEqual({ project: 'spec', runId: 'r1', state: 'interrupted' });
    expect((await call(client, 'get_run_overview', { runId: 'r1' })).body).toMatchObject({ project: 'spec', id: 'r1' });
    const free = fakeRuns('spec');
    const outside = await connect({ ...context(free), turnPlanMode: false });
    expect((await call(outside, 'run_workflow', { runId: 'r1' })).isError).toBe(false);
    expect(free.starts).toHaveLength(1);
  });

  it('[entity:dispatch-tools-run-workflow] a project without workflow runs is refused', async () => {
    const client = await connect(context(null));
    const res = await call(client, 'stop_workflow', { runId: 'r1' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('WORKFLOW_NOT_FOUND');
  });
});

/**
 * 2.2.8 (brief §10.2; M66 `8icfbtzp`, `drq85i8v`, `35o2s4hr`; M77 `n9aokqj2`,
 * `3wkpfj2n`) — the call checks of the dispatch tools through the access
 * evaluation: `workflowProject` → `workflow:dispatch` toward the Workflow
 * project, a foreign `project` → `workflow-runs:dispatch` (start, resume,
 * stop) or, since 2.2.30 (M66 `7w38upm7`), `workflow-run-states:read` (a read
 * of a foreign run's overview; `open` in every type, so only a relation `deny`
 * turns it off toward a target). The refusal is
 * ACCESS_DENIED, before the admissibility step of the target project (the
 * project addressing) and before the dispatcher check. The turn's row is a
 * test row carrying the cells.
 */
describe('M66 dispatch-tools — call checks (ACCESS_DENIED before admissibility and the dispatcher check)', () => {
  const ROW: RowCells = {
    self: ['*:read', 'workflow-runs:dispatch'],
    others: ['workflow:dispatch', 'workflow-runs:dispatch', 'workflow-run-states:read'],
    except: [],
  };

  /** The turn's call check, as the turn handler binds it, over the project's relation `access`. */
  function admitCallOf(access: AccessConfig): NonNullable<DispatchToolsContext['admitCall']> {
    const reader = createCrossProjectReader({
      currentProjectId: 'spec',
      currentCapabilities: projectCapabilitySet(['pages', 'entities', 'plans', 'patches']),
      currentOthers: { 'workflow:dispatch': 'pick', 'workflow-runs:dispatch': 'pick', 'workflow-run-states:read': 'open' },
      readAccess: () => access,
      workspaceProjects: () => [],
      capabilitiesOfCopy: () => null,
    });
    return (operation, args) => reader.admitOperationCall(operation, args, { row: ROW, modifiers: null });
  }

  /** A checked server whose project addressing (the admissibility step) is recorded. */
  function checked(access: AccessConfig, code: FakeRuns = fakeRuns('code')) {
    const own = fakeRuns('spec');
    const addressed: Array<string | undefined> = [];
    const base = context(own, { code });
    const ctx: DispatchToolsContext = {
      ...base,
      admitCall: admitCallOf(access),
      dispatchIn: (project, fn) => {
        addressed.push(project);
        return base.dispatchIn(project, fn);
      },
    };
    return { ctx, own, code, addressed };
  }

  it('[section:8icfbtzp] [section:35o2s4hr] [section:3wkpfj2n] a `workflowProject` the relation does not connect is ACCESS_DENIED (workflow:dispatch) — before the project addressing and any start', async () => {
    const fx = checked({});
    const client = await connect(fx.ctx);
    const res = await call(client, 'run_workflow', { workflowProject: 'wf', input: { path: 'a.md' } });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'workflow:dispatch', target: 'wf' });
    expect(fx.addressed).toEqual([]);
    expect(fx.own.starts).toEqual([]);
  });

  it('[section:8icfbtzp] [section:drq85i8v] a foreign `project` the relation does not connect is ACCESS_DENIED (workflow-runs:dispatch) for a start, a resume and a stop — before admissibility and the dispatcher check', async () => {
    const fx = checked({ wf: { allow: ['workflow:dispatch'] } }, fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED));
    const client = await connect(fx.ctx);
    for (const [name, args] of [
      ['run_workflow', { project: 'code', workflowProject: 'wf', input: { path: 'a.md' } }],
      ['run_workflow', { project: 'code', runId: 'r1', answer: 'x' }],
      ['stop_workflow', { project: 'code', runId: 'r1' }],
    ] as const) {
      const res = await call(client, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 2, cell: 'workflow-runs:dispatch', target: 'code' });
    }
    expect(fx.addressed).toEqual([]);
    expect(fx.code.starts).toEqual([]);
    expect(fx.code.stops).toEqual([]);
  });

  it('[ac:ac-get-run-overview-z-dispatch-tools-wob] [section:drq85i8v] [section:7w38upm7] [section:3wkpfj2n] a relation entry of the turn project with `workflow-run-states:read` in `deny` makes get_run_overview against that project ACCESS_DENIED naming workflow-run-states:read, not workflow-runs:read — before admissibility and the dispatcher check', async () => {
    const fx = checked(
      { code: { allow: ['workflow-runs:dispatch'], deny: ['workflow-run-states:read'] } },
      fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED),
    );
    const client = await connect(fx.ctx);
    const res = await call(client, 'get_run_overview', { project: 'code', runId: 'r1' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'workflow-run-states:read', target: 'code' });
    expect((res.body.details as Record<string, unknown>).cell).not.toBe('workflow-runs:read');
    expect(fx.addressed).toEqual([]);
    expect(fx.code.overviews).toEqual([]);
  });

  it('[section:7w38upm7] [section:drq85i8v] `workflow-run-states:read` is open: a foreign project without a relation entry passes the cell and reaches the admissibility step and the dispatcher check', async () => {
    const fx = checked({}, fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED));
    const client = await connect(fx.ctx);
    const res = await call(client, 'get_run_overview', { project: 'code', runId: 'r1' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe(WORKFLOW_RUN_NOT_DISPATCHED);
    expect(fx.addressed).toEqual(['code']);
  });

  it('[section:7w38upm7] get_run_overview reads `workflow-run-states`; get_run_diff and get_run_input stay on `workflow-runs:read`', () => {
    expect(OPERATION_CELLS.get_run_overview).toEqual({
      przedmiot: 'workflow-run-states',
      dzialanie: 'read',
      cele: [{ parametr: 'project', przedmiot: 'workflow-run-states', dzialanie: 'read' }],
      towarzyszy: 'run_workflow',
    });
    for (const op of ['get_run_diff', 'get_run_input']) {
      expect(OPERATION_CELLS[op], op).toMatchObject({ przedmiot: 'workflow-runs', dzialanie: 'read' });
    }
  });

  it('[section:drq85i8v] with the cells passing, WORKFLOW_RUN_NOT_DISPATCHED is unchanged: a run not dispatched from here is refused by the run project under its own code', async () => {
    const access: AccessConfig = { code: { allow: ['workflow-runs:dispatch'] } };
    const fx = checked(access, fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED));
    const client = await connect(fx.ctx);
    for (const [name, args] of [
      ['run_workflow', { project: 'code', runId: 'r1', answer: 'x' }],
      ['stop_workflow', { project: 'code', runId: 'r1' }],
      ['get_run_overview', { project: 'code', runId: 'r1' }],
    ] as const) {
      const res = await call(client, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe(WORKFLOW_RUN_NOT_DISPATCHED);
    }
    expect(fx.addressed).toEqual(['code', 'code', 'code']);
  });

  it('[section:8icfbtzp] a connected Workflow project and a foreign run project pass: the run starts there', async () => {
    const fx = checked({ wf: { allow: ['workflow:dispatch'] }, code: { allow: ['workflow-runs:dispatch'] } });
    const client = await connect(fx.ctx);
    const res = await call(client, 'run_workflow', { project: 'code', workflowProject: 'wf', input: { path: 'a.md' } });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ project: 'code', runId: 'run-new' });
    expect(fx.code.starts).toHaveLength(1);
  });

  it('[section:drq85i8v] a read of a run of the turn\'s own project names no target and needs no relation', async () => {
    const fx = checked({});
    const client = await connect(fx.ctx);
    const res = await call(client, 'get_run_overview', { runId: 'r1' });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ project: 'spec', id: 'r1' });
  });
});

/**
 * 2.2.8 (M66 `8icfbtzp`, `vk0kul02`; M77 `n9aokqj2`; M44 `sf7rtxwi`) — presence:
 * `run_workflow` and `stop_workflow` take `workflow-runs:dispatch`, which the
 * plan-mode, workflow sub-thread and delegated-thread modifiers subtract;
 * `get_run_overview` is the companion of `run_workflow` and stays in plan mode
 * where the row passes `workflow-run-states:read` (2.2.30, M66 `7w38upm7`).
 */
describe('M66 dispatch-tools — presence with a row carrying `workflow-runs:dispatch`', () => {
  const NO_MODIFIERS: TurnModifierFacts = {
    effectivePlanMode: false,
    consultationTurn: false,
    workflowSubThread: false,
    workflowSubThreadNoTransagent: false,
    delegatedThread: false,
  };
  const lookup = (name: string): ConcreteCell | undefined => OPERATION_CELLS[name];
  const filter = (facts: Partial<TurnModifierFacts> = {}) => turnCellFilter({ ...NO_MODIFIERS, ...facts }, lookup);
  const SOURCE: AccessSource = {
    id: 'spec',
    capabilities: new Set(['pages', 'workflow-runs', 'workflow-run-states', 'workflow', 'projects', 'host']),
    others: {},
  };
  const WITH_DISPATCH: RowCells = { self: ['*:read', 'workflow-runs:dispatch'], others: [], except: [] };
  const at = (row: RowCells, facts: Partial<TurnModifierFacts> = {}) => ({ source: SOURCE, row, modifiers: filter(facts) });

  it('[section:8icfbtzp] outside every modifier the row with the cell has all three tools', () => {
    for (const op of DISPATCH_TOOLS) expect(toolPresent(op, at(WITH_DISPATCH)), op).toBe(true);
  });

  it('[section:8icfbtzp] [section:vk0kul02] [section:n9aokqj2] in plan mode run_workflow and stop_workflow go, get_run_overview stays where the row passes workflow-run-states:read', () => {
    const plan = at(WITH_DISPATCH, { effectivePlanMode: true });
    expect(toolPresent('run_workflow', plan)).toBe(false);
    expect(toolPresent('stop_workflow', plan)).toBe(false);
    expect(toolPresent('get_run_overview', plan)).toBe(true);
    // Without `workflow-run-states:read` in the row the companion goes too.
    const noRead: RowCells = { self: ['workflow-runs:dispatch'], others: [], except: [] };
    expect(toolPresent('get_run_overview', at(noRead, { effectivePlanMode: true }))).toBe(false);
    // 2.2.30 (M66 `7w38upm7`): presence follows `workflow-run-states:read`, not `workflow-runs:read`.
    const statesOnly: RowCells = { self: ['workflow-runs:dispatch', 'workflow-run-states:read'], others: [], except: [] };
    expect(toolPresent('get_run_overview', at(statesOnly, { effectivePlanMode: true }))).toBe(true);
    const contentOnly: RowCells = { self: ['workflow-runs:dispatch', 'workflow-runs:read'], others: [], except: [] };
    expect(toolPresent('get_run_overview', at(contentOnly, { effectivePlanMode: true }))).toBe(false);
  });

  it('[section:sf7rtxwi] in a plan-mode turn run_workflow is not declared: the plan-mode modifier takes it off the turn, so there is nothing to refuse with PLAN_MODE_DELEGATION_DENIED', () => {
    expect(toolPresent('run_workflow', at(WITH_DISPATCH))).toBe(true);
    expect(toolPresent('run_workflow', at(WITH_DISPATCH, { effectivePlanMode: true }))).toBe(false);
    registerCoreOperations();
    expect(CATALOG.require('run_workflow').errorCodes).not.toContain('PLAN_MODE_DELEGATION_DENIED');
  });

  it('[section:8icfbtzp] a workflow sub-thread and a delegated thread have none of the dispatch tools', () => {
    for (const facts of [{ workflowSubThread: true }, { delegatedThread: true }]) {
      expect(toolPresent('run_workflow', at(WITH_DISPATCH, facts)), JSON.stringify(facts)).toBe(false);
      expect(toolPresent('stop_workflow', at(WITH_DISPATCH, facts)), JSON.stringify(facts)).toBe(false);
    }
  });

  it('[section:8icfbtzp] without the cell in the row no dispatch tool is present, the companion included', () => {
    const readOnly: RowCells = { self: ['*:read'], others: [], except: [] };
    for (const op of DISPATCH_TOOLS) expect(toolPresent(op, at(readOnly)), op).toBe(false);
  });
});

/**
 * 2.2.18 (M05 `iatop5pj`, M77 `v11xnvt3` / `3wkpfj2n`; spec-operation
 * `run-workflow`) — the `chat` row has `workflow-runs:dispatch` only in
 * `others`. In a `chat` turn of an Agent project `run_workflow` is present
 * (level 1 passes toward others), but a call without `project` runs the work
 * at home, where the row's `self` lacks the cell: `ACCESS_DENIED` at level 4,
 * before the project addressing and any start. The turn is the real `chat` row
 * and the Agent entry of the host registry, the check the one the turn handler
 * binds (`admitOperationCall` with the turn's row).
 */
describe('M66 dispatch-tools — run_workflow in a chat turn of an Agent project (2.2.18)', () => {
  const agent = hostProjectTypeRegistry().get('agent')!;
  const ROW = rowCells(CONTEXT_TYPE_REGISTRY.chat);
  /** A relation that connects the Workflow project and the run project: only the row can refuse. */
  const ACCESS: AccessConfig = { wf: { allow: ['workflow-runs:dispatch'] }, code: { allow: ['workflow-runs:dispatch'] } };

  function agentTurn() {
    const own = fakeRuns('agent-1');
    const code = fakeRuns('code');
    const addressed: Array<string | undefined> = [];
    const reader = createCrossProjectReader({
      currentProjectId: 'agent-1',
      currentCapabilities: resolveProjectType({ fileType: 'agent' }).capabilities,
      currentOthers: agent.capabilities.others,
      readAccess: () => ACCESS,
      workspaceProjects: () => [],
      capabilitiesOfCopy: () => null,
    });
    const ctx: DispatchToolsContext = {
      projectId: 'agent-1',
      threadId: 'thread-1',
      ownRuns: own,
      admitCall: (operation, args) => reader.admitOperationCall(operation, args, { row: ROW, modifiers: null }),
      dispatchIn: async <T>(project: string | undefined, fn: (target: DispatchTarget) => Promise<T>) => {
        addressed.push(project);
        if (project === undefined || project === 'agent-1') return fn({ foreign: false, projectId: 'agent-1' });
        const foreign = { workflowRunsAgentChannel: code } as unknown as ProjectContext;
        return fn({ foreign: true, projectId: project, context: foreign, signal: new AbortController().signal });
      },
    };
    return { ctx, own, code, addressed };
  }

  it('[ac:ac-run-workflow-bez-project-w-turze-chat] [section:iatop5pj] [section:3wkpfj2n] run_workflow without `project` in a chat turn of an Agent project is ACCESS_DENIED at level 4 — nothing addressed, nothing started', async () => {
    expect(ROW.self).not.toContain('workflow-runs:dispatch');
    expect(ROW.others).toContain('workflow-runs:dispatch');
    // The tool is in the turn: level 1 (the Agent type's mode toward others) passes.
    expect(
      turnOperationPresent(
        CONTEXT_TYPE_REGISTRY.chat,
        { parentThreadId: null, capabilities: resolveProjectType({ fileType: 'agent' }).capabilities, others: agent.capabilities.others, projectId: 'agent-1' },
        'run_workflow',
      ),
    ).toBe(true);
    const fx = agentTurn();
    const client = await connect(fx.ctx);
    for (const args of [
      { workflowProject: 'wf', input: { path: 'a.md' } },
      { project: 'agent-1', workflowProject: 'wf', input: { path: 'a.md' } },
      { runId: 'r1', answer: 'yes' },
    ]) {
      const res = await call(client, 'run_workflow', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('ACCESS_DENIED');
      expect(res.body.details, JSON.stringify(args)).toMatchObject({ level: 4, cell: 'workflow-runs:dispatch', target: null });
    }
    expect(fx.addressed).toEqual([]);
    expect(fx.own.starts).toEqual([]);
  });

  it('[section:iatop5pj] [section:8icfbtzp] the same turn with `project` naming a connected project passes the row: the run starts there', async () => {
    const fx = agentTurn();
    const client = await connect(fx.ctx);
    const res = await call(client, 'run_workflow', { project: 'code', workflowProject: 'wf', input: { path: 'a.md' } });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ project: 'code', runId: 'run-new' });
    expect(fx.addressed).toEqual(['code']);
    expect(fx.code.starts).toHaveLength(1);
    expect(fx.own.starts).toEqual([]);
  });
});
