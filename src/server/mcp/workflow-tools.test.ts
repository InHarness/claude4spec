import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from '../workflows/run-file.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
import { assembleTurnMcpServers, type TurnMountContext } from '../services/turn-mcp-servers.js';
import { effectiveToolClass, gateServers } from '../operations/profile-gate.js';
import { resolveHostToolRecord } from '../operations/host-tool-record.js';
import { PendingWorkflowResults, workflowPinKey } from '../workflows/role-results.js';
import type { WorkflowRunFile, WorkflowStepPin } from '../../shared/workflow-runs.js';
import * as workflowTools from './workflow-tools.js';
import { inRunScope } from '../workflows/run-diff.js';
import { DEFAULT_BUDGET_CHARS, MAX_ANCHORS_PER_CALL, MAX_PATTERN_CHARS } from '../discovery/budget.js';
import { hashContent } from '../services/artifact-content.js';
import { GET_RUN_INPUT_INPUT_SCHEMA } from '../workflows/operation-schema.js';
import {
  buildWorkflowToolsServer,
  INPUT_NOT_FOUND,
  INVALID_ARGUMENT,
  SCOPE_NOT_FOUND,
  WORKFLOW_TOOLS,
  WORKFLOW_TOOLS_SERVER,
  workflowToolsMountCondition,
  type WorkflowToolsContext,
  type WorkflowToolsDescription,
} from './workflow-tools.js';

/**
 * M66 — the `workflow-tools` server (M66 `vk0kul02`, `4wjznbrz`, `8icfbtzp`):
 * mounted only in a thread with `workflow_step_pin` `{ runPath, node, path }`,
 * all six tools for every `context-agent` node, outside the cells — each of
 * them has its operation record in the catalog (M44 `7q3ny9bb`): there is no
 * exception for an engine tool without a record.
 */
const roots = { byKind: () => [], list: () => [] } as never;

const RUNS_ROOT = { id: 'workflow-runs', name: 'Workflow runs', kind: 'workflow-runs', dir: '.claude4spec/workflow-runs' };
const BRIEFS_ROOT = { id: 'briefs', name: 'Briefs', kind: 'briefs', dir: '.claude4spec/briefs' };
const projectRoots = { byKind: (k: string) => [RUNS_ROOT, BRIEFS_ROOT].filter((r) => r.kind === k), list: () => [RUNS_ROOT, BRIEFS_ROOT] } as never;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
}

async function call(ctx: WorkflowToolsContext, name: string, args: Record<string, unknown> = {}) {
  const server = buildWorkflowToolsServer(ctx);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(st);
  await client.connect(ct);
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? 'null';
  return { isError: res.isError === true, body: JSON.parse(text) as any };
}

/** A description: `waves` (forEach, as `wave`) ⊃ `units` (forEach, as `unit`) ⊃ `review` (loop) ⊃ `builder`. */
const DESCRIPTION: WorkflowToolsDescription = {
  inputs: { brief: { type: 'artifact', kind: 'briefs' } },
  nodes: {
    waves: {
      type: 'forEach',
      items: 'nodes.planner.waves',
      as: 'wave',
      body: {
        entry: 'units',
        nodes: {
          units: {
            type: 'forEach',
            items: 'wave.units',
            as: 'unit',
            body: {
              entry: 'review',
              nodes: {
                review: {
                  type: 'loop',
                  max: 3,
                  body: { entry: 'builder', nodes: { builder: { type: 'context-agent', contextType: 'chat', prompt: 'p', result: {} } } },
                },
              },
            },
          },
        },
      },
    },
  },
};

const BUILDER_PATH = 'waves[0]/units[1]/review[2]/builder';

describe('workflow-tools (M66)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-workflow-tools-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Writes run `r1` into the project at `dir`, with `edit` applied, and returns its pin's context. */
  function runIn(edit: (f: WorkflowRunFile) => void, extra: Partial<WorkflowToolsContext> = {}): WorkflowToolsContext {
    const file = newWorkflowRunFile({
      id: 'r1',
      workflowProject: 'brief-implementation',
      source: { release: '1.0.0', releaseSha: 'abc' },
      input: { kind: 'briefs', projectId: 'code', path: 'b.md' },
      createdBy: 'user',
      baseSha: 'deadbeef',
      settings: { secret: 'x' },
    });
    edit(file);
    writeWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, '.claude4spec/workflow-runs') }, file);
    const pin: WorkflowStepPin = { runPath: 'r1.json', node: 'builder', path: BUILDER_PATH };
    return { threadId: 't', pin, projectId: 'code', projectDir: dir, roots: projectRoots, results: new PendingWorkflowResults(), ...extra };
  }

  it('[ac:ac-narzedzie-submit-result-jest-dostepne] the server is mounted only in a thread with workflow_step_pin', () => {
    expect(workflowToolsMountCondition({})).toBe(false);
    expect(workflowToolsMountCondition({ workflowStep: true })).toBe(true);
    // 2.2.8 (M44 `7q3ny9bb`): no row names the server; the pin mounts it, outside the cells.
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const mounted = (turn: TurnMountContext) =>
      assembleTurnMcpServers({
        row: CONTEXT_TYPE_REGISTRY.code_reader,
        turn,
        buildPool: () => [],
        handlerServers: { [WORKFLOW_TOOLS_SERVER]: () => server as never },
      }).map((e) => e.name);
    expect(mounted({ parentThreadId: null })).not.toContain(WORKFLOW_TOOLS_SERVER);
    expect(mounted({ parentThreadId: 'p', workflowStep: true })).toContain(WORKFLOW_TOOLS_SERVER);
  });

  it('[section:vk0kul02] the engine tools resolve to their rows (submit_result of class write) and the chat gate keeps all six', () => {
    // 2.1.198 / 2.2.10: the reads are `read`; 2.2.10 (spec-operation `submit-result`): `submit_result` is `write`.
    for (const name of ['get_my_step', 'get_run_input', 'get_run_overview', 'get_run_diff']) {
      expect(effectiveToolClass(name, { server: WORKFLOW_TOOLS_SERVER }), name).toBe('read');
    }
    expect(effectiveToolClass('submit_result', { server: WORKFLOW_TOOLS_SERVER })).toBe('write');
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const [gated] = gateServers('chat', [{ name: WORKFLOW_TOOLS_SERVER, server }]);
    expect(gated?.server.tools?.map((t) => t.name)).toEqual([...WORKFLOW_TOOLS]);
  });

  it('[mcp-tool:workflow-tools-submit-result] is the internal channel of the catalog operation submit_result: the row of class write, the input schema shared', () => {
    const record = resolveHostToolRecord('submit_result', { server: WORKFLOW_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('submit_result');
    expect(operationClassOf(record)).toBe('write');
    expect(record?.sideEffects).toEqual(['file']);
    expect(record?.errorCodes).toEqual(['RESULT_ALREADY_SUBMITTED']);
    expect(record?.renderings?.internal).toEqual(['workflow-tools.submit_result']);
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const tool = server.tools.find((t) => t.name === 'submit_result');
    expect(Object.keys(tool?.inputSchema ?? {})).toEqual(Object.keys(record?.inputSchema ?? {}));
  });

  it('[section:8icfbtzp] a thread pinned to a context-agent node instance mounts all six tools; the role helpers are gone', () => {
    const results = new PendingWorkflowResults();
    const pin = { runPath: 'r.json', node: 'builder', path: 'units[0]/builder' };
    results.register('k', { pin, projectDir: '/p', resultSchema: { type: 'object' } });
    expect(results.findByPin(pin, '/p')?.key).toBe('k');
    expect(results.findByPin({ ...pin, path: 'units[1]/builder' }, '/p')).toBeUndefined();
    expect(results.findByPin(pin, '/other')).toBeUndefined();
    const server = buildWorkflowToolsServer({ threadId: 't', pin, projectId: 'p', projectDir: '/p', roots, results });
    expect(server.tools?.map((t) => t.name)).toEqual(['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff']);
    const unheld = buildWorkflowToolsServer({ threadId: 't', pin, projectId: 'p', projectDir: '/p', roots, results: new PendingWorkflowResults() });
    expect(unheld.tools?.map((t) => t.name)).toEqual([...WORKFLOW_TOOLS]);
    const exported = workflowTools as unknown as Record<string, unknown>;
    for (const gone of ['workflowToolsForRole', 'pinnedWorkflowRole', 'STEP_NOT_FOUND', 'STEP_NOT_STARTED', 'RUN_INPUT_UNREADABLE']) {
      expect(exported[gone], gone).toBeUndefined();
    }
  });

  it('[mcp-tool:workflow-tools-get-my-step] answers the pinned instance: path, node, the element of every forEach under its `as`, $index, $isLast, loop round and result', async () => {
    const ctx = runIn(
      (f) => {
        f.cursor = BUILDER_PATH;
        f.nodes = {
          waves: { status: 'running', items: [{ id: 'w1' }] },
          'waves[0]/units': { status: 'running', items: [{ id: 'u1' }, { id: 'u2', title: 'Two' }] },
          'waves[0]/units[1]/review': { status: 'running', round: 2 },
          [BUILDER_PATH]: { status: 'running', result: { status: 'stopped-early', note: 'half' } },
        };
      },
      { describe: () => DESCRIPTION },
    );
    const res = await call(ctx, 'get_my_step');
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({
      path: BUILDER_PATH,
      node: 'builder',
      items: { wave: { id: 'w1' }, unit: { id: 'u2', title: 'Two' } },
      $index: 1,
      $isLast: true,
      loop: { round: 2 },
      result: { status: 'stopped-early', note: 'half' },
    });
  });

  it('[ac:ac-get-my-step-zwraca-result-poprzedniej] over the response budget the previous attempt\'s result comes back whole, not cut', async () => {
    // M66 `vk0kul02`: `get_my_step` has no cutting mechanism of its own — its answer is one instance.
    const big = { status: 'stopped-early', note: 'x'.repeat(DEFAULT_BUDGET_CHARS + 1000), parts: Array.from({ length: 50 }, (_, i) => `part-${i}`) };
    const ctx = runIn(
      (f) => {
        f.cursor = BUILDER_PATH;
        f.nodes = {
          waves: { status: 'running', items: [{ id: 'w1' }] },
          'waves[0]/units': { status: 'running', items: [{ id: 'u1' }, { id: 'u2' }] },
          'waves[0]/units[1]/review': { status: 'running', round: 2 },
          [BUILDER_PATH]: { status: 'running', result: big },
        };
      },
      { describe: () => DESCRIPTION },
    );
    const res = await call(ctx, 'get_my_step');
    expect(res.isError).toBe(false);
    expect(JSON.stringify(res.body).length).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
    expect(res.body).not.toHaveProperty('truncated');
    expect(res.body.result).toEqual(big);
    expect(res.body.result.note.length).toBe(DEFAULT_BUDGET_CHARS + 1000);
  });

  it('[mcp-tool:workflow-tools-get-my-step] is the internal channel of the catalog operation get_my_step: the row of class read, the contract unchanged', () => {
    const record = resolveHostToolRecord('get_my_step', { server: WORKFLOW_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('get_my_step');
    expect(operationClassOf(record)).toBe('read');
    expect(record?.renderings?.internal).toEqual(['workflow-tools.get_my_step']);
    expect(workflowTools.GET_MY_STEP_DESCRIPTION).toBe(
      'Read the node instance this thread runs: its instance path, the node id, the element of every `forEach` you are inside (under its `as` name), the current loop round and the latest accepted result of this instance, if any. Call it when you need to re-read your assignment.',
    );
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const tool = server.tools.find((t) => t.name === 'get_my_step');
    expect(tool?.description).toBe(workflowTools.GET_MY_STEP_DESCRIPTION);
    expect(Object.keys(tool?.inputSchema ?? {})).toEqual([]);
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it('[mcp-tool:workflow-tools-validate-result] is the internal channel of the catalog operation validate_result: the row of class read, the contract unchanged', () => {
    const record = resolveHostToolRecord('validate_result', { server: WORKFLOW_TOOLS_SERVER, channel: 'internal' });
    expect(record?.name).toBe('validate_result');
    expect(operationClassOf(record)).toBe('read');
    expect(record?.renderings?.internal).toEqual(['workflow-tools.validate_result']);
    expect(workflowTools.VALIDATE_RESULT_DESCRIPTION).toBe(
      "Check a draft of your node's result before you submit it, against the same schema submit_result uses. Returns every problem at once; an empty list means submit_result will accept it. Calling it never finishes your node.",
    );
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const tool = server.tools.find((t) => t.name === 'validate_result');
    expect(tool?.description).toBe(workflowTools.VALIDATE_RESULT_DESCRIPTION);
    expect(Object.keys(tool?.inputSchema ?? {})).toEqual(['result']);
    expect(Object.keys(tool?.inputSchema ?? {})).toEqual(Object.keys(record?.inputSchema ?? {}));
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it('[mcp-tool:workflow-tools-validate-result] returns the list of problems and never finishes the node', async () => {
    const results = new PendingWorkflowResults();
    const ctx = runIn(() => {}, { results });
    results.register(workflowPinKey(dir, ctx.pin), {
      pin: ctx.pin,
      projectDir: dir,
      resultSchema: { type: 'object', required: ['summary'], properties: { summary: { type: 'string' } } },
    });
    const bad = await call(ctx, 'validate_result', { result: { status: 'done' } });
    expect(bad.isError).toBe(false);
    expect(bad.body.problems.length).toBeGreaterThanOrEqual(2);
    const good = await call(ctx, 'validate_result', { result: { status: 'finished', summary: 's' } });
    expect(good.body).toEqual({ problems: [] });
    expect(results.has('t')).toBe(false);
  });

  it('[mcp-tool:workflow-tools-get-my-step] outside any container: no items, no $index, no loop, result null; a draft run reads its own copy', async () => {
    const ctx = runIn((f) => {
      delete f.release;
      delete f.releaseSha;
      f.draft = true;
      f.description = { ...DESCRIPTION, nodes: { builder: { type: 'context-agent', contextType: 'chat', prompt: 'p', result: {} } } };
      f.nodes = { builder: { status: 'running' } };
    });
    ctx.pin = { runPath: 'r1.json', node: 'builder', path: 'builder' };
    const res = await call(ctx, 'get_my_step');
    expect(res.body).toEqual({ path: 'builder', node: 'builder', items: {}, $index: null, $isLast: null, loop: null, result: null });
  });

  it('[mcp-tool:workflow-tools-get-run-overview] answers the run header without settings and the node instances as a list in execution order', async () => {
    // The report reads the run's commits: a repository without any.
    git(dir, 'init', '-q');
    const ctx = runIn((f) => {
      f.cursor = BUILDER_PATH;
      f.nodes = {
        planner: { status: 'done', result: { status: 'finished', waves: [] }, attempt: 1 },
        waves: { status: 'running', items: [{ id: 'w1' }] },
        'waves[0]/units[1]/review': { status: 'running', round: 2, repeats: 1 },
      };
      f.waiting = { at: 'gate', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'Go?' };
      f.decisions = [{ at: 'gate', question: 'Go?', answer: 'approve', answeredAt: '2026-01-01T00:00:00.000Z', answeredBy: 'user' }];
    });
    const res = await call(ctx, 'get_run_overview');
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('settings');
    expect(res.body).toMatchObject({
      id: 'r1',
      workflowProject: 'brief-implementation',
      input: { kind: 'briefs', projectId: 'code', path: 'b.md' },
      cursor: BUILDER_PATH,
      waiting: { at: 'gate', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'Go?' },
      decisions: [{ at: 'gate', question: 'Go?', answer: 'approve', answeredAt: '2026-01-01T00:00:00.000Z', answeredBy: 'user' }],
      done: false,
      state: 'waiting',
      truncated: false,
    });
    // No loop holds the run: its state is not `running`, so the report comes along.
    expect(res.body.report).toMatchObject({ outcome: 'partial' });
    const planner = { status: 'finished', waves: [] };
    expect(res.body.nodes).toEqual([
      { path: 'planner', status: 'done', attempt: 1, size: JSON.stringify({ result: planner }).length, result: planner },
      // A container without `scope` equal to its path is a row without its list.
      { path: 'waves', status: 'running', size: JSON.stringify({ items: [{ id: 'w1' }] }).length },
      { path: 'waves[0]/units[1]/review', status: 'running', round: 2, repeats: 1, size: 0 },
    ]);
  });

  /** A run with a `stages` container (forEach) of many iterations, for the `scope` rules. */
  function stagesRun(extra: Partial<WorkflowToolsContext> = {}): WorkflowToolsContext {
    return runIn((f) => {
      f.cursor = 'stages[10]/executor';
      f.nodes = {
        planner: { status: 'done', result: { status: 'finished' } },
        stages: { status: 'running', items: Array.from({ length: 11 }, (_, i) => ({ id: `s${i}` })) },
        'stages[0]/executor': { status: 'done', result: { status: 'finished', note: 'zero' } },
        'stages[1]/executor': { status: 'done', result: { status: 'finished', note: 'one' } },
        'stages[1]/checks': { status: 'done', findings: [{ from: 'check', text: 'lint', id: 'lint', exit: 1 }] },
        'stages[10]/executor': { status: 'running', attempt: 1 },
        review: { status: 'done', result: { status: 'finished' } },
        reviewOn: { status: 'done', result: { status: 'finished', on: true } },
      };
      f.description = { draft: 'copy' };
      f.treeSnapshot = { 'a.ts': 'h1' };
    }, extra);
  }

  it('[ac:ac-przeglad-przebiegu-z-get-run-overview] the overview carries no description', async () => {
    const res = await call(stagesRun(), 'get_run_overview');
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('description');
  });

  it('[ac:ac-przeglad-przebiegu-z-get-run-overview-2] the overview carries no treeSnapshot', async () => {
    const res = await call(stagesRun(), 'get_run_overview');
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('treeSnapshot');
    expect(res.body).not.toHaveProperty('instanceSnapshot');
  });

  it('[ac:ac-get-run-overview-ze-stat-true-zwraca] with stat: true the instances come back without result', async () => {
    const res = await call(stagesRun(), 'get_run_overview', { stat: true });
    expect(res.isError).toBe(false);
    expect(res.body.nodes.map((n: { path: string }) => n.path)).toEqual([
      'planner',
      'stages',
      'stages[0]/executor',
      'stages[1]/executor',
      'stages[1]/checks',
      'stages[10]/executor',
      'review',
      'reviewOn',
    ]);
    for (const n of res.body.nodes) {
      expect(n).not.toHaveProperty('result');
      expect(n).not.toHaveProperty('findings');
      expect(n).not.toHaveProperty('items');
    }
    // Even a container read at its exact path: rows only.
    const container = await call(stagesRun(), 'get_run_overview', { stat: true, scope: 'stages' });
    expect(container.body.nodes[0]).toEqual({ path: 'stages', status: 'running', size: expect.any(Number) });
  });

  it('[ac:ac-kazda-instancja-w-odpowiedzi-get-run] every instance of the answer carries size', async () => {
    for (const args of [{}, { stat: true }, { scope: 'stages' }, { scope: ['planner', 'stages[1]'] }]) {
      const res = await call(stagesRun(), 'get_run_overview', args);
      expect(res.isError).toBe(false);
      expect(res.body.nodes.length).toBeGreaterThan(0);
      for (const n of res.body.nodes) expect(typeof n.size, `${JSON.stringify(args)} ${n.path}`).toBe('number');
    }
    const findings = [{ from: 'check', text: 'lint', id: 'lint', exit: 1 }];
    const res = await call(stagesRun(), 'get_run_overview', { scope: 'stages[1]/checks' });
    expect(res.body.nodes).toEqual([{ path: 'stages[1]/checks', status: 'done', size: JSON.stringify({ findings }).length, findings }]);
    // An instance without content has size 0.
    const empty = await call(stagesRun(), 'get_run_overview', { scope: 'stages[10]' });
    expect(empty.body.nodes).toEqual([{ path: 'stages[10]/executor', status: 'running', attempt: 1, size: 0 }]);
  });

  it('[ac:ac-get-run-overview-z-dwoma-prefiksami-w] with two prefixes in scope it returns the instances of both, with the header cut to id, state and cursor', async () => {
    const res = await call(stagesRun(), 'get_run_overview', { scope: ['planner', 'stages[1]'] });
    expect(res.isError).toBe(false);
    expect(res.body.nodes.map((n: { path: string }) => n.path)).toEqual(['planner', 'stages[1]/executor', 'stages[1]/checks']);
    expect(Object.keys(res.body).sort()).toEqual(['cursor', 'id', 'nodes', 'state', 'truncated']);
    expect(res.body).toMatchObject({ id: 'r1', state: 'interrupted', cursor: 'stages[10]/executor', truncated: false });
  });

  it('[ac:ac-get-run-overview-ze-scope-stages-1-ni] scope "stages[1]" does not return instances of stages[10]; "review" does not cover "reviewOn"', async () => {
    const res = await call(stagesRun(), 'get_run_overview', { scope: 'stages[1]' });
    expect(res.isError).toBe(false);
    expect(res.body.nodes.map((n: { path: string }) => n.path)).toEqual(['stages[1]/executor', 'stages[1]/checks']);
    const review = await call(stagesRun(), 'get_run_overview', { scope: 'review' });
    expect(review.body.nodes.map((n: { path: string }) => n.path)).toEqual(['review']);
  });

  it('[ac:ac-kontener-foreach-wraca-z-items-w-odpo] a forEach container comes back with items only when scope equals its path', async () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}` }));
    const exact = await call(stagesRun(), 'get_run_overview', { scope: 'stages' });
    expect(exact.isError).toBe(false);
    expect(exact.body.nodes[0]).toEqual({ path: 'stages', status: 'running', size: JSON.stringify({ items }).length, items });
    // Its iterations are in scope too, without the container's list repeated.
    expect(exact.body.nodes.slice(1).every((n: Record<string, unknown>) => !('items' in n))).toBe(true);
    const inList = await call(stagesRun(), 'get_run_overview', { scope: ['planner', 'stages'] });
    expect(inList.body.nodes.find((n: { path: string }) => n.path === 'stages')).toHaveProperty('items', items);

    const whole = await call(stagesRun(), 'get_run_overview');
    const row = whole.body.nodes.find((n: { path: string }) => n.path === 'stages');
    expect(row).not.toHaveProperty('items');
    expect(row.size).toBe(JSON.stringify({ items }).length);
  });

  it('[ac:ac-get-run-overview-ze-scope-bez-pasujac] a scope no instance matches refuses SCOPE_NOT_FOUND', async () => {
    for (const scope of ['stages[2]', 'nope', ['planner', 'stages[11]'], '']) {
      const res = await call(stagesRun(), 'get_run_overview', { scope });
      expect(res.isError, JSON.stringify(scope)).toBe(true);
      expect(res.body.code).toBe(SCOPE_NOT_FOUND);
    }
  });

  it('[ac:ac-get-run-overview-z-pusta-lista-w-scop] an empty list in scope refuses INVALID_ARGUMENT', async () => {
    const res = await call(stagesRun(), 'get_run_overview', { scope: [] });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe(INVALID_ARGUMENT);
    expect(res.body.message).toContain(String(MAX_ANCHORS_PER_CALL));
  });

  it('[ac:ac-get-run-overview-ze-scope-dluzszym-ni] a scope longer than MAX_ANCHORS_PER_CALL prefixes refuses INVALID_ARGUMENT', async () => {
    const scope = Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, () => 'planner');
    const res = await call(stagesRun(), 'get_run_overview', { scope });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe(INVALID_ARGUMENT);
    expect(res.body.message).toContain(String(MAX_ANCHORS_PER_CALL));
    // At the limit the list is read.
    const atLimit = await call(stagesRun(), 'get_run_overview', { scope: scope.slice(1) });
    expect(atLimit.isError).toBe(false);
    expect(atLimit.body.nodes.map((n: { path: string }) => n.path)).toEqual(['planner']);
  });

  /** A run whose first instance alone is over a 400-character budget, with two small ones after it. */
  const BIG = { status: 'finished', note: 'a'.repeat(600) };
  const SMALL_B = { status: 'finished', note: 'b'.repeat(60) };
  const SMALL_C = { status: 'finished', note: 'c'.repeat(60) };
  function budgetRun(budget: number): WorkflowToolsContext {
    return runIn(
      (f) => {
        f.cursor = 'd';
        f.nodes = {
          a: { status: 'done', result: BIG },
          b: { status: 'done', result: SMALL_B },
          c: { status: 'done', result: SMALL_C },
          d: { status: 'running', attempt: 1 },
        };
      },
      { overviewBudgetChars: budget },
    );
  }

  it('[ac:ac-get-run-overview-ponad-budzet-zwraca] over the budget the overview still returns every instance path of the run file', async () => {
    git(dir, 'init', '-q');
    const res = await call(budgetRun(50), 'get_run_overview');
    expect(res.isError).toBe(false);
    expect(res.body.truncated).toBe(true);
    expect(res.body.nodes.map((n: { path: string }) => n.path)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('[ac:ac-instancja-ponad-budzet-get-run-overvi] an instance over the budget, other than the first in scope, comes back without result', async () => {
    const res = await call(budgetRun(400), 'get_run_overview', { scope: ['a', 'b', 'c'] });
    expect(res.isError).toBe(false);
    const [, b, c] = res.body.nodes;
    expect(b).not.toHaveProperty('result');
    expect(c).not.toHaveProperty('result');
    expect(b.size).toBe(JSON.stringify({ result: SMALL_B }).length);
  });

  it('[ac:ac-instancja-ponad-budzet-get-run-overvi-2] an instance over the budget, other than the first in scope, carries truncated: true', async () => {
    const res = await call(budgetRun(400), 'get_run_overview', { scope: ['a', 'b', 'c'] });
    expect(res.body.truncated).toBe(true);
    expect(res.body.nodes).toEqual([
      { path: 'a', status: 'done', size: JSON.stringify({ result: BIG }).length, result: BIG },
      { path: 'b', status: 'done', size: JSON.stringify({ result: SMALL_B }).length, truncated: true },
      { path: 'c', status: 'done', size: JSON.stringify({ result: SMALL_C }).length, truncated: true },
    ]);
  });

  it('[ac:ac-truncationhint-odpowiedzi-get-run-ove] truncationHint names the paths of the truncated instances as the next scope, and that call fits', async () => {
    const ctx = budgetRun(400);
    const res = await call(ctx, 'get_run_overview', { scope: ['a', 'b', 'c'] });
    expect(res.body.truncationHint).toContain('get_run_overview({"scope":["b","c"]})');
    const next = await call(ctx, 'get_run_overview', { scope: ['b', 'c'] });
    expect(next.body.truncated).toBe(false);
    expect(next.body.nodes.map((n: { result?: unknown }) => n.result)).toEqual([SMALL_B, SMALL_C]);
    // Packed by size: a budget that holds one of them proposes one, and says how many remain.
    const tight = await call(budgetRun(220), 'get_run_overview', { scope: ['a', 'b', 'c'] });
    expect(tight.body.truncationHint).toContain('get_run_overview({"scope":["b"]})');
    expect(tight.body.truncationHint).toContain('remaining 1');
  });

  it('[ac:ac-naglowek-odpowiedzi-get-run-overview] without scope the header comes back whole even over the budget', async () => {
    git(dir, 'init', '-q');
    const whole = await call(budgetRun(1_000_000), 'get_run_overview');
    const over = await call(budgetRun(10), 'get_run_overview');
    expect(over.isError).toBe(false);
    const headerOf = (body: Record<string, unknown>) => {
      const { nodes: _n, truncated: _t, truncationHint: _h, ...header } = body;
      return header;
    };
    expect(headerOf(over.body)).toEqual(headerOf(whole.body));
    expect(headerOf(over.body)).toMatchObject({ id: 'r1', workflowProject: 'brief-implementation', cursor: 'd' });
    // Without scope the first instance has no guarantee: every content is cut.
    expect(over.body.nodes.every((n: Record<string, unknown>) => !('result' in n))).toBe(true);
  });

  it('[ac:ac-pierwsza-instancja-w-zakresie-scope-w] the first instance in scope comes back with result even over the budget', async () => {
    const res = await call(budgetRun(10), 'get_run_overview', { scope: ['a', 'b'] });
    expect(res.isError).toBe(false);
    expect(res.body.nodes[0]).toEqual({ path: 'a', status: 'done', size: JSON.stringify({ result: BIG }).length, result: BIG });
  });

  it('[ac:ac-odpowiedz-get-run-overview-w-ktorej-t] an answer over the budget only through the first instance in scope has truncated: false and no hint', async () => {
    for (const scope of ['a', ['a', 'd']]) {
      const res = await call(budgetRun(100), 'get_run_overview', { scope });
      expect(res.isError).toBe(false);
      expect(JSON.stringify(res.body).length).toBeGreaterThan(100);
      expect(res.body.truncated, JSON.stringify(scope)).toBe(false);
      expect(res.body).not.toHaveProperty('truncationHint');
      expect(res.body.nodes[0]).not.toHaveProperty('truncated');
      expect(res.body.nodes[0].result).toEqual(BIG);
    }
    // Over the budget only through the header without scope: not truncated either.
    git(dir, 'init', '-q');
    const bare = await call(
      runIn((f) => {
        f.nodes = { d: { status: 'running' } };
      }, { overviewBudgetChars: 10 }),
      'get_run_overview',
    );
    expect(bare.body.truncated).toBe(false);
    expect(bare.body).not.toHaveProperty('truncationHint');
  });

  it('[ac:ac-get-run-overview-ze-stat-true-ponad-b] with stat: true over the budget it returns a prefix of the rows with truncated: true', async () => {
    const full = await call(stagesRun(), 'get_run_overview', { stat: true, scope: 'stages' });
    expect(full.body.truncated).toBe(false);
    const budget = JSON.stringify(full.body).length - 30;
    const res = await call(stagesRun({ overviewBudgetChars: budget }), 'get_run_overview', { stat: true, scope: 'stages' });
    expect(res.isError).toBe(false);
    expect(res.body.truncated).toBe(true);
    expect(res.body.nodes).toEqual(full.body.nodes.slice(0, res.body.nodes.length));
    expect(res.body.nodes.length).toBeLessThan(full.body.nodes.length);
    // The hint reads on in the omitted row's container; being the scope just read, its iteration.
    expect(res.body.truncationHint).toContain('get_run_overview({"stat":true,"scope":["stages[10]"]})');
    const next = await call(stagesRun({ overviewBudgetChars: budget }), 'get_run_overview', { stat: true, scope: 'stages[10]' });
    expect(next.body).toMatchObject({ truncated: false, nodes: [{ path: 'stages[10]/executor' }] });
  });

  it('[mcp-tool:workflow-tools-submit-result] validate_result and submit_result check the pinned node schema with the base status; no confirmNoChanges', async () => {
    const results = new PendingWorkflowResults();
    const ctx = runIn(() => {}, { results });
    results.register(workflowPinKey(dir, ctx.pin), {
      pin: ctx.pin,
      projectDir: dir,
      resultSchema: { type: 'object', required: ['summary'], properties: { summary: { type: 'string' } } },
    });
    const server = buildWorkflowToolsServer(ctx);
    const submit = server.tools?.find((t) => t.name === 'submit_result') as unknown as { inputSchema?: unknown };
    expect(JSON.stringify(submit?.inputSchema ?? {})).not.toContain('confirmNoChanges');

    const bad = await call(ctx, 'validate_result', { result: { status: 'done' } });
    expect(bad.isError).toBe(false);
    expect(bad.body.problems.length).toBeGreaterThanOrEqual(2);
    const good = await call(ctx, 'validate_result', { result: { status: 'finished', summary: 's' } });
    expect(good.body).toEqual({ problems: [] });
    expect(results.has('t')).toBe(false);

    // The tool resolves to the catalog row of submit_result, of the write class.
    const record = resolveHostToolRecord('submit_result', { server: 'workflow-tools', channel: 'internal' });
    expect(record?.name).toBe('submit_result');
    expect(operationClassOf(record)).toBe('write');

    // A result against the schema is the operation's answer, not a refusal.
    const refused = await call(ctx, 'submit_result', { result: { status: 'finished' } });
    expect(refused.isError).toBe(false);
    expect(refused.body.accepted).toBe(false);
    expect(refused.body.problems.length).toBeGreaterThan(0);
    const accepted = await call(ctx, 'submit_result', { result: { status: 'finished', summary: 's' } });
    expect(accepted.body).toEqual({ accepted: true });

    // A second valid result in the same turn is refused; the first one stays.
    const second = await call(ctx, 'submit_result', { result: { status: 'stopped-early', summary: 'other' } });
    expect(second.isError).toBe(true);
    expect(second.body.code).toBe('RESULT_ALREADY_SUBMITTED');
    expect(results.take('t')).toEqual({ node: 'builder', path: BUILDER_PATH, status: 'finished', result: { status: 'finished', summary: 's' } });

    // No loop holds the thread: nothing to hand the result to.
    const unheld = await call({ ...ctx, results: new PendingWorkflowResults() }, 'submit_result', { result: { status: 'finished', summary: 's' } });
    expect(unheld.isError).toBe(true);
    expect(unheld.body.code).toBe('NOT_FOUND');
  });

  it('[ac:ac-get-run-input-zwraca-tresc-artefaktu] get_run_input returns the input artifact as the run\'s start commit holds it', async () => {
    git(dir, 'init', '-q');
    const briefs = path.join(dir, '.claude4spec/briefs');
    fs.mkdirSync(briefs, { recursive: true });
    fs.writeFileSync(path.join(briefs, 'b.md'), '---\nimplemented: false\n---\n# Brief v1\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    const baseSha = git(dir, 'rev-parse', 'HEAD').trim();
    // After the start the brief changes in the tree and in a later commit: the tool still reads the start commit.
    fs.writeFileSync(path.join(briefs, 'b.md'), '---\nimplemented: true\n---\n# Brief v2\n');
    git(dir, 'commit', '-q', '-am', 'later');

    const ctx = runIn((f) => {
      f.baseSha = baseSha;
    });
    const res = await call(ctx, 'get_run_input');
    expect(res.isError).toBe(false);
    // The contract's answer (M36 `1qphdsdz`): no `content` at the top, the header with the kind's fields,
    // one window from the first line after the frontmatter, `truncated` always present.
    const startText = '---\nimplemented: false\n---\n# Brief v1\n';
    expect(res.body).toEqual({
      path: 'b.md',
      hash: hashContent(startText),
      frontmatter: { implemented: false },
      lines: 5,
      chars: startText.length,
      kind: 'briefs',
      projectId: 'code',
      baseSha,
      windows: [{ range: { start: 4, end: 5 }, content: '# Brief v1\n' }],
      truncated: false,
    });
    expect(res.body).not.toHaveProperty('content');

    // The hash is the start commit's: a change of the tree does not move it, and passing it back is accepted.
    fs.writeFileSync(path.join(briefs, 'b.md'), '---\nimplemented: true\n---\n# Brief v3\n');
    const again = await call(ctx, 'get_run_input', { hash: res.body.hash });
    expect(again.isError).toBe(false);
    expect(again.body.hash).toBe(res.body.hash);

    // A hash that does not match is the contract's CONTENT_CHANGED, carrying the current hash.
    const stale = await call(ctx, 'get_run_input', { hash: 'f'.repeat(64) });
    expect(stale.isError).toBe(true);
    expect(stale.body.code).toBe('CONTENT_CHANGED');
    expect(JSON.stringify(stale.body)).toContain(res.body.hash);

    // The contract's INVALID_ARGUMENT: one view only.
    const twoViews = await call(ctx, 'get_run_input', { stat: true, regex: 'brief' });
    expect(twoViews.isError).toBe(true);
    expect(twoViews.body.code).toBe(INVALID_ARGUMENT);

    // An artifact absent from the start commit is INPUT_NOT_FOUND.
    const missing = runIn((f) => {
      f.baseSha = baseSha;
      f.input = { kind: 'briefs', projectId: 'code', path: 'gone.md' };
    });
    const refused = await call(missing, 'get_run_input');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe(INPUT_NOT_FOUND);
  });

  it('[ac:ac-get-run-input-zwraca-ten-sam-hash-prz] get_run_input answers the same hash before and after the input artifact changes in the working tree', async () => {
    git(dir, 'init', '-q');
    const briefs = path.join(dir, '.claude4spec/briefs');
    fs.mkdirSync(briefs, { recursive: true });
    const startText = '---\nimplemented: false\n---\n# Brief at start\n';
    fs.writeFileSync(path.join(briefs, 'b.md'), startText);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    const baseSha = git(dir, 'rev-parse', 'HEAD').trim();
    const ctx = runIn((f) => {
      f.baseSha = baseSha;
    });

    const first = await call(ctx, 'get_run_input');
    expect(first.isError).toBe(false);
    const h = first.body.hash as string;
    expect(h).toBe(hashContent(startText));

    // The input changes in the working tree only (M36 `7ssg1zgg`): the hash stays the start commit's.
    fs.writeFileSync(path.join(briefs, 'b.md'), '---\nimplemented: true\n---\n# Brief edited in the tree\n');
    const afterEdit = await call(ctx, 'get_run_input');
    expect(afterEdit.isError).toBe(false);
    expect(afterEdit.body.hash).toBe(h);
    expect(afterEdit.body.windows).toEqual([{ range: { start: 4, end: 5 }, content: '# Brief at start\n' }]);
    expect(afterEdit.body.frontmatter).toEqual({ implemented: false });
    const pinnedAfterEdit = await call(ctx, 'get_run_input', { hash: h });
    expect(pinnedAfterEdit.isError).toBe(false);
    expect(pinnedAfterEdit.body.code).not.toBe('CONTENT_CHANGED');
    expect(pinnedAfterEdit.body.hash).toBe(h);

    // The change is committed too: still the start commit's hash and text, and `hash: H` is never refused.
    git(dir, 'commit', '-q', '-am', 'later');
    const afterCommit = await call(ctx, 'get_run_input', { hash: h });
    expect(afterCommit.isError).toBe(false);
    expect(afterCommit.body.code).not.toBe('CONTENT_CHANGED');
    expect(afterCommit.body.hash).toBe(h);
    expect(afterCommit.body.windows).toEqual([{ range: { start: 4, end: 5 }, content: '# Brief at start\n' }]);
  });

  it('[ac:ac-get-run-input-zwraca-tresc-artefaktu] get_run_input reads an input of another project of the workspace at the start commit', async () => {
    git(dir, 'init', '-q');
    const specDir = path.join(dir, 'spec');
    const codeDir = path.join(dir, 'code');
    fs.mkdirSync(path.join(specDir, '.claude4spec/briefs'), { recursive: true });
    fs.mkdirSync(codeDir, { recursive: true });
    fs.writeFileSync(path.join(specDir, '.claude4spec/briefs/x.md'), '# X at start\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    const baseSha = git(dir, 'rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(specDir, '.claude4spec/briefs/x.md'), '# X edited\n');

    const file = newWorkflowRunFile({
      id: 'r2',
      workflowProject: 'brief-implementation',
      source: { release: '1.0.0', releaseSha: 'abc' },
      input: { kind: 'briefs', projectId: 'spec', path: 'x.md' },
      createdBy: 'user',
      baseSha,
      settings: {},
    });
    writeWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(codeDir, '.claude4spec/workflow-runs') }, file);
    const res = await call(
      {
        threadId: 't',
        pin: { runPath: 'r2.json', node: 'planner', path: 'planner' },
        projectId: 'code',
        projectDir: codeDir,
        roots: projectRoots,
        projectDirOf: (id) => (id === 'spec' ? specDir : null),
      },
      'get_run_input',
    );
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('content');
    expect(res.body).toMatchObject({ kind: 'briefs', projectId: 'spec', path: 'x.md', baseSha, frontmatter: {}, truncated: false });
    expect(res.body.windows).toEqual([{ range: { start: 1, end: 2 }, content: '# X at start\n' }]);
  });

  it('[mcp-tool:workflow-tools-get-run-input] get_run_input takes the seven contract parameters: stat gives the outline, regex gives hits', async () => {
    git(dir, 'init', '-q');
    const briefs = path.join(dir, '.claude4spec/briefs');
    fs.mkdirSync(briefs, { recursive: true });
    const text = '---\ntitle: t\n---\n# Top\n\n<!-- anchor: alpha001 -->\n## Alpha\nfirst needle\n\n## Beta\nsecond line\n';
    fs.writeFileSync(path.join(briefs, 'b.md'), text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    const baseSha = git(dir, 'rev-parse', 'HEAD').trim();
    const ctx = runIn((f) => {
      f.baseSha = baseSha;
    });

    const stat = await call(ctx, 'get_run_input', { stat: true });
    expect(stat.isError).toBe(false);
    expect(stat.body).toMatchObject({ kind: 'briefs', projectId: 'code', baseSha, truncated: false });
    expect(stat.body).not.toHaveProperty('windows');
    type Entry = { heading: string; anchor?: string; range: { start: number; end: number }; children: Entry[] };
    const top = stat.body.outline as Entry[];
    expect(top.map((e) => e.heading)).toEqual(['Top']);
    const [alpha, beta] = top[0]!.children;
    expect(alpha).toMatchObject({ heading: 'Alpha', anchor: 'alpha001' });
    expect(beta!.heading).toBe('Beta');
    expect(beta).not.toHaveProperty('anchor');
    expect(top[0]).not.toHaveProperty('anchor');

    const hits = await call(ctx, 'get_run_input', { regex: 'need.e' });
    expect(hits.isError).toBe(false);
    expect(hits.body.truncated).toBe(false);
    expect(hits.body.hits).toHaveLength(1);
    expect(hits.body.hits[0]).toMatchObject({ line: 8, section: { range: alpha!.range, anchor: 'alpha001' } });

    const window = await call(ctx, 'get_run_input', { range: alpha!.range });
    expect(window.body.windows).toEqual([{ range: alpha!.range, content: text.split('\n').slice(alpha!.range.start - 1, alpha!.range.end).join('\n') }]);

    // The contract's pattern refusals name the tool the caller called, never get_brief (M36 n9qp5ja7).
    const across = await call(ctx, 'get_run_input', { query: 'a\nb' });
    expect(across.isError).toBe(true);
    expect(across.body.code).toBe('INVALID_ARGUMENT');
    expect(across.body.message).toContain('get_run_input');
    expect(across.body.message).not.toContain('get_brief');
    const long = await call(ctx, 'get_run_input', { regex: 'x'.repeat(MAX_PATTERN_CHARS + 1) });
    expect(long.body.code).toBe('INVALID_ARGUMENT');
    expect(long.body.message).toContain('get_run_input');
    expect(long.body.message).not.toContain('get_brief');
  });

  it('[mcp-tool:workflow-tools-get-run-input] get_run_input declares the seven parameters of the read contract', async () => {
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'get_run_input')!;
    expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(['hash', 'limit', 'offset', 'query', 'range', 'regex', 'stat']);
    expect(tool.inputSchema.required ?? []).toEqual([]);
    expect(Object.keys(GET_RUN_INPUT_INPUT_SCHEMA).sort()).toEqual(['hash', 'limit', 'offset', 'query', 'range', 'regex', 'stat']);
    expect((tool.inputSchema.properties as Record<string, { description?: string }>).hash!.description).toBe(
      '`hash` from an earlier response. If the content differs, the call is refused with CONTENT_CHANGED carrying the current hash.',
    );
    expect(tool.description).toBe(workflowTools.GET_RUN_INPUT_DESCRIPTION);
    expect(tool.description).toMatch(/so its `hash` never changes during the run\.$/);
  });

  /** A repository at `dir` with a start commit; returns its sha. */
  function startRepo(files: Record<string, string>): string {
    git(dir, 'init', '-q');
    for (const [p, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start', '-m', 'C4s-Workflow-Run: r1\nC4s-Step: start');
    return git(dir, 'rev-parse', 'HEAD').trim();
  }

  /** A commit of run `r1` of the whole tree with `C4s-Step: <step>`. */
  function stepCommit(step: string, files: Record<string, string>): void {
    for (const [p, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `step ${step}`, '-m', `C4s-Workflow-Run: r1\nC4s-Step: ${step}`);
  }

  const U0 = 'waves[0]/units[0]/review[0]/commit';
  const U1 = 'waves[0]/units[1]/review[0]/commit';

  /** Run `r1` at `baseSha` with instances of units 0 and 1, pinned to `pinPath`, held by a loop. */
  function scopedRun(baseSha: string, pinPath: string): WorkflowToolsContext {
    const results = new PendingWorkflowResults();
    const ctx = runIn(
      (f) => {
        f.baseSha = baseSha;
        f.nodes = {
          'waves[0]/units[0]/review[0]/builder': { status: 'done' },
          [U0]: { status: 'done' },
          'waves[0]/units[1]/review[0]/builder': { status: 'running' },
          [U1]: { status: 'done' },
        } as WorkflowRunFile['nodes'];
      },
      { results },
    );
    const pin = { ...ctx.pin, path: pinPath };
    results.register(workflowPinKey(dir, pin), { pin, projectDir: dir, resultSchema: { type: 'object' } });
    return { ...ctx, pin };
  }

  it('[ac:ac-get-run-diff-ze-scope-nie-pokazuje-zm] get_run_diff with scope leaves out the changes of the run\'s commits whose C4s-Step is not in scope — neither equal to it nor continuing it with `/` or `[` — also between two commits in scope', async () => {
    const baseSha = startRepo({ 'src/a.ts': 'a1\n', 'src/b.ts': 'b1\n' });
    stepCommit(U0, { 'src/a.ts': 'a2\n' });
    stepCommit(U1, { 'src/b.ts': 'b2\n', 'src/u1.ts': 'u1\n' });
    stepCommit(U0, { 'src/a.ts': 'a3\n', 'src/a2.ts': 'x\n' });
    // Uncommitted work of the current instance (unit 1).
    fs.writeFileSync(path.join(dir, 'src/wip.ts'), 'wip\n');
    const ctx = scopedRun(baseSha, 'waves[0]/units[1]/review[0]/builder');

    const u0 = await call(ctx, 'get_run_diff', { scope: 'waves[0]/units[0]' });
    expect(u0.isError).toBe(false);
    expect(u0.body.files).toEqual([
      { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 },
      { path: 'src/a2.ts', status: 'added', additions: 1, deletions: 0 },
    ]);
    expect(u0.body.diff).toContain('-a1');
    expect(u0.body.diff).toContain('+a3');
    expect(u0.body.diff).not.toContain('b2');
    expect(u0.body.diff).not.toContain('wip');

    // The current instance lies in unit 1: its commit and its uncommitted changes, nothing of unit 0.
    const u1 = await call(ctx, 'get_run_diff', { scope: 'waves[0]/units[1]', stat: true });
    expect(u1.body).toEqual({
      files: [
        { path: 'src/b.ts', status: 'modified', additions: 1, deletions: 1 },
        { path: 'src/u1.ts', status: 'added', additions: 1, deletions: 0 },
        { path: 'src/wip.ts', status: 'added', additions: 1, deletions: 0 },
      ],
    });

    // Without scope: everything since the base commit, the run file left out.
    const whole = await call(ctx, 'get_run_diff', { stat: true });
    expect(whole.body.files.map((f: { path: string }) => f.path)).toEqual(['src/a.ts', 'src/a2.ts', 'src/b.ts', 'src/u1.ts', 'src/wip.ts']);

    // A scope no instance of the run file lies in is refused; `units[1]` does not hold `units[10]`.
    const none = await call(ctx, 'get_run_diff', { scope: 'waves[3]' });
    expect(none.isError).toBe(true);
    expect(none.body.code).toBe(SCOPE_NOT_FOUND);
    expect(inRunScope('waves[0]/units[10]/builder', 'waves[0]/units[1]')).toBe(false);
    expect(inRunScope('waves[0]/units[1]/builder', 'waves[0]/units')).toBe(true);
  });

  it('[ac:ac-get-run-diff-ze-scope-stages-1-nie-zw] [ac:ac-get-run-diff-ze-scope-nie-pokazuje-zm] get_run_diff with scope "stages[1]" returns no commits of stages[10]/…, and "stages[10]" none of stages[1]/…', async () => {
    const baseSha = startRepo({ 'src/one.ts': 'o1\n', 'src/ten.ts': 't1\n' });
    stepCommit('stages[1]/builder', { 'src/one.ts': 'o2\n' });
    stepCommit('stages[10]/builder', { 'src/ten.ts': 't2\n', 'src/ten-new.ts': 'n\n' });
    stepCommit('stages[1]', { 'src/one-close.ts': 'c\n' });
    const results = new PendingWorkflowResults();
    const base = runIn(
      (f) => {
        f.baseSha = baseSha;
        f.nodes = {
          'stages[1]/builder': { status: 'done' },
          'stages[1]': { status: 'done' },
          'stages[10]/builder': { status: 'done' },
        } as WorkflowRunFile['nodes'];
      },
      { results },
    );
    const pin = { ...base.pin, path: 'stages[1]/builder' };
    results.register(workflowPinKey(dir, pin), { pin, projectDir: dir, resultSchema: { type: 'object' } });
    const ctx = { ...base, pin };

    const one = await call(ctx, 'get_run_diff', { scope: 'stages[1]', stat: true });
    expect(one.isError).toBe(false);
    expect(one.body.files).toEqual([
      { path: 'src/one-close.ts', status: 'added', additions: 1, deletions: 0 },
      { path: 'src/one.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);

    const ten = await call(ctx, 'get_run_diff', { scope: 'stages[10]', stat: true });
    expect(ten.isError).toBe(false);
    expect(ten.body.files).toEqual([
      { path: 'src/ten-new.ts', status: 'added', additions: 1, deletions: 0 },
      { path: 'src/ten.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);
  });

  it('[ac:ac-get-unit-diff-po-move-code-file-pokaz] get_run_diff called by a builder after move_code_file shows the moved file as renamed, with and without scope', async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n';
    const baseSha = startRepo({ 'src/old.ts': body });
    stepCommit(U0, { 'src/other.ts': 'o\n' });
    // `move_code_file`: the new path untracked, the old one deleted in the tree.
    fs.mkdirSync(path.join(dir, 'src/moved'), { recursive: true });
    fs.renameSync(path.join(dir, 'src/old.ts'), path.join(dir, 'src/moved/new.ts'));
    const ctx = scopedRun(baseSha, 'waves[0]/units[1]/review[0]/builder');

    const scoped = await call(ctx, 'get_run_diff', { scope: 'waves[0]/units[1]', stat: true });
    expect(scoped.isError).toBe(false);
    expect(scoped.body.files).toEqual([{ path: 'src/moved/new.ts', status: 'renamed', from: 'src/old.ts', additions: 0, deletions: 0 }]);

    const whole = await call(ctx, 'get_run_diff', {});
    expect(whole.body.files).toContainEqual({ path: 'src/moved/new.ts', status: 'renamed', from: 'src/old.ts', additions: 0, deletions: 0 });
    expect(whole.body.diff).toContain('rename from src/old.ts');

    // A rename committed in scope is `renamed` too.
    // Asked from an instance of unit 0, held by the loop like the first one, so unit 1 has no uncommitted part.
    stepCommit(U1, {});
    const u0Pin = { ...ctx.pin, path: 'waves[0]/units[0]/review[0]/builder' };
    ctx.results!.register(workflowPinKey(dir, u0Pin), { pin: u0Pin, projectDir: dir, resultSchema: { type: 'object' } });
    const committed = await call({ ...ctx, pin: u0Pin }, 'get_run_diff', {
      scope: 'waves[0]/units[1]',
      stat: true,
    });
    expect(committed.body.files).toEqual([{ path: 'src/moved/new.ts', status: 'renamed', from: 'src/old.ts', additions: 0, deletions: 0 }]);
  });
});
