/**
 * 2.1.88 (M53 `64xb1u7b`) — the artifact link of the bar above the composer is
 * decided by the thread value's ROW of the project registry (`Wątek` column),
 * and its label by the artifact kind of that column. The rows here are the
 * ones the server derives from the real registry (`GET /api/config`).
 */
import { describe, expect, it } from 'vitest';
import { contextLinkBlocksTurns, contextLinkLabel, contextLinkOf } from './contextLinkBar.js';
import { contextTypeShellRowsFor } from '../../server/services/chat-context.js';
import type { ContextTypeShellRow } from '../../shared/context-type-shell.js';

const ROWS = contextTypeShellRowsFor({ has: () => true });

describe('composer artifact link bar by registry row (2.1.88)', () => {
  it('[ac:ac-belka-context-link-nad-composerem-pok] the link is the artifact the row\'s `Wątek` column names, labelled by its kind', () => {
    // The registry rows as the server hands them.
    expect(ROWS.find((r) => r.value === 'chat')?.thread).toEqual({ column: 'plan_path', artifactKind: 'plan', anchoring: 'optional' });
    expect(ROWS.find((r) => r.value === 'codebase_chat')?.thread).toEqual({ column: 'brief_path', artifactKind: 'brief', anchoring: 'optional' });
    expect(ROWS.find((r) => r.value === 'patch')?.thread).toEqual({ column: 'patch_path', artifactKind: 'patch', anchoring: 'required' });

    expect(contextLinkOf({ contextType: 'chat', planPath: 'p.md' }, ROWS)).toEqual({ kind: 'plan', column: 'plan_path', path: 'p.md', anchoring: 'optional' });
    expect(contextLinkOf({ contextType: 'codebase_chat', briefPath: 'b.md' }, ROWS)).toEqual({ kind: 'brief', column: 'brief_path', path: 'b.md', anchoring: 'optional' });
    expect(contextLinkOf({ contextType: 'patch', patchPath: 'x.md' }, ROWS)).toEqual({ kind: 'patch', column: 'patch_path', path: 'x.md', anchoring: 'required' });
    // The row's column, not whatever else the thread carries.
    expect(contextLinkOf({ contextType: 'codebase_chat', briefPath: 'b.md', planPath: 'p.md' }, ROWS)?.column).toBe('brief_path');
    // A value this file names nowhere: its row alone decides, the label from the kind.
    const review: ContextTypeShellRow = {
      value: 'review',
      thread: { column: 'patch_path', artifactKind: 'patch', anchoring: 'optional' },
      shell: 'overlay',
    };
    const link = contextLinkOf({ contextType: 'review', patchPath: 'd.md' }, [...ROWS, review]);
    expect(link).toEqual({ kind: 'patch', column: 'patch_path', path: 'd.md', anchoring: 'optional' });
    expect(contextLinkLabel(link!, 'Drift fix')).toBe('Patch: Drift fix');
    expect(contextLinkLabel(link!, null)).toBe('Patch: d');
  });

  it('[ac:ac-belka-context-link-nie-renderuje-sie] no link in a thread whose value has `Wątek: —` (pages_reader), even with a plan on the thread; none for a value with no row, nor for a thread without the artifact', () => {
    expect(ROWS.find((r) => r.value === 'pages_reader')?.thread).toBeNull();
    expect(contextLinkOf({ contextType: 'pages_reader', planPath: 'p.md' }, ROWS)).toBeNull();
    expect(contextLinkOf({ contextType: 'unknown', planPath: 'p.md', briefPath: 'b.md' }, ROWS)).toBeNull();
    expect(contextLinkOf({ contextType: 'chat', planPath: null }, ROWS)).toBeNull();
    // Registry not read yet: the shell does not know the value.
    expect(contextLinkOf({ contextType: 'chat', planPath: 'p.md' }, undefined)).toBeNull();
  });
});

/**
 * 2.2.8 (M36 `m36bind01`, criterion 6-01) — the one vanish rule: a missing
 * artifact turns the bar into the missing-artifact banner for any subject; the
 * banner's state is the row's `Wątek` column (kind, anchoring) and the absence.
 */
describe('missing-artifact banner by registry row (2.2.8)', () => {
  it('a moved or deleted plan, brief or patch shows the banner; only required anchoring (patch) says turns are blocked', () => {
    const plan = contextLinkOf({ contextType: 'chat', planPath: 'gone.md' }, ROWS)!;
    const brief = contextLinkOf({ contextType: 'codebase_chat', briefPath: 'gone.md' }, ROWS)!;
    const patch = contextLinkOf({ contextType: 'patch', patchPath: 'gone.md' }, ROWS)!;

    expect(contextLinkLabel(plan, 'Cleanup', true)).toBe('Plan not found (moved or deleted)');
    expect(contextLinkLabel(brief, 'Release notes', true)).toBe('Brief not found (moved or deleted)');
    expect(contextLinkLabel(patch, 'Drift fix', true)).toBe(
      'Patch not found (moved or deleted) — no new turn until the file is back',
    );

    expect(contextLinkBlocksTurns(plan, true)).toBe(false);
    expect(contextLinkBlocksTurns(brief, true)).toBe(false);
    expect(contextLinkBlocksTurns(patch, true)).toBe(true);
    // The file is back: no banner, the thread turns again.
    expect(contextLinkBlocksTurns(patch, false)).toBe(false);
    expect(contextLinkLabel(patch, 'Drift fix', false)).toBe('Patch: Drift fix');
  });

  it('the block follows the row\'s anchoring, not the subject', () => {
    const optionalPatch: ContextTypeShellRow = {
      value: 'review',
      thread: { column: 'patch_path', artifactKind: 'patch', anchoring: 'optional' },
      shell: 'overlay',
    };
    const link = contextLinkOf({ contextType: 'review', patchPath: 'gone.md' }, [...ROWS, optionalPatch])!;
    expect(contextLinkBlocksTurns(link, true)).toBe(false);
    expect(contextLinkLabel(link, null, true)).toBe('Patch not found (moved or deleted)');
  });
});
