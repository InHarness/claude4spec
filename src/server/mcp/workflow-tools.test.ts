import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from '../workflows/run-file.js';
import type { WorkflowDeclaration } from '../workflows/declaration.js';
import { CONTEXT_TYPE_REGISTRY, rowOperationClasses } from '../services/context-types/registry.js';
import { turnServerNames } from '../services/turn-mcp-servers.js';
import { effectiveToolClass, gateServers } from '../operations/profile-gate.js';
import { PendingWorkflowResults } from '../workflows/role-results.js';
import type { WorkflowRole } from '../workflows/declaration.js';
import {
  buildWorkflowToolsServer,
  WORKFLOW_TOOLS,
  WORKFLOW_TOOLS_SERVER,
  workflowToolsForRole,
  workflowToolsMountCondition,
} from './workflow-tools.js';

/**
 * M66 — the `workflow-tools` server (M66 `vk0kul02`, `rj12047l`, `8icfbtzp`):
 * mounted only in a thread with `workflow_step_pin`, with the tools of the
 * pin's role kind, outside the catalog.
 */
const role = (kind: WorkflowRole['kind'], roleTools: string[] = []): WorkflowRole =>
  ({
    name: kind === 'writing' ? 'executor' : kind === 'planning' ? 'planner' : 'reviewer',
    kind,
    contextType: 'chat',
    pinnedArtifact: null,
    instructions: { kind: 'skill', slug: 's', mode: 'm' },
    roleTools,
    resultSchema: { snippet: 'x', validate: () => [] },
    verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
  }) as WorkflowRole;

const roots = { byKind: () => [], list: () => [] } as never;

describe('workflow-tools (M66)', () => {
  it('[section:rj12047l] every role gets get_my_step, validate_result and submit_result; assessing roles also get_run_overview and get_run_diff; `Narzędzia roli` adds on top', () => {
    expect(workflowToolsForRole(role('planning'))).toEqual(['get_my_step', 'validate_result', 'submit_result']);
    expect(workflowToolsForRole(role('writing'))).toEqual(['get_my_step', 'validate_result', 'submit_result']);
    for (const kind of ['step-assessing', 'whole-assessing'] as const) {
      expect(workflowToolsForRole(role(kind))).toEqual(['get_my_step', 'validate_result', 'submit_result', 'get_run_overview', 'get_run_diff']);
    }
    // 2.1.122 (M65 `1zgve19j`): `get_run_input` only through `Narzędzia roli`, in the `<tooling>` order.
    expect(workflowToolsForRole(role('planning', ['get_run_input', 'get_run_overview']))).toEqual([
      'get_my_step',
      'validate_result',
      'submit_result',
      'get_run_input',
      'get_run_overview',
    ]);
    expect(workflowToolsForRole(role('whole-assessing', ['get_run_input']))).toEqual([...WORKFLOW_TOOLS]);
    expect(workflowToolsForRole(role('writing', ['get_run_diff']))).toEqual(['get_my_step', 'validate_result', 'submit_result', 'get_run_diff']);
    expect(workflowToolsForRole(null)).toEqual(['get_my_step', 'validate_result', 'submit_result']);
  });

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

  it('[section:8icfbtzp] a thread pinned to a context-agent node instance mounts all six tools', () => {
    const results = new PendingWorkflowResults();
    const pin = { runPath: 'r.json', node: 'builder', path: 'units[0]/builder' };
    results.register('k', { pin, projectDir: '/p', resultSchema: { type: 'object' } });
    expect(results.findByPin(pin, '/p')?.key).toBe('k');
    expect(results.findByPin({ ...pin, path: 'units[1]/builder' }, '/p')).toBeUndefined();
    expect(results.findByPin(pin, '/other')).toBeUndefined();
    const server = buildWorkflowToolsServer({ threadId: 't', pin, projectId: 'p', projectDir: '/p', roots, results });
    expect(server.tools?.map((t) => t.name)).toEqual([
      'get_my_step',
      'validate_result',
      'submit_result',
      'get_run_input',
      'get_run_overview',
      'get_run_diff',
    ]);
    // Without a registration (no loop holds the thread) the set is the same.
    const unheld = buildWorkflowToolsServer({ threadId: 't', pin, projectId: 'p', projectDir: '/p', roots, results: new PendingWorkflowResults() });
    expect(unheld.tools?.map((t) => t.name)).toEqual([...WORKFLOW_TOOLS]);
  });

  it('[section:1zgve19j] 2.1.122: get_run_input answers the run\'s input and its content as the declaration\'s `Wejście.read` reads it; without a read it refuses', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-run-input-'));
    try {
      const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: '.claude4spec/workflow-runs' };
      const runRoots = { byKind: (k: string) => (k === 'workflow-runs' ? [runsRoot] : []), list: () => [runsRoot] } as never;
      const input = { kind: 'brief', projectId: 'code', path: 'b.md' };
      for (const [id, workflow] of [['r1', 'reading-flow'], ['r2', 'blind-flow']] as const) {
        writeWorkflowRunFile(
          { rootId: 'workflow-runs', dir: path.join(dir, '.claude4spec/workflow-runs') },
          newWorkflowRunFile({ id, workflow, input, createdBy: 'user', baseSha: 'abc', settings: {} }),
        );
      }
      const asked: unknown[] = [];
      const decl = (name: string, read?: (c: unknown) => unknown) =>
        ({
          workflow: { name, input: { kind: 'brief', project: 'current', ...(read ? { read } : {}) } },
          roles: [role('planning', ['get_run_input'])],
        }) as unknown as WorkflowDeclaration;
      const registry = new Map([
        ['reading-flow', decl('reading-flow', (c) => (asked.push(c), { body: '# Brief' }))],
        ['blind-flow', decl('blind-flow')],
      ]);
      const callInput = async (runPath: string) => {
        const server = buildWorkflowToolsServer({
          threadId: 't',
          pin: { runPath, role: 'planner' },
          projectId: 'code',
          projectDir: dir,
          roots: runRoots,
          results: new PendingWorkflowResults(),
          registry,
        });
        expect(server.tools?.map((t) => t.name)).toContain('get_run_input');
        const [ct, st] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'test-client', version: '0.0.0' });
        await server.server.connect(st);
        await client.connect(ct);
        const res = await client.callTool({ name: 'get_run_input', arguments: {} });
        const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
        return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
      };
      const ok = await callInput('r1.json');
      expect(ok.isError).toBe(false);
      expect(JSON.stringify(ok.body)).toContain('# Brief');
      expect(JSON.stringify(ok.body)).toContain('b.md');
      expect(asked).toEqual([{ projectId: 'code', projectDir: dir, input }]);
      const refused = await callInput('r2.json');
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.body)).toContain('RUN_INPUT_UNREADABLE');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
