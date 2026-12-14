import { afterEach, describe, expect, it, vi } from 'vitest';
import { configApi, withRoots } from './api.js';

afterEach(() => vi.unstubAllGlobals());

function stubResponse(body: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
}

// 2.1.89: a project without `pages` (e.g. `codebase`) gets a config response
// with no `roots` key — every client reader still sees `Root[]`.
describe('configApi — `roots` absent without `pages`', () => {
  it('withRoots fills an absent `roots` with [] and keeps a present one', () => {
    expect(withRoots({ name: 'x' } as never).roots).toEqual([]);
    const roots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    expect(withRoots({ name: 'x', roots } as never).roots).toBe(roots);
  });

  it('get() returns `roots: []` for a response without the key', async () => {
    stubResponse({ name: 'repo', projectType: 'codebase', capabilities: ['code-root'] });
    const config = await configApi.get();
    expect(config.roots).toEqual([]);
    expect(config.projectType).toBe('codebase');
  });

  it('patch() returns `roots: []` for a response without the key', async () => {
    stubResponse({ name: 'repo', projectType: 'codebase', capabilities: ['code-root'] });
    const config = await configApi.patch({ name: 'repo' } as never);
    expect(config.roots).toEqual([]);
  });
});
