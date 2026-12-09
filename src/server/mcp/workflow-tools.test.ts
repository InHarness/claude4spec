import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from '../workflows/run-file.js';
import { CONTEXT_TYPE_REGISTRY, rowOperationClasses } from '../services/context-types/registry.js';
import { turnServerNames } from '../services/turn-mcp-servers.js';
import { effectiveToolClass, gateServers } from '../operations/profile-gate.js';
import { PendingWorkflowResults, workflowPinKey } from '../workflows/role-results.js';
import type { WorkflowRunFile, WorkflowStepPin } from '../../shared/workflow-runs.js';
import * as workflowTools from './workflow-tools.js';
import { inRunScope } from '../workflows/run-diff.js';
import {
  buildWorkflowToolsServer,
  INPUT_NOT_FOUND,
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
 * all six tools for every `context-agent` node, outside the catalog.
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
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    expect(chat.servers).toContain(WORKFLOW_TOOLS_SERVER);
    expect(turnServerNames(chat, { parentThreadId: null }).has(WORKFLOW_TOOLS_SERVER)).toBe(false);
    expect(turnServerNames(chat, { parentThreadId: 'p', workflowStep: true }).has(WORKFLOW_TOOLS_SERVER)).toBe(true);
  });

  it('[section:vk0kul02] the tools have no catalog record and pass the profile gate', () => {
    for (const name of WORKFLOW_TOOLS) expect(effectiveToolClass(name, { server: WORKFLOW_TOOLS_SERVER }), name).toBeUndefined();
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', node: 'x', path: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const [gated] = gateServers(rowOperationClasses(CONTEXT_TYPE_REGISTRY.chat), [{ name: WORKFLOW_TOOLS_SERVER, server }]);
    expect(gated?.server.tools?.map((t) => t.name)).toEqual([...WORKFLOW_TOOLS]);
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

  it('[mcp-tool:workflow-tools-get-run-overview] answers the run without settings: cursor, node instances with lists and rounds, waiting, decisions, done', async () => {
    const ctx = runIn((f) => {
      f.cursor = BUILDER_PATH;
      f.nodes = {
        planner: { status: 'done', result: { status: 'finished', waves: [] }, attempt: 1 },
        waves: { status: 'running', items: [{ id: 'w1' }] },
        'waves[0]/units[1]/review': { status: 'running', round: 2 },
      };
      f.waiting = { at: 'gate', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'Go?' };
      f.decisions = [{ at: 'gate', question: 'Go?', answer: 'approve', answeredAt: '2026-01-01T00:00:00.000Z', answeredBy: 'user' }];
    });
    const res = await call(ctx, 'get_run_overview');
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('settings');
    expect(res.body).toEqual({
      workflow: 'brief-implementation',
      input: { kind: 'briefs', projectId: 'code', path: 'b.md' },
      cursor: BUILDER_PATH,
      nodes: {
        planner: { status: 'done', result: { status: 'finished', waves: [] } },
        waves: { status: 'running', items: [{ id: 'w1' }] },
        'waves[0]/units[1]/review': { status: 'running', round: 2 },
      },
      waiting: { at: 'gate', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'Go?' },
      decisions: [{ at: 'gate', question: 'Go?', answer: 'approve', answeredBy: 'user' }],
      done: false,
    });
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

    const refused = await call(ctx, 'submit_result', { result: { status: 'finished' } });
    expect(refused.body.accepted).toBe(false);
    expect(refused.body.problems.length).toBeGreaterThan(0);
    const accepted = await call(ctx, 'submit_result', { result: { status: 'finished', summary: 's' } });
    expect(accepted.body).toEqual({ accepted: true });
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
    expect(res.body).toEqual({ kind: 'briefs', projectId: 'code', path: 'b.md', content: '---\nimplemented: false\n---\n# Brief v1\n' });

    // An artifact absent from the start commit is INPUT_NOT_FOUND.
    const missing = runIn((f) => {
      f.baseSha = baseSha;
      f.input = { kind: 'briefs', projectId: 'code', path: 'gone.md' };
    });
    const refused = await call(missing, 'get_run_input');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe(INPUT_NOT_FOUND);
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
    expect(res.body.content).toBe('# X at start\n');
    expect(res.body.projectId).toBe('spec');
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
