import { describe, expect, it } from 'vitest';
import { buildBriefToolsServer } from './brief-tools.js';
import { buildTransagentToolsServer } from './transagent-tools.js';
import { BriefService } from '../services/brief.js';
import type { TransagentDispatcher } from '../services/transagent-dispatcher.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { DEFAULT_LIMITS, MAX_LIMIT, resolvePageRequest } from '../discovery/pagination.js';
import { BRIEF_TOOL_RECORDS } from '../../../tests/helpers/brief-tool-records.js';
import { expectToolMatchesToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { CATALOG } from '../operations/catalog.js';
import { toolAdmittedByProfile } from '../operations/profile-gate.js';

/**
 * 2.1.151 (M21 `01ytpznn` / `0kz2u8g7`) — `list_briefs`, moved from
 * `transagent-tools` to `brief-tools`, mounted on every `codebase_chat` thread,
 * with a pinned brief or without one. A REAL `BriefService.listBriefs` (the
 * `implemented` filter, the `generated_at` sort) over an in-memory frontmatter
 * index. Every brief has a version whose content carries a body marker, so a
 * row that leaked brief content would show it.
 */

type Rec = { rootId: string; path: string; frontmatter: Record<string, unknown> };

const BRIEFS = systemRootId('briefs');
const BODY_MARKER = 'SECRET-BRIEF-BODY';
function brief(fm: {
  title: string;
  /** `null` = a brief from a conversation (no `origin`). */
  window: { from: string | null; to: string } | null;
  generatedAt: string;
  implemented?: boolean;
}): Record<string, unknown> {
  return {
    type: 'brief',
    title: fm.title,
    ...(fm.window ? { origin: { spec: 'spec-a', from: fm.window.from, to: fm.window.to } } : {}),
    generated_at: fm.generatedAt,
    ...(fm.implemented !== undefined ? { implemented: fm.implemented } : {}),
  };
}

function serviceOver(briefs: Record<string, Record<string, unknown>>) {
  const records: Rec[] = Object.entries(briefs).map(([p, frontmatter]) => ({ rootId: BRIEFS, path: p, frontmatter }));
  const frontmatterIndexer = {
    // The real indexer answers sorted by path — the order list_briefs must NOT keep.
    findByFrontmatterType: (type: string, opts: { rootId?: string } = {}) =>
      records
        .filter((r) => r.frontmatter.type === type && (!opts.rootId || r.rootId === opts.rootId))
        .sort((a, b) => a.path.localeCompare(b.path)),
  };
  return new BriefService({
    briefsPages: { rootId: BRIEFS },
    frontmatterIndexer,
    pageVersions: {
      getLatestForPath: () => ({
        createdAt: '2026-10-10T00:00:00.000Z',
        data: { content: `---\ntype: brief\n---\n# Brief\n\n${BODY_MARKER}\n` },
      }),
    },
    chatService: { threadCountForBrief: () => 0 },
  } as unknown as ConstructorParameters<typeof BriefService>[0]);
}

function listTool(service: BriefService, briefPath: string | null = null) {
  const server = buildBriefToolsServer({ threadId: 't1', briefPath, briefService: service }, 'p1');
  const tool = server.tools.find((t) => t.name === 'list_briefs');
  if (!tool) throw new Error('list_briefs not registered');
  return { server, tool };
}

async function list(service: BriefService, args: Record<string, unknown> = {}) {
  const res = (await listTool(service).tool.handler(args)) as { isError?: boolean; content: Array<{ text: string }> };
  return {
    isError: res.isError === true,
    raw: res.content[0]!.text,
    body: JSON.parse(res.content[0]!.text) as Record<string, any>,
  };
}

const paths = (body: Record<string, any>) => (body.briefs as Array<{ path: string }>).map((b) => b.path);

describe('brief-tools · list_briefs (2.1.151)', () => {
  it('[section:01ytpznn] brief-tools carries five tools, list_briefs first, read-only, with the catalog row\'s optional implemented / limit / offset; the codebase_chat profile admits it', () => {
    for (const briefPath of [null, 'b.md']) {
      const { server, tool } = listTool(serviceOver({}), briefPath);
      expect(server.tools.map((t) => t.name)).toEqual([
        'list_briefs',
        'get_brief',
        'update_brief',
        'list_brief_versions',
        'get_brief_version',
      ]);
      const shape = tool.inputSchema as Record<string, { isOptional(): boolean }>;
      expect(Object.keys(shape).sort()).toEqual(Object.keys(CATALOG.require('list_briefs').inputSchema).sort());
      expect(Object.keys(shape).sort()).toEqual(['implemented', 'limit', 'offset']);
      for (const k of Object.keys(shape)) expect(shape[k]!.isOptional(), k).toBe(true);
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
    expect(toolAdmittedByProfile('codebase_chat', 'list_briefs')).toBe(true);
  });

  it('[ac:ac-list-briefs-wywolane-w-watku-codebase] list_briefs in a codebase_chat thread returns the project\'s briefs, by generated_at, without their content', async () => {
    const service = serviceOver({
      'a-v1-v2.md': brief({ title: 'A', window: { from: 'v1', to: 'v2' }, generatedAt: '2026-10-01T00:00:00.000Z', implemented: true }),
      'b-v2-v3.md': brief({ title: 'B', window: { from: 'v2', to: 'v3' }, generatedAt: '2026-10-02T00:00:00.000Z' }),
      'brief-2026-10-03.md': brief({ title: 'C', window: null, generatedAt: '2026-10-03T00:00:00.000Z' }),
      'initial-to-v1.md': brief({ title: 'D', window: { from: null, to: 'v1' }, generatedAt: '2026-10-04T00:00:00.000Z' }),
    });
    const { isError, raw, body } = await list(service);
    expect(isError).toBe(false);
    expect(paths(body)).toEqual(['initial-to-v1.md', 'brief-2026-10-03.md', 'b-v2-v3.md', 'a-v1-v2.md']);
    expect(body.total).toBe(4);
    expect(body.hasMore).toBe(false);
    expect(body.briefs[1]).toEqual({
      path: 'brief-2026-10-03.md',
      title: 'C',
      implemented: false,
      generatedAt: '2026-10-03T00:00:00.000Z',
    });
    expect(body.briefs[0]).toEqual({
      path: 'initial-to-v1.md',
      title: 'D',
      origin: { spec: 'spec-a', from: null, to: 'v1' },
      implemented: false,
      generatedAt: '2026-10-04T00:00:00.000Z',
    });
    for (const row of body.briefs as Array<Record<string, unknown>>) {
      for (const k of ['content', 'body', 'frontmatter', 'hash']) expect(row, k).not.toHaveProperty(k);
    }
    expect(raw).not.toContain(BODY_MARKER);

    const pending = (await list(service, { implemented: false })).body;
    expect(paths(pending)).toEqual(['initial-to-v1.md', 'brief-2026-10-03.md', 'b-v2-v3.md']);
    expect(pending.total).toBe(3);
    expect(paths((await list(service, { implemented: true })).body)).toEqual(['a-v1-v2.md']);
  });

  it('[entity:brief-tools-list-briefs] brief-tools · list_briefs: the record\'s name, description, parameters and readOnlyHint — default limit 50 and maximum 1000, default offset 0, an empty generatedAt answered as null', async () => {
    const record = BRIEF_TOOL_RECORDS['brief-tools-list-briefs'];
    expect(record).toBeDefined();
    const { tool } = listTool(serviceOver({}));
    expectToolMatchesToolRecord(tool, record!);

    const many: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 60; i++) {
      const n = String(i).padStart(3, '0');
      many[`b-${n}.md`] = brief({ title: `B${n}`, window: { from: 'v1', to: 'v2' }, generatedAt: `2026-01-01T00:00:00.${n}Z` });
    }
    many['z-undated.md'] = brief({ title: 'Z', window: null, generatedAt: '' });
    const service = serviceOver(many);

    const first = (await list(service)).body;
    expect(Object.keys(first).sort()).toEqual(['briefs', 'hasMore', 'total']);
    expect(first.briefs).toHaveLength(DEFAULT_LIMITS.listBriefs);
    expect(first.total).toBe(61);
    expect(first.hasMore).toBe(true);
    const all = (await list(service, { limit: 100 })).body;
    expect(all.briefs[60]).toEqual({ path: 'z-undated.md', title: 'Z', implemented: false, generatedAt: null });
    expect(MAX_LIMIT).toBe(1000);
    expect(resolvePageRequest({ limit: 5000 }, DEFAULT_LIMITS.listBriefs)).toEqual({ limit: 1000, offset: 0 });
  });

  it('[section:01ytpznn] transagent-tools no longer carries list_briefs', () => {
    const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;
    const server = buildTransagentToolsServer({
      parentThreadId: 'parent_1',
      dispatcher,
      patches: { listPatches: () => [] },
      plans: { listPlans: () => [] },
      projectId: 'p1',
    });
    expect(server.tools.map((t) => t.name)).not.toContain('list_briefs');
  });
});
