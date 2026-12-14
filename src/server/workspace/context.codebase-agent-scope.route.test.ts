/**
 * 2.1.89 (rev-0001, round 3; M62 `m62ctxreg`, M05 `nn4361ab`) — the plugin
 * envelope's turn scope on a Codebase project. `MountContext.agentScope()` is
 * the scope an envelope's own LLM turn runs with. It is built by the real
 * `buildProjectContext`, and it must resolve against the project's capability
 * set, as the chat turn does. With `code-root`, the `sources` root (dir `.`,
 * `agentDirectFs: nie`) puts the project base on the deny-list of the envelope
 * turn too (soft deny rules; 2.1.167, M05 `gb3hn349`: never a hard sandbox).
 *
 * The context is not changed. The test only records the `MountContext` that
 * the context hands to `mountBackend`. The same file checks the Settings side:
 * 2.1.167 (M05 `gb3hn349`, dto `app-config-response`): `GET /config` carries no
 * `agent.hardSandboxRequired` — no project requires the hard sandbox any more.
 */
import fs from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { ProjectPluginHostImpl } from '../core/plugin-host/project-host.js';
import type { MountContext } from '../core/plugin-host/types.js';
import { baseOnDenyList } from '../services/agent-execution-scope.js';

async function contextOf(projectType: string): Promise<{ app: PluginTestApp; mount: MountContext }> {
  const seen: MountContext[] = [];
  const original = ProjectPluginHostImpl.prototype.mountBackend;
  const spy = vi.spyOn(ProjectPluginHostImpl.prototype, 'mountBackend').mockImplementation(function (
    this: ProjectPluginHostImpl,
    ctx: MountContext,
  ) {
    seen.push(ctx);
    return original.call(this, ctx);
  });
  try {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    const app = await createPluginTestApp([], { projectType });
    expect(seen).toHaveLength(1);
    return { app, mount: seen[0]! };
  } finally {
    spy.mockRestore();
  }
}

describe('MountContext.agentScope resolves against the project capability set (2.1.89, rev-0001)', () => {
  let codebase: { app: PluginTestApp; mount: MountContext };
  let spec: { app: PluginTestApp; mount: MountContext };

  beforeAll(async () => {
    codebase = await contextOf('codebase');
    spec = await contextOf('spec');
  }, 120_000);

  afterAll(async () => {
    await codebase?.app.cleanup();
    await spec?.app.cleanup();
  });

  it('[goal:codebase-type] a Codebase project envelope turn scope carries the sources root on its deny-list, with no hard sandbox switched on', () => {
    const cwd = fs.realpathSync(codebase.app.cwd);
    const scope = codebase.mount.agentScope();
    const deny = scope.disallowedPaths.map((p) => (fs.existsSync(p) ? fs.realpathSync(p) : p));
    expect(deny).toContain(cwd);
    expect(baseOnDenyList(deny, cwd)).toBe(true);
    expect(scope.architectureConfig.claude_sandbox.filesystem.denyRead).toEqual(scope.disallowedPaths);
    // [ac:ac-wywolanie-adaptera-w-turze-nie-niesie] the plugin envelope turn too.
    expect((scope.architectureConfig.claude_sandbox as { enabled?: unknown }).enabled).not.toBe(true);
    // Plan mode resolves the same paths: only the tool groups differ.
    expect(codebase.mount.agentScope({ planMode: true }).disallowedPaths).toEqual(scope.disallowedPaths);
  });

  it('[goal:codebase-type] a spec project envelope turn scope keeps the base off the deny-list (no code-root, no sources root)', () => {
    const cwd = fs.realpathSync(spec.app.cwd);
    const deny = spec.mount.agentScope().disallowedPaths.map((p) => (fs.existsSync(p) ? fs.realpathSync(p) : p));
    expect(baseOnDenyList(deny, cwd)).toBe(false);
  });

  it('[goal:codebase-type] 2.1.167: GET /config reports no hard-sandbox requirement, for a Codebase project and a spec project alike', async () => {
    const cb = await request(codebase.app.app).get(`${codebase.app.baseUrl}/config`);
    expect(cb.status).toBe(200);
    expect('hardSandboxRequired' in cb.body.agent).toBe(false);
    expect('hardSandbox' in cb.body.agent).toBe(false);
    const sp = await request(spec.app.app).get(`${spec.app.baseUrl}/config`);
    expect(sp.status).toBe(200);
    expect('hardSandboxRequired' in sp.body.agent).toBe(false);
    expect('hardSandbox' in sp.body.agent).toBe(false);
  });
});
