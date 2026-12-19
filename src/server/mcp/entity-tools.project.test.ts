import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildEntityTools, type EntityReadSide, type EntityToolsDeps } from './entity-tools.js';
import { PROJECT_PARAM_DESCRIPTION } from './reference-tools.js';
import { createCrossProjectReader } from '../workspace/project-addressing.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { DiscoveryError } from '../discovery/errors.js';
import type { ProjectContext } from '../workspace/project-context.js';
import { declaredParams, type DeclaredTool } from '../../../tests/helpers/read-tool-records.js';
import { createMcpServer } from '../plugin-runtime/index.js';
import { gateServerByCells } from '../operations/profile-gate.js';
import { turnCellGateFor } from '../services/turn-mcp-servers.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';

/**
 * 2.1.167 — M13 `gpp6cy0t` / `pmm7cm4c` and M43 `r7tzdg5b` (rule
 * `project-addressing`) on the six reads of `entity-tools`: `project` declared
 * with a reader and kept by a turn only where presence evaluation declares it
 * (2.2.8), never on the mutations; the read (type check
 * included) runs on the TARGET's host and core; foreign records carry no
 * `hash`; `describe_entity_type` from another project has no write schemas and
 * no `customToolsLine`.
 *
 * Workspace: A (current, a type with `entities:read` toward others open), B
 * (spec: entities), S (skill-like: pages only).
 *
 * 2.2.8 (M31 `bblc0pf2`, M77 `3wkpfj2n`): the admissibility step evaluates
 * `entities:read` toward the target; a refusal is `ACCESS_DENIED` with
 * `details { level, cell, target, hint }` (`PROJECT_READ_DENIED` is gone).
 */

/** 2.2.8: `cross-project-read` is gone — the `reader` type has the read cells toward others open. */
const READER_OTHERS = { 'pages:read': 'open', 'entities:read': 'open' } as const;
const READERS = new Set(['reader']);
const TYPES: Record<string, readonly string[]> = {
  reader: ['pages', 'entities'],
  plain: ['pages', 'entities'],
  spec: ['pages', 'entities'],
  skill: ['pages'],
};
const WORKSPACE = [
  { id: 'A', projectType: 'reader' },
  { id: 'B', projectType: 'spec' },
  { id: 'S', projectType: 'skill' },
];

const SIX_READS = ['get_entities', 'list_entities', 'search_entities', 'get_field_content', 'describe_entity_type', 'resolve_identity'];
const MUTATIONS = ['create_entities', 'update_entities', 'delete_entities'];

/** A host knowing `widget` and `gadget`; `active` names the types active in that project. */
function hostOf(active: readonly string[]) {
  const module = (type: string) => ({
    type,
    label: type.toUpperCase(),
    systemPrompt: { mcpToolsLine: `${type}-tools: frob` },
  });
  const known = ['widget', 'gadget'];
  return {
    getAvailable: (t: string) => (known.includes(t) ? module(t) : undefined),
    isActive: (t: string) => active.includes(t),
    getEntity: (t: string) => (active.includes(t) ? module(t) : undefined),
    listEntities: () => active.map(module),
  } as unknown as EntityReadSide['host'];
}

/** A core whose answers name the project they come from. */
function coreOf(project: string) {
  const seen: Array<{ op: string; input: unknown }> = [];
  const core = {
    seen,
    getEntities: (input: { type: string; slugs: string[] }) => (
      seen.push({ op: 'getEntities', input }),
      {
        type: input.type,
        selectedFields: ['name', 'body'],
        results: input.slugs.map((slug) => ({
          slug,
          entity: {
            type: input.type,
            slug,
            title: `${slug} in ${project}`,
            hasBody: true,
            bodyBytes: 12,
            bodyOperation: 'get_field_content',
          },
        })),
      }
    ),
    listEntities: (input: unknown) => (
      seen.push({ op: 'listEntities', input }),
      { mode: 'items', items: [{ slug: `w-${project}`, title: project }], total: 1, hasMore: false }
    ),
    searchEntities: (input: unknown) => (
      seen.push({ op: 'searchEntities', input }),
      { mode: 'map', items: [{ slug: `w-${project}`, title: project, matchCount: 1 }], total: 1, hasMore: false, searchedFields: ['title'] }
    ),
    getFieldContent: (input: { type: string; slug: string; field: string }) => (
      seen.push({ op: 'getFieldContent', input }),
      { ...input, content: `content of ${project}`, bytes: 13 }
    ),
    resolveIdentity: (input: unknown) => (
      seen.push({ op: 'resolveIdentity', input }),
      { candidates: [{ type: 'widget', slug: `w-${project}`, title: project, score: 1 }], truncated: false }
    ),
    describeTypes: ({ types }: { types?: string[] }) => ({
      types: (types ?? ['widget', 'gadget']).map((type) => ({
        type,
        constraints: [],
        contentFields: [{ field: 'body', operation: 'get_field_content' }],
        selectableFields: ['name', 'body'],
      })),
    }),
  };
  return core;
}

function rig(
  opts: {
    currentType?: string;
    ownActive?: string[];
    targets?: Record<string, { active: string[]; core?: ReturnType<typeof coreOf> }>;
    /** Overrides the current type's modes toward others. */
    others?: Readonly<Record<string, CellMode>>;
    /** The current project's relation, read at every call. */
    readAccess?: () => AccessConfig | undefined;
  } = {},
) {
  const own = coreOf('A');
  const targets = opts.targets ?? { B: { active: ['widget', 'gadget'] } };
  const targetCores: Record<string, ReturnType<typeof coreOf>> = {};
  for (const [id, t] of Object.entries(targets)) targetCores[id] = t.core ?? coreOf(id);
  const reader = createCrossProjectReader({
    currentProjectId: 'A',
    currentCapabilities: projectCapabilitySet(TYPES[opts.currentType ?? 'reader']!),
    currentOthers: opts.others ?? (READERS.has(opts.currentType ?? 'reader') ? READER_OTHERS : {}),
    ...(opts.readAccess ? { readAccess: opts.readAccess } : {}),
    workspaceProjects: () => WORKSPACE,
    capabilitiesOfCopy: (copy) => (copy && TYPES[copy] ? projectCapabilitySet(TYPES[copy]!) : null),
    withReleasedContext: async <T,>(id: string, call: (ctx: ProjectContext, signal: AbortSignal) => Promise<T>) => {
      const t = targets[id];
      if (!t) return { state: 'building' as const };
      const ctx = {
        projectId: id,
        entityReads: { host: hostOf(t.active), discovery: targetCores[id] },
      } as unknown as ProjectContext;
      return { state: 'ready' as const, value: await call(ctx, new AbortController().signal) };
    },
  });
  const entityStore = { hashOf: vi.fn(() => 'file-hash-A') };
  const deps = {
    host: hostOf(opts.ownActive ?? ['widget']),
    discovery: own,
    entityStore,
    crossProjectReader: reader,
  } as unknown as EntityToolsDeps;
  const tools = buildEntityTools(deps);
  return { tools, own, targetCores };
}

type Tools = ReturnType<typeof rig>['tools'];

/**
 * 2.2.8 (M43 `r7tzdg5b`, M77 `n9aokqj2`): the tools as a `chat` turn of a
 * project whose type has every cell toward others in mode `none` gets them —
 * through the turn's cell filter, which withdraws an undeclared `project`.
 */
function inTurn(tools: Tools, others: Readonly<Record<string, CellMode>> = {}): Tools {
  const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
  const gate = turnCellGateFor(chat, {
    parentThreadId: null,
    capabilities: projectCapabilitySet(['pages', 'entities']),
    others,
    projectId: 'A',
  });
  const gated = gateServerByCells(gate, 'entity-tools', createMcpServer({ name: 'entity-tools', tools }));
  return [...(gated?.tools ?? [])] as unknown as Tools;
}

async function invoke(tools: Tools, name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name)!;
  const res = (await tool.handler(args, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

/** Parses the arguments against the DECLARED schema first, as the MCP transport does. */
async function invokeThroughSchema(tools: Tools, name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name)! as unknown as {
    inputSchema: unknown;
    handler: (a: Record<string, unknown>, extra: unknown) => Promise<unknown>;
  };
  const schema = tool.inputSchema instanceof z.ZodType ? tool.inputSchema : z.object(tool.inputSchema as z.ZodRawShape);
  const parsed = (await schema.parseAsync(args)) as Record<string, unknown>;
  const res = (await tool.handler(parsed, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

const params = (tools: Tools, name: string) => declaredParams(tools.find((t) => t.name === name) as unknown as DeclaredTool);
const paramNames = (tools: Tools, name: string) => params(tools, name).map((p) => p.name);

describe('entity-tools — `project` on the six reads (M13 gpp6cy0t, pmm7cm4c, 2.1.167)', () => {
  it('[entity:entity-tools-get-entities] [entity:entity-tools-list-entities] [entity:entity-tools-search-entities] [entity:entity-tools-get-field-content] [entity:entity-tools-describe-entity-type] [entity:entity-tools-resolve-identity] declares `project` with the record text on the six reads with cross-project-read; the mutations never', () => {
    const { tools } = rig();
    for (const name of SIX_READS) {
      expect(params(tools, name).find((p) => p.name === 'project'), name).toEqual({
        name: 'project',
        type: 'string',
        required: false,
        description: PROJECT_PARAM_DESCRIPTION,
      });
    }
    for (const name of MUTATIONS) expect(paramNames(tools, name), name).not.toContain('project');
  });

  it('[ac:ac-w-turze-projektu-bez-cross-project-re] in a turn that does not declare it none of the six reads has `project`; one passed anyway is refused, not read as the current project', async () => {
    const built = rig({ currentType: 'plain' });
    const own = built.own;
    const tools = inTurn(built.tools);
    for (const name of [...SIX_READS, ...MUTATIONS]) expect(paramNames(tools, name), name).not.toContain('project');
    const argsOf: Record<string, Record<string, unknown>> = {
      get_entities: { type: 'widget', slugs: ['w1'] },
      list_entities: { type: 'widget' },
      search_entities: { type: 'widget', query: 'x' },
      get_field_content: { type: 'widget', slug: 'w1', field: 'body' },
      describe_entity_type: {},
      resolve_identity: { query: 'w' },
    };
    for (const name of SIX_READS) {
      const res = await invokeThroughSchema(tools, name, { ...argsOf[name], project: 'B' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('VALIDATION');
    }
    expect(own.seen).toEqual([]);
  });

  it('[ac:ac-rekordy-zwrocone-przez-get-entities-z] records from a foreign `project` carry no `hash`; their content-field descriptors stay and the envelope echoes `project`', async () => {
    const { tools, own, targetCores } = rig();
    const res = await invoke(tools, 'get_entities', { type: 'widget', slugs: ['w1'], select: ['name', 'body'], project: 'B' });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({
      type: 'widget',
      project: 'B',
      selectedFields: ['name', 'body'],
      results: [
        {
          slug: 'w1',
          entity: {
            type: 'widget',
            slug: 'w1',
            title: 'w1 in B',
            hasBody: true,
            bodyBytes: 12,
            bodyOperation: 'get_field_content',
          },
        },
      ],
    });
    expect(own.seen).toEqual([]);
    // `project` is the addressing, never forwarded to the core
    expect(targetCores.B!.seen[0]!.input).not.toHaveProperty('project');
  });

  it('[ac:ac-rekord-encji-zwrocony-przez-get-entit] on the current project, named or omitted, every record carries the file `hash`, also under a narrow `select`', async () => {
    const { tools } = rig();
    for (const args of [
      { type: 'widget', slugs: ['w1'], select: [] },
      { type: 'widget', slugs: ['w1'], select: ['name'], project: 'A' },
    ]) {
      const res = await invoke(tools, 'get_entities', args);
      expect(res.body).not.toHaveProperty('project');
      const entity = (res.body.results as Array<{ entity: Record<string, unknown> }>)[0]!.entity;
      expect(entity.hash).toBe('file-hash-A');
    }
  });

  it('[ac:ac-typ-aktywny-w-projekcie-docelowym-a-n] a type active in the target and inactive in the current project is readable with `project`', async () => {
    const { tools } = rig({ ownActive: ['widget'], targets: { B: { active: ['widget', 'gadget'] } } });
    expect((await invoke(tools, 'get_entities', { type: 'gadget', slugs: ['g1'] })).body.code).toBe('INACTIVE_TYPE');
    const res = await invoke(tools, 'get_entities', { type: 'gadget', slugs: ['g1'], project: 'B' });
    expect(res.isError).toBe(false);
    expect((res.body.results as Array<{ entity: { title: string } }>)[0]!.entity.title).toBe('g1 in B');
  });

  it('[ac:ac-odczyt-entity-tools-z-obcym-project-d] a type active in the current project and inactive in the target ends in INACTIVE_TYPE on every typed read', async () => {
    const { tools, targetCores } = rig({ ownActive: ['widget', 'gadget'], targets: { B: { active: ['widget'] } } });
    const argsOf: Record<string, Record<string, unknown>> = {
      get_entities: { type: 'gadget', slugs: ['g1'] },
      list_entities: { type: 'gadget' },
      search_entities: { type: 'gadget', query: 'x' },
      get_field_content: { type: 'gadget', slug: 'g1', field: 'body' },
      describe_entity_type: { type: 'gadget' },
    };
    for (const [name, args] of Object.entries(argsOf)) {
      const res = await invoke(tools, name, { ...args, project: 'B' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('INACTIVE_TYPE');
      expect(String(res.body.error), name).toContain("'B'");
    }
    expect(targetCores.B!.seen).toEqual([]);
  });

  it('[ac:ac-describe-entity-type-z-obcym-project] describe_entity_type with a foreign `project` returns entries without createSchema, updateSchema and customToolsLine, over the target\'s active types', async () => {
    const { tools } = rig({ ownActive: ['widget'], targets: { B: { active: ['widget', 'gadget'] } } });
    const res = await invoke(tools, 'describe_entity_type', { project: 'B' });
    expect(res.isError).toBe(false);
    expect(res.body.project).toBe('B');
    const types = res.body.types as Array<Record<string, unknown>>;
    expect(types.map((t) => t.type)).toEqual(['widget', 'gadget']);
    for (const t of types) {
      expect(t).not.toHaveProperty('createSchema');
      expect(t).not.toHaveProperty('updateSchema');
      expect(t).not.toHaveProperty('customToolsLine');
      expect(t.selectableFields).toEqual(['name', 'body']);
      expect(t.crudSupported).toBe(true);
    }
    // the current project's entry keeps them
    const mine = await invoke(tools, 'describe_entity_type', { type: 'widget' });
    expect(mine.body).not.toHaveProperty('project');
    const entry = (mine.body.types as Array<Record<string, unknown>>)[0]!;
    expect(entry).toHaveProperty('createSchema');
    expect(entry).toHaveProperty('updateSchema');
    expect(entry.customToolsLine).toBe('widget-tools: frob');
  });

  it('list_entities, search_entities, get_field_content and resolve_identity with a foreign `project` run on the target core and echo `project`', async () => {
    const { tools, own } = rig();
    const list = await invoke(tools, 'list_entities', { type: 'widget', project: 'B' });
    expect(list.body).toEqual({ type: 'widget', project: 'B', mode: 'items', items: [{ slug: 'w-B', title: 'B' }], total: 1, hasMore: false });
    const count = await invoke(tools, 'list_entities', { type: 'widget', mode: 'count', project: 'B' });
    expect(count.body).toEqual({ type: 'widget', project: 'B', mode: 'count', total: 1 });
    const search = await invoke(tools, 'search_entities', { type: 'widget', query: 'B', project: 'B' });
    expect(search.body).toMatchObject({ type: 'widget', project: 'B', items: [{ slug: 'w-B' }] });
    const field = await invoke(tools, 'get_field_content', { type: 'widget', slug: 'w1', field: 'body', project: 'B' });
    expect(field.body).toEqual({ type: 'widget', slug: 'w1', field: 'body', content: 'content of B', bytes: 13, project: 'B' });
    const ident = await invoke(tools, 'resolve_identity', { query: 'w', project: 'B' });
    expect(ident.body).toEqual({ candidates: [{ type: 'widget', slug: 'w-B', title: 'B', score: 1 }], truncated: false, project: 'B' });
    expect(own.seen).toEqual([]);
  });

  it('the admissibility step refuses a target without entities (ACCESS_DENIED level 3), outside the workspace, or not ready, with its remedy', async () => {
    const { tools } = rig({ targets: {} });
    const denied = await invoke(tools, 'list_entities', { type: 'widget', project: 'S' });
    expect(denied.isError).toBe(true);
    expect(denied.body.code).toBe('ACCESS_DENIED');
    expect(denied.body.details).toMatchObject({ level: 3, cell: 'entities:read', target: 'S' });
    expect(denied.body).not.toHaveProperty('projects');
    expect((await invoke(tools, 'resolve_identity', { query: 'w', project: 'X' })).body.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    const notReady = await invoke(tools, 'get_entities', { type: 'widget', slugs: ['w1'], project: 'B' });
    expect(notReady.body.code).toBe('PROJECT_NOT_READY');
    expect(notReady.body.state).toBe('building');
  });

  it('[section:3wkpfj2n] a project whose type has `entities:read` toward others in mode none, read directly through the executor, is ACCESS_DENIED at level 1', async () => {
    const { tools, own } = rig({ currentType: 'plain' });
    const denied = await invoke(tools, 'get_entities', { type: 'widget', slugs: ['w1'], project: 'B' });
    expect(denied.isError).toBe(true);
    expect(denied.body.code).toBe('ACCESS_DENIED');
    expect(denied.body.details).toMatchObject({ level: 1, cell: 'entities:read', target: 'B' });
    expect(own.seen).toEqual([]);
  });

  it('INDEX_STALE of the target\'s projection names the target and offers no rebuild path', async () => {
    const stale = coreOf('B');
    (stale as unknown as { listEntities: () => never }).listEntities = () => {
      throw new DiscoveryError('INDEX_STALE', 'stale', 'rebuild it');
    };
    const { tools } = rig({ targets: { B: { active: ['widget'], core: stale } } });
    await expect(invoke(tools, 'list_entities', { type: 'widget', project: 'B' })).rejects.toMatchObject({
      code: 'INDEX_STALE',
      message: expect.stringContaining("'B'"),
    });
  });
});

/**
 * 2.2.8 — criterion 5.6-01 (M43 `r7tzdg5b`, M31 `bblc0pf2`, M77 `v11xnvt3` /
 * `3wkpfj2n`): in a turn that declares `project` on the entity reads — a
 * synthetic type mode, `entities:read` toward others in mode `pick`, which
 * passes presence — a read with another project without a relation entry is
 * `ACCESS_DENIED` at level 2 carrying `entities:read`; with the relation
 * enabling it, toward a project without entities it is level 3.
 */
const PICK_OTHERS: Readonly<Record<string, CellMode>> = { 'pages:read': 'pick', 'entities:read': 'pick' };
const READ_ARGS: Record<string, Record<string, unknown>> = {
  get_entities: { type: 'widget', slugs: ['w1'] },
  list_entities: { type: 'widget' },
  search_entities: { type: 'widget', query: 'x' },
  get_field_content: { type: 'widget', slug: 'w1', field: 'body' },
  describe_entity_type: { type: 'widget' },
  resolve_identity: { query: 'w' },
};

describe('[criterion:5.6-01] entity-tools — a read with another project is ACCESS_DENIED at level 2 without relation, at level 3 toward a project lacking entities', () => {
  it('[ac:ac-wywolanie-narzedzia-odczytu-z-project] [section:r7tzdg5b] [section:v11xnvt3] [section:3wkpfj2n] the declared `project`: no relation entry → level 2 with entities:read; an allow admits B; toward the pages-only S → level 3', async () => {
    let access: AccessConfig | undefined;
    const { tools, own, targetCores } = rig({
      currentType: 'plain',
      others: PICK_OTHERS,
      readAccess: () => access,
      targets: { B: { active: ['widget', 'gadget'] }, S: { active: [] } },
    });
    const turn = inTurn(tools, PICK_OTHERS);
    // the synthetic mode declares `project` on the six reads — never on the mutations
    for (const name of SIX_READS) expect(paramNames(turn, name), name).toContain('project');
    for (const name of MUTATIONS) expect(paramNames(turn, name), name).not.toContain('project');

    // level 2: the relation does not enable entities:read toward B
    for (const name of SIX_READS) {
      const res = await invokeThroughSchema(turn, name, { ...READ_ARGS[name], project: 'B' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 2, cell: 'entities:read', target: 'B', hint: expect.any(String) });
      expect(res.body, name).not.toHaveProperty('projects');
    }
    // pages:read alone does not enable the entity reads
    access = { B: { allow: ['pages:read'] } };
    const pagesOnly = await invokeThroughSchema(turn, 'get_entities', { ...READ_ARGS.get_entities, project: 'B' });
    expect(pagesOnly.body.details).toMatchObject({ level: 2, cell: 'entities:read', target: 'B' });
    expect(targetCores.B!.seen).toEqual([]);

    // the user connects B for entities:read — the same turn reads it
    access = { B: { allow: ['entities:read'] } };
    const read = await invokeThroughSchema(turn, 'get_entities', { ...READ_ARGS.get_entities, project: 'B' });
    expect(read.isError).toBe(false);
    expect(read.body.project).toBe('B');

    // level 3: the relation enables entities:read toward S, which has no entities
    access = { S: { allow: ['entities:read'] } };
    for (const name of SIX_READS) {
      const res = await invokeThroughSchema(turn, name, { ...READ_ARGS[name], project: 'S' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 3, cell: 'entities:read', target: 'S' });
    }
    expect(targetCores.S!.seen).toEqual([]);
    expect(own.seen).toEqual([]);
  });
});
