import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildDispatchToolsServer,
  dispatchToolsMountCondition,
  DISPATCH_TOOLS,
  DISPATCH_TOOLS_SERVER,
  INVALID_ARGS,
  runWorkflowRequest,
  type DispatchToolsContext,
} from './dispatch-tools.js';
import { WORKFLOW_DISPATCH_CAPABILITY_NAME } from '../project-types/capabilities.js';
import type { DispatchTarget } from '../workspace/project-addressing.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { AgentWorkflowStartRequest, WorkflowRunsAgentChannel } from '../workflows/run-agent-channel.js';
import type { Dispatcher } from '../services/dispatch-delivery.js';
import { DomainError } from '../services/tags.js';
import { WORKFLOW_RUN_NOT_DISPATCHED } from '../workflows/run-dispatch.js';
import type { WorkflowRunOverviewResponse } from '../../shared/workflow-runs.js';
import { CONTEXT_TYPE_REGISTRY, buildSystemPrompt, type SystemPromptInput } from '../services/chat-context.js';
import { turnServerNames } from '../services/turn-mcp-servers.js';
import { WORKFLOW_DISPATCH_BLOCK } from '../services/system-prompt/blocks/m66-workflow-dispatch.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { CATALOG } from '../operations/catalog.js';
import { resolveHostToolRecord } from '../operations/host-tool-record.js';
import { resolveProjectType } from '../project-types/resolve.js';
import { RUN_TOOLS_SERVER, runToolsMountCondition } from './run-tools.js';
import { REMOTE_RUNS_BLOCK } from '../services/system-prompt/blocks/m55-runs.js';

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

describe('M66 dispatch-tools — mount condition', () => {
  const caps = new Set([WORKFLOW_DISPATCH_CAPABILITY_NAME]);

  it('[ac:ac-w-watku-z-niepustym-delegated-by-serw-3] [section:8icfbtzp] a thread with a non-empty delegated_by gets no dispatch-tools', () => {
    expect(dispatchToolsMountCondition({ parentThreadId: null, delegatedBy: 'caller-thread', capabilities: caps })).toBe(false);
    expect(dispatchToolsMountCondition({ parentThreadId: null, delegatedBy: null, capabilities: caps })).toBe(true);
  });

  it('[ac:ac-podwatek-workflow-nie-ma-zadnego-narz] [section:8icfbtzp] a sub-thread (parent_thread_id set, e.g. a workflow sub-thread) gets no dispatch-tools', () => {
    expect(dispatchToolsMountCondition({ parentThreadId: 'wf-thread', delegatedBy: null, capabilities: caps })).toBe(false);
  });

  it('[ac:ac-w-turze-projektu-ktorego-typ-nie-ma-m] [section:qys4shys] a project whose type lacks workflow-dispatch gets no dispatch-tools', () => {
    expect(dispatchToolsMountCondition({ parentThreadId: null, delegatedBy: null, capabilities: new Set<string>() })).toBe(false);
  });

  it('[ac:ac-w-watku-z-niepustym-delegated-by-serw-3] [ac:ac-podwatek-workflow-nie-ma-zadnego-narz] [ac:ac-w-turze-projektu-ktorego-typ-nie-ma-m] the chat row names dispatch-tools; a turn mounts it only top-level, undelegated, with workflow-dispatch', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(chat.servers).toContain(DISPATCH_TOOLS_SERVER);
    expect(turnServerNames(chat, { parentThreadId: null, capabilities: caps }).has(DISPATCH_TOOLS_SERVER)).toBe(true);
    expect(turnServerNames(chat, { parentThreadId: null, delegatedBy: 'caller', capabilities: caps }).has(DISPATCH_TOOLS_SERVER)).toBe(false);
    expect(turnServerNames(chat, { parentThreadId: 'wf', workflowStep: true, capabilities: caps }).has(DISPATCH_TOOLS_SERVER)).toBe(false);
    expect(turnServerNames(chat, { parentThreadId: null, capabilities: new Set(['code-root']) }).has(DISPATCH_TOOLS_SERVER)).toBe(false);
  });

  it('[ac:ac-w-watku-najwyzszego-poziomu-bez-deleg] [ac:ac-w-watku-z-niepustym-delegated-by-serw-2] [section:7bo43wak] run-tools: a top-level thread without delegated_by, in a chat row naming it, with workflow-dispatch mounts it; a non-empty delegated_by does not', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(chat.servers).toContain(RUN_TOOLS_SERVER);
    expect(runToolsMountCondition({ parentThreadId: null, delegatedBy: null, capabilities: caps })).toBe(true);
    expect(runToolsMountCondition({ parentThreadId: null, delegatedBy: 'ws/proj/caller-thread', capabilities: caps })).toBe(false);
    expect(turnServerNames(chat, { parentThreadId: null, delegatedBy: null, capabilities: caps }).has(RUN_TOOLS_SERVER)).toBe(true);
    expect(turnServerNames(chat, { parentThreadId: null, delegatedBy: 'ws/proj/caller-thread', capabilities: caps }).has(RUN_TOOLS_SERVER)).toBe(false);
  });

  it('[section:qys4shys] [section:8icfbtzp] through the real type registry: a top-level chat turn of every host type but Spec mounts dispatch-tools and run-tools', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    for (const slug of ['codebase', 'skill', 'writing-style', 'workflow']) {
      const { capabilities } = resolveProjectType({ fileType: slug });
      expect(capabilities.has(WORKFLOW_DISPATCH_CAPABILITY_NAME), slug).toBe(true);
      const names = turnServerNames(chat, { parentThreadId: null, delegatedBy: null, capabilities });
      expect(names.has(DISPATCH_TOOLS_SERVER), slug).toBe(true);
      expect(names.has(RUN_TOOLS_SERVER), slug).toBe(true);
    }
  });

  it('[ac:ac-watek-chat-najwyzszego-poziomu-projek] [section:7bo43wak] a top-level chat thread of a Spec project has no run-tools mounted', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    for (const fileType of ['spec', undefined]) {
      const { capabilities } = resolveProjectType({ fileType });
      expect(capabilities.has(WORKFLOW_DISPATCH_CAPABILITY_NAME), String(fileType)).toBe(false);
      expect(runToolsMountCondition({ parentThreadId: null, delegatedBy: null, capabilities }), String(fileType)).toBe(false);
      const names = turnServerNames(chat, { parentThreadId: null, delegatedBy: null, capabilities });
      expect(names.has(RUN_TOOLS_SERVER), String(fileType)).toBe(false);
    }
  });

  it('[ac:ac-w-turze-projektu-ktorego-typ-nie-ma-m] [section:qys4shys] without workflow-dispatch run-tools is not mounted either, and <remote_runs> is not rendered', () => {
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(runToolsMountCondition({ parentThreadId: null, capabilities: new Set(['pages', 'plans']) })).toBe(false);
    expect(runToolsMountCondition({ parentThreadId: null, capabilities: caps })).toBe(true);
    expect(runToolsMountCondition({ parentThreadId: 'parent', capabilities: caps })).toBe(false);
    expect(runToolsMountCondition({ parentThreadId: null })).toBe(true);
    const without = turnServerNames(chat, { parentThreadId: null, capabilities: new Set(['pages', 'entities', 'plans']) });
    expect(without.has(RUN_TOOLS_SERVER)).toBe(false);
    expect(without.has(DISPATCH_TOOLS_SERVER)).toBe(false);
    const prompt = buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'My Spec',
      cwd: '/tmp/my-spec',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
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
  const inventory: NonNullable<SystemPromptInput['mcpInventory']> = [{ name: DISPATCH_TOOLS_SERVER, tools: SERVER.tools.map((t) => t.name) }];

  function prompt(mcpInventory: NonNullable<SystemPromptInput['mcpInventory']>, planMode = false): string {
    return buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'My Spec',
      cwd: '/tmp/my-spec',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      contextType: 'chat',
      planMode,
      mcpInventory,
    });
  }

  function doNotCall(text: string): string[] {
    const line = /^ {2}- Do not call: (.*)$/m.exec(text)?.[1];
    expect(line, 'the plan-mode block carries a "Do not call:" line').toBeDefined();
    if (line === '(none mounted this turn)') return [];
    return line!.split(',').map((t) => t.trim());
  }

  it('[entity:szablon-workflow-dispatch] the <workflow_dispatch> block is emitted verbatim with dispatch-tools mounted, and never without it', () => {
    expect(prompt(inventory)).toContain(WORKFLOW_DISPATCH_BLOCK);
    expect(prompt([])).not.toContain('<workflow_dispatch>');
  });

  it('[entity:szablon-tooling-dispatch-tools] the <tooling> line names the server and its three tools in order', () => {
    expect(prompt(inventory)).toContain('  <mcp name="dispatch-tools">run_workflow, stop_workflow, get_run_overview</mcp>');
  });

  it('[ac:ac-m48-do-not-call-dispatch-run-workflow-na-liscie] run_workflow (internal rendering of run_workflow, class runs, effects other than none) is on the plan-mode list', () => {
    const record = resolveHostToolRecord('run_workflow', { server: DISPATCH_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('run_workflow');
    expect(record?.opClass).toBe('runs');
    expect(record?.sideEffects).not.toContain('none');
    expect(CATALOG.require('run_workflow').renderings?.internal).toContain('dispatch-tools.run_workflow');
    expect(doNotCall(prompt(inventory, true))).toContain('run_workflow');
  });

  it('[ac:ac-m48-do-not-call-dispatch-stop-workflow-na-liscie] stop_workflow (class runs, effects db) is on the plan-mode list', () => {
    const record = resolveHostToolRecord('stop_workflow', { server: DISPATCH_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('stop_workflow');
    expect(record?.opClass).toBe('runs');
    expect(record?.sideEffects).toEqual(['db']);
    expect(doNotCall(prompt(inventory, true))).toContain('stop_workflow');
  });

  it('[ac:ac-m48-do-not-call-dispatch-get-run-overview-poza-lista] get_run_overview is not on the plan-mode list', () => {
    const list = doNotCall(prompt(inventory, true));
    expect(list).not.toContain('get_run_overview');
    expect(list).toEqual(['run_workflow', 'stop_workflow']);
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

  it('[ac:ac-wywolanie-run-workflow-z-tury-w-trybi] [ac:ac-wywolanie-run-workflow-z-tury-w-trybi-2] [section:35o2s4hr] [section:brh9rhj1] from a plan-mode turn every start, resume and answer is PLAN_MODE_DELEGATION_DENIED and no run is created', async () => {
    const own = fakeRuns('spec');
    const code = fakeRuns('code', WORKFLOW_RUN_NOT_DISPATCHED);
    const addressed: Array<string | undefined> = [];
    const base = context(own, { code });
    const ctx: DispatchToolsContext = {
      ...base,
      turnPlanMode: true,
      dispatchIn: (project, fn) => {
        addressed.push(project);
        return base.dispatchIn(project, fn);
      },
    };
    const client = await connect(ctx);
    for (const args of [
      { workflowProject: 'wf', input: { path: 'a.md' } },
      { project: 'code', workflowProject: 'wf', input: { path: 'a.md' } },
      { runId: 'r1' },
      { runId: 'r1', answer: 'go on' },
      // Before any other refusal: a malformed call and a run not dispatched from here.
      { workflowProject: 'wf', input: { path: 'a.md' }, draft: true },
      { project: 'code', runId: 'r1', answer: 'x' },
      { project: 'absent', runId: 'r1' },
    ]) {
      const res = await call(client, 'run_workflow', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('PLAN_MODE_DELEGATION_DENIED');
    }
    expect(own.starts).toEqual([]);
    expect(code.starts).toEqual([]);
    expect(addressed).toEqual([]);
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
