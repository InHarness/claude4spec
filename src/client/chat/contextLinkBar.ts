import type { ContextTypeShellRow } from '../../shared/context-type-shell.js';

/**
 * 2.1.88 (M53 `64xb1u7b`, L15 `6jkqb2h4`) — the artifact link of the bar above
 * the composer, decided by the thread value's ROW of the project registry, never
 * by a list of values written here.
 *
 * - The bar renders when the row's `Wątek` column names an artifact AND the
 *   thread carries it (the column's value on the thread is set).
 * - Its label comes from the artifact kind that column belongs to (M36: the
 *   subject with `artifact: yes` whose `chat_thread` column it is), e.g. kind
 *   `plan` → `Plan: …` — not from per-type strings.
 * - `Wątek: —`, a value the shell does not know (no row in the project registry,
 *   or the registry not read yet) and a thread without the artifact → no bar.
 *
 * 2.2.8 (M36 `m36bind01`, the one vanish rule) — when the file the thread points
 * at is gone (moved or deleted), the reference stays and the bar turns into the
 * missing-artifact banner, the same for every subject (plan, brief, patch). The
 * banner's state is the row's `Wątek` column plus the artifact's absence; a row
 * with REQUIRED anchoring also says the thread takes no new turn until the file
 * is back (the server refuses it, `ARTIFACT_MISSING`). Nothing is re-created at
 * the old path.
 *
 * ASSUMPTION:chat-shell-by-row-bar-one-column: one bar, the artifact of the row's
 * `Wątek` column only — a plan attached to a thread whose row names another column
 * (e.g. a `patch` thread) gets no bar of its own, and `pages_reader` (`Wątek: —`) none.
 */
export interface ContextLinkThread {
  contextType: string;
  planPath?: string | null;
  briefPath?: string | null;
  patchPath?: string | null;
}

export interface ContextLink {
  /** The artifact kind (M36), e.g. `plan`, `brief`, `patch`. */
  kind: string;
  /** The `chat_thread` column the row's `Wątek` names. */
  column: string;
  /** The artifact's path, as the thread carries it. */
  path: string;
  /** The row's anchoring (L15 `Wątek`): `required` blocks turns while the file is missing. */
  anchoring: 'required' | 'optional';
}

/** The thread's value of a `chat_thread` reference column, in the client's camelCase shape. */
function threadColumnValue(thread: ContextLinkThread, column: string): string | null {
  const key = column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()) as keyof ContextLinkThread;
  const v = thread[key];
  return typeof v === 'string' && v !== '' ? v : null;
}

/** The row of the project registry for the thread's value, or `null` when the shell does not know it. */
export function rowOfThread(
  thread: Pick<ContextLinkThread, 'contextType'> | null | undefined,
  rows: readonly ContextTypeShellRow[] | undefined,
): ContextTypeShellRow | null {
  if (!thread || !rows) return null;
  return rows.find((r) => r.value === thread.contextType) ?? null;
}

export function contextLinkOf(
  thread: ContextLinkThread | null | undefined,
  rows: readonly ContextTypeShellRow[] | undefined,
): ContextLink | null {
  const row = rowOfThread(thread, rows);
  if (!thread || !row?.thread) return null;
  const path = threadColumnValue(thread, row.thread.column);
  if (!path) return null;
  return {
    kind: row.thread.artifactKind,
    column: row.thread.column,
    path,
    anchoring: row.thread.anchoring === 'required' ? 'required' : 'optional',
  };
}

/** The bar's label prefix: the artifact kind's name (`plan` → `Plan`). */
export function artifactKindLabel(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

/**
 * Does the thread accept a new turn? Not while a REQUIRED artifact is missing
 * (M36 `m36bind01`); optional anchoring keeps turning without the artifact.
 */
export function contextLinkBlocksTurns(link: ContextLink | null, missing: boolean): boolean {
  return !!link && missing && link.anchoring === 'required';
}

/**
 * The bar's text: `<Kind>: <title>`, the file name without `.md` when the
 * artifact has no title. For a missing artifact — the missing-artifact banner of
 * the one vanish rule (M36 `m36bind01`) — `<Kind> not found (moved or deleted)`,
 * and with required anchoring the note that the thread takes no new turn until
 * the file is back.
 */
export function contextLinkLabel(link: ContextLink, title: string | null | undefined, missing = false): string {
  const kind = artifactKindLabel(link.kind);
  if (missing) {
    const base = `${kind} not found (moved or deleted)`;
    return contextLinkBlocksTurns(link, missing) ? `${base} — no new turn until the file is back` : base;
  }
  const name = (typeof title === 'string' && title.trim()) || link.path.replace(/\.md$/, '');
  return `${kind}: ${name}`;
}
