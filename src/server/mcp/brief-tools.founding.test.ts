import { describe, expect, it, vi } from 'vitest';
import { buildBriefToolsServer } from './brief-tools.js';
import type { BriefService } from '../services/brief.js';
import { DomainError } from '../services/tags.js';

/**
 * 2.1.151 (M21 `01ytpznn`, `m21srvct` `attachNewBrief`, `47opytlw`) — a
 * `codebase_chat` thread without a brief: `get_brief` is `BRIEF_NOT_FOUND`,
 * the first `update_brief` with `title` founds a brief (no `origin`) pinned to
 * THIS thread, without `title` it is `MISSING_TITLE` and nothing is created;
 * with a pinned brief `title` is `VALIDATION` and the brief is untouched.
 */

type FakeOrigin = { specProjectId: string; fromReleaseName: string | null; toReleaseName: string; roots?: string[] };

function fakeService(opts: { canAttach?: boolean; refuseOrigin?: DomainError } = {}) {
  const files = new Map<string, string>();
  const pins = new Map<string, string>();
  const frontmatters = new Map<string, Record<string, unknown>>();
  const service = {
    attachNewBrief: vi.fn(
      async (o: { threadId: string; title: string; action: string; content: string; origin?: FakeOrigin }) => {
        if (opts.canAttach === false) throw new DomainError('VALIDATION', 'not a codebase_chat thread without a brief');
        // Like `createBrief`: a window is validated before the file and the pin.
        if (o.origin !== undefined && opts.refuseOrigin) throw opts.refuseOrigin;
        const briefPath = 'brief-2026-12-12.md';
        files.set(briefPath, `# ${o.title}\n\n${o.content}`);
        frontmatters.set(
          briefPath,
          o.origin !== undefined
            ? {
                type: 'brief',
                origin: {
                  spec: o.origin.specProjectId,
                  from: o.origin.fromReleaseName,
                  to: o.origin.toReleaseName,
                  ...(o.origin.roots && o.origin.roots.length > 0 ? { roots: o.origin.roots } : {}),
                },
              }
            : { type: 'brief' },
        );
        pins.set(o.threadId, briefPath);
        return { briefPath, hash: 'h1' };
      },
    ),
    getBrief: vi.fn(async (p: string) => {
      const body = files.get(p);
      if (body === undefined) throw new DomainError('BRIEF_NOT_FOUND', `brief '${p}' not found`);
      return { path: p, frontmatter: frontmatters.get(p) ?? { type: 'brief' }, body, content: body, hash: 'h1' };
    }),
    updateContent: vi.fn(async () => ({ newHash: 'h2' })),
    listBriefs: vi.fn(() => []),
    listVersionsAddressed: vi.fn(async () => []),
    getVersionAddressed: vi.fn(async () => null),
  };
  return { service: service as unknown as BriefService, raw: service, files, pins, frontmatters };
}

async function call(server: ReturnType<typeof buildBriefToolsServer>, name: string, args: Record<string, unknown>) {
  const tool = server.tools.find((t) => t.name === name)!;
  const res = (await tool.handler(args)) as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, any> };
}

describe('brief-tools in a codebase_chat thread without a brief (2.1.151)', () => {
  it('[ac:ac-get-brief-w-watku-codebase-chat-bez-b] get_brief in a codebase_chat thread without a brief ends with BRIEF_NOT_FOUND', async () => {
    const { service } = fakeService();
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: null, briefService: service });
    const res = await call(server, 'get_brief', {});
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('BRIEF_NOT_FOUND');
    for (const name of ['list_brief_versions', 'get_brief_version']) {
      const r = await call(server, name, name === 'get_brief_version' ? { version: 1 } : {});
      expect(r.body.code, name).toBe('BRIEF_NOT_FOUND');
    }
  });

  it('[ac:ac-update-brief-bez-title-w-watku-codeba] update_brief without title in a thread without a brief ends with MISSING_TITLE and no brief file is created', async () => {
    const { service, raw, files } = fakeService();
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: null, briefService: service });
    for (const args of [{ action: 'replace', content: 'x' }, { title: '   ', action: 'replace', content: 'x' }]) {
      const res = await call(server, 'update_brief', args);
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('MISSING_TITLE');
    }
    expect(raw.attachNewBrief).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
    // The founding call takes the action shape only.
    const edits = await call(server, 'update_brief', { title: 'T', textEdits: [{ find: 'a', replaceWith: 'b' }] });
    expect(edits.body.code).toBe('VALIDATION');
    expect(raw.attachNewBrief).not.toHaveBeenCalled();
  });

  it('[ac:ac-pierwszy-update-brief-z-title-w-watku] [ac:ac-pierwszy-update-brief-z-title-w-watku-2] [ac:ac-po-pierwszym-update-brief-z-title-w-w] the first update_brief with title founds a brief pinned to THIS thread — no expectedHash, no new thread — and the next call of the turn addresses it', async () => {
    const { service, raw, pins } = fakeService();
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: null, briefService: service });
    const res = await call(server, 'update_brief', { title: 'Retry w kliencie', action: 'replace', content: 'Body' });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ newHash: 'h1', briefPath: 'brief-2026-12-12.md' });
    expect(raw.attachNewBrief).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't1', title: 'Retry w kliencie', action: 'replace', content: 'Body' }),
    );
    expect(pins.get('t1')).toBe('brief-2026-12-12.md');
    // 2.2.36 — without `origin` the service gets none, and the brief has no window.
    expect(raw.attachNewBrief.mock.calls[0]![0]).not.toHaveProperty('origin');
    expect((await call(server, 'get_brief', {})).body.frontmatter).not.toHaveProperty('origin');
    // The brief is now the thread's: a read reaches it, and title is refused.
    expect((await call(server, 'get_brief', {})).body.path).toBe('brief-2026-12-12.md');
    expect((await call(server, 'update_brief', { title: 'again', action: 'append', content: 'x', expectedHash: 'h1' })).body.code).toBe(
      'VALIDATION',
    );
  });

  it('[ac:ac-update-brief-z-title-w-watku-z-przypi] update_brief with title in a thread with a pinned brief ends with VALIDATION and the pinned brief does not change', async () => {
    const { service, raw, files } = fakeService();
    files.set('pinned.md', '# Pinned');
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: 'pinned.md', briefService: service });
    const res = await call(server, 'update_brief', { title: 'New', action: 'replace', content: 'x', expectedHash: 'h1' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('VALIDATION');
    expect(raw.updateContent).not.toHaveBeenCalled();
    expect(raw.attachNewBrief).not.toHaveBeenCalled();
    expect(files.get('pinned.md')).toBe('# Pinned');
  });
});

/**
 * 2.2.36 (M21 `us8e3fhv`, `teov6qxc`, `47opytlw`; mcp-tool
 * `brief-tools-update-brief`) — the founding call takes an optional `origin`
 * `{ spec, from, to, roots? }`, mapped to the service's `BriefCreateOrigin`
 * and validated by `createBrief` before the file and the pin; on a thread with
 * a pinned brief `origin` is `VALIDATION`, as `title` is.
 */
describe('update_brief founding with origin (2.2.36)', () => {
  it('[ac:ac-pierwszy-update-brief-z-title-i-popra] the first update_brief with title and a valid origin founds a brief carrying that origin in its frontmatter', async () => {
    const { service, raw, pins } = fakeService();
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: null, briefService: service });
    const res = await call(server, 'update_brief', {
      title: 'Window brief',
      action: 'replace',
      content: 'Body',
      origin: { spec: 'app-spec', from: '2.2.33', to: '2.2.36', roots: ['pages'] },
    });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ newHash: 'h1', briefPath: 'brief-2026-12-12.md' });
    expect(raw.attachNewBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 't1',
        title: 'Window brief',
        origin: { specProjectId: 'app-spec', fromReleaseName: '2.2.33', toReleaseName: '2.2.36', roots: ['pages'] },
      }),
    );
    expect(pins.get('t1')).toBe('brief-2026-12-12.md');
    const read = await call(server, 'get_brief', {});
    expect(read.body.frontmatter.origin).toEqual({ spec: 'app-spec', from: '2.2.33', to: '2.2.36', roots: ['pages'] });

    // `from: null` (from the beginning) and no `roots` pass through as such.
    const second = fakeService();
    const s2 = buildBriefToolsServer({ threadId: 't2', briefPath: null, briefService: second.service });
    expect((await call(s2, 'update_brief', { title: 'T', action: 'replace', content: 'B', origin: { spec: 's', from: null, to: 'r1' } })).isError).toBe(false);
    expect(second.raw.attachNewBrief.mock.calls[0]![0].origin).toEqual({ specProjectId: 's', fromReleaseName: null, toReleaseName: 'r1' });
  });

  it('[ac:ac-pierwszy-update-brief-z-odmowionym-or] the first update_brief with a refused origin does not set brief_path of the thread and creates no file', async () => {
    for (const code of ['RELEASE_NOT_FOUND', 'BRIEF_WINDOW_REVERSED', 'BRIEF_SAME_RELEASE', 'SPEC_PROJECT_UNAVAILABLE']) {
      const { service, files, pins } = fakeService({ refuseOrigin: new DomainError(code, `window refused: ${code}`) });
      const server = buildBriefToolsServer({ threadId: 't1', briefPath: null, briefService: service });
      const res = await call(server, 'update_brief', {
        title: 'T',
        action: 'replace',
        content: 'B',
        origin: { spec: 'app-spec', from: '2.2.33', to: 'ghost' },
      });
      expect(res.isError, code).toBe(true);
      expect(res.body.code, code).toBe(code);
      expect(pins.has('t1'), code).toBe(false);
      expect(files.size, code).toBe(0);
      // The mount still addresses no brief: a read is BRIEF_NOT_FOUND.
      expect((await call(server, 'get_brief', {})).body.code, code).toBe('BRIEF_NOT_FOUND');
    }
  });

  it('[ac:ac-update-brief-z-origin-w-watku-z-przyp] update_brief with origin in a thread with a pinned brief ends with VALIDATION and the pinned brief does not change', async () => {
    const { service, raw, files } = fakeService();
    files.set('pinned.md', '# Pinned');
    const server = buildBriefToolsServer({ threadId: 't1', briefPath: 'pinned.md', briefService: service });
    const res = await call(server, 'update_brief', {
      action: 'append',
      content: 'x',
      expectedHash: 'h1',
      origin: { spec: 'app-spec', from: null, to: '2.2.36' },
    });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('VALIDATION');
    expect(raw.updateContent).not.toHaveBeenCalled();
    expect(raw.attachNewBrief).not.toHaveBeenCalled();
    expect(raw.getBrief).not.toHaveBeenCalled();
    expect(files.get('pinned.md')).toBe('# Pinned');
  });

  it('[ac:ac-liczba-encji-mcp-tool-serwera-brief-t] the brief-tools mcp-tool entities (five) match the tools mounted, with a brief and without one', () => {
    const ENTITY_TOOLS = ['get_brief', 'get_brief_version', 'list_brief_versions', 'list_briefs', 'update_brief'];
    const { service } = fakeService();
    for (const briefPath of [null, 'pinned.md']) {
      const server = buildBriefToolsServer({ threadId: 't1', briefPath, briefService: service });
      expect(server.tools.map((t) => t.name).sort()).toEqual(ENTITY_TOOLS);
    }
  });
});
