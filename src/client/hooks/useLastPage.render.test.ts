// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * M02 `4dcvgivu` — the write side of the landing chain: opening a page in the
 * editor (the mount of the page-editor route, `PageRouteBody` in router.tsx)
 * stores the current `{ rootId, path }` under `c4s:m02:last-page`, in the
 * persisted envelope `{ v: 1, data }`, suffixed with the project scope.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  delete window.__C4S_PROJECT__;
  window.localStorage.clear();
});

/** A fresh page load of project `id`: the injected global first, then the modules. */
async function freshPage(id: string) {
  window.__C4S_PROJECT__ = { id };
  vi.resetModules();
  return import('./useLastPage.js');
}

describe('page editor open → c4s:m02:last-page', () => {
  it('[ac:ac-otwarcie-strony-w-edytorze-mount-trasy] opening a page in the editor writes the current { rootId, path } to c4s:m02:last-page as { v: 1, data }, project-scoped', async () => {
    const { usePersistLastPageOnOpen } = await freshPage('proj-a1');
    function EditorRouteMount({ rootId, path }: { rootId: string; path: string | null }) {
      usePersistLastPageOnOpen(rootId, path);
      return null;
    }

    act(() => root.render(createElement(EditorRouteMount, { rootId: 'docs', path: 'guides/intro.md' })));

    // Project-scoped key: the base key suffixed with the project id, nothing under the bare key.
    expect(window.localStorage.getItem('c4s:m02:last-page')).toBeNull();
    const raw = window.localStorage.getItem('c4s:m02:last-page::proj-a1');
    expect(JSON.parse(raw!)).toEqual({ v: 1, data: { rootId: 'docs', path: 'guides/intro.md' } });

    // Opening another page overwrites the pointer with the CURRENT one.
    act(() => root.render(createElement(EditorRouteMount, { rootId: 'spec', path: 'm01.mdx' })));
    expect(JSON.parse(window.localStorage.getItem('c4s:m02:last-page::proj-a1')!)).toEqual({
      v: 1,
      data: { rootId: 'spec', path: 'm01.mdx' },
    });

    // A route with no page (a folder on its way to its default page) records nothing.
    act(() => root.render(createElement(EditorRouteMount, { rootId: 'docs', path: null })));
    expect(JSON.parse(window.localStorage.getItem('c4s:m02:last-page::proj-a1')!).data).toEqual({
      rootId: 'spec',
      path: 'm01.mdx',
    });
  });
});
