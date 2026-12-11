import type { ChatThreadMeta } from '../../shared/entities.js';
import { parseServerTime } from '../lib/server-time.js';

/**
 * M53 (`2xghiewo` „Kolejność i grupy”): the light date headers of the thread
 * list, counted in the browser's time zone from the row's `updatedAt` —
 * „Today”, „Yesterday”, „Previous 7 days”, „Previous 30 days”, then the month
 * name, with the year for previous years. `updatedAt` is a server stamp
 * (SQLite `datetime('now')` is UTC without a zone), so it is parsed with
 * `parseServerTime`, never `new Date` directly.
 */
export function threadDateGroup(updatedAt: string, now: Date = new Date()): string {
  const ms = parseServerTime(updatedAt);
  if (ms === null) return 'Older';
  const at = new Date(ms);
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Calendar days between the two local dates (DST-safe: rounded, not floored).
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days <= 7) return 'Previous 7 days';
  if (days <= 30) return 'Previous 30 days';
  const month = at.toLocaleString('en-US', { month: 'long' });
  return at.getFullYear() === now.getFullYear() ? month : `${month} ${at.getFullYear()}`;
}

export interface ThreadDateGroup {
  label: string;
  threads: ChatThreadMeta[];
}

/**
 * Splits the (already ordered, `updatedAt` descending) rows of every loaded
 * page into consecutive date groups. The rows of all pages are grouped as one
 * list, so a group stretched over several pages gets a single header.
 */
export function groupThreadsByDate(rows: ReadonlyArray<ChatThreadMeta>, now: Date = new Date()): ThreadDateGroup[] {
  // Keyed by label, in first-appearance order: one header per group even if a
  // refetch race leaves a row briefly out of order.
  const groups = new Map<string, ThreadDateGroup>();
  for (const t of rows) {
    const label = threadDateGroup(t.updatedAt, now);
    const group = groups.get(label);
    if (group) group.threads.push(t);
    else groups.set(label, { label, threads: [t] });
  }
  return [...groups.values()];
}
