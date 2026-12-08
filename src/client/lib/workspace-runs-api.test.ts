// @vitest-environment happy-dom
/**
 * 2.1.124 (M55 L5 `odxso9ah`) — the client of `/api/workspace/runs` and the
 * address of the workspace screen `/workspace/runs`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api-core.js';
import { workspaceRunsApi, workspaceRunsListUrl } from './workspace-runs-api.js';
import { shortRunId, workspaceRunHref, workspaceRunsHref } from './workspace-shadows.js';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workspaceRunsHref', () => {
  it('[section:odxso9ah] is /workspace/runs without a filter and presets the filter with show', () => {
    expect(workspaceRunsHref()).toBe('/workspace/runs');
    expect(workspaceRunsHref(null)).toBe('/workspace/runs');
    expect(workspaceRunsHref('active')).toBe('/workspace/runs?show=active');
    expect(workspaceRunsHref('finished')).toBe('/workspace/runs?show=finished');
  });
});

describe('workspaceRunHref', () => {
  it('[section:odxso9ah] is the page of one run, the full runId percent-encoded in one segment', () => {
    expect(workspaceRunHref('01jrun0000000000000000000a')).toBe('/workspace/runs/01jrun0000000000000000000a');
    expect(workspaceRunHref('a b/c&d')).toBe('/workspace/runs/a%20b%2Fc%26d');
  });
});

describe('shortRunId', () => {
  it('[section:cfkuz5ub] is the last 8 characters of the runId', () => {
    expect(shortRunId('01jrun00000000000000abcdefgh')).toBe('abcdefgh');
    expect(shortRunId('short')).toBe('short');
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
