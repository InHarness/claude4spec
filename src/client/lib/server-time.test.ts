/**
 * The shared server-time module: SQLite `datetime('now')` stamps (no `T`, no
 * zone, UTC) and zoned ISO stamps mean the same instant in every viewer zone,
 * and nothing renders `NaN` / `Invalid Date`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatRelative, formatServerDate, parseServerTime } from './server-time.js';

/** 2026-12-10 23:30:00 UTC — already 12-11 in Warsaw, still 12-10 in New York. */
const T0 = Date.UTC(2026, 11, 10, 23, 30, 0);
const SQLITE = '2026-12-10 23:30:00';
const SQLITE_FRACTION = '2026-12-10 23:30:00.250';
const ISO_Z = '2026-12-10T23:30:00Z';
const ISO_PLUS_ONE = '2026-12-11T00:30:00+01:00';
const BAD = ['', null, undefined, 'nonsense'] as const;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

for (const zone of ['Europe/Warsaw', 'America/New_York']) {
  describe(`server-time in TZ=${zone}`, () => {
    let previous: string | undefined;
    beforeAll(() => {
      previous = process.env.TZ;
      process.env.TZ = zone;
    });
    afterAll(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });

    it('runs in the zone it names', () => {
      // 23:30 UTC is past midnight in Warsaw and the evening before in New York.
      expect(new Date(T0).getDate()).toBe(zone === 'Europe/Warsaw' ? 11 : 10);
    });

    describe('parseServerTime', () => {
      it('reads a SQLite stamp as UTC, not local time', () => {
        expect(parseServerTime(SQLITE)).toBe(T0);
      });
      it('reads a SQLite stamp with a fraction as UTC', () => {
        expect(parseServerTime(SQLITE_FRACTION)).toBe(T0 + 250);
      });
      it('passes zoned ISO stamps through', () => {
        expect(parseServerTime(ISO_Z)).toBe(T0);
        expect(parseServerTime(ISO_PLUS_ONE)).toBe(T0);
      });
      it('returns null for empty, missing and unparseable values', () => {
        for (const v of BAD) expect(parseServerTime(v)).toBeNull();
      });
    });

    describe('formatRelative', () => {
      it('gives the same answer for every input shape of one instant', () => {
        const now = T0 + 5 * MIN;
        for (const v of [SQLITE, SQLITE_FRACTION, ISO_Z, ISO_PLUS_ONE]) {
          expect(formatRelative(v, now)).toBe('5m ago');
        }
      });
      it('walks just now → minutes → hours → days, flooring each unit', () => {
        expect(formatRelative(SQLITE, T0)).toBe('just now');
        expect(formatRelative(SQLITE, T0 + 59_000)).toBe('just now');
        expect(formatRelative(SQLITE, T0 + MIN)).toBe('1m ago');
        expect(formatRelative(SQLITE, T0 + 59 * MIN + 59_000)).toBe('59m ago');
        expect(formatRelative(SQLITE, T0 + HOUR)).toBe('1h ago');
        expect(formatRelative(SQLITE, T0 + 119 * MIN)).toBe('1h ago');
        expect(formatRelative(SQLITE, T0 + 23 * HOUR)).toBe('23h ago');
        expect(formatRelative(SQLITE, T0 + DAY)).toBe('1d ago');
        expect(formatRelative(SQLITE, T0 + 29 * DAY)).toBe('29d ago');
      });
      it('reads a time a hair in the future as just now', () => {
        expect(formatRelative(SQLITE, T0 - 2_000)).toBe('just now');
      });
      it('switches to the local date from 30 days on', () => {
        const out = formatRelative(SQLITE, T0 + 30 * DAY);
        expect(out).toBe(new Date(T0).toLocaleDateString());
        expect(out).not.toMatch(/NaN|Invalid/);
      });
      it('does not depend on the real clock', () => {
        expect(formatRelative(ISO_Z, T0 + 3 * HOUR)).toBe('3h ago');
      });
      it('honours the explicit options', () => {
        expect(formatRelative(SQLITE, T0 + 42_000, { seconds: true })).toBe('42s ago');
        expect(formatRelative(SQLITE, T0 + 2 * DAY, { absoluteAfterDays: 1 })).toBe(
          new Date(T0).toLocaleDateString(),
        );
        expect(formatRelative(SQLITE, T0 + 2 * DAY, { absoluteAfterDays: 1, absolute: 'datetime' })).toBe(
          new Date(T0).toLocaleString(),
        );
        expect(formatRelative(SQLITE, T0 + 400 * DAY, { absoluteAfterDays: Infinity })).toBe('400d ago');
      });
      it('renders empty, missing and unparseable values as the fallback, never NaN', () => {
        for (const v of BAD) {
          expect(formatRelative(v, T0)).toBe('');
          expect(formatRelative(v, T0, { fallback: 'unknown' })).toBe('unknown');
        }
      });
    });

    describe('formatServerDate', () => {
      it('shows the UTC instant as a local date in the viewer zone', () => {
        const expected = new Date(T0).toLocaleDateString();
        for (const v of [SQLITE, SQLITE_FRACTION, ISO_Z, ISO_PLUS_ONE]) {
          expect(formatServerDate(v)).toBe(expected);
        }
      });
      it('adds the time of day on request', () => {
        expect(formatServerDate(SQLITE, { time: true })).toBe(new Date(T0).toLocaleString());
        expect(formatServerDate(ISO_PLUS_ONE, { time: true })).toBe(new Date(T0).toLocaleString());
      });
      it('renders empty, missing and unparseable values as the fallback, never Invalid Date', () => {
        for (const v of BAD) {
          expect(formatServerDate(v)).toBe('');
          expect(formatServerDate(v, { time: true, fallback: '—' })).toBe('—');
        }
      });
    });
  });
}
