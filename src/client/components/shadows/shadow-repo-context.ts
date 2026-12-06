import { createContext, useContext } from 'react';

/**
 * 2.1.121 (M56 `22u3o5bx`, ui-view `workspace-shadows`) — the repository root
 * of the shadow screen. Every shadow call names the repository by `repoRoot`
 * (the routes lie outside the project prefix), so the screen provides it once
 * and its expandable entries (the conflict list, the `outsideProjectFiles`
 * banner, the plan cards) read it here instead of threading it through every
 * prop. `''` outside a provider: the previews stay disabled.
 */
export const ShadowRepoRootContext = createContext<string>('');

export function useShadowRepoRoot(): string {
  return useContext(ShadowRepoRootContext);
}
