import { Loader2, MessageSquare } from 'lucide-react';
import type { ChatThreadMeta } from '../../shared/entities.js';

/**
 * M53 (`d9gykwf8` „Wiersz i ikona statusu”) — the status icon at the start of a
 * thread-list row, before the title. The first matching condition wins:
 *
 * - `awaitingInput` → a cloud with a question mark, hint „Needs input”;
 * - `isLive` → a round spinner, hint „Working”;
 * - `hasUnread` → a cloud with a dot, hint „Unread”;
 * - otherwise the plain cloud, without a hint.
 *
 * 2.2.8 (M53 `oder1nd8`): no row decoration by kind overrides it any more; a
 * contributed list tab uses the same icons in its own body.
 */
export type ThreadRowStatus = 'needs-input' | 'working' | 'unread' | 'idle';

export function shellThreadRowStatus(t: Pick<ChatThreadMeta, 'awaitingInput' | 'isLive' | 'hasUnread'>): ThreadRowStatus {
  if (t.awaitingInput) return 'needs-input';
  if (t.isLive) return 'working';
  if (t.hasUnread) return 'unread';
  return 'idle';
}

const HINT: Record<ThreadRowStatus, string | undefined> = {
  'needs-input': 'Needs input',
  working: 'Working',
  unread: 'Unread',
  idle: undefined,
};

/** One status icon; shared by the shell and by kind contributions overriding it. */
export function ThreadStatusIcon({ status }: { status: ThreadRowStatus }) {
  const hint = HINT[status];
  return (
    <span
      data-thread-row-status={status}
      title={hint}
      aria-label={hint}
      className="shrink-0 relative inline-flex items-center justify-center"
      style={{ width: 12, height: 12, marginTop: 2 }}
    >
      {status === 'working' ? (
        <Loader2 size={12} className="animate-spin" style={{ color: 'var(--c-accent)' }} />
      ) : (
        <>
          <MessageSquare
            size={12}
            style={{ color: status === 'idle' ? 'var(--c-muted)' : 'var(--c-accent)' }}
          />
          {status === 'unread' && (
            <span
              data-thread-row-status-dot=""
              className="absolute rounded-full"
              style={{ width: 4, height: 4, top: 3, left: 4, background: 'var(--c-accent)' }}
            />
          )}
          {status === 'needs-input' && (
            <span
              data-thread-row-status-question=""
              className="absolute font-mono font-bold leading-none"
              style={{ fontSize: 7, top: 1.5, left: 0, width: 12, textAlign: 'center', color: 'var(--c-accent)' }}
            >
              ?
            </span>
          )}
        </>
      )}
    </span>
  );
}
