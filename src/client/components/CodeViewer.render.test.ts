// @vitest-environment happy-dom
/**
 * 2.1.89 (M62 `uyjyjg68`, `ppy5esvs`) — ui-view `code-viewer`: the read-only
 * preview of a code root file, fed by `GET /api/code/files` (stubbed `fetch`
 * answering as the route does), refreshed by `file:changed` through the real
 * `useFileWatcher` over a stand-in WebSocket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CodeFileResponse } from '../../shared/code-files.js';

const h = vi.hoisted(() => ({
  files: {} as Record<string, { status: number; body: unknown }>,
  requests: [] as string[],
  sockets: [] as Array<{ onmessage: ((e: { data: string }) => void) | null }>,
  reloads: 0,
}));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => void (h.reloads += 1) }));

import { CODE_BINARY_MESSAGE, CODE_EXCLUDED_MESSAGE, CODE_LOAD_MORE_LABEL, CODE_NOT_FOUND_MESSAGE, CodeViewer } from './CodeViewer.js';
import { useFileWatcher } from '../hooks/useFileWatcher.js';
import { previewFileTypeOf } from '../state/htmlViewer.js';
import { rootKindOf, setProjectRegistry, systemRootKindOfProject } from '../lib/root-kind.js';
import { useFileEventsStore } from '../state/fileEvents.js';
import { rootEditorPropsForRoot, FULL_ROOT_EDITOR_PROPS } from '../tiptap/contextSpec.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function window(path: string, content: string, extra: Partial<CodeFileResponse> = {}): { status: number; body: CodeFileResponse } {
  const lines = content.split('\n').length;
  return {
    status: 200,
    body: { rootId: 'sources', path, ref: null, content, startLine: 1, endLine: lines, totalLines: lines, truncated: false, hash: 'h', language: 'typescript', ...extra },
  };
}
const refusal = (status: number, code: string) => ({ status, body: { error: { code, message: code } } });

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    h.sockets.push(this);
  }
  close() {}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.files = {};
  h.requests = [];
  h.sockets = [];
  h.reloads = 0;
  // A Codebase project: the registry mirror (from the config) carries the subject `sources`.
  setProjectRegistry([], ['sources']);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string) => {
    h.requests.push(String(url));
    const u = new URL(String(url), 'http://x');
    const key = `${u.searchParams.get('path')}@${u.searchParams.get('startLine') ?? '1'}`;
    const hit = h.files[key] ?? refusal(404, 'CODE_PATH_NOT_FOUND');
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { 'Content-Type': 'application/json' } });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setProjectRegistry(undefined, undefined);
});

async function flush(ms = 0) {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }
}

function Shell({ path }: { path: string }) {
  useFileWatcher();
  return createElement(CodeViewer, { rootId: 'sources', path });
}

async function renderViewer(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Shell, { path })));
  });
  await flush();
}

const viewer = () => host.querySelector<HTMLElement>('[data-testid="code-viewer"]')!;
const code = () => host.querySelector('[data-code-content]')?.textContent ?? null;

describe('ui-view code-viewer (2.1.89, M62)', () => {
  it('[entity:code-viewer] a `text` entry of the code root is `fileType: code` on the page route; the view loads the file through GET /api/code/files and shows line numbers and highlighted text', async () => {
    expect(previewFileTypeOf('sources', 'src/main.ts')).toBe('code');
    expect(previewFileTypeOf('sources', 'logo.png')).toBe('html');
    expect(previewFileTypeOf('pages', 'src/main.ts')).not.toBe('code');
    h.files['src/main.ts@1'] = window('src/main.ts', 'export const a = 1;\nexport const b = 2;');
    await renderViewer('src/main.ts');
    expect(h.requests.some((r) => r.includes('/code/files?') && r.includes('rootId=sources') && r.includes('path=src%2Fmain.ts'))).toBe(true);
    expect(viewer().dataset.state).toBe('ready');
    expect(host.querySelector('[data-line-numbers]')!.textContent).toBe('1\n2');
    expect(code()).toBe('export const a = 1;\nexport const b = 2;');
    expect(host.querySelector('[data-code-content] .hljs-keyword')).not.toBeNull();
  });

  it('[entity:code-viewer] states: `loading` while the window is fetched, `too-large` with the action that loads further lines, `not-found`, `excluded`', async () => {
    let release: () => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((r) => (release = () => r(new Response('{}', { status: 404 })))));
    await renderViewer('slow.ts');
    expect(viewer().dataset.state).toBe('loading');
    release();
    act(() => root.unmount());
    root = createRoot(host);
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(String(url), 'http://x');
      const key = `${u.searchParams.get('path')}@${u.searchParams.get('startLine') ?? '1'}`;
      const hit = h.files[key] ?? refusal(404, 'CODE_PATH_NOT_FOUND');
      return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { 'Content-Type': 'application/json' } });
    });

    h.files['big.ts@1'] = window('big.ts', 'l1\nl2', { endLine: 2, totalLines: 4, truncated: true });
    h.files['big.ts@3'] = window('big.ts', 'l3\nl4', { startLine: 3, endLine: 4, totalLines: 4, truncated: false });
    await renderViewer('big.ts');
    expect(viewer().dataset.state).toBe('too-large');
    const more = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === CODE_LOAD_MORE_LABEL)!;
    expect(more).toBeDefined();
    act(() => more.click());
    await flush();
    expect(code()).toBe('l3\nl4');
    expect(host.querySelector('[data-line-numbers]')!.textContent).toBe('3\n4');

    act(() => root.unmount());
    root = createRoot(host);
    await renderViewer('gone.ts');
    expect(viewer().dataset.state).toBe('not-found');
    expect(host.textContent).toContain(CODE_NOT_FOUND_MESSAGE);

    act(() => root.unmount());
    root = createRoot(host);
    h.files['node_modules/x.js@1'] = refusal(403, 'CODE_PATH_EXCLUDED');
    await renderViewer('node_modules/x.js');
    expect(viewer().dataset.state).toBe('excluded');
    expect(host.textContent).toContain(CODE_EXCLUDED_MESSAGE);
  });

  it('[ac:ac-otwarcie-pliku-binarnego-korzenia-kod] opening a binary file of the code root shows the `binary` state — the message and none of the file\'s content', async () => {
    h.files['src/blob.bin@1'] = refusal(415, 'CODE_FILE_BINARY');
    await renderViewer('src/blob.bin');
    expect(viewer().dataset.state).toBe('binary');
    expect(host.textContent).toContain(CODE_BINARY_MESSAGE);
    expect(host.querySelector('[data-code-content]')).toBeNull();
    expect(host.querySelector('[data-line-numbers]')).toBeNull();
  });

  it('[ac:ac-podglad-kodu-nie-ma-zadnej-kontrolki] the code preview has no write control — no editable surface, no input, no save/rename/delete action', async () => {
    h.files['src/main.ts@1'] = window('src/main.ts', 'export const a = 1;', { truncated: true, totalLines: 3, endLine: 1 });
    await renderViewer('src/main.ts');
    const el = viewer();
    expect(el.querySelector('[contenteditable]')).toBeNull();
    expect(el.querySelector('input, textarea, select, form')).toBeNull();
    // The only button is reading further lines of the window.
    const buttons = Array.from(el.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons).toEqual([CODE_LOAD_MORE_LABEL]);
    expect(el.textContent).not.toMatch(/\b(Save|Rename|Delete|Edit)\b/);
    expect(el.textContent).toContain('Read-only');
  });

  it('[ac:ac-po-przelaczeniu-galezi-poza-c4s-otwar] after a branch switch outside C4S the open code preview shows the file\'s content from the target branch, without a page reload', async () => {
    h.files['src/main.ts@1'] = window('src/main.ts', 'export const answer = 42;');
    await renderViewer('src/main.ts');
    expect(code()).toBe('export const answer = 42;');
    // `git checkout feature` in a terminal: the file changes on disk, the watcher announces it.
    h.files['src/main.ts@1'] = window('src/main.ts', 'export const answer = 43;');
    const socket = h.sockets.at(-1)!;
    act(() => {
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'src/main.ts', rootId: 'sources', origin: 'external' }) });
    });
    await flush(150);
    await flush(150);
    expect(code()).toBe('export const answer = 43;');
    expect(h.reloads).toBe(0);
  });
});

describe('code-viewer — a further window past the end after a branch switch (codebase-ui rev-0002)', () => {
  it('the refetch of a window past the new end of the file falls back to the start of the file, not the raw refusal', async () => {
    h.files['big.ts@1'] = window('big.ts', 'l1\nl2', { endLine: 2, totalLines: 4, truncated: true });
    h.files['big.ts@3'] = window('big.ts', 'l3\nl4', { startLine: 3, endLine: 4, totalLines: 4, truncated: false });
    await renderViewer('big.ts');
    act(() => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === CODE_LOAD_MORE_LABEL)!.click());
    await flush();
    expect(code()).toBe('l3\nl4');
    // The target branch has a 1-line version of the file: line 3 is past its end.
    h.files['big.ts@1'] = window('big.ts', 'short');
    h.files['big.ts@3'] = refusal(400, 'INVALID_ARGUMENT');
    const socket = h.sockets.at(-1)!;
    act(() => {
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'big.ts', rootId: 'sources', origin: 'external' }) });
    });
    await flush(150);
    await flush(150);
    expect(viewer().dataset.state).toBe('ready');
    expect(code()).toBe('short');
  });
});

/**
 * 2.1.89 — a root's kind comes from the project's registry (its user roots and
 * capabilities, as the server reports them), never from the id alone.
 * 2.1.169 (M02 `l13model0`): a user root is of the kind its `roots[]` entry's
 * `kind` names — the id `sources` is reserved nowhere, and a code root is any
 * entry with `kind: sources`, whatever its id.
 */
describe('root kind from the project registry, not the id (2.1.89)', () => {
  function WatcherOnly() {
    useFileWatcher();
    return null;
  }

  it('a user root `sources` in a project without the subject `sources` is a pages root: markdown files, the page editor layers, and an external change raises the reload dialog', async () => {
    setProjectRegistry([{ id: 'sources', name: 'Sources', dir: 'docs', kind: 'pages', builtin: true }], ['pages', 'entities', 'briefs']);
    expect(systemRootKindOfProject('sources')).toBeUndefined();
    expect(previewFileTypeOf('sources', 'notes/page.md')).toBe('markdown');
    expect(previewFileTypeOf('sources', 'src/main.ts')).not.toBe('code');
    expect(rootEditorPropsForRoot('sources')).toBe(FULL_ROOT_EDITOR_PROPS);

    useFileEventsStore.setState({ externalChange: null });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(WatcherOnly)));
    });
    await flush();
    act(() => {
      h.sockets.at(-1)!.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'notes/page.md', rootId: 'sources', origin: 'external' }) });
    });
    expect(useFileEventsStore.getState().externalChange).toMatchObject({ rootId: 'sources', path: 'notes/page.md' });
  });

  it('2.1.169: the capability alone registers no code root; a `roots[]` entry with `kind: sources` is the code root under its own id (not a system root)', () => {
    setProjectRegistry([], ['sources']);
    expect(rootKindOf('sources')).not.toBe('sources');
    setProjectRegistry([{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }], ['sources']);
    expect(rootKindOf('code')).toBe('sources');
    expect(systemRootKindOfProject('code')).toBeUndefined();
    expect(previewFileTypeOf('code', 'notes/page.md')).toBe('code');
  });
});
