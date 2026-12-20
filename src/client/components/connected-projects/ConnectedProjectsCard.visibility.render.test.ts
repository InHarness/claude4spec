// @vitest-environment happy-dom
/**
 * 2.2.18 (M76 — Project Type: Agent, L17 `k2coadcb`): the `#connected-projects`
 * card is shown only when the project's type gives `pick` to every cell of the
 * card's package (`pages:read`, `entities:read`, `threads:dispatch`,
 * `workflow-runs:dispatch`). The `spec` type has none of them in `pick`, the
 * `agent` type has all of them.
 *
 * The page is rendered whole, with `GET /api/config` carrying the type's
 * `others` the way the server derives them (from the host type registry); the
 * card frame is stubbed to its anchor and title (what the card renders inside
 * is pinned by `ConnectedProjectsCard.render.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { AssembledCard } from '../settings/registry.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../server/project-types/entries.js';

vi.mock('../settings/SettingsCardFrame.js', async () => {
  const { createElement: h } = await import('react');
  return {
    SettingsCardFrame: ({ card }: { card: AssembledCard }) =>
      h('section', { id: card.decl.anchor, 'data-card': card.decl.anchor }, card.decl.title),
  };
});

import { SettingsPage } from '../settings/SettingsPage.js';
import { CONNECTED_PROJECTS_SETTINGS, typePicksPackage } from './connectedProjectsSettings.js';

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

function typeEntry(slug: string) {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug);
  if (!entry) throw new Error(`no host type ${slug}`);
  return entry;
}

/** Renders `/settings` of a project of type `slug`, with the `others` the server derives from that type. */
async function renderPage(slug: string): Promise<string[]> {
  const entry = typeEntry(slug);
  const capabilities = [...entry.capabilities.subjects, ...(entry.capabilities.switches ?? [])];
  const config = {
    name: 'demo',
    projectType: slug,
    capabilities,
    others: { ...(entry.capabilities.others ?? {}) },
    roots: [],
    writingStyle: null,
    writingStyleUnavailable: null,
    $schemaVersion: 6,
    configHash: 'h',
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

describe('#connected-projects card visibility by the type modes (M76 k2coadcb, 2.2.18)', () => {
  it('[ac:ac-karta-connected-projects-nie-jest-wid] a `spec` project has no #connected-projects card and no `connected-projects` anchor on the settings page', async () => {
    const anchors = await renderPage('spec');
    expect(anchors.length).toBeGreaterThan(0);
    expect(anchors).not.toContain('connected-projects');
    expect(document.getElementById('connected-projects')).toBeNull();
    expect(host.textContent).not.toContain('Connected projects');
  });

  it('[ac:ac-karta-connected-projects-nie-jest-wid] an `agent` project has the #connected-projects card, titled "Connected projects"', async () => {
    const anchors = await renderPage('agent');
    expect(anchors).toContain('connected-projects');
    expect(document.getElementById('connected-projects')!.textContent).toBe('Connected projects');
  });

  it('[section:k2coadcb] the card: Project group, weight 20, scope project, the note; one own element of weight 10 with its effect message', () => {
    const card = CONNECTED_PROJECTS_SETTINGS.cards![0]!;
    expect(card).toMatchObject({ anchor: 'connected-projects', title: 'Connected projects', group: 'Project', weight: 20, scope: 'project' });
    expect(card.description).toBe(
      'Projects this agent reads and dispatches work to. Consultations and workflow descriptions need no connection.',
    );
    const el = CONNECTED_PROJECTS_SETTINGS.elements![0]!;
    expect(el).toMatchObject({
      id: 'connected-projects',
      card: 'connected-projects',
      weight: 10,
      kind: 'custom',
      label: 'Connected projects',
      effectMessage: "Applies to the agent's next call.",
    });
  });

  it('[section:k2coadcb] the condition is `pick` for every cell of the package: only the agent type meets it; a type missing one cell or a response without `others` shows no card', () => {
    const meeting = HOST_PROJECT_TYPE_ENTRIES.filter((e) => typePicksPackage(e.capabilities.others)).map((e) => e.slug);
    expect(meeting).toEqual(['agent']);
    expect(typePicksPackage(undefined)).toBe(false);
    expect(
      typePicksPackage({ 'pages:read': 'pick', 'entities:read': 'pick', 'threads:dispatch': 'pick', 'workflow-runs:dispatch': 'open' }),
    ).toBe(false);
  });
});
