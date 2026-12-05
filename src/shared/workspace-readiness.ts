/**
 * 2.1.116 (M31 `m06sqld7`, endpoint `get-api-workspace-readiness`): the shapes
 * of the workspace readiness — `GET /api/workspace/readiness` answers
 * `WorkspaceReadinessResponse` (200) or `WorkspaceNotReadyError` (409). Shared
 * by the server route and the `c4s` command that calls it.
 */

/** One project of the home's repository and the state readiness left it in. */
export interface WorkspaceReadinessProject {
  projectId: string;
  /** The project's relative path from `workspace.json`. */
  path: string;
  /** The project's build state (M31 `m31ctx001`). */
  state: 'queued' | 'building' | 'ready' | 'failed' | 'needs-activation';
  /** The cause of a failed build — set at `failed`. */
  reason?: string;
  /** The overlay load verdict (M33 `854vqiup`) — only a project with trust in its plugins. */
  overlayVerdict?: 'positive' | 'negative';
}

/** DTO `workspace-readiness-response`: every project ready, every trusted overlay positive. */
export interface WorkspaceReadinessResponse {
  projects: WorkspaceReadinessProject[];
  /** One warning per project outside the home's repository, skipped by readiness. */
  warnings: string[];
}

/** DTO `workspace-not-ready-error`: a failed build or a negative overlay verdict. */
export interface WorkspaceNotReadyError {
  error: string;
  code: 'WORKSPACE_NOT_READY';
  projects: WorkspaceReadinessProject[];
  warnings: string[];
}
