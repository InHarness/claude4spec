// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatMessage } from '../../shared/entities.js';

/**
 * M46 `tqbxcoye` — after F5 the caller rebuilds a delegation panel from the
 * call's `tool_result` (`project`, `threadId`, `turnMessageId`). A running
 * delegation joins the delegated thread's live stream, falling back to its
 * history on `404`; a finished one renders the history narrowed to its turn.
 */
const h = vi.hoisted(() => ({
  joins: [] as string[],
  /** What the nested live-join answers: true = the child's turn is still live. */
  live: false,
  fetches: [] as string[],
  restored: [] as unknown[][],
}));

vi.mock('@inharness-ai/agent-chat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@inharness-ai/agent-chat')>()),
  useMessageReducer: () => ({
    state: { messages: [] },
    handleWireEvent: () => {},
    restoreMessages: (...args: unknown[]) => {
      h.restored.push(args);
    },
    clear: () => {},
  }),
  useEventStream: () => ({
    joinStream: async (threadId: string) => {
      h.joins.push(threadId);
      return h.live;
    },
    disconnect: () => {},
  }),
}));

vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  apiFetch: async (url: string) => {
    h.fetches.push(url);
    return new Response(
      JSON.stringify({
        data: {
          messages: [
            { id: 1, role: 'user', content: JSON.stringify({ text: 'go' }), toolName: null, toolId: null },
            { id: 2, role: 'assistant', content: JSON.stringify({ text: 'child answer' }), toolName: null, toolId: null },
            { id: 3, role: 'user', content: JSON.stringify({ text: 'next turn' }), toolName: null, toolId: null },
            { id: 4, role: 'assistant', content: JSON.stringify({ text: 'later answer' }), toolName: null, toolId: null },
          ],
          subagentTasks: [],
          lastSessionId: 'child-session',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  },
}));

import { TransagentPanel } from './TransagentPanel.js';
import { reconstructTransagents, TRANSAGENT_TOOL_NAME } from './useChat.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.joins.length = 0;
  h.fetches.length = 0;
  h.restored.length = 0;
  h.live = false;
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
});

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const toolUse = (toolId: string): ChatMessage =>
  ({
    role: 'tool_use',
    toolName: TRANSAGENT_TOOL_NAME,
    toolId,
    content: JSON.stringify({ input: { contextType: 'chat', message: 'go' } }),
  }) as unknown as ChatMessage;
const toolResult = (toolId: string, threadId: string, turnMessageId: number): ChatMessage =>
  ({
    role: 'tool_result',
    toolId,
    content: JSON.stringify({ summary: JSON.stringify({ project: null, threadId, turnMessageId, summary: 's' }), isError: false }),
  }) as unknown as ChatMessage;

describe('F5 — the parent restores the banka panel (M46)', () => {
  it('[ac:ac-po-reloadzie-f5-rodzic-odtwarza-panel] [ac:ac-f5-na-watku-wolajacym-po-turze-zlecon] a running delegation re-joins the delegated thread\'s live stream; a finished one renders the history narrowed to its turn', async () => {
    const rows = [toolUse('tu_1'), toolResult('tu_1', 'child-row', 1)];
    const [entry] = reconstructTransagents(rows, []);
    expect(entry).toMatchObject({ toolUseId: 'tu_1', childThreadId: 'child-row', turnMessageId: 1, project: null });

    // Running: the nested live-join succeeds and the persisted rows are not read.
    h.live = true;
    act(() => root.render(createElement(TransagentPanel, { entry: { ...entry!, status: 'running' }, model: 'opus-5.5' as never })));
    await flush();
    expect(h.joins).toEqual(['child-row']);
    expect(h.fetches).toEqual([]);
    expect(h.restored).toEqual([]);
    act(() => root.unmount());

    // Running, but the turn is gone (`404`): back to the history of that turn.
    root = createRoot(host);
    h.live = false;
    act(() => root.render(createElement(TransagentPanel, { entry: { ...entry!, status: 'running' }, model: 'opus-5.5' as never })));
    await flush();
    expect(h.joins).toEqual(['child-row', 'child-row']);
    expect(h.fetches).toEqual(['/api/threads/child-row']);
    act(() => root.unmount());

    // Finished: no join — a later continuation may be live in the same thread.
    root = createRoot(host);
    h.restored.length = 0;
    act(() => root.render(createElement(TransagentPanel, { entry: entry!, model: 'opus-5.5' as never })));
    await flush();
    expect(h.joins).toEqual(['child-row', 'child-row']);
    expect(h.restored).toHaveLength(1);
    const [restoredMessages, sessionId] = h.restored[0]!;
    expect(sessionId).toBe('child-session');
    expect(JSON.stringify(restoredMessages)).toContain('child answer');
    expect(JSON.stringify(restoredMessages)).not.toContain('later answer');
  });
});
