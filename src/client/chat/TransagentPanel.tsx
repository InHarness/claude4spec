import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEventStream, useMessageReducer, batchToolBlocks } from '@inharness-ai/agent-chat';
import type { UserInputRequest, UserInputResponse } from '@inharness-ai/agent-adapters';
import { Braces, ChevronDown, ChevronRight, Cpu, ExternalLink } from 'lucide-react';
import type { ChatMessage as ChatMessageRow, ChatSubagentTask } from '../../shared/entities.js';
import { useChatStore, type ChatModel } from '../state/chat.js';
import { BlockRenderer } from './BlockRenderer.js';
import { ChatMarkdown } from './ChatMarkdown.js';
import { openModal } from '../ui/events.js';
import { parseToolResult } from './toolRenderers.js';
import {
  nextTurnStartedAt,
  questionClosedBy,
  retirePendingQuestions,
  rowsToChatMessages,
  sliceDelegatedTurn,
  USER_INPUT_RESOLVED_EVENT,
  USER_INPUT_TOOL_NAME,
  type TransagentEntry,
} from './useChat.js';
import { ElapsedClock } from './ElapsedClock.js';
import { UserInputRequestCard } from './UserInputRequestCard.js';
import { chatEndpointsFor, foreignThreadHref, isCurrentProject, postUserInput, projectFetch } from './projectRoutes.js';

/**
 * The delegation panel (M46 `tr4npanl`). Anchored by `transagent_started`
 * during the turn and by the call's `tool_result` after it, both carrying the
 * delegated thread's `project`, `threadId` and turn marker `turnMessageId`.
 *
 * 2.1.193: every route goes to the project the delegated thread lies in (M46
 * `gle09pfg`) — the nested live-join of `GET …/chat/stream/:threadId`, the
 * history, the answer to an agent question. A running delegation joins the
 * stream unconditionally; on `404` (and for a finished delegation directly) the
 * panel renders the thread's history narrowed to the turn of its marker, so a
 * panel never glues the turns of a continued thread together (M46 `xspzozfk`).
 * Agent questions of the delegated turn render here like in a conversation and
 * are answered through that project's route; the first answer, here or in the
 * delegated thread, closes them in both (M53 `m05subag`). Returns ONLY a
 * summary to the caller's model — this panel is for the human.
 *
 * Rendered by <BlockRenderer /> IN PLACE of the parent's `tool_use(runTransagent)`
 * card (the call is absorbed, like a Task call into <SubagentPanel />), and in
 * SubagentPanel's shell — same data source split, one visual family (M46).
 */
export function TransagentPanel({
  entry,
  model,
  invocation,
  result,
  turnOpen = true,
}: {
  entry: TransagentEntry;
  model: ChatModel;
  /** The `runTransagent` call input (`contextType`, `message`, `payload`, …). */
  invocation?: unknown;
  /** The call's tool_result — the summary handed back to the parent LLM. */
  result?: { content: string; isError: boolean } | null;
  /** Whether the parent turn is still open — see `transagentDisplayStatus`. */
  turnOpen?: boolean;
}) {
  const { toolUseId, childThreadId, contextType } = entry;
  const project = entry.project ?? null;
  const turnMessageId = entry.turnMessageId ?? null;
  const status = transagentDisplayStatus(entry.status, turnOpen, result);
  // A running delegation joins the live stream; a finished one reads its turn
  // from history (a later continuation may be live in the same thread). Read
  // at (re)join time only — the status flip of `transagent_completed` must not
  // tear the live stream down.
  const joinLiveRef = useRef(entry.status === 'running');
  joinLiveRef.current = entry.status === 'running';
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  // Open while the child works so the human watches it live; the user folds it.
  const [expanded, setExpanded] = useState(status === 'running');
  const [messageOpen, setMessageOpen] = useState(false);
  const { state, handleWireEvent, restoreMessages, clear } = useMessageReducer('claude-code', model);

  /**
   * 0.2.114: the child's turn clock — `turnStartedAt` of the child's
   * `replay.turnStart`, carried by the replayed `turn_start` of this same nested
   * live-join (no new endpoint, no polling). The child's `done` clears it.
   */
  const [childTurnStartedAt, setChildTurnStartedAt] = useState<number | null>(null);
  /** Live agent questions of the delegated turn (the library's reducer has none). */
  const [questions, setQuestions] = useState<UserInputRequest[]>([]);
  const shownQuestionIdsRef = useRef<Set<string>>(new Set());
  const onEvent = useCallback((event: Parameters<typeof handleWireEvent>[0]) => {
    setChildTurnStartedAt((prev) => nextTurnStartedAt(prev, event));
    const closed = questionClosedBy(event as { type: string; toolUseId?: unknown; requestId?: unknown });
    if (closed !== null) setQuestions((prev) => retirePendingQuestions(prev, closed));
    // A signal only (an answer or cancel given anywhere): nothing to render.
    if ((event as { type: string }).type === USER_INPUT_RESOLVED_EVENT) return;
    const ext = event as { type: string; request?: UserInputRequest; resolved?: boolean; response?: UserInputResponse | null };
    if (ext.type === 'user_input_request' && ext.request) {
      const request = ext.request;
      if (ext.resolved) {
        // Answered already (a replay after a rejoin): history, not a prompt —
        // the same read-only card `rowsToChatMessages` builds from the rows.
        setQuestions((prev) => prev.filter((r) => r.requestId !== request.requestId));
        if (shownQuestionIdsRef.current.has(request.requestId)) return;
        shownQuestionIdsRef.current.add(request.requestId);
        handleWireEvent({
          type: 'tool_use',
          toolUseId: `uir-${request.requestId}`,
          toolName: USER_INPUT_TOOL_NAME,
          input: request,
          isSubagent: false,
        });
        if (ext.response) {
          handleWireEvent({
            type: 'tool_result',
            toolUseId: `uir-${request.requestId}`,
            summary: JSON.stringify(ext.response),
            isSubagent: false,
          });
        }
        return;
      }
      setQuestions((prev) => (prev.some((r) => r.requestId === request.requestId) ? prev : [...prev, request]));
      return;
    }
    handleWireEvent(event);
  }, [handleWireEvent]);
  const noop = useCallback(() => {}, []);

  const { joinStream, disconnect } = useEventStream({
    serverUrl: '',
    endpoints: chatEndpointsFor(project),
    onEvent,
    onError: noop,
    onConnected: noop,
  });

  useEffect(() => {
    let cancelled = false;
    clear();
    setChildTurnStartedAt(null);
    setQuestions([]);
    shownQuestionIdsRef.current = new Set();
    (async () => {
      // A running delegation joins its live stream unconditionally (M53
      // `oo8qeekf`); `false` = the turn is no longer live (`404`).
      if (joinLiveRef.current) {
        const joined = await joinStream(childThreadId).catch(() => false);
        if (cancelled || joined) return;
      }
      // Not live → the delegated thread's history, narrowed to this turn.
      try {
        const res = await projectFetch(project, `/threads/${encodeURIComponent(childThreadId)}`);
        if (!res.ok || cancelled) return;
        const payload = (await res.json()) as {
          data: { messages: ChatMessageRow[]; subagentTasks?: ChatSubagentTask[]; lastSessionId?: string | null };
        };
        const t = payload.data;
        restoreMessages(
          rowsToChatMessages(sliceDelegatedTurn(t.messages, turnMessageId), t.subagentTasks ?? []),
          t.lastSessionId ?? undefined,
          'claude-code',
          model,
          [],
        );
      } catch {
        /* best-effort — leave the panel empty */
      }
    })();
    return () => {
      cancelled = true;
      disconnect();
    };
    // Re-join only when the anchor changes. `status` flips via the caller's
    // transagent_completed but the live stream already finalizes itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childThreadId, project, turnMessageId]);

  const submitQuestion = useCallback(
    async (requestId: string, response: UserInputResponse) => {
      // M46 `l9e7uepe`: the answer route of the project the delegated thread lies in.
      const outcome = await postUserInput((init) => projectFetch(project, '/chat/user-input', init), {
        requestId,
        response,
        threadId: childThreadId,
      });
      if (outcome !== 'failed') setQuestions((prev) => prev.filter((r) => r.requestId !== requestId));
    },
    [project, childThreadId],
  );
  const localThread = isCurrentProject(project);

  const displayMessages = useMemo(
    () => state.messages.map((msg) => ({ ...msg, blocks: batchToolBlocks(msg.blocks) })),
    [state.messages],
  );

  const running = status === 'running';
  const dotColor =
    status === 'failed' ? 'var(--c-red, #c45a3b)' : 'var(--c-green, #4a9860)';
  const input = (invocation ?? null) as { message?: unknown; payload?: unknown } | null;
  const message = typeof input?.message === 'string' ? input.message : undefined;
  const payload = input?.payload && typeof input.payload === 'object' ? input.payload : undefined;
  // Same unwrapping as SubagentPanel: the adapter JSON-wraps tool_result content;
  // `entry.summary` (from `transagent_completed`) covers a result not yet paired.
  // runTransagent answers with a `{ threadId, summary }` envelope — show the summary.
  const parsed = result ? parseToolResult(result.content) : entry.summary ?? null;
  const envelopeSummary = (parsed as { summary?: unknown } | null)?.summary;
  const rawAnswer =
    parsed && typeof parsed === 'object' && typeof envelopeSummary === 'string' ? envelopeSummary : parsed;
  const answerText =
    typeof rawAnswer === 'string'
      ? rawAnswer
      : rawAnswer != null
        ? JSON.stringify(rawAnswer, null, 2)
        : null;
  const answerIsText = typeof rawAnswer === 'string';

  return (
    <div
      className="mb-3 rounded-lg overflow-hidden"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)' }}
      data-transagent-panel={toolUseId}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-[12px] text-left"
        style={{ background: 'var(--c-panel)' }}
        title={expanded ? 'Collapse transagent' : 'Expand transagent'}
      >
        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <Cpu size={12} style={{ color: 'var(--c-accent)' }} />
        <span
          className="font-mono text-[11px] uppercase tracking-wider whitespace-nowrap"
          style={{ color: 'var(--c-subtle)' }}
        >
          transagent · {contextType}
        </span>
        {message && (
          <span
            className="truncate text-[12px]"
            style={{ color: 'var(--c-ink)', fontWeight: 500, minWidth: 0 }}
            title={message}
          >
            {message}
          </span>
        )}
        <span className="flex-1" />
        {running && childTurnStartedAt != null && (
          <ElapsedClock startMs={childTurnStartedAt} className="font-mono text-[10.5px]" />
        )}
        {running ? (
          <span className="dot-pulse" title="running">
            <span></span>
            <span></span>
            <span></span>
          </span>
        ) : status === 'abandoned' ? (
          <span
            className="font-mono text-[10.5px] whitespace-nowrap"
            style={{ color: 'var(--c-subtle)' }}
            data-status="abandoned"
            title="The turn ended before this transagent completed"
          >
            interrupted
          </span>
        ) : (
          <span
            className="rounded-full"
            style={{ width: 7, height: 7, background: dotColor }}
            title={status}
            data-status={status}
          />
        )}
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            // M46 `l9e7uepe`: in this project in the overlay, in another one in
            // a new tab under that project's prefix.
            if (localThread) setChatThreadId(childThreadId);
            else window.open(foreignThreadHref(project as string, childThreadId), '_blank', 'noopener,noreferrer');
          }}
          data-transagent-open-thread={childThreadId}
          aria-label="Open delegated thread"
          title={localThread ? 'Open delegated thread' : `Open delegated thread in ${project}`}
          className="tool-json-btn inline-flex items-center justify-center rounded"
          style={{ width: 22, height: 22, color: 'var(--c-subtle)' }}
        >
          <ExternalLink size={12} />
        </span>
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            void openModal('tool-json-view', {
              title: `transagent · ${contextType}`,
              items: [
                {
                  toolName: 'runTransagent',
                  input: invocation ?? { contextType },
                  result: parsed,
                  isError: result?.isError ?? status === 'failed',
                },
              ],
            });
          }}
          aria-label="Show raw JSON"
          title="Show raw JSON"
          className="tool-json-btn inline-flex items-center justify-center rounded"
          style={{ width: 22, height: 22, color: 'var(--c-subtle)' }}
        >
          <Braces size={12} />
        </span>
      </button>

      {/* M53 `m05subag`: the delegated turn's agent questions, live — shown
          whether the panel is folded or not, since the turn waits on them. */}
      {questions.length > 0 && (
        <div className="px-3 pt-2" data-transagent-questions={childThreadId}>
          {questions.map((q) => (
            <UserInputRequestCard key={q.requestId} request={q} onSubmit={submitQuestion} />
          ))}
        </div>
      )}

      {!expanded && answerText && (
        <div className="px-3 py-2 text-[12.5px] line-clamp-3" style={{ color: 'var(--c-muted)' }}>
          {answerText}
        </div>
      )}

      {expanded && (
        <div className="px-3 py-2.5">
          {(message || payload) && (
            <div className="mb-2">
              <button
                type="button"
                onClick={() => setMessageOpen((v) => !v)}
                className="flex items-center gap-1.5 text-[10.5px] uppercase tracking-wider font-mono"
                style={{ color: 'var(--c-subtle)' }}
              >
                {messageOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                Message
              </button>
              {messageOpen && (
                <pre
                  className="font-mono text-[11.5px] scroll-thin mt-1"
                  style={{
                    background: 'var(--c-panel)',
                    color: 'var(--c-ink)',
                    padding: '6px 8px',
                    borderRadius: 4,
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: 220,
                    overflow: 'auto',
                  }}
                >
                  {message}
                  {payload ? `${message ? '\n\n' : ''}payload: ${JSON.stringify(payload, null, 2)}` : ''}
                </pre>
              )}
            </div>
          )}
          {displayMessages.length === 0 && (
            <div className="text-[11.5px] italic" style={{ color: 'var(--c-subtle)' }}>
              {running ? 'Child agent is working…' : 'No activity recorded.'}
            </div>
          )}
          {displayMessages.map((msg) => (
            <div key={msg.id}>
              {msg.blocks.map((block, i) => (
                <BlockRenderer key={i} block={block} siblings={msg.blocks} side={msg.role} />
              ))}
            </div>
          ))}
          {answerText && (
            <div className="mt-2">
              <div
                className="text-[10.5px] uppercase tracking-wider font-mono mb-1"
                style={{ color: 'var(--c-subtle)' }}
              >
                Summary
              </div>
              <div
                className="rounded-md px-2.5 py-2 text-[12.5px] scroll-thin"
                style={{
                  background: 'var(--c-panel)',
                  border: '1px solid var(--c-hair)',
                  color: 'var(--c-ink)',
                  maxHeight: 360,
                  overflowY: 'auto',
                }}
              >
                {answerIsText ? (
                  <ChatMarkdown text={answerText} />
                ) : (
                  <pre
                    className="font-mono text-[11.5px]"
                    style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {answerText}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export type TransagentDisplayStatus = 'running' | 'completed' | 'failed' | 'abandoned';

/**
 * What the panel shows. The paired tool_result is final — it wins over an entry
 * that missed its `transagent_completed`. With neither, a child still `running`
 * once the parent turn closed (abort, dead stream) reads as interrupted, the
 * same rule `subagentDisplayStatus` applies to a Task delegation.
 */
export function transagentDisplayStatus(
  raw: TransagentEntry['status'],
  turnOpen: boolean,
  result?: { isError: boolean } | null,
): TransagentDisplayStatus {
  if (result) return result.isError ? 'failed' : 'completed';
  if (raw === 'running') return turnOpen ? 'running' : 'abandoned';
  return raw === 'error' ? 'failed' : 'completed';
}
