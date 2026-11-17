// @vitest-environment happy-dom
/**
 * 2.1.89 (endpoint `get-api-code-files`, ui-view `code-viewer`) — the file
 * window's request goes to the project's own prefix exactly once:
 * `/api/projects/<id>/code/files?…`. `apiFetch` adds the prefix to a `/api/…`
 * input, so a caller passing `API_BASE` doubled it (`/api/projects/<id>/projects/<id>/…`,
 * a 404 shown as «Not Found»). Loaded fresh under a document carrying the
 * project global, as a real project page is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Win = Window & { __C4S_PROJECT__?: { id: string } };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ rootId: 'sources', path: 'src/main.ts', content: '', startLine: 1, endLine: 1, totalLines: 1, truncated: false, language: 'typescript' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  delete (window as Win).__C4S_PROJECT__;
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('fetchCodeFile — the project-prefixed URL (2.1.89)', () => {
  it('[endpoint:get-api-code-files] requests `/api/projects/<id>/code/files?rootId&path`, with the project prefix once', async () => {
    (window as Win).__C4S_PROJECT__ = { id: 'p1' };
    vi.resetModules();
    const { fetchCodeFile } = await import('./CodeViewer.js');
    await fetchCodeFile('sources', 'src/main.ts', 3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toBe('/api/projects/p1/code/files?rootId=sources&path=src%2Fmain.ts&startLine=3');
    expect(url).not.toContain('/projects/p1/projects/');
  });
});
