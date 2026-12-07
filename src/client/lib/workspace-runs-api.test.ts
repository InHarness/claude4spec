// @vitest-environment happy-dom
/**
 * 2.1.124 (M55 L5 `odxso9ah`) — the client of `/api/workspace/runs` and the
 * address of the workspace screen `/workspace/runs`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api-core.js';
import { workspaceRunsApi, workspaceRunsListUrl } from './workspace-runs-api.js';
import { workspaceRunsHref } from './workspace-shadows.js';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workspaceRunsHref', () => {
  it('[section:odxso9ah] is /workspace/runs without a runId and presets the linked run with one', () => {
    expect(workspaceRunsHref()).toBe('/workspace/runs');
    expect(workspaceRunsHref(null)).toBe('/workspace/runs');
    expect(workspaceRunsHref('run-1')).toBe('/workspace/runs?runId=run-1');
    expect(workspaceRunsHref('a b&c')).toBe('/workspace/runs?runId=a+b%26c');
  });
});

describe('workspaceRunsApi', () => {
  it('list sends only the given query fields, outside the project prefix', () => {
    expect(workspaceRunsListUrl()).toBe('/api/workspace/runs');
    expect(workspaceRunsListUrl({ before: 'r9', limit: 50 })).toBe('/api/workspace/runs?limit=50&before=r9');
    expect(workspaceRunsListUrl({ runId: 'r1' })).toBe('/api/workspace/runs?runId=r1');
  });

  it('[section:odxso9ah] list returns { data, total } of the route', async () => {
    const fetchMock = vi.fn(async () => json(200, { data: [{ runId: 'r1' }], total: 3 }));
    vi.stubGlobal('fetch', fetchMock);
    const page = await workspaceRunsApi.list({ before: 'r2' });
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/runs?before=r2');
    expect(page.total).toBe(3);
    expect(page.data.map((r) => r.runId)).toEqual(['r1']);
  });

  it('[section:odxso9ah] cancel posts with no body and unwraps the response', async () => {
    const fetchMock = vi.fn(async () => json(200, { data: { runId: 'r1', state: 'cancelled' } }));
    vi.stubGlobal('fetch', fetchMock);
    const data = await workspaceRunsApi.cancel('r1');
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/runs/r1/cancel', { method: 'POST' });
    expect(data).toEqual({ runId: 'r1', state: 'cancelled' });
  });

  it('a refused cancel is an ApiError carrying the route code and message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(404, { error: { code: 'RUN_UNKNOWN', message: 'No such run' } })));
    const err = await workspaceRunsApi.cancel('r1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('RUN_UNKNOWN');
    expect((err as ApiError).message).toBe('No such run');
  });
});
