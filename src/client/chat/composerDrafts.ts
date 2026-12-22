/**
 * M53 `03dshmgx` „Szkic composera” — persistence of the composer drafts.
 *
 * Key `c4s:m05:chat-drafts::<projectId>` (M53 `m7finw6e`, M50 `l5stlocs`),
 * version 1, envelope `{ v, data }`. `data` is a flat map: one entry per thread
 * id plus ONE entry for the no-thread state under {@link NO_THREAD_DRAFT_TARGET}
 * (`__new__`, the literal the key has always used, so drafts saved before keep
 * their place). An absent entry = no draft; an empty text is never stored.
 *
 * Multi-tab safety: there is no in-memory copy of the map. Every read goes to
 * the latest `localStorage` value, and every write is a read-modify-write of
 * its own target's entry only — so a tab never overwrites or removes the
 * drafts another tab saved for other targets, and a write from another tab
 * (the `storage` event) is seen by the very next read without a listener.
 *
 * Saving while typing is debounced ({@link createDraftSaver}); the pending text
 * is captured at schedule time, so `flush()` writes it synchronously even when
 * the editor is already gone (page unload, overlay closed, thread switched).
 */
import { projectKey } from '../state/persisted.js';

/** The draft entry of the no-thread state (after a seeding action or after the active thread was deleted). */
export const NO_THREAD_DRAFT_TARGET = '__new__';
export const DRAFTS_VERSION = 1;
/** Debounce of the save while typing (ms). */
export const DRAFT_SAVE_DEBOUNCE_MS = 250;

export function draftsStorageKey(): string {
  return projectKey('c4s:m05:chat-drafts');
}

/** The composer's target: the current thread, or the no-thread state when there is none. */
export function draftTarget(threadId: string | null): string {
  return threadId ?? NO_THREAD_DRAFT_TARGET;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The whole map, read fresh from `localStorage`; a missing, malformed or foreign-version value reads as empty. */
export function readDrafts(key: string = draftsStorageKey()): Record<string, string> {
  const ls = storage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(key);
    if (raw === null) return {};
    const env = JSON.parse(raw) as unknown;
    if (typeof env !== 'object' || env === null || (env as { v?: unknown }).v !== DRAFTS_VERSION) return {};
    const data = (env as { data?: unknown }).data;
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** The draft of one target ('' when it has none). */
export function readDraft(target: string, key: string = draftsStorageKey()): string {
  return readDrafts(key)[target] ?? '';
}

/**
 * Store (or, for blank text, remove) the draft of ONE target: read-modify-write
 * against the latest stored value, leaving every other entry as it is now.
 */
export function writeDraft(target: string, markdown: string, key: string = draftsStorageKey()): void {
  const ls = storage();
  if (!ls) return;
  const current = readDrafts(key);
  const blank = markdown.trim() === '';
  if (blank ? !(target in current) : current[target] === markdown) return;
  const next = { ...current };
  if (blank) delete next[target];
  else next[target] = markdown;
  try {
    ls.setItem(key, JSON.stringify({ v: DRAFTS_VERSION, data: next }));
  } catch {
    /* quota or unavailable — a lost draft is acceptable (M50 `l5stlocs` rule 1) */
  }
}

/** Remove the draft of one target (sent message, deleted thread). */
export function removeDraft(target: string, key: string = draftsStorageKey()): void {
  writeDraft(target, '', key);
}

export interface DraftSaver {
  /** Remember the text of `target` and save it after the debounce. A newer call replaces the pending one. */
  schedule(target: string, markdown: string): void;
  /** Write the pending text now (synchronously); no-op when nothing is pending. */
  flush(): void;
  /** Drop the pending text without writing it. */
  cancel(): void;
  /** Whether a save is pending (for tests). */
  pending(): boolean;
}

export function createDraftSaver(
  delayMs: number = DRAFT_SAVE_DEBOUNCE_MS,
  write: (target: string, markdown: string) => void = (t, md) => writeDraft(t, md),
): DraftSaver {
  let pendingSave: { target: string; markdown: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = () => {
    clearTimer();
    const p = pendingSave;
    pendingSave = null;
    if (p) write(p.target, p.markdown);
  };
  return {
    schedule(target, markdown) {
      // A pending save of ANOTHER target is written first — it never moves under the new one.
      if (pendingSave && pendingSave.target !== target) flush();
      clearTimer();
      pendingSave = { target, markdown };
      timer = setTimeout(flush, delayMs);
    },
    flush,
    cancel() {
      clearTimer();
      pendingSave = null;
    },
    pending: () => pendingSave !== null,
  };
}

/**
 * Flush the saver when the page goes away — `pagehide`, `beforeunload` and the
 * tab turning hidden — so the last characters typed before a refresh or a tab
 * close are not lost to the debounce. Returns the unsubscribe.
 */
export function flushDraftsOnUnload(saver: DraftSaver): () => void {
  if (typeof window === 'undefined') return () => {};
  const onHide = () => saver.flush();
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') saver.flush();
  };
  window.addEventListener('pagehide', onHide);
  window.addEventListener('beforeunload', onHide);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('beforeunload', onHide);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
