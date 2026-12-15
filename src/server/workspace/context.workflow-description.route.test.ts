/**
 * 2.1.129 (M70 `3qm86zd4`, `oo6ingwv`, `eaej3gkh`) — the gate of M70 in a real
 * project context built by `buildProjectContext` (through the plugin-test
 * harness): the reader over the root of kind `workflow` exists only when M70 is
 * mounted (the `workflow` capability) and the registry has that root. Without
 * it there is no `/api/<project>/workflow-description` route and no
 * `workflow-description-tools` factory in the turn's deps; with it the route
 * answers `200` and the factory builds the server.
 *
 * No project type carries `workflow` yet, so the suite adds the capability to
 * the set the context settles (`settleProjectType`) — the same set the root
 * registry and `mounted('M70')` read. The deps of the agent turn are the ones
 * the context hands `threadsRouter`.
 */
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import type { AgentTurnDeps } from '../routes/agent-turn.js';

const state = vi.hoisted(() => ({
  addWorkflow: false,
  deps: [] as unknown[],
}));

vi.mock('./bootstrap.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bootstrap.js')>();
  return {
    ...actual,
    settleProjectType: (...args: Parameters<typeof actual.settleProjectType>) => {
      const resolved = actual.settleProjectType(...args);
      if (!state.addWorkflow) return resolved;
      return { ...resolved, capabilities: Object.freeze(new Set([...resolved.capabilities, 'workflow'])) };
    },
  };
});

vi.mock('../routes/threads.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/threads.js')>();
  return {
    ...actual,
    threadsRouter: (deps: Parameters<typeof actual.threadsRouter>[0]) => {
      state.deps.push(deps);
      return actual.threadsRouter(deps);
    },
  };
});

const DESCRIPTION = '{"$schema":"c4s-workflow/1"}';

async function contextOf(withWorkflow: boolean): Promise<{ app: PluginTestApp; deps: AgentTurnDeps }> {
  state.addWorkflow = withWorkflow;
  state.deps.length = 0;
  try {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    const app = await createPluginTestApp([], {
      beforeBuild: (cwd) => {
        const dir = path.join(cwd, '.claude4spec', 'workflow');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'workflow.json'), DESCRIPTION);
      },
    });
    expect(state.deps).toHaveLength(1);
    return { app, deps: state.deps[0] as AgentTurnDeps };
  } finally {
    state.addWorkflow = false;
  }
}

describe('M70 — the `workflow` capability gates the route and the tools in a project context (2.1.129)', () => {
  let without: { app: PluginTestApp; deps: AgentTurnDeps };
  let withWorkflow: { app: PluginTestApp; deps: AgentTurnDeps };

  beforeAll(async () => {
    without = await contextOf(false);
    withWorkflow = await contextOf(true);
  }, 120_000);

  afterAll(async () => {
    await without?.app.cleanup();
    await withWorkflow?.app.cleanup();
  });

  it('[ac:ac-w-projekcie-bez-mozliwosci-workflow-t] [section:oo6ingwv] without the `workflow` capability `/api/<project>/workflow-description` is 404 and the turn has no workflow-description-tools', async () => {
    const res = await request(without.app.app).get(`${without.app.baseUrl}/workflow-description`);
    expect(res.status).toBe(404);
    expect(without.deps.workflowDescriptionTools).toBeUndefined();
  });

  it('[ac:ac-w-projekcie-bez-mozliwosci-workflow-t] [entity:get-api-workflow-description] the same context with `workflow` answers 200 with the description and hands the turn the factory', async () => {
    const res = await request(withWorkflow.app.app).get(`${withWorkflow.app.baseUrl}/workflow-description`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['content', 'errors', 'hash', 'jsonError', 'planPinnedContextTypes']);
    expect(res.body.content).toBe(DESCRIPTION);
    expect(withWorkflow.deps.workflowDescriptionTools).toBeDefined();
    const server = withWorkflow.deps.workflowDescriptionTools!.build();
    expect(server.tools.map((t) => t.name)).toEqual(['get_workflow_description']);
  });
});
