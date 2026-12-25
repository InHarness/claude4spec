import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../../shared/entities.js';
import type { UserInputRequest } from '@inharness-ai/agent-adapters';
import {
  questionClosedBy,
  reconstructTransagents,
  retirePendingQuestions,
  sliceDelegatedTurn,
  TRANSAGENT_TOOL_NAME,
} from './useChat.js';

/**
 * 2.1.193 (M46 `tqbxcoye`): after the turn, a delegation panel is anchored by
 * the call's `tool_result`, whose answer carries `project`, `threadId` and the
 * turn marker `turnMessageId`. Old delegations carry `threadId` only (current
 * project, whole thread); a result naming no thread stays a plain tool card.
 * The panel's `contextType` comes from the call's `input.contextType` alone,
 * `'default'` when absent — no column of the delegated thread is read.
 */
describe('reconstructTransagents (2.1.193)', () => {
  const toolUse = (toolId: string, contextType: string | null = 'chat'): ChatMessage =>
    ({
      role: 'tool_use',
      toolName: TRANSAGENT_TOOL_NAME,
      toolId,
      content: JSON.stringify({ input: contextType === null ? { message: 'go' } : { contextType, message: 'go' } }),
    }) as unknown as ChatMessage;
  const toolResult = (toolId: string, body: Record<string, unknown>, isError = false): ChatMessage =>
    ({
      role: 'tool_result',
      toolId,
      content: JSON.stringify({ summary: JSON.stringify(body), isError }),
    }) as unknown as ChatMessage;

  it('[ac:ac-panel-wywolania-kontynuacyjnego-rende] [ac:ac-f5-na-watku-wolajacym-po-turze-zlecon] [ac:ac-f5-na-watku-wolajacym-po-turze-zlecon-2] anchors each call, spawn and continuation, to the thread, project and turn marker of its own tool_result', () => {
    const rows = [
      toolUse('tu_spawn'),
      toolResult('tu_spawn', { project: 'other', threadId: 'thr', turnMessageId: 10, summary: 's' }),
      toolUse('tu_cont'),
      toolResult('tu_cont', { project: 'other', threadId: 'thr', turnMessageId: 25, summary: 's' }),
    ];

    expect(reconstructTransagents(rows)).toEqual([
      { toolUseId: 'tu_spawn', childThreadId: 'thr', contextType: 'chat', status: 'completed', project: 'other', turnMessageId: 10 },
      { toolUseId: 'tu_cont', childThreadId: 'thr', contextType: 'chat', status: 'completed', project: 'other', turnMessageId: 25 },
    ]);
  });

  it('an old delegation: threadId without project and marker — the current project, the whole thread', () => {
    const rows = [toolUse('tu_old'), toolResult('tu_old', { threadId: 'thr_old', summary: 's' })];

    expect(reconstructTransagents(rows)).toEqual([
      { toolUseId: 'tu_old', childThreadId: 'thr_old', contextType: 'chat', status: 'completed', project: null, turnMessageId: null },
    ]);
  });

  it('contextType comes from the call input.contextType and defaults to "default"', () => {
    const rows = [
      toolUse('tu_patch', 'patch'),
      toolResult('tu_patch', { project: 'p', threadId: 't1', turnMessageId: 1, summary: 's' }),
      toolUse('tu_none', null),
      toolResult('tu_none', { project: 'p', threadId: 't2', turnMessageId: 2, summary: 's' }),
      toolUse('tu_empty', ''),
      toolResult('tu_empty', { project: 'p', threadId: 't3', turnMessageId: 3, summary: 's' }),
    ];

    expect(reconstructTransagents(rows).map((e) => [e.toolUseId, e.contextType])).toEqual([
      ['tu_patch', 'patch'],
      ['tu_none', 'default'],
      ['tu_empty', 'default'],
    ]);
  });

  it('a failure after founding keeps its ids; a failure without ids stays a plain card', () => {
    const rows = [
      toolUse('tu_failed'),
      toolResult('tu_failed', { error: 'x', code: 'IDLE_TIMEOUT', project: 'p', threadId: 't', turnMessageId: 3 }, true),
      toolUse('tu_legacy_failed', 'patch'),
      toolResult('tu_legacy_failed', { error: 'x', code: 'X' }, true),
      toolUse('tu_refused'),
      toolResult('tu_refused', { error: 'x', code: 'VALIDATION' }, true),
      toolUse('tu_live'),
    ];

    expect(reconstructTransagents(rows)).toEqual([
      { toolUseId: 'tu_failed', childThreadId: 't', contextType: 'chat', status: 'error', project: 'p', turnMessageId: 3 },
    ]);
  });
});

describe('sliceDelegatedTurn', () => {
  const row = (id: number, role: string): ChatMessage => ({ id, role }) as unknown as ChatMessage;
  const rows = [row(1, 'user'), row(2, 'assistant'), row(5, 'user'), row(6, 'tool_use'), row(7, 'assistant'), row(9, 'user'), row(10, 'assistant')];

  it('[ac:ac-panel-wywolania-kontynuacyjnego-rende] keeps only the turn of the marker — from its first row to the next user row', () => {
    expect(sliceDelegatedTurn(rows, 5).map((r) => r.id)).toEqual([5, 6, 7]);
    expect(sliceDelegatedTurn(rows, 9).map((r) => r.id)).toEqual([9, 10]);
  });

  it('without a marker keeps the whole history', () => {
    expect(sliceDelegatedTurn(rows, null)).toHaveLength(rows.length);
  });

  it('known limitation: a message queued into the delegated thread mid-turn (its merged dispatch, a user row) ends the slice there', () => {
    // Turn of marker 5: its prompt, work, then the merged dispatch of a queued
    // message (row 8, still the same turn) and the work behind it.
    const withQueued = [row(5, 'user'), row(6, 'assistant'), row(8, 'user'), row(11, 'assistant'), row(12, 'user'), row(13, 'assistant')];
    expect(sliceDelegatedTurn(withQueued, 5).map((r) => r.id)).toEqual([5, 6]);
  });

  it('a marker past the last row yields nothing; a marker between rows starts at the next one', () => {
    expect(sliceDelegatedTurn(rows, 99)).toEqual([]);
    expect(sliceDelegatedTurn(rows, 4).map((r) => r.id)).toEqual([5, 6, 7]);
  });
});

/**
 * M53 `m05subag`: a question seen in two places (the caller's panel and the
 * delegated thread) is closed in the other one by the stream they both watch.
 */
describe('questionClosedBy / retirePendingQuestions', () => {
  const q = (requestId: string) => ({ requestId }) as unknown as UserInputRequest;

  it('done closes every question; a tool_result closes the question of its id; anything else closes nothing', () => {
    expect(questionClosedBy({ type: 'done' })).toBe('all');
    expect(questionClosedBy({ type: 'tool_result', toolUseId: 'q-1' })).toBe('q-1');
    expect(questionClosedBy({ type: 'tool_result' })).toBeNull();
    expect(questionClosedBy({ type: 'text_delta' })).toBeNull();
    expect(questionClosedBy({ type: 'user_input_request' })).toBeNull();
    // An MCP elicitation has no tool_result under its own id: the server's
    // `user_input_resolved` signal closes it in the place it was not answered from.
    expect(questionClosedBy({ type: 'user_input_resolved', requestId: 'e-1' })).toBe('e-1');
    expect(questionClosedBy({ type: 'user_input_resolved' })).toBeNull();
  });

  it('retires only the named question, all on `all`, and keeps the same array when nothing matches', () => {
    const pending = [q('q-1'), q('q-2')];
    expect(retirePendingQuestions(pending, 'q-1').map((r) => r.requestId)).toEqual(['q-2']);
    expect(retirePendingQuestions(pending, 'all')).toEqual([]);
    expect(retirePendingQuestions(pending, 'other')).toBe(pending);
    const empty: UserInputRequest[] = [];
    expect(retirePendingQuestions(empty, 'all')).toBe(empty);
  });
});
