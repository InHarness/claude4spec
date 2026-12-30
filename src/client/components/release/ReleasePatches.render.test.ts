// @vitest-environment happy-dom
/**
 * 2.2.47 (M23 `m23ui01`, ui-view `releases-list`) — the patch rows on the
 * release card and in the „Release unknown” group show the state badge
 * (`pending ⏳` / `applied ✅` / `rejected ✖`); a rejected patch gets a second
 * line with its reason cut to one line, the full text in the tooltip.
 *
 * The workflow engine's fragment of the row is stubbed out here — it has its
 * own render test (PatchWorkflowRunActions.render.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tanstack/react-router')>();
  const { createElement: h } = await import('react');
  return {
    ...real,
    Link: ({ children, to, params }: { children?: unknown; to: string; params?: Record<string, string> }) =>
      h('a', { href: params?.path ? String(to).replace('$path', params.path) : to }, children as never),
  };
});

vi.mock('../workflow-runs/PatchWorkflowRunActions.js', () => ({
  PatchWorkflowRunBadges: () => null,
}));

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PatchListItemView } from '../../lib/patches-api.js';
import { ReleasePatchesBlock, ReleaseUnknownPatches } from './ReleasePatches.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const item = (path: string, extra: Partial<PatchListItemView> = {}): PatchListItemView => ({
  path,
  title: `Patch ${path}`,
  releaseRef: '2.1.0',
  patchKind: 'drift',
  state: 'pending',
  createdAt: '2026-11-30T10:00:00.000Z',
  createdBy: 'tester',
  lastModified: '2026-11-30T10:00:00.000Z',
  ...extra,
});

const REASON = 'Contradicts m10 §3.\nThe spec already describes the retry loop; nothing to change.';

function render(el: ReturnType<typeof createElement>): void {
  act(() => {
    root.render(el);
  });
}

const row = (path: string) => host.querySelector(`[data-patch-row="${path}"]`) as HTMLElement | null;
const reasonLine = (scope: ParentNode) => scope.querySelector('[data-patch-rejected-reason]') as HTMLElement | null;

describe('release card — patch state badge and rejected reason (M23 m23ui01)', () => {
  it('[ac:ac-karta-release-u-na-releases-pokazuje-2] [ac:ac-karta-release-u-na-releases-pokazuje-3] a rejected patch shows `rejected ✖` and its reason on one line, the full text in the tooltip', () => {
    render(
      createElement(ReleasePatchesBlock, {
        patches: [
          item('rejected.md', { state: 'rejected', rejectedReason: REASON }),
          item('applied.md', { state: 'applied' }),
          item('pending.md'),
        ],
      }),
    );
    const rejected = row('rejected.md')!;
    expect(rejected.textContent).toContain('rejected ✖');
    const line = reasonLine(rejected)!;
    expect(line, 'the reason line exists').toBeTruthy();
    expect(line.textContent).toBe('Contradicts m10 §3. The spec already describes the retry loop; nothing to change.');
    expect(line.textContent).not.toContain('\n');
    expect(line.getAttribute('title')).toBe(REASON);

    expect(row('applied.md')!.textContent).toContain('applied ✅');
    expect(reasonLine(row('applied.md')!)).toBeNull();
    expect(row('pending.md')!.textContent).toContain('pending ⏳');
    expect(reasonLine(row('pending.md')!)).toBeNull();
  });

  it('[section:m23ui01] a „Release unknown” row has the same shape: `rejected ✖` and the reason line', () => {
    render(
      createElement(ReleaseUnknownPatches, {
        patches: [item('orphan.md', { releaseRef: undefined, state: 'rejected', rejectedReason: 'Release was deleted.' })],
      }),
    );
    const orphan = row('orphan.md')!;
    expect(orphan.textContent).toContain('rejected ✖');
    expect(reasonLine(orphan)!.textContent).toBe('Release was deleted.');
    expect(reasonLine(orphan)!.getAttribute('title')).toBe('Release was deleted.');
  });

  it('[section:m23ui01] a rejected patch without a reason keeps the badge and adds no empty second line', () => {
    render(createElement(ReleasePatchesBlock, { patches: [item('bare.md', { state: 'rejected', rejectedReason: '' })] }));
    expect(row('bare.md')!.textContent).toContain('rejected ✖');
    expect(reasonLine(row('bare.md')!)).toBeNull();
  });
});
