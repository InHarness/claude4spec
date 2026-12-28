import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { REMOTE_RUNS_BLOCK } from './m55-runs.js';
import { turnToolCell, type ToolCell } from '../../../operations/profile-gate.js';

/**
 * 2.1.121 (M55, L16) — `<remote_runs>` (template `szablon-remote-runs`):
 * static text, emitted iff ≥ 1 runner-host record AND (2.2.8, `0mkhmlts`) the
 * turn has the cell `remote-runs:dispatch` (read from the mount's `toolCells`), placed
 * in the access band behind `<tooling>` / `<workspace_projects>` and before
 * `<agent_path_scope>`. The turn-level AC cases live in `routes/agent-turn.test.ts`.
 */

const host = { listEntities: () => [] } as unknown as ProjectPluginHost;

/** `run-tools` as the turn mounts it: each tool with its cell from the filter's `turnToolCell`. */
const RUN_TOOLS_WITH_CELLS = {
  name: 'run-tools',
  tools: ['run_remote', 'get_run', 'cancel_run'],
  toolCells: Object.fromEntries(
    ['run_remote', 'get_run', 'cancel_run'].flatMap((name) => {
      const cell = turnToolCell({ name }, { server: 'run-tools' });
      return cell ? [[name, cell] as const] : [];
    }),
  ) as Record<string, ToolCell>,
};

function build(overrides: Partial<SystemPromptInput>): string {
  return buildSystemPrompt({
    host,
    projectName: 'Shop',
    cwd: '/tmp/shop',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'chat',
    mcpInventory: [
      { name: 'c4s-tools', tools: ['ask'] },
      RUN_TOOLS_WITH_CELLS,
    ],
    workspaceName: 'acme',
    workspaceProjects: [{ id: 'billing', name: 'Billing' }],
    runnerHostCount: 1,
    agentPathScope: { allowedPaths: [], disallowedPaths: [], artifactDenyDirs: ['/tmp/shop/.claude4spec'], pageRootDirs: [] },
    ...overrides,
  });
}

describe('<remote_runs> (M55, 2.1.121)', () => {
  it('[entity:szablon-remote-runs] renders the template verbatim: a bare element, intro, then Starting, Reporting, Continuing, Never', () => {
    const out = build({});
    expect(out).toContain(REMOTE_RUNS_BLOCK);
    const lines = REMOTE_RUNS_BLOCK.split('\n');
    expect(lines[0]).toBe('<remote_runs>');
    expect(lines.at(-1)).toBe('</remote_runs>');
    expect(REMOTE_RUNS_BLOCK).not.toMatch(/\{[a-zA-Z_]+\}/);
    const heads = ['Starting', 'Reporting — only when asked', 'Continuing', 'Never'].map((h) => lines.indexOf(h));
    expect(heads.every((i) => i > 0)).toBe(true);
    expect([...heads].sort((a, b) => a - b)).toEqual(heads);
    expect(out).not.toContain('<remote_execution>');
  });

  it('[entity:szablon-remote-runs] points at the workspace Shadows screen, not at Releases', () => {
    expect(REMOTE_RUNS_BLOCK).toContain('accepts it on the workspace Shadows screen');
    expect(REMOTE_RUNS_BLOCK).toContain('the result can be reviewed on the workspace Shadows screen');
    expect(REMOTE_RUNS_BLOCK).not.toContain('Releases');
  });

  it('[entity:szablon-remote-runs] points at the Remote Run page with the full runId (2.1.127) and keeps the Remote runs screen in Reporting', () => {
    const lines = REMOTE_RUNS_BLOCK.split('\n');
    expect(lines).toContain(
      '  - Then give the full runId, never a shortened one, the host and any warnings, and hand the conversation back. The user follows the Remote Run on its page, /workspace/runs/<runId>, with the full runId in the path. Do not wait, and do not poll get_run.',
    );
    expect(REMOTE_RUNS_BLOCK).not.toContain('Then give the runId,');
    const reporting = lines.indexOf('Reporting — only when asked');
    expect(lines[reporting + 1]).toBe('  - The user sees the state on the workspace Remote runs screen without asking you.');
    expect(lines[reporting + 2]).toBe("  - Pass on get_run's state, outcome, reason and hints as returned, without reinterpreting them.");
  });

  it('[entity:szablon-remote-runs] 2.1.129: names a workflow by its Workflow project, runs only its latest release, passes settings on request and keeps a continuation on its parent\'s version', () => {
    const lines = REMOTE_RUNS_BLOCK.split('\n');
    expect(lines[2]).toBe(
      'A Remote Run executes workflows only, and only the latest release of a Workflow project. It does not take a prompt, and it does not run a draft.',
    );
    const starting = lines.indexOf('Starting');
    expect(lines.slice(starting + 1, starting + 5)).toEqual([
      "  - Only at the user's request: a workflow, named by the id of its Workflow project, with its artifact, or a continuation of an earlier Remote Run. If it is unclear which Workflow project or which artifact, ask.",
      "  - The plan attached to this thread is not a default. To execute it, start the plan-execution workflow whose Workflow project the user names, with that plan's path as the artifact.",
      "  - Pass settings only when the user asks for a value; the workflow's defaults apply otherwise.",
      '  - If the Workflow project has no release, say that it has to be released before it can run remotely; do not try another way.',
    ]);
    expect(REMOTE_RUNS_BLOCK).toContain('A continuation runs the same workflow version and settings as its parent.');
  });

  it('[entity:szablon-remote-runs] 2.1.149: the instruction only for a parent whose handoff runState is waiting; an interrupted Remote Run resumes without one', () => {
    const lines = REMOTE_RUNS_BLOCK.split('\n');
    expect(lines).toContain(
      '  - When continuing a Remote Run that is waiting on an answer, write the instruction so that the run completes on its own: answer what the run is waiting on, and leave out any step that waits for a human decision. The user reviews those decisions when accepting the result.',
    );
    const continuing = lines.indexOf('Continuing');
    expect(lines.slice(continuing + 1, continuing + 3)).toEqual([
      "  - Only a Remote Run with resultSha can be continued (fromRunId). Pass the user's answer or additions as the instruction only when the parent's handoff runState is waiting. An interrupted Remote Run, such as one stopped at its time limit, resumes without an instruction; the user can also continue it with the Continue button on the workspace Remote runs screen.",
      '  - A continuation runs the same workflow version and settings as its parent. For a Remote Run without a result, or when run_remote refuses the continuation, offer a new Remote Run instead.',
    ]);
  });

  it('stands behind <workspace_projects> and before <agent_path_scope>', () => {
    const out = build({});
    const at = (tag: string) => out.indexOf(`<${tag}`);
    expect(at('workspace_projects')).toBeGreaterThan(at('tooling'));
    expect(at('remote_runs')).toBeGreaterThan(at('workspace_projects'));
    expect(at('agent_path_scope')).toBeGreaterThan(at('remote_runs'));
  });

  it('stands behind <tooling> when <workspace_projects> does not render', () => {
    const out = build({ workspaceProjects: [] });
    expect(out).not.toContain('<workspace_projects');
    const at = (tag: string) => out.indexOf(`<${tag}`);
    expect(at('remote_runs')).toBeGreaterThan(at('tooling'));
    expect(at('agent_path_scope')).toBeGreaterThan(at('remote_runs'));
  });

  it('[section:0mkhmlts] run_remote carries the cell remote-runs:dispatch', () => {
    expect(RUN_TOOLS_WITH_CELLS.toolCells.run_remote).toEqual({ przedmiot: 'remote-runs', dzialanie: 'dispatch' });
  });

  it('[section:0mkhmlts] is absent with no runner-host record, even with remote-runs:dispatch', () => {
    expect(build({ runnerHostCount: 0 })).not.toContain('<remote_runs>');
    expect(build({ runnerHostCount: undefined })).not.toContain('<remote_runs>');
  });

  it('[section:0mkhmlts] is absent without remote-runs:dispatch, even with a runner-host record', () => {
    expect(build({ mcpInventory: [{ name: 'c4s-tools', tools: ['ask'] }] })).not.toContain('<remote_runs>');
    // The condition is the cell, not the server name: run-tools without its dispatch tool
    // (only the read companion), or without cells, gives no block.
    const getRunOnly = { name: 'run-tools', tools: ['get_run'], toolCells: { get_run: RUN_TOOLS_WITH_CELLS.toolCells.get_run! } };
    expect(build({ mcpInventory: [getRunOnly] })).not.toContain('<remote_runs>');
    expect(build({ mcpInventory: [{ name: 'run-tools', tools: ['run_remote', 'get_run', 'cancel_run'] }] })).not.toContain('<remote_runs>');
  });

  it('[section:0mkhmlts] a pin-mounted server proves no cell of the turn', () => {
    const pinned = { name: 'workflow-tools', tools: ['run_remote'], toolCells: { run_remote: RUN_TOOLS_WITH_CELLS.toolCells.run_remote! } };
    expect(build({ mcpInventory: [pinned] })).not.toContain('<remote_runs>');
  });

  it('is not part of the brief composition', () => {
    expect(build({ contextType: 'codebase_chat', brief: null })).not.toContain('<remote_runs>');
  });
});
