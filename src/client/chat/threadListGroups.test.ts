/**
 * Date groups of the thread list: `updatedAt` from SQLite `datetime('now')`
 * is UTC without a zone, so a thread touched just after local midnight must
 * land in „Today”, not „Yesterday”.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { threadDateGroup } from './threadListGroups.js';

describe('threadDateGroup in TZ=Europe/Warsaw', () => {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.TZ;
    process.env.TZ = 'Europe/Warsaw';
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });

  // 2026-12-11 10:00 in Warsaw (UTC+1).
  const now = () => new Date(Date.UTC(2026, 11, 11, 9, 0, 0));

  it('puts a SQLite stamp from 00:30 local today (23:30 UTC yesterday) in Today', () => {
    expect(threadDateGroup('2026-12-10 23:30:00', now())).toBe('Today');
  });

  it('puts the same instant as zoned ISO in Today', () => {
    expect(threadDateGroup('2026-12-10T23:30:00Z', now())).toBe('Today');
  });

  it('puts a SQLite stamp from 23:30 local yesterday in Yesterday', () => {
    expect(threadDateGroup('2026-12-10 22:30:00', now())).toBe('Yesterday');
  });

  it('falls back to Older for an unparsable stamp', () => {
    expect(threadDateGroup('nonsense', now())).toBe('Older');
    expect(threadDateGroup('', now())).toBe('Older');
  });
});
