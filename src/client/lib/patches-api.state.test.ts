import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * 2.2.47 (M23 `m23fmt01`, `lusu09tw`, `m23ui01`) — the patch list reads the
 * RESOLVED three-value `state` the server returns in each row's frontmatter
 * (plus `rejected_reason` under `rejected`) instead of the boolean `applied`,
 * filters with `?state=` instead of `?applied=`, and the state badge shows
 * `pending ⏳` / `applied ✅` / `rejected ✖` while plans keep the boolean badge.
 */

const apiFetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

vi.mock('./api-core.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api-core.js')>();
  return { ...actual, apiFetch: (input: string, init?: RequestInit) => apiFetch(input, init) };
});

const { patchesApi, patchStateOf } = await import('./patches-api.js');
const { AppliedBadge, PatchStateBadge } = await import('../components/AppliedBadge.js');

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const row = (path: string, frontmatter: Record<string, unknown>) => ({
  path,
  frontmatter: { type: 'patch', patch_kind: 'drift', created_at: '2026-10-01T10:00:00.000Z', created_by: 'agent', ...frontmatter },
  hash: 'h',
  updatedAt: '2026-10-02T10:00:00.000Z',
});

describe('patchesApi.list — patch state (2.2.47)', () => {
  beforeEach(() => apiFetch.mockReset());

  it('[section:m23fmt01] maps each row to its resolved `state`, with `rejectedReason` only under rejected; no `applied` on the view', async () => {
    apiFetch.mockImplementation(async () =>
      json({
        data: [
          row('a.md', { state: 'pending', applied: false }),
          row('b.md', { state: 'applied', applied: true }),
          row('c.md', { state: 'rejected', applied: false, rejected_reason: 'contradicts M10' }),
        ],
      }),
    );
    const items = await patchesApi.list();
    expect(apiFetch).toHaveBeenLastCalledWith('/api/artifacts/patch', undefined);
    expect(items.map((i) => [i.path, i.state, i.rejectedReason])).toEqual([
      ['a.md', 'pending', undefined],
      ['b.md', 'applied', undefined],
      ['c.md', 'rejected', 'contradicts M10'],
    ]);
    for (const i of items) expect(i).not.toHaveProperty('applied');
    expect(items[0]).not.toHaveProperty('rejectedReason');
  });

  it('[section:lusu09tw] a row without a state in the domain reads as the default, pending', async () => {
    apiFetch.mockImplementation(async () => json({ data: [row('x.md', { status: 'completed' })] }));
    const [item] = await patchesApi.list();
    expect(item!.state).toBe('pending');
  });

  it('[section:m23ui01] the list filter is `?state=`, never `?applied=`', async () => {
    apiFetch.mockImplementation(async () => json({ data: [] }));
    await patchesApi.list({ state: 'rejected' });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/artifacts/patch?state=rejected', undefined);
    await patchesApi.list({ release: 'v2', state: 'applied' });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/artifacts/patch?release=v2&state=applied', undefined);
    for (const [url] of apiFetch.mock.calls) expect(url).not.toContain('applied=');
  });
});

describe('state badges (2.2.47)', () => {
  const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

  it('[entity:patch-page] the patch state badge shows pending ⏳ / applied ✅ / rejected ✖', () => {
    expect(html(createElement(PatchStateBadge, { state: 'pending' }))).toContain('pending ⏳');
    expect(html(createElement(PatchStateBadge, { state: 'applied' }))).toContain('applied ✅');
    expect(html(createElement(PatchStateBadge, { state: 'rejected' }))).toContain('rejected ✖');
  });

  it('[section:m23fmt01] the patch state comes from the resolved `frontmatter.state`; plans keep the boolean badge', () => {
    expect(patchStateOf({ state: 'rejected', applied: false })).toBe('rejected');
    expect(patchStateOf({ state: 'applied' })).toBe('applied');
    expect(patchStateOf({})).toBe('pending');
    expect(patchStateOf({ state: 'bogus' })).toBe('pending');
    expect(html(createElement(AppliedBadge, { applied: true }))).toContain('applied ✅');
    expect(html(createElement(AppliedBadge, { applied: false }))).toContain('pending ⏳');
  });
});
