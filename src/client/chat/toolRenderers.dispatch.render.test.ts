// @vitest-environment happy-dom
/**
 * M53 `gen9181n` (2.1.193) — the tool cards of `dispatch-tools` in chat and
 * the "Run update" bar of a dispatch message (M53 `yekka16t`): `run_workflow`
 * shows the run's project and the short run id and opens the run's workflow
 * thread in the run's project; the bar shows kind, project and state and
 * unfolds the full text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { batchToolBlocks, type UIContentBlock } from '@inharness-ai/agent-chat';

vi.mock('../entities/registry.js', () => ({
  getEntityDef: () => null,
}));
vi.mock('../entities/ChipResolver.js', () => ({
  ChipResolver: ({ slug }: { slug: string }) => createElement('span', { 'data-chip': slug }, slug),
}));

import { BlockRenderer } from './BlockRenderer.js';
import { getRenderer } from './toolRenderers.js';
import { foreignThreadHref } from './projectRoutes.js';
import { parseRunUpdate, RunUpdateBar } from './RunUpdateBar.js';
import { shortRunId } from '../lib/workspace-shadows.js';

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

function renderNode(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client: qc }, node)));
}

function renderMessage(blocks: UIContentBlock[]) {
  const shown = batchToolBlocks(blocks);
  renderNode(
    createElement(
      'div',
      null,
      shown.map((block, i) => createElement(BlockRenderer, { key: i, block, siblings: shown, side: 'assistant', model: 'opus-5.5' })),
    ),
  );
}

const RUN_WORKFLOW = 'mcp__dispatch-tools__run_workflow';
const STOP_WORKFLOW = 'mcp__dispatch-tools__stop_workflow';
const GET_RUN_OVERVIEW = 'mcp__dispatch-tools__get_run_overview';
const RUN_ID = '2-1-176-to-2-1-193';

const use = (id: string, toolName: string, input: unknown = {}): UIContentBlock => ({
  type: 'toolUse',
  toolUseId: id,
  toolName,
  input,
  collapsed: true,
});
const result = (id: string, payload: unknown): UIContentBlock => ({
  type: 'toolResult',
  toolUseId: id,
  content: JSON.stringify([{ type: 'text', text: JSON.stringify(payload) }]),
  isError: false,
  collapsed: true,
});

function expandAll() {
  for (const b of [...host.querySelectorAll('button')].filter((x) => x.getAttribute('aria-expanded') === 'false')) {
    act(() => (b as HTMLElement).click());
  }
}

describe('dispatch-tools cards', () => {
  it('[ac:ac-karta-run-workflow-pokazuje-projekt-i] the run_workflow card shows the run project and the short run id, and "Open run" opens its workflow thread in that project in a new tab', () => {
    expect(getRenderer(RUN_WORKFLOW)).not.toBeNull();
    renderMessage([
      use('c1', RUN_WORKFLOW, { project: 'code', workflowProject: 'brief-implementation', input: { path: 'b.md' } }),
      result('c1', { project: 'code', runId: RUN_ID, threadId: 'wf-thread-1' }),
    ]);
    expandAll();
    const text = host.textContent ?? '';
    expect(text).toContain(shortRunId(RUN_ID));
    expect(text).toContain('in code');
    const link = host.querySelector<HTMLAnchorElement>('a[data-testid="open-workflow-run-link"]');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe(foreignThreadHref('code', 'wf-thread-1'));
    expect(link!.getAttribute('target')).toBe('_blank');
    expect(getRenderer(RUN_WORKFLOW)!.summary({}, { project: 'code', runId: RUN_ID, threadId: 't' })).toBe(`Workflow run ${shortRunId(RUN_ID)} in code`);
  });

  it('[entity:dispatch-tools-stop-workflow] the stop_workflow summary names the project, the short run id and the state after the call', () => {
    expect(getRenderer(STOP_WORKFLOW)!.summary({}, { project: 'code', runId: RUN_ID, state: 'running' })).toBe(
      `Stop workflow run ${shortRunId(RUN_ID)} in code: running`,
    );
  });

  it('[entity:dispatch-tools-get-run-overview] the get_run_overview summary names the state and the count of instances', () => {
    expect(getRenderer(GET_RUN_OVERVIEW)!.summary({ runId: RUN_ID }, { project: 'code', id: RUN_ID, state: 'waiting', nodes: [{}, {}] })).toBe(
      `Workflow run ${shortRunId(RUN_ID)}: waiting · 2 instances`,
    );
  });
});

describe('the Run update bar', () => {
  const TEXT = [
    'Run update: local workflow run r1 in project code',
    'Workflow: wf · Artifact: briefs/b.md',
    'State: waiting',
    'Question: Which one?',
  ].join('\n');

  it('[section:gen9181n] parseRunUpdate reads kind, run id, project and state of the fixed wording', () => {
    expect(parseRunUpdate(TEXT)).toEqual({ kind: 'local workflow run', runId: 'r1', project: 'code', state: 'waiting' });
    expect(parseRunUpdate('Run update: Remote Run 01abc in project spec\nState: finished (succeeded)')).toEqual({
      kind: 'Remote Run',
      runId: '01abc',
      project: 'spec',
      state: 'finished (succeeded)',
    });
    expect(parseRunUpdate('hello')).toEqual({ kind: null, runId: null, project: null, state: null });
  });

  it('[ac:ac-wiadomosc-zlecenia-renderuje-sie-belk] the bar shows kind, project and state; a click unfolds the full text', () => {
    renderNode(createElement(RunUpdateBar, { text: TEXT }));
    const bar = host.querySelector('[data-run-update-bar]');
    expect(bar?.textContent).toContain('Run update');
    expect(bar?.textContent).toContain('local workflow run · in code · waiting');
    expect(host.querySelector('[data-run-update-body]')).toBeNull();
    expandAll();
    expect(host.querySelector('[data-run-update-body]')?.textContent).toBe(TEXT);
  });
});
