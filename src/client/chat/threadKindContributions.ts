import { createElement, type ComponentType, type ReactNode } from 'react';
import type { ChatThread, ThreadKind } from '../../shared/entities.js';
import { WorkflowThreadPanel } from '../components/workflow-runs/WorkflowThreadPanel.js';
import {
  WORKFLOW_RUNS_TAB_ID,
  WORKFLOW_RUNS_TAB_LABEL,
  WorkspaceWorkflowRunsTab,
} from '../components/workflow-runs/WorkspaceWorkflowRunsTab.js';
import { WorkflowRunScreen, WorkflowRunScreenTitle } from '../components/workflow-runs/WorkflowRunScreen.js';

/**
 * M53 (`9fg6yjcp`, `oder1nd8`, `m7finw6e`) — the two contribution points of
 * the `Overlay czatu` slot: the panel body, keyed by thread kind (below), and
 * the list tab, which is not (`ChatListTabContribution`).
 *
 * The shell branches on `ChatThread.kind` BEFORE it reaches for the
 * context-type registry row: kind `agent` keeps the conversation composition
 * (message list, annotation panel, bars, composer); every other kind gets the
 * shell header and, under it, the panel body contributed by the module that
 * brings that kind. The shell does not describe what a contribution renders —
 * that is the contributing module's fact.
 *
 * - `PanelBody` — everything under the header of an open thread of that kind,
 *   its input field and the route it writes to included, if the kind has one.
 *
 * 2.2.8: there is no list-row decoration by kind any more — the thread list
 * holds only `agent` threads (M53 `2xghiewo`).
 *
 * A module fills them with one row here, whose `kind` is its visibility
 * condition. A thread of a kind without a row gets an empty panel body under
 * the header.
 *
 * 2.1.114 (M66 `k4f5501k` „Sloty”): M66 fills the `workflow` kind — the panel
 * body of a workflow thread (the run's step tree, its sub-threads, the
 * `waiting` question with the answer field, „Resume” and „Stop”).
 */
export interface ThreadKindContributionProps {
  thread: ChatThread;
}

export interface ThreadKindContribution {
  /** The thread kind the row is visible for — never `agent`, which the shell composes itself. */
  kind: Exclude<ThreadKind, 'agent'>;
  PanelBody?: ComponentType<ThreadKindContributionProps>;
}

/** The contribution rows of the `Overlay czatu` slot, one per non-`agent` thread kind. */
export const THREAD_KIND_CONTRIBUTIONS: readonly ThreadKindContribution[] = [
  { kind: 'workflow', PanelBody: WorkflowThreadPanel },
];

/**
 * M53 (`oder1nd8`) — props of the body of a list tab's item screen.
 */
export interface ChatTabItemScreenProps {
  /** The key of the item open on the screen (`chatTabItem.key`). */
  itemKey: string;
  /**
   * Tells the shell the item is unknown (e.g. gone after F5); the overlay then
   * opens the list screen on the same tab.
   */
  onMissing(): void;
}

/**
 * M53 (`oder1nd8`) — the optional item screen of a contributed list tab: part of
 * the „Zakładka listy” point, not a point of its own. The shell sets the header
 * with the back arrow above it; the body, its data and actions are the
 * contributing module's.
 */
export interface ChatTabItemScreenContribution {
  Body: ComponentType<ChatTabItemScreenProps>;
  /** Title of the shell header for an item; omitted = the tab's label. */
  title?: (itemKey: string) => ReactNode;
  /** The module's visibility condition of the item screen; omitted = always visible. */
  visible?: () => boolean;
}

/**
 * M53 (`oder1nd8`, `dw2o8n3x`) — the second contribution point of the `Overlay
 * czatu` slot: a tab of the thread list screen, set in the header switcher next
 * to „Conversations”. It is NOT keyed by thread kind: a module fills it with a
 * row here and its own visibility condition (`visible`, always visible without
 * one). Its label and body are the contributing module's fact; so is its
 * optional item screen (`ItemScreen`), opened with `openTabItem(id, key)`.
 */
export interface ChatListTabContribution {
  /** Stable id, persisted as `chatListTab`; never `conversations`. */
  id: string;
  label: string;
  Body: ComponentType;
  /** The module's visibility condition; omitted = always visible. */
  visible?: () => boolean;
  /** The tab's item screen (`chatScreen` = `tab-item`); omitted = the tab has none. */
  ItemScreen?: ChatTabItemScreenContribution;
}

/**
 * The list-tab contribution rows of the `Overlay czatu` slot.
 *
 * 2.1.161 (M66 `k4f5501k` „Sloty”): M66 contributes „Workflow runs” — the
 * workflow runs of the whole workspace; always visible.
 * 2.2.8 (Brief §12.4): its item screen is the run screen (`WorkflowRunScreen`),
 * the header's title the run's workflow, status icon, state and time.
 */
export const CHAT_LIST_TAB_CONTRIBUTIONS: readonly ChatListTabContribution[] = [
  {
    id: WORKFLOW_RUNS_TAB_ID,
    label: WORKFLOW_RUNS_TAB_LABEL,
    Body: WorkspaceWorkflowRunsTab,
    ItemScreen: {
      Body: WorkflowRunScreen,
      title: (itemKey) => createElement(WorkflowRunScreenTitle, { itemKey }),
    },
  },
];

/** The contributed list tabs that are visible now, in registry order. */
export function chatListTabContributions(
  rows: readonly ChatListTabContribution[] = CHAT_LIST_TAB_CONTRIBUTIONS,
): readonly ChatListTabContribution[] {
  return rows.filter((r) => r.id !== 'conversations' && (r.visible ? r.visible() : true));
}

/**
 * The visible item screen of a contributed list tab; `null` when the tab is not
 * contributed (or not visible) or has no visible item screen — then the
 * `tab-item` screen falls back to the list.
 */
export function chatTabItemScreen(
  tab: string,
  rows: readonly ChatListTabContribution[] = CHAT_LIST_TAB_CONTRIBUTIONS,
): { tab: ChatListTabContribution; screen: ChatTabItemScreenContribution } | null {
  const row = chatListTabContributions(rows).find((r) => r.id === tab);
  const screen = row?.ItemScreen;
  if (!row || !screen || (screen.visible && !screen.visible())) return null;
  return { tab: row, screen };
}

/** The contribution row of a thread kind; `null` for `agent` and for a kind no module fills. */
export function threadKindContribution(
  kind: ThreadKind,
  rows: readonly ThreadKindContribution[] = THREAD_KIND_CONTRIBUTIONS,
): ThreadKindContribution | null {
  if (kind === 'agent') return null;
  return rows.find((r) => r.kind === kind) ?? null;
}
