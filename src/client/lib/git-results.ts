import type { GitSyncResponse } from '../../shared/git.js';
import type { ToastVariant } from '../ui/events.js';

/**
 * 2.1.10 (M28 8i5qf0xx "Okna", 846dmtbu "Stany") — what each sync result
 * turns into. Pure: the caller (`git-sync-recover`) only executes the outcome
 * (toast / hint / reload), so the table of the spec lives in one place and is
 * tested without rendering.
 *
 * `busy` is a hint, never a window; `dirty-blocked` is a toast. 2.1.158 (M28
 * rqw08s3l): the header git badge is gone, and with it the fetch outcome and
 * the entry helpers (Sync count, tooltip, "Last fetched …").
 */

export const BUSY_HINT = 'A background task is running — try again in a moment';
export const SYNC_UPDATED_TOAST = { variant: 'success', message: 'Updated from the remote' } as const;

export interface GitUiOutcome {
  toast?: { variant: ToastVariant; message: string };
  /** Hint shown next to the control that started the operation. */
  entryHint?: string;
  /** HEAD changed — the initiating client reloads the project route (M31 ic35jwy6). */
  reload?: boolean;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function syncOutcome(r: GitSyncResponse): GitUiOutcome {
  switch (r.status) {
    case 'up-to-date':
      return { toast: { variant: 'success', message: 'Already up to date' } };
    case 'fast-forwarded':
    case 'merged':
      // Shown after the route reload (carried through it as a flash toast).
      return { toast: { ...SYNC_UPDATED_TOAST }, reload: true };
    case 'dirty-blocked':
      return {
        toast: {
          variant: 'warning',
          message: `Commit your local changes to ${plural(r.paths?.length ?? 0, 'file')} before syncing`,
        },
      };
    case 'diverged':
      return {
        toast: {
          variant: 'warning',
          message:
            r.reason === 'releases-on-both-sides'
              ? 'New releases exist both locally and on the remote — sync in a terminal'
              : `Your branch and the remote have conflicting changes in ${plural(r.paths?.length ?? 0, 'file')} — resolve them in a terminal`,
        },
      };
    case 'busy':
      return { entryHint: BUSY_HINT };
    case 'error':
      return { toast: { variant: 'error', message: r.message ?? 'Sync failed.' } };
    case 'skipped':
    case 'no-upstream':
      return {};
  }
}
