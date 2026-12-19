import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { getPage as coreGetPage } from '../discovery/ops/pages.js';
import { PageSource } from '../discovery/page-source.js';
import { RootSet } from '../discovery/roots.js';
import type { Root } from '../../shared/types.js';
import { createReferenceToolsServer, PROJECT_PARAM_DESCRIPTION, type ReferenceToolsDeps } from './reference-tools.js';
import { createCrossProjectReader } from '../workspace/project-addressing.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { DiscoveryError } from '../discovery/errors.js';
import type { DiscoveryCore } from '../discovery/types.js';
import type { ProjectContext } from '../workspace/project-context.js';
import { declaredParams, type DeclaredTool } from '../../../tests/helpers/read-tool-records.js';
import { gateServerByCells } from '../operations/profile-gate.js';
import { turnCellGateFor } from '../services/turn-mcp-servers.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';
import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';

/**
 * 2.1.167 — M43 `r7tzdg5b` (rule `project-addressing`) on the page reads of
 * `reference-tools`: `get_page`, `get_page_outline`, `get_sections` with an
 * optional `project`, executed in the target project's context through the
 * admissibility step (M31 `bblc0pf2`); no `hash` and an echoed `project` on a
 * foreign read; anchors resolved in the target; `INDEX_STALE` naming the target
 * without a rebuild path (M39 `7dad4wt0`, `jq37jnta`); the current project's
 * `hash` unchanged.
 *
 * Workspace: A (current, a type with the read cells toward others open), B
 * (spec: pages+entities), S (skill-like: pages only), D (no pages).
 *
 * 2.2.8 (M31 `bblc0pf2`, M77 `3wkpfj2n`): the admissibility step evaluates the
 * read's cell toward the target — `pages:read` for the page reads,
 * `entities:read` for `list_tags` and `find_references` — and refuses with
 * `ACCESS_DENIED` (`PROJECT_READ_DENIED` is gone).
 */

type Core = Partial<Record<keyof DiscoveryCore, (input: unknown) => unknown>>;

/** 2.2.8: `cross-project-read` is gone — the `reader` type has the read cells toward others open. */
const READER_OTHERS = { 'pages:read': 'open', 'entities:read': 'open' } as const;
const READERS = new Set(['reader']);
const TYPES: Record<string, readonly string[]> = {
  reader: ['pages', 'entities'],
  plain: ['pages', 'entities'],
  spec: ['pages', 'entities'],
  skill: ['pages'],
  code: ['sources'],
};
const WORKSPACE = [
  { id: 'A', projectType: 'reader' },
  { id: 'B', projectType: 'spec' },
  { id: 'S', projectType: 'skill' },
  { id: 'D', projectType: 'code' },
];

/** Overrides of the current project's access facts: its modes toward others and its relation. */
interface AccessOverride {
  others?: Readonly<Record<string, CellMode>>;
  readAccess?: () => AccessConfig | undefined;
}

function serverFor(own: Core, others: Record<string, Core>, currentType = 'reader', access: AccessOverride = {}) {
  const reader = createCrossProjectReader({
    currentProjectId: 'A',
    currentCapabilities: projectCapabilitySet(TYPES[currentType]!),
    currentOthers: access.others ?? (READERS.has(currentType) ? READER_OTHERS : {}),
    ...(access.readAccess ? { readAccess: access.readAccess } : {}),
    workspaceProjects: () => WORKSPACE,
    capabilitiesOfCopy: (copy) => (copy && TYPES[copy] ? projectCapabilitySet(TYPES[copy]!) : null),
    withReleasedContext: async <T,>(id: string, call: (ctx: ProjectContext, signal: AbortSignal) => Promise<T>) => {
      const core = others[id];
      if (!core) return { state: 'building' as const };
      const ctx = { projectId: id, specProjectReads: { current: { discovery: core } } } as unknown as ProjectContext;
      return { state: 'ready' as const, value: await call(ctx, new AbortController().signal) };
    },
  });
  return createReferenceToolsServer({ discovery: own, crossProjectReader: reader } as unknown as ReferenceToolsDeps);
}

/**
 * 2.2.8 (M43 `r7tzdg5b`, M77 `n9aokqj2`): the server as a `chat` turn of a
 * project whose type has every cell toward others in mode `none` gets it —
 * through the turn's cell filter, which withdraws an undeclared `project`.
 */
function inTurn(
  server: ReturnType<typeof serverFor>,
  others: Readonly<Record<string, CellMode>> = {},
): ReturnType<typeof serverFor> {
  const chat = CONTEXT_TYPE_ROWS.find((r) => r.value === 'chat')!;
  const gate = turnCellGateFor(chat, {
    parentThreadId: null,
    capabilities: projectCapabilitySet(['pages', 'entities']),
    others,
    projectId: 'A',
  });
  return gateServerByCells(gate, 'reference-tools', server as unknown as McpServerFactory) as unknown as ReturnType<typeof serverFor>;
}

async function invoke(server: ReturnType<typeof serverFor>, name: string, args: Record<string, unknown>) {
  const tool = server.tools.find((t) => t.name === name)!;
  const res = (await tool.handler(args, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

/**
 * Calls a tool the way the MCP transport does: the SDK parses the arguments
 * against the DECLARED schema first (a bare shape becomes a stripping
 * `z.object`), and the handler sees only what survives.
 */
async function invokeThroughSchema(server: ReturnType<typeof serverFor>, name: string, args: Record<string, unknown>) {
  const tool = server.tools.find((t) => t.name === name)! as unknown as {
    inputSchema: unknown;
    handler: (a: Record<string, unknown>, extra: unknown) => Promise<unknown>;
  };
  const schema =
    tool.inputSchema instanceof z.ZodType ? tool.inputSchema : z.object(tool.inputSchema as z.ZodRawShape);
  const parsed = (await schema.parseAsync(args)) as Record<string, unknown>;
  const res = (await tool.handler(parsed, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

const params = (server: ReturnType<typeof serverFor>, name: string) =>
  declaredParams(server.tools.find((t) => t.name === name) as unknown as DeclaredTool);
const paramNames = (server: ReturnType<typeof serverFor>, name: string): string[] =>
  params(server, name).map((p) => p.name);

const section = (project: string, anchor: string, body = `body of ${anchor} in ${project}`) => ({
  anchor,
  rootId: 'pages',
  page_path: `${project}.md`,
  heading_text: anchor,
  heading_level: 2,
  body,
});

const sectionsCore = (project: string): Core => ({
  getSections: (input) => ({
    results: (input as { anchors: string[] }).anchors.map((a) => section(project, a)),
  }),
});

describe('reference-tools — `project` on the page reads (M43 r7tzdg5b, 2.1.167)', () => {
  it('[entity:reference-tools-get-page] [entity:reference-tools-get-page-outline] [entity:reference-tools-get-sections] declares `project` with the record text whenever it has a reader; a turn that does not declare it gets the reads without it', () => {
    const withCap = serverFor({}, {});
    const without = inTurn(serverFor({}, {}, 'plain'));
    const noReader = createReferenceToolsServer({ discovery: {} } as unknown as ReferenceToolsDeps);
    for (const name of ['get_page', 'get_page_outline', 'get_sections']) {
      expect(paramNames(withCap, name), name).toContain('project');
      expect(paramNames(without, name), name).not.toContain('project');
      expect(paramNames(noReader as unknown as ReturnType<typeof serverFor>, name), name).not.toContain('project');
      expect(params(withCap, name).find((p) => p.name === 'project'), name).toEqual({
        name: 'project',
        type: 'string',
        required: false,
        description: PROJECT_PARAM_DESCRIPTION,
      });
    }
    expect(PROJECT_PARAM_DESCRIPTION).toBe(
      'Id of a workspace project, as list_projects returns it; defaults to the current project. Naming another project reads that project: the response echoes `project`, carries no `hash`, and every follow-up call must pass the same `project`.',
    );
  });

  it('[ac:ac-w-turze-projektu-z-cross-project-read-2] get_sections with `project` naming another spec project returns that project\'s sections', async () => {
    const res = await invoke(serverFor(sectionsCore('A'), { B: sectionsCore('B') }), 'get_sections', {
      anchors: ['aaaa0001'],
      project: 'B',
    });
    expect(res.isError).toBe(false);
    expect(res.body.results).toEqual([section('B', 'aaaa0001')]);
    expect(res.body.project).toBe('B');
    expect(res.body).not.toHaveProperty('hash');
  });

  it('[ac:ac-w-turze-projektu-z-cross-project-read-3] get_sections with `project` naming a Skill project returns that project\'s sections', async () => {
    const res = await invoke(serverFor(sectionsCore('A'), { S: sectionsCore('S') }), 'get_sections', {
      anchors: ['skil0001'],
      project: 'S',
    });
    expect(res.isError).toBe(false);
    expect(res.body.results).toEqual([section('S', 'skil0001')]);
    expect(res.body.project).toBe('S');
  });

  it('[ac:ac-anchor-przekazany-do-get-sections-z-o] an anchor resolves in the target\'s index even where the current project has it too', async () => {
    const seenA: unknown[] = [];
    const own: Core = { getSections: (i) => (seenA.push(i), sectionsCore('A').getSections!(i)) };
    const res = await invoke(serverFor(own, { B: sectionsCore('B') }), 'get_sections', { anchors: ['same0001'], project: 'B' });
    expect(res.body.results).toEqual([section('B', 'same0001')]);
    expect(seenA).toEqual([]);
    // the current project, named or omitted, reads its own index and answers as before
    for (const args of [{ anchors: ['same0001'] }, { anchors: ['same0001'], project: 'A' }]) {
      const mine = await invoke(serverFor(sectionsCore('A'), { B: sectionsCore('B') }), 'get_sections', args);
      expect(mine.body).toEqual({ results: [section('A', 'same0001')] });
    }
  });

  it('[ac:ac-get-page-z-obcym-project-zwraca-stron] get_page with a foreign `project` returns the page without `hash`, echoing `project`', async () => {
    const page = (project: string) => ({
      rootId: 'pages',
      path: 'p.md',
      hash: `hash-of-${project}`,
      results: [{ anchor: 'pppp0001', heading_text: 'P', heading_level: 1, body: `in ${project}` }],
    });
    const seen: unknown[] = [];
    const res = await invoke(
      serverFor({ getPage: () => page('A') }, { B: { getPage: (i) => (seen.push(i), page('B')) } }),
      'get_page',
      { rootId: 'pages', path: 'p.md', project: 'B' },
    );
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ rootId: 'pages', path: 'p.md', project: 'B', results: page('B').results });
    expect(Object.keys(res.body)).toEqual(['rootId', 'path', 'project', 'results']);
    // `project` is the addressing, never forwarded to the core
    expect(seen).toEqual([{ rootId: 'pages', path: 'p.md' }]);
  });

  it('[ac:ac-get-page-zwraca-hash-liczony-z-pelneg] [ac:ac-get-page-zwraca-tresc-i-wazny-expecte] the current project\'s get_page keeps its full-file `hash`, also cut and also while the index refuses', async () => {
    const cut = {
      rootId: 'pages',
      path: 'p.md',
      hash: 'full-file-hash',
      results: [{ anchor: 'pppp0001', heading_text: 'P', heading_level: 1, body: 'x', truncated: true }],
      truncated: true,
      message: 'cut: pppp0001 — get_sections, then update_sections with hash',
    };
    const stale = new DiscoveryError('INDEX_STALE', 'stale', 'rebuild');
    const own: Core = {
      getPage: () => cut,
      getSections: () => { throw stale; },
      getPageOutline: () => { throw stale; },
    };
    for (const args of [{ rootId: 'pages', path: 'p.md' }, { rootId: 'pages', path: 'p.md', project: 'A' }]) {
      const res = await invoke(serverFor(own, {}), 'get_page', args);
      expect(res.body).toEqual(cut);
    }
    expect((await invoke(serverFor(own, {}), 'get_sections', { anchors: ['pppp0001'] })).body.code).toBe('INDEX_STALE');
  });

  it('[ac:ac-get-page-outline-niesie-hash-strony-w] [ac:ac-redakcja-strony-przekraczajacej-budze] the current project\'s outline carries `hash` on the envelope; a foreign one carries `project` instead', async () => {
    const outline = (project: string) => ({
      rootId: 'pages',
      path: 'p.md',
      hash: `hash-of-${project}`,
      sections: [{ anchor: 'pppp0001', heading: 'P', level: 1, size: 3 }],
    });
    const server = serverFor({ getPageOutline: () => outline('A') }, { B: { getPageOutline: () => outline('B') } });
    const mine = await invoke(server, 'get_page_outline', { rootId: 'pages', path: 'p.md' });
    expect(mine.body).toEqual(outline('A'));
    const theirs = await invoke(server, 'get_page_outline', { rootId: 'pages', path: 'p.md', project: 'B' });
    expect(theirs.body).toEqual({ rootId: 'pages', path: 'p.md', project: 'B', sections: outline('B').sections });
    expect(theirs.body).not.toHaveProperty('hash');
  });

  it('[ac:ac-section-ref-w-tresci-odczytanej-z-obc] a <section_ref/> in a body read from another project comes back raw', async () => {
    const raw = 'see <section_ref anchor="zzzz0001"/> there';
    const res = await invoke(
      serverFor({}, { B: { getSections: () => ({ results: [section('B', 'bbbb0001', raw)] }) } }),
      'get_sections',
      { anchors: ['bbbb0001'], project: 'B' },
    );
    expect((res.body.results as Array<{ body: string }>)[0]!.body).toBe(raw);
  });

  it('[ac:ac-wskazowka-naprawy-index-stale-w-odpow] INDEX_STALE from another project names it and offers no rebuild path', async () => {
    const { indexStale } = await import('../discovery/errors.js');
    const stale = indexStale('sections', ['pages/p.md']);
    const server = serverFor({ getSections: () => { throw stale; } }, { B: { getSections: () => { throw stale; } } });
    const theirs = await invoke(server, 'get_sections', { anchors: ['bbbb0001'], project: 'B' });
    expect(theirs.isError).toBe(true);
    expect(theirs.body.code).toBe('INDEX_STALE');
    expect(theirs.body.error).toContain("'B'");
    expect(String(theirs.body.hint)).toContain("'B'");
    expect(String(theirs.body.hint)).not.toMatch(/rebuild it|POST|Settings/i);
    // the current project's refusal keeps its rebuild path
    const mine = await invoke(server, 'get_sections', { anchors: ['bbbb0001'] });
    expect(mine.body).toEqual({ error: stale.message, code: 'INDEX_STALE', hint: stale.hint });
  });

  it('a cut foreign read carries `project` in its continuation message', async () => {
    const res = await invoke(
      serverFor({}, { B: { getSections: () => ({ results: [], truncated: true, message: 'more beneath — list them with get_page_outline' }) } }),
      'get_sections',
      { anchors: ['bbbb0001'], project: 'B' },
    );
    expect(Object.keys(res.body)).toEqual(['results', 'project', 'truncated', 'message']);
    expect(res.body.message).toContain('project: "B"');
  });

  it('[ac:ac-redakcja-strony-przekraczajacej-budze] [ac:ac-get-page-z-obcym-project-zwraca-stron] a cut foreign get_page proposes get_sections with `project` and arms no write; the current project\'s cut keeps its write', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-tools-foreign-cut-'));
    try {
      fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
      const body = 'x'.repeat(1000);
      fs.writeFileSync(
        path.join(dir, 'pages', 'big.md'),
        ['cccc0001', 'cccc0002', 'cccc0003'].map((a) => `<!-- anchor: ${a} -->\n## ${a}\n\n${body}\n`).join('\n'),
      );
      const root: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };
      const pages = new PageSource(dir, [root]);
      const roots = new RootSet([root]);
      const realCore: Core = {
        getPage: ((input: Parameters<DiscoveryCore['getPage']>[0], options?: Parameters<DiscoveryCore['getPage']>[1]) =>
          coreGetPage(pages, roots, input, 1600, options)) as unknown as (input: unknown) => unknown,
      };
      const server = serverFor(realCore, { B: realCore });

      const theirs = await invoke(server, 'get_page', { rootId: 'pages', path: 'big.md', project: 'B' });
      expect(theirs.isError).toBe(false);
      expect(theirs.body.truncated).toBe(true);
      expect(theirs.body).not.toHaveProperty('hash');
      const message = String(theirs.body.message);
      expect(message).toMatch(/get_sections\(\{ anchors: \[[^\]]*\], project: "B" \}\)/);
      expect(message).not.toContain('expectedHash');
      expect(message).not.toContain('update_sections');

      const mine = await invoke(server, 'get_page', { rootId: 'pages', path: 'big.md' });
      expect(mine.body.hash).toEqual(expect.any(String));
      expect(String(mine.body.message)).toContain('expectedHash');
      expect(String(mine.body.message)).not.toContain('project:');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a target without pages (ACCESS_DENIED level 3), or outside the workspace, is refused by the admissibility step', async () => {
    const server = serverFor({}, {});
    const denied = await invoke(server, 'get_page', { rootId: 'pages', path: 'p.md', project: 'D' });
    expect(denied.isError).toBe(true);
    expect(denied.body.code).toBe('ACCESS_DENIED');
    expect(denied.body.details).toMatchObject({ level: 3, cell: 'pages:read', target: 'D' });
    expect(denied.body).not.toHaveProperty('projects');
    expect((await invoke(server, 'get_page_outline', { rootId: 'pages', path: 'p.md', project: 'X' })).body.code).toBe(
      'PROJECT_NOT_IN_WORKSPACE',
    );
    expect((await invoke(server, 'get_sections', { anchors: ['bbbb0001'], project: 'B' })).body.code).toBe('PROJECT_NOT_READY');
  });

  it('[section:bblc0pf2] list_tags and find_references evaluate `entities:read`: a pages-only target is ACCESS_DENIED at level 3, while its pages are read', async () => {
    const server = serverFor({}, { S: sectionsCore('S') });
    for (const [name, args] of [
      ['list_tags', {}],
      ['find_references', { target: 'section', anchor: 'skil0001' }],
    ] as const) {
      const res = await invoke(server, name, { ...args, project: 'S' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 3, cell: 'entities:read', target: 'S' });
    }
    expect((await invoke(server, 'get_sections', { anchors: ['skil0001'], project: 'S' })).isError).toBe(false);
  });

  it('[section:3wkpfj2n] a project whose type has the read cells toward others in mode none, read directly through the executor, is ACCESS_DENIED at level 1', async () => {
    const res = await invoke(serverFor({}, { B: sectionsCore('B') }, 'plain'), 'get_sections', { anchors: ['aaaa0001'], project: 'B' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 1, cell: 'pages:read', target: 'B' });
  });
});

const SEVEN_READS = ['list_pages', 'search_pages', 'get_page_outline', 'get_sections', 'get_page', 'list_tags', 'find_references'];

describe('reference-tools — `project` on the lists, search, tags and references (M19 m19mcp00, wjjr1oc0, 2.1.167)', () => {
  it('[entity:reference-tools-list-pages] [entity:reference-tools-search-pages] [entity:reference-tools-list-tags] [entity:reference-tools-find-references] declares `project` with the record text with cross-project-read; check_consistency never', () => {
    const withCap = serverFor({}, {});
    for (const name of SEVEN_READS) {
      expect(params(withCap, name).find((p) => p.name === 'project'), name).toEqual({
        name: 'project',
        type: 'string',
        required: false,
        description: PROJECT_PARAM_DESCRIPTION,
      });
    }
    expect(paramNames(withCap, 'check_consistency')).not.toContain('project');
  });

  it('[ac:ac-w-turze-projektu-bez-cross-project-re-2] in a turn that does not declare it none of the seven reads has `project`; a `project` passed anyway is refused, not read as the current project', async () => {
    const seen: unknown[] = [];
    const without = inTurn(
      serverFor({ listPages: (i) => (seen.push(i), { items: [], total: 0, hasMore: false, truncated: false }) }, {}, 'plain'),
    );
    for (const name of [...SEVEN_READS, 'check_consistency']) {
      expect(paramNames(without, name), name).not.toContain('project');
    }
    const res = await invoke(without, 'list_pages', { rootId: 'pages', project: 'B' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('VALIDATION');
    expect(seen).toEqual([]);
  });

  it('[ac:ac-w-turze-projektu-bez-cross-project-re-2] through the declared schema (as the SDK parses it) a `project` passed in a turn that does not declare it is refused on each of the seven reads', async () => {
    const read = (i: unknown) => {
      throw new Error(`the current project was read: ${JSON.stringify(i)}`);
    };
    const own: Core = {
      listPages: read,
      searchPages: read,
      getPageOutline: read,
      getSections: read,
      getPage: read,
      listTags: read,
      findReferences: read,
    };
    const without = inTurn(serverFor(own, { B: {} }, 'plain'));
    const argsOf: Record<string, Record<string, unknown>> = {
      list_pages: { rootId: 'pages' },
      search_pages: { regex: 'x' },
      get_page_outline: { rootId: 'pages', path: 'p.md' },
      get_sections: { anchors: ['aaaa0001'] },
      get_page: { rootId: 'pages', path: 'p.md' },
      list_tags: {},
      find_references: { target: 'section', anchor: 'aaaa0001' },
    };
    for (const name of SEVEN_READS) {
      const res = await invokeThroughSchema(without, name, { ...argsOf[name], project: 'B' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('VALIDATION');
    }
  });

  it('list_pages, search_pages and list_tags with a foreign `project` run on the target core and echo `project`', async () => {
    const listPagesOf = (p: string) => ({ items: [{ rootId: 'pages', path: `${p}.md` }], total: 1, hasMore: false, truncated: false });
    const searchOf = (p: string) => ({ mode: 'map', items: [{ kind: 'page', rootId: 'pages', path: `${p}.md`, matchCount: 1 }], total: 1, hasMore: false, truncated: false });
    const tagsOf = (p: string) => ({ items: [{ slug: `tag-${p}` }], total: 1, hasMore: false, truncated: false });
    const core = (p: string): Core => ({ listPages: () => listPagesOf(p), searchPages: () => searchOf(p), listTags: () => tagsOf(p) });
    const server = serverFor(core('A'), { B: core('B') });

    const pages = await invoke(server, 'list_pages', { rootId: 'pages', project: 'B' });
    expect(pages.body).toEqual({ ...listPagesOf('B'), project: 'B' });
    const search = await invoke(server, 'search_pages', { regex: 'x', project: 'B' });
    expect(search.body).toEqual({ ...searchOf('B'), project: 'B' });
    const tags = await invoke(server, 'list_tags', { project: 'B' });
    expect(tags.body).toEqual({ ...tagsOf('B'), project: 'B' });

    // the current project, named or omitted, answers as before — no `project` echoed
    for (const args of [{ rootId: 'pages' }, { rootId: 'pages', project: 'A' }]) {
      expect((await invoke(server, 'list_pages', args)).body).toEqual(listPagesOf('A'));
    }
    expect((await invoke(server, 'list_tags', {})).body).toEqual(tagsOf('A'));
  });

  it('[ac:ac-find-references-z-project-innym-niz-b] find_references with a foreign `project` returns the references from the target project\'s roots', async () => {
    const refsOf = (p: string) => ({
      references: [{ rootId: 'pages', pagePath: `${p}.md`, anchor: 'rrrr0001', tagType: 'section_ref', line: 3 }],
      total: 1,
      hasMore: false,
      truncated: false,
    });
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    const server = serverFor(
      { findReferences: (i) => (seenA.push(i), refsOf('A')) },
      { B: { findReferences: (i) => (seenB.push(i), refsOf('B')) } },
    );
    const res = await invoke(server, 'find_references', { target: 'section', anchor: 'rrrr0001', project: 'B' });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ ...refsOf('B'), project: 'B' });
    expect(seenA).toEqual([]);
    expect(seenB).toHaveLength(1);
    expect(seenB[0]).not.toHaveProperty('project');
  });

  it('INDEX_STALE from another project\'s list read names the target and offers no rebuild path', async () => {
    const { indexStale } = await import('../discovery/errors.js');
    const stale = indexStale('sections', ['pages/p.md']);
    const server = serverFor({}, { B: { searchPages: () => { throw stale; } } });
    const res = await invoke(server, 'search_pages', { regex: 'x', project: 'B' });
    expect(res.body.code).toBe('INDEX_STALE');
    expect(res.body.error).toContain("'B'");
    expect(String(res.body.hint)).not.toMatch(/rebuild it|POST|Settings/i);
  });

  it('[ac:ac-znacznik-odwolania-przepisany-z-inneg] check_consistency reads only the current project, so a reference copied from another project is checked against the current one', async () => {
    const seen: unknown[] = [];
    const report = { summary: { errors: 1 }, brokenReferences: [{ reason: 'missing' }] };
    const server = serverFor(
      { checkConsistency: (i) => (seen.push(i), report) },
      { B: { checkConsistency: () => { throw new Error('the target is never checked'); } } },
    );
    const res = await invoke(server, 'check_consistency', { project: 'B' });
    expect(res.body).toEqual(report);
    expect(seen).toHaveLength(1);
  });
});

/**
 * 2.2.8 — criterion 5.6-01 (M43 `r7tzdg5b`, M31 `bblc0pf2`, M77 `v11xnvt3` /
 * `3wkpfj2n`): in a turn that declares `project` on the reads — a synthetic
 * type mode, the read cells toward others in mode `pick`, which passes
 * presence (levels 1, 4, 5) — a read with another project is evaluated in call
 * mode: without a relation entry it is `ACCESS_DENIED` at level 2 carrying the
 * tool's cell; toward a project lacking the cell's subject at level 3.
 */
const PICK_OTHERS: Readonly<Record<string, CellMode>> = { 'pages:read': 'pick', 'entities:read': 'pick' };
const READ_ARGS: Record<string, Record<string, unknown>> = {
  list_pages: { rootId: 'pages' },
  search_pages: { regex: 'x' },
  get_page_outline: { rootId: 'pages', path: 'p.md' },
  get_sections: { anchors: ['aaaa0001'] },
  get_page: { rootId: 'pages', path: 'p.md' },
  list_tags: {},
  find_references: { target: 'section', anchor: 'aaaa0001' },
};
const cellOf = (name: string) => (name === 'list_tags' || name === 'find_references' ? 'entities:read' : 'pages:read');

describe('[criterion:5.6-01] reference-tools — a read with another project is ACCESS_DENIED at level 2 without relation, at level 3 toward a project lacking the subject', () => {
  it('[ac:ac-wywolanie-narzedzia-odczytu-z-project] [section:r7tzdg5b] [section:v11xnvt3] [section:3wkpfj2n] the declared `project`: no relation entry → level 2 with the tool\'s cell; an allow for pages:read admits the page reads only; a pages-only target → level 3 for entities:read', async () => {
    const read = (i: unknown) => {
      throw new Error(`the current project was read: ${JSON.stringify(i)}`);
    };
    const own = Object.fromEntries(
      ['listPages', 'searchPages', 'getPageOutline', 'getSections', 'getPage', 'listTags', 'findReferences'].map((op) => [op, read]),
    ) as Core;
    let access: AccessConfig | undefined;
    const turn = inTurn(
      serverFor(own, { B: sectionsCore('B'), S: sectionsCore('S') }, 'plain', { others: PICK_OTHERS, readAccess: () => access }),
      PICK_OTHERS,
    );
    // the synthetic mode declares `project` on the seven reads — never on check_consistency
    for (const name of SEVEN_READS) expect(paramNames(turn, name), name).toContain('project');
    expect(paramNames(turn, 'check_consistency')).not.toContain('project');

    // level 2: the relation does not enable the cell
    for (const name of SEVEN_READS) {
      const res = await invokeThroughSchema(turn, name, { ...READ_ARGS[name], project: 'B' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 2, cell: cellOf(name), target: 'B', hint: expect.any(String) });
      expect(res.body, name).not.toHaveProperty('projects');
    }

    // the user connects B for pages:read — the page read passes, the entities:read reads stay at level 2
    access = { B: { allow: ['pages:read'] } };
    const sections = await invokeThroughSchema(turn, 'get_sections', { anchors: ['bbbb0001'], project: 'B' });
    expect(sections.isError).toBe(false);
    expect(sections.body.results).toEqual([section('B', 'bbbb0001')]);
    expect(sections.body.project).toBe('B');
    for (const name of ['list_tags', 'find_references']) {
      const res = await invokeThroughSchema(turn, name, { ...READ_ARGS[name], project: 'B' });
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 2, cell: 'entities:read', target: 'B' });
    }

    // level 3: the relation enables both cells toward S, which has no entities
    access = { S: { allow: ['pages:read', 'entities:read'] } };
    for (const name of ['list_tags', 'find_references']) {
      const res = await invokeThroughSchema(turn, name, { ...READ_ARGS[name], project: 'S' });
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('ACCESS_DENIED');
      expect(res.body.details, name).toMatchObject({ level: 3, cell: 'entities:read', target: 'S' });
    }
    expect((await invokeThroughSchema(turn, 'get_sections', { anchors: ['skil0001'], project: 'S' })).isError).toBe(false);
  });
});

/**
 * 2.2.8 — criterion 5.6-03 (M43 `r7tzdg5b`, M02 `o01s9mwl`, `m02l10001`): when
 * `pages:read` passes toward another Spec or Skill project — a relation entry
 * allowing it and a mode declaring `project` (here the synthetic `pick` mode,
 * which passes presence) — `get_sections` with `project` runs in the target's
 * context and returns the target's sections, echoes `project` and carries no
 * `hash`. The current project's index is never read: two projects have
 * disjoint pages even for the same anchor.
 */
describe('[criterion:5.6-03] reference-tools — with pages:read toward a Spec or Skill project, get_sections with `project` returns its sections', () => {
  for (const [kind, target, anchor] of [
    ['Spec', 'B', 'bbbb0003'],
    ['Skill', 'S', 'skil0003'],
  ] as const) {
    it(`[section:r7tzdg5b] [section:o01s9mwl] [section:m02l10001] a ${kind} target (${target}) connected for pages:read answers get_sections with its own sections, \`project\` echoed, no \`hash\``, async () => {
      const seenOwn: unknown[] = [];
      const seenTarget: unknown[] = [];
      const own: Core = { getSections: (i) => (seenOwn.push(i), sectionsCore('A').getSections!(i)) };
      const targetCore: Core = {
        getSections: (i) => (seenTarget.push(i), { ...(sectionsCore(target).getSections!(i) as object), hash: `hash-of-${target}` }),
      };
      const access: AccessConfig = { [target]: { allow: ['pages:read'] } };
      const turn = inTurn(
        serverFor(own, { [target]: targetCore }, 'plain', { others: PICK_OTHERS, readAccess: () => access }),
        PICK_OTHERS,
      );
      expect(paramNames(turn, 'get_sections')).toContain('project');

      const res = await invokeThroughSchema(turn, 'get_sections', { anchors: [anchor], project: target });
      expect(res.isError).toBe(false);
      expect(res.body.results).toEqual([section(target, anchor)]);
      expect(res.body.project).toBe(target);
      expect(res.body).not.toHaveProperty('hash');
      expect(seenOwn).toEqual([]);
      expect(seenTarget).toHaveLength(1);
      expect(seenTarget[0]).not.toHaveProperty('project');

      // the same turn without the relation entry does not read the target
      const unconnected = inTurn(
        serverFor(own, { [target]: targetCore }, 'plain', { others: PICK_OTHERS, readAccess: () => undefined }),
        PICK_OTHERS,
      );
      const denied = await invokeThroughSchema(unconnected, 'get_sections', { anchors: [anchor], project: target });
      expect(denied.body.code).toBe('ACCESS_DENIED');
      expect(seenTarget).toHaveLength(1);
    });
  }
});
