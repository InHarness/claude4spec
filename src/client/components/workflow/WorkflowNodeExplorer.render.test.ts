// @vitest-environment happy-dom
/**
 * 2.1.149 (M70 `51rpkzym`, `4jzy6227`, `q214yq82`, `vp7g2pi6`, L5 `7406yrvs`)
 * — the node explorer in the sidebar's `Panel trasy`: a click on a node of the
 * description graph shows its settings, built from the projection of the
 * registry of node types (`GET /api/workflow-node-types`, stubbed `fetch`
 * answering as the routes do).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkflowDescriptionResponse } from '../../lib/workflow-description-api.js';
import type { WorkflowNodeTypesResponse } from '../../../shared/workflow-node-types.js';
import { WorkflowGraphView } from './WorkflowGraphView.js';
import { WorkflowGraphRoutePanel } from './WorkflowGraphRoutePanel.js';
import { useWorkflowNodeExplorerStore } from '../../state/workflowNodeExplorer.js';
import { explorerContent, findWorkflowNode } from './workflow-node-explorer-model.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ref = (def: string, description: string) => ({ $ref: `#/$defs/${def}`, description });

/** A projection shaped like the registry's (subset of the host's types). */
const TYPES: WorkflowNodeTypesResponse = {
  defs: {
    id: { type: 'string', pattern: '^[a-z][A-Za-z0-9]*$' },
    kebab: { type: 'string' },
    path: { type: 'string' },
    template: { type: 'string', minLength: 1 },
    predicate: { oneOf: [{ type: 'object', properties: { path: { $ref: '#/$defs/path' }, is: { enum: ['empty', 'nonEmpty'] } } }] },
    body: { type: 'object', properties: { entry: {}, nodes: {}, edges: {} } },
  },
  types: [
    {
      type: 'context-agent',
      kind: 'leaf',
      fields: {
        type: 'object',
        required: ['contextType', 'prompt', 'result'],
        additionalProperties: false,
        properties: {
          contextType: { type: 'string', description: 'Context type.' },
          args: { type: 'object', description: 'Thread args.', additionalProperties: { $ref: '#/$defs/template' } },
          planMode: { type: 'boolean', description: 'Plan mode.' },
          model: { type: 'string', description: 'Model alias.' },
          prompt: ref('template', 'Prompt template.'),
          result: { type: 'object', description: 'JSON Schema of submit_result.' },
        },
      },
    },
    { type: 'checks', kind: 'leaf', fields: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', description: 'Command kind.' } } } },
    {
      type: 'forEach',
      kind: 'container',
      bodyField: 'body',
      fields: {
        type: 'object',
        additionalProperties: false,
        properties: { items: ref('path', 'List path.'), as: ref('id', 'Item name.'), where: ref('predicate', 'Filter.'), body: ref('body', 'Body.') },
      },
    },
    {
      type: 'loop',
      kind: 'container',
      bodyField: 'body',
      fields: { type: 'object', additionalProperties: false, properties: { max: { description: 'Limit.', anyOf: [{ type: 'integer' }] }, body: ref('body', 'Body.') } },
    },
    { type: 'end', kind: 'end', fields: { type: 'object', additionalProperties: false, properties: { reason: ref('kebab', 'End reason.') } } },
  ],
};

const DESC = {
  $schema: 'c4s-workflow/1',
  inputs: {},
  commitRepository: 'code',
  entry: 'units',
  nodes: {
    units: {
      type: 'forEach',
      items: 'nodes.plan.units',
      as: 'unit',
      where: { path: 'unit.done', is: 'empty' },
      body: {
        entry: 'build',
        nodes: {
          build: {
            type: 'context-agent',
            contextType: 'builder',
            planMode: true,
            prompt: 'Build {{unit.id}}\nthen {{settings.x}}',
            result: { type: 'object', properties: { ok: { type: 'boolean' } } },
            args: { planPath: '{{unit.plan}}' },
            colour: 'blue',
          },
          gate: { type: 'loop', max: 2, body: { entry: 'chk', nodes: { chk: { type: 'checks', kind: 'check' } } } },
        },
        edges: [{ from: 'build', port: 'next', to: 'gate' }],
      },
    },
    odd: { type: 'mystery', foo: 1 },
    finish: { type: 'end' },
  },
  edges: [{ from: 'units', port: 'next', to: 'finish' }],
};

const described = (desc: unknown): WorkflowDescriptionResponse => ({ content: JSON.stringify(desc), hash: 'h', jsonError: null, errors: [] });

let host: HTMLDivElement;
let root: Root;
let description: WorkflowDescriptionResponse;
let requests: string[];

beforeEach(() => {
  useWorkflowNodeExplorerStore.setState({ selectedNodeId: null });
  description = described(DESC);
  requests = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(String(url));
    const body = String(url).endsWith('/workflow-node-types') ? TYPES : description;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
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
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

let qc: QueryClient;

async function render() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Fragment, null, createElement(WorkflowGraphView), createElement('aside', { 'data-test-sidebar': '' }, createElement(WorkflowGraphRoutePanel))),
      ),
    );
  });
  await flush();
}

const panel = () => host.querySelector<HTMLElement>('[data-test-sidebar]')!;
const select = async (id: string) => {
  act(() => host.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!.click());
  await flush();
};
const fieldKeys = (scope: Element) =>
  Array.from(scope.querySelectorAll<HTMLElement>('[data-explorer-field]'))
    .filter((el) => !el.closest('[data-explorer-unknown-fields]'))
    .map((el) => el.dataset.explorerField);
const field = (key: string) => panel().querySelector<HTMLElement>(`[data-explorer-field="${key}"]`)!;

describe('M70 node explorer (2.1.149)', () => {
  it('[ac:ac-zaznaczenie-wezla-pokazuje-w-pasku-bo] [ac:ac-zaznaczenie-wezla-pokazuje-w-pasku-bo-2] selecting a node shows its id and type in the sidebar', async () => {
    await render();
    await select('finish');
    expect(panel().querySelector('[data-explorer-node-header-id]')!.textContent).toBe('finish');
    expect(panel().querySelector('[data-explorer-node-header-type]')!.textContent).toBe('end');
    expect(requests.some((r) => r === '/api/workflow-node-types')).toBe(true);
  });

  it('[ac:ac-eksplorator-wezla-pokazuje-pola-schem] [entity:m70-requires-m66] [entity:m70-requires-m13] the explorer shows the fields of the node type schema in the order of that schema', async () => {
    await render();
    await select('build');
    expect(fieldKeys(panel())).toEqual(['contextType', 'args', 'planMode', 'model', 'prompt', 'result']);
    // Label — the key; hint — the property's description.
    expect(field('contextType').querySelector('[title]')!.getAttribute('title')).toBe('Context type.');
    expect(field('contextType').textContent).toContain('builder');
  });

  it('[ac:ac-wezel-z-ciala-foreach-mozna-zaznaczyc] a node from the body of `forEach` can be selected and its fields seen in the explorer', async () => {
    await render();
    await select('build');
    expect(panel().querySelector('[data-explorer-node-header-id]')!.textContent).toBe('build');
    expect(field('contextType').textContent).toContain('builder');
    // Also a node in a loop body inside the forEach body.
    await select('chk');
    expect(field('kind').textContent).toContain('check');
  });

  it('[ac:ac-pole-bez-wartosci-ma-w-eksploratorze] a field without a value shows `not set`', async () => {
    await render();
    await select('build');
    expect(field('model').querySelector('[data-explorer-value="not-set"]')!.textContent).toBe('not set');
    await select('finish');
    expect(field('reason').textContent).toContain('not set');
  });

  it('[section:q214yq82] values render by their schema type: boolean yes/no, template with insertions, object as a nested list, schema-valued field as JSON', async () => {
    await render();
    await select('build');
    expect(field('planMode').querySelector('[data-explorer-value="boolean"]')!.textContent).toBe('yes');
    const prompt = field('prompt').querySelector('[data-explorer-value="template"]')!;
    expect(Array.from(prompt.querySelectorAll('[data-template-insertion]')).map((m) => m.textContent)).toEqual(['{{unit.id}}', '{{settings.x}}']);
    expect(field('result').querySelector('[data-explorer-value="json"]')!.textContent).toBe(
      JSON.stringify({ type: 'object', properties: { ok: { type: 'boolean' } } }, null, 2),
    );
    const args = field('args').querySelector('[data-explorer-value="object"]')!;
    expect(args.querySelector('[data-explorer-entry="planPath"] [data-explorer-value="template"]')!.textContent).toBe('{{unit.plan}}');
    await select('units');
    expect(field('where').querySelector('[data-explorer-entry="is"]')!.textContent).toContain('empty');
  });

  it('[ac:ac-pole-wezla-spoza-schematu-jego-typu-s] a node field outside its type schema stands in a separate `unknown fields` group with its value', async () => {
    await render();
    await select('build');
    const group = panel().querySelector('[data-explorer-unknown-fields]')!;
    expect(group.textContent).toContain('unknown fields');
    expect(group.querySelector('[data-explorer-field="colour"]')!.textContent).toContain('blue');
    expect(fieldKeys(panel())).not.toContain('colour');
    // Below the schema's fields.
    expect(field('result').compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('[ac:ac-etykieta-pola-w-eksploratorze-wezla-s] a field label in the node explorer stands above its value (stacked FieldRow), also in `unknown fields`', async () => {
    await render();
    await select('build');
    const assertStacked = (el: HTMLElement, key: string) => {
      const row = el.querySelector<HTMLElement>('[data-layout="stacked"]')!;
      expect(row).not.toBeNull();
      expect(row.className).toContain('flex-col');
      expect(row.children).toHaveLength(2);
      const label = row.children[0] as HTMLElement;
      const value = row.children[1] as HTMLElement;
      expect(label.textContent).toBe(key);
      expect(label.compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // No 140 px label column and no `align: start` padding of the inline row.
      expect(label.style.width).toBe('');
      expect(label.style.paddingTop).toBe('');
      expect(value.style.width).toBe('100%');
    };
    for (const key of ['contextType', 'args', 'planMode', 'prompt', 'result']) assertStacked(field(key), key);
    expect(field('contextType').querySelector('[data-layout="stacked"] > :last-child')!.textContent).toContain('builder');
    const group = panel().querySelector('[data-explorer-unknown-fields]')!;
    assertStacked(group.querySelector<HTMLElement>('[data-explorer-field="colour"]')!, 'colour');
  });

  it('[ac:ac-eksplorator-wezla-typu-spoza-rejestru] a node whose type is outside the registry shows its raw JSON', async () => {
    await render();
    await select('odd');
    expect(panel().querySelector('[data-explorer-raw-json]')!.textContent).toBe(JSON.stringify({ type: 'mystery', foo: 1 }, null, 2));
    expect(panel().querySelector('[data-explorer-field]')).toBeNull();
  });

  it('[ac:ac-eksplorator-wezla-kontenera-nie-pokaz] the explorer of a container node does not show the body field', async () => {
    await render();
    await select('units');
    expect(fieldKeys(panel())).toEqual(['items', 'as', 'where']);
    await select('gate');
    expect(fieldKeys(panel())).toEqual(['max']);
    expect(panel().querySelector('[data-explorer-unknown-fields]')).toBeNull();
  });

  it('[ac:ac-eksplorator-wezla-nie-ma-zadnej-kontr] the node explorer has no edit control', async () => {
    await render();
    for (const id of ['build', 'units', 'odd', 'finish']) {
      await select(id);
      const el = panel();
      expect(el.querySelector('button, input, textarea, select, form, [contenteditable], [role="switch"], [role="checkbox"]')).toBeNull();
      expect(el.textContent).not.toMatch(/\b(Save|Edit|Delete)\b/);
    }
  });

  it('[section:51rpkzym] without a selection the panel shows the hint', async () => {
    await render();
    expect(panel().textContent).toContain('Select a node on the graph');
  });

  it('[ac:ac-blad-reguly-przypisany-zaznaczonemu-w] a rule error assigned to the selected node stands in the node explorer', async () => {
    description = {
      ...described(DESC),
      errors: [
        { path: 'nodes.units.body.nodes.build.contextType', message: 'unknown context type' },
        { path: 'nodes.units.body.edges[0]', message: 'bad edge' },
        { path: 'edges[0].to', message: 'top-level edge' },
      ],
    };
    await render();
    await select('build');
    const errs = panel().querySelector('[data-explorer-node-errors]')!;
    expect(Array.from(errs.querySelectorAll('[data-explorer-error-path]')).map((e) => e.getAttribute('data-explorer-error-path'))).toEqual([
      'nodes.units.body.nodes.build.contextType',
    ]);
    expect(errs.textContent).toContain('unknown context type');
    // The container's own error belongs to the container, by the graph's assignment.
    await select('units');
    expect(panel().querySelector('[data-explorer-node-errors]')!.textContent).toContain('bad edge');
    expect(panel().textContent).not.toContain('unknown context type');
    await select('finish');
    expect(panel().querySelector('[data-explorer-node-errors]')).toBeNull();
  });

  it('[ac:ac-bez-zaznaczonego-wezla-eksplorator-we] without a selected node the explorer shows the hint; a click on the background clears it back', async () => {
    await render();
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')!.textContent).toBe('Select a node on the graph');
    await select('finish');
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')).toBeNull();
    act(() => host.querySelector<HTMLElement>('[data-testid="workflow-graph-canvas"]')!.click());
    await flush();
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')!.textContent).toBe('Select a node on the graph');
  });

  it('[ac:ac-przy-opisie-w-stanie-invalid-json-eks] with the description in state `invalid-json` the explorer shows the hint', async () => {
    await render();
    await select('build');
    description = { content: '{ not json', hash: 'h2', jsonError: 'Unexpected token n', errors: [] };
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['workflow-description'] });
    });
    await flush();
    expect(host.querySelector('[data-workflow-graph-state]')!.getAttribute('data-workflow-graph-state')).toBe('invalid-json');
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')!.textContent).toBe('Select a node on the graph');
  });

  it('[section:elgzzldu] in state `empty` the explorer shows the hint', async () => {
    useWorkflowNodeExplorerStore.setState({ selectedNodeId: 'build' });
    description = { content: null, hash: null, jsonError: null, errors: [] };
    await render();
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')!.textContent).toBe('Select a node on the graph');
  });

  it('[ac:ac-po-zmianie-pliku-opisu-ktora-usuwa-za] after a change of the description file that removes the selected node the explorer returns to the hint', async () => {
    await render();
    await select('finish');
    expect(panel().querySelector('[data-explorer-node-header-id]')!.textContent).toBe('finish');
    const { finish: _removed, ...rest } = DESC.nodes;
    void _removed;
    description = described({ ...DESC, nodes: rest, edges: [] });
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['workflow-description'] });
    });
    await flush();
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')!.textContent).toBe('Select a node on the graph');
    expect(useWorkflowNodeExplorerStore.getState().selectedNodeId).toBeNull();
    // A node of that id added back later is not selected again.
    description = described(DESC);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['workflow-description'] });
    });
    await flush();
    expect(panel().querySelector('[data-workflow-node-explorer="hint"]')).not.toBeNull();
  });
});

describe('node explorer model', () => {
  it('finds a node by id anywhere in the description, bodies included', () => {
    expect(findWorkflowNode(DESC, 'chk', TYPES.types)).toEqual({ type: 'checks', kind: 'check' });
    expect(findWorkflowNode(DESC, 'ghost', TYPES.types)).toBeNull();
    expect(findWorkflowNode([1], 'chk', TYPES.types)).toBeNull();
  });

  it('builds fields in schema order and leaves the body field out', () => {
    const content = explorerContent(DESC.nodes.units as Record<string, unknown>, TYPES);
    expect(content.kind).toBe('fields');
    if (content.kind !== 'fields') return;
    expect(content.fields.map((f) => f.key)).toEqual(['items', 'as', 'where']);
    expect(content.unknown).toEqual([]);
  });
});
