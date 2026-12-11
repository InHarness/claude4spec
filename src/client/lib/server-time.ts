/**
 * Server timestamps on the client, in one place.
 *
 * The server hands times out in two shapes: SQLite's `datetime('now')` raw —
 * `YYYY-MM-DD HH:MM:SS[.fff]`, UTC with no `T` and no zone — and ISO strings
 * that already carry their zone (`…Z`, `…+01:00`). `Date.parse` reads the
 * first shape as LOCAL time, which shifts every such stamp by the viewer's
 * offset. Everything here goes through `parseServerTime`, so both shapes mean
 * the same instant in every time zone, and nothing ever renders `NaN` or
 * `Invalid Date`: an unparseable value yields the caller's fallback.
 */

const SQLITE_UTC = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

/**
 * A server timestamp as epoch ms. SQLite's `datetime('now')` comes back raw —
 * `YYYY-MM-DD HH:MM:SS`, UTC with no `T` and no zone — and `Date.parse` would
 * read that as LOCAL time, so it is normalised to ISO UTC first. A value that
 * already carries `T` / a zone passes through as is. Unparseable → null.
 */
export function parseServerTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = SQLITE_UTC.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

export interface FormatRelativeOptions {
  /**
   * Under a minute: `false` (default) reads "just now"; `true` reads
   * "Xs ago" (the list views' older wording).
   */
  seconds?: boolean;
  /**
   * From this many days on the absolute date is shown instead of "Xd ago".
   * Default 30. `Infinity` never switches.
   */
  absoluteAfterDays?: number;
  /** The absolute form: `'date'` (default, `toLocaleDateString`) or `'datetime'` (`toLocaleString`). */
  absolute?: 'date' | 'datetime';
  /** What an empty or unparseable value renders as. Default `''`. */
  fallback?: string;
}

/**
 * A server time relative to `now`: "just now" / "5m ago" / "3h ago" /
 * "12d ago", and from 30 days on the local date. Units are floored (a 59-second
 * span is still "just now", 119 minutes is "1h ago"); a time a hair in the
 * future reads as "just now". An empty or unparseable value yields
 * `options.fallback` (default `''`), never `NaN` or `Invalid Date`.
 */
export function formatRelative(
  value: string | null | undefined,
  now: number = Date.now(),
  options: FormatRelativeOptions = {},
): string {
  const { seconds = false, absoluteAfterDays = 30, absolute = 'date', fallback = '' } = options;
  const ms = parseServerTime(value);
  if (ms === null) return fallback;
  const sec = Math.max(0, Math.floor((now - ms) / 1000));
  if (sec < 60) return seconds ? `${sec}s ago` : 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  if (days < absoluteAfterDays) return `${days}d ago`;
  const d = new Date(ms);
  return absolute === 'datetime' ? d.toLocaleString() : d.toLocaleDateString();
}

export interface FormatServerDateOptions {
  /** `true` adds the time of day (`toLocaleString`); default is the date alone (`toLocaleDateString`). */
  time?: boolean;
  /** What an empty or unparseable value renders as. Default `''`. */
  fallback?: string;
}

/**
 * A server time as a local date (or date and time with `time: true`), in the
 * viewer's zone and locale. An empty or unparseable value yields
 * `options.fallback` (default `''`), never `Invalid Date`.
 */
export function formatServerDate(
  value: string | null | undefined,
  options: FormatServerDateOptions = {},
): string {
  const { time = false, fallback = '' } = options;
  const ms = parseServerTime(value);
  if (ms === null) return fallback;
  const d = new Date(ms);
  return time ? d.toLocaleString() : d.toLocaleDateString();
}
