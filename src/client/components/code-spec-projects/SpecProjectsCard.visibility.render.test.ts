// @vitest-environment happy-dom
/**
 * M64 L19 `Moduł wymaga` = the subject `sources` (L17 `sgayj9tv`): the
 * `#spec-projects` card exists only in a project with the subject `sources`
 * — without it neither the card nor its URL anchor renders on
 * `/settings`.
 *
 * The page is rendered whole; the card frame is stubbed to its anchor and
 * title (what the card renders inside is pinned by
 * `SpecProjectsCard.render.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { AssembledCard } from '../settings/registry.js';

vi.mock('../settings/SettingsCardFrame.js', async () => {
  const { createElement: h } = await import('react');
  return {
    SettingsCardFrame: ({ card }: { card: AssembledCard }) =>
      h('section', { id: card.decl.anchor, 'data-card': card.decl.anchor }, card.decl.title),
  };
});

import { SettingsPage } from '../settings/SettingsPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function renderPage(projectType: string, capabilities: string[]): Promise<string[]> {
  const config = {
    name: 'demo',
    projectType,
    capabilities,
    roots: [],
    writingStyle: null,
    writingStyleUnavailable: null,
    $schemaVersion: 6,
    configHash: 'h',
    // 2.2.8 (file v6): no `code.specProjects` — the card writes `access` entries,
    // present in every project type.
    access: {},
  } as unknown as ConfigResponse;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['config'], config);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(SettingsPage)));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return [...host.querySelectorAll('[data-card]')].map((el) => el.getAttribute('data-card')!);
}

describe('#spec-projects card visibility by the subject `sources` (M64)', () => {
  it('[ac:m64-card-absent-without-code-root] a project without the subject `sources` has no #spec-projects card and no `spec-projects` anchor on the settings page', async () => {
    const anchors = await renderPage('spec', ['pages', 'briefs', 'entities', 'multi-root']);
    expect(anchors.length).toBeGreaterThan(0);
    expect(anchors).not.toContain('spec-projects');
    expect(document.getElementById('spec-projects')).toBeNull();
    expect(host.textContent).not.toContain('Spec projects');
  });

  it('[ac:m64-card-visible-with-code-root] a project with the subject `sources` has the #spec-projects card, titled "Spec projects", in the Project group after the Project card', async () => {
    const anchors = await renderPage('codebase', ['sources']);
    expect(anchors).toContain('spec-projects');
    expect(document.getElementById('spec-projects')!.textContent).toBe('Spec projects');
    // Project group, weight 20: right after `#project` (weight 10).
    expect(anchors.indexOf('spec-projects')).toBe(anchors.indexOf('project') + 1);
  });
});
