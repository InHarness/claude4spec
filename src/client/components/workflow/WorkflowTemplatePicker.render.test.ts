// @vitest-environment happy-dom
/**
 * 2.1.129 — M69 (Project Type: Workflow), UI (L5): the empty state of
 * ui-view `workflow-graph` with the template choice — every template of
 * `GET /api/workflow-templates` with its description, the card „Empty
 * workflow”, and the graph drawn after the import without a page reload.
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
  { template: 'brief-implementation', description: 'Implement a brief unit by unit.', inputKind: 'briefs' },
  { template: 'plan-execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' },
];

let state: {
  content: string | null;
  templates: typeof TEMPLATES;
  importAnswer: { status: number; body: unknown } | null;
  imports: unknown[];
};
let host: HTMLDivElement;
let root: Root;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  state = { content: null, templates: TEMPLATES, importAnswer: null, imports: [] };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/workflow-description')) {
      return json(200, { content: state.content, hash: state.content ? 'h' : null, jsonError: null, errors: [] });
    }
    if (u.endsWith('/workflow-templates/import') && init?.method === 'POST') {
      state.imports.push(JSON.parse(String(init.body)));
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

describe('the empty state of the workflow graph (M69)', () => {
  it('[ac:ac-stan-pusty-grafu-w-projekcie-workflow] shows every template of the catalog with its description and input kind', async () => {
    await render();
    expect(view().dataset.workflowGraphState).toBe('empty');
    expect(host.textContent).toContain('Start your workflow');
    for (const t of TEMPLATES) {
      const c = card(t.template)!;
      expect(c.textContent).toContain(t.template);
      expect(c.textContent).toContain(t.description);
    }
    expect(card('plan-execution')!.textContent).toContain('Runs on plans');
    expect(card('brief-implementation')!.textContent).toContain('Runs on briefs');
    expect(host.textContent).toContain('Other projects run this workflow only after you release this project.');
  });

  it('[section:3f8ryy7d] a template whose input kind is `patches` has the line „Runs on patches” (2.1.199)', async () => {
    state.templates = [
      ...TEMPLATES,
      { template: 'patch-application', description: 'Apply one patch with verification rounds.', inputKind: 'patches' },
    ];
    await render();
    expect(card('patch-application')!.textContent).toContain('Runs on patches');
  });

  it('[ac:ac-stan-pusty-grafu-ma-akcje-empty-workf] has the action „Empty workflow”, the last card — also with an empty catalog', async () => {
    state.templates = [];
    await render();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button[data-template]')];
    expect(buttons.map((b) => b.dataset.template)).toEqual(['empty']);
    expect(buttons[0]!.textContent).toContain('Empty workflow');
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

  it('a refused import shows its message above the list and the cards are active again', async () => {
    state.importAnswer = { status: 409, body: { error: { code: 'WORKFLOW_DESCRIPTION_EXISTS', message: 'this project already has a workflow description' } } };
    await render();
    act(() => card('empty')!.click());
    await flush();
    expect(host.querySelector('[data-testid="workflow-template-import-error"]')!.textContent).toContain('already has a workflow description');
    expect(card('empty')!.disabled).toBe(false);
    expect(view().dataset.workflowGraphState).toBe('empty');
  });
});
