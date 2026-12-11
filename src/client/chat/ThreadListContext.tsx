import { createContext, useContext, type ReactNode } from 'react';
import { useThreadList } from './useThreadList.js';

type ThreadListValue = ReturnType<typeof useThreadList>;

const ThreadListContext = createContext<ThreadListValue | null>(null);

/**
 * Single shared instance of `useThreadList()`, mounted once over ChatOverlay,
 * PlanPage and the workflow panels. The list itself is the TanStack infinite
 * query `THREAD_LIST_KEY` = `['threads']` (M53 `2xghiewo`): consumers share it
 * through the query cache, and `useFileWatcher` refreshes it by invalidating
 * that key on every `thread:changed` (M49 `7xmafzkd`).
 */
export function ThreadListProvider({ children }: { children: ReactNode }) {
  const value = useThreadList();
  return <ThreadListContext.Provider value={value}>{children}</ThreadListContext.Provider>;
}

export function useThreadListContext(): ThreadListValue {
  const ctx = useContext(ThreadListContext);
  if (!ctx) throw new Error('useThreadListContext must be used within a ThreadListProvider');
  return ctx;
}

/** The shared thread list, or `null` outside a {@link ThreadListProvider} (a fragment rendered on its own). */
export function useOptionalThreadListContext(): ThreadListValue | null {
  return useContext(ThreadListContext);
}
