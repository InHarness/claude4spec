import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { projectMcpRouter, type McpProjectTargets, type McpTargetContext } from './mcp.js';
import { __resetMcpSessions } from '../mcp/http-mount.js';
import { bindProjectPerCall, type ExternalSurface, type ProjectCallTarget } from '../mcp/surface.js';
import { C4S_READER_TOOL_NAMES, createC4sReaderServer } from '../mcp/c4s-reader.js';
import { EXTERNAL_PROJECT_PARAM_DESCRIPTION } from '../mcp/tool-contract-text.js';
import { ProjectRemovedError } from '../workspace/context-cache.js';
import type { ProjectRecord } from '../workspace/types.js';
import type { CapturedMcpServer } from '../plugin-runtime/index.js';
import { getPage } from '../discovery/ops/pages.js';
import { PageSource } from '../discovery/page-source.js';
import { RootSet } from '../discovery/roots.js';
import type { DiscoveryCore } from '../discovery/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { Root } from '../../shared/types.js';
import { createTestApp, type TestApp } from '../../../tests/helpers/test-app.js';

/**
 * 2.1.167 (M12 `np1dkobs`, `olc5ibpt`) — the `project` parameter on the
 * PROJECT-BOUND mount `/api/projects/:id/mcp`.
 *
 * Driven by a REAL MCP client over a REAL HTTP listener, as
 * `tests/integration/api/mcp-over-http.test.ts` drives the mount: the claim is
 * about what a connected client sees and gets back, not about a helper.
 *
 * Project `A` is the one in the URL. Its type has `pages` and `entities` and NOT
 * `cross-project-read` — the external channel takes `project` regardless, with
 * no admissibility step. Project `B` has `pages` only, so its surface lacks the
 * entity tools: a call naming `B` for one of them answers `NOT_FOUND`, which
 * also proves the call was dispatched to B's own surface.
 */
describe('[ac:ac-klient-przypiety-do-projektu-a-ktoreg] [ac:ac-narzedzia-odczytu-zewnetrznego-mcp-pr] project-bound mount — `project` per call (2.1.167)', () => {
  let a: TestApp;
  let b: TestApp;
  let server: http.Server;
  let base: string;
  const open: Client[] = [];
  /** Every project the stub cache was asked for, by id, in order. */
  const asked: string[] = [];
  /** How the stub cache answers for one id; `undefined` = the project's context. */
  const failures = new Map<string, () => never>();

  const records: ProjectRecord[] = [
    { id: 'A', cwd: '/tmp/unused-a' },
    { id: 'B', cwd: '/tmp/unused-b' },
    { id: 'broken', cwd: '/tmp/unused-broken' },
    { id: 'gone', cwd: '/tmp/unused-gone' },
  ];

  function mountWith(targets: McpProjectTargets | undefined, prefix: string, app: express.Express): void {
    app.use(
      `/api/projects/A/${prefix}`,
      projectMcpRouter(
        '0.0.0-test',
        'A',
        (profile) => ({
          ...a.mcpSurfaceDeps(profile),
          projectId: 'A',
          // The pinned project's type: no `cross-project-read`.
          capabilities: new Set(['pages', 'entities']),
        }),
        targets,
      ),
    );
  }

  beforeAll(async () => {
    a = await createTestApp();
    b = await createTestApp();
    const targets: McpProjectTargets = {
      workspaceName: () => 'ws',
      projects: () => records,
      contextOf: async (project): Promise<McpTargetContext> => {
        asked.push(project.id);
        failures.get(project.id)?.();
        const capabilities = new Set(['pages']);
        return {
          capabilities,
          mcpSurfaceDeps: (profile) => ({ ...b.mcpSurfaceDeps(profile), projectId: project.id, capabilities }),
        };
      },
    };
    failures.set('broken', () => {
      throw new Error('config.json: unexpected token');
    });
    failures.set('gone', () => {
      throw new ProjectRemovedError('gone');
    });
    const app = express();
    app.use(express.json());
    mountWith(targets, 'mcp', app);
    // The same project without `targets` (a hand-built rig): only itself is reachable.
    mountWith(undefined, 'mcp-alone', app);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/A`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    a.cleanup();
    b.cleanup();
  });

  afterEach(async () => {
    for (const c of open.splice(0)) await c.close().catch(() => {});
    __resetMcpSessions();
    asked.length = 0;
  });

  async function connect(mount = 'mcp'): Promise<Client> {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/${mount}`)));
    open.push(client);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  }

  it('[ac:ac-deklaracja-narzedzia-c4s-reader-o-zas] [ac:ac-deklaracja-narzedzia-c4s-reader-o-zas-2] every c4s-reader tool on the mount lists `project` LAST, optional, with the records\' text', async () => {
    const { tools } = await (await connect()).listTools();
    for (const name of C4S_READER_TOOL_NAMES) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      const keys = Object.keys(tool!.inputSchema.properties ?? {});
      expect(keys[keys.length - 1], name).toBe('project');
      expect(tool!.inputSchema.properties!.project, name).toMatchObject({
        type: 'string',
        description: EXTERNAL_PROJECT_PARAM_DESCRIPTION,
      });
      expect(tool!.inputSchema.required ?? [], name).not.toContain('project');
    }
    // A workspace-scoped tool needs no project and takes none.
    const listProjects = tools.find((t) => t.name === 'list_projects');
    expect(Object.keys(listProjects?.inputSchema.properties ?? {})).not.toContain('project');
  });

  it('[entity:c4s-reader-overview] without `project` the call reads the project in the URL, never asking the cache', async () => {
    const client = await connect();
    const res = await call(client, 'overview', {});
    expect(res.isError).toBe(false);
    expect(res.body).toHaveProperty('types');
    // An entity tool exists in A: the default target is A's own surface.
    expect((await call(client, 'describe_types', {})).isError).toBe(false);
    // Naming the URL project explicitly is the same as omitting it.
    expect((await call(client, 'overview', { project: 'A' })).isError).toBe(false);
    expect(asked).toEqual([]);
  });

  it('[entity:c4s-reader-overview] naming another project reads THAT project, with no admissibility step although A lacks cross-project-read', async () => {
    const client = await connect();
    const res = await call(client, 'overview', { project: 'B' });
    expect(res.isError).toBe(false);
    expect(res.body).toHaveProperty('types');
    expect(asked).toEqual(['B']);
  });

  it('[entity:c4s-reader-describe-types] a tool the TARGET project\'s surface lacks answers NOT_FOUND; the same tool on the URL project still works', async () => {
    const client = await connect();
    const refused = await call(client, 'describe_types', { project: 'B' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('NOT_FOUND');
    expect(String(refused.body.error)).toContain("project 'B'");
    // The session stays usable: the next call, on A, answers.
    expect((await call(client, 'describe_types', {})).isError).toBe(false);
  });

  it('[entity:c4s-reader-get-page] an id outside the workspace answers PROJECT_NOT_IN_WORKSPACE with the list of ids', async () => {
    const res = await call(await connect(), 'get_page', { rootId: 'pages', path: 'a.md', project: 'Nope' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(String(res.body.error)).toContain("'Nope'");
    expect(String(res.body.error)).toContain('A, B, broken, gone');
    expect(asked).toEqual([]);
  });

  it('[entity:c4s-reader-list-pages] a project whose build fails answers PROJECT_BUILD_FAILED with the build error', async () => {
    const res = await call(await connect(), 'list_pages', { rootId: 'pages', project: 'broken' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('PROJECT_BUILD_FAILED');
    expect(String(res.body.error)).toContain('unexpected token');
  });

  it('[entity:c4s-reader-search-pages] a project detached while the call waited answers PROJECT_NOT_IN_WORKSPACE, not a failed build', async () => {
    const res = await call(await connect(), 'search_pages', { query: 'x', project: 'gone' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(String(res.body.error)).toContain('available ids');
  });

  it('[entity:c4s-reader-overview] a mount built without targets reaches only its own project: another id is PROJECT_NOT_IN_WORKSPACE', async () => {
    const client = await connect('mcp-alone');
    expect((await call(client, 'overview', {})).isError).toBe(false);
    const res = await call(client, 'overview', { project: 'B' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(String(res.body.error)).toContain('available ids: A');
  });
});

/**
 * 2.1.167 — `get_page`'s LOOSE input survives the per-call binding: a stale
 * `range` still reaches the TARGET project's core and is refused with
 * `INVALID_ARGUMENT`, and `project` itself never reaches the handler. Two real
 * page reads over two directories stand in for two projects.
 */
describe('[entity:c4s-reader-get-page] get_page bound per call — the loose schema kept (2.1.167)', () => {
  const dirs: string[] = [];
  let client: Client;

  function readerFor(label: string): CapturedMcpServer {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `c4s-reader-project-${label}-`));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pages', 'a.md'), `<!-- anchor: aaaa0001 -->\n# ${label}\n\nfrom ${label}\n`);
    const root: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
    const pages = new PageSource(dir, [root]);
    const roots = new RootSet([root]);
    const discovery = {
      getPage: (input: Parameters<DiscoveryCore['getPage']>[0]) => getPage(pages, roots, input),
    } as unknown as DiscoveryCore;
    return createC4sReaderServer({
      reader: {} as RawEntityReader,
      discovery,
      db: {} as Database.Database,
      projectDir: dir,
      packageVersion: 'test',
    });
  }

  function surfaceOf(captured: CapturedMcpServer): ExternalSurface {
    const tools = captured.tools as unknown as ExternalSurface['tools'];
    return {
      tools,
      byName: new Map(tools.map((t) => [t.name, t])),
      toolNames: tools.map((t) => t.name).sort(),
      scopeByName: new Map(tools.map((t) => [t.name, 'project' as const])),
    };
  }

  beforeAll(async () => {
    const own = surfaceOf(readerFor('A'));
    const other = surfaceOf(readerFor('B'));
    // The project-bound mount's resolution: absent `project` = the URL project.
    const resolve = async (project: string | undefined): Promise<ProjectCallTarget> => {
      const id = project ?? 'A';
      if (id === 'A') return { ok: true, projectId: 'A', surface: own };
      if (id === 'B') return { ok: true, projectId: 'B', surface: other };
      return { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: 'available ids: A, B' };
    };
    const bound = bindProjectPerCall(own, resolve);
    const mcp = new McpServer({ name: 't', version: '0' });
    const decl = bound.byName.get('get_page')!;
    mcp.registerTool('get_page', { description: decl.description, inputSchema: decl.inputSchema as never }, decl.handler as never);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '0.0.0' });
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    await client.close();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(args: Record<string, unknown>) {
    const res = await client.callTool({ name: 'get_page', arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  }

  it('[ac:ac-wywolanie-narzedzia-o-zasiegu-projekt] reads the URL project by default and the named project otherwise — with `project` of another project, that project\'s data, not the URL project\'s', async () => {
    const own = await call({ rootId: 'pages', path: 'a.md' });
    expect(own.isError).toBe(false);
    expect(JSON.stringify(own.body)).toContain('from A');
    const other = await call({ rootId: 'pages', path: 'a.md', project: 'B' });
    expect(other.isError).toBe(false);
    expect(JSON.stringify(other.body)).toContain('from B');
    expect(JSON.stringify(other.body)).not.toContain('from A');
  });

  it('[ac:ac-get-page-wywolane-z-parametrem-range] `range` together with `project` still ends in INVALID_ARGUMENT from the target\'s core', async () => {
    for (const project of [undefined, 'B']) {
      const res = await call({ rootId: 'pages', path: 'a.md', range: '1:2', ...(project ? { project } : {}) });
      expect(res.isError, String(project)).toBe(true);
      expect(res.body.code, String(project)).toBe('INVALID_ARGUMENT');
      expect(String(res.body.error), String(project)).toContain('no line window');
      expect(res.body).not.toHaveProperty('results');
    }
  });
});
