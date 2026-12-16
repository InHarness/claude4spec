// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { UserInputRequest } from '@inharness-ai/agent-adapters';

/**
 * M46 `vvdn9h5f`, `l9e7uepe`; M53 `m05subag` — the agent questions of a
 * delegated turn in the caller's delegation panel: a live card from the nested
 * live-join of the delegated thread (in the project it lies in), a read-only
 * card for a question answered already (a replay with `resolved`), the answer
 * through the answer route of that project with the DELEGATED thread's id, and
 * the card closed by the stream when the question was answered elsewhere.
 */
const h = vi.hoisted(() => ({
  onEvent: null as ((event: Record<string, unknown>) => void) | null,
  wire: [] as Array<Record<string, unknown>>,
  posts: [] as Array<{ url: string; body: unknown }>,
  answerStatus: 200,
  warnings: [] as string[],
  errors: [] as string[],
}));

vi.mock('@inharness-ai/agent-chat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@inharness-ai/agent-chat')>()),
  useMessageReducer: () => ({
    state: { messages: [] },
    handleWireEvent: (event: Record<string, unknown>) => {
      h.wire.push(event);
    },
    restoreMessages: () => {},
    clear: () => {},
  }),
  useEventStream: (opts: { onEvent: (event: Record<string, unknown>) => void }) => {
    h.onEvent = opts.onEvent;
    return { joinStream: async () => true, disconnect: () => {} };
  },
}));

vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  PROJECT_ID: 'here',
  API_BASE: '/api/projects/here',
  apiFetch: async () => new Response('{}', { status: 200 }),
}));

vi.mock('../ui/events.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui/events.js')>()),
  toast: {
    success: () => {},
    info: () => {},
    warning: (m: string) => h.warnings.push(m),
    error: (m: string) => h.errors.push(m),
  },
}));

import { TransagentPanel } from './TransagentPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const QUESTION = {
  requestId: 'q-1',
  source: 'model-tool',
  origin: 'AskUserQuestion',
  questions: [{ question: 'Which module first?', header: 'Module', options: [{ label: 'M05' }] }],
} as unknown as UserInputRequest;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.onEvent = null;
  h.wire = [];
  h.posts = [];
  h.answerStatus = 200;
  h.warnings = [];
  h.errors = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    h.posts.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(h.answerStatus === 200 ? { data: { ok: true } } : { error: { code: 'NOT_FOUND' } }), {
      status: h.answerStatus,
      headers: { 'content-type': 'application/json' },
    });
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
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const entry = {
  toolUseId: 'tu_1',
  childThreadId: 'delegated-thread',
  contextType: 'chat',
  status: 'running' as const,
  project: 'other',
  turnMessageId: 7,
};

async function renderPanel() {
  act(() => root.render(createElement(TransagentPanel, { entry, model: 'opus-5.5' as never })));
  await flush();
  expect(h.onEvent).not.toBeNull();
}

const emit = async (event: Record<string, unknown>) => {
  await act(async () => {
    h.onEvent!(event);
  });
};

const cards = () => host.querySelectorAll('[data-transagent-questions] button');
const button = (label: string) =>
  [...host.querySelectorAll('[data-transagent-questions] button')].find((b) => b.textContent?.includes(label)) as
    | HTMLButtonElement
    | undefined;

describe('TransagentPanel — agent questions of the delegated turn (2.1.193)', () => {
  it('[ac:ac-pytanie-agenta-zgloszone-w-watku-zlec] [ac:ac-elicitation-zgloszone-przez-watek-dzi] a user_input_request on the delegated stream renders a live card in the panel', async () => {
    await renderPanel();
    await emit({ type: 'user_input_request', request: QUESTION });
    expect(host.querySelector('[data-transagent-questions="delegated-thread"]')).not.toBeNull();
    expect(host.textContent).toContain('Which module first?');
    // A live question is not handed to the reducer as history.
    expect(h.wire.some((e) => e.type === 'tool_use')).toBe(false);
  });

  it('[ac:ac-odpowiedz-udzielona-w-panelu-zlecenia] the answer goes to the answer route of the project the delegated thread lies in, with the delegated thread\'s id, and closes the card', async () => {
    await renderPanel();
    await emit({ type: 'user_input_request', request: QUESTION });
    await act(async () => {
      button('Decline')!.click();
    });
    await flush();
    expect(h.posts).toEqual([
      {
        url: '/api/projects/other/chat/user-input',
        body: { requestId: 'q-1', response: { action: 'decline' }, threadId: 'delegated-thread' },
      },
    ]);
    expect(cards()).toHaveLength(0);
  });

  it('an answer given in the delegated thread closes the card here: tool_result of the question\'s id, or done', async () => {
    await renderPanel();
    await emit({ type: 'user_input_request', request: QUESTION });
    expect(cards().length).toBeGreaterThan(0);
    await emit({ type: 'tool_result', toolUseId: 'q-1', summary: '{}', isSubagent: false });
    expect(cards()).toHaveLength(0);

    await emit({ type: 'user_input_request', request: { ...QUESTION, requestId: 'q-2' } });
    expect(cards().length).toBeGreaterThan(0);
    // A tool_result of another tool leaves it open.
    await emit({ type: 'tool_result', toolUseId: 'other-tool', summary: '{}', isSubagent: false });
    expect(cards().length).toBeGreaterThan(0);
    await emit({ type: 'done' });
    expect(cards()).toHaveLength(0);
  });

  it('a replayed question already answered (`resolved`) renders as a read-only history card, not a live one', async () => {
    await renderPanel();
    await emit({ type: 'user_input_request', request: QUESTION, resolved: true, response: { action: 'accept', answers: [['M05']] } });
    expect(cards()).toHaveLength(0);
    expect(h.wire.map((e) => [e.type, e.toolUseId])).toEqual([
      ['tool_use', 'uir-q-1'],
      ['tool_result', 'uir-q-1'],
    ]);
    // A second replay of the same question adds nothing.
    await emit({ type: 'user_input_request', request: QUESTION, resolved: true, response: null });
    expect(h.wire).toHaveLength(2);
  });

  it('a question answered elsewhere first (404) drops the card with a warning, not an error', async () => {
    await renderPanel();
    await emit({ type: 'user_input_request', request: QUESTION });
    h.answerStatus = 404;
    await act(async () => {
      button('Decline')!.click();
    });
    await flush();
    expect(cards()).toHaveLength(0);
    expect(h.warnings).toHaveLength(1);
    expect(h.errors).toHaveLength(0);
  });
});
