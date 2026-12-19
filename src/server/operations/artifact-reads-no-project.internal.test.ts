import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { McpServerFactory, McpToolDeclaration } from '../../shared/plugin-host/mcp.js';
import type { CellMode } from '../../shared/project-types.js';
import { createMcpServer } from '../plugin-runtime/create-mcp-server.js';
import { buildPatchToolsServer } from '../mcp/patch-tools.js';
import type { PatchService } from '../services/patch.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import { assembleTurnMcpServers, type TurnMountContext, type TurnServerEntry } from '../services/turn-mcp-servers.js';
import {
  declaresParam,
  INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT,
  PROJECT_PARAM,
  refusingProjectParam,
  UNDECLARED_PROJECT_CODE,
} from './addressing.js';
import { CATALOG } from './catalog.js';
import { registerCoreOperations } from './core-operations.js';

/**
 * 2.2.8 — criterion 5.6-04 (M43 `r7tzdg5b` rule `project-addressing`, M10
 * `m10mcp00` / `d5h8jyik`, M21 `01ytpznn` / `m21l10001`): no plan read
 * (`plan-tools` get/list, `list_plans` on `transagent-tools`), brief read or
 * patch read (`list_patches` included) declares `project` in the `internal`
 * channel, in any value or mode; a `project` passed anyway is refused, never
 * read as the thread's own artifact.
 */

registerCoreOperations();

const READS = [...INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT].sort();

/** `server.tool` → operation, from the catalog's internal renderings of the ten reads. */
function internalRenderings(): Array<{ server: string; tool: string; operation: string }> {
  return READS.flatMap((operation) =>
    (CATALOG.require(operation).renderings?.internal ?? []).map((r) => {
      const [server, tool] = r.split('.') as [string, string];
      return { server, tool, operation };
    }),
  );
}

/**
 * One server per internal rendering's server, each tool declared with its
 * operation's record input minus the thread-closed `path` (thread isolation),
 * its handler recording every call that reached it.
 */
function renderingServers(seen: string[]): TurnServerEntry[] {
  const byServer = new Map<string, McpToolDeclaration[]>();
  for (const { server, tool, operation } of internalRenderings()) {
    const shape: Record<string, unknown> = { ...(CATALOG.require(operation).inputSchema as Record<string, unknown>) };
    delete shape.path;
    const decl: McpToolDeclaration = {
      name: tool,
      description: operation,
      inputSchema: shape,
      handler: async (args: Record<string, unknown>) => {
        seen.push(tool);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, args }) }] };
      },
    };
    byServer.set(server, [...(byServer.get(server) ?? []), decl]);
  }
  return [...byServer].map(([name, tools]) => ({
    name,
    server: createMcpServer({ name, tools: tools as never }) as unknown as McpServerFactory,
  }));
}

function turnOf(entry: (typeof HOST_PROJECT_TYPE_ENTRIES)[number], over: Partial<TurnMountContext> = {}): TurnMountContext {
  return {
    parentThreadId: null,
    capabilities: projectCapabilitySet(entry.capabilities.subjects),
    others: entry.capabilities.others,
    projectId: 'A',
    ...over,
  };
}

const toolsOf = (entries: readonly TurnServerEntry[]): Array<{ server: string; tool: McpToolDeclaration }> =>
  entries.flatMap((e) => (e.server.tools ?? []).map((tool) => ({ server: e.name, tool })));

/** Parses the arguments against the declared input first, as the MCP transport does. */
async function callThroughSchema(t: McpToolDeclaration, args: Record<string, unknown>) {
  const input = t.inputSchema as unknown;
  const schema = input instanceof z.ZodType ? input : z.object(input as z.ZodRawShape);
  const parsed = (await schema.parseAsync(args)) as Record<string, unknown>;
  const res = (await t.handler(parsed, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

/** Every `others` mode on every cell the reads could take a `project` from. */
const WIDE_OPEN: Readonly<Record<string, CellMode>> = {
  'pages:read': 'open',
  'entities:read': 'open',
  'plans:read': 'open',
  'briefs:read': 'open',
  'patches:read': 'open',
};

describe('no plan, brief or patch read in the internal channel accepts `project` (criterion 5.6-04, 2.2.8)', () => {
  it('[section:r7tzdg5b] the ten reads are the catalog\'s plan, brief and patch reads rendered in `internal`, none with a `project` input or target', () => {
    expect(READS).toEqual(
      [
        'get_brief',
        'get_brief_version',
        'get_patch',
        'get_plan',
        'get_plan_version',
        'list_brief_versions',
        'list_briefs',
        'list_patches',
        'list_plan_versions',
        'list_plans',
      ].sort(),
    );
    for (const name of READS) {
      const op = CATALOG.require(name);
      expect(op.channels.internal.kind, name).toBe('direct');
      expect(op.renderings?.internal?.length ?? 0, name).toBeGreaterThan(0);
      expect(Object.keys(op.inputSchema), name).not.toContain(PROJECT_PARAM);
      // the record cites the rule — excluded, never bound
      const citation = op.rules?.find((e) => e.id === 'project-addressing');
      expect(citation?.exclusion, name).toBeTruthy();
    }
    const renderings = internalRenderings().map((r) => `${r.server}.${r.tool}`).sort();
    expect(renderings).toEqual(
      [
        'brief-tools.get_brief',
        'brief-tools.get_brief_version',
        'brief-tools.list_brief_versions',
        'brief-tools.list_briefs',
        'patch-tools.get_patch',
        'plan-tools.get_plan',
        'plan-tools.get_plan_version',
        'plan-tools.list_plan_versions',
        'transagent-tools.list_plans',
        'transagent-tools.list_patches',
      ].sort(),
    );
  });

  it('[section:m10mcp00] [section:01ytpznn] no internal turn of any shipped value, project type or `others` mode declares `project` on an internal rendering of the ten reads', () => {
    const covered = new Set<string>();
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
        for (const others of [undefined, WIDE_OPEN]) {
          const turn = turnOf(entry, others ? { others } : {});
          const out = assembleTurnMcpServers({ row, turn, buildPool: () => renderingServers([]), handlerServers: {} });
          for (const { server, tool } of toolsOf(out)) {
            covered.add(`${server}.${tool.name}`);
            expect(declaresParam(tool.inputSchema, PROJECT_PARAM), `${row.value}/${entry.slug}: ${server}.${tool.name}`).toBe(false);
          }
        }
      }
    }
    // the sweep is not vacuous: every internal rendering is in some turn
    expect([...covered].sort()).toEqual(internalRenderings().map((r) => `${r.server}.${r.tool}`).sort());
  });

  it('[section:r7tzdg5b] a `project` passed to any of them is refused — any value, `null` included — and the read never runs', async () => {
    const sampled = new Set<string>();
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
        const seen: string[] = [];
        const out = assembleTurnMcpServers({ row, turn: turnOf(entry), buildPool: () => renderingServers(seen), handlerServers: {} });
        for (const { server, tool } of toolsOf(out)) {
          const key = `${server}.${tool.name}`;
          if (sampled.has(key)) continue;
          sampled.add(key);
          // `get_plan_version` / `get_brief_version` require `version`; the rest takes none.
          const base: Record<string, unknown> = /^get_.*_version$/.test(tool.name) ? { version: 1 } : {};
          for (const project of ['B', 'A', null]) {
            const res = await callThroughSchema(tool, { ...base, project });
            expect(res.isError, key).toBe(true);
            expect(res.body.code, key).toBe(UNDECLARED_PROJECT_CODE);
          }
          expect(seen, key).toEqual([]);
          // without `project` the read runs as before
          const plain = await callThroughSchema(tool, base);
          expect(plain.isError, key).toBe(false);
          expect(seen, key).toEqual([tool.name]);
          seen.length = 0;
        }
      }
    }
    expect(sampled.size).toBe(internalRenderings().length);
  });

  it('[section:r7tzdg5b] the real `patch-tools` server of a patch thread refuses a `project` on `get_patch` instead of reading the pinned patch', async () => {
    const getPatch = vi.fn(async () => ({ path: 'p.md' }));
    const patchServer = buildPatchToolsServer({
      threadId: 't-1',
      patchPath: 'p.md',
      patchService: { getPatch } as unknown as PatchService,
    });
    const patchRow: ContextTypeRow = CONTEXT_TYPE_ROWS.find((r) => r.value === 'patch')!;
    const spec = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.capabilities.subjects.includes('patches')) ?? HOST_PROJECT_TYPE_ENTRIES[0]!;
    const out = assembleTurnMcpServers({
      row: patchRow,
      turn: turnOf(spec),
      buildPool: () => [],
      handlerServers: { 'patch-tools': () => patchServer as unknown as McpServerFactory },
    });
    const tool = toolsOf(out).find((t) => t.tool.name === 'get_patch')?.tool;
    expect(tool).toBeDefined();
    const refused = await callThroughSchema(tool!, { project: 'B' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe(UNDECLARED_PROJECT_CODE);
    expect(getPatch).not.toHaveBeenCalled();
    const read = await callThroughSchema(tool!, {});
    expect(read.isError).toBe(false);
    expect(getPatch).toHaveBeenCalledTimes(1);
  });

  it('refusingProjectParam keeps the other parameters and drops a declared `project`', async () => {
    const handler = async (args: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(args) }] });
    const bare: McpToolDeclaration = { name: 't', description: 'd', inputSchema: { a: z.string() }, handler };
    const refusing = refusingProjectParam(bare);
    expect(declaresParam(refusing.inputSchema, 'a')).toBe(true);
    expect(declaresParam(refusing.inputSchema)).toBe(false);
    expect((await callThroughSchema(refusing, { a: 'x' })).body).toEqual({ a: 'x' });
    expect((await callThroughSchema(refusing, { a: 'x', project: 'B' })).body.code).toBe(UNDECLARED_PROJECT_CODE);
    const withProject = refusingProjectParam({ ...bare, inputSchema: { a: z.string(), project: z.string().optional() } });
    expect(declaresParam(withProject.inputSchema)).toBe(false);
  });
});
