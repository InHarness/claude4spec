/**
 * 2.1.121 (M56 L5 mom65nly, M28 `8i5qf0xx`) — the address of the comparison
 * of one shadow on the workspace screen `/workspace/shadows` (ui-view
 * `workspace-shadows`): `ref` presets the picker, `repoRoot` names the
 * repository. The screen is a WORKSPACE route, mounted outside the project
 * prefix — a project document does not mount it, so a project route reaches
 * it by loading the document at this address, not through its router.
 */
export function workspaceShadowsHref(ref: string, repoRoot?: string | null): string {
  const params = new URLSearchParams({ ref });
  if (repoRoot) params.set('repoRoot', repoRoot);
  return `/workspace/shadows?${params.toString()}`;
}

/**
 * 2.1.124 (M55 L5 `odxso9ah`) — the address of the workspace screen
 * `/workspace/runs` (ui-view `workspace-runs`); `runId` presets its „Linked
 * run”. A workspace route like `/workspace/shadows`: a project route reaches it
 * through {@link workspaceNavigation}, not through its router.
 */
export function workspaceRunsHref(runId?: string | null): string {
  if (!runId) return '/workspace/runs';
  return `/workspace/runs?${new URLSearchParams({ runId }).toString()}`;
}

/** Loads the workspace document at `href` (a seam the tests replace). */
export const workspaceNavigation = {
  assign(href: string): void {
    window.location.assign(href);
  },
};
