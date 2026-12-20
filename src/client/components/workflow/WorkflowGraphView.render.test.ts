// @vitest-environment happy-dom
/**
 * 2.1.129 (M70 `eeoxak8k`, `7406yrvs`, `o9r2mtj1`) — ui-view `workflow-graph`:
 * the read-only graph of the workflow description, fed by
 * `GET /api/workflow-description` (stubbed `fetch` answering as the route
 * does), refreshed by `file:changed` of the root of kind `workflow` through the
 * real `useFileWatcher` over a stand-in WebSocket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkflowDescriptionResponse } from '../../lib/workflow-description-api.js';

const h = vi.hoisted(() => ({
  answer: null as null | { status: number; body: unknown },
  requests: [] as string[],
  sockets: [] as Array<{ onmessage: ((e: { data: string }) => void) | null }>,
  reloads: 0,
}));
vi.mock('../../lib/project-reload.js', () => ({ reloadProjectRoute: () => void (h.reloads += 1) }));

import { WorkflowGraphView } from './WorkflowGraphView.js';
import { useFileWatcher } from '../../hooks/useFileWatcher.js';
import { setProjectRegistry } from '../../lib/root-kind.js';
import { workflowDescriptionInvalidationFor } from '../../lib/workflow-description-api.js';
import { layoutWorkflowDescription, nodesWithErrors } from './workflow-graph-layout.js';
import { useWorkflowNodeExplorerStore } from '../../state/workflowNodeExplorer.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const described = (desc: unknown, errors: WorkflowDescriptionResponse['errors'] = []): WorkflowDescriptionResponse => ({
  content: JSON.stringify(desc),
  hash: 'h',
  jsonError: null,
  errors,
});

const LINEAR = {
  $schema: 'c4s-workflow/1',
  inputs: {},
  commitRepository: 'code',
  entry: 'plan',
  nodes: {
    plan: { type: 'context-agent', contextType: 'planner', prompt: 'p', result: {} },
    done: { type: 'end' },
  },
  edges: [{ from: 'plan', port: 'done', to: 'done' }],
};

const NESTED = {
  $schema: 'c4s-workflow/1',
  inputs: {},
  commitRepository: 'code',
  entry: 'units',
  nodes: {
    units: {
      type: 'forEach',
      items: 'nodes.plan.units',
      as: 'unit',
      body: {
        entry: 'rounds',
        nodes: {
          rounds: {
            type: 'loop',
            max: 3,
            body: {
              entry: 'build',
              nodes: {
                build: { type: 'context-agent', contextType: 'builder', prompt: 'p', result: {} },
                check: { type: 'checks', kind: 'check' },
              },
              edges: [{ from: 'build', port: 'done', to: 'check' }],
            },
          },
        },
      },
    },
    finish: { type: 'end' },
  },
  edges: [{ from: 'units', port: 'done', to: 'finish' }],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.answer = null;
  h.requests = [];
  h.sockets = [];
  h.reloads = 0;
  // The selection lives in the store `workflowNodeExplorer`: no test inherits another's.
  useWorkflowNodeExplorerStore.setState({ selectedNodeId: null });
  // A Workflow project: the registry mirror carries the capability `workflow`.
  setProjectRegistry([], ['workflow']);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string) => {
    h.requests.push(String(url));
    const hit = h.answer ?? { status: 500, body: { error: { code: 'X', message: 'x' } } };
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

function Shell() {
  useFileWatcher();
  return createElement(WorkflowGraphView);
}

async function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Shell)));
  });
  await flush();
}

const view = () => host.querySelector<HTMLElement>('[data-testid="workflow-graph"]')!;
const node = (id: string) => host.querySelector<HTMLElement>(`[data-node-id="${id}"]`);

describe('ui-view workflow-graph (2.1.129, M70)', () => {
  it('[ac:ac-otwarcie-projektu-workflow-pokazuje-w] [entity:workflow-graph] the view reads GET /api/workflow-description and draws the nodes, the entry and the edges with their port', async () => {
    h.answer = { status: 200, body: described(LINEAR) };
    await render();
    expect(h.requests.some((r) => r.endsWith('/workflow-description'))).toBe(true);
    expect(view().dataset.workflowGraphState).toBe('graph');
    expect(node('plan')!.dataset.nodeType).toBe('context-agent');
    expect(node('plan')!.dataset.nodeEntry).toBe('true');
    expect(node('done')).not.toBeNull();
    const edge = host.querySelector('[data-edge="plan:done->done"]')!;
    expect(edge).not.toBeNull();
    expect(edge.textContent).toBe('done');
    expect(host.querySelector('[data-testid="workflow-graph-errors"]')).toBeNull();
  });

  it('[entity:workflow-graph] state `loading` while the description is fetched', async () => {
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
    await render();
    expect(view().dataset.workflowGraphState).toBe('loading');
  });

  it('[ac:ac-graf-projektu-bez-pliku-opisu-pokazuj] a project without the description file shows the `empty` state and no graph', async () => {
    h.answer = { status: 200, body: { content: null, hash: null, jsonError: null, errors: [] } };
    await render();
    expect(view().dataset.workflowGraphState).toBe('empty');
    expect(host.querySelector('[data-testid="workflow-graph-canvas"]')).toBeNull();
    // The view brings no action of its own in `empty`.
    expect(view().querySelectorAll('button')).toHaveLength(0);
  });

  it('[ac:ac-graf-opisu-ktory-nie-jest-poprawnym-j] a description that is not valid JSON shows the `invalid-json` state with the parser message instead of the graph', async () => {
    h.answer = { status: 200, body: { content: '{ nope', hash: 'h', jsonError: 'Unexpected token n in JSON at position 2', errors: [] } };
    await render();
    expect(view().dataset.workflowGraphState).toBe('invalid-json');
    expect(host.querySelector('[data-testid="workflow-graph-invalid-json"]')!.textContent).toContain('Unexpected token n');
    expect(host.querySelector('[data-testid="workflow-graph-canvas"]')).toBeNull();
  });

  it('[ac:ac-graf-opisu-lamiacego-regule-rejestru] a description breaking a registry rule shows the list of errors (path and message) above the graph, and the graph is still drawn', async () => {
    const broken = { ...LINEAR, edges: [...LINEAR.edges, { from: 'plan', port: 'retry', to: 'ghost' }] };
    h.answer = {
      status: 200,
      body: described(broken, [
        { path: 'nodes.plan.contextType', message: 'unknown context type "planner"' },
        { path: 'edges[1].to', message: 'edge to an unknown node ghost' },
      ]),
    };
    await render();
    const list = host.querySelector('[data-testid="workflow-graph-errors"]')!;
    expect(list).not.toBeNull();
    const items = Array.from(list.querySelectorAll('li'));
    expect(items.map((li) => li.dataset.errorPath)).toEqual(['nodes.plan.contextType', 'edges[1].to']);
    expect(items[0]!.textContent).toContain('unknown context type "planner"');
    // Above the graph: the list precedes the canvas in the document.
    const canvas = host.querySelector('[data-testid="workflow-graph-canvas"]')!;
    expect(list.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // What can be drawn is drawn; the edge to a missing node is skipped.
    expect(node('plan')).not.toBeNull();
    expect(host.querySelector('[data-edge="plan:retry->ghost"]')).toBeNull();
  });

  it('[ac:ac-wezel-ktorego-dotyczy-blad-reguly-rej] the node an error concerns is highlighted — the deepest one, also in a body — and the others are not', async () => {
    h.answer = {
      status: 200,
      body: described(NESTED, [{ path: 'nodes.units.body.nodes.rounds.body.nodes.build.contextType', message: 'unknown context type "builder"' }]),
    };
    await render();
    expect(node('build')!.dataset.nodeError).toBe('true');
    expect(node('rounds')!.dataset.nodeError).toBeUndefined();
    expect(node('units')!.dataset.nodeError).toBeUndefined();
    expect(node('finish')!.dataset.nodeError).toBeUndefined();
  });

  it('[ac:ac-cialo-wezla-foreach-jest-na-grafie-na] the body of a `forEach` node is drawn inside that node', async () => {
    h.answer = { status: 200, body: described(NESTED) };
    await render();
    const forEach = node('units')!;
    expect(forEach.dataset.nodeType).toBe('forEach');
    const body = forEach.querySelector('[data-node-body="units"]')!;
    expect(body).not.toBeNull();
    expect(body.querySelector('[data-node-id="rounds"]')).not.toBeNull();
    expect(node('finish')!.closest('[data-node-body]')).toBeNull();
  });

  it('[ac:ac-cialo-wezla-loop-jest-na-grafie-narys] the body of a `loop` node is drawn inside that node, with its own edges', async () => {
    h.answer = { status: 200, body: described(NESTED) };
    await render();
    const loop = node('rounds')!;
    expect(loop.dataset.nodeType).toBe('loop');
    const body = loop.querySelector('[data-node-body="rounds"]')!;
    expect(body.querySelector('[data-node-id="build"]')).not.toBeNull();
    expect(body.querySelector('[data-node-id="check"]')).not.toBeNull();
    expect(body.querySelector('[data-edge="build:done->check"]')).not.toBeNull();
  });

  it('[entity:workflow-graph] 2.1.142: a node\'s label comes from the presentation its type declares in the registry of node types', async () => {
    h.answer = { status: 200, body: described(NESTED) };
    await render();
    const label = (id: string) => node(id)!.querySelector<HTMLElement>('[data-node-label]')!.textContent;
    expect(label('units')).toBe('forEach · unit');
    expect(label('rounds')).toBe('loop');
    expect(label('build')).toBe('context-agent · builder');
    expect(label('check')).toBe('checks · check');
    expect(label('finish')).toBe('end');
  });

  it('[entity:workflow-graph] the arrow marker is defined once for the whole graph, and every edge — also in nested bodies — points at it', async () => {
    h.answer = { status: 200, body: described(NESTED) };
    await render();
    const markers = host.querySelectorAll('marker');
    expect(markers).toHaveLength(1);
    const id = markers[0]!.id;
    expect(id).not.toBe('');
    const paths = Array.from(host.querySelectorAll('[data-edge] path'));
    expect(paths.length).toBeGreaterThanOrEqual(2);
    for (const p of paths) expect(p.getAttribute('marker-end')).toBe(`url(#${id})`);
  });

  it('[ac:ac-widok-grafu-nie-ma-zadnej-kontrolki-e] the graph view has no control editing the description', async () => {
    h.answer = { status: 200, body: described(NESTED, [{ path: 'nodes.units.items', message: 'x' }]) };
    await render();
    const el = view();
    expect(el.querySelector('button, input, textarea, select, form, [contenteditable], [draggable="true"]')).toBeNull();
    expect(el.textContent).not.toMatch(/\b(Save|Edit|Delete|Add node|Connect)\b/);
  });

  it('[ac:ac-klik-w-wezel-grafu-wyroznia-go-na-gra] [section:mmago6es] a click on a node highlights it on the graph, also a node inside a container body, and only that node', async () => {
    h.answer = { status: 200, body: described(NESTED) };
    await render();
    expect(host.querySelector('[data-node-selected]')).toBeNull();
    act(() => node('finish')!.click());
    expect(node('finish')!.dataset.nodeSelected).toBe('true');
    // A node in the body of a body: it is selected, not its containers.
    act(() => node('build')!.click());
    expect(node('build')!.dataset.nodeSelected).toBe('true');
    expect(node('rounds')!.dataset.nodeSelected).toBeUndefined();
    expect(node('units')!.dataset.nodeSelected).toBeUndefined();
    expect(node('finish')!.dataset.nodeSelected).toBeUndefined();
    expect(host.querySelectorAll('[data-node-selected="true"]')).toHaveLength(1);
    expect(node('build')!.style.outline).toContain('solid');
    // The selection is not a place in the app: the URL does not change.
    expect(window.location.search).toBe('');
  });

  it('[ac:ac-klik-w-tlo-grafu-usuwa-wyroznienie-za] [section:mmago6es] a click on the graph background clears the highlight of the selected node', async () => {
    h.answer = { status: 200, body: described(LINEAR) };
    await render();
    act(() => node('plan')!.click());
    expect(node('plan')!.dataset.nodeSelected).toBe('true');
    act(() => host.querySelector<HTMLElement>('[data-testid="workflow-graph-canvas"]')!.click());
    expect(node('plan')!.dataset.nodeSelected).toBeUndefined();
    expect(host.querySelector('[data-node-selected]')).toBeNull();
  });

  it('[ac:ac-zmiana-pliku-opisu-poza-c4s-odswieza] a change of the description file outside C4S redraws the graph without a page reload', async () => {
    h.answer = { status: 200, body: described(LINEAR) };
    await render();
    expect(node('plan')).not.toBeNull();
    expect(node('review')).toBeNull();
    // The file is edited in a terminal: the watcher announces it in the `workflow` root.
    h.answer = {
      status: 200,
      body: described({
        ...LINEAR,
        nodes: { ...LINEAR.nodes, review: { type: 'wait', reason: 'r', question: 'q' } },
        edges: [{ from: 'plan', port: 'done', to: 'review' }, { from: 'review', port: 'answered', to: 'done' }],
      }),
    };
    const socket = h.sockets.at(-1)!;
    act(() => {
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'workflow.json', rootId: 'workflow', origin: 'external' }) });
    });
    await flush(150);
    await flush(150);
    expect(node('review')).not.toBeNull();
    expect(host.querySelector('[data-edge="review:answered->done"]')).not.toBeNull();
    expect(h.reloads).toBe(0);
  });
});

describe('workflow-graph — event map and layout', () => {
  it('[section:o9r2mtj1] a `file:changed` in the root of kind `workflow` invalidates `[workflow-description]`; another root does not', () => {
    setProjectRegistry([], ['workflow']);
    expect(workflowDescriptionInvalidationFor({ kind: 'file:changed', rootId: 'workflow' })).toEqual([['workflow-description']]);
    expect(workflowDescriptionInvalidationFor({ kind: 'file:changed', rootId: 'pages' })).toEqual([]);
    expect(workflowDescriptionInvalidationFor({ kind: 'entity:changed', rootId: 'workflow' })).toEqual([]);
    // Without the capability the registry holds no `workflow` root.
    setProjectRegistry([], ['pages']);
    expect(workflowDescriptionInvalidationFor({ kind: 'file:changed', rootId: 'workflow' })).toEqual([]);
  });

  it('[section:eeoxak8k] the layout: layers from the entry, a container as big as its body, an error on top-level `edges` concerns no node', () => {
    const layout = layoutWorkflowDescription(NESTED)!;
    const units = layout.nodes.find((n) => n.id === 'units')!;
    const finish = layout.nodes.find((n) => n.id === 'finish')!;
    expect(units.y).toBeLessThan(finish.y);
    expect(units.body).not.toBeNull();
    expect(units.width).toBeGreaterThanOrEqual(units.body!.width);
    expect(units.height).toBeGreaterThan(units.body!.height);
    expect([...nodesWithErrors(layout, [{ path: 'edges[0].to' }, { path: '' }])]).toEqual([]);
    expect([...nodesWithErrors(layout, [{ path: 'nodes.units.body.edges[0]' }])]).toEqual(['nodes.units']);
    expect(layoutWorkflowDescription([1, 2])).toBeNull();
  });

  it('[section:0n2vkgtm] a context-agent of a value pinned to plan mode carries the plan-mode marker without planMode', () => {
    const desc = {
      entry: 'read',
      nodes: {
        read: { type: 'context-agent', contextType: 'pages_reader', prompt: 'p', result: {} },
        talk: { type: 'context-agent', contextType: 'chat', prompt: 'p', result: {} },
      },
      edges: [{ from: 'read', to: 'talk', port: 'next' }],
    };
    const pinned = layoutWorkflowDescription(desc, ['pages_reader'])!;
    expect(pinned.nodes.find((n) => n.id === 'read')!.detail).toBe('pages_reader · plan mode');
    expect(pinned.nodes.find((n) => n.id === 'talk')!.detail).toBe('chat');
    expect(layoutWorkflowDescription(desc)!.nodes.find((n) => n.id === 'read')!.detail).toBe('pages_reader');
  });

  it('[ac:ac-m72-podwatek-enabletransagent-false-bez-runtransagent] [section:0n2vkgtm] a context-agent with enableTransagent: false carries the no-turn-dispatch marker next to the plan-mode marker; absent or true carries none', () => {
    const desc = {
      entry: 'off',
      nodes: {
        off: { type: 'context-agent', contextType: 'chat', enableTransagent: false, prompt: 'p', result: {} },
        offPlan: { type: 'context-agent', contextType: 'chat', planMode: true, enableTransagent: false, prompt: 'p', result: {} },
        on: { type: 'context-agent', contextType: 'chat', enableTransagent: true, prompt: 'p', result: {} },
        plain: { type: 'context-agent', contextType: 'chat', prompt: 'p', result: {} },
      },
      edges: [
        { from: 'off', to: 'offPlan', port: 'next' },
        { from: 'offPlan', to: 'on', port: 'next' },
        { from: 'on', to: 'plain', port: 'next' },
      ],
    };
    const detail = (id: string) => layoutWorkflowDescription(desc)!.nodes.find((n) => n.id === id)!.detail;
    expect(detail('off')).toBe('chat · no turn dispatch');
    expect(detail('offPlan')).toBe('chat · plan mode · no turn dispatch');
    expect(detail('on')).toBe('chat');
    expect(detail('plain')).toBe('chat');
  });

  it('[ac:ac-m72-podwatek-bez-enabletransagent-ma-runtransagent] [section:0n2vkgtm] the graph view draws the no-turn-dispatch marker only at the node with enableTransagent: false', async () => {
    h.answer = {
      status: 200,
      body: described({
        ...LINEAR,
        nodes: {
          plan: { type: 'context-agent', contextType: 'planner', enableTransagent: false, prompt: 'p', result: {} },
          talk: { type: 'context-agent', contextType: 'chat', prompt: 'p', result: {} },
          done: { type: 'end' },
        },
        edges: [{ from: 'plan', port: 'next', to: 'talk' }, { from: 'talk', port: 'next', to: 'done' }],
      }),
    };
    await render();
    expect(node('plan')!.textContent).toContain('no turn dispatch');
    expect(node('talk')!.textContent).not.toContain('no turn dispatch');
  });
});
