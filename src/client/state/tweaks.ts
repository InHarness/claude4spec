import { migrateLegacyRawKey, usePersistedState } from './persisted.js';

// M26 §7 — the theme preference moved to a shared zustand store (`themeStore`)
// so that unrelated surfaces (shell, Appearance section, plugin surfaces)
// observe the SAME `effectiveTheme`. Re-exported here because existing
// call sites import it from `state/tweaks.js`.
export { useTheme, useThemeStore, type Theme, type EffectiveTheme } from './themeStore.js';

migrateLegacyRawKey('c4s:sidebarW', 'c4s:shell:sidebar-width', (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
});
migrateLegacyRawKey('c4s:chatW', 'c4s:shell:chat-overlay-width', (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
});

const WIDTH_KEYS = {
  sidebar: 'c4s:shell:sidebar-width',
  chat: 'c4s:shell:chat-overlay-width',
} as const;

/**
 * M50 `8h2a734u` / `l5stlocs` — whether the sidebar is expanded on a wide
 * window. A purely visual cross-project preference: the key is GLOBAL, never
 * suffixed with the project scope (`::<projectScope>`).
 */
export const SIDEBAR_OPEN_KEY = 'c4s:shell:sidebar-open' as const;

export function usePersistedSidebarOpen(): [boolean, (open: boolean) => void] {
  return usePersistedState<boolean>(SIDEBAR_OPEN_KEY, true, 1);
}

export function usePersistedWidth(
  key: keyof typeof WIDTH_KEYS,
  fallback: number,
): [number, (n: number) => void] {
  return usePersistedState<number>(WIDTH_KEYS[key], fallback, 1);
}
