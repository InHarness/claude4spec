import type { ComponentType, ReactNode } from 'react';
import type { ChatThread, ThreadKind } from '../../shared/entities.js';
import {
  WorkflowThreadPanel,
  WorkflowThreadRowDecoration,
  WorkflowThreadRowStatusIcon,
} from '../components/workflow-runs/WorkflowThreadPanel.js';
import {
  WORKFLOW_RUNS_TAB_ID,
  WORKFLOW_RUNS_TAB_LABEL,
  WorkspaceWorkflowRunsTab,
} from '../components/workflow-runs/WorkspaceWorkflowRunsTab.js';

/**
 * M53 (`9fg6yjcp`, `m7finw6e`) — the contribution points of the `Overlay
 * czatu` slot: two keyed by thread kind (below) and the list tab, which is not
 * (`ChatListTabContribution`).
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
 * - `RowDecoration` — what the thread-list row of that kind shows next to the
 *   title. Without it the row looks like a conversation row.
 * - `RowStatusIcon` — part of the row decoration: it may override the status
 *   icon at the start of the row (M53 `d9gykwf8`), since `isLive` of a thread
 *   of a kind other than `agent` is always false. It gets the icon the shell
 *   would show (`shellIcon`) and may render it back. Without it the row keeps
 *   the shell's icon.
 *
 * A module fills them with one row here, whose `kind` is its visibility
 * condition. A thread of a kind without a row gets an empty panel body under
 * the header.
 *
 * 2.1.114 (M66 `k4f5501k` „Sloty”): M66 fills the `workflow` kind — the panel
 * body of a workflow thread (the run's step tree, its sub-threads, the
 * `waiting` question with the answer field, „Resume” and „Stop”) and the
 * decoration of its row (workflow, input, state).
 */
export interface ThreadKindContributionProps {
  thread: ChatThread;
}

export interface ThreadKindRowStatusIconProps extends ThreadKindContributionProps {
  /** The status icon the shell would put at the start of the row. */
  shellIcon: ReactNode;
}

export interface ThreadKindContribution {
  /** The thread kind the row is visible for — never `agent`, which the shell composes itself. */
  kind: Exclude<ThreadKind, 'agent'>;
  PanelBody?: ComponentType<ThreadKindContributionProps>;
  RowDecoration?: ComponentType<ThreadKindContributionProps>;
  /** Overrides the status icon at the start of the row; see {@link ThreadKindRowStatusIconProps}. */
  RowStatusIcon?: ComponentType<ThreadKindRowStatusIconProps>;
}

/** The contribution rows of the `Overlay czatu` slot, one per non-`agent` thread kind. */
export const THREAD_KIND_CONTRIBUTIONS: readonly ThreadKindContribution[] = [
  {
    kind: 'workflow',
    PanelBody: WorkflowThreadPanel,
    RowDecoration: WorkflowThreadRowDecoration,
    RowStatusIcon: WorkflowThreadRowStatusIcon,
  },
];

/**
 * M53 (`oder1nd8`, `dw2o8n3x`) — the third contribution point of the `Overlay
 * czatu` slot: a tab of the thread list screen, set in the header switcher next
 * to „Conversations”. It is NOT keyed by thread kind: a module fills it with a
 * row here and its own visibility condition (`visible`, always visible without
 * one). Its label and body are the contributing module's fact.
 */
export interface ChatListTabContribution {
  /** Stable id, persisted as `chatListTab`; never `conversations`. */
  id: string;
  label: string;
  Body: ComponentType;
  /** The module's visibility condition; omitted = always visible. */
  visible?: () => boolean;
}

/**
 * The list-tab contribution rows of the `Overlay czatu` slot.
 *
 * 2.1.161 (M66 `k4f5501k` „Sloty”): M66 contributes „Workflow runs” — the
 * workflow runs of the whole workspace; always visible.
 */
export const CHAT_LIST_TAB_CONTRIBUTIONS: readonly ChatListTabContribution[] = [
  { id: WORKFLOW_RUNS_TAB_ID, label: WORKFLOW_RUNS_TAB_LABEL, Body: WorkspaceWorkflowRunsTab },
];

/** The contributed list tabs that are visible now, in registry order. */
export function chatListTabContributions(
  rows: readonly ChatListTabContribution[] = CHAT_LIST_TAB_CONTRIBUTIONS,
): readonly ChatListTabContribution[] {
  return rows.filter((r) => r.id !== 'conversations' && (r.visible ? r.visible() : true));
}

/** The contribution row of a thread kind; `null` for `agent` and for a kind no module fills. */
export function threadKindContribution(
  kind: ThreadKind,
  rows: readonly ThreadKindContribution[] = THREAD_KIND_CONTRIBUTIONS,
): ThreadKindContribution | null {
  if (kind === 'agent') return null;
  return rows.find((r) => r.kind === kind) ?? null;
}
