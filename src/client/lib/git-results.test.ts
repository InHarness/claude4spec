/**
 * 2.1.10 (M28 8i5qf0xx "Okna" toast table, 846dmtbu "Stany") — the outcome of
 * every sync result. 2.1.158 (M28 rqw08s3l): the header git badge is gone, so
 * its fetch outcome and entry helpers are no longer tested here.
 */
import { describe, expect, it } from 'vitest';
import { BUSY_HINT, syncOutcome } from './git-results.js';

const sync = (over: Partial<Parameters<typeof syncOutcome>[0]>) =>
  syncOutcome({ status: 'up-to-date', paths: null, reason: null, message: null, ...over });

describe('sync results', () => {
  it('up-to-date → success toast, no reload', () => {
    expect(sync({})).toEqual({ toast: { variant: 'success', message: 'Already up to date' } });
  });
  it('fast-forwarded and merged → reload with "Updated from the remote"', () => {
    for (const status of ['fast-forwarded', 'merged'] as const) {
      expect(sync({ status })).toEqual({
        toast: { variant: 'success', message: 'Updated from the remote' },
        reload: true,
      });
    }
  });
  it('refusals are warning toasts with the spec texts', () => {
    expect(sync({ status: 'dirty-blocked', paths: ['a', 'b', 'c'] }).toast).toEqual({
      variant: 'warning',
      message: 'Commit your local changes to 3 files before syncing',
    });
    expect(sync({ status: 'diverged', reason: 'conflicts', paths: ['a', 'b'] }).toast).toEqual({
      variant: 'warning',
      message: 'Your branch and the remote have conflicting changes in 2 files — resolve them in a terminal',
    });
    expect(sync({ status: 'diverged', reason: 'releases-on-both-sides' }).toast).toEqual({
      variant: 'warning',
      message: 'New releases exist both locally and on the remote — sync in a terminal',
    });
  });
  it('error → error toast; busy → entry hint', () => {
    expect(sync({ status: 'error', message: 'fatal: boom' }).toast).toEqual({ variant: 'error', message: 'fatal: boom' });
    expect(sync({ status: 'busy' })).toEqual({ entryHint: BUSY_HINT });
  });
});
