// @vitest-environment happy-dom
/**
 * 2.1.129 — M69 (Project Type: Workflow), UI (L5): the empty state of
 * ui-view `workflow-graph` with the template choice — every template of
 * `GET /api/workflow-templates` with its description, the link „Start
 * without a template” under the cards (2.2.18), and the graph drawn after the
 * import without a page reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WorkflowGraphView } from './WorkflowGraphView.js';
import { WorkflowTemplatePicker } from './WorkflowTemplatePicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DESCRIPTION = {
  $schema: 'c4s-workflow/1',
  description: 'Execute a plan.',
  inputs: { plan: { type: 'artifact', kind: 'plans' } },
  commitRepository: 'spec',
  entry: 'done',
  nodes: { done: { type: 'end' } },
};

const TEMPLATES = [
  { template: 'brief-implementation', name: 'Brief implementation — thorough', description: 'Implement a brief unit by unit.', inputKind: 'briefs' },
  { template: 'plan-execution', name: 'Plan execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' },
];

let state: {
  content: string | null;
  templates: { template: string; name: string; description: string; inputKind: string }[];
  importAnswer: { status: number; body: unknown } | null;
  importGate: Promise<void> | null;
  imports: unknown[];
};
let host: HTMLDivElement;
let root: Root;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  state = { content: null, templates: TEMPLATES, importAnswer: null, importGate: null, imports: [] };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/workflow-description')) {
      return json(200, { content: state.content, hash: state.content ? 'h' : null, jsonError: null, errors: [] });
    }
    if (u.endsWith('/workflow-templates/import') && init?.method === 'POST') {
      state.imports.push(JSON.parse(String(init.body)));
      if (state.importGate) await state.importGate;
      const answer = state.importAnswer ?? { status: 201, body: { hash: 'h' } };
      if (answer.status === 201) state.content = JSON.stringify(DESCRIPTION);
      return json(answer.status, answer.body);
    }
    if (u.endsWith('/workflow-templates')) return json(200, { data: state.templates });
    return json(404, { error: { code: 'NOT_FOUND', message: u } });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** The view as its mounts hand it the M69 contribution. */
function Mount() {
  return WorkflowGraphView({ emptyContent: createElement(WorkflowTemplatePicker) });
}

async function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Mount)));
  });
  await flush();
}

const view = () => host.querySelector<HTMLElement>('[data-testid="workflow-graph"]')!;
const card = (template: string) => host.querySelector<HTMLButtonElement>(`button[data-template="${template}"]`);
const startLink = () => host.querySelector<HTMLButtonElement>('[data-testid="workflow-start-without-template"]');
const title = (template: string) => card(template)?.querySelector('[data-testid="workflow-template-title"]')?.textContent ?? null;
const cards = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-template]')];
const pills = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="workflow-template-pills"] [role="tab"]')];
const pill = (label: string) => pills().find((p) => p.textContent === label)!;

const THREE_KINDS = [
  { template: 'plan-execution', name: 'Plan execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' },
  { template: 'brief-implementation', name: 'Brief implementation — thorough', description: 'Implement a brief unit by unit.', inputKind: 'briefs' },
  { template: 'plan-review', name: 'Plan review', description: 'Review a plan.', inputKind: 'plans' },
  { template: 'patch-application', name: 'Patch application', description: 'Apply one patch with verification rounds.', inputKind: 'patches' },
  { template: 'brief-quick', name: 'Brief implementation — quick', description: 'Implement a brief in one go.', inputKind: 'briefs' },
];

describe('the empty state of the workflow graph (M69)', () => {
  it('[ac:ac-stan-pusty-grafu-w-projekcie-workflow] shows every template of the catalog with its description and input kind', async () => {
    await render();
    expect(view().dataset.workflowGraphState).toBe('empty');
    expect(host.textContent).toContain('Start your workflow');
    for (const t of TEMPLATES) {
      const c = card(t.template)!;
      expect(title(t.template)).toBe(t.name);
      expect(c.textContent).toContain(t.description);
    }
    expect(card('plan-execution')!.textContent).toContain('Runs on plans');
    expect(card('brief-implementation')!.textContent).toContain('Runs on briefs');
    expect(host.textContent).toContain('Other projects run this workflow only after you release this project.');
  });

  it('[section:3f8ryy7d] a template whose input kind is `patches` has the line „Runs on patches” (2.1.199)', async () => {
    state.templates = [
      ...TEMPLATES,
      { template: 'patch-application', name: 'Patch application', description: 'Apply one patch with verification rounds.', inputKind: 'patches' },
    ];
    await render();
    expect(card('patch-application')!.textContent).toContain('Runs on patches');
  });

  it('[ac:ac-stan-pusty-ma-link-start-without-template] has the link „Start without a template” under the cards, not as a card', async () => {
    await render();
    const link = startLink()!;
    expect(link).not.toBeNull();
    expect(link.textContent).toBe('Start without a template');
    // Not a card: outside the list of cards, without a template slug.
    expect(link.closest('ul')).toBeNull();
    expect(link.dataset.template).toBeUndefined();
    expect(card('empty')).toBeNull();
    expect(host.textContent).not.toContain('Empty workflow');
    // Under the cards.
    const list = host.querySelector('ul')!;
    expect(list.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The sentence about releasing stays under the link.
    const release = [...host.querySelectorAll('p')].find((p) => p.textContent === 'Other projects run this workflow only after you release this project.')!;
    expect(link.compareDocumentPosition(release) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('[ac:ac-stan-pusty-ma-link-start-without-template] [ac:ac-pusty-katalog-pokazuje-sam-link-bez-kart] with an empty catalog there are no cards, only the link', async () => {
    state.templates = [];
    await render();
    expect(view().dataset.workflowGraphState).toBe('empty');
    expect(cards()).toHaveLength(0);
    expect(host.querySelectorAll('ul > li')).toHaveLength(0);
    expect(host.querySelectorAll('[data-testid="workflow-template-skeleton"]')).toHaveLength(0);
    expect(startLink()).not.toBeNull();
    expect(startLink()!.textContent).toBe('Start without a template');
    expect(startLink()!.disabled).toBe(false);
  });

  it('while the list loads, the cards are skeletons', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/workflow-templates')) await gate;
      return base(url, init);
    });
    await render();
    expect(host.querySelectorAll('[data-testid="workflow-template-skeleton"]').length).toBeGreaterThan(0);
    expect(cards()).toHaveLength(0);
    release();
    await flush();
    expect(host.querySelectorAll('[data-testid="workflow-template-skeleton"]')).toHaveLength(0);
    expect(cards()).toHaveLength(TEMPLATES.length);
  });

  it('[ac:ac-kazda-karta-stanu-pustego-jest-szablonem] every card is a template of the list: as many cards as templates, none outside the list', async () => {
    await render();
    const slugs = cards().map((c) => c.dataset.template);
    expect(slugs).toEqual(TEMPLATES.map((t) => t.template));
    // Every card of the list is one of the templates — the link is no card, nothing else stands in the list.
    expect(host.querySelectorAll('ul > li')).toHaveLength(TEMPLATES.length);
    expect(startLink()!.closest('li')).toBeNull();
  });

  it('[ac:ac-karta-szablonu-ma-tytul-rowny-nazwie] the title of a template card is the template name, not its slug', async () => {
    await render();
    expect(title('brief-implementation')).toBe('Brief implementation — thorough');
    expect(title('plan-execution')).toBe('Plan execution');
    for (const t of TEMPLATES) expect(title(t.template)).not.toBe(t.template);
  });

  it('[ac:ac-szablon-odrzucony-przez-katalog-nie-ma-karty] a template the catalog rejected at start is not in the list answer and has no card', async () => {
    // The catalog (src/server/workflow-templates) keeps rejected entries —
    // nameless, blank description, repeated name or slug — out of its list,
    // so the answer of GET /api/workflow-templates carries only the kept ones.
    const kept = TEMPLATES[1]!;
    state.templates = [kept];
    await render();
    expect(cards().map((c) => c.dataset.template)).toEqual([kept.template]);
    expect(card('brief-implementation')).toBeNull();
    expect(host.textContent).not.toContain('Brief implementation — thorough');
  });

  it('[ac:ac-link-start-without-template-importuje-empty] the link imports `empty`; until the answer the cards and the link are inactive', async () => {
    let release!: () => void;
    state.importGate = new Promise<void>((r) => {
      release = r;
    });
    await render();
    act(() => startLink()!.click());
    await flush();
    expect(state.imports).toEqual([{ template: 'empty' }]);
    expect(startLink()!.disabled).toBe(true);
    expect(startLink()!.dataset.loading).toBe('true');
    for (const t of TEMPLATES) {
      expect(card(t.template)!.disabled).toBe(true);
      expect(card(t.template)!.dataset.loading).toBeUndefined();
    }
    release();
    await flush();
    expect(view().dataset.workflowGraphState).toBe('graph');
  });

  it('[ac:ac-link-start-without-template-importuje-empty] while a card imports, the link is inactive too', async () => {
    let release!: () => void;
    state.importGate = new Promise<void>((r) => {
      release = r;
    });
    await render();
    act(() => card('plan-execution')!.click());
    await flush();
    expect(startLink()!.disabled).toBe(true);
    expect(startLink()!.dataset.loading).toBeUndefined();
    expect(card('plan-execution')!.dataset.loading).toBe('true');
    release();
    await flush();
  });

  it('[ac:ac-stan-pusty-mowi-o-ostatnim-kroku-zakladania] says that picking a template is the last step of setting up the project', async () => {
    await render();
    const heading = host.querySelector('h2')!;
    expect(heading.textContent).toBe('Start your workflow');
    const sentence = heading.nextElementSibling!;
    expect(sentence.textContent).toBe(
      'Last step of setting up this project: pick a template to copy into it, or start without one and ask the agent to build the workflow.',
    );
  });

  it('[ac:ac-po-imporcie-widok-grafu-rysuje-zaimpo] after the import the graph draws the imported description without a page reload', async () => {
    await render();
    const mounted = view();
    act(() => card('plan-execution')!.click());
    await flush();
    expect(state.imports).toEqual([{ template: 'plan-execution' }]);
    // The same mounted view redraws: no page reload, no remount.
    expect(view()).toBe(mounted);
    expect(view().dataset.workflowGraphState).toBe('graph');
    expect(host.querySelector('[data-node-id="done"]')).not.toBeNull();
  });

  it('[ac:ac-stan-pusty-ma-pille-all-i-rodzajow-wejscia] above the cards stand the pills All, Plans, Briefs, Patches in the order of first occurrence; All is selected; the URL does not change', async () => {
    state.templates = THREE_KINDS;
    const urlBefore = window.location.href;
    await render();
    expect(pills().map((p) => p.textContent)).toEqual(['All', 'Plans', 'Briefs', 'Patches']);
    expect(pill('All').getAttribute('aria-selected')).toBe('true');
    for (const l of ['Plans', 'Briefs', 'Patches']) expect(pill(l).getAttribute('aria-selected')).toBe('false');
    expect(cards().map((c) => c.dataset.template)).toEqual(THREE_KINDS.map((t) => t.template));
    // Above the cards.
    const tablist = host.querySelector('[data-testid="workflow-template-pills"]')!;
    expect(tablist.compareDocumentPosition(host.querySelector('ul')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The link is outside the pills.
    expect(tablist.contains(startLink())).toBe(false);
    act(() => pill('Patches').click());
    await flush();
    expect(pill('Patches').getAttribute('aria-selected')).toBe('true');
    // The pill lives in component state, not in the URL.
    expect(window.location.href).toBe(urlBefore);
  });

  it('[ac:ac-wybor-pilla-zostawia-karty-rodzaju-wejscia] choosing Briefs leaves only the briefs cards; the link stays; All brings every card back', async () => {
    state.templates = THREE_KINDS;
    await render();
    act(() => pill('Briefs').click());
    await flush();
    expect(cards().map((c) => c.dataset.template)).toEqual(['brief-implementation', 'brief-quick']);
    expect(host.querySelectorAll('ul > li')).toHaveLength(2);
    expect(startLink()).not.toBeNull();
    expect(startLink()!.textContent).toBe('Start without a template');
    act(() => pill('Plans').click());
    await flush();
    expect(cards().map((c) => c.dataset.template)).toEqual(['plan-execution', 'plan-review']);
    act(() => pill('All').click());
    await flush();
    expect(cards()).toHaveLength(THREE_KINDS.length);
  });

  it('[ac:ac-stan-pusty-ma-pille-all-i-rodzajow-wejscia] with an empty catalog the pill All stands alone', async () => {
    state.templates = [];
    await render();
    expect(pills().map((p) => p.textContent)).toEqual(['All']);
    expect(pill('All').getAttribute('aria-selected')).toBe('true');
    expect(cards()).toHaveLength(0);
    expect(startLink()).not.toBeNull();
  });

  it('a refused import shows its message above the cards and the cards and the link are active again', async () => {
    state.importAnswer = { status: 409, body: { error: { code: 'WORKFLOW_DESCRIPTION_EXISTS', message: 'this project already has a workflow description' } } };
    await render();
    act(() => startLink()!.click());
    await flush();
    const alert = host.querySelector('[data-testid="workflow-template-import-error"]')!;
    expect(alert.textContent).toContain('already has a workflow description');
    // Above the cards.
    expect(alert.compareDocumentPosition(host.querySelector('ul')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(startLink()!.disabled).toBe(false);
    for (const t of TEMPLATES) expect(card(t.template)!.disabled).toBe(false);
    expect(view().dataset.workflowGraphState).toBe('empty');
  });
});
