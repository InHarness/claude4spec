import type { ChatThreadMeta } from '../../shared/entities.js';
import { parseServerTime } from '../lib/server-time.js';

/**
 * M53 (`rnubecji` „Kolejność i grupy”): the light date headers of the thread
 * list, counted in the browser's time zone from the row's `listedAt` —
 * „Today”, „Yesterday”, „Previous 7 days”, „Previous 30 days”, then the month
 * name, with the year for previous years. The stamp is parsed with
 * `parseServerTime` (it reads both zoned ISO and SQLite's zone-less UTC),
 * never `new Date` directly.
 */
export function threadDateGroup(listedAt: string, now: Date = new Date()): string {
  const ms = parseServerTime(listedAt);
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

export type ThreadArtifactKind = 'patch' | 'brief' | 'plan';

export interface ThreadArtifact {
  kind: ThreadArtifactKind;
  path: string;
}

/**
 * M53 (`rnubecji` „Grupa artefaktu”): the artifact of a row — `patchPath`,
 * else `briefPath`, else `planPath`. The order runs from the artifact that
 * sets the thread's context to the one that only binds to it: the patch
 * anchors the thread, the brief binds with the `codebase_chat` context, the
 * plan binds to a thread of any context.
 */
export function threadArtifact(t: Pick<ChatThreadMeta, 'patchPath' | 'briefPath' | 'planPath'>): ThreadArtifact | null {
  if (t.patchPath) return { kind: 'patch', path: t.patchPath };
  if (t.briefPath) return { kind: 'brief', path: t.briefPath };
  if (t.planPath) return { kind: 'plan', path: t.planPath };
  return null;
}

/** One entry of a date group: a plain row, or an artifact group with its rows. */
export type ThreadListItem =
  | { type: 'row'; thread: ChatThreadMeta }
  | { type: 'artifact'; key: string; artifact: ThreadArtifact; threads: ChatThreadMeta[] };

export interface ThreadDateGroup {
  label: string;
  /** Every row of the group, in list order. */
  threads: ChatThreadMeta[];
  /** The group's entries: artifact groups stand at the place of their newest row. */
  items: ThreadListItem[];
}

const listedMs = (t: ChatThreadMeta): number => parseServerTime(t.listedAt) ?? Number.NEGATIVE_INFINITY;

/**
 * Within one date group, rows of the same artifact kind and path stand
 * together once there are at least two of them; a single row of an artifact
 * stays a plain row. The artifact group takes the place of its newest row and
 * holds its rows by `listedAt` descending.
 */
export function groupThreadsByArtifact(rows: ReadonlyArray<ChatThreadMeta>): ThreadListItem[] {
  const byKey = new Map<string, { artifact: ThreadArtifact; threads: ChatThreadMeta[] }>();
  const keyOf = (t: ChatThreadMeta): string | null => {
    const a = threadArtifact(t);
    return a ? `${a.kind}:${a.path}` : null;
  };
  for (const t of rows) {
    const a = threadArtifact(t);
    if (!a) continue;
    const key = `${a.kind}:${a.path}`;
    const entry = byKey.get(key);
    if (entry) entry.threads.push(t);
    else byKey.set(key, { artifact: a, threads: [t] });
  }
  // Newest row of each group of two or more decides where the group stands.
  const newest = new Map<string, ChatThreadMeta>();
  for (const [key, entry] of byKey) {
    if (entry.threads.length < 2) continue;
    let best = entry.threads[0]!;
    for (const t of entry.threads) if (listedMs(t) > listedMs(best)) best = t;
    newest.set(key, best);
  }
  const items: ThreadListItem[] = [];
  for (const t of rows) {
    const key = keyOf(t);
    const anchor = key ? newest.get(key) : undefined;
    if (!key || !anchor) {
      items.push({ type: 'row', thread: t });
      continue;
    }
    if (anchor !== t) continue;
    const entry = byKey.get(key)!;
    // Stable sort: rows with equal `listedAt` keep their list order.
    const threads = [...entry.threads].sort((x, y) => listedMs(y) - listedMs(x));
    items.push({ type: 'artifact', key, artifact: entry.artifact, threads });
  }
  return items;
}

/**
 * Splits the (already ordered, `listedAt` descending) rows of every loaded
 * page into date groups, and the rows of each into artifact groups. The rows
 * of all pages are grouped as one list, so a date group or an artifact group
 * stretched over several pages gets a single header, and a row of a later
 * page joins the artifact group of an earlier one.
 */
export function groupThreadsByDate(rows: ReadonlyArray<ChatThreadMeta>, now: Date = new Date()): ThreadDateGroup[] {
  // Keyed by label, in first-appearance order: one header per group even if a
  // refetch race leaves a row briefly out of order.
  const groups = new Map<string, ThreadDateGroup>();
  for (const t of rows) {
    const label = threadDateGroup(t.listedAt, now);
    const group = groups.get(label);
    if (group) group.threads.push(t);
    else groups.set(label, { label, threads: [t], items: [] });
  }
  for (const group of groups.values()) group.items = groupThreadsByArtifact(group.threads);
  return [...groups.values()];
}
