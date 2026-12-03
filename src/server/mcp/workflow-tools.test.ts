import { describe, expect, it } from 'vitest';
import { CONTEXT_TYPE_REGISTRY, rowOperationClasses } from '../services/context-types/registry.js';
import { turnServerNames } from '../services/turn-mcp-servers.js';
import { effectiveToolClass, gateServers } from '../operations/profile-gate.js';
import { PendingWorkflowResults, type WorkflowRoleThread } from '../workflows/role-results.js';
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
      expect(workflowToolsForRole(role(kind))).toEqual([...WORKFLOW_TOOLS]);
    }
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
    const server = buildWorkflowToolsServer({ threadId: 't', pin: { runPath: 'r.json', role: 'x' }, projectId: 'p', projectDir: '/p', roots });
    const [gated] = gateServers(rowOperationClasses(CONTEXT_TYPE_REGISTRY.chat), [{ name: WORKFLOW_TOOLS_SERVER, server }]);
    expect(gated?.server.tools?.map((t) => t.name)).toEqual(['get_my_step', 'validate_result', 'submit_result']);
  });

  it('[section:8icfbtzp] the server mounts the tools of the role the loop registered for the pin', () => {
    const results = new PendingWorkflowResults();
    const pin = { runPath: 'r.json', role: 'reviewer', stepId: 's1' };
    results.register('k', {
      decl: {} as never,
      role: role('step-assessing'),
      ctx: { projectId: 'p', projectDir: '/p', roots, repoRoot: '/p', input: { kind: 'plan', projectId: 'p', path: 'a.md' } },
      pin,
      snapshot: null,
      takeSnapshot: null,
    } as WorkflowRoleThread);
    expect(results.findByPin(pin, '/p')?.key).toBe('k');
    expect(results.findByPin({ ...pin, stepId: 's2' }, '/p')).toBeUndefined();
    expect(results.findByPin(pin, '/other')).toBeUndefined();
    const server = buildWorkflowToolsServer({ threadId: 't', pin, projectId: 'p', projectDir: '/p', roots, results });
    expect(server.tools?.map((t) => t.name)).toEqual([...WORKFLOW_TOOLS]);
  });
});
