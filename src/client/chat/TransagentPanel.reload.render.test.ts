// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatMessage, TransagentChildRef } from '../../shared/entities.js';

/**
 * M05 / M46 — after F5 the parent rebuilds a banka panel: `childThreadId` is
 * resolved from the parent's `tool_use(runTransagent)` row through the column
 * pair (`parent_thread_id` + `spawned_by_tool_use_id`, served as the detail's
 * `childThreads`). The panel then retries the nested live-join while the child
 * is still active, or renders from the child thread's rows once it finished.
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
const toolResult = (toolId: string, threadId: string): ChatMessage =>
  ({
    role: 'tool_result',
    toolId,
    content: JSON.stringify({ summary: JSON.stringify({ threadId, summary: 's' }), isError: false }),
  }) as unknown as ChatMessage;

describe('F5 — the parent restores the banka panel (M46)', () => {
  it('[ac:ac-po-reloadzie-f5-rodzic-odtwarza-panel] after a reload the parent resolves childThreadId from the tool_use(runTransagent) row through parent_thread_id + spawned_by_tool_use_id, re-joins the nested live stream while the child is active, and renders from the child thread rows once it finished', async () => {
    // The persisted parent rows and the detail's `childThreads` (the column pair).
    const rows = [toolUse('tu_1'), toolResult('tu_1', 'stale-id-from-result')];
    const children: TransagentChildRef[] = [{ id: 'child-row', spawnedByToolUseId: 'tu_1', contextType: 'chat' }];
    const [entry] = reconstructTransagents(rows, children);
    // The column pair decides, not the tool_result's own threadId.
    expect(entry).toEqual({ toolUseId: 'tu_1', childThreadId: 'child-row', contextType: 'chat', status: 'completed' });

    // Child still active: the panel's nested live-join on GET /api/chat/stream/:childThreadId succeeds,
    // and the persisted rows are not read.
    h.live = true;
    act(() => root.render(createElement(TransagentPanel, { entry: { ...entry!, status: 'running' }, model: 'opus-5.5' as never })));
    await flush();
    expect(h.joins).toEqual(['child-row']);
    expect(h.fetches).toEqual([]);
    expect(h.restored).toEqual([]);
    act(() => root.unmount());

    // Child finished: the live-join is still tried first, answers "not live", and the panel
    // renders from the child thread's own rows.
    root = createRoot(host);
    h.live = false;
    act(() => root.render(createElement(TransagentPanel, { entry: entry!, model: 'opus-5.5' as never })));
    await flush();
    expect(h.joins).toEqual(['child-row', 'child-row']);
    expect(h.fetches).toEqual(['/api/threads/child-row']);
    expect(h.restored).toHaveLength(1);
    const [restoredMessages, sessionId] = h.restored[0]!;
    expect(sessionId).toBe('child-session');
    expect(JSON.stringify(restoredMessages)).toContain('child answer');
  });
});
