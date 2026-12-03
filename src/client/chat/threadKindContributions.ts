import type { ComponentType } from 'react';
import type { ChatThread, ThreadKind } from '../../shared/entities.js';

/**
 * M53 (`9fg6yjcp`, `m7finw6e`) — the two contribution points of the `Overlay
 * czatu` slot, keyed by thread kind.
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
 *
 * A module fills them with one row here, whose `kind` is its visibility
 * condition. No kind other than `agent` contributes yet; a thread of a kind
 * without a row gets an empty panel body under the header.
 */
export interface ThreadKindContributionProps {
  thread: ChatThread;
}

export interface ThreadKindContribution {
  /** The thread kind the row is visible for — never `agent`, which the shell composes itself. */
  kind: Exclude<ThreadKind, 'agent'>;
  PanelBody?: ComponentType<ThreadKindContributionProps>;
  RowDecoration?: ComponentType<ThreadKindContributionProps>;
}

/** The contribution rows of the `Overlay czatu` slot, one per non-`agent` thread kind. */
export const THREAD_KIND_CONTRIBUTIONS: readonly ThreadKindContribution[] = [];

/** The contribution row of a thread kind; `null` for `agent` and for a kind no module fills. */
export function threadKindContribution(
  kind: ThreadKind,
  rows: readonly ThreadKindContribution[] = THREAD_KIND_CONTRIBUTIONS,
): ThreadKindContribution | null {
  if (kind === 'agent') return null;
  return rows.find((r) => r.kind === kind) ?? null;
}
