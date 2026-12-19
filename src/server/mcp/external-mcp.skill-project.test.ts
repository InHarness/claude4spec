import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { __resetMcpSessions, activeMcpSessionCount } from './http-mount.js';
import { mcpChannelProfilesFor } from '../operations/profiles.js';

/**
 * 2.1.77 (M12 `ikg2bklu`, Odczyt możliwości) — the external MCP connection of a
 * `skill` project (no `briefs`, no `entities`), driven by a REAL MCP client over
 * a REAL HTTP listener on the project mount `/api/projects/<id>/mcp`, against a
 * `spec` control. Without `entities` the `chat` catalog carries no entity
 * operation. 2.1.121 (M12 `ecawzsbr`): the channel table has three rows (`chat`,
 * `pages_reader` — 2.1.176, formerly `ask` — and `patch`) — a value outside it
 * (`ask` included) is refused at set-up everywhere. 2.1.151
 * (M12 `ecawzsbr`): `codebase_chat` (the code chat, which lives only in a code
 * project) is in no project's table, so a handshake naming it is refused.
 */
describe('external MCP of a `skill` project (2.1.77)', () => {
  let skill: PluginTestApp;
  let spec: PluginTestApp;
  let skillServer: http.Server;
  let specServer: http.Server;
  let skillUrl: string;
  let specUrl: string;
  const open: Client[] = [];

  const listen = async (t: PluginTestApp): Promise<[http.Server, string]> => {
    const server = http.createServer(t.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return [server, `http://127.0.0.1:${(server.address() as AddressInfo).port}${t.baseUrl}/mcp`];
  };

  beforeAll(async () => {
    skill = await createPluginTestApp([], { projectType: 'skill' });
    spec = await createPluginTestApp([]);
    [skillServer, skillUrl] = await listen(skill);
    [specServer, specUrl] = await listen(spec);
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => skillServer?.close(() => resolve()));
    await new Promise<void>((resolve) => specServer?.close(() => resolve()));
    await skill?.cleanup();
    await spec?.cleanup();
  });

  afterEach(async () => {
    for (const c of open.splice(0)) await c.close().catch(() => {});
    __resetMcpSessions();
  });

  async function connect(url: string): Promise<Client> {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    open.push(client);
    return client;
  }

  const initialize = (url: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } },
      }),
    });

  it('the project table (2.2.8, M44 `tug9fzdn`): a row of the closed table is there when the value\'s own row is in the project registry; never `codebase_chat`', () => {
    // `chat` and `pages_reader` require `pages`; `patch` requires `pages` and `patches`.
    expect(mcpChannelProfilesFor(new Set(['pages', 'patches']))).toEqual(['chat', 'pages_reader', 'patch']);
    expect(mcpChannelProfilesFor(new Set(['pages', 'plans', 'patches', 'briefs']))).toEqual(['chat', 'pages_reader', 'patch']);
    expect(mcpChannelProfilesFor(new Set(['pages']))).toEqual(['chat', 'pages_reader']);
    // The module requires `pages`: without it no profile of the table exists.
    expect(mcpChannelProfilesFor(new Set())).toEqual([]);
    expect(mcpChannelProfilesFor(new Set(['sources', 'briefs', 'commands']))).toEqual([]);
    expect(mcpChannelProfilesFor(new Set(['pages', 'sources', 'briefs']))).not.toContain('codebase_chat' as never);
  });

  it('[ac:ac-polaczenie-zewnetrznego-mcp-z-profile] a connection of the external MCP with the profile `codebase_chat` is refused at set-up, before any catalog — in a `skill` and in a `spec` project alike', async () => {
    for (const url of [skillUrl, specUrl]) {
      const before = activeMcpSessionCount();
      const res = await initialize(`${url}?profile=codebase_chat`);
      expect(res.status, url).toBe(400);
      const body = (await res.json()) as { error: { data: { code: string }; message: string } };
      expect(body.error.data.code).toBe('VALIDATION');
      expect(body.error.message).toContain('codebase_chat');
      // Refused before anything was set up: no session, no session id, no catalog.
      expect(res.headers.get('mcp-session-id')).toBeNull();
      expect(activeMcpSessionCount()).toBe(before);
    }
    // `chat` sets up in both; `patch` (degenerating to `chat`) too — both have `pages`.
    for (const url of [skillUrl, specUrl]) {
      const chat = await connect(`${url}?profile=chat`);
      expect((await chat.listTools()).tools.length).toBeGreaterThan(0);
      const patch = await connect(`${url}?profile=patch`);
      const names = (await patch.listTools()).tools.map((t) => t.name);
      expect(names.length).toBeGreaterThan(0);
      // No threadless brief mount: no brief tool on any profile (`brief-tools-*-explicit` are gone).
      for (const gone of ['get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version']) {
        expect(names, gone).not.toContain(gone);
      }
    }
  });

  it('[ac:m12-chat-profile-without-entity-tools] in a `skill` project `tools/list` of the external MCP connection in the profile `chat` does not contain the tool `describe_entity_type`', async () => {
    const client = await connect(`${skillUrl}?profile=chat`);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('describe_entity_type');
    // Nor any other entity operation: reads, writes, tags, DTO links.
    for (const name of [
      'describe_types',
      'get_entities',
      'list_entities',
      'search_entities',
      'create_entities',
      'list_tags',
      'create_tag',
      'tag_entity',
      'find_references',
      'link_dto',
    ]) {
      expect(names, name).not.toContain(name);
    }
    // The page reads stay.
    expect(names).toEqual(expect.arrayContaining(['overview', 'get_page', 'get_sections', 'check_consistency']));
    // Control: the `spec` project's `chat` catalog carries it.
    const control = await connect(`${specUrl}?profile=chat`);
    expect((await control.listTools()).tools.map((t) => t.name)).toContain('describe_entity_type');
  });
});
