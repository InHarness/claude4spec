import type { ChatPlanPosture, ChatThreadMeta } from '../../shared/entities.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiFetch } from '../lib/api-core.js';
import { useMatches, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Send, Square, X, Plus, MessageSquare, ChevronDown, FileText, FileWarning, Cpu, Trash2, ClipboardList, Clock, Loader2, CornerUpLeft, ArrowLeft } from 'lucide-react';
import { batchToolBlocks } from '@inharness-ai/agent-chat';
import { CHAT_MIN_WIDTH, CONVERSATIONS_TAB, useChatStore, configToThinking, type ChatModel, type ChatThinking } from '../state/chat.js';
import {
  createDraftSaver,
  draftTarget,
  flushDraftsOnUnload,
  NO_THREAD_DRAFT_TARGET,
  readDraft,
  removeDraft,
  type DraftSaver,
} from './composerDrafts.js';
import { ResizeHandle } from '../components/ResizeHandle.js';
import { NARROW_OVERLAY_Z, useNarrowWindow } from '../hooks/useNarrowWindow.js';
import { TYPE_RAIL_WIDTH } from '../components/workspace/TypeRail.js';
import { useChat, holdEndingLabel } from './useChat.js';
import { useThreadListContext } from './ThreadListContext.js';
import { BlockRenderer, QueuedMessageBubble } from './BlockRenderer.js';
import { ToolResultReplayContext } from './ToolResultContent.js';
import { ChatEditorBridgeProvider } from './ChatEditorBridge.js';
import { AnnotationPanel } from './AnnotationPanel.js';
import { CurrentTodoList } from './CurrentTodoList.js';
import { UsageBadge } from './UsageBadge.js';
import { UserInputRequestCard } from './UserInputRequestCard.js';
import { ChatInputEditor, type ChatInputEditorHandle } from './ChatInputEditor.js';
import { SystemPromptView } from './SystemPromptView.js';
import { confirmDestructive } from '../ui/events.js';
import { CHAT_PREFILL_EVENT, type ChatPrefillDetail } from './chatPrefill.js';
import { usePlan } from '../hooks/usePlan.js';
import { useConfig } from '../hooks/useConfig.js';
import { contextLinkBlocksTurns, contextLinkLabel, contextLinkOf, rowOfThread } from './contextLinkBar.js';
import { useBrief } from '../hooks/useBriefs.js';
import { usePatch } from '../hooks/usePatches.js';
import { encodeBriefPath } from '../lib/briefs-api.js';
import { encodePatchPath } from '../lib/patches-api.js';
import { StreamingBubble, streamingBubbleVisible } from './StreamingBubble.js';
import { chatConfigApi, type ChatModelInfo, type SessionResumeConstraint } from '../lib/api.js';
import { chatListTabContributions, chatTabItemScreen, threadKindContribution } from './threadKindContributions.js';
import { ThreadStatusIcon, shellThreadRowStatus } from './ThreadStatusIcon.js';
import {
  groupThreadList,
  type ThreadArtifact,
  type ThreadArtifactKind,
  type ThreadListGroup,
  type ThreadListRowEntry,
} from './threadListGroups.js';
import { formatRelative } from '../lib/server-time.js';
import { THREAD_CHANGED_EVENT, type ThreadChangedDetail } from './useThreadList.js';
import { DelegatedByLabel } from './DelegatedBy.js';
import { threadFromLocation } from './projectRoutes.js';
import { registerChatPanel } from './threadEntry.js';
import { RunUpdateBar } from './RunUpdateBar.js';
import { releaseKeyboardAfterSend } from '../lib/touch-keyboard.js';
import { Skeleton } from '../ui/Skeleton.js';

/**
 * Jak długo prefill „w locie" ma pierwszeństwo nad restore draftu. Obie ścieżki
 * odpalają się po 50 ms, więc okno musi je z zapasem pokryć — a jednocześnie być
 * na tyle krótkie, by prefill BEZ zmiany wątku nie wstrzyknął się w kolejny
 * switch wątku wykonany chwilę później przez użytkownika.
 */
const PREFILL_HANDOFF_MS = 1000;

/**
 * M53: how many messages of the thread the list renders at once, and how many
 * more each scroll to its top reveals. ASSUMPTION:dev-0005 — the thread read
 * stays whole (the live-join cut and the per-user metadata need every row), so
 * "loading older messages" is a render window over it: a thread with a very
 * long history mounts its newest messages only, and the older ones are added
 * as the user scrolls up.
 */
export const HISTORY_WINDOW = 60;
/** Scroll offset from the top (px) at which the next older window is revealed. */
const REVEAL_OLDER_AT_PX = 40;

/**
 * Display label for an alias (`haiku-4.5` → "Haiku 4.5"). Cosmetic only — nothing about
 * the model's class, context or order is read from the name (0.2.108: that all comes
 * from `GET /api/chat/config`), so a new alias needs no table entry here.
 */
function modelDisplayLabel(alias: string): string {
  const [family = alias, ...rest] = alias.split('-');
  return [family.charAt(0).toUpperCase() + family.slice(1), ...rest].join(' ');
}

function formatContextWindow(tokens: number): string {
  return tokens >= 1_000_000 ? `${tokens / 1_000_000}M` : `${Math.round(tokens / 1000)}k`;
}

/**
 * M53 (`z6vql548`): where reading of an unread thread starts — the element of the
 * last agent text block of the last turn (the turn opens with the last user
 * message of the rendered list), else the start of that turn. `null` when the
 * list has no element for it.
 */
function lastTurnReadingStart(
  list: HTMLElement,
  messages: ReadonlyArray<{ id: string; role: string; blocks: ReadonlyArray<{ type: string }> }>,
): HTMLElement | null {
  if (messages.length === 0) return null;
  let turnStart = messages.length - 1;
  while (turnStart > 0 && messages[turnStart]!.role !== 'user') turnStart--;
  const messageEl = (id: string) =>
    Array.from(list.querySelectorAll<HTMLElement>('[data-chat-message-id]')).find((e) => e.dataset.chatMessageId === id) ?? null;
  for (let m = messages.length - 1; m >= turnStart; m--) {
    const msg = messages[m]!;
    if (msg.role !== 'assistant') continue;
    for (let b = msg.blocks.length - 1; b >= 0; b--) {
      if (msg.blocks[b]!.type !== 'text') continue;
      const block = Array.from(messageEl(msg.id)?.children ?? []).find(
        (e): e is HTMLElement => e instanceof HTMLElement && e.dataset.chatBlock === String(b),
      );
      if (block) return block;
    }
  }
  return messageEl(messages[turnStart]!.id);
}

export function ChatOverlay() {
  const narrow = useNarrowWindow();
  const chatOpen = useChatStore((s) => s.chatOpen);
  const chatWidth = useChatStore((s) => s.chatWidth);
  const chatThreadId = useChatStore((s) => s.chatThreadId);
  const chatScreen = useChatStore((s) => s.chatScreen);
  const annotations = useChatStore((s) => s.annotations);
  const storeModel = useChatStore((s) => s.model);
  const storeThinking = useChatStore((s) => s.thinking);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const setChatWidth = useChatStore((s) => s.setChatWidth);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const openThreadList = useChatStore((s) => s.openThreadList);
  const setModel = useChatStore((s) => s.setModel);
  const setThinking = useChatStore((s) => s.setThinking);
  const clearAnnotations = useChatStore((s) => s.clearAnnotations);

  // M05 session-lock: which fields freeze once a thread has a session. Declared by the
  // adapter package, served via GET /api/chat/config (not hardcoded in the UI).
  // 0.2.108: the same payload carries the selectable models — list, order, default and
  // per-model metadata — so the UI holds no model knowledge of its own.
  const { data: chatConfig } = useQuery({ queryKey: ['chat-config'], queryFn: () => chatConfigApi.get() });
  const claudeCodeConfig = chatConfig?.architectures['claude-code'];
  const modelInfos = claudeCodeConfig?.models;
  // The selected alias: the global choice, else the server's default. For a
  // session-locked thread the restore effect below has put its turn-1 alias here.
  const model = storeModel ?? claudeCodeConfig?.default ?? null;
  const modelInfo = modelInfos?.find((m) => m.alias === model);
  // 2.1.108 (M53 `fpo8oq66`): the thinking level — the remembered choice, else the
  // server's `defaultEffort` (the client keeps no copy of the default); `null` only
  // while the config is loading, and then the turn goes without `effort`.
  const thinking: ChatThinking | null = storeThinking ?? chatConfig?.defaultEffort ?? null;

  const navigate = useNavigate();

  // M53 `wpls9upl`: the tab's frame has a chat panel while this overlay is
  // mounted, open or closed — the rule „Wejście do wątku” (`enterThread`) opens
  // a thread of this project here, in place.
  useEffect(() => registerChatPanel(), []);

  // M53 `wpls9upl` (M46 `l9e7uepe`): `?thread=<id>` is a one-time entry — on a
  // project route the chat panel opens on the screen of that thread (a closed
  // panel opens too) and the parameter leaves the address, so a reload keeps the
  // store's own choice. The thread goes to `chatThreadId` as on any opening: one
  // deleted or absent from the project's database answers 404 on the detail read
  // in `useChat`, and `onThreadMissing` below drops it back to the list, with no
  // message — the same end as a stale `chatThreadId`.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const fromLink = threadFromLocation(window.location.search);
    if (!fromLink) return;
    setChatThreadId(fromLink);
    setChatOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.delete('thread');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<ChatInputEditorHandle>(null);
  /** M50 `8aa780te` „Wysłanie”: the composer's field and the region focus stays in after a send on a touch screen. */
  const composerFieldRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const stickToBottomRef = useRef(true); // start: przyklejony do dołu
  // M53 (`z6vql548`): the thread entered from a list row with `hasUnread` and no
  // live turn — its view opens at the start of the last agent text block of the
  // last turn instead of at the newest messages. Set by the row click only, so
  // every other entry (read thread, live turn, F5, „Back to parent”) scrolls to
  // the newest messages; consumed once the thread's history has arrived.
  const unreadEntryRef = useRef<string | null>(null);
  /** The thread whose list the scroll logic last positioned (null = no thread list shown). */
  const scrollEntryRef = useRef<string | null>(null);
  /**
   * M53 (`z6vql548`): whether the current entry's history was `ready` at the last
   * run of the scroll effect. Its `false → true` edge is the moment the view is
   * placed — the first load as well as a successful Retry after an error.
   */
  const entryReadyRef = useRef(false);
  // Prefill w locie: ustawiany SYNCHRONICZNIE przez listener CHAT_PREFILL_EVENT,
  // konsumowany przez ten z timerow (prefill / draft-restore), ktory pierwszy
  // zastanie zamontowany edytor. Bez tego prefill wyslany razem ze zmiana watku
  // ginal: oba timery maja 50 ms, ale efekt draft-restore rejestruje sie PO
  // commicie Reacta, wiec jego `handle.clear()` wykonywal sie jako ostatni i
  // czyscil dopiero co wstawiony prompt.
  const pendingPrefillRef = useRef<{ prompt: string; at: number } | null>(null);

  const [hasInput, setHasInput] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [planMode, setPlanMode] = useState(false);
  const [systemPromptViewOpen, setSystemPromptViewOpen] = useState(false);
  const [systemPromptCache, setSystemPromptCache] = useState<Record<string, string | null>>({});
  const [systemPromptLoading, setSystemPromptLoading] = useState(false);

  // M53 `03dshmgx`: the composer's draft, per target (thread or the no-thread
  // state), in `c4s:m05:chat-drafts::<projectId>` — see `composerDrafts.ts`.
  // No in-memory copy of the stored map: every read/write goes to the latest
  // localStorage value, so tabs never overwrite each other's targets.
  const draftSaverRef = useRef<DraftSaver | null>(null);
  if (!draftSaverRef.current) draftSaverRef.current = createDraftSaver();
  const draftSaver = draftSaverRef.current;
  const chatThreadIdRef = useRef(chatThreadId);
  chatThreadIdRef.current = chatThreadId;
  /** Editor instances of the composer seen so far (bumped by `onReady`); 0 = no live handle yet. */
  const composerGenRef = useRef(0);
  /** The composer instance and target the composer was last restored for. */
  const restoredForRef = useRef<{ gen: number; target: string } | null>(null);
  /** The target the text now in the composer belongs to. */
  const composerTarget = () => restoredForRef.current?.target ?? draftTarget(chatThreadIdRef.current);

  const routerPage = useCurrentPage();
  // Dismiss key is composite (`rootId::path`) so detaching a page in one root does
  // not also detach a same-named page in another.
  const routerPageKey = routerPage ? `${routerPage.rootId}::${routerPage.path}` : null;
  const [dismissedPageKey, setDismissedPageKey] = useState<string | null>(null);
  const activePage = routerPageKey && routerPageKey !== dismissedPageKey ? routerPage : null;
  // Path string drives the chip + "Page attached" label; rootId rides along to send.
  const currentPage = activePage?.path ?? null;
  const currentPageRootId = activePage?.rootId ?? null;

  const onThreadCreated = useCallback(
    (id: string) => {
      setChatThreadId(id);
    },
    [setChatThreadId],
  );

  // M53 (`oo8qeekf`): a stale chatThreadId (detail read answers 404 — e.g. a reset
  // database under the same project scope) heals itself: the thread is dropped and
  // the overlay opens the thread list.
  const onThreadMissing = useCallback(() => {
    useChatStore.setState({ chatThreadId: null, chatScreen: 'list' });
  }, []);

  // M53 (D4): when the queue is cleared (Stop/abort/clear), restore the texts
  // into the composer. `@path.md` mentions re-parse via PageRefNode input rules.
  const handleQueueCleared = useCallback((texts: string[]) => {
    const handle = inputRef.current;
    if (!handle) return;
    const existing = handle.getMarkdown().trim();
    const restored = [...texts, existing].filter(Boolean).join('\n\n');
    handle.setMarkdown(restored);
    setHasInput(!handle.isEmpty());
    // M53 `03dshmgx` „Kolejka”: texts back from the queue go to the draft like typed text.
    draftSaver.schedule(composerTarget(), handle.getMarkdown());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const {
    messages,
    historyStatus,
    retryHistory,
    markThreadFresh,
    isStreaming,
    isResuming,
    sendMessage,
    abort,
    usage,
    contextSize,
    pendingUserInputs,
    submitUserInput,
    currentTodoItems,
    userPlanModes,
    userAnnotations,
    userOrigins,
    queuedMessages,
    queueMessage,
    cancelQueued,
    clearQueue,
    transagents,
    toolResultReplay,
    backgroundTasks,
    heldBackgroundTaskCount,
    holdEnding,
    isParked,
    turnStartedAt,
    subagentStartedAt,
    busyIndicator,
    openTurnMessageIds,
    activeThreadMeta,
  } = useChat({
    threadId: chatThreadId,
    onThreadCreated,
    onThreadMissing,
    model,
    thinking,
    planMode,
    onQueueCleared: handleQueueCleared,
  });

  // `isBusy` = aktywna tura w tym watku (lokalna lub server-side, do ktorej jestesmy podlaczeni
  // przez resume SSE). Steruje widocznoscia „streaming…" badge, Stop buttona i disabled inputu.
  const isBusy = isStreaming || isResuming;
  // M53 `4333l1ew`: the message list belongs to the thread being opened. The hook
  // keys its history state by thread and compares that id with `chatThreadId` in
  // render, so a thread whose own state is not recorded yet (the first render after
  // a switch, before the hook's effect cleared the previous thread) reads as
  // loading — no flash of the previous thread's messages nor of the empty state.
  const historyLoading = chatThreadId !== null && historyStatus === 'loading';
  // M53 `4333l1ew` „Stan błędu”: the history of this thread could not be read (a
  // network error or an error answer other than the detail's 404, which the hook
  // handles). Retry reads it again and the hook goes back to `loading` meanwhile.
  // The error ends only the loading: a send from the (active) composer shows its
  // message and the turn's stream, so the error state yields once this thread has
  // its own messages or a turn runs (`ac-stan-bledu-pobrania-historii-nie-blok`).
  // `staleList` / `listThreadId` are declared below; the condition is computed
  // after them.
  const historyFailed = chatThreadId !== null && historyStatus === 'error';
  // The thread the hook's messages belong to: it resets its transcript in an effect
  // on `threadId`, which runs before this one (the hook is called first), so until
  // this effect has run for the new `chatThreadId` the messages, the turn state and
  // the busy flags are still the previous thread's. A thread founded by the running
  // turn itself (null → id) keeps its transcript, so that switch is not stale.
  const [listThreadId, setListThreadId] = useState<string | null>(chatThreadId);
  useEffect(() => {
    setListThreadId(chatThreadId);
  }, [chatThreadId]);
  const staleList = listThreadId !== null && listThreadId !== chatThreadId;
  const historyError = historyFailed && !isBusy && (staleList || messages.length === 0);
  // M53 `4333l1ew` „Stan pusty”: only the new thread (no thread at all, or one just
  // founded by „New conversation” — marked fresh, so its status is `ready` at once)
  // or a thread whose fetched history is empty; never while a turn runs, so not
  // after the first send before the server founded the thread.
  const showEmptyState =
    (chatThreadId === null || historyStatus === 'ready') &&
    (staleList || (messages.length === 0 && !isBusy));

  const threadList = useThreadListContext();
  // Prefer the thread from the (paginated) list when it's loaded — it stays reactive to
  // renames — but fall back to the meta fetched by GET /api/threads/:id so the header and
  // model-lock controls work for active threads beyond page 1 (which aren't in the list).
  const activeThread =
    threadList.threads.find((t) => t.id === chatThreadId) ??
    (activeThreadMeta?.id === chatThreadId ? activeThreadMeta : null);
  // M53 (`9fg6yjcp`): the shell branches on the thread's KIND before it reaches for
  // the context-type registry row. `agent` gets the conversation composition; any
  // other kind (today `workflow`, a thread without turns) gets the header and the
  // panel body its module contributes — no message list, annotations, bars or
  // composer, so no turn is sent from it or interrupted in it. A thread not
  // resolved yet (list/meta loading) and the new-thread state compose as `agent`.
  const threadKind = activeThread?.kind ?? 'agent';
  const isAgentThread = threadKind === 'agent';
  const kindContribution = activeThread && !isAgentThread ? threadKindContribution(threadKind) : null;
  const KindPanelBody = kindContribution?.PanelBody ?? null;
  // M53 (`9fg6yjcp`): a child thread (non-empty `parentThreadId` — a banka or a
  // workflow sub-thread) opens as a conversation READ-ONLY: the message list renders
  // its history and live turn, but there is no composer and no bar above it — so no
  // input field and no Stop. The header gets „Back to parent” instead. The rule does
  // not depend on the child's kind nor on where it was opened from.
  const parentThreadId = activeThread?.parentThreadId ?? null;
  const isChildThread = parentThreadId != null;
  const resumeConstraints = chatConfig?.sessionResumeConstraints ?? [];
  /**
   * `undefined` while the config is still loading — the toggle reads that as
   * "checking", not as available: it is offered only once the server has
   * confirmed that every withheld group is enforceable, never on an assumption.
   */
  const planModeEnforceable = chatConfig?.planModeEnforceable;
  // M21: w wątku z przypiętym briefem (2.1.151: wartość `codebase_chat` z
  // ustawionym `brief_path`, M74) nagłówek pokazuje "Brief: <filename>" zamiast title.
  const activeTitle = activeThread?.contextType === 'codebase_chat' && activeThread.briefPath
    ? `Brief: ${activeThread.briefPath.replace(/\.md$/, '')}`
    : activeThread?.title ?? 'New conversation';
  // 2.1.88 (M53 `64xb1u7b`): the shell branches on the thread value's ROW of the
  // project registry (`GET /api/config` → `contextTypeRows`): the bar above the
  // composer shows the artifact the row's `Wątek` column names, when the thread
  // carries it, labelled by that artifact's kind; the panel takes the row's
  // `Powłoka`. A value with no row (or `Wątek: —`) gets no bar.
  // M53 (`64xb1u7b`): a thread of a kind other than `agent` has no registry value
  // and does not pass this branch — no artifact bar, no row variant.
  const { data: projectConfig } = useConfig();
  const activeRow = isAgentThread ? rowOfThread(activeThread, projectConfig?.contextTypeRows) : null;
  const contextLink = isAgentThread ? contextLinkOf(activeThread, projectConfig?.contextTypeRows) : null;
  // The artifact's title for the label — read through its kind's detail route.
  const { data: activePlan, error: activePlanError } = usePlan(contextLink?.kind === 'plan' ? contextLink.path : null);
  const { data: activeBrief, error: activeBriefError } = useBrief(contextLink?.kind === 'brief' ? contextLink.path : null);
  const { data: activePatch, error: activePatchError } = usePatch(contextLink?.kind === 'patch' ? contextLink.path : null);
  const contextLinkError =
    contextLink?.kind === 'plan' ? activePlanError : contextLink?.kind === 'brief' ? activeBriefError : activePatchError;
  // 2.2.8 (M36 `m36bind01`, the one vanish rule): an artifact file moved or deleted
  // leaves the thread's reference in place; the bar becomes the missing-artifact
  // banner for any subject. Its state is the row's `Wątek` column (which artifact,
  // which anchoring) plus the artifact's absence (the detail read answers 404).
  const contextLinkMissing = !!contextLink && contextLinkError instanceof ApiError && contextLinkError.status === 404;
  const contextLinkBlocksTurn = contextLinkBlocksTurns(contextLink, contextLinkMissing);
  const contextLinkTitle = (() => {
    const t =
      contextLink?.kind === 'plan'
        ? activePlan?.frontmatter.title
        : contextLink?.kind === 'brief'
          ? activeBrief?.frontmatter.title
          : contextLink?.kind === 'patch'
            ? activePatch?.title
            : null;
    return typeof t === 'string' ? t : null;
  })();
  // 2.1.151 (M21 `gll5xhtr`, invariant L2): a set `brief_path` belongs only to a
  // `codebase_chat` thread. Anything else (a manual DB edit) is a malformed thread
  // context — a banner offers to clear the thread's `brief_path`.
  const malformedBriefContext =
    isAgentThread && !!activeThread?.briefPath && activeThread.contextType !== 'codebase_chat';
  const clearMalformedBrief = async () => {
    if (!chatThreadId) return;
    try {
      await apiFetch(`/api/threads/${chatThreadId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ briefPath: null }),
      });
      await threadList.refresh();
    } catch {
      // best-effort; the banner stays while the thread still carries brief_path.
    }
  };
  const openContextLink = () => {
    if (!contextLink) return;
    if (contextLink.kind === 'plan') navigate({ to: '/plans/$planPath', params: { planPath: contextLink.path } });
    else if (contextLink.kind === 'brief') navigate({ to: '/briefs/$path', params: { path: encodeBriefPath(contextLink.path) } });
    else if (contextLink.kind === 'patch') navigate({ to: '/patches/$path', params: { path: encodePatchPath(contextLink.path) } });
  };

  useEffect(() => {
    setPlanMode(activeThread?.planMode ?? false);
  }, [activeThread?.id, activeThread?.planMode]);

  // M05 0.1.61: a session-locked thread shows ITS OWN turn-1 config, not the global store's
  // leftover from another thread. Mirrors the planMode restore above. Fresh threads (no
  // snapshot) are left alone, so they inherit the current global choice. setModel runs first
  // so its max→high clamp can't override the snapshot-derived thinking level.
  //
  // 0.2.108: the snapshot's alias is shown AS IS — not passed through the current list,
  // or a thread on a retired alias would display somebody else's value. Such a thread
  // cannot run (the server answers 400); the only way forward is a new conversation.
  const sessionLocked = activeThread?.lastSessionId != null;
  useEffect(() => {
    const snap = activeThread?.initialArchitectureConfig;
    if (activeThread?.lastSessionId != null && snap) {
      if (typeof snap.model === 'string') {
        setModel(snap.model, modelInfos?.find((m) => m.alias === snap.model)?.adaptive);
      }
      setThinking(configToThinking(snap.architectureConfig));
    }
  }, [activeThread?.id, activeThread?.lastSessionId, activeThread?.initialArchitectureConfig, modelInfos, setModel, setThinking]);

  // 0.2.108: a free (not session-locked) thread must run on something the server offers.
  // A persisted global choice the list no longer carries — an old alias, or the one a
  // locked thread left behind — falls back to the server's default; 'max' is clamped
  // when the selected model's served class is not adaptive, and a remembered 'off' is
  // dropped (back to the server's default) when it is — the server refuses 'off' for an
  // adaptive-only model.
  // Not while the selected thread is still unresolved (list/meta loading): its lock state
  // is unknown, and swapping a locked thread's alias for the default here would only be
  // undone by the restore effect a moment later.
  const threadResolved = chatThreadId == null || activeThread != null;
  useEffect(() => {
    if (!claudeCodeConfig || sessionLocked || !threadResolved) return;
    if (storeModel !== null && !claudeCodeConfig.models.some((m) => m.alias === storeModel)) {
      const fallback = claudeCodeConfig.models.find((m) => m.alias === claudeCodeConfig.default);
      setModel(claudeCodeConfig.default, fallback?.adaptive);
    } else if (modelInfo && !modelInfo.adaptive && thinking === 'max') {
      setThinking('high');
    } else if (modelInfo?.adaptive && storeThinking === 'off') {
      setThinking(null);
    }
  }, [claudeCodeConfig, sessionLocked, threadResolved, storeModel, modelInfo, thinking, storeThinking, setModel, setThinking]);

  // Reset trybu podgladu i cache przy switchu watku — snapshot jest per-thread,
  // wiec po zmianie threadId stary cache jest niewazny i toggle musi sie zamknac.
  // Gdy ktos z zewnatrz (np. PlansListPage → /create-thread) zmieni chatThreadId
  // na nowo utworzony watek, zanim `thread:changed` odswiezy liste, refresh
  // (invalidacja ['threads']) wyciaga swieze dane z /api/threads, co odblokowuje
  // render naglowka (title, plan icon).
  const refreshThreads = threadList.refresh;
  useEffect(() => {
    setSystemPromptViewOpen(false);
    setSystemPromptCache({});
    setSystemPromptLoading(false);
    if (chatThreadId) void refreshThreads();
  }, [chatThreadId, refreshThreads]);

  // M53 (`2xghiewo` „Przeczytanie”), M05 (`7jn1p21d`): the thread is read while it
  // is visible — overlay open, thread screen, browser tab visible. Marked on
  // entering the thread, on the tab coming back to visibility, and on a
  // `thread:changed { change: 'turn-settled' }` of this thread, so a turn that
  // settles in the watched thread lights no unread dot. A child thread has no
  // list row (the route answers 404), so it is not marked — and the target waits
  // until the thread is resolved (list row or GET /api/threads/:id meta), since a
  // child arrives only through the async meta and would otherwise be marked once.
  const markRead = threadList.markRead;
  const readTargetId =
    chatOpen && chatScreen === 'thread' && chatThreadId && activeThread && !isChildThread ? chatThreadId : null;
  useEffect(() => {
    if (!readTargetId) return;
    const markIfVisible = () => {
      // Best-effort: a failed mark is retried by the next trigger (enter, tab
      // focus, turn-settled), so the rejection is swallowed here.
      if (document.visibilityState === 'visible') markRead(readTargetId).catch(() => {});
    };
    markIfVisible();
    const onVisibility = () => markIfVisible();
    const onThreadChanged = (e: Event) => {
      const detail = (e as CustomEvent<ThreadChangedDetail>).detail;
      if (detail?.threadId === readTargetId && detail.change === 'turn-settled') markIfVisible();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(THREAD_CHANGED_EVENT, onThreadChanged);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(THREAD_CHANGED_EVENT, onThreadChanged);
    };
  }, [readTargetId, markRead]);

  // M53 `03dshmgx`: put the target's text into the composer — on a target
  // change (thread switch, no-thread state) and whenever a composer editor
  // becomes ready (refresh, overlay reopened, composer mounted later than the
  // overlay). Once per composer instance and target, so a later call does not
  // wipe what the user has typed since. Precedence: fresh prefill > one-shot
  // seed > stored draft > empty.
  const restoreComposer = useCallback((reason: 'target' | 'ready') => {
    const handle = inputRef.current;
    // Before the editor is ready its handle is a no-op: the `onReady` call does the restore.
    if (!handle || composerGenRef.current === 0) return;
    const gen = composerGenRef.current;
    const target = draftTarget(chatThreadIdRef.current);
    const last = restoredForRef.current;
    if (last && last.gen === gen && last.target === target) return;
    restoredForRef.current = { gen, target };
    // A rebuilt editor of the same target that carried its text over keeps it.
    if (reason === 'ready' && last?.target === target && !handle.isEmpty()) return;
    // Anything still pending is written before the stored text is read.
    draftSaver.flush();
    const draft = readDraft(target);
    // Prefill wyslany razem z ta zmiana watku (np. „Run plan" na stronie planu)
    // ma pierwszenstwo nad seedem/draftem/clear — inaczej skasowalibysmy prompt,
    // ktory listener wlasnie wstawil albo za chwile wstawi. Okno swiezosci
    // odcina prefille bez zmiany watku: ich flaga zostaje ustawiona, ale nie
    // moze wstrzyknac sie w JAKIS pozniejszy switch.
    const prefill = pendingPrefillRef.current;
    if (prefill) {
      pendingPrefillRef.current = null;
      if (Date.now() - prefill.at < PREFILL_HANDOFF_MS) {
        handle.setMarkdown(prefill.prompt);
        setHasInput(!handle.isEmpty());
        return;
      }
    }
    // One-shot seed (np. „Run new thread" na patchu) ma pierwszenstwo nad
    // draftem/clear. Czytamy swiezo ze store (nie z closure), konsumujemy raz.
    const seed = useChatStore.getState().seedPrompt;
    if (seed) {
      handle.setMarkdown(seed);
      setHasInput(!handle.isEmpty());
      useChatStore.getState().setSeedPrompt(null);
    } else if (draft) {
      // Markdown only (`@path.md` links, section markers): annotations are not part of a draft.
      handle.setMarkdown(draft);
      setHasInput(!handle.isEmpty());
    } else {
      handle.clear();
      setHasInput(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Target change: the pending save of the previous target is written under
  // THAT target right away; the restore is deferred so a prefill sent together
  // with the switch (its own 50 ms timer, registered first) keeps precedence.
  useEffect(() => {
    draftSaver.flush();
    const t = window.setTimeout(() => restoreComposer('target'), 50);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatThreadId]);

  // The last characters typed before a refresh or a tab close survive the
  // debounce: the pending save is flushed on pagehide/beforeunload/hidden, and
  // when the overlay goes away.
  useEffect(() => {
    const off = flushDraftsOnUnload(draftSaver);
    return () => {
      off();
      draftSaver.flush();
    };
  }, [draftSaver]);

  const handleToggleSystemPrompt = useCallback(async () => {
    if (!chatThreadId || !activeThread?.hasSystemPrompt) return;
    const willOpen = !systemPromptViewOpen;
    setSystemPromptViewOpen(willOpen);
    if (willOpen && !(chatThreadId in systemPromptCache)) {
      setSystemPromptLoading(true);
      try {
        const res = await apiFetch(`/api/threads/${chatThreadId}/system-prompt`);
        if (!res.ok) return;
        const payload = (await res.json()) as { data: { initialSystemPrompt: string | null } };
        setSystemPromptCache((prev) => ({
          ...prev,
          [chatThreadId]: payload.data.initialSystemPrompt,
        }));
      } catch {
        // pozostawiam cache pusty — kolejne otwarcie zrobi retry
      } finally {
        setSystemPromptLoading(false);
      }
    }
  }, [chatThreadId, activeThread?.hasSystemPrompt, systemPromptViewOpen, systemPromptCache]);

  const togglePlanMode = useCallback(
    async (next: boolean) => {
      setPlanMode(next);
      if (!chatThreadId) return;
      try {
        await apiFetch(`/api/threads/${chatThreadId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ planMode: next }),
        });
        await threadList.refresh();
      } catch {
        // best-effort; next send will carry planMode in body and server reconciles.
      }
    },
    [chatThreadId, threadList],
  );

  // 0.2.109: while the turn is parked nothing streams, so the "streaming" badge
  // gives way to the parked turn's own indicator (`busyIndicator`).
  const showStreamingBubble = streamingBubbleVisible({ isStreaming, isResuming, isParked });

  // Long history: the list renders the thread's newest `HISTORY_WINDOW` messages;
  // scrolling to the top reveals the next window, keeping the viewport on the
  // message the user was reading. The window is anchored on a start index (how
  // many of the oldest messages stay hidden): before the first reveal it follows
  // the newest messages, after a reveal it is a fixed count, so messages arriving
  // in a live turn never re-hide what the user revealed. It is keyed by thread
  // and dropped during render, so a thread switch (A → B → A included) starts
  // from the newest window on its very first render — the previous thread's
  // enlarged window never mounts.
  const [revealedWindow, setRevealedWindow] = useState<{ threadId: string | null; start: number } | null>(null);
  const pinned = revealedWindow?.threadId === chatThreadId;
  if (revealedWindow && !pinned) setRevealedWindow(null);
  const hiddenOlder = pinned
    ? Math.min(revealedWindow.start, messages.length)
    : Math.max(0, messages.length - HISTORY_WINDOW);

  // Only the visible slice is batched and mapped: the hidden prefix costs no work
  // per streamed delta. `firstUserIdx` = the user messages in the hidden prefix —
  // the per-user metadata (`userPlanModes`/`userAnnotations`) is indexed over the
  // whole thread.
  const { displayMessages, firstUserIdx } = useMemo(() => {
    let hiddenUsers = 0;
    for (let i = 0; i < hiddenOlder; i++) if (messages[i]!.role === 'user') hiddenUsers++;
    return {
      displayMessages: messages
        .slice(hiddenOlder)
        .map((msg) => ({ ...msg, blocks: batchToolBlocks(msg.blocks) })),
      firstUserIdx: hiddenUsers,
    };
  }, [messages, hiddenOlder]);

  /** Distance from the list's bottom to keep across a reveal (null = nothing to restore). */
  const keepFromBottomRef = useRef<number | null>(null);
  const revealOlder = useCallback(() => {
    const el = listRef.current;
    keepFromBottomRef.current = el ? el.scrollHeight - el.scrollTop : null;
    setRevealedWindow({ threadId: chatThreadId, start: Math.max(0, hiddenOlder - HISTORY_WINDOW) });
  }, [chatThreadId, hiddenOlder]);
  useLayoutEffect(() => {
    const el = listRef.current;
    const fromBottom = keepFromBottomRef.current;
    keepFromBottomRef.current = null;
    if (el && fromBottom != null) el.scrollTop = el.scrollHeight - fromBottom;
  }, [revealedWindow]);

  const handleListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
    if (hiddenOlder > 0 && el.scrollTop <= REVEAL_OLDER_AT_PX) revealOlder();
  }, [hiddenOlder, revealOlder]);

  const entryKey = chatOpen && chatScreen === 'thread' ? chatThreadId : null;
  // M53 (`z6vql548`, `4333l1ew`): the view is placed only once THIS thread's
  // history is in — `historyStatus` belongs to `chatThreadId`, and a stale list
  // (the render of a switch) still shows the previous thread's transcript.
  const entryHistoryReady = historyStatus === 'ready' && !staleList;
  // Under an `error` status the list shows this thread's own messages once a send
  // from the composer put them there (the error state yields): the running turn
  // keeps following the newest messages, but no entry is placed and the unread
  // entry is not consumed.
  const entryShowsOwnTurn = historyFailed && !historyError && !staleList;
  useEffect(() => {
    // A new entry into a thread starts glued to the newest messages.
    if (scrollEntryRef.current !== entryKey) {
      scrollEntryRef.current = entryKey;
      stickToBottomRef.current = true;
      entryReadyRef.current = false;
    }
    // The unread entry belongs to the thread it was set for; leaving it for another
    // thread drops it. Loading and error keep it (a successful Retry still opens
    // the thread where reading starts).
    if (unreadEntryRef.current != null && unreadEntryRef.current !== entryKey) unreadEntryRef.current = null;
    if (!entryHistoryReady) {
      // Loading or error: nothing is placed. The next `ready` (the first load or a
      // successful Retry) is placed as a new entry.
      entryReadyRef.current = false;
      if (!entryShowsOwnTurn) return;
      const el = listRef.current;
      if (el && stickToBottomRef.current) el.scrollTop = el.scrollHeight;
      return;
    }
    if (!entryReadyRef.current) {
      // loading → ready for this entry: placed like the first entry into the thread.
      entryReadyRef.current = true;
      stickToBottomRef.current = true;
    }
    const el = listRef.current;
    if (!el) return;
    if (unreadEntryRef.current != null && displayMessages.length > 0) {
      unreadEntryRef.current = null;
      const target = lastTurnReadingStart(el, displayMessages);
      if (target) {
        stickToBottomRef.current = false;
        el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top;
        return;
      }
    }
    if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [displayMessages, isBusy, pendingUserInputs.length, entryKey, entryHistoryReady, entryShowsOwnTurn]);

  // Idempotency-ref do auto-send: czytamy aktualną liczbę wiadomości w listenerze
  // bez re-rejestracji eventu przy każdej zmianie messages.
  const messageCountRef = useRef(messages.length);
  useEffect(() => {
    messageCountRef.current = messages.length;
  }, [messages.length]);

  useEffect(() => {
    const onPrefill = (e: Event) => {
      const detail = (e as CustomEvent<ChatPrefillDetail>).detail;
      if (!detail?.prompt) return;
      setChatOpen(true);
      // Zaznacz prefill SYNCHRONICZNIE — jesli ta sama akcja przelaczyla watek,
      // efekt draft-restore odpali sie PO nas i bez tej flagi wyczysci edytor.
      // Flagi NIE kasujemy tutaj: ten timer jest zwykle pierwszy, a konsumentem
      // jest draft-restore (patrz tam) — inaczej zdazylby juz zobaczyc `null`.
      pendingPrefillRef.current = { prompt: detail.prompt, at: Date.now() };
      // Defer so the editor has mounted before we try to populate it.
      setTimeout(() => {
        const handle = inputRef.current;
        if (!handle) return;
        handle.setMarkdown(detail.prompt);
        setHasInput(!handle.isEmpty());
        // Auto-send: pierwsza wiadomość w świeżym threadzie (np. initial-thread
        // po POST /api/briefs). Reload strony nie zdubluje wysyłki, bo thread
        // ma już wtedy messages.length > 0.
        // M53 `m05seedthr`: the target the prompt was put into — read from the
        // store, the action may have switched it a moment ago.
        const target = draftTarget(useChatStore.getState().chatThreadId);
        if (detail.autoSend && messageCountRef.current === 0) {
          // Prompt poszedl jako wiadomosc — draft-restore nie ma juz czego
          // przywracac, inaczej wstawilby wyslany tekst z powrotem do inputu.
          pendingPrefillRef.current = null;
          // The seeded prompt is never a draft: nothing is saved for it, and the
          // composer counts as restored for its target, so the stored draft of
          // that target (the no-thread state's) is neither shown over the prompt
          // nor touched — it comes back when that state appears again.
          if (composerGenRef.current > 0) restoredForRef.current = { gen: composerGenRef.current, target };
          const prompt = detail.prompt;
          // M53 `xx8ptm4w`: a seeded plan-mode state drives this first turn only.
          // The popover's own choice (`planMode` state) is not written: the
          // server saves the sent value on the founded thread, and the popover
          // shows it from there (the restore effect above), while later new
          // threads still inherit the untouched choice. Absent → the popover choice.
          const send =
            typeof detail.planMode === 'boolean'
              ? sendMessage(prompt, [], currentPage, currentPageRootId, { planMode: detail.planMode })
              : sendMessage(prompt, [], currentPage, currentPageRootId);
          void send.then((accepted) => {
            // M53 `03dshmgx`: cleared once accepted; a failed send leaves the prompt in the composer.
            if (!accepted) return;
            const h = inputRef.current;
            if (h && composerTarget() === target && h.getMarkdown().trim() === prompt.trim()) {
              h.clear();
              setHasInput(false);
            }
          });
        } else if (!detail.autoSend && target !== NO_THREAD_DRAFT_TARGET) {
          // A plan run founds its own thread first (`post-api-plans-planid-create-thread`):
          // the editable prompt is that thread's draft. In the no-thread state a
          // seeded prompt is not saved, so that state's draft stays as it is.
          draftSaver.schedule(target, handle.getMarkdown());
        }
      }, 50);
    };
    window.addEventListener(CHAT_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(CHAT_PREFILL_EVENT, onPrefill);
  }, [setChatOpen, sendMessage, currentPage, currentPageRootId]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen]);

  /** A send/queue in flight: the composer still shows its text, so a second Send/↵ must not repeat it. */
  const sendInFlightRef = useRef(false);
  const sendFromComposer = async () => {
    const handle = inputRef.current;
    const text = handle?.getMarkdown().trim() ?? '';

    // M53 `03dshmgx` „Wysłanie”: the composer and the draft are cleared only once
    // the server (or the queue) accepted the message; a failed send keeps both.
    // The target is captured now — `onThreadCreated` switches `chatThreadId`
    // as the server accepts a first message — so in the no-thread state it is
    // that state's draft that goes, never moved to the thread the message founds.
    const target = composerTarget();
    const onAccepted = () => {
      const now = inputRef.current;
      // Text typed while the send was in flight is the user's new draft: kept.
      const stillShown = composerTarget() === target && (now?.getMarkdown().trim() ?? '') === text;
      if (stillShown) {
        now?.clear();
        setHasInput(false);
        // A pending save of this text is written, then the entry goes.
        draftSaver.flush();
        removeDraft(target);
      } else if (readDraft(target).trim() === text) {
        removeDraft(target);
      }
    };

    // M53: during a live turn the composer stays unlocked; Send/↵ enqueues the
    // message (mid-turn push or after-turn merged dispatch) instead of starting
    // a new stream. Annotations are for fresh turns only.
    if (isBusy) {
      if (!text) return;
      const ok = await queueMessage(text);
      if (ok) {
        onAccepted();
        releaseKeyboardAfterSend(composerFieldRef.current, panelRef.current);
      }
      return;
    }

    if (!text && annotations.length === 0) return;
    const annotationsSnapshot = annotations;
    clearAnnotations();
    setSystemPromptViewOpen(false);
    releaseKeyboardAfterSend(composerFieldRef.current, panelRef.current);
    const accepted = await sendMessage(text, annotationsSnapshot, currentPage, currentPageRootId);
    if (!accepted) return;
    onAccepted();
    await threadList.refresh();
  };
  const handleSend = useCallback(async () => {
    if (sendInFlightRef.current) return;
    sendInFlightRef.current = true;
    try {
      await sendFromComposer();
    } finally {
      sendInFlightRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendMessage, annotations, currentPage, currentPageRootId, clearAnnotations, threadList, isBusy, queueMessage]);

  const handleCreateThread = useCallback(async () => {
    const t = await threadList.createThread();
    if (!t) return;
    // M53 `4333l1ew`: a thread founded here has no history to fetch — marked fresh
    // before it becomes active, it opens on the empty state, without the skeleton.
    markThreadFresh(t.id);
    setChatThreadId(t.id);
  }, [threadList, setChatThreadId, markThreadFresh]);

  // M53 (`2xghiewo` „Usunięcie”): deleting a thread from the list leaves the list
  // screen — the active thread's id is dropped without switching to the thread screen.
  const handleDeleteThread = useCallback(
    async (id: string) => {
      await threadList.deleteThread(id);
      // M53 `03dshmgx`: deleting a thread deletes its draft.
      draftSaver.flush();
      removeDraft(draftTarget(id));
      if (useChatStore.getState().chatThreadId === id) useChatStore.setState({ chatThreadId: null });
    },
    [threadList, draftSaver],
  );

  const onResizeDrag = useCallback(
    (x: number) => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      setChatWidth(rect.right - x);
    },
    [setChatWidth],
  );

  const modelLabel = model ? modelDisplayLabel(model) : '—';

  // M50 `8h2a734u` („Wąskie okno”), M53 `9fg6yjcp`: the close button is the
  // frame's, not a slot entry — every overlay screen leaves the top-right corner
  // of its header to it and places its own elements to its left.
  const closeButton = <ChatFrameCloseButton narrow={narrow} onClose={() => setChatOpen(false)} />;

  if (!chatOpen) return null;

  return (
    <div
      ref={rootRef}
      className="h-full flex"
      data-testid="chat-overlay-frame"
      data-narrow={narrow ? 'true' : undefined}
      style={
        narrow
          ? // M50 `8h2a734u` („Wąskie okno”): over the outlet, the whole width
            // from the rail to the right window edge — the chat handle is not
            // there while the overlay is open; under popovers/modals/toasts; no
            // resize handle, the remembered width (`c4s:shell:chat-overlay-width`)
            // untouched.
            { position: 'absolute', top: 0, bottom: 0, left: TYPE_RAIL_WIDTH, right: 0, zIndex: NARROW_OVERLAY_Z }
          : { width: chatWidth, minWidth: CHAT_MIN_WIDTH, maxWidth: '50vw', flexShrink: 0 }
      }
    >
      {narrow ? null : <ResizeHandle onDrag={onResizeDrag} />}
      <aside
        ref={panelRef}
        // 2.1.88 (M53 `64xb1u7b`): the panel's chrome variant is the row's `Powłoka`;
        // `overlay` (M53 `9fg6yjcp`) for a value the shell does not know.
        data-shell={activeRow?.shell ?? 'overlay'}
        data-thread-kind={threadKind}
        className="flex-1 flex flex-col min-w-0 min-h-0 relative focus:outline-none"
        style={{ background: 'var(--c-bg)' }}
      >
        {/* 2.1.28 (M53 rehyxchp): the chat-aware EditorBridge — chips in the
            message tree call the editorBridge singleton, which reaches it. */}
        <ChatEditorBridgeProvider>
        {chatScreen === 'tab-item' ? (
          <TabItemScreen closeButton={closeButton} />
        ) : chatScreen === 'list' ? (
          <ThreadListScreen
            threads={threadList.threads}
            activeId={chatThreadId}
            loading={threadList.loading}
            hasMore={threadList.hasMore}
            loadingMore={threadList.loadingMore}
            onSelect={(id) => {
              const row = threadList.threads.find((t) => t.id === id);
              unreadEntryRef.current = row?.hasUnread && !row.isLive ? id : null;
              setChatThreadId(id);
            }}
            onCreate={() => void handleCreateThread()}
            onDelete={(id) => void handleDeleteThread(id)}
            onLoadMore={() => void threadList.loadMore()}
            closeButton={closeButton}
          />
        ) : (
        <>
        {/* Header */}
        <div
          className="flex items-center gap-1 px-2.5 py-2 relative"
          style={{ borderBottom: '1px solid var(--c-hair)' }}
        >
          {/* M53 (`wraq0g4h`): a top-level thread of any kind (and the new-thread
              state) goes back to the thread list; a child thread back to its parent. */}
          {parentThreadId != null ? (
            <IconBtn
              icon={CornerUpLeft}
              title="Back to parent"
              onClick={() => setChatThreadId(parentThreadId)}
            />
          ) : (
            <IconBtn icon={ArrowLeft} title="Back to thread list" onClick={openThreadList} />
          )}
          <div
            data-thread-title=""
            className="flex-1 flex items-center gap-1.5 px-2 py-1 min-w-0"
            title={activeTitle}
          >
            <MessageSquare size={12} />
            <span className="text-[12.5px] font-medium truncate flex-1" style={{ color: 'var(--c-ink)' }}>
              {activeTitle}
            </span>
            {/* M53 (`wraq0g4h`): a delegated thread is a plain conversation; its
                header names the delegator — a link that opens the caller's thread
                by the rule „Wejście do wątku” (`wpls9upl`), "deleted thread" when
                it is gone. */}
            {activeThread?.delegatedBy && (
              <DelegatedByLabel
                marker={activeThread.delegatedBy}
                linked
                className="shrink-0 max-w-[45%] truncate text-[10.5px]"
              />
            )}
          </div>
          <UsageBadge
            usage={usage}
            contextSize={contextSize}
            contextWindow={modelInfo?.contextWindow}
          />
          {/* The tooltip sits on a wrapper: a disabled <button> does not show its
              own `title` in every browser. */}
          <span
            className="inline-flex"
            title={
              activeThread?.hasSystemPrompt
                ? 'Show system prompt'
                : 'System prompt will be rendered after the first message'
            }
          >
            <button
              onClick={() => void handleToggleSystemPrompt()}
              disabled={!activeThread?.hasSystemPrompt}
              aria-pressed={systemPromptViewOpen}
              aria-label="Show system prompt"
              className="h-7 w-7 rounded-md inline-flex items-center justify-center btn-ghost"
              style={{
                color: systemPromptViewOpen ? 'var(--c-ink)' : 'var(--c-muted)',
                background: systemPromptViewOpen ? 'var(--c-accent-soft)' : 'transparent',
                opacity: activeThread?.hasSystemPrompt ? 1 : 0.4,
                cursor: activeThread?.hasSystemPrompt ? 'pointer' : 'not-allowed',
              }}
            >
              <FileText size={14} />
            </button>
          </span>
          <IconBtn icon={Plus} title="New conversation" onClick={handleCreateThread} />
          {closeButton}
        </div>

        {/* M53 (`9fg6yjcp`): the composition below the header is the `agent` kind's;
            any other kind gets the panel body its module contributes. */}
        {!isAgentThread ? (
          <div
            data-thread-kind-body={threadKind}
            className="flex-1 flex flex-col min-h-0 overflow-auto nice-scroll"
          >
            {KindPanelBody && activeThread ? <KindPanelBody thread={activeThread} /> : null}
          </div>
        ) : (
        <>
        {/* Message list — swap z <SystemPromptView /> gdy toggle aktywny */}
        <div
          ref={listRef}
          onScroll={handleListScroll}
          data-chat-message-list=""
          className={`flex-1 overflow-auto nice-scroll ${systemPromptViewOpen ? '' : 'px-3 py-3'}`}
        >
          {systemPromptViewOpen ? (
            <SystemPromptView
              prompt={chatThreadId ? systemPromptCache[chatThreadId] : undefined}
              loading={systemPromptLoading}
            />
          ) : historyLoading ? (
            // M53 `4333l1ew`: the loading state is a skeleton of the message list —
            // neither the empty state nor the previous thread's list.
            <div data-chat-history-loading="" aria-busy="true" aria-label="Loading conversation">
              {[0, 1, 2].map((i) => (
                <div key={i} className="mb-4">
                  <div className="flex justify-end mb-2">
                    <Skeleton width="55%" height={28} radius={8} />
                  </div>
                  <Skeleton width="90%" height={11} />
                  <Skeleton width="75%" height={11} className="mt-1.5" />
                  <Skeleton width="60%" height={11} className="mt-1.5" />
                </div>
              ))}
            </div>
          ) : historyError ? (
            // M53 `4333l1ew`: the error state — neither messages nor the empty state;
            // the composer stays as it is.
            <div
              data-chat-history-error=""
              role="alert"
              className="text-[13px] py-6 flex flex-col items-start gap-2"
              style={{ color: 'var(--c-muted)' }}
            >
              <span>Couldn't load this conversation.</span>
              <button
                type="button"
                onClick={() => retryHistory()}
                data-chat-history-retry=""
                className="px-2 py-0.5 rounded text-[12px]"
                style={{ color: 'var(--c-ink)', border: '1px solid var(--c-hair-strong)' }}
              >
                Retry
              </button>
            </div>
          ) : staleList ? (
            // The previous thread's transcript is not shown under the new one.
            showEmptyState ? (
              <div className="text-[13px] py-6" style={{ color: 'var(--c-muted)' }}>
                Start a conversation.
              </div>
            ) : null
          ) : (
            <>
              {showEmptyState && (
                <div className="text-[13px] py-6" style={{ color: 'var(--c-muted)' }}>
                  Start a conversation.
                </div>
              )}
              {hiddenOlder > 0 && (
                <button
                  type="button"
                  onClick={revealOlder}
                  data-older-messages={hiddenOlder}
                  className="w-full mb-3 py-1 text-[11px] font-mono"
                  style={{ color: 'var(--c-subtle)' }}
                >
                  Scroll up to load {Math.min(hiddenOlder, HISTORY_WINDOW)} earlier message
                  {Math.min(hiddenOlder, HISTORY_WINDOW) === 1 ? '' : 's'}
                </button>
              )}
              <ToolResultReplayContext.Provider value={toolResultReplay}>
              {(() => {
                let userIdx = firstUserIdx;
                return displayMessages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const thisIdx = isUser ? userIdx++ : -1;
                  const msgPlanMode = isUser ? userPlanModes[thisIdx] ?? false : false;
                  const msgAnnotations = isUser ? userAnnotations[thisIdx] : undefined;
                  // 2.1.193 (M53 `yekka16t`, `gen9181n`): a dispatch message (origin `dispatch`)
                  // renders as the "Run update" bar; the origin comes with the history, so
                  // the bar stays after a reload.
                  if (isUser && userOrigins?.[thisIdx] === 'dispatch') {
                    const text = msg.blocks
                      .map((b) => ((b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
                      .join('');
                    return (
                      <div key={msg.id} data-chat-message-id={msg.id}>
                        <RunUpdateBar text={text} />
                      </div>
                    );
                  }
                  return (
                    <div key={msg.id} data-chat-message-id={msg.id}>
                      {msg.blocks.map((block, i) => (
                        <div key={i} data-chat-block={i}>
                        <BlockRenderer
                          block={block}
                          siblings={msg.blocks}
                          side={msg.role}
                          annotations={msgAnnotations}
                          planMode={msgPlanMode}
                          backgroundTasks={backgroundTasks}
                          subagentStartedAt={subagentStartedAt}
                          turnOpen={openTurnMessageIds.has(msg.id)}
                          transagents={transagents}
                          model={model ?? ''}
                        />
                        </div>
                      ))}
                    </div>
                  );
                });
              })()}
              </ToolResultReplayContext.Provider>
              {/* 0.2.50: background-task panels moved INTO the turn (a carrier
                  block placed by useChat, rendered by <BlockRenderer />), so they
                  sit where the task actually started instead of in a flat list
                  after the whole conversation. What remains here is the parked
                  turn's busy indicator (0.2.109): between a non-terminal `result`
                  and `done`. A live delegation gets no spinner here — its
                  <SubagentPanel /> header is the indicator. */}
              {busyIndicator !== 'none' && (
                <div className="msg-enter mb-3 flex">
                  <div
                    className="inline-flex items-center gap-1.5 py-1 text-[10.5px] font-mono"
                    style={{ color: 'var(--c-muted)' }}
                    aria-live="polite"
                    data-busy-indicator={busyIndicator}
                  >
                    <span className="dot-pulse">
                      <span></span>
                      <span></span>
                      <span></span>
                    </span>
                    {busyIndicator === 'background' ? (
                      <>
                        waiting for {heldBackgroundTaskCount} background task
                        {heldBackgroundTaskCount === 1 ? '' : 's'}
                      </>
                    ) : (
                      'turn in progress'
                    )}
                  </div>
                </div>
              )}
              {/* 0.2.107: the hold's terminal state. A quiet close shows nothing;
                  the four failure endings (user abort, idle clock interrupted the
                  turn, backstop, hold cap) each say which one it was. */}
              {heldBackgroundTaskCount === 0 && holdEnding && (
                <div className="msg-enter mb-3 flex">
                  <div
                    className="inline-flex items-center gap-1.5 py-1 text-[10.5px] font-mono"
                    style={{ color: 'var(--c-muted)' }}
                    aria-live="polite"
                    data-hold-ending={holdEnding.kind}
                  >
                    {holdEndingLabel(holdEnding)}
                  </div>
                </div>
              )}
              {showStreamingBubble && <StreamingBubble turnStartedAt={turnStartedAt} />}
              {/* Pending user_input_request cards — inline in the scrollable stream */}
              {pendingUserInputs.map((req) => (
                <UserInputRequestCard key={req.requestId} request={req} onSubmit={submitUserInput} />
              ))}
              {/* M53: queued messages as grey "ghost" bubbles — pending delivery
                  (mid-turn push or after-turn merge). Distinct from sent (solid) bubbles. */}
              {queuedMessages.map((q) => (
                <QueuedMessageBubble key={q.id} text={q.text} onCancel={() => cancelQueued(q.id)} />
              ))}
            </>
          )}
        </div>

        {/* Annotations */}
        <AnnotationPanel />

        {/* Sticky TODO snapshot (main agent only) */}
        <CurrentTodoList items={currentTodoItems} />

        {/* Input — hidden while a user_input_request is pending (answer via the card instead).
            The system-prompt preview swaps only the message list, so the composer stays:
            sending from it closes the preview and returns to the stream. */}
        {/* M53 (`9fg6yjcp`): a child thread is read-only — no composer, no bars. */}
        {pendingUserInputs.length === 0 && !isChildThread && (
        <div className="p-2.5 relative" style={{ borderTop: '1px solid var(--c-hair)' }}>
          {/* 2.1.88 (M53 `64xb1u7b`): one bar, from the row's `Wątek` column — none for
              `Wątek: —` (e.g. `pages_reader`), for a value the shell does not know, or a thread
              without the artifact. */}
          {malformedBriefContext && (
            <div
              role="alert"
              data-malformed-thread-context
              className="mb-2 flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11px]"
              style={{ background: 'var(--c-panel)', color: 'var(--c-muted)', border: '1px solid var(--c-hair-strong)' }}
            >
              <span>Malformed thread context</span>
              <button
                type="button"
                className="rounded px-1.5 py-0.5 font-mono"
                style={{ border: '1px solid var(--c-hair-strong)' }}
                onClick={() => void clearMalformedBrief()}
              >
                Clear brief link
              </button>
            </div>
          )}
          {contextLink && (
            <ContextLinkBar
              icon={<ContextLinkIcon kind={contextLink.kind} />}
              label={contextLinkLabel(contextLink, contextLinkTitle, contextLinkMissing)}
              title={contextLinkTitle ?? `Open ${contextLink.kind}`}
              missing={contextLinkMissing}
              blocksTurn={contextLinkBlocksTurn}
              onClick={openContextLink}
            />
          )}
          <div
            className="rounded-lg"
            style={{
              background: 'var(--c-card)',
              border: `1px solid ${hasInput ? 'var(--c-accent)' : 'var(--c-hair-strong)'}`,
            }}
          >
            {/* Context chips row */}
            {currentPage && (
              <div className="flex items-center gap-1.5 px-2 pt-1.5 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 rounded-md pl-1.5 pr-1 py-0.5 text-[10.5px] font-mono"
                  style={{ background: 'var(--c-panel)', color: 'var(--c-muted)' }}
                  title={currentPage}
                >
                  <FileText size={10} />
                  <span className="truncate" style={{ maxWidth: 220 }}>
                    {currentPage}
                  </span>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center rounded ml-0.5 hover:opacity-100"
                    style={{
                      width: 14,
                      height: 14,
                      color: 'var(--c-muted)',
                      background: 'transparent',
                      opacity: 0.7,
                    }}
                    onClick={() => setDismissedPageKey(routerPageKey)}
                    title="Detach current page"
                    aria-label="Detach current page"
                  >
                    <X size={10} />
                  </button>
                </span>
              </div>
            )}
            {/* M53: compact queue counter — full pending messages render as grey
                ghost bubbles in the conversation; this is a count + clear-all. */}
            {queuedMessages.length > 0 && (
              <div className="flex items-center gap-1.5 px-2 pt-1.5 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 rounded-md pl-1.5 pr-1 py-0.5 text-[10.5px] font-mono"
                  style={{
                    background: 'var(--c-panel)',
                    border: '1px dashed var(--c-hair-strong)',
                    color: 'var(--c-muted)',
                  }}
                  title={`${queuedMessages.length} message${queuedMessages.length === 1 ? '' : 's'} queued`}
                >
                  <Clock size={10} />
                  <span>{queuedMessages.length} queued</span>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center rounded ml-0.5 hover:opacity-100"
                    style={{
                      width: 14,
                      height: 14,
                      color: 'var(--c-muted)',
                      background: 'transparent',
                      opacity: 0.7,
                    }}
                    onClick={() => clearQueue()}
                    title="Clear queue"
                    aria-label="Clear queue"
                  >
                    <X size={10} />
                  </button>
                </span>
              </div>
            )}
            <div ref={composerFieldRef} className="chat-input-wrap px-2.5 pt-1.5 pb-1" style={{ color: 'var(--c-ink)' }}>
              <ChatInputEditor
                ref={inputRef}
                // M53: composer stays unlocked during a live turn — Send/↵ queues.
                placeholder={
                  isBusy
                    ? 'Queue a message…'
                    : annotations.length > 0
                      ? 'Message (optional — annotations provide context)…'
                      : 'Message claude4spec…'
                }
                onSubmit={() => void handleSend()}
                onChange={(hasContent) => {
                  setHasInput(hasContent);
                  // M53 `03dshmgx`: save while typing — the text is captured now, the
                  // write is debounced and flushed on unload / target change.
                  const handle = inputRef.current;
                  if (handle) draftSaver.schedule(composerTarget(), handle.getMarkdown());
                }}
                onReady={() => {
                  composerGenRef.current += 1;
                  restoreComposer('ready');
                }}
              />
            </div>
            <div className="flex items-center gap-1 px-1.5 pb-1.5">
              <button
                onClick={() => setSettingsOpen((o) => !o)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-mono"
                style={{
                  color: 'var(--c-muted)',
                  background: settingsOpen ? 'var(--c-panel)' : 'transparent',
                }}
                title="Model, thinking level, plan mode, context settings"
              >
                <Cpu size={11} />
                <span style={{ color: 'var(--c-ink)' }}>{modelLabel}</span>
                <span>·</span>
                <span>thinking: {thinking ?? '…'}</span>
                {planMode && (
                  <>
                    <span>·</span>
                    <span
                      className="inline-flex items-center gap-0.5"
                      style={{ color: 'var(--c-accent)' }}
                    >
                      <ClipboardList size={10} /> plan
                    </span>
                  </>
                )}
                <ChevronDown size={10} />
              </button>
              <span className="flex-1" />
              {/* M53: during a live turn show Stop + a queueing Send (↵ also queues). */}
              {isBusy && (
                <button
                  onClick={abort}
                  className="rounded-md px-2 py-1 text-[11.5px] inline-flex items-center gap-1"
                  style={{ background: 'var(--c-red-soft)', color: 'var(--c-red)' }}
                  title="Stop"
                >
                  <Square size={11} /> Stop
                </button>
              )}
              <button
                onClick={() => void handleSend()}
                disabled={isBusy ? !hasInput : !hasInput && annotations.length === 0}
                className="rounded-md p-1.5 disabled:opacity-40"
                style={{ background: 'var(--c-accent)', color: '#fff' }}
                title={isBusy ? 'Queue (↵)' : 'Send (↵)'}
              >
                <Send size={12} />
              </button>
            </div>
          </div>
          {settingsOpen && (
            <ModelSettingsPopover
              models={modelInfos ?? []}
              defaultModel={claudeCodeConfig?.default ?? null}
              model={model}
              setModel={setModel}
              thinking={thinking}
              setThinking={setThinking}
              planMode={planMode}
              setPlanMode={togglePlanMode}
              currentPage={currentPage}
              sessionLocked={sessionLocked}
              resumeConstraints={resumeConstraints}
              planModeEnforceable={planModeEnforceable}
              planPosture={activeThread ? (activeThread.planPosture ?? 'unavailable') : chatConfig?.defaultPlanPosture}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </div>
        )}
        </>
        )}
        </>
        )}
        </ChatEditorBridgeProvider>
      </aside>
    </div>
  );
}

// --- Icon button helper ---

function IconBtn({
  icon: I,
  title,
  onClick,
}: {
  icon: typeof Plus;
  title: string;
  onClick?: () => void;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className="h-7 w-7 rounded-md inline-flex items-center justify-center btn-ghost"
      style={{ color: 'var(--c-muted)' }}
    >
      <I size={14} />
    </button>
  );
}

/**
 * On a narrow window the touch area of the frame's close button is at least the
 * size of the rail's sidebar button (the rail width minus its `mx-1` margins,
 * 40 px tall).
 */
export const CHAT_FRAME_CLOSE_NARROW_WIDTH = TYPE_RAIL_WIDTH - 8;
export const CHAT_FRAME_CLOSE_NARROW_HEIGHT = 40;

/**
 * M50 `8h2a734u` („Wąskie okno”): the frame's „Close chat” button, standing in
 * the top-right corner of the header of every overlay screen. On a narrow window
 * — where the chat handle is gone while the overlay is open — it is the way to
 * close the overlay: label and tooltip „Close chat”, a touch area of at least
 * the sidebar button's size, taken in the header's own row (in flow, as its last
 * element), so it never lies over the message list, the composer or Send. On a
 * wide window the header keeps its small icon button.
 */
function ChatFrameCloseButton({ narrow, onClose }: { narrow: boolean; onClose(): void }) {
  if (!narrow) return <IconBtn icon={X} title="Close chat" onClick={onClose} />;
  return (
    <button
      type="button"
      title="Close chat"
      aria-label="Close chat"
      data-testid="chat-frame-close"
      onClick={onClose}
      className="rounded-md inline-flex items-center justify-center btn-ghost"
      style={{
        width: CHAT_FRAME_CLOSE_NARROW_WIDTH,
        minHeight: CHAT_FRAME_CLOSE_NARROW_HEIGHT,
        flexShrink: 0,
        color: 'var(--c-muted)',
      }}
    >
      <X size={18} aria-hidden="true" />
    </button>
  );
}

// --- Thread list screen (fills the overlay) ---

interface ThreadListScreenProps {
  threads: ChatThreadMeta[];
  activeId: string | null;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onSelect(id: string): void;
  onCreate(): void;
  onDelete(id: string): void;
  onLoadMore(): void;
  /** The frame's close button, for the header's top-right corner. */
  closeButton: ReactNode;
}

/**
 * M53 (`9fg6yjcp`, `oder1nd8`, `dw2o8n3x`): the item screen of a contributed list
 * tab (`chatScreen` = `tab-item`). The shell sets the header — a back arrow to the
 * list screen on the same tab (`openThreadList`, `chatListTab` unchanged), the
 * title and the frame's „Close chat” — and under it the body the tab's module contributes for
 * `chatTabItem.key`. A `chatTabItem` whose tab no longer contributes an item
 * screen (e.g. after F5, once the contribution is gone), or whose item the body
 * reports missing, falls back to the list screen.
 */
function TabItemScreen({ closeButton }: { closeButton: ReactNode }) {
  const chatTabItem = useChatStore((s) => s.chatTabItem);
  const openThreadList = useChatStore((s) => s.openThreadList);
  const resolved = chatTabItem ? chatTabItemScreen(chatTabItem.tab) : null;

  useEffect(() => {
    if (!resolved) openThreadList();
  }, [resolved, openThreadList]);

  if (!resolved || !chatTabItem) return null;
  const { tab, screen } = resolved;
  const ItemBody = screen.Body;
  const title = screen.title ? screen.title(chatTabItem.key) : tab.label;
  return (
    <div data-chat-tab-item-screen={tab.id} data-chat-tab-item-key={chatTabItem.key} className="flex-1 flex flex-col min-h-0">
      <div
        className="flex items-center gap-1 px-2.5 py-2"
        style={{ borderBottom: '1px solid var(--c-hair)' }}
      >
        <IconBtn icon={ArrowLeft} title={`Back to ${tab.label}`} onClick={openThreadList} />
        <div
          data-chat-tab-item-title=""
          className="flex-1 px-2 py-1 text-[12.5px] font-medium truncate min-w-0"
          style={{ color: 'var(--c-ink)' }}
        >
          {title}
        </div>
        {closeButton}
      </div>
      <div data-chat-tab-item-body={tab.id} className="flex-1 min-h-0 flex flex-col">
        <ItemBody key={`${tab.id}::${chatTabItem.key}`} itemKey={chatTabItem.key} onMissing={openThreadList} />
      </div>
    </div>
  );
}

/** The artifact group sub-header's kind label. */
const ARTIFACT_KIND_LABEL: Record<ThreadArtifactKind, string> = { plan: 'Plan', brief: 'Brief', patch: 'Patch' };

/** Distance from the list's bottom (px) at which the next page is pulled. */
const LOAD_MORE_AT_PX = 120;

/** Data attribute of a row's muted artifact file name, by kind. */
const ARTIFACT_PATH_ATTR: Record<ThreadArtifactKind, string> = {
  plan: 'data-thread-row-plan-path',
  brief: 'data-thread-row-brief-path',
  patch: 'data-thread-row-patch-path',
};

/**
 * M53 (`2xghiewo`): the thread list screen — fills the overlay; a header with the
 * title and „New conversation”, rows of every loaded page by `listedAt`
 * descending, without date headers (`oyurq3w7`), in artifact groups and the
 * group „No plan” (`afokek5k`), each with one sub-header however many pages it
 * spans (`q0yssmvc`), delegated rows nested under their caller (`5i204gx8`),
 * further pages pulled on scroll (`xic0vonb`), and „No previous conversations”
 * with „Start new” when empty.
 *
 * M53 (`dw2o8n3x`): when a module contributes a list tab, the header has a
 * switcher with „Conversations” and the contributed tabs; without one there is
 * no switcher. The chosen tab is `chatListTab` of the store (it survives F5); a
 * tab no module contributes any more shows „Conversations”. „New conversation”
 * stands only in the „Conversations” tab.
 */
function ThreadListScreen({
  threads,
  activeId,
  loading,
  hasMore,
  loadingMore,
  onSelect,
  onCreate,
  onDelete,
  onLoadMore,
  closeButton,
}: ThreadListScreenProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const chatListTab = useChatStore((s) => s.chatListTab);
  const setChatListTab = useChatStore((s) => s.setChatListTab);
  const listTabs = chatListTabContributions();
  const activeTab = listTabs.find((t) => t.id === chatListTab) ?? null;
  const ActiveTabBody = activeTab?.Body ?? null;

  // Infinite scroll: fetch the next page when scrolled near the bottom. useThreadList
  // guards loadMore (one page at a time, never over a refetch), so firing on every
  // qualifying scroll event is safe.
  const maybeLoadMore = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !hasMore || loadingMore) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_MORE_AT_PX) onLoadMore();
  }, [hasMore, loadingMore, onLoadMore]);

  // M53 (`wraq0g4h`): the list holds top-level threads of every kind — the list
  // route does not return child threads; a stray one is not shown either.
  const rows = useMemo(() => threads.filter((t) => t.parentThreadId == null), [threads]);
  const groups = useMemo(() => groupThreadList(rows), [rows]);

  // M53 (`pqxmtss0`): a click on an artifact sub-header opens the artifact's
  // screen; the overlay stays open (navigation does not touch `chatOpen`). A
  // plan deleted from disk lands in the plan screen's `plan-not-found` state.
  const navigate = useNavigate();
  const openArtifact = useCallback(
    (a: ThreadArtifact) => {
      if (a.kind === 'plan') void navigate({ to: '/plans/$planPath', params: { planPath: a.path } });
      else if (a.kind === 'brief') void navigate({ to: '/briefs/$path', params: { path: encodeBriefPath(a.path) } });
      else void navigate({ to: '/patches/$path', params: { path: encodePatchPath(a.path) } });
    },
    [navigate],
  );

  // A first page shorter than the viewport leaves nothing to scroll: keep pulling
  // pages until the list overflows or there are none left. The active tab is a
  // dependency: on a contributed tab the list is not mounted (no scroll
  // element), so switching back to „Conversations” must run this again.
  const activeTabId = activeTab?.id ?? null;
  useEffect(() => {
    maybeLoadMore();
  }, [rows.length, maybeLoadMore, activeTabId]);

  return (
    <div data-thread-list-screen="" className="flex-1 flex flex-col min-h-0">
      <div
        className="flex items-center gap-1 px-2.5 py-2"
        style={{ borderBottom: '1px solid var(--c-hair)' }}
      >
        {listTabs.length === 0 ? (
          <span
            className="flex-1 px-2 py-1 text-[12.5px] font-medium truncate"
            style={{ color: 'var(--c-ink)' }}
          >
            Conversations
          </span>
        ) : (
          <div data-chat-list-tabs="" role="tablist" className="flex-1 flex items-center gap-0.5 min-w-0">
            {[{ id: CONVERSATIONS_TAB, label: 'Conversations' }, ...listTabs].map((tab) => {
              const selected = activeTab ? tab.id === activeTab.id : tab.id === CONVERSATIONS_TAB;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={selected}
                  data-chat-list-tab={tab.id}
                  data-active={selected ? 'true' : undefined}
                  onClick={() => setChatListTab(tab.id)}
                  className="px-2 py-1 rounded-md text-[12.5px] truncate"
                  style={{
                    fontWeight: selected ? 600 : 500,
                    color: selected ? 'var(--c-ink)' : 'var(--c-muted)',
                    background: selected ? 'var(--c-accent-soft)' : 'transparent',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
        {!activeTab && (
          <button
            onClick={onCreate}
            title="New conversation"
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] font-medium"
            style={{ background: 'var(--c-accent)', color: '#fff' }}
          >
            <Plus size={12} /> New conversation
          </button>
        )}
        {closeButton}
      </div>
      {ActiveTabBody ? (
        <div data-chat-list-tab-body={activeTab!.id} className="flex-1 min-h-0 flex flex-col">
          <ActiveTabBody />
        </div>
      ) : (
        <div
          ref={scrollRef}
          data-thread-list=""
          className="flex-1 min-h-0 overflow-auto nice-scroll py-1"
          onScroll={maybeLoadMore}
        >
          {rows.length === 0 && !loading && (
            <div
              data-thread-list-empty=""
              className="px-3 py-6 text-[12.5px] flex flex-col items-center gap-2"
              style={{ color: 'var(--c-muted)' }}
            >
              <span>No previous conversations</span>
              <button onClick={onCreate} className="hover:underline" style={{ color: 'var(--c-accent)' }}>
                Start new
              </button>
            </div>
          )}
          {groups.map((g) => (
            <ThreadListGroupView
              key={g.key}
              group={g}
              activeId={activeId}
              onSelect={onSelect}
              onDelete={onDelete}
              onOpenArtifact={openArtifact}
            />
          ))}
          {loadingMore && (
            <div
              className="flex items-center justify-center gap-2 px-3 py-2 text-[11px]"
              style={{ color: 'var(--c-muted)' }}
            >
              <Loader2 size={12} className="animate-spin" />
              Loading more…
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * M53 (`pqxmtss0`, `5i204gx8`): one group of the conversations list. An
 * artifact group has a sub-header with the kind, the file name and the thread
 * count (nested rows included) that opens the artifact's screen, and a thin
 * muted rail running down along its rows; „No plan” has only the label and the
 * count, no rail and no click. Groups do not collapse. A family stands as its
 * caller's row with the delegated rows one level deeper under it, joined to it
 * by a short connector.
 */
function ThreadListGroupView({
  group: g,
  activeId,
  onSelect,
  onDelete,
  onOpenArtifact,
}: {
  group: ThreadListGroup;
  activeId: string | null;
  onSelect(id: string): void;
  onDelete(id: string): void;
  onOpenArtifact(artifact: ThreadArtifact): void;
}) {
  const artifact = g.artifact;
  const row = (entry: ThreadListRowEntry) => (
    <ThreadListRow
      key={entry.thread.id}
      entry={entry}
      active={entry.thread.id === activeId}
      onSelect={onSelect}
      onDelete={onDelete}
    />
  );
  return (
    <div data-thread-artifact-group={g.key} className="pt-1">
      {artifact ? (
        <button
          type="button"
          data-thread-artifact-header=""
          onClick={() => onOpenArtifact(artifact)}
          className="w-full px-3 pt-1.5 pb-0.5 text-[11px] flex items-center gap-1.5 min-w-0 text-left hover:underline"
          style={{ color: 'var(--c-muted)' }}
          title={artifact.path}
        >
          <span className="shrink-0 font-medium">{ARTIFACT_KIND_LABEL[artifact.kind]}</span>
          <span className="truncate font-mono">{planFileName(artifact.path)}</span>
          <span data-thread-group-count="" className="shrink-0 font-mono" style={{ color: 'var(--c-subtle)' }}>
            {g.count}
          </span>
        </button>
      ) : (
        <div
          data-thread-artifact-header=""
          className="px-3 pt-1.5 pb-0.5 text-[11px] flex items-center gap-1.5 min-w-0"
          style={{ color: 'var(--c-muted)' }}
        >
          <span className="shrink-0 font-medium">No plan</span>
          <span data-thread-group-count="" className="shrink-0 font-mono" style={{ color: 'var(--c-subtle)' }}>
            {g.count}
          </span>
        </div>
      )}
      <div
        data-thread-group-rail={artifact ? '' : undefined}
        className={artifact ? 'ml-3.5' : undefined}
        style={artifact ? { borderLeft: '1px solid var(--c-hair)' } : undefined}
      >
        {g.families.map((f) => (
          <div key={f.caller.thread.id} data-thread-family={f.caller.thread.id}>
            {row(f.caller)}
            {f.delegated.length > 0 && (
              <div data-thread-family-nested="" className="ml-5" style={{ borderLeft: '1px solid var(--c-hair)' }}>
                {f.delegated.map((d) => (
                  <div key={d.thread.id} className="relative">
                    <span
                      data-thread-connector=""
                      aria-hidden="true"
                      className="absolute"
                      style={{ left: 0, top: 15, width: 8, borderTop: '1px solid var(--c-hair)' }}
                    />
                    {row(d)}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ThreadListRow({
  entry,
  active,
  onSelect,
  onDelete,
}: {
  entry: ThreadListRowEntry;
  active: boolean;
  onSelect(id: string): void;
  onDelete(id: string): void;
}) {
  const t = entry.thread;
  const foreign = entry.foreignArtifact;
  // M53 (`d9gykwf8`): one status icon at the start of the row, before the
  // title. 2.2.8: no row decoration by kind — the list holds `agent` threads only.
  const shellIcon = <ThreadStatusIcon status={shellThreadRowStatus(t)} />;
  return (
    <div
      data-thread-kind={t.kind ?? 'agent'}
      data-thread-row={t.id}
      data-thread-row-nested={entry.nested ? '' : undefined}
      data-active={active ? 'true' : undefined}
      className="w-full text-left px-3 py-2 flex items-start gap-2 transition"
      style={{ background: active ? 'var(--c-accent-soft)' : 'transparent' }}
    >
      {shellIcon}
      <button onClick={() => onSelect(t.id)} className="flex-1 min-w-0 text-left">
        <div className="flex items-center gap-1.5 min-w-0">
          <div
            className="text-[12.5px] truncate"
            style={{ fontWeight: active ? 600 : 500, color: 'var(--c-ink)' }}
          >
            {t.title ?? '(untitled)'}
          </div>
          {t.planMode && (
            <span
              data-thread-row-plan=""
              className="shrink-0 px-1 rounded text-[9.5px] font-mono uppercase tracking-wider"
              style={{ background: 'var(--c-accent-soft)', color: 'var(--c-accent)' }}
            >
              Plan
            </span>
          )}
        </div>
        <div
          className="text-[10.5px] font-mono flex items-center gap-2 min-w-0 whitespace-nowrap" 
          style={{ color: 'var(--c-subtle)' }}
        >
          <span>{formatRelative(t.listedAt)}</span>
          <span>·</span>
          <span>{t.messageCount} msgs</span>
          {foreign && (
            <>
              <span>·</span>
              {/* M53 (`d9gykwf8`): the artifact's file name, muted, only on a row that
                  does not stand in that artifact's group — in practice a delegated row
                  under a caller of another group. The pointer has no FK: just the name. */}
              <span
                {...{ [ARTIFACT_PATH_ATTR[foreign.kind]]: '' }}
                className="truncate"
                title={foreign.path}
                style={{ color: 'var(--c-muted)' }}
              >
                {planFileName(foreign.path)}
              </span>
            </>
          )}
          {t.delegatedBy && !entry.nested && (
            <>
              <span>·</span>
              {/* M53 (`d9gykwf8`): a delegated thread not standing under its caller
                  names its delegator, muted; „deleted thread” once the caller is
                  gone. Not a link — the row is. */}
              <DelegatedByLabel marker={t.delegatedBy} className="truncate" />
            </>
          )}
        </div>
      </button>
      <button
        onClick={async (e) => {
          e.stopPropagation();
          const ok = await confirmDestructive('thread-delete', {
            title: 'Delete conversation?',
            body: `Delete "${t.title ?? t.id}"? Message history cannot be recovered.`,
            confirmLabel: 'Delete',
          });
          if (ok) onDelete(t.id);
        }}
        className="p-0.5 opacity-60 hover:opacity-100"
        title="Delete thread"
      >
        <Trash2 size={11} />
      </button>
    </div>
  );
}

// --- Model settings popover ---

interface ModelSettingsPopoverProps {
  /** Selectable models from GET /api/chat/config, rendered in exactly this order. */
  models: ChatModelInfo[];
  defaultModel: string | null;
  model: ChatModel | null;
  setModel(m: ChatModel, adaptive?: boolean): void;
  /** The shown level; `null` while the config (and its `defaultEffort`) is loading. */
  thinking: ChatThinking | null;
  setThinking(t: ChatThinking): void;
  planMode: boolean;
  setPlanMode(v: boolean): void;
  currentPage: string | null;
  /** M05 session-lock: true once the active thread has a session (`lastSessionId != null`). */
  sessionLocked: boolean;
  /** Locked fields declared by the adapter package (served via GET /api/chat/config). */
  resumeConstraints: SessionResumeConstraint[];
  /** Whether `probeToolGating` confirmed both plan-mode deny-groups are enforceable. */
  /** `undefined` = enforceability not confirmed yet (config loading). */
  planModeEnforceable: boolean | undefined;
  /**
   * 2.1.89 (M53 `fpo8oq66`, `64xb1u7b`) — the posture of the thread value's row,
   * from `ChatThread.planPosture` (never from the slug). `unavailable` = the value
   * does not know plan mode: the toggle is NOT rendered (absent, not greyed out).
   * `undefined` (no thread yet) behaves as the postures that know plan mode.
   */
  planPosture?: ChatPlanPosture;
  onClose(): void;
}

function ModelSettingsPopover({ models, defaultModel, model, setModel, thinking, setThinking, planMode, setPlanMode, currentPage, sessionLocked, resumeConstraints, planModeEnforceable, planPosture, onClose }: ModelSettingsPopoverProps) {
  const planModeKnown = planPosture !== 'unavailable';
  // Rendered exactly as served — no sorting, no filtering. A session-locked thread
  // pinned to an alias the server no longer lists shows that alias too (locked), so
  // the popover never displays a substitute for the thread's real model.
  const rows: Array<{ id: ChatModel; adaptive?: boolean; label: string; sub: string }> =
    models.map((m) => ({
      id: m.alias,
      adaptive: m.adaptive,
      label: modelDisplayLabel(m.alias),
      sub: [
        m.adaptive ? 'Adaptive reasoning' : 'Fixed thinking budget',
        ...(m.alias === defaultModel ? ['default'] : []),
        `${formatContextWindow(m.contextWindow)} ctx`,
      ].join(' · '),
    }));
  if (model && !models.some((m) => m.alias === model)) {
    rows.push({ id: model, label: modelDisplayLabel(model), sub: 'No longer offered · start a new conversation' });
  }
  const selected = models.find((m) => m.alias === model);
  // 'Max' reasoning effort is adaptive-models only — the class comes from the payload.
  // 2.1.108 (M53 `fpo8oq66`): 'Off' is NOT offered for an `adaptive: true` model — the
  // server refuses `effort: off` for it before dispatch.
  const levels: Array<{ id: ChatThinking; label: string }> = [
    ...(selected?.adaptive ? [] : [{ id: 'off' as ChatThinking, label: 'Off' }]),
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    ...(selected?.adaptive ? [{ id: 'max' as ChatThinking, label: 'Max' }] : []),
  ];

  // M05 session-lock: model + reasoning fields freeze once the thread has a session.
  // Locked paths come from the adapter package (via /api/chat/config), not hardcoded, so
  // new immutable fields in the package lock automatically. Plan Mode stays mutable per-turn.
  const constraints = sessionLocked ? resumeConstraints : [];
  const lockFor = (path: string) => constraints.find((c) => c.path === path);
  const modelLock = lockFor('model');
  const thinkingLock =
    lockFor('architectureConfig.claude_thinking') ??
    lockFor('architectureConfig.claude_thinking_budget') ??
    lockFor('architectureConfig.claude_effort');

  return (
    <div
      className="absolute z-40 rounded-lg shadow-2xl"
      style={{
        bottom: 56,
        right: 8,
        width: 280,
        background: 'var(--c-card)',
        border: '1px solid var(--c-hair-strong)',
      }}
    >
      <div
        className="px-3 py-2 text-[10.5px] font-mono uppercase tracking-wider flex items-center gap-1.5"
        style={{ color: 'var(--c-subtle)', borderBottom: '1px solid var(--c-hair)' }}
      >
        <Cpu size={11} /> Agent settings
        <span className="flex-1" />
        <kbd>esc</kbd>
        <button
          onClick={onClose}
          aria-label="Close"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 20,
            height: 20,
            borderRadius: 4,
            color: 'var(--c-muted)',
          }}
        >
          <X size={12} />
        </button>
      </div>

      <div className="p-2.5">
        {sessionLocked && (modelLock || thinkingLock) && (
          <div
            className="text-[10.5px] mb-2 px-2 py-1 rounded-md"
            style={{ color: 'var(--c-muted)', background: 'var(--c-panel)', border: '1px solid var(--c-hair)' }}
          >
            Model & reasoning are locked for this session. Start a new conversation to change them.
          </div>
        )}
        <div
          className="text-[10.5px] uppercase tracking-wider font-mono mb-1.5"
          style={{ color: 'var(--c-subtle)' }}
        >
          Model
        </div>
        <div className="space-y-1 mb-3">
          {rows.map((m) => {
            const active = model === m.id;
            const retired = m.adaptive === undefined;
            return (
              <button
                key={m.id}
                onClick={() => { if (!modelLock && !retired) setModel(m.id, m.adaptive); }}
                disabled={Boolean(modelLock) || retired}
                title={modelLock?.reason}
                className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-md disabled:cursor-not-allowed"
                style={{
                  background: active ? 'var(--c-accent-soft)' : 'var(--c-panel)',
                  border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-hair)'}`,
                  opacity: modelLock && !active ? 0.4 : 1,
                }}
              >
                <span
                  className="rounded-full"
                  style={{
                    width: 8,
                    height: 8,
                    background: active ? 'var(--c-accent)' : 'var(--c-hair-strong)',
                  }}
                />
                <span className="flex-1 min-w-0">
                  <div className="text-[12.5px] font-medium" style={{ color: 'var(--c-ink)' }}>
                    {m.label}
                  </div>
                  <div className="text-[10.5px]" style={{ color: 'var(--c-subtle)' }}>
                    {m.sub}
                  </div>
                </span>
              </button>
            );
          })}
        </div>

        <div
          className="text-[10.5px] uppercase tracking-wider font-mono mb-1.5"
          style={{ color: 'var(--c-subtle)' }}
        >
          Thinking level
          {selected?.adaptive && thinking !== 'off' && (
            <span className="ml-2 normal-case" style={{ color: 'var(--c-muted)' }}>
              (uses adaptive thinking; level sets reasoning effort)
            </span>
          )}
        </div>
        <div className="flex gap-1">
          {levels.map((l) => {
            const active = thinking === l.id;
            return (
              <button
                key={l.id}
                onClick={() => { if (!thinkingLock) setThinking(l.id); }}
                disabled={Boolean(thinkingLock)}
                title={thinkingLock?.reason}
                className="flex-1 px-2 py-1 rounded-md text-[11.5px] font-medium disabled:cursor-not-allowed"
                style={{
                  background: active ? 'var(--c-accent)' : 'var(--c-panel)',
                  color: active ? '#fff' : 'var(--c-ink)',
                  border: `1px solid ${active ? 'var(--c-accent)' : 'var(--c-hair-strong)'}`,
                  opacity: thinkingLock && !active ? 0.4 : 1,
                }}
              >
                {l.label}
              </button>
            );
          })}
        </div>

        {planModeKnown && (<>
        <div
          className="text-[10.5px] uppercase tracking-wider font-mono mb-1.5 mt-3"
          style={{ color: 'var(--c-subtle)' }}
        >
          Plan mode
        </div>
        {/* 0.2.50: the toggle is only offered once the pre-dispatch probe has
            confirmed BOTH preset deny-groups are enforceable here. Where they are
            not, `planMode: true` would make the next turn refuse to start
            (TOOL_POLICY_REFUSED), so a switch that only breaks the turn is worse
            than no switch. Switching it OFF is always allowed: an unconfirmed
            (or unenforceable) state must never trap a thread in plan mode. */}
        <button
          onClick={() => { if (planModeEnforceable || planMode) setPlanMode(!planMode); }}
          disabled={!planModeEnforceable && !planMode}
          title={
            planModeEnforceable
              ? undefined
              : planModeEnforceable === undefined
                ? 'Checking whether plan mode can be enforced…'
                : 'This agent architecture cannot enforce the file-write and shell restrictions plan mode requires'
          }
          className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-md disabled:cursor-not-allowed"
          style={{
            background: planMode ? 'var(--c-accent-soft)' : 'var(--c-panel)',
            border: `1px solid ${planMode ? 'var(--c-accent)' : 'var(--c-hair)'}`,
            opacity: planModeEnforceable || planMode ? 1 : 0.5,
          }}
        >
          <span
            className="rounded-full inline-flex items-center justify-center"
            style={{
              width: 18,
              height: 18,
              background: planMode ? 'var(--c-accent)' : 'var(--c-hair-strong)',
              color: '#fff',
            }}
          >
            <ClipboardList size={11} />
          </span>
          <span className="flex-1 min-w-0">
            <div className="text-[12.5px] font-medium" style={{ color: 'var(--c-ink)' }}>
              {planMode ? 'Plan mode ON' : 'Plan mode OFF'}
            </div>
            <div className="text-[10.5px]" style={{ color: 'var(--c-subtle)' }}>
              {planModeEnforceable
                ? 'Narrows the tools the agent gets — a strong signal, not a read-only guarantee'
                : planModeEnforceable === undefined
                  ? 'Checking availability…'
                  : 'Unavailable — not enforceable on this architecture'}
            </div>
          </span>
        </button>
        </>)}

        <div
          className="flex items-center gap-1.5 mt-3 text-[11px]"
          style={{ color: 'var(--c-muted)' }}
        >
          <FileText size={10} />
          <span className="flex-1 truncate">
            {currentPage ? `Page "${currentPage}" attached` : 'No page context'}
          </span>
        </div>
      </div>
    </div>
  );
}

// --- Helpers ---

/** The file name of a plan pointer (`plans`-root-relative path). */
function planFileName(planPath: string): string {
  const parts = planPath.split('/');
  return parts[parts.length - 1] || planPath;
}

/** The bar's icon, by artifact kind (a kind with no icon of its own gets the plain file one). */
function ContextLinkIcon({ kind }: { kind: string }) {
  const style = { color: 'var(--c-accent)', flexShrink: 0 } as const;
  if (kind === 'plan') return <ClipboardList size={11} style={style} />;
  if (kind === 'patch') return <FileWarning size={11} style={style} />;
  return <FileText size={11} style={style} />;
}

function ContextLinkBar({
  icon,
  label,
  badge,
  title,
  onClick,
  missing = false,
  blocksTurn = false,
}: {
  icon: ReactNode;
  label: string;
  badge?: ReactNode;
  title: string;
  onClick: () => void;
  /** M36 `m36bind01`: the artifact is gone — the bar is the missing-artifact banner. */
  missing?: boolean;
  /** The row's anchoring is required: the thread takes no new turn until the file is back. */
  blocksTurn?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      data-testid="context-link-bar"
      {...(missing ? { role: 'alert', 'data-missing-artifact': blocksTurn ? 'blocks-turns' : 'turns' } : {})}
      className="mb-2 w-full inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono btn-ghost min-w-0 transition-colors"
      style={{ border: `1px solid ${missing ? 'var(--c-hair-strong)' : 'var(--c-hair)'}` }}
      title={title}
    >
      {icon}
      <span
        className="truncate min-w-0 whitespace-nowrap overflow-hidden"
        style={{ color: 'var(--c-ink)' }}
      >
        {label}
      </span>
      {badge}
    </button>
  );
}

// 0.1.96 multiroot renamed the page-viewing route `/pages/$` → `/space/$rootId/$`
// (legacy `/pages/$` is now only a redirect stub with no `rootId` param). Keying on
// `params.rootId` selects the live space route and yields both the root and the path.
function useCurrentPage(): { rootId: string; path: string } | null {
  const matches = useMatches();
  return useMemo(() => {
    for (let i = matches.length - 1; i >= 0; i--) {
      const m = matches[i];
      if (!m) continue;
      const params = m.params as { _splat?: string; rootId?: string } | undefined;
      if (m.routeId?.includes('$rootId') && params?.rootId && params?._splat)
        return { rootId: params.rootId, path: params._splat };
    }
    return null;
  }, [matches]);
}
