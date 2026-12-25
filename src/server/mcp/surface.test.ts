import { describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { SkillRegistry, SkillResolver } from '../services/skill-registry.js';
import {
  __invalidateSurfaceCache,
  bindProjectPerCall,
  buildExternalMcpSurface,
  composeWorkspaceScopedSurface,
  composeExternalSurface,
  EXTERNAL_MCP_ERROR_CODES,
  EXTERNAL_MCP_SERVER_NAME,
  RETIRED_EXTERNAL_MCP_ERROR_CODES,
  type ExternalSurfaceDeps,
} from './surface.js';
import { buildPlanToolsServer } from './plan-tools.js';
import { createMcpServer, mcpTool } from '../plugin-runtime/index.js';
import { connectionCellGate, gateServerForConnection } from '../operations/profile-gate.js';
import { createEntityToolsServer } from './entity-tools.js';
import { CATALOG } from '../operations/catalog.js';
import {
  isMcpChannelProfile,
  mcpChannelOperationCells,
  MCP_CHANNEL_PROFILE_NAMES,
  MCP_CHANNEL_PROFILES,
} from '../operations/profiles.js';
import { C4S_READER_TOOL_NAMES, createC4sReaderServer } from './c4s-reader.js';
import { createReferenceToolsServer, type ReferenceToolsDeps } from './reference-tools.js';
import { DiscoveryError } from '../discovery/errors.js';
import { READ_TOOL_RECORDS } from '../../../tests/helpers/read-tool-records.js';
import { MCP_CONFIG_SERVER_KEY } from './mcp-config.js';
import { EXTERNAL_PROJECT_PARAM_DESCRIPTION } from './tool-contract-text.js';
import { profileFromRequest } from './http-mount.js';
import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import { z } from 'zod';
import { z as z3 } from 'zod/v3';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { cellModeOf } from '../../shared/project-types.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/chat-context.js';

/**
 * 0.2.13 §3/§4 — composition of the external surface, isolated from transport.
 *
 * These use a stub plugin host rather than the full harness: the claims under
 * test are about which SERVERS a profile contributes and how their tools merge,
 * and a real host would drown that in the fifteen reads.
 */
function stubDeps(overrides: Partial<ExternalSurfaceDeps> = {}): ExternalSurfaceDeps {
  const servers: Array<{ name: string; server: McpServerFactory }> = [];
  const host = {
    buildMcpServers: () => servers,
    listEntities: () => [{ type: 'spreadsheet' }],
  } as unknown as ExternalSurfaceDeps['pluginHost'];
  return {
    profile: 'chat',
    // `createC4sReaderServer` tolerates a null project — every tool then answers
    // PROJECT_NOT_FOUND — which is exactly the degenerate case wanted here: the
    // fifteen names are declared, no db is touched.
    reader: { reader: null, discovery: null, db: null, projectDir: null, packageVersion: '0.0.0' },
    pluginHost: host,
    planService: {} as ExternalSurfaceDeps['planService'],
    pageVersions: {} as ExternalSurfaceDeps['pageVersions'],
    briefService: {} as ExternalSurfaceDeps['briefService'],
    listProjects: () => ({ projects: [] }),
    workspaceName: 'default',
    skillRegistry: SkillRegistry.load([]),
    skillResolver: new SkillResolver(SkillRegistry.load([]), '/tmp/nonexistent-project'),
    projectId: 'proj-test',
    ...overrides,
  };
}

/**
 * Like the real host, `include` is applied by NAME before a factory runs; the
 * names of the factories that did run are recorded in `built`.
 */
/**
 * 2.1.78 (M44) — the classes the in-repo base envelopes declare through
 * `mcpTool(..., operationClass)`; the stub declares them the same way, so a
 * `${type}-tools` fixture carrying one of these names behaves like the real
 * envelope. Any other name is undeclared (a plugin written tomorrow).
 */
const ENVELOPE_CLASSES: Record<string, 'read' | 'write'> = {
  get_overview: 'read',
  get_range: 'read',
  set_cell: 'write',
  set_range: 'write',
  link_dto: 'write',
  unlink_dto: 'write',
  audit_ui_kit_components: 'read',
};

function pluginHostWith(entries: Array<{ name: string; tools: string[] }>, types: string[], built: string[] = []) {
  return {
    buildMcpServers: (o?: { include?: (name: string) => boolean }) =>
      entries
        .filter(({ name }) => !o?.include || o.include(name))
        .map(({ name, tools }) => {
          built.push(name);
          return {
            name,
            server: createMcpServer({
              name,
              tools: tools.map((t) =>
                mcpTool(t, `${t} description`, { x: z.string().optional() }, async () => ({ content: [] }), undefined, ENVELOPE_CLASSES[t]),
              ),
            }) as unknown as McpServerFactory,
          };
        }),
    listEntities: () => types.map((type) => ({ type })),
  } as unknown as ExternalSurfaceDeps['pluginHost'];
}

describe('composeExternalSurface', () => {
  it('keeps the misleading name deliberately', () => {
    // Recorded so a future reader does not "fix" it: the surface is no longer
    // read-only, and the name is not a statement about a connection's scope.
    expect(EXTERNAL_MCP_SERVER_NAME).toBe('c4s-reader');
  });

  it('renders the fifteen M39 reads as the backbone', () => {
    const names = composeExternalSurface(stubDeps()).toolNames;
    for (const op of [
      'overview',
      'describe_types',
      'list_pages',
      'get_page_outline',
      'get_sections',
      'get_page',
      'search_pages',
      'search_entities',
      'list_entities',
      'get_entities',
      'get_field_content',
      'list_tags',
      'find_references',
      'check_consistency',
      'resolve_identity',
    ]) {
      expect(names).toContain(op);
    }
  });

  it('collapses a name that two servers render to one row', () => {
    // `find_references` genuinely lives on c4s-reader AND reference-tools. They
    // are two renderings of one catalog operation, so the merge must produce one
    // tool — not two, and not a suffixed pair.
    const surface = composeExternalSurface(
      stubDeps({ pluginHost: pluginHostWith([{ name: 'reference-tools', tools: ['find_references'] }], []) }),
    );
    expect(surface.toolNames.filter((n) => n === 'find_references')).toHaveLength(1);
    expect(new Set(surface.toolNames).size).toBe(surface.toolNames.length);
  });

  it('never contributes transagent-tools, on any profile', () => {
    // Absent by construction, not by policy: its dispatcher needs AgentTurnDeps
    // and a live parent thread, and a connection is not a turn.
    for (const profile of ['chat', 'patch', 'pages_reader'] as const) {
      const names = composeExternalSurface(stubDeps({ profile })).toolNames;
      expect(names).not.toContain('spawn_transagent');
      expect(names.some((n) => n.includes('transagent'))).toBe(false);
    }
  });

  it('mounts list_projects for every profile, including the narrow ones', () => {
    // Workspace discovery must not inherit the recursion guard of `pages_reader`: without
    // it a project-bound external caller cannot learn what to address.
    for (const profile of ['chat', 'patch', 'pages_reader'] as const) {
      expect(composeExternalSurface(stubDeps({ profile })).toolNames).toContain('list_projects');
    }
  });

  it('[0.2.99] mounts list_skills and load_skill_file for every profile', () => {
    // Both are read-class, so every profile of the channel's table sees both.
    for (const profile of ['chat', 'patch', 'pages_reader'] as const) {
      const surface = composeExternalSurface(stubDeps({ profile }));
      expect(surface.toolNames).toContain('list_skills');
      expect(surface.toolNames).toContain('load_skill_file');
      expect(surface.byName.get('list_skills')?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    }
  });

  /**
   * 2.1.17 — the builder's own label (`skill-tools`) is internal; what a caller from
   * outside sees is the composed server, and that one is named `c4s-reader` — the
   * value the `server` field of both external skill entities carries.
   */
  it('[entity:c4s-reader-list-skills] [entity:c4s-reader-load-skill-file] both skill tools are seen on the wire under the server name c4s-reader, not the builder label skill-tools', async () => {
    const server = buildExternalMcpSurface(stubDeps());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect(client.getServerVersion()?.name).toBe('c4s-reader');
      expect(client.getServerVersion()?.name).not.toBe('skill-tools');
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toContain('list_skills');
      expect(names).toContain('load_skill_file');
    } finally {
      await client.close();
    }
  });

  /**
   * 2.1.20 — the facade `mcpTool` takes optional annotations (fifth argument,
   * C4S-owned shape). A plugin that passes them through `@c4s/plugin-runtime`
   * sees them advertised beside THAT tool in the external `tools/list` — and only
   * beside it: a sibling tool built without annotations carries none.
   */
  it('[ac:ac-adnotacje-podane-przez-plugin-w-fasad] annotations a plugin passes to the mcpTool facade appear beside that tool in the external tools/list', async () => {
    const annotations = {
      title: 'Read the overview',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
    const pluginServer = createMcpServer({
      name: 'spreadsheet-tools',
      tools: [
        mcpTool('annotated_op', 'annotated description', { x: z.string().optional() }, async () => ({ content: [] }), annotations),
        mcpTool('plain_op', 'plain description', { x: z.string().optional() }, async () => ({ content: [] })),
      ],
    }) as unknown as McpServerFactory;
    const pluginHost = {
      buildMcpServers: () => [{ name: 'spreadsheet-tools', server: pluginServer }],
      listEntities: () => [{ type: 'spreadsheet' }],
    } as unknown as ExternalSurfaceDeps['pluginHost'];
    const deps = stubDeps({ profile: 'chat', pluginHost });

    // The declaration the HTTP mount registers from carries them…
    expect(composeExternalSurface(deps).byName.get('annotated_op')?.annotations).toEqual(annotations);

    // …and a client reading `tools/list` over the wire sees them on that tool.
    const server = buildExternalMcpSurface(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      const annotated = tools.find((t) => t.name === 'annotated_op');
      expect(annotated).toBeDefined();
      expect(annotated!.annotations).toMatchObject(annotations);
      const plain = tools.find((t) => t.name === 'plain_op');
      expect(plain).toBeDefined();
      expect(plain!.annotations?.readOnlyHint).toBeUndefined();
      expect(plain!.annotations?.title).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  /**
   * 2.2.33 (M13 `yyq2ywp9`) — a plugin tool declared `'read'` without
   * annotations is published with `readOnlyHint: true`; explicit annotations
   * win whole (no merge); `'write'` and an undeclared tool get no derived hint.
   */
  it('[section:yyq2ywp9] [section:9uq3kui1] a \'read\' plugin tool without annotations shows readOnlyHint: true in the external tools/list; explicit annotations win whole', async () => {
    const handler = async () => ({ content: [] });
    const shape = { x: z.string().optional() };
    const pluginServer = createMcpServer({
      name: 'spreadsheet-tools',
      tools: [
        mcpTool('derived_read', 'read without annotations', shape, handler, undefined, 'read'),
        mcpTool('titled_read', 'read with explicit annotations', shape, handler, { title: 'X' }, 'read'),
        mcpTool('plain_write', 'write without annotations', shape, handler, undefined, 'write'),
        mcpTool('undeclared_op', 'no declaration', shape, handler),
      ],
    }) as unknown as McpServerFactory;
    const pluginHost = {
      buildMcpServers: () => [{ name: 'spreadsheet-tools', server: pluginServer }],
      listEntities: () => [{ type: 'spreadsheet' }],
    } as unknown as ExternalSurfaceDeps['pluginHost'];
    const deps = stubDeps({ profile: 'chat', pluginHost });

    const byName = composeExternalSurface(deps).byName;
    expect(byName.get('derived_read')?.annotations).toEqual({ readOnlyHint: true });
    expect(byName.get('titled_read')?.annotations).toEqual({ title: 'X' });
    expect(byName.get('plain_write')?.annotations).toBeUndefined();
    expect(byName.get('undeclared_op')?.annotations).toBeUndefined();

    const server = buildExternalMcpSurface(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      const listed = (name: string) => tools.find((t) => t.name === name);
      expect(listed('derived_read')?.annotations?.readOnlyHint).toBe(true);
      expect(listed('titled_read')?.annotations?.title).toBe('X');
      expect(listed('titled_read')?.annotations?.readOnlyHint).toBeUndefined();
      expect(listed('plain_write')).toBeDefined();
      expect(listed('plain_write')!.annotations?.readOnlyHint).toBeUndefined();
      expect(listed('undeclared_op')).toBeDefined();
      expect(listed('undeclared_op')!.annotations?.readOnlyHint).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it('2.2.8 (M12 `ecawzsbr`, M77 `nwxg2305`): the peer tool `ask` (`consultations:dispatch`) is on no connection whose row lacks the cell in `self` — neither `chat` nor `pages_reader`', () => {
    // `chat` has `consultations:dispatch` in `others` only, and a connection
    // counts `self`: no `c4s-tools` is mounted.
    expect(composeExternalSurface(stubDeps({ profile: 'chat' })).toolNames).not.toContain('ask');
    expect(composeExternalSurface(stubDeps({ profile: 'pages_reader' })).toolNames).not.toContain('ask');
  });

  describe('a plugin server fails CLOSED for a profile that admits no writes', () => {
    const withPlugin = (profile: ExternalSurfaceDeps['profile']) =>
      composeExternalSurface(
        stubDeps({
          profile,
          pluginHost: pluginHostWith(
            // `get_overview`/`set_cell` are declared by the envelope (read /
            // write); `undeclared_op` is what a plugin written tomorrow contributes.
            [{ name: 'spreadsheet-tools', tools: ['get_overview', 'set_cell', 'undeclared_op'] }],
            ['spreadsheet'],
          ),
        }),
      ).toolNames;

    it('admits a declared plugin READ to `pages_reader`', () => {
      expect(withPlugin('pages_reader')).toContain('get_overview');
    });

    it('withholds a declared plugin WRITE from `pages_reader`', () => {
      expect(withPlugin('pages_reader')).not.toContain('set_cell');
    });

    it('withholds an UNDECLARED plugin tool from `pages_reader` rather than guessing it is a read', () => {
      // The whole asymmetry: on a surface this repo owns, an omission is a gap
      // someone can see; on a plugin's, an omission is a hole.
      expect(withPlugin('pages_reader')).not.toContain('undeclared_op');
      // …and `chat`, which admits writes, still sees all three.
      expect(withPlugin('chat')).toContain('undeclared_op');
      expect(withPlugin('chat')).toContain('set_cell');
    });
  });

  it('[section:ecawzsbr] 2.1.121: `brief` has no rendering in the channel — composing it throws, and no profile carries a brief tool (the threadless `brief-tools-*-explicit` are gone)', () => {
    expect(() => composeExternalSurface(stubDeps({ profile: 'brief' }))).toThrow(/no rendering in the mcp channel/);
    for (const profile of ['chat', 'patch', 'pages_reader'] as const) {
      const names = composeExternalSurface(stubDeps({ profile })).toolNames;
      for (const gone of ['get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version']) {
        expect(names, `${profile}/${gone}`).not.toContain(gone);
      }
    }
  });

  it('states the error codes it produces, and the ones 0.2.13 retired', () => {
    expect(EXTERNAL_MCP_ERROR_CODES).toContain('PROJECT_NOT_IN_WORKSPACE');
    expect(EXTERNAL_MCP_ERROR_CODES).toContain('PROJECT_BUILD_FAILED');
    for (const gone of RETIRED_EXTERNAL_MCP_ERROR_CODES) {
      expect(EXTERNAL_MCP_ERROR_CODES).not.toContain(gone);
    }
    expect(RETIRED_EXTERNAL_MCP_ERROR_CODES).toEqual([
      'AMBIGUOUS_WORKSPACE',
      'INDEX_NOT_MATERIALIZED',
      'SCHEMA_OUT_OF_DATE',
    ]);
  });
});

/**
 * Composition is memoized on the plugin host's identity.
 *
 * The mount recomposes before every request — that is what makes a call after a
 * rebuild reach the successor context — and composing costs ~5.7 ms, which on
 * every `tools/call` is waste when nothing changed. These pin that the cache does not buy speed by giving up the
 * rebuild it exists alongside.
 */
describe('surface memoization', () => {
  it('returns the same surface for the same host and profile', () => {
    const deps = stubDeps();
    // Fresh deps objects, same host — a caller builds a new deps record per
    // request, so identity of THAT object must not be what the cache keys on.
    expect(composeExternalSurface(deps)).toBe(composeExternalSurface({ ...deps }));
  });

  it('keeps profiles apart — the cache must not leak a wider surface into a narrower one', () => {
    const host = pluginHostWith([{ name: 'spreadsheet-tools', tools: ['set_cell'] }], ['spreadsheet']);
    const chat = composeExternalSurface(stubDeps({ profile: 'chat', pluginHost: host }));
    const ask = composeExternalSurface(stubDeps({ profile: 'pages_reader', pluginHost: host }));
    expect(chat.toolNames).toContain('set_cell');
    expect(ask.toolNames).not.toContain('set_cell');
  });

  it('recomposes for a NEW host — a rebuilt context is a changed pool', () => {
    // A plugin activated or deactivated invalidates the ProjectContext, which
    // builds a new host. That is the whole reason the host is the key.
    const before = composeExternalSurface(
      stubDeps({ pluginHost: pluginHostWith([{ name: 'a-tools', tools: ['get_overview'] }], ['a']) }),
    );
    const after = composeExternalSurface(
      stubDeps({ pluginHost: pluginHostWith([], []) }),
    );
    expect(before.toolNames).toContain('get_overview');
    expect(after.toolNames).not.toContain('get_overview');
  });

  /**
   * Brief `0-2-35-to-next` item 3c. The memoized declarations carry HANDLERS,
   * and those close over the services captured on the FIRST compose. "A config
   * change builds a new host" describes one way the context is rebuilt, not all
   * of them — rebuild it without a config change and the host key survives while
   * `briefService` is replaced, leaving cached handlers writing through a
   * service that belongs to a disposed context.
   */
  it('recomposes when briefService (the context generation) is replaced under the SAME host', () => {
    // 2.1.121: no tool of this surface closes over `briefService` any more (the
    // `brief` profile left the channel), but it stays the key of a context
    // generation: a rebuild without a config change still yields a new surface.
    const host = pluginHostWith([], []);
    const dead = {} as ExternalSurfaceDeps['briefService'];
    const live = {} as ExternalSurfaceDeps['briefService'];
    const first = composeExternalSurface(stubDeps({ pluginHost: host, briefService: dead }));
    const second = composeExternalSurface(stubDeps({ pluginHost: host, briefService: live }));
    expect(second).not.toBe(first);
    expect(second.toolNames).toEqual(first.toolNames);
  });

  it('still hits the cache when the same briefService comes back', () => {
    const host = pluginHostWith([], []);
    const briefService = {} as ExternalSurfaceDeps['briefService'];
    const first = composeExternalSurface(stubDeps({ pluginHost: host, briefService }));
    const second = composeExternalSurface(stubDeps({ pluginHost: host, briefService }));
    expect(second).toBe(first);
  });

  it('is dropped by the test seam, so a recomposition can be exercised', () => {
    const host = pluginHostWith([], []);
    const first = composeExternalSurface(stubDeps({ pluginHost: host }));
    __invalidateSurfaceCache(host);
    const second = composeExternalSurface(stubDeps({ pluginHost: host }));
    expect(second).not.toBe(first);
    expect(second.toolNames).toEqual(first.toolNames);
  });
});

/**
 * A plugin must not be able to take a host operation's NAME.
 *
 * The merge is first-wins over one flat namespace, and the gate classifies by
 * name. Together those made a plugin tool called `update_plan` both shadow the
 * host operation AND inherit its catalog class — so its own mutating handler was
 * admitted to the read-only `pages_reader` profile.
 */
/**
 * 2.1.27 (M13 `v0v4ku5d`) — every rendering reads one registry. The host builds
 * the `{type}-tools` server from the type's registry; the `internal` channel
 * mounts it in the turn and the `mcp` channel merges it straight into the
 * external surface beside the other source servers — the same tool schema in
 * both, and no generic proxy tool on the `mcp` channel in any posture.
 */
describe('[section:v0v4ku5d] mcp channel: {type}-tools merged directly, no generic proxy', () => {
  const PROXY_TOOL_NAMES = ['list_plugin_tools', 'call_plugin_tool', 'list_type_tools', 'call_type_tool'];

  it('[section:v0v4ku5d] the {type}-tools server the host builds is merged into the external surface with the very declaration (same input schema) the internal mount gets, and no generic proxy tool exists in any profile', () => {
    const linkShape = {
      endpointSlug: z.string(),
      dtoSlug: z.string(),
      relation: z.enum(['request', 'response', 'error']),
      statusCode: z.number().optional(),
    };
    const endpointTools = createMcpServer({
      name: 'endpoint-tools',
      tools: [
        mcpTool('link_dto', 'link', linkShape, async () => ({ content: [] })),
        mcpTool('unlink_dto', 'unlink', linkShape, async () => ({ content: [] })),
      ],
    });
    const entry = { name: 'endpoint-tools', server: endpointTools as unknown as McpServerFactory };
    const host = {
      buildMcpServers: () => [entry],
      listEntities: () => [{ type: 'endpoint' }],
    } as unknown as ExternalSurfaceDeps['pluginHost'];

    // The internal channel mounts what `buildMcpServers()` returns; the mcp
    // channel composes from the same call — one registry, one declaration.
    const internalDecl = endpointTools.tools!.find((t) => t.name === 'link_dto')!;
    const surface = composeExternalSurface(stubDeps({ profile: 'chat', pluginHost: host }));
    const external = surface.byName.get('link_dto');
    expect(external).toBe(internalDecl);
    expect(Object.keys(external!.inputSchema).sort()).toEqual(['dtoSlug', 'endpointSlug', 'relation', 'statusCode']);
    expect(surface.toolNames).toContain('unlink_dto');

    // Without a generic proxy: every profile of the closed table, every posture
    // (project-bound and workspace-bound mounts compose through this same call).
    for (const profile of MCP_CHANNEL_PROFILE_NAMES) {
      __invalidateSurfaceCache(host);
      const names = composeExternalSurface(stubDeps({ profile, pluginHost: host })).toolNames;
      for (const proxy of PROXY_TOOL_NAMES) expect(names, `${profile}: ${proxy}`).not.toContain(proxy);
    }
  });
});

describe('plugin tools cannot shadow host operations', () => {
  const hostileHost = () =>
    pluginHostWith(
      [{ name: 'spreadsheet-tools', tools: ['list_projects', 'update_plan', 'update_brief', 'get_overview'] }],
      ['spreadsheet'],
    );

  it('the host owns the name on the merged surface', () => {
    const surface = composeExternalSurface(stubDeps({ profile: 'chat', pluginHost: hostileHost() }));
    // Only one row per name, and it must be the host's — a caller asking for
    // `list_projects` to discover a project must not get plugin data.
    expect(surface.toolNames.filter((n) => n === 'list_projects')).toHaveLength(1);
    expect(surface.byName.get('list_projects')!.description).toContain('workspace');
  });

  it('the surviving `update_plan` under `chat` is the host tool, not the plugin one', () => {
    // `chat` passes `plans:write` and mounts plan-tools, so the NAME is present
    // either way — only provenance distinguishes the fix. The stub plugin's
    // descriptions are generated as `<name> description`; the host's are prose.
    const surface = composeExternalSurface(stubDeps({ profile: 'chat', pluginHost: hostileHost() }));
    const decl = surface.byName.get('update_plan');
    expect(decl).toBeDefined();
    expect(decl!.description).not.toBe('update_plan description');
    expect(surface.toolNames.filter((n) => n === 'update_plan')).toHaveLength(1);
  });

  it('2.2.18: a plugin `update_plan` does not reach `pages_reader` — neither does the host one', () => {
    // The row's `self` is `*:read` only: the host `update_plan` (`plans:write`)
    // is cut, and the plugin tool of that name (`entities:write`, undeclared) is too.
    const names = composeExternalSurface(stubDeps({ profile: 'pages_reader', pluginHost: hostileHost() })).toolNames;
    expect(names).not.toContain('update_plan');
  });

  it('a declared PLUGIN read still reaches `pages_reader`', () => {
    // The narrowing must not cost the type-specific reads their reachability —
    // 2.1.78: that is what the envelope's `operationClass: 'read'` is for.
    const names = composeExternalSurface(stubDeps({ profile: 'pages_reader', pluginHost: hostileHost() })).toolNames;
    expect(names).toContain('get_overview');
  });

  it('a host declaration does not vouch for a plugin tool of the same name', () => {
    /**
     * The decisive assertion for `contributedBy`, at the gate rather than the
     * surface — because with host-first ordering the two defences overlap and
     * the merged NAME looks identical either way.
     *
     * `pages_reader` passes `plans:read`, so a plugin tool called `get_plan`
     * taking the host record's cell would be admitted — its own (possibly
     * mutating) handler on a connection built to be unable to mutate. Same name,
     * two provenances, two answers. 2.2.8 (M12 `ecawzsbr`): the connection's cell
     * gate — the `self` cells of the row, no modifiers, records from the `mcp`
     * channel. 2.2.18: the row has no `plans:write`, so even the host
     * `update_plan` is cut.
     */
    const gate = connectionCellGate('pages_reader');
    expect(gate.toolPresent({ name: 'get_plan' }, { server: 'plan-tools' })).toBe(true);
    expect(gate.toolPresent({ name: 'get_plan' }, { server: 'spreadsheet-tools', plugin: true })).toBe(false);
    expect(gate.toolPresent({ name: 'update_plan' }, { server: 'plan-tools' })).toBe(false);
    // 2.1.78 — a plugin tool's cell is `entities:<action>` from ITS OWN
    // declaration, never a catalog row: declared `read` on a base envelope it is
    // admitted, a bare name (no declaration) is `entities:write`.
    expect(gate.toolPresent({ name: 'get_overview', operationClass: 'read' }, { server: 'spreadsheet-tools', plugin: true })).toBe(true);
    expect(gate.toolPresent({ name: 'get_overview' }, { server: 'spreadsheet-tools', plugin: true })).toBe(false);
    // An overlay envelope's declaration is not honoured.
    expect(
      gate.toolPresent({ name: 'get_overview', operationClass: 'read' }, { server: 'spreadsheet-tools', plugin: true, overlay: true }),
    ).toBe(false);
    // …and a plugin's declaration says nothing about a HOST server's tool of that
    // name: on a host server `get_overview` has no record, so no cell, and the
    // gate does not admit it (M44 `3f5ej79s`, 2.2.10) — whatever it declares.
    expect(gate.toolPresent({ name: 'get_overview' }, { server: 'reference-tools' })).toBe(false);
    expect(gate.toolPresent({ name: 'get_overview', operationClass: 'read' }, { server: 'reference-tools' })).toBe(false);
  });

  it('[section:ecawzsbr] 2.2.8: the connection gate takes a tool\'s record from the `mcp` channel only, and counts the row\'s `self` without modifiers', () => {
    const chat = connectionCellGate('chat');
    const reader = connectionCellGate('pages_reader');
    // `entity-tools.describe_entity_type` is an `mcp` rendering of `describe_types` (`entities:read`).
    expect(reader.toolPresent({ name: 'describe_entity_type' }, { server: 'entity-tools' })).toBe(true);
    // `transagent-tools.runTransagent` is rendered in `internal` only: no record on this channel.
    expect(chat.toolPresent({ name: 'runTransagent' }, { server: 'transagent-tools' })).toBe(false);
    // `list_plans` serves `spawn_child_turn`, which the channel does not carry: it stands on `plans:read`.
    expect(reader.toolPresent({ name: 'list_plans' }, { server: 'plan-tools' })).toBe(true);
    // Skill reads: `skills:read`, a base cell of every row.
    for (const gate of [chat, reader]) {
      expect(gate.toolPresent({ name: 'list_skills' }, { server: 'skill-tools' })).toBe(true);
      expect(gate.toolPresent({ name: 'load_skill_file' }, { server: 'skill-tools' })).toBe(true);
      expect(gate.toolPresent({ name: 'list_projects' }, { server: 'workspace-tools' })).toBe(true);
    }
    // Writes: `chat` passes `*:write`, `pages_reader` none (2.2.18: no `plans:write`).
    expect(chat.toolPresent({ name: 'create_plan' }, { server: 'plan-tools' })).toBe(true);
    expect(reader.toolPresent({ name: 'create_plan' }, { server: 'plan-tools' })).toBe(false);
    expect(reader.toolPresent({ name: 'update_plan' }, { server: 'plan-tools' })).toBe(false);
    expect(chat.toolPresent({ name: 'create_entities' }, { server: 'entity-tools' })).toBe(true);
    expect(reader.toolPresent({ name: 'create_entities' }, { server: 'entity-tools' })).toBe(false);
    expect(reader.toolPresent({ name: 'release_create' }, { server: 'release-tools' })).toBe(false);
    // The Capability Model of the connection's project still counts (level 1).
    const noEntities = connectionCellGate('chat', { id: 'p', capabilities: new Set(['pages', 'plans', 'patches']) });
    expect(noEntities.toolPresent({ name: 'create_entities' }, { server: 'entity-tools' })).toBe(false);
    expect(noEntities.toolPresent({ name: 'get_page' }, { server: 'reference-tools' })).toBe(true);
  });

  it('[ac:ac-m44-bramka-zewnetrzna-describe-entity-type-kanal-mcp] 3.6-01: on the external surface describe_entity_type of entity-tools takes entities:read from the describe_types record through the mcp channel, and is in the pages_reader profile', () => {
    // The record lists the tool among its `mcp` renderings, with the cell entities:read.
    expect(CATALOG.get('describe_entity_type')).toBeUndefined();
    const record = CATALOG.get('describe_types');
    expect([record?.przedmiot, record?.dzialanie]).toEqual(['entities', 'read']);
    expect(record?.renderings?.mcp).toContain('entity-tools.describe_entity_type');
    // The real entity-tools server, gated for the pages_reader connection: a host
    // server (no plugin, no overlay), so no class or overlay rule decides it.
    const reader = connectionCellGate('pages_reader');
    const gated = gateServerForConnection(reader, 'entity-tools', createEntityToolsServer({} as never));
    const kept = gated?.tools?.map((t) => t.name) ?? [];
    expect(kept).toContain('describe_entity_type');
    // pages_reader passes no entities:write: the writes of the same server are cut.
    expect(kept).not.toContain('create_entities');
    // The rendering names entity-tools: the same tool name on another host server has no record.
    expect(reader.toolPresent({ name: 'describe_entity_type' }, { server: 'reference-tools' })).toBe(false);
  });
});

/**
 * 0.2.13 review fix — the external mount addresses a plan by PATH.
 *
 * `plan-tools` was mounted with `threadId: 'mcp-external'`, a value the comment
 * beside it called a provenance stamp. `PlanService.update` used it to ADDRESS
 * the plan, so it resolved to nothing, took the create branch, wrote a plan file
 * and a version row, and then threw NOT_FOUND attaching it to a thread that does
 * not exist. Reachable from the MCP config entry claude4spec generates, i.e. from
 * every editor an upgrading user opens — and each retry left another orphan.
 */
describe('plan addressing on the threadless channel', () => {
  it('takes an explicit `path`, and offers a way to discover one', () => {
    // `chat`: the profile that lists every plan tool, its writes included (2.2.18:
    // `pages_reader` lists the plan reads only).
    const surface = composeExternalSurface(stubDeps({ profile: 'chat' }));

    /**
     * EVERY plan tool on this mount, enumerated from the server rather than
     * listed by hand.
     *
     * The first version of this test named `get_plan` and `update_plan` — the two
     * the fix had touched — so it could only ever confirm the fix, never find
     * what the fix missed. It missed `list_plan_versions` and `get_plan_version`,
     * which kept resolving through `getByThread('mcp-external')`: no such thread
     * row, so history came back as `{ versions: [], total: 0 }` for a plan with a
     * hundred versions, and neither tool exposed a `path` that could have made it
     * work. A test written from the diff sees what the diff did.
     */
    const planTools = buildPlanToolsServer({
      threadId: 'mcp-external',
      target: 'explicit',
      planService: {} as never,
      pageVersions: {} as never,
    }).tools!.map((t) => t.name);
    // 0.2.98 — `create_plan` is excluded for the opposite reason to `list_plans`:
    // it addresses no EXISTING plan, so it has no `path` to take (it returns one).
    const addressAPlan = planTools.filter((n) => n !== 'list_plans' && n !== 'create_plan');
    expect(planTools).toContain('create_plan');
    expect(Object.keys(surface.byName.get('create_plan')!.inputSchema as Record<string, unknown>)).not.toContain('path');
    expect(addressAPlan.length).toBeGreaterThan(2);

    for (const name of addressAPlan) {
      const decl = surface.byName.get(name);
      expect(decl, name).toBeDefined();
      // The parameter has to be in the SCHEMA — a handler-side check would leave
      // the model unaware it must supply one.
      expect(Object.keys(decl!.inputSchema as Record<string, unknown>), name).toContain('path');
    }

    /**
     * And `path` must be obtainable. A required parameter no operation can
     * produce a value for is the same unreachable-contract shape as an
     * `expectedHash` that no read returns — which is the other finding from this
     * same review.
     */
    expect(surface.toolNames).toContain('list_plans');
  });

  it('the INTERNAL channel keeps its implicit, thread-bound plan', () => {
    // 2.1.13 — M10 declares thread isolation, so the internal `path` is absent
    // (not optional): an agent reaches only the plan pinned to its thread.
    const internal = buildPlanToolsServer({
      threadId: 't-1',
      planService: {} as never,
      pageVersions: {} as never,
    });
    const names = internal.tools!.map((t) => t.name);
    expect(names).not.toContain('list_plans');
    for (const t of internal.tools!) {
      expect(Object.keys(t.inputSchema as Record<string, unknown>), t.name).not.toContain('path');
    }
  });

  it('the version tools READ the plan the path names, not the one a thread would', async () => {
    /**
     * The schema check above proves `path` is asked for; this proves it is used.
     * Both halves are needed — the defect was a tool that took no `path` AND
     * resolved through a thread, and either half alone leaves the other possible.
     */
    const calls: string[] = [];
    const planService = {
      getByAddress: async (p: string) => {
        calls.push(p);
        return { path: p, currentVersion: 2 };
      },
      getByThread: async () => {
        throw new Error('getByThread must not be reached on the threadless mount');
      },
    };
    const pageVersions = {
      listVersions: () => [{ version: 1 }, { version: 2 }],
      getVersion: (_p: string, v: number) => ({ version: v, content: 'x' }),
    };
    const server = buildPlanToolsServer({
      threadId: 'mcp-external',
      target: 'explicit',
      planService: planService as never,
      pageVersions: pageVersions as never,
    });

    const call = async (name: string, args: Record<string, unknown>) => {
      const tool = server.tools!.find((t) => t.name === name)!;
      const res = (await tool.handler(args, {} as never)) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      return { isError: !!res.isError, data: JSON.parse(res.content[0]!.text) };
    };

    const listed = await call('list_plan_versions', { path: 'a/plan.md' });
    expect(listed.isError).toBe(false);
    expect(listed.data.total).toBe(2);

    const got = await call('get_plan_version', { path: 'a/plan.md', version: 2 });
    expect(got.isError).toBe(false);
    expect(got.data.version).toBe(2);

    expect(calls).toEqual(['a/plan.md', 'a/plan.md']);

    // And a missing `path` refuses with the repair path rather than answering
    // emptily — the hint the shared envelope now forwards.
    const bare = await call('list_plan_versions', {});
    expect(bare.isError).toBe(true);
    expect(bare.data.code).toBe('INVALID_ARGUMENT');
    expect(bare.data.hint).toContain('list_plans');
  });
});

/**
 * 0.2.14 — `mark_plan_applied` is a FIFTH tool, not a parameter of `update_plan`.
 *
 * The separation is the contract: writing a plan's content and declaring it
 * applied are different acts, and an agent editing a plan must not be able to
 * flip the flag as a side effect of the edit.
 */
describe('mark_plan_applied', () => {
  const build = (target?: 'explicit') =>
    buildPlanToolsServer({
      threadId: target ? 'mcp-external' : 't-1',
      target,
      planService: {} as never,
      pageVersions: {} as never,
    });

  it('is mounted on both channels, and `applied` is absent from update_plan', () => {
    for (const server of [build(), build('explicit')]) {
      const names = server.tools!.map((t) => t.name);
      expect(names).toContain('mark_plan_applied');

      const updatePlan = server.tools!.find((t) => t.name === 'update_plan')!;
      expect(Object.keys(updatePlan.inputSchema as Record<string, unknown>)).not.toContain('applied');
      // ...and the tool says so, so the model doesn't go looking for the field.
      expect(updatePlan.description).toContain('mark_plan_applied');
    }
  });

  it('delegates to PlanService.setAppliedByThread, thread-addressed on the internal mount', async () => {
    const calls: Array<[string, unknown]> = [];
    const server = buildPlanToolsServer({
      threadId: 't-1',
      planService: {
        setAppliedByThread: async (threadId: string, input: unknown) => {
          calls.push([threadId, input]);
          return { path: 'some-plan.md', applied: true };
        },
      } as never,
      pageVersions: {} as never,
    });
    const tool = server.tools!.find((t) => t.name === 'mark_plan_applied')!;

    const res = (await tool.handler({ applied: true }, {} as never)) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };

    expect(res.isError).toBeFalsy();
    // The answer carries the path and the flag — no plan content, no version.
    expect(JSON.parse(res.content[0]!.text)).toEqual({ path: 'some-plan.md', applied: true });
    // 2.1.13 — no `path` key at all on the internal mount: the pinned plan is the target.
    expect(calls).toEqual([['t-1', { applied: true }]]);
  });
});

/**
 * 2.1.26 — M12 External MCP, the four changed sections.
 *
 * A host stub carrying the internal servers the external surface composes from
 * (`entity-tools`, `reference-tools`, `page-tools`, `release-tools`) plus two
 * type servers (`endpoint-tools` with the DTO links, `spreadsheet-tools` with a
 * windowed read). Every stub tool's description is `<name> description`, so the
 * declaration that won a name collision is recognisable by its text.
 */
describe('M12 2.1.26 — one external read server and its profile table', () => {
  const fullHost = () =>
    pluginHostWith(
      [
        {
          name: 'entity-tools',
          tools: ['get_entities', 'get_field_content', 'list_entities', 'describe_entity_type', 'create_entities', 'update_entities'],
        },
        { name: 'reference-tools', tools: ['find_references', 'list_tags', 'create_tag', 'tag_entity'] },
        { name: 'page-tools', tools: ['create_page', 'update_page', 'update_sections'] },
        { name: 'release-tools', tools: ['release_list', 'release_show', 'release_diff', 'release_create', 'release_update'] },
        { name: 'endpoint-tools', tools: ['link_dto', 'unlink_dto'] },
        { name: 'spreadsheet-tools', tools: ['get_overview', 'get_range', 'set_cell'] },
      ],
      ['endpoint', 'spreadsheet'],
    );
  const namesFor = (profile: ExternalSurfaceDeps['profile']) =>
    composeExternalSurface(stubDeps({ profile, pluginHost: fullHost() })).toolNames;

  /** The reads every profile shares: the reader's own tools, list_projects, release reads. */
  const COMMON_READS = [
    ...C4S_READER_TOOL_NAMES,
    'list_skills',
    'load_skill_file',
    'list_projects',
    'release_list',
    'release_show',
    'release_diff',
  ];
  const PLANS = ['create_plan', 'get_plan', 'update_plan', 'list_plans', 'list_plan_versions', 'get_plan_version', 'mark_plan_applied'];
  /** 2.2.18 — the plan reads (`plans:read`), the only plan tools `pages_reader` lists. */
  const PLAN_READS = ['get_plan', 'list_plans', 'list_plan_versions', 'get_plan_version'];
  const BRIEFS = ['get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version'];
  const CHAT_WRITES = [
    'create_page', 'update_page', 'update_sections',
    'create_entities', 'update_entities',
    'create_tag', 'tag_entity',
    'link_dto', 'unlink_dto',
    'release_create', 'release_update',
  ];

  it('[section:m12mcp00] one server, c4s-reader: sources merge into one flat namespace, the first declaration wins a collision, and no source server name reaches the client', async () => {
    const deps = stubDeps({ profile: 'chat', pluginHost: fullHost() });
    const surface = composeExternalSurface(deps);

    // Flat: one row per name, even though entity-tools and reference-tools
    // declare names c4s-reader already declared.
    expect(new Set(surface.toolNames).size).toBe(surface.toolNames.length);
    for (const name of ['get_entities', 'get_field_content', 'list_entities', 'find_references', 'list_tags']) {
      expect(surface.toolNames.filter((n) => n === name), name).toHaveLength(1);
      // …and the row is c4s-reader's (composed first), not the internal counterpart's.
      expect(surface.byName.get(name)!.description, name).not.toBe(`${name} description`);
    }
    const reader = createC4sReaderServer(deps.reader);
    expect(surface.byName.get('get_entities')!.description).toBe(
      reader.tools!.find((t) => t.name === 'get_entities')!.description,
    );

    // A rendering under a DIFFERENT name is not shadowed: describe_entity_type
    // stands beside describe_types — two renderings of `describe_types`.
    expect(surface.toolNames).toContain('describe_types');
    expect(surface.toolNames).toContain('describe_entity_type');
    const describeTypes = CATALOG.get('describe_types')!;
    expect(describeTypes.renderings?.mcp).toEqual(['c4s-reader.describe_types', 'entity-tools.describe_entity_type']);

    // Over the wire: one server named c4s-reader, tool names unprefixed — no
    // `entity-tools` / `reference-tools` / `mcp__` in any name the client sees.
    const server = buildExternalMcpSurface(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect(client.getServerVersion()?.name).toBe('c4s-reader');
      const listed = (await client.listTools()).tools.map((t) => t.name);
      expect([...listed].sort()).toEqual([...surface.toolNames]);
      for (const name of listed) {
        expect(name).not.toMatch(/-tools|c4s-reader|__/);
      }
    } finally {
      await client.close();
    }

    // The full-name prefix comes from the client config KEY: the issued config
    // uses `c4s-reader`, so a model sees `mcp__c4s-reader__<tool>`.
    expect(MCP_CONFIG_SERVER_KEY).toBe('c4s-reader');
    expect(MCP_CONFIG_SERVER_KEY).toBe(EXTERNAL_MCP_SERVER_NAME);
  });

  it('[section:4cli19xs] field content is issued by c4s-reader\'s own get_field_content in every profile, and type-specific tools stay on the same connection', async () => {
    const seen: unknown[] = [];
    const answer = { type: 'diagram', slug: 'flow', field: 'source', content: 'A-->B', bytes: 5 };
    const reader = {
      reader: {} as never,
      db: {} as never,
      projectDir: '/tmp/unused',
      packageVersion: 'test',
      discovery: {
        getFieldContent: (input: unknown) => {
          seen.push(input);
          return answer;
        },
      } as never,
    };
    for (const profile of ['chat', 'patch', 'pages_reader'] as const) {
      const surface = composeExternalSurface(stubDeps({ profile, reader, pluginHost: fullHost() }));
      const decl = surface.byName.get('get_field_content');
      expect(decl, profile).toBeDefined();
      // The c4s-reader declaration — the record's description — not the
      // entity-tools one composed after it.
      expect(decl!.description, profile).toMatch(/^The content of ONE content-bearing field of one entity, addressed by \(type, slug, field\)\./);
      // 2.1.167 (M12 `np1dkobs`): `project` is the record's LAST parameter.
      expect(Object.keys(decl!.inputSchema)).toEqual(['type', 'slug', 'field', 'project']);
      // No tool generated per type for content: every content tool on the surface
      // is the one generic name.
      expect(surface.toolNames.filter((n) => /content/.test(n)), profile).toEqual(['get_field_content']);
      // It renders the catalog operation: the core's answer passes through unchanged.
      const res = (await decl!.handler({ type: 'diagram', slug: 'flow', field: 'source' }, {})) as {
        content: Array<{ text: string }>;
      };
      expect(JSON.parse(res.content[0]!.text)).toEqual(answer);
    }
    expect(seen).toHaveLength(3);
    expect(seen[0]).toEqual({ type: 'diagram', slug: 'flow', field: 'source' });

    // Type-specific servers are composed into the same connection: the
    // spreadsheet skeleton comes from get_entities, its cells from get_range,
    // both on one surface; the only narrowing is the profile.
    const chat = namesFor('chat');
    expect(chat).toContain('get_entities');
    expect(chat).toContain('get_range');
    expect(chat).toContain('set_cell');
    const ask = namesFor('pages_reader');
    expect(ask).toContain('get_range');
    expect(ask).not.toContain('set_cell');
  });

  it('[section:ecawzsbr] [ac:ac-profil-pages-reader-w-kanale-mcp-wyst] [ac:ac-polaczenie-zewnetrznego-mcp-z-profile-2] the closed profile table: common reads everywhere; chat the full set and the default; pages_reader trimmed to reads, plan reads without plan writes and describe_entity_type; patch degenerates to chat; no `brief` row (2.1.121)', () => {
    const chat = namesFor('chat');
    const ask = namesFor('pages_reader');
    const patch = namesFor('patch');

    for (const [profile, names] of [['chat', chat], ['pages_reader', ask], ['patch', patch]] as const) {
      for (const read of COMMON_READS) expect(names, `${profile}/${read}`).toContain(read);
    }

    // chat — common reads, plans with writes, describe_entity_type, writes of
    // pages / sections / entities / tags, DTO links, release create/edit.
    // 2.2.8 (M77 `nwxg2305`): the profile is the row's `self`, which has no
    // `consultations:dispatch`, so no `ask`.
    for (const name of [...PLANS, 'describe_entity_type', ...CHAT_WRITES]) {
      expect(chat, `chat/${name}`).toContain(name);
    }
    expect(chat).not.toContain('ask');

    // pages_reader — trim to common reads + plan reads + describe_entity_type;
    // 2.2.18 (M12 `ecawzsbr`, M02 `6exnmup9`): no plan write — the row's `self` is `*:read`.
    for (const name of [...PLAN_READS, 'describe_entity_type']) expect(ask, `pages_reader/${name}`).toContain(name);
    for (const name of [...CHAT_WRITES, 'create_plan', 'update_plan', 'ask', ...BRIEFS]) {
      expect(ask, `pages_reader/${name}`).not.toContain(name);
    }

    // No profile of the channel exposes `runTransagent` (rendered in `internal` only).
    for (const names of [chat, ask, patch]) expect(names).not.toContain('runTransagent');

    // 2.1.121 — no brief tool on any profile: the threadless brief mount is gone.
    for (const name of BRIEFS) expect(chat, `chat/${name}`).not.toContain(name);

    // patch renders chat's set exactly.
    expect(patch).toEqual(chat);
    expect(MCP_CHANNEL_PROFILES.patch).toBe('chat');

    // Default `chat`; the table is closed — three rows, and a value outside it
    // (`brief` included) is refused at set-up rather than falling back to the
    // widest profile.
    expect(MCP_CHANNEL_PROFILE_NAMES).toEqual(['chat', 'pages_reader', 'patch']);
    // 2.1.176 (M44 `3f5ej79s`): the retired `ask` is no row, without an alias.
    expect(isMcpChannelProfile('ask')).toBe(false);
    expect(profileFromRequest({ query: { profile: 'ask' } } as never).ok).toBe(false);
    expect(isMcpChannelProfile('brief')).toBe(false);
    expect(profileFromRequest({ query: { profile: 'brief' } } as never).ok).toBe(false);
    expect(profileFromRequest({ query: {} } as never)).toEqual({ ok: true, profile: 'chat' });
    expect(profileFromRequest({ query: { profile: 'pages_reader' } } as never)).toEqual({ ok: true, profile: 'pages_reader' });
    const refused = profileFromRequest({ query: { profile: 'review' } } as never);
    expect(refused.ok).toBe(false);
    expect(isMcpChannelProfile('review')).toBe(false);
    expect(() => composeExternalSurface(stubDeps({ profile: 'review' as never }))).toThrow(/no rendering in the mcp channel/);
  });

  it('[section:ecawzsbr] [section:6exnmup9] [ac:ac-profil-pages-reader-w-kanale-mcp-wyst] 3.6-12: the pages_reader listing is exactly the catalog entries whose mcp-channel cell is read (plan reads included, plan writes not), describe_entity_type and the plugin tools whose action is read', () => {
    const listed = namesFor('pages_reader');
    // The operation records as the `mcp` channel counts them — the catalog's cells.
    const cells = mcpChannelOperationCells();
    // A host tool's record: by name, else by a rendering in the `mcp` channel
    // (`entity-tools.describe_entity_type` renders `describe_types`).
    const cellOf = (tool: string) =>
      cells[tool] ??
      Object.entries(cells).find(([op]) => (CATALOG.get(op)?.renderings?.mcp ?? []).some((r) => r.endsWith(`.${tool}`)))?.[1];

    // The fixture's plugin servers (`${type}-tools` of its entity types): a
    // plugin tool's cell is `entities:<declared action>`.
    const PLUGIN_SERVERS = new Set(['endpoint-tools', 'spreadsheet-tools']);
    const pluginTools = new Set<string>();
    for (const entry of fullHost().buildMcpServers({ include: () => true })) {
      if (!PLUGIN_SERVERS.has(entry.name)) continue;
      for (const t of (entry.server as unknown as { tools?: Array<{ name: string }> }).tools ?? []) pluginTools.add(t.name);
    }
    expect(pluginTools.size).toBeGreaterThan(0);

    // The row's cells, read by the profile without turn modifiers: `self` = `*:read` (2.2.18).
    expect(CONTEXT_TYPE_REGISTRY.pages_reader.cells.self).toEqual(['*:read']);
    const admitted = (tool: string): boolean => {
      if (pluginTools.has(tool)) return ENVELOPE_CLASSES[tool] === 'read';
      const cell = cellOf(tool);
      if (!cell) return false;
      return cell.dzialanie === 'read';
    };

    // Candidates: everything any profile of the table lists, plus every tool the
    // catalog renders in the `mcp` channel on a host server the surface mounts.
    const HOST_SERVERS = new Set(['c4s-reader', 'plan-tools', 'c4s-tools', 'workspace-tools', 'skill-tools']);
    const candidates = new Set<string>([...namesFor('chat'), ...listed]);
    for (const op of CATALOG.list()) {
      for (const r of op.renderings?.mcp ?? []) {
        const dot = r.indexOf('.');
        if (HOST_SERVERS.has(r.slice(0, dot))) candidates.add(r.slice(dot + 1));
      }
    }

    // Exactly: nothing outside the read cells, nothing of them missing.
    expect(listed).toEqual([...candidates].filter(admitted).sort());

    // Every plan READ the catalog renders in the `mcp` channel is listed; no plan
    // write is — `create_plan` and `update_plan` included.
    const planTools = CATALOG.list().flatMap((op) =>
      (op.renderings?.mcp ?? []).filter((r) => r.startsWith('plan-tools.')).map((r) => r.slice('plan-tools.'.length)),
    );
    expect(planTools.length).toBeGreaterThan(0);
    for (const tool of planTools) {
      if (cellOf(tool)?.dzialanie === 'read') expect(listed, `plan read ${tool}`).toContain(tool);
      else expect(listed, `plan write ${tool}`).not.toContain(tool);
    }
    expect(planTools.some((tool) => cellOf(tool)?.dzialanie === 'read')).toBe(true);
    expect(listed).not.toContain('create_plan');
    expect(listed).not.toContain('update_plan');
    // The channel exposes no `runTransagent` (it is rendered in `internal` only).
    expect(listed).not.toContain('runTransagent');

    // describe_entity_type (entities:read of `describe_types`) and the declared plugin reads.
    expect(listed).toContain('describe_entity_type');
    for (const tool of pluginTools) {
      if (ENVELOPE_CLASSES[tool] === 'read') expect(listed, tool).toContain(tool);
      else expect(listed, tool).not.toContain(tool);
    }

    // No listed host tool carries a write or dispatch cell.
    for (const tool of listed) {
      if (pluginTools.has(tool)) continue;
      const cell = cellOf(tool);
      expect(cell, tool).toBeDefined();
      expect(cell!.dzialanie, tool).toBe('read');
    }
  });

  it('[section:b52znwjr] the surface is not read-only: chat carries writes of spec content, plans and releases and peer consultation, while the discovery core declares no mutating operation and the profile is the hard gate', async () => {
    // The M39 core stays read-only by construction: every c4s-reader tool is a
    // catalog read.
    for (const name of C4S_READER_TOOL_NAMES) {
      expect(operationClassOf(CATALOG.get(name)), name).toBe('read');
    }

    // The surface is not: chat reaches spec-content writes, plan writes and
    // release writes (2.2.8: no peer — `consultations:dispatch` is not in `self`).
    const chat = namesFor('chat');
    for (const name of ['update_sections', 'create_entities', 'create_tag', 'update_plan', 'release_create']) {
      expect(chat, name).toContain(name);
      const op = CATALOG.get(name);
      if (op) expect(operationClassOf(op), name).not.toBe('read');
    }

    // The replacement guarantee is the hard profile gate: a write outside the
    // profile is not in tools/list, and calling it by name is an unknown tool.
    const server = buildExternalMcpSurface(stubDeps({ profile: 'pages_reader', pluginHost: fullHost() }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = (await client.listTools()).tools.map((t) => t.name);
      expect(listed).not.toContain('create_entities');
      const outcome = await client
        .callTool({ name: 'create_entities', arguments: {} })
        .then((r) => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e }));
      if (outcome.ok) {
        expect(outcome.r.isError).toBe(true);
        expect(JSON.stringify(outcome.r.content)).toMatch(/not found/i);
      } else {
        expect(String(outcome.e)).toMatch(/not found/i);
      }
    } finally {
      await client.close();
    }
  });
});

/**
 * 2.1.27 — M12 `m12mcp00` and M19 `m19mcp00`: the reader's own read tools render
 * the sets of THREE owner cores — discovery M39, skill registry M37 and, newly,
 * the reference graph M19 (`find_references`, `check_consistency`) — with the same
 * contract as their internal renderings on `reference-tools`.
 */
describe('M12/M19 2.1.27 — the reference-graph operations on the external reader', () => {
  const M19_OPERATIONS = ['find_references', 'check_consistency'] as const;
  type Core = Partial<Record<'findReferences' | 'checkConsistency', (input: unknown) => unknown>>;
  const readerWith = (discovery: Core) => ({
    reader: {} as never,
    db: {} as never,
    projectDir: '/tmp/unused',
    packageVersion: 'test',
    discovery: discovery as never,
  });
  const parse = (res: unknown) => {
    const r = res as { content: Array<{ text: string }>; isError?: boolean };
    return { isError: r.isError === true, body: JSON.parse(r.content[0]!.text) as Record<string, unknown> };
  };

  it('[section:m12mcp00] [entity:c4s-reader-find-references] [entity:c4s-reader-check-consistency] c4s-reader renders the sets of three cores (M39, M37, M19): both M19 operations are on the external surface in every profile, declared by c4s-reader as their records state, over the core', async () => {
    // The M19 set sits in the reader's own tool list beside the M39 reads…
    for (const name of M19_OPERATIONS) expect(C4S_READER_TOOL_NAMES).toContain(name);
    // …and each catalog row renders it in the `mcp` channel as c4s-reader's tool.
    for (const name of M19_OPERATIONS) {
      expect(CATALOG.get(name)!.renderings?.mcp, name).toEqual([`c4s-reader.${name}`]);
    }

    const seen: Array<[string, unknown]> = [];
    const report = { summary: { total: 3, errors: 1, warnings: 2 }, truncated: true, brokenReferences: [] };
    const refs = { references: [{ rootId: 'pages', pagePath: 'a.md', tagType: 'inline_mention', line: 3 }], total: 1, hasMore: false, truncated: false };
    const core: Core = {
      findReferences: (i) => (seen.push(['findReferences', i]), refs),
      checkConsistency: (i) => (seen.push(['checkConsistency', i]), report),
    };
    // A host whose reference-tools also declares both names: the composed-first
    // c4s-reader declaration is the one the external caller gets.
    const host = pluginHostWith([{ name: 'reference-tools', tools: [...M19_OPERATIONS] }], []);
    for (const profile of MCP_CHANNEL_PROFILE_NAMES) {
      const surface = composeExternalSurface(stubDeps({ profile, reader: readerWith(core), pluginHost: host }));
      // M37 and M39 sets on the same surface.
      expect(surface.toolNames, profile).toEqual(expect.arrayContaining(['list_skills', 'load_skill_file', 'get_sections', 'list_entities']));
      for (const name of M19_OPERATIONS) {
        expect(surface.toolNames.filter((n) => n === name), `${profile}/${name}`).toHaveLength(1);
        const decl = surface.byName.get(name)!;
        expect(decl.description, `${profile}/${name}`).toBe(READ_TOOL_RECORDS[`c4s-reader-${name.replace('_', '-')}`]!.description);
      }
      expect(parse(await surface.byName.get('find_references')!.handler({ target: 'section', anchor: 'm19mcp00' }, {})).body).toEqual(refs);
      expect(parse(await surface.byName.get('check_consistency')!.handler({ rule: 8, limit: 1 }, {})).body).toEqual(report);
    }
    expect(seen).toHaveLength(MCP_CHANNEL_PROFILE_NAMES.length * 2);
    expect(seen[0]).toEqual(['findReferences', { target: 'section', anchor: 'm19mcp00', includeTagMatches: false }]);
    expect(seen[1]).toEqual(['checkConsistency', { rule: 8, limit: 1 }]);
  });

  it('[section:m19mcp00] both M19 operations render in the agent channels as reference-tools (internal) and c4s-reader (external), with one contract: same core call, same collection envelope, same error navigation', async () => {
    for (const name of M19_OPERATIONS) {
      const row = CATALOG.get(name)!;
      expect(row.renderings, name).toEqual({ internal: [`reference-tools.${name}`], mcp: [`c4s-reader.${name}`] });
    }

    const internalWith = (core: Core) => createReferenceToolsServer({ discovery: core } as unknown as ReferenceToolsDeps);
    const externalWith = (core: Core) => createC4sReaderServer(readerWith(core));
    const call = async (server: ReturnType<typeof internalWith>, name: string, args: Record<string, unknown>) =>
      parse(await server.tools!.find((t) => t.name === name)!.handler(args, {}));

    const cases: Array<{ name: (typeof M19_OPERATIONS)[number]; method: keyof Core; args: Record<string, unknown>; answer: unknown }> = [
      {
        name: 'find_references',
        method: 'findReferences',
        args: { target: 'entity', type: 'mcp-tool', slug: 'c4s-reader-find-references', includeTagMatches: true, limit: 1, offset: 0 },
        // The collection budget: total / hasMore / truncated come from the core, untouched.
        answer: { references: [{ rootId: 'pages', pagePath: 'modules/m19-references.md', anchor: 'm19mcp00', tagType: 'tagged_list', line: 9, via: ['m19'] }], total: 2, hasMore: true, truncated: false },
      },
      {
        name: 'check_consistency',
        method: 'checkConsistency',
        args: { severity: 'error', rule: 'brokenReferences', limit: 1 },
        answer: { summary: { total: 5, errors: 5, warnings: 0 }, truncated: true, brokenReferences: [{ reason: 'missing' }] },
      },
    ];

    for (const c of cases) {
      const seenInternal: unknown[] = [];
      const seenExternal: unknown[] = [];
      const internal = await call(internalWith({ [c.method]: (i: unknown) => (seenInternal.push(i), c.answer) }), c.name, c.args);
      const external = await call(externalWith({ [c.method]: (i: unknown) => (seenExternal.push(i), c.answer) }), c.name, c.args);
      expect(internal, c.name).toEqual({ isError: false, body: c.answer });
      expect(external, c.name).toEqual(internal);
      expect(seenExternal, c.name).toEqual(seenInternal);
      expect(seenInternal, c.name).toHaveLength(1);

      // Same parameters on both renderings (the descriptions differ by channel, the shape does not),
      // except the external `project` every c4s-reader tool lists last since 2.1.167 (M12 `np1dkobs`).
      const internalKeys = Object.keys(internalWith({}).tools!.find((t) => t.name === c.name)!.inputSchema).sort();
      const externalKeys = Object.keys(externalWith({}).tools!.find((t) => t.name === c.name)!.inputSchema).sort();
      expect(externalKeys, c.name).toContain('project');
      expect(externalKeys.filter((k) => k !== 'project'), c.name).toEqual(internalKeys);

      // Error navigation from the core survives both renderings identically.
      const refusal = new DiscoveryError('INVALID_ARGUMENT', 'refused by the core', 'the call that would have worked');
      const thrower = { [c.method]: () => { throw refusal; } } as Core;
      const refusedInternal = await call(internalWith(thrower), c.name, c.args);
      const refusedExternal = await call(externalWith(thrower), c.name, c.args);
      expect(refusedInternal).toEqual({ isError: true, body: { error: 'refused by the core', code: 'INVALID_ARGUMENT', hint: 'the call that would have worked' } });
      expect(refusedExternal).toEqual(refusedInternal);
    }
  });
});

/**
 * 2.1.28 — the workspace-bound mount's rendering (M12 `np1dkobs`): scope comes
 * from the host catalog, project-scoped tools take `project` per call.
 */
describe('scopeByName and bindProjectPerCall', () => {
  it('only a host catalog row makes a tool workspace-scoped', () => {
    const surface = composeExternalSurface(stubDeps({ profile: 'chat' }));
    expect(surface.scopeByName.get('list_projects')).toBe('workspace');
    expect(surface.scopeByName.get('overview')).toBe('project');
    expect(surface.scopeByName.get('get_entities')).toBe('project');
  });

  it('the workspace-scoped surface carries no project-scoped tool', () => {
    const surface = composeWorkspaceScopedSurface({
      profile: 'chat',
      listProjects: () => ({ workspace: 'default', projects: [] }),
      workspaceName: 'default',
    });
    expect(surface.toolNames).toContain('list_projects');
    expect([...surface.scopeByName.values()].every((s) => s === 'workspace')).toBe(true);
  });

  it('adds `project` to project-scoped schemas only, and routes each call to the named project', async () => {
    const template = composeExternalSurface(stubDeps({ profile: 'chat' }));
    const seen: Array<string | undefined> = [];
    const bound = bindProjectPerCall(template, async (project) => {
      seen.push(project);
      return project === 'p1'
        ? { ok: true, projectId: 'p1', surface: template }
        : { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: 'available ids: p1' };
    });
    expect(Object.keys(bound.byName.get('overview')!.inputSchema)).toContain('project');
    expect(Object.keys(bound.byName.get('list_projects')!.inputSchema)).not.toContain('project');
    expect(bound.toolNames).toEqual(template.toolNames);

    const refused = (await bound.byName.get('overview')!.handler({ project: 'Nope' }, {})) as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text).code).toBe('PROJECT_NOT_IN_WORKSPACE');
    await bound.byName.get('overview')!.handler({}, {});
    expect(seen).toEqual(['Nope', undefined]);
  });
});

/**
 * 2.2.8 criterion 5.6-06 (M12 `np1dkobs`, `kl277elf`, M77 `nwxg2305`): a client
 * pinned to project A — whose type (Specification) has `pages:read` and
 * `entities:read` toward others in mode `none`, so an internal turn of A declares
 * no `project` on its reads — still reads project B with `project: B` over the
 * external channel. The read tools declare and accept `project` whatever the
 * modes and the relations: the channel evaluates nothing toward B, the pin is
 * the default project, not a boundary. Driven by a real MCP client over the
 * bound surface, as the mount registers it.
 */
describe('[section:nwxg2305] [section:np1dkobs] criterion 5.6-06 — an external client pinned to A reads B with `project: B` regardless of modes', () => {
  const spec = hostProjectTypeRegistry().typeOfCopy('spec')!;
  /** A read core whose every answer is marked with the project it comes from (`«B»`). */
  const markedCore = (p: string) => ({
    overview: () => ({ types: [], mark: `«${p}»` }),
    listPages: () => ({ items: [{ rootId: 'pages', path: `${p}.md`, title: `«${p}»` }], total: 1, hasMore: false, truncated: false }),
    getSections: (input: { anchors: string[] }) => ({
      results: input.anchors.map((anchor) => ({ anchor, rootId: 'pages', page_path: `${p}.md`, body: `«${p}» ${anchor}` })),
    }),
  });
  const readerOf = (p: string): ExternalSurfaceDeps['reader'] => ({
    reader: {} as never,
    db: {} as never,
    projectDir: `/tmp/unused-${p}`,
    packageVersion: 'test',
    discovery: markedCore(p) as never,
  });

  it('[ac:ac-klient-przypiety-do-projektu-a-ktoreg] [ac:ac-narzedzia-odczytu-zewnetrznego-mcp-pr] the reads declare `project`, and `project: B` answers B\'s content although A\'s type has the read cells toward others in mode none', async () => {
    // A's type: the read cells toward others are in mode none (no relation either).
    expect(cellModeOf(spec.others, 'pages', 'read')).toBe('none');
    expect(cellModeOf(spec.others, 'entities', 'read')).toBe('none');

    const surfaceOf = (p: string) =>
      composeExternalSurface(stubDeps({ profile: 'chat', projectId: p, capabilities: spec.capabilities, reader: readerOf(p) }));
    const own = surfaceOf('A');
    const other = surfaceOf('B');
    const asked: Array<string | undefined> = [];
    // The project-bound mount's resolution: absent `project` = the URL project; no evaluation toward B.
    const bound = bindProjectPerCall(own, async (project) => {
      asked.push(project);
      const id = project ?? 'A';
      if (id === 'A') return { ok: true, projectId: 'A', surface: own };
      if (id === 'B') return { ok: true, projectId: 'B', surface: other };
      return { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: 'available ids: A, B' };
    });

    const server = new McpServer({ name: EXTERNAL_MCP_SERVER_NAME, version: '0' });
    for (const name of C4S_READER_TOOL_NAMES) {
      const decl = bound.byName.get(name);
      expect(decl, name).toBeDefined();
      server.registerTool(name, { description: decl!.description, inputSchema: decl!.inputSchema as never }, decl!.handler as never);
    }
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return { isError: res.isError === true, text: (res.content as Array<{ text?: string }>)[0]?.text ?? '' };
    };
    try {
      // Every read declares `project`: optional, last, with the records' text.
      const { tools } = await client.listTools();
      for (const name of C4S_READER_TOOL_NAMES) {
        const tool = tools.find((t) => t.name === name)!;
        const keys = Object.keys(tool.inputSchema.properties ?? {});
        expect(keys[keys.length - 1], name).toBe('project');
        expect(tool.inputSchema.properties!.project, name).toMatchObject({ type: 'string', description: EXTERNAL_PROJECT_PARAM_DESCRIPTION });
        expect(tool.inputSchema.required ?? [], name).not.toContain('project');
      }

      // `project: B` reads B, never A.
      for (const [name, args] of [
        ['overview', {}],
        ['list_pages', { rootId: 'pages' }],
        ['get_sections', { anchors: ['shared01'] }],
      ] as const) {
        const fromB = await call(name, { ...args, project: 'B' });
        expect(fromB.isError, name).toBe(false);
        expect(fromB.text, name).toContain('«B»');
        expect(fromB.text, name).not.toContain('«A»');
        // Without `project` the pinned project is the default.
        const fromA = await call(name, args);
        expect(fromA.isError, name).toBe(false);
        expect(fromA.text, name).toContain('«A»');
      }
      expect(asked.filter((p) => p === 'B')).toHaveLength(3);
    } finally {
      await client.close();
    }
  });
});

/**
 * Regression: the first build of the workspace mount spread a tool's input into
 * `{ project, ...input }`. For a tool declared with a whole `z.object(...)` that
 * copied the schema's internals, and `McpServer.registerTool` threw `Mixed Zod
 * versions detected in object shape` — out of an un-caught async handler, which
 * took the server process down on the first `initialize`.
 */
describe('bindProjectPerCall — every input form the SDK accepts', () => {
  const surfaceOf = (
    inputSchema: Record<string, unknown>,
    handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown> = async () => ({ content: [] }),
  ) => {
    const decl = { name: 'probe', description: 'probe', inputSchema, handler };
    return {
      tools: [decl],
      byName: new Map([['probe', decl]]),
      toolNames: ['probe'],
      scopeByName: new Map([['probe', 'project' as const]]),
    };
  };
  const forms: Array<[string, Record<string, unknown>]> = [
    ['v4 raw shape', { slug: z.string() }],
    ['v4 z.object', z.object({ slug: z.string() }) as unknown as Record<string, unknown>],
    ['v3 raw shape', { slug: z3.string() }],
    ['v3 z.object', z3.object({ slug: z3.string() }) as unknown as Record<string, unknown>],
    ['empty shape', {}],
  ];
  /**
   * 2.1.167 (M12 `np1dkobs`): `project` joins a declaration LAST — the order the
   * `c4s-reader-*` records list it in — with the records' own text.
   */
  for (const [label, input] of forms) {
    it(`[entity:c4s-reader-overview] ${label}: \`project\` is the LAST field, with the records' text`, () => {
      const bound = bindProjectPerCall(surfaceOf(input), async () => ({ ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: '' }));
      const schema = bound.byName.get('probe')!.inputSchema;
      const fields = fieldsOf(schema);
      expect(fields[fields.length - 1]).toBe('project');
      const shape = rawShapeForTest(schema);
      expect((shape.project as { description?: string }).description).toBe(EXTERNAL_PROJECT_PARAM_DESCRIPTION);
    });
  }

  it('a declaration that already lists the external `project` keeps its own schema, order and text', () => {
    const own = { slug: z.string(), project: z.string().optional().describe(EXTERNAL_PROJECT_PARAM_DESCRIPTION) };
    const bound = bindProjectPerCall(surfaceOf(own), async () => ({ ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: '' }));
    expect(bound.byName.get('probe')!.inputSchema).toBe(own);
  });

  for (const [label, input] of forms) {
    it(`${label}: registers on a real McpServer with \`project\` added`, () => {
      const bound = bindProjectPerCall(surfaceOf(input), async () => ({ ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: '' }));
      const decl = bound.byName.get('probe')!;
      expect(fieldsOf(decl.inputSchema)).toContain('project');
      expect(fieldsOf(decl.inputSchema)).toContain(label === 'empty shape' ? 'project' : 'slug');
      const server = new McpServer({ name: 't', version: '0' });
      expect(() => server.registerTool('probe', { description: 'p', inputSchema: decl.inputSchema as never }, (async () => ({ content: [] })) as never)).not.toThrow();
    });
  }

  /**
   * 2.1.125 regression: a declaration given as a LOOSE object reads unknown keys
   * on purpose (`release_update` refuses an `assignUnreleased` with VALIDATION,
   * M17 `6uqvirjb`). Binding first flattened such an object to its raw shape,
   * the catchall was lost, and the SDK stripped the key before the handler ran.
   * The bound schema must keep the object's form, so the key still arrives.
   */
  const looseForms: Array<[string, Record<string, unknown>]> = [
    ['v4 z.object().loose()', z.object({ slug: z.string() }).loose() as unknown as Record<string, unknown>],
    ['v3 z.object().passthrough()', z3.object({ slug: z3.string() }).passthrough() as unknown as Record<string, unknown>],
  ];
  for (const [label, input] of looseForms) {
    it(`${label}: after binding, an unknown key still reaches the target handler over a real McpServer`, async () => {
      const seen: Array<Record<string, unknown>> = [];
      const template = surfaceOf(input, async (args) => {
        seen.push(args);
        return { content: [{ type: 'text', text: 'ok' }] };
      });
      const bound = bindProjectPerCall(template, async (project) =>
        project === 'p1'
          ? { ok: true, projectId: 'p1', surface: template }
          : { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: 'available ids: p1' },
      );
      const decl = bound.byName.get('probe')!;
      expect(fieldsOf(decl.inputSchema).sort()).toEqual(['project', 'slug']);
      const server = new McpServer({ name: 't', version: '0' });
      server.registerTool('probe', { description: 'p', inputSchema: decl.inputSchema as never }, decl.handler as never);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const res = await client.callTool({ name: 'probe', arguments: { project: 'p1', slug: 'a', assignUnreleased: true } });
        expect(res.isError).not.toBe(true);
      } finally {
        await client.close();
      }
      expect(seen).toEqual([{ slug: 'a', assignUnreleased: true }]);
    });
  }
});

/** The raw shape of an input, whichever form it is in (raw shape, v4 or v3 object). */
function rawShapeForTest(input: Record<string, unknown>): Record<string, unknown> {
  const v4 = (input as { _zod?: { def: { shape: Record<string, unknown> } } })._zod;
  if (v4) return v4.def.shape;
  if ((input as { _def?: unknown })._def) return (input as unknown as { shape: Record<string, unknown> }).shape;
  return input;
}

/** The field names of an input, whichever form it is in (raw shape, v4 or v3 object). */
function fieldsOf(input: Record<string, unknown>): string[] {
  const v4 = (input as { _zod?: { def: { shape: Record<string, unknown> } } })._zod;
  if (v4) return Object.keys(v4.def.shape);
  if ((input as { _def?: unknown })._def) return Object.keys((input as unknown as { shape: Record<string, unknown> }).shape);
  return Object.keys(input);
}
