import { useEffect } from 'react';
import { usePersistedState, projectKey } from '../state/persisted.js';
import type { LastPage } from '../lib/landing.js';

/** M02: the remembered `{ rootId, path }` last-opened page, shared by the read side
 *  (IndexRoute's landing chain) and the write side (PageRoute's persist-on-open). */
export function useLastPage() {
  return usePersistedState<LastPage | null>(projectKey('c4s:m02:last-page'), null, 1);
}

/**
 * M02 `4dcvgivu` — the write side: opening a page in the editor (the mount of
 * the page-editor route) stores the current `{ rootId, path }` under
 * `c4s:m02:last-page` (project-scoped, `{ v: 1, data }`). A `null` path stores
 * nothing.
 */
export function usePersistLastPageOnOpen(rootId: string, path: string | null): void {
  const [, setLastPage] = useLastPage();
  useEffect(() => {
    if (!path) return;
    setLastPage({ rootId, path });
  }, [rootId, path, setLastPage]);
}
