import { useSyncExternalStore } from 'react';

/**
 * M50 `8h2a734u` („Wąskie okno”) — the window is narrow when the viewport is
 * narrower than {@link NARROW_WINDOW_BREAKPOINT} px; from that threshold up the
 * wide layout of „Regiony” applies.
 */
export const NARROW_WINDOW_BREAKPOINT = 768;

export const NARROW_WINDOW_QUERY = `(max-width: ${NARROW_WINDOW_BREAKPOINT - 0.02}px)`;

/**
 * M50 `8h2a734u` („Wąskie okno”) — the narrow-window layers, in one place.
 * Their order is: backdrop < sidebar/chat overlay. The chat edge handle is not
 * rendered while the chat overlay is open, so it needs no layer of its own.
 * All of them sit above the editor's `ActionBar` (900) and MUST stay below
 * `--z-popover` (1100), so popovers, modals and toasts cover the overlays.
 */
export const NARROW_BACKDROP_Z = 999;
export const NARROW_OVERLAY_Z = 1000;

function mediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(NARROW_WINDOW_QUERY);
}

function subscribe(listener: () => void): () => void {
  const mql = mediaQuery();
  if (mql && typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }
  // No media-query events (old engines, test doubles): follow the resize.
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/** Whether the window is narrow right now — read outside React. */
export function isNarrowWindow(): boolean {
  const mql = mediaQuery();
  if (mql) return mql.matches;
  return typeof window !== 'undefined' && window.innerWidth < NARROW_WINDOW_BREAKPOINT;
}

/** Whether the window is narrow; re-renders when the window crosses the threshold. */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribe, isNarrowWindow, () => false);
}
