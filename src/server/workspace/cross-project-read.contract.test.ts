import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ProjectContextCache } from './context-cache.js';
import { createCrossProjectReader } from './project-addressing.js';
import type { BackgroundBuildResult } from './bootstrap.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';
import { buildProjectTypeRegistry, hostProjectTypeRegistry, typeItemsOf, type ProjectTypeEntry } from '../project-types/registry.js';
import { HOST_PROJECT_TYPE_ENTRIES, SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { hostCapabilityRegistry } from '../project-types/capabilities.js';
import { buildFieldRegistry } from '../settings/registry.js';
import { createReferenceToolsServer, PROJECT_PARAM_DESCRIPTION, type ReferenceToolsDeps } from '../mcp/reference-tools.js';
import { buildEntityTools, type EntityReadSide, type EntityToolsDeps } from '../mcp/entity-tools.js';
import { indexStale } from '../discovery/errors.js';
import {
  getSpecProjectScope,
  type SpecProjectReadSource,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import { subagentsFor } from '../services/chat-context.js';
import { PAGES_READER_CROSS_PROJECT_READ_RULES, INTERACTION_RULES, interactionRulesForTurn } from '../services/interaction-rules.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { declaredParams, type DeclaredTool } from '../../../tests/helpers/read-tool-records.js';
import { cellModeOf, type CellMode } from '../../shared/project-types.js';
import { createMcpServer } from '../plugin-runtime/index.js';
import { gateServerByCells } from '../operations/profile-gate.js';
import { turnCellGateFor } from '../services/turn-mcp-servers.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';
import type { AccessConfig } from '../config.js';

/**
 * 2.1.167 — the positive path of `cross-project-read`, as a contract (brief
 * 2.1.161 → 2.1.167, section 2.7; M43 `r7tzdg5b` rule `project-addressing`,
 * M31 `bblc0pf2` and `cnu3wze4`).
 *
 * 2.2.8 (brief §1.1): the capability `cross-project-read` is gone. Whether a
 * turn may read other projects is the type's modes toward others (`currentOthers`)
 * evaluated by the admissibility step (M31 `bblc0pf2`, refusal `ACCESS_DENIED`) and,
 * for the turn's declarations, the Access Model's presence of `pages:read` /
 * `entities:read` toward others; here the test reader type is the one whose
 * modes are open.
 *
 * 2.2.18 (M45 `45ftkn3d`): the contract assumes nothing about which host type
 * has the read cells toward others. A type gets them by its `others` in
 * `project-types/entries.ts` — and nothing else may need to change. So every
 * scenario below runs once per type of the registry whose `pages:read` and
 * `entities:read` toward others pass: the host entries with pages and entities
 * (picked up as soon as one of them has the modes) plus one test type built
 * from the Specification entry. The capability sets
 * come from the registry and the record's type copy, the context release from
 * a REAL `ProjectContextCache`, and the tools are the turn's own servers
 * (`reference-tools`, `entity-tools`) built per project, called the way the MCP
 * transport calls them (arguments parsed against the declared schema first).
 *
 * Workspace: A (current, the reader type), B (Specification: pages + entities),
 * C (Skill: pages only), D (Codebase: no pages), P (a Specification-like type
 * without the capability — the "plain" project).
 */

// --- the registry: host entries + test types ------------------------------------------

const TEST_READER: ProjectTypeEntry = {
  ...SPEC_PROJECT_TYPE,
  slug: 'test-cross-reader',
  name: 'Test cross reader',
  position: 9990,
  railLabel: 'Cross',
  capabilities: { ...SPEC_PROJECT_TYPE.capabilities },
};
/** A Specification-like type that never carries the capability, whatever the host entries do. */
const TEST_PLAIN: ProjectTypeEntry = {
  ...SPEC_PROJECT_TYPE,
  slug: 'test-plain',
  name: 'Test plain',
  position: 9991,
  railLabel: 'Plain',
  capabilities: { ...SPEC_PROJECT_TYPE.capabilities },
};

const REGISTRY = buildProjectTypeRegistry([...HOST_PROJECT_TYPE_ENTRIES, TEST_READER, TEST_PLAIN], {
  capabilities: hostCapabilityRegistry(),
  fields: buildFieldRegistry(),
});

/** The host entries whose read cells toward others pass, with the subjects the scenarios read. */
const HOST_READERS = HOST_PROJECT_TYPE_ENTRIES.filter(
  (e) =>
    e.capabilities.subjects.includes('pages') &&
    e.capabilities.subjects.includes('entities') &&
    cellModeOf(e.capabilities.others, 'pages', 'read') !== 'none' &&
    cellModeOf(e.capabilities.others, 'entities', 'read') !== 'none',
);
/** The types with the read cells toward others passing: the host readers and the test reader type. */
const READER_TYPES = [...HOST_READERS.map((e) => e.slug), TEST_READER.slug];
const readsOthers = (copy: string | undefined): boolean => READER_TYPES.includes(copy ?? 'spec');
/**
 * 2.2.8 (M43 `r7tzdg5b`, M77 `n9aokqj2`): the test reader type's modes toward
 * others, with which a `chat` turn declares `project` on the 13 reads. A host
 * type brings its own modes ({@link othersOf}); a type whose read cells toward
 * others are `none` (here the plain type) gets no `project` in its turn.
 */
const READER_OTHERS: Readonly<Record<string, CellMode>> = { 'pages:read': 'open', 'entities:read': 'open' };
const othersOf = (copy: string | undefined): Readonly<Record<string, CellMode>> =>
  HOST_READERS.find((e) => e.slug === (copy ?? 'spec'))?.capabilities.others ?? (readsOthers(copy) ? READER_OTHERS : {});

/**
 * 2.2.18 (M77 `v11xnvt3`, level 2): the relation of the reading project A. A
 * reader type may have the read cells in mode `pick` (the Agent type), so the
 * scenarios connect every target they read — the stale entry `X` included, so
 * that an id outside the workspace reaches step 2. For a mode `open` the
 * `allow` entries change nothing.
 */
const CONNECTED: AccessConfig = Object.fromEntries(
  ['B', 'C', 'D', 'X'].map((id) => [id, { allow: ['pages:read', 'entities:read'] }]),
);
/** A relation that turns the read cells toward `X` and `B` off in either mode: no `allow`, a `deny`. */
const DISCONNECTED: AccessConfig = Object.fromEntries(
  ['B', 'X'].map((id) => [id, { deny: ['pages:read', 'entities:read'] }]),
);

const capsOf = (copy: string | undefined) => {
  const caps = REGISTRY.capabilitiesOfCopy(copy);
  if (!caps) throw new Error(`unknown project type '${String(copy)}'`);
  return caps;
};

// --- the tools ---------------------------------------------------------------------

const REFERENCE_READS = ['list_pages', 'search_pages', 'get_page_outline', 'get_sections', 'get_page', 'list_tags', 'find_references'];
const ENTITY_READS = ['get_entities', 'list_entities', 'search_entities', 'get_field_content', 'describe_entity_type', 'resolve_identity'];
const READS = [...REFERENCE_READS, ...ENTITY_READS];
/** What never takes `project`: `check_consistency` and every mutation of both servers. */
const NEVER_PROJECT = [
  'check_consistency',
  'create_tag',
  'update_tag',
  'delete_tag',
  'tag_entity',
  'untag_entity',
  'create_entities',
  'update_entities',
  'delete_entities',
];
/** The reads whose cut answer carries a continuation `message`. */
const CUT_READS = ['search_pages', 'get_page_outline', 'get_sections', 'get_page'];
/** The paged reads: a window with `hasMore`. */
const PAGED_READS = ['list_pages', 'search_pages', 'list_tags', 'find_references', 'list_entities', 'search_entities'];

const ARGS: Record<string, Record<string, unknown>> = {
  list_pages: { rootId: 'pages' },
  search_pages: { regex: 'x' },
  get_page_outline: { rootId: 'pages', path: 'p.md' },
  get_sections: { anchors: ['shared01'] },
  get_page: { rootId: 'pages', path: 'p.md' },
  list_tags: {},
  find_references: { target: 'section', anchor: 'shared01' },
  get_entities: { type: 'widget', slugs: ['w1'] },
  list_entities: { type: 'widget' },
  search_entities: { type: 'widget', query: 'w' },
  get_field_content: { type: 'widget', slug: 'w1', field: 'body' },
  describe_entity_type: {},
  resolve_identity: { query: 'w' },
};

/** The `project` parameter of the 13 reads, word for word (brief section 2.3). */
const PROJECT_PARAM_TEXT =
  'Id of a workspace project, as list_projects returns it; defaults to the current project. Naming another project reads that project: the response echoes `project`, carries no `hash`, and every follow-up call must pass the same `project`.';

// --- the projects' read sides ------------------------------------------------------------

/** A read core whose every answer is marked with the project it comes from (`«B»`). */
function coreOf(p: string) {
  const mark = `«${p}»`;
  const state = { stale: false, hang: false, onRead: null as null | (() => void), seen: [] as string[] };
  const read = (op: string) => {
    state.seen.push(op);
    const hook = state.onRead;
    state.onRead = null;
    hook?.();
    if (state.stale) throw indexStale('sections', [`pages/${p}.md`]);
  };
  return {
    state,
    listPages: () => (read('listPages'), { items: [{ rootId: 'pages', path: `${p}.md`, title: mark }], total: 2, hasMore: true, truncated: false }),
    searchPages: () => (
      read('searchPages'),
      {
        mode: 'map',
        items: [{ kind: 'page', rootId: 'pages', path: `${p}.md`, title: mark, matchCount: 1 }],
        total: 2,
        hasMore: true,
        truncated: true,
        message: 'cut by the response budget — narrow it with rootId or anchors',
      }
    ),
    getPageOutline: () => (
      read('getPageOutline'),
      {
        rootId: 'pages',
        path: 'p.md',
        hash: `hash-of-${p}`,
        sections: [{ anchor: 'shared01', heading: mark, level: 1, size: 3 }],
        truncated: true,
        message: 'the outline was cut — read the rest with get_sections',
      }
    ),
    getSections: (input: { anchors: string[] }) => {
      read('getSections');
      if (state.hang) return new Promise<never>(() => {});
      return {
        results: input.anchors.map((anchor) => ({
          anchor,
          rootId: 'pages',
          page_path: `${p}.md`,
          heading_text: anchor,
          heading_level: 2,
          body: `${mark} ${anchor} — see <section_ref anchor="zzzz0001"/>`,
        })),
        truncated: true,
        message: 'more beneath — list them with get_page_outline',
      };
    },
    getPage: (_input: unknown, options?: { foreignProject?: string }) => (
      read('getPage'),
      {
        rootId: 'pages',
        path: 'p.md',
        hash: `hash-of-${p}`,
        results: [{ anchor: 'shared01', heading_text: mark, heading_level: 1, truncated: true }],
        truncated: true,
        message:
          options?.foreignProject === undefined
            ? 'cut: shared01 — get_sections, then update_sections with expectedHash'
            : `cut: shared01 — get_sections({ anchors: ["shared01"], project: "${options.foreignProject}" })`,
      }
    ),
    listTags: () => (read('listTags'), { items: [{ slug: `tag-${p}`, name: mark }], total: 2, hasMore: true, truncated: false }),
    findReferences: () => (
      read('findReferences'),
      {
        references: [{ rootId: 'pages', pagePath: `${p}.md`, anchor: mark, tagType: 'section_ref', line: 1 }],
        total: 2,
        hasMore: true,
        truncated: false,
      }
    ),
    checkConsistency: () => (read('checkConsistency'), { summary: { errors: 0, of: mark } }),
    getEntities: (input: { type: string; slugs: string[] }) => (
      read('getEntities'),
      {
        type: input.type,
        selectedFields: ['name', 'body'],
        results: input.slugs.map((slug) => ({
          slug,
          entity: { type: input.type, slug, title: `${slug} ${mark}`, hasBody: true, bodyBytes: 12, bodyOperation: 'get_field_content' },
        })),
      }
    ),
    listEntities: () => (read('listEntities'), { mode: 'items', items: [{ slug: `w-${p}`, title: mark }], total: 2 }),
    searchEntities: () => (
      read('searchEntities'),
      { mode: 'map', items: [{ slug: `w-${p}`, title: mark, matchCount: 1 }], total: 2, hasMore: true, searchedFields: ['title'] }
    ),
    getFieldContent: (input: { type: string; slug: string; field: string }) => (
      read('getFieldContent'),
      { ...input, content: `content ${mark}`, bytes: 13 }
    ),
    resolveIdentity: () => (
      read('resolveIdentity'),
      { candidates: [{ type: 'widget', slug: `w-${p}`, title: mark, score: 1 }], truncated: false }
    ),
    describeTypes: ({ types }: { types?: string[] }) => ({
      types: (types ?? KNOWN_TYPES).map((type) => ({
        type,
        constraints: [{ note: mark }],
        contentFields: [{ field: 'body', operation: 'get_field_content' }],
        selectableFields: ['name', 'body'],
      })),
    }),
  };
}
type FakeCore = ReturnType<typeof coreOf>;

const KNOWN_TYPES = ['widget', 'gadget', 'sprocket'];
/** `gadget` is active in B but not in A; `sprocket` in A but not in B. */
const activeIn = (id: string): string[] => (id === 'A' ? ['widget', 'sprocket'] : ['widget', 'gadget']);

function hostOf(active: readonly string[]): EntityReadSide['host'] {
  const module = (type: string) => ({ type, label: type.toUpperCase(), systemPrompt: { mcpToolsLine: `${type}-tools: frob` } });
  return {
    getAvailable: (t: string) => (KNOWN_TYPES.includes(t) ? module(t) : undefined),
    isActive: (t: string) => active.includes(t),
    getEntity: (t: string) => (active.includes(t) ? module(t) : undefined),
    listEntities: () => active.map(module),
  } as unknown as EntityReadSide['host'];
}

const RELEASE = { id: 1, name: 'r1', description: '', createdBy: 'agent', createdAt: '2026-12-01T00:00:00.000Z' };

/** One workspace with A of the reader type `readerType`. */
function worldOf(readerType: string) {
  const rec = (id: string, projectType: string): ProjectRecord => ({ id, cwd: `/w/${id}`, projectType });
  const ws: ProjectRecord[] = [rec('A', readerType), rec('B', 'spec'), rec('C', 'skill'), rec('D', 'codebase'), rec('P', TEST_PLAIN.slug)];
  const cores = new Map<string, FakeCore>(ws.map((p) => [p.id, coreOf(p.id)]));
  const core = (id: string): FakeCore => cores.get(id)!;
  const ctxOf = (id: string): ProjectContext =>
    ({
      projectId: id,
      hasInFlightTurn: () => false,
      dispose: vi.fn(async () => {}),
      specProjectReads: {
        current: { discovery: core(id) },
        release: { releaseService: { listReleases: () => [RELEASE] }, roots: () => [{ id: 'pages' }] },
      },
      entityReads: { host: hostOf(activeIn(id)), discovery: core(id) },
    }) as unknown as ProjectContext;
  /** The ids of the workspace's projects whose type copy carries `capability`. */
  const idsWith = (capability: string) => ws.filter((p) => capsOf(p.projectType).has(capability)).map((p) => p.id);
  return { ws, core, ctxOf, idsWith };
}
type World = ReturnType<typeof worldOf>;

// --- the context cache --------------------------------------------------------------

type Outcome = 'ready' | 'needs-activation' | 'failed' | 'building';

const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const c of caches.splice(0)) await c.disposeAll();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await flush();
};

/** A real cache whose background builds end as `outcomes` says (`building`: held open). */
function cacheOf(world: World, outcomes: Record<string, Outcome> = {}) {
  const activated: string[] = [];
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return world.ctxOf(p.id);
    },
    {
      background: (p, signal) =>
        new Promise<BackgroundBuildResult<ProjectContext>>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason as Error));
          const o = outcomes[p.id] ?? 'ready';
          if (o === 'ready') resolve({ state: 'ready', context: world.ctxOf(p.id) });
          else if (o === 'needs-activation') resolve({ state: 'needs-activation', needs: [] });
          else if (o === 'failed') reject(new Error('boom'));
          // 'building': never settles until the shutdown aborts it
        }),
    },
  );
  caches.push(cache);
  return { cache, activated };
}

// --- the turn's servers, built per project ------------------------------------------------

interface TurnTool {
  name: string;
  description: string;
  inputSchema: unknown;
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;
}

/**
 * The read tools of a turn of project `currentId`: `reference-tools` and
 * `entity-tools` built for that project, its capability set read from the
 * registry for the type copy in its record — as `project-context.ts` builds
 * them — over the given cache's context release.
 */
function turnOf(world: World, currentId: string, cache?: ProjectContextCache, access: AccessConfig = CONNECTED) {
  const own = world.ws.find((p) => p.id === currentId)!;
  const withReleasedContext = cache
    ? <T,>(id: string, call: (ctx: ProjectContext, signal: AbortSignal) => Promise<T>) => cache.withReleasedContext(id, call)
    : undefined;
  const reader = createCrossProjectReader({
    currentProjectId: currentId,
    currentCapabilities: capsOf(own.projectType),
    // 2.2.8 (M31 `bblc0pf2`): step 1 evaluates the read's cell — the type's modes toward others (level 1)
    currentOthers: othersOf(own.projectType),
    // 2.2.18 (M77 `tz2eshcu`, level 2): A's relation, read at every call.
    readAccess: () => access,
    workspaceProjects: () => world.ws,
    capabilitiesOfCopy: (copy) => REGISTRY.capabilitiesOfCopy(copy),
    ...(withReleasedContext ? { withReleasedContext } : {}),
  });
  const discovery = world.core(currentId);
  const reference = createReferenceToolsServer({ discovery, crossProjectReader: reader } as unknown as ReferenceToolsDeps);
  const entity = buildEntityTools({
    host: hostOf(activeIn(currentId)),
    discovery,
    entityStore: { hashOf: () => `file-hash-${currentId}` },
    crossProjectReader: reader,
  } as unknown as EntityToolsDeps);
  // 2.2.8: the servers as a `chat` turn of this project gets them — through the
  // turn's cell filter, which keeps `project` only where presence declares it.
  const gate = turnCellGateFor(CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!, {
    parentThreadId: null,
    capabilities: capsOf(own.projectType),
    others: othersOf(own.projectType),
    projectId: currentId,
  });
  const gatedReference = gateServerByCells(gate, 'reference-tools', reference);
  const gatedEntity = gateServerByCells(gate, 'entity-tools', createMcpServer({ name: 'entity-tools', tools: entity }));
  const tools = [
    ...((gatedReference?.tools ?? []) as unknown as TurnTool[]),
    ...((gatedEntity?.tools ?? []) as unknown as TurnTool[]),
  ];
  return { reader, tools };
}
type Turn = ReturnType<typeof turnOf>;

const toolOf = (turn: Turn, name: string): TurnTool => {
  const tool = turn.tools.find((t) => t.name === name);
  if (!tool) throw new Error(`the turn has no tool '${name}'`);
  return tool;
};
const projectParam = (turn: Turn, name: string) =>
  declaredParams(toolOf(turn, name) as unknown as DeclaredTool).find((p) => p.name === 'project');

/** Calls a tool the way the MCP transport does: the arguments parsed against the DECLARED schema first. */
async function call(turn: Turn, name: string, args: Record<string, unknown>) {
  const tool = toolOf(turn, name);
  const schema = tool.inputSchema instanceof z.ZodType ? tool.inputSchema : z.object(tool.inputSchema as z.ZodRawShape);
  const parsed = (await schema.parseAsync(args)) as Record<string, unknown>;
  const res = (await tool.handler(parsed, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

// --- the contract ------------------------------------------------------------------

describe('cross-project-read — the registry the contract is parametrized over (scenario 10)', () => {
  it('covers the test reader type; 2.2.8: no host type carries the gone capability', () => {
    expect(READER_TYPES).toContain(TEST_READER.slug);
    expect(READER_TYPES).not.toContain(TEST_PLAIN.slug);
    for (const t of hostProjectTypeRegistry().list()) {
      expect(typeItemsOf(t)).not.toContain('cross-project-read');
    }
  });
});

describe.each(READER_TYPES)('cross-project-read — the positive path in a project of type %s (M43 r7tzdg5b, M31 bblc0pf2)', (readerType) => {
  it('[ac:ac-w-kanale-internal-parametr-project-de] [ac:ac-deklaracje-narzedzi-klasy-write-w-kan] scenario 1: the 13 reads declare `project` with the record text only in the project with the capability — per project, in one server process', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    const withCap = turnOf(world, 'A', cache);
    const without = turnOf(world, 'P', cache);
    expect(withCap.reader.enabled).toBe(true);
    expect(without.reader.enabled).toBe(false);
    expect(PROJECT_PARAM_DESCRIPTION).toBe(PROJECT_PARAM_TEXT);
    for (const name of READS) {
      expect(projectParam(withCap, name), name).toEqual({
        name: 'project',
        type: 'string',
        required: false,
        description: PROJECT_PARAM_TEXT,
      });
      expect(projectParam(without, name), name).toBeUndefined();
    }
    for (const name of NEVER_PROJECT) {
      expect(projectParam(withCap, name), name).toBeUndefined();
      expect(projectParam(without, name), name).toBeUndefined();
    }
  });

  it('[ac:ac-odpowiedz-narzedzia-odczytu-wywolaneg] [ac:ac-wskazowka-kontynuacji-w-odpowiedzi-na] [ac:ac-w-turze-projektu-z-cross-project-read] scenario 2: each of the 13 reads with `project: B` answers B\'s content, echoes `project` in the envelope and in every continuation, and carries no `hash`', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const turn = turnOf(world, 'A', cache);
    for (const name of READS) {
      const res = await call(turn, name, { ...ARGS[name], project: 'B' });
      expect(res.isError, name).toBe(false);
      expect(res.body.project, name).toBe('B');
      expect(res.body, name).not.toHaveProperty('hash');
      const text = JSON.stringify(res.body);
      expect(text, name).toContain('«B»');
      expect(text, name).not.toContain('«A»');
      // every continuation hint the answer carries names the same `project`
      if (res.body.message !== undefined) expect(String(res.body.message), name).toContain('project: "B"');
    }
    for (const name of CUT_READS) {
      const res = await call(turn, name, { ...ARGS[name], project: 'B' });
      expect(res.body.truncated, name).toBe(true);
      expect(String(res.body.message), name).toContain('project: "B"');
    }
    for (const name of PAGED_READS) {
      const res = await call(turn, name, { ...ARGS[name], project: 'B' });
      expect(res.body.hasMore, name).toBe(true);
      expect(res.body.project, name).toBe('B');
    }
    // records of another project carry no `hash`; their content descriptors stay
    const entities = await call(turn, 'get_entities', { ...ARGS.get_entities, project: 'B' });
    const entity = (entities.body.results as Array<{ entity: Record<string, unknown> }>)[0]!.entity;
    expect(entity).not.toHaveProperty('hash');
    expect(entity.bodyOperation).toBe('get_field_content');
    // nothing was read in the current project
    expect(world.core('A').state.seen).toEqual([]);
  });

  it('[ac:ac-w-turze-projektu-z-cross-project-read-3] [section:v11xnvt3] [section:3wkpfj2n] scenario 3: a Skill is read by the page reads; the entity reads refuse it and the page reads refuse a project without pages — ACCESS_DENIED at level 3, no list of projects', async () => {
    const world = worldOf(readerType);
    expect(capsOf('skill').has('pages')).toBe(true);
    expect(capsOf('skill').has('entities')).toBe(false);
    expect(capsOf('codebase').has('pages')).toBe(false);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const turn = turnOf(world, 'A', cache);
    for (const name of ['get_sections', 'get_page']) {
      const res = await call(turn, name, { ...ARGS[name], project: 'C' });
      expect(res.isError, name).toBe(false);
      expect(res.body.project, name).toBe('C');
      expect(JSON.stringify(res.body), name).toContain('«C»');
    }
    // 2.2.8 (M31 `bblc0pf2`): `list_tags` and `find_references` need the target's entities
    for (const name of [...ENTITY_READS, 'list_tags', 'find_references']) {
      const res = await call(turn, name, { ...ARGS[name], project: 'C' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 3, cell: 'entities:read', target: 'C' });
      expect(res.body, name).not.toHaveProperty('projects');
    }
    for (const name of REFERENCE_READS) {
      const cell = name === 'list_tags' || name === 'find_references' ? 'entities:read' : 'pages:read';
      const res = await call(turn, name, { ...ARGS[name], project: 'D' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 3, cell, target: 'D' });
      expect(res.body, name).not.toHaveProperty('projects');
    }
    expect(world.core('C').state.seen.every((op) => op === 'getSections' || op === 'getPage')).toBe(true);
    expect(world.core('D').state.seen).toEqual([]);
  });

  it('[ac:ac-get-page-zwraca-hash-liczony-z-pelneg] [ac:ac-rekord-encji-zwrocony-przez-get-entit] scenario 4: `project` equal to the current project answers exactly as no `project` — with `hash`, without an echo', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const turn = turnOf(world, 'A', cache);
    for (const name of READS) {
      const bare = await call(turn, name, ARGS[name]!);
      const named = await call(turn, name, { ...ARGS[name], project: 'A' });
      expect(named, name).toEqual(bare);
      expect(bare.isError, name).toBe(false);
      expect(bare.body, name).not.toHaveProperty('project');
      expect(JSON.stringify(bare.body), name).toContain('«A»');
    }
    expect((await call(turn, 'get_page', { ...ARGS.get_page, project: 'A' })).body.hash).toBe('hash-of-A');
    expect((await call(turn, 'get_page_outline', { ...ARGS.get_page_outline, project: 'A' })).body.hash).toBe('hash-of-A');
    const entities = await call(turn, 'get_entities', { ...ARGS.get_entities, project: 'A' });
    expect((entities.body.results as Array<{ entity: Record<string, unknown> }>)[0]!.entity.hash).toBe('file-hash-A');
    for (const name of READS) expect(world.core('B').state.seen, name).toEqual([]);
  });

  it('[ac:ac-anchor-przekazany-do-get-sections-z-o] [ac:ac-typ-aktywny-w-projekcie-docelowym-a-n] [ac:ac-odczyt-entity-tools-z-obcym-project-d] [ac:ac-describe-entity-type-z-obcym-project] [ac:ac-section-ref-w-tresci-odczytanej-z-obc] [ac:ac-wskazowka-naprawy-index-stale-w-odpow] scenario 5: anchors, types, references and freshness resolve in B', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const turn = turnOf(world, 'A', cache);

    // an anchor present in A and in B resolves in B
    const sections = await call(turn, 'get_sections', { anchors: ['shared01'], project: 'B' });
    const item = (sections.body.results as Array<{ body: string }>)[0]!;
    expect(item.body).toContain('«B»');
    expect(world.core('A').state.seen).not.toContain('getSections');
    // a section_ref in B's body comes back raw
    expect(item.body).toContain('<section_ref anchor="zzzz0001"/>');

    // a type active in B and inactive in A is readable
    expect((await call(turn, 'get_entities', { type: 'gadget', slugs: ['g1'] })).body.code).toBe('INACTIVE_TYPE');
    const gadget = await call(turn, 'get_entities', { type: 'gadget', slugs: ['g1'], project: 'B' });
    expect(gadget.isError).toBe(false);
    expect(JSON.stringify(gadget.body)).toContain('g1 «B»');
    // a type active in A and inactive in B is INACTIVE_TYPE there
    for (const name of ['get_entities', 'list_entities', 'search_entities', 'get_field_content', 'describe_entity_type']) {
      const res = await call(turn, name, { ...ARGS[name], type: 'sprocket', project: 'B' });
      expect(res.body.code, name).toBe('INACTIVE_TYPE');
      expect(String(res.body.error), name).toContain("'B'");
    }

    // describe_entity_type of B: no write schemas, no custom tools line
    const described = await call(turn, 'describe_entity_type', { project: 'B' });
    const types = described.body.types as Array<Record<string, unknown>>;
    expect(types.map((t) => t.type)).toEqual(activeIn('B'));
    for (const t of types) {
      expect(t).not.toHaveProperty('createSchema');
      expect(t).not.toHaveProperty('updateSchema');
      expect(t).not.toHaveProperty('customToolsLine');
    }

    // INDEX_STALE of B names B and offers no rebuild path
    world.core('B').state.stale = true;
    const stale = await call(turn, 'get_sections', { anchors: ['shared01'], project: 'B' });
    expect(stale.isError).toBe(true);
    expect(stale.body.code).toBe('INDEX_STALE');
    expect(String(stale.body.error)).toContain("'B'");
    expect(String(stale.body.hint)).toContain("'B'");
    expect(String(stale.body.hint)).not.toMatch(/rebuild it|POST|Settings/i);
    await expect(call(turn, 'list_entities', { type: 'widget', project: 'B' })).rejects.toMatchObject({
      code: 'INDEX_STALE',
      message: expect.stringContaining("'B'"),
      hint: expect.not.stringMatching(/rebuild it|POST|Settings/i),
    });
  });

  it.each(['building', 'needs-activation', 'failed'] as const)(
    '[ac:ac-odmowa-project-not-ready-przy-odczyci] [ac:ac-odmowa-project-not-ready-przy-odczyci-2] scenario 6: B %s → PROJECT_NOT_READY with that state on every read; B is not activated and the queue does not move',
    async (state) => {
      const world = worldOf(readerType);
      const { cache, activated } = cacheOf(world, { B: state });
      // B first: held open it keeps C queued behind it (the queue answers `building` too)
      cache.start([world.ws[1]!, world.ws[2]!]);
      await settle();
      const before = cache.peekStates();
      expect(before.get('B')).toBe(state);
      const turn = turnOf(world, 'A', cache);
      for (const name of READS) {
        const res = await call(turn, name, { ...ARGS[name], project: 'B' });
        expect(res.isError, name).toBe(true);
        expect(res.body.code, name).toBe('PROJECT_NOT_READY');
        expect(res.body.state, name).toBe(state);
      }
      if (state === 'building') {
        expect(before.get('C')).toBe('queued');
        const queued = await call(turn, 'get_sections', { ...ARGS.get_sections, project: 'C' });
        expect(queued.body.code).toBe('PROJECT_NOT_READY');
        expect(queued.body.state).toBe('building');
      }
      await flush();
      expect(cache.peekStates()).toEqual(before);
      expect(activated).toEqual([]);
      expect(world.core('B').state.seen).toEqual([]);
    },
  );

  it('[ac:ac-zwolnienie-kontekstu-innego-projektu] scenario 6: B\'s context released during the call → PROJECT_NOT_READY with state disposed, never a partial answer', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const turn = turnOf(world, 'A', cache);

    world.core('B').state.hang = true;
    const reading = call(turn, 'get_sections', { ...ARGS.get_sections, project: 'B' });
    await flush();
    cache.invalidate('B');
    const pages = await reading;
    expect(pages.body.code).toBe('PROJECT_NOT_READY');
    expect(pages.body.state).toBe('disposed');
    world.core('B').state.hang = false;

    await settle();
    expect(cache.peekStates().get('B')).toBe('ready');
    world.core('B').state.onRead = () => cache.invalidate('B');
    const entities = await call(turn, 'list_entities', { ...ARGS.list_entities, project: 'B' });
    expect(entities.body.code).toBe('PROJECT_NOT_READY');
    expect(entities.body.state).toBe('disposed');
  });

  it('[ac:ac-wywolanie-narzedzia-odczytu-z-project] scenario 7: an id outside the workspace → PROJECT_NOT_IN_WORKSPACE; a plain project, whose turn does not declare `project`, reading B → refused without a list', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const reader = turnOf(world, 'A', cache);
    const plain = turnOf(world, 'P', cache);
    for (const name of READS) {
      const outside = await call(reader, name, { ...ARGS[name], project: 'X' });
      expect(outside.body.code, name).toBe('PROJECT_NOT_IN_WORKSPACE');
      const denied = await call(plain, name, { ...ARGS[name], project: 'B' });
      expect(denied.isError, name).toBe(true);
      // 2.2.8 (M43 `r7tzdg5b`): an undeclared `project` is a validation error of the call
      expect(denied.body.code, name).toBe('VALIDATION');
      expect(denied.body, name).not.toHaveProperty('projects');
    }
    // 2.2.8 (M31 `bblc0pf2`, M77 `3wkpfj2n`): the plain project's executor itself refuses at
    // level 1 of the access evaluation — its type has the read cells toward others in mode none
    for (const subject of ['pages', 'entities'] as const) {
      const err = await plain.reader.read('B', subject, async () => 'read').then(
        () => null,
        (e: unknown) => e as { code?: string; details?: unknown },
      );
      expect(err?.code, subject).toBe('ACCESS_DENIED');
      expect(err?.details, subject).toMatchObject({ level: 1, cell: `${subject}:read`, target: 'B' });
    }
    // never a silent read of the current project
    expect(world.core('P').state.seen).toEqual([]);
    expect(world.core('B').state.seen).toEqual([]);
  });

  it('[section:bblc0pf2] [section:v11xnvt3] [section:3wkpfj2n] scenario 7b: the order of the refusals is ACCESS_DENIED → PROJECT_NOT_IN_WORKSPACE → PROJECT_NOT_READY on every read', async () => {
    const world = worldOf(readerType);
    const { cache, activated } = cacheOf(world, { B: 'needs-activation' });
    cache.start(world.ws.slice(1));
    await settle();
    const before = cache.peekStates();
    expect(before.get('B')).toBe('needs-activation');
    const disconnected = turnOf(world, 'A', cache, DISCONNECTED);
    const connected = turnOf(world, 'A', cache);
    for (const name of READS) {
      const cell = ENTITY_READS.includes(name) || name === 'list_tags' || name === 'find_references' ? 'entities:read' : 'pages:read';
      // 1. the relation does not connect: ACCESS_DENIED at level 2, even for an id outside the
      //    workspace and for a project that is not ready — steps 2 and 3 are never reached
      for (const target of ['X', 'B']) {
        const res = await call(disconnected, name, { ...ARGS[name], project: target });
        expect(res.body.code, `${name} ${target}`).toBe('ACCESS_DENIED');
        expect(res.body.details, `${name} ${target}`).toMatchObject({ level: 2, cell, target });
      }
      // 2. connected, outside the workspace: PROJECT_NOT_IN_WORKSPACE
      expect((await call(connected, name, { ...ARGS[name], project: 'X' })).body.code, name).toBe('PROJECT_NOT_IN_WORKSPACE');
      // 3. connected, in the workspace, not ready: PROJECT_NOT_READY with the state
      const notReady = await call(connected, name, { ...ARGS[name], project: 'B' });
      expect(notReady.body.code, name).toBe('PROJECT_NOT_READY');
      expect(notReady.body.state, name).toBe('needs-activation');
    }
    await flush();
    expect(activated).toEqual([]);
    expect(cache.peekStates()).toEqual(before);
    expect(world.core('B').state.seen).toEqual([]);
    expect(world.core('A').state.seen).toEqual([]);
  });

  it('[ac:ac-wydanie-kontekstu-innego-projektu-poz] scenario 8: the M64 reads of a spec project take no admissibility step — the same answer with or without the capability', async () => {
    const world = worldOf(readerType);
    const { cache } = cacheOf(world);
    cache.start(world.ws);
    await settle();
    const depsFor = (currentProjectId: string): SpecProjectReadsDeps => ({
      currentProjectId,
      // 2.2.8: the M64 reads evaluate releases:read over the code project's relation.
      readAccess: () => ({ B: { allow: ['releases:read'] }, C: { allow: ['releases:read'] } }),
      workspaceProjects: () => world.ws,
      states: () => cache.peekStates(),
      readyName: (id) => (cache.getLive(id) ? `Project ${id}` : null),
      readyReleaseCount: (id) => (cache.getLive(id) ? 1 : null),
      capabilitiesOfCopy: (copy) => REGISTRY.capabilitiesOfCopy(copy),
      withReleasedSource: <T,>(id: string, run: (source: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) =>
        cache.withReleasedContext(id, (ctx, signal) => run(ctx.specProjectReads!, signal)),
    });
    expect(readsOthers(TEST_PLAIN.slug)).toBe(false);
    const withoutCap = await getSpecProjectScope(depsFor('P'), { specProject: 'B' });
    const withCap = await getSpecProjectScope(depsFor('A'), { specProject: 'B' });
    expect(withoutCap.releases.map((r) => r.name)).toEqual(['r1']);
    expect(withCap).toEqual(withoutCap);
    // a Skill target, which the entity reads of the turn would refuse, is read alike
    expect((await getSpecProjectScope(depsFor('P'), { specProject: 'C' })).releases.map((r) => r.name)).toEqual(['r1']);
  });

  it('[ac:ac-odpowiedz-ask-oparta-na-odczycie-inne] scenario 9: the prompts of A carry the cross-project rules (spec-explore role and project-id rule, the ask source rule); a plain project\'s do not', () => {
    const host = { listEntities: () => [] } as unknown as ProjectPluginHost;
    const exploreOf = (copy: string) =>
      subagentsFor({ pluginHost: host }, 'chat', true, undefined, undefined, capsOf(copy), readsOthers(copy)).find((s) => s.name === 'spec-explore')!;
    const withCap = exploreOf(readerType);
    const without = exploreOf(TEST_PLAIN.slug);
    expect(withCap.prompt).toContain('and, when the parent asks, of another project of this workspace');
    expect(withCap.prompt).toContain("Every pointer you report from another project carries that project's `id`");
    expect(without.prompt).not.toContain('another project of this workspace');
    expect(withCap.tools).toEqual(without.tools);

    expect(interactionRulesForTurn('pages_reader', { readsOtherProjects: readsOthers(readerType) })).toContain(
      PAGES_READER_CROSS_PROJECT_READ_RULES,
    );
    expect(interactionRulesForTurn('pages_reader', { readsOtherProjects: readsOthers(TEST_PLAIN.slug) })).toBe(
      INTERACTION_RULES.pages_reader,
    );
  });
});
