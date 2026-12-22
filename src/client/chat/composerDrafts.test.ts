// @vitest-environment happy-dom
/**
 * M53 `03dshmgx` — the composer draft store: `c4s:m05:chat-drafts::<projectId>`,
 * version 1, `{ v, data }`, one entry per thread plus one for the no-thread
 * state; per-target read-modify-write against the latest stored value; a
 * debounced save that is flushed when the page goes away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDraftSaver,
  draftTarget,
  draftsStorageKey,
  DRAFT_SAVE_DEBOUNCE_MS,
  flushDraftsOnUnload,
  NO_THREAD_DRAFT_TARGET,
  readDraft,
  readDrafts,
  removeDraft,
  writeDraft,
} from './composerDrafts.js';

beforeEach(() => {
  window.localStorage.removeItem(draftsStorageKey());
});
afterEach(() => {
  vi.useRealTimers();
});

describe('draft entries', () => {
  it('[section:m7finw6e] the key is the project-scoped `c4s:m05:chat-drafts`, version 1, in a `{ v, data }` envelope', () => {
    expect(draftsStorageKey()).toBe('c4s:m05:chat-drafts::default');
    writeDraft('t1', 'hello');
    expect(JSON.parse(window.localStorage.getItem(draftsStorageKey())!)).toEqual({ v: 1, data: { t1: 'hello' } });
  });

  it('[ac:ac-tekst-wpisany-w-stanie-bez-watku-nie] the no-thread state has one entry of its own, apart from every thread', () => {
    expect(draftTarget(null)).toBe(NO_THREAD_DRAFT_TARGET);
    expect(draftTarget('t1')).toBe('t1');
    writeDraft(draftTarget(null), 'no thread');
    writeDraft('t1', 'thread');
    expect(readDraft(draftTarget(null))).toBe('no thread');
    expect(readDraft('t1')).toBe('thread');
    expect(readDraft('t2')).toBe('');
  });

  it('[ac:ac-tekst-wpisany-w-composerze-wraca-po-o] markdown with `@path.md` links and section markers is kept as typed', () => {
    const md = 'see @modules/m53.md\n\n<section_ref anchor="03dshmgx"/>';
    writeDraft('t1', md);
    expect(readDraft('t1')).toBe(md);
  });

  it('a blank text removes the entry; removeDraft removes only its own target', () => {
    writeDraft('t1', 'a');
    writeDraft('t2', 'b');
    writeDraft('t1', '   ');
    expect(readDrafts()).toEqual({ t2: 'b' });
    removeDraft('t2');
    expect(readDrafts()).toEqual({});
  });

  it('a malformed or foreign-version value reads as no drafts', () => {
    window.localStorage.setItem(draftsStorageKey(), '{not json');
    expect(readDrafts()).toEqual({});
    window.localStorage.setItem(draftsStorageKey(), JSON.stringify({ v: 2, data: { t1: 'x' } }));
    expect(readDrafts()).toEqual({});
    window.localStorage.setItem(draftsStorageKey(), JSON.stringify({ v: 1, data: { t1: 'x', t2: 5 } }));
    expect(readDrafts()).toEqual({ t1: 'x' });
  });

  it('[ac:ac-tekst-wpisany-w-drugiej-karcie-tego-s] a write reads the latest stored value, so another tab\'s entries written in between survive', () => {
    writeDraft('t1', 'this tab');
    // Another tab writes straight into localStorage.
    window.localStorage.setItem(
      draftsStorageKey(),
      JSON.stringify({ v: 1, data: { t1: 'this tab', t2: 'other tab' } }),
    );
    writeDraft('t1', 'this tab, more');
    writeDraft('t3', 'third');
    expect(readDrafts()).toEqual({ t1: 'this tab, more', t2: 'other tab', t3: 'third' });
    removeDraft('t1');
    expect(readDrafts()).toEqual({ t2: 'other tab', t3: 'third' });
  });
});

describe('debounced saver', () => {
  it('saves after the debounce, the last text only', () => {
    vi.useFakeTimers();
    const saver = createDraftSaver();
    saver.schedule('t1', 'a');
    saver.schedule('t1', 'ab');
    expect(readDrafts()).toEqual({});
    vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
    expect(readDrafts()).toEqual({ t1: 'ab' });
    expect(saver.pending()).toBe(false);
  });

  it('[ac:ac-znaki-wpisane-tuz-przed-odswiezeniem] flush writes the pending text synchronously; cancel drops it', () => {
    vi.useFakeTimers();
    const saver = createDraftSaver();
    saver.schedule('t1', 'last chars');
    saver.flush();
    expect(readDrafts()).toEqual({ t1: 'last chars' });
    saver.schedule('t1', 'dropped');
    saver.cancel();
    vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS * 2);
    expect(readDrafts()).toEqual({ t1: 'last chars' });
  });

  it('[ac:ac-tekst-wpisany-w-nowej-rozmowie-wraca] a pending text of one target is written under that target when another is scheduled', () => {
    vi.useFakeTimers();
    const saver = createDraftSaver();
    saver.schedule('t-new', 'new conversation text');
    saver.schedule('t2', 'other');
    expect(readDrafts()).toEqual({ 't-new': 'new conversation text' });
    vi.advanceTimersByTime(DRAFT_SAVE_DEBOUNCE_MS);
    expect(readDrafts()).toEqual({ 't-new': 'new conversation text', t2: 'other' });
  });

  it('[ac:ac-znaki-wpisane-tuz-przed-odswiezeniem] pagehide, beforeunload and the tab turning hidden flush the pending save', () => {
    vi.useFakeTimers();
    const saver = createDraftSaver();
    const off = flushDraftsOnUnload(saver);
    saver.schedule('t1', 'one');
    window.dispatchEvent(new Event('pagehide'));
    expect(readDraft('t1')).toBe('one');
    saver.schedule('t1', 'two');
    window.dispatchEvent(new Event('beforeunload'));
    expect(readDraft('t1')).toBe('two');
    saver.schedule('t1', 'three');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockRestore();
    expect(readDraft('t1')).toBe('three');
    off();
    saver.schedule('t1', 'four');
    window.dispatchEvent(new Event('pagehide'));
    expect(readDraft('t1')).toBe('three');
    saver.cancel();
  });
});
