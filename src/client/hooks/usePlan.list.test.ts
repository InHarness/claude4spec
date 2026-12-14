import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

vi.mock('../lib/api-core.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api-core.js')>();
  return { ...actual, apiFetch: (input: string, init?: RequestInit) => apiFetch(input, init) };
});

const { fetchPlanListPage, nextPlansOffset, plansOfPages, PLANS_PAGE_SIZE } = await import('./usePlan.js');

function listResponse(
  rows: Array<{ path: string; title?: string; applied?: boolean; updatedAt: string | null }>,
  total?: number,
): Response {
  return new Response(
    JSON.stringify({
      data: rows.map((r) => ({
        path: r.path,
        frontmatter: { type: 'plan', ...(r.title ? { title: r.title } : {}), ...(r.applied !== undefined ? { applied: r.applied } : {}) },
        hash: 'h',
        updatedAt: r.updatedAt,
      })),
      ...(total !== undefined ? { total } : {}),
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

const row = (path: string) => ({ path, title: null, applied: false, updatedAt: null });

describe('/plans page list (M10 m10ui000, m10api00)', () => {
  beforeEach(() => apiFetch.mockReset());

  it('[section:m10ui000] a window reads GET /api/artifacts/plan with order=updated, the filters and limit/offset of 50', async () => {
    // A Response body can be read once: every call gets a fresh one.
    apiFetch.mockImplementation(async () =>
      listResponse([{ path: 'a.md', title: 'A', applied: true, updatedAt: '2026-10-01T00:00:00Z' }], 1),
    );

    const all = await fetchPlanListPage();
    expect(apiFetch).toHaveBeenLastCalledWith('/api/artifacts/plan?order=updated&limit=50&offset=0', undefined);
    expect(all).toEqual({
      offset: 0,
      total: 1,
      data: [{ path: 'a.md', title: 'A', applied: true, updatedAt: '2026-10-01T00:00:00Z' }],
    });

    await fetchPlanListPage({ applied: false, search: 'mig' }, 50);
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/artifacts/plan?search=mig&applied=false&order=updated&limit=50&offset=50',
      undefined,
    );
  });

  it('[section:m10ui000] the page keeps the route order; a plan without `applied` reads as pending, a missing title as null', async () => {
    apiFetch.mockResolvedValue(
      listResponse([
        { path: 'newest.md', updatedAt: '2026-10-09T00:00:00Z' },
        { path: 'older.md', updatedAt: '2026-10-05T00:00:00Z' },
      ]),
    );
    const page = await fetchPlanListPage();
    expect(page.data.map((r) => r.path)).toEqual(['newest.md', 'older.md']);
    expect(page.data[0]).toMatchObject({ applied: false, title: null });
  });

  it('[entity:ac-lista-planow-dociaga-kolejne-okno-gdy] a further window is needed while offset + data.length < total', () => {
    const full = Array.from({ length: PLANS_PAGE_SIZE }, (_, i) => row(`p${i}.md`));
    expect(nextPlansOffset({ offset: 0, data: full, total: 120 })).toBe(50);
    expect(nextPlansOffset({ offset: 100, data: full.slice(0, 20), total: 120 })).toBeUndefined();
    expect(nextPlansOffset({ offset: 0, data: full, total: 50 })).toBeUndefined();
  });

  it('[entity:ac-plan-zmieniony-w-trakcie-przewijania] a plan in two refetched windows is listed once, at its first place', () => {
    const rows = plansOfPages([
      { offset: 0, data: [row('moved.md'), row('a.md')], total: 4 },
      { offset: 2, data: [row('b.md'), row('moved.md')], total: 4 },
    ]);
    expect(rows.map((r) => r.path)).toEqual(['moved.md', 'a.md', 'b.md']);
  });
});
