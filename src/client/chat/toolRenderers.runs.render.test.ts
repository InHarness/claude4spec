// @vitest-environment happy-dom
/**
 * M53 `gen9181n` (2.1.127) — the tool cards of the Remote Run tools in chat:
 * `run_remote` shows the short runId and the host label (with "not confirmed"
 * and the warnings count when the answer carries them), `get_run` shows the
 * Run's state, outcome and reason, and both link "View run" to the Remote
 * Run's page in a new browser tab. Blocks go through `batchToolBlocks` exactly
 * as `<ChatOverlay />` hands them to `<BlockRenderer />`.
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
import { shortRunId, workspaceRunHref } from '../lib/workspace-shadows.js';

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

function renderMessage(blocks: UIContentBlock[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  const shown = batchToolBlocks(blocks);
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          'div',
          null,
          shown.map((block, i) =>
            createElement(BlockRenderer, { key: i, block, siblings: shown, side: 'assistant', model: 'opus-5.5' }),
          ),
        ) as ReactNode,
      ),
    ),
  );
}

const RUN_REMOTE = 'mcp__run-tools__run_remote';
const GET_RUN = 'mcp__run-tools__get_run';
const RUN_ID = '01jrun00000000000000abcd1234';

const use = (id: string, toolName: string, input: unknown = {}): UIContentBlock => ({
  type: 'toolUse',
  toolUseId: id,
  toolName,
  input,
  collapsed: true,
});
/** The adapter's wire summary: the MCP content array around our JSON payload. */
const result = (id: string, payload: unknown): UIContentBlock => ({
  type: 'toolResult',
  toolUseId: id,
  content: JSON.stringify([{ type: 'text', text: JSON.stringify(payload) }]),
  isError: false,
  collapsed: true,
});

/** Opens every collapsed card so its body renders. */
function expandAll() {
  for (const b of [...host.querySelectorAll('button')].filter((x) => x.getAttribute('aria-expanded') === 'false')) {
    act(() => (b as HTMLElement).click());
  }
}

const viewRunLink = () => host.querySelector<HTMLAnchorElement>('a[data-testid="view-run-link"]');

describe('run-tools cards', () => {
  it('[ac:ac-karta-wywolania-run-remote-w-czacie-p] the run_remote card shows the short runId and the host label', () => {
    expect(getRenderer(RUN_REMOTE)).not.toBeNull();
    renderMessage([
      use('r1', RUN_REMOTE, { workflow: 'plan-execution' }),
      result('r1', { runId: RUN_ID, host: { id: 'h1', name: 'mac-mini' } }),
    ]);
    expandAll();
    const text = host.textContent ?? '';
    expect(text).toContain(shortRunId(RUN_ID));
    expect(text).toContain('mac-mini');
    expect(text).not.toContain('not confirmed');
    // Without a name the host id labels it.
    expect(getRenderer(RUN_REMOTE)!.summary({}, { runId: RUN_ID, host: { id: 'h1', name: null } })).toBe(
      `Run ${shortRunId(RUN_ID)} on h1`,
    );
    // The warnings count rides along when the answer carries warnings.
    expect(
      getRenderer(RUN_REMOTE)!.summary({}, { runId: RUN_ID, host: { id: 'h1', name: 'mac-mini' }, warnings: ['a', 'b'] }),
    ).toBe(`Run ${shortRunId(RUN_ID)} on mac-mini · 2 warnings`);
  });

  it('[ac:ac-karta-wywolania-run-remote-z-niepotwi] the run_remote card of an unconfirmed order carries the "not confirmed" annotation', () => {
    renderMessage([
      use('r1', RUN_REMOTE, {}),
      result('r1', { runId: RUN_ID, host: { id: 'h1', name: 'mac-mini' }, unconfirmed: true }),
    ]);
    expandAll();
    const text = host.textContent ?? '';
    expect(text).toContain(shortRunId(RUN_ID));
    expect(text).toContain('not confirmed');
  });

  it('[ac:ac-karta-wywolania-get-run-w-czacie-poka] the get_run card shows the Remote Run\'s state, outcome and reason', () => {
    expect(getRenderer(GET_RUN)).not.toBeNull();
    renderMessage([
      use('g1', GET_RUN, { runId: RUN_ID }),
      result('g1', { runId: RUN_ID, state: 'finished', outcome: 'failed', reason: 'check failed' }),
    ]);
    expandAll();
    const text = host.textContent ?? '';
    expect(text).toContain('finished');
    expect(text).toContain('failed');
    expect(text).toContain('check failed');
    const link = viewRunLink();
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe(workspaceRunHref(RUN_ID));
    expect(link!.getAttribute('target')).toBe('_blank');
  });

  it('[ac:ac-link-view-run-karty-wywolania-run-rem] the "View run" link of the run_remote card opens the Remote Run\'s page in a new browser tab', () => {
    renderMessage([use('r1', RUN_REMOTE, {}), result('r1', { runId: RUN_ID, host: { id: 'h1', name: 'mac-mini' } })]);
    expandAll();
    const link = viewRunLink();
    expect(link).not.toBeNull();
    expect(link!.textContent).toBe('View run');
    // The FULL runId goes into the address; the short one is only a label.
    expect(link!.getAttribute('href')).toBe(workspaceRunHref(RUN_ID));
    expect(link!.getAttribute('target')).toBe('_blank');
    expect(link!.getAttribute('rel')).toBe('noopener');
  });
});
