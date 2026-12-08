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

/** 2.1.127 (ui-view `workspace-runs` → params): the list filter `?show=`; absent = All. */
export const WORKSPACE_RUNS_SHOW = ['active', 'finished'] as const;
export type WorkspaceRunsShow = (typeof WORKSPACE_RUNS_SHOW)[number];

/**
 * 2.1.124 (M55 L5 `odxso9ah`) — the address of the workspace screen
 * `/workspace/runs` (ui-view `workspace-runs`). 2.1.127: no `runId` — one
 * Remote Run has its own page ({@link workspaceRunHref}); `show` presets the
 * list filter. A workspace route like `/workspace/shadows`: a project route
 * reaches it through {@link workspaceNavigation}, not through its router.
 */
export function workspaceRunsHref(show?: WorkspaceRunsShow | null): string {
  if (!show) return '/workspace/runs';
  return `/workspace/runs?${new URLSearchParams({ show }).toString()}`;
}

/**
 * 2.1.127 (ui-view `workspace-run`) — the address of the page of one Remote
 * Run, `/workspace/runs/<runId>`, the FULL runId percent-encoded in one segment.
 */
export function workspaceRunHref(runId: string): string {
  return `/workspace/runs/${encodeURIComponent(runId)}`;
}

/**
 * 2.1.127 (M55 `cfkuz5ub`) — the short runId: the last 8 characters of the
 * ULID (its prefix encodes time, so runs ordered close together share it). A
 * label only: wherever a runId is used further, the full runId goes.
 */
export function shortRunId(runId: string): string {
  return runId.slice(-8);
}

/** Loads the workspace document at `href` (a seam the tests replace). */
export const workspaceNavigation = {
  assign(href: string): void {
    window.location.assign(href);
  },
};
