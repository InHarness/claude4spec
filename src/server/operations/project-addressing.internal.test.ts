import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { McpServerFactory, McpToolDeclaration } from '../../shared/plugin-host/mcp.js';
import type { CellMode } from '../../shared/project-types.js';
import { createReferenceToolsServer, type ReferenceToolsDeps } from '../mcp/reference-tools.js';
import { createEntityToolsServer } from '../mcp/entity-tools.js';
import { createCrossProjectReader } from '../workspace/project-addressing.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import {
  assembleTurnMcpServers,
  turnDeclaresReadProject,
  turnSpecExploreProjectReads,
  type TurnMountContext,
  type TurnServerEntry,
} from '../services/turn-mcp-servers.js';
import { declaresParam, PROJECT_PARAM, UNDECLARED_PROJECT_CODE, withoutProjectParam } from './addressing.js';

/**
 * 2.2.8 — M43 `r7tzdg5b` (rule `project-addressing`), M77 `n9aokqj2`, M19
 * `m19mcp00`, M13 `m13mcp00`, brief §5.1: in the `internal` channel the
 * `project` parameter of a read is in the tool's declaration only when the
 * read's cell toward others passes presence evaluation (levels 1, 4, 5); a
 * `project` passed when it is not declared is refused, never read as the
 * current project. Write tools never have it; `check_consistency` has none in
 * `internal`.
 */

/** The seven reads of `reference-tools` and the six of `entity-tools` under the rule. */
const REFERENCE_READS = ['list_pages', 'search_pages', 'get_page_outline', 'get_sections', 'get_page', 'list_tags', 'find_references'];
const ENTITY_READS = ['get_entities', 'list_entities', 'search_entities', 'get_field_content', 'describe_entity_type', 'resolve_identity'];
const THIRTEEN_READS = new Set([...REFERENCE_READS, ...ENTITY_READS]);
const PAGE_READS = REFERENCE_READS.filter((n) => n !== 'list_tags' && n !== 'find_references');

/** Every call of the current project's core is recorded: a refused call must leave it empty. */
function recordingCore(seen: string[]) {
  return new Proxy(
    {},
    {
      get: (_t, op: string) => (input: unknown) => {
        seen.push(op);
        return { op, input, results: [], items: [], total: 0, hasMore: false };
      },
    },
  );
}

/** The two pool servers with a cross-project reader, as `project-context.ts` registers them. */
function poolServers(seen: string[] = []): TurnServerEntry[] {
  const reader = createCrossProjectReader({
    currentProjectId: 'A',
    currentCapabilities: projectCapabilitySet(['pages', 'entities']),
    workspaceProjects: () => [
      { id: 'A', projectType: 'spec' },
      { id: 'B', projectType: 'spec' },
    ],
    capabilitiesOfCopy: () => projectCapabilitySet(['pages', 'entities']),
  });
  const discovery = recordingCore(seen);
  return [
    {
      name: 'reference-tools',
      server: createReferenceToolsServer({ discovery, crossProjectReader: reader } as unknown as ReferenceToolsDeps) as unknown as McpServerFactory,
    },
    { name: 'entity-tools', server: createEntityToolsServer({ discovery, crossProjectReader: reader } as never) as unknown as McpServerFactory },
  ];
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

function assemble(row: ContextTypeRow, turn: TurnMountContext, seen: string[] = []): TurnServerEntry[] {
  return assembleTurnMcpServers({ row, turn, buildPool: () => poolServers(seen), handlerServers: {} });
}

const toolsOf = (entries: readonly TurnServerEntry[]): McpToolDeclaration[] => entries.flatMap((e) => [...(e.server.tools ?? [])]);
const tool = (entries: readonly TurnServerEntry[], name: string) => toolsOf(entries).find((t) => t.name === name);

/** Parses the arguments against the declared input first, as the MCP transport does. */
async function callThroughSchema(t: McpToolDeclaration, args: Record<string, unknown>) {
  const input = t.inputSchema as unknown;
  const schema = input instanceof z.ZodType ? input : z.object(input as z.ZodRawShape);
  const parsed = (await schema.parseAsync(args)) as Record<string, unknown>;
  const res = (await t.handler(parsed, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
const spec = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.capabilities.subjects.includes('pages') && e.capabilities.subjects.includes('entities'))!;

describe('project-addressing in the internal channel (M43 r7tzdg5b, M77 n9aokqj2, 2.2.8)', () => {
  /**
   * 2.2.18 (M45 `45ftkn3d`): no assumption about which shipped type has the read
   * cells toward others. For every shipped value and project type the assembly's
   * declaration of `project` and the decision the prompt reads
   * (`turnDeclaresReadProject`, `turnSpecExploreProjectReads`) are the same one.
   */
  it('[section:r7tzdg5b] in every shipped value and project type a read declares `project` exactly where the turn\'s decision says so', () => {
    let seenReads = 0;
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
        const turn = turnOf(entry);
        const out = assemble(row, turn);
        for (const t of toolsOf(out)) {
          if (!THIRTEEN_READS.has(t.name)) continue;
          seenReads++;
          expect(declaresParam(t.inputSchema, PROJECT_PARAM), `${row.value}/${entry.slug}: ${t.name}`).toBe(
            turnDeclaresReadProject(row, turn, t.name),
          );
        }
        const halves = turnSpecExploreProjectReads(row, turn);
        expect(halves.pages, `${row.value}/${entry.slug}`).toBe(turnDeclaresReadProject(row, turn));
        expect(halves.entities, `${row.value}/${entry.slug}`).toBe(turnDeclaresReadProject(row, turn, 'get_entities'));
      }
    }
    // the sweep is not vacuous: the reads are in the turns
    expect(seenReads).toBeGreaterThan(0);
  });

  it('[section:45ftkn3d] `entities:read` toward others alone declares `project` on the entity reads and gives spec-explore the entity half only', () => {
    const others: Readonly<Record<string, CellMode>> = { 'entities:read': 'open' };
    const turn = turnOf(spec, { others });
    const out = assemble(chat, turn);
    for (const name of [...ENTITY_READS, 'find_references']) {
      expect(declaresParam(tool(out, name)!.inputSchema, PROJECT_PARAM), name).toBe(true);
    }
    for (const name of PAGE_READS) {
      expect(declaresParam(tool(out, name)!.inputSchema, PROJECT_PARAM), name).toBe(false);
    }
    expect(turnSpecExploreProjectReads(chat, turn)).toEqual({ pages: false, entities: true });
    expect(turnSpecExploreProjectReads(chat, turnOf(spec, { others: { 'pages:read': 'open' } }))).toEqual({ pages: true, entities: false });
    expect(turnSpecExploreProjectReads(chat, turnOf(spec, { others: {} }))).toEqual({ pages: false, entities: false });
  });

  it('[section:n9aokqj2] a type with `pages:read` toward others in mode open declares `project` on the page reads only; `entities:read` in mode none keeps it off the entity reads', () => {
    const others: Readonly<Record<string, CellMode>> = { 'pages:read': 'open' };
    const out = assemble(chat, turnOf(spec, { others }));
    for (const name of PAGE_READS) {
      expect(declaresParam(tool(out, name)!.inputSchema, PROJECT_PARAM), name).toBe(true);
    }
    for (const name of ['list_tags', 'find_references', ...ENTITY_READS]) {
      expect(declaresParam(tool(out, name)!.inputSchema, PROJECT_PARAM), name).toBe(false);
    }
    // never on a write, never on check_consistency
    for (const name of ['create_tag', 'tag_entity', 'create_entities', 'update_entities', 'check_consistency']) {
      const t = tool(out, name);
      if (t) expect(declaresParam(t.inputSchema, PROJECT_PARAM), name).toBe(false);
    }
    expect(turnDeclaresReadProject(chat, turnOf(spec, { others }))).toBe(true);
  });

  it('a row whose `others` lacks the cell, or a turn modifier cutting it, keeps `project` off even with the type mode open', () => {
    const others: Readonly<Record<string, CellMode>> = { 'pages:read': 'open', 'entities:read': 'open' };
    const narrow: ContextTypeRow = { ...chat, cells: { ...chat.cells, others: [] } };
    const out = assemble(narrow, turnOf(spec, { others }));
    for (const name of THIRTEEN_READS) {
      const t = tool(out, name);
      if (t) expect(declaresParam(t.inputSchema, PROJECT_PARAM), name).toBe(false);
    }
    const wide = assemble(chat, turnOf(spec, { others }));
    for (const name of THIRTEEN_READS) expect(declaresParam(tool(wide, name)!.inputSchema, PROJECT_PARAM), name).toBe(true);
  });

  it('[section:r7tzdg5b] a `project` passed when it is not declared is refused, never read as the current project', async () => {
    const seen: string[] = [];
    const out = assemble(chat, turnOf(spec), seen);
    const argsOf: Record<string, Record<string, unknown>> = {
      list_pages: { rootId: 'pages' },
      search_pages: { regex: 'x' },
      get_page_outline: { rootId: 'pages', path: 'p.md' },
      get_sections: { anchors: ['aaaa0001'] },
      get_page: { rootId: 'pages', path: 'p.md' },
      list_tags: {},
      find_references: { target: 'section', anchor: 'aaaa0001' },
      get_entities: { type: 'widget', slugs: ['w1'] },
      list_entities: { type: 'widget' },
      search_entities: { type: 'widget', query: 'x' },
      get_field_content: { type: 'widget', slug: 'w1', field: 'body' },
      describe_entity_type: {},
      resolve_identity: { query: 'w' },
    };
    for (const name of THIRTEEN_READS) {
      const t = tool(out, name)!;
      expect(t, name).toBeDefined();
      // `null` too: a `project` key present is refused, never read as absent (the current project).
      for (const project of ['B', 'A', null]) {
        const res = await callThroughSchema(t, { ...argsOf[name], project });
        expect(res.isError, name).toBe(true);
        expect(res.body.code, name).toBe(UNDECLARED_PROJECT_CODE);
      }
    }
    expect(seen).toEqual([]);
  });

  it('withoutProjectParam leaves a declaration without `project` unchanged and keeps the other fields of one with it', async () => {
    const handler = async (args: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(args) }] });
    const bare: McpToolDeclaration = { name: 't', description: 'd', inputSchema: { a: z.string() }, handler };
    expect(withoutProjectParam(bare)).toBe(bare);
    const withProject: McpToolDeclaration = { ...bare, inputSchema: { a: z.string(), project: z.string().optional() } };
    const stripped = withoutProjectParam(withProject);
    expect(declaresParam(stripped.inputSchema)).toBe(false);
    expect(declaresParam(stripped.inputSchema, 'a')).toBe(true);
    expect((await callThroughSchema(stripped, { a: 'x' })).body).toEqual({ a: 'x' });
  });
});
