import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestApp, type TestApp } from '../../helpers/test-app.js';
import { workspaceMcpRouter } from '../../../src/server/routes/mcp.js';
import { __resetMcpSessions } from '../../../src/server/mcp/http-mount.js';
import type { ChatContextType } from '../../../src/shared/entities.js';
import type { ProjectContext } from '../../../src/server/workspace/project-context.js';
import type { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import type { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import type { WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.1.89 (M12 `umup8tps`, L19 `Moduł wymaga`) on the WORKSPACE-bound mount —
 * ASSUMPTION:dev-0895. M12 exists only in a project whose type has `pages`: the
 * mount reads each project's capability set and never reaches one without it —
 * neither as the catalog it advertises nor as a call's target.
 */
describe('workspace-bound MCP mount: a project without `pages` has no External MCP (2.1.89)', () => {
  let noPages: TestApp;
  let spec: TestApp;
  let server: http.Server;
  let origin: string;
  const open: Client[] = [];

  type Result = { isError?: boolean; content: Array<{ type: string; text: string }> };
  const payload = (r: unknown) => JSON.parse((r as Result).content[0]!.text) as Record<string, unknown>;

  beforeAll(async () => {
    noPages = await createTestApp();
    spec = await createTestApp();
    const ctxOf = (app: TestApp, capabilities: Set<string>): ProjectContext =>
      ({
        capabilities,
        mcpSurfaceDeps: (profile: ChatContextType) => ({ ...app.mcpSurfaceDeps(profile), capabilities }),
        hasInFlightTurn: () => false,
        dispose: async () => {},
      }) as unknown as ProjectContext;
    const contexts = new Map<string, ProjectContext>([
      ['no-pages', ctxOf(noPages, new Set())],
      ['spec-1', ctxOf(spec, new Set(['pages', 'entities', 'briefs']))],
    ]);
    const cache = { get: async (p: { id: string }) => contexts.get(p.id)! } as unknown as ProjectContextCache;
    const mount = (name: string, ids: string[]) => {
      const workspace = { name, projects: ids.map((id) => ({ id, cwd: `/tmp/${id}` })) } as unknown as WorkspaceRecord;
      const registry = { getWorkspace: () => workspace } as unknown as WorkspaceRegistry;
      return workspaceMcpRouter({ registry, workspace, cache, packageVersion: '0.0.0-test' }) as express.Router;
    };
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    // The no-`pages` project is FIRST, so it would be the template without the gate.
    app.use('/mixed/mcp', mount('mixed', ['no-pages', 'spec-1']));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    noPages?.cleanup();
    spec?.cleanup();
  });

  afterEach(async () => {
    for (const c of open.splice(0)) await c.close().catch(() => {});
    __resetMcpSessions();
  });

  async function connect(path: string): Promise<Client> {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + path)));
    open.push(client);
    return client;
  }

  it('[goal:pages-capability] M12: a call targeting a project without `pages` is refused; the same call on a `pages` project runs', async () => {
    const client = await connect('/mixed/mcp?profile=chat');
    const refused = await client.callTool({ name: 'overview', arguments: { project: 'no-pages' } });
    expect(refused.isError).toBe(true);
    const body = payload(refused);
    expect(body.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(String(body.error)).toContain("'pages'");
    const ok = await client.callTool({ name: 'overview', arguments: { project: 'spec-1' } });
    expect(ok.isError).toBeFalsy();
  });

  it('[goal:pages-capability] M12: the advertised catalog is never composed from a project without `pages`, even as the compat default', async () => {
    const client = await connect('/mixed/mcp?profile=chat&project=no-pages');
    const listed = (await client.listTools()).tools.map((t) => t.name);
    // The catalog of the `pages` project: project-scoped tools are advertised.
    expect(listed).toContain('overview');
    // The compat default does not reach it either.
    const viaDefault = await client.callTool({ name: 'overview', arguments: {} });
    expect(payload(viaDefault).code).toBe('PROJECT_NOT_IN_WORKSPACE');
  });
});
