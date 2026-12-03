import { apiFetch, unwrap } from './api-core.js';
import type { RunBriefRequest, RunCancelResponse, RunPlanRequest, RunStartedResponse } from '../../shared/runs.js';

/**
 * 2.1.109 (M55 `7afo6tc0`, endpoint `post-api-runs`; M65 L5 `4e4yjrq8` „Okna”) —
 * the client of `POST /api/runs`, the REST channel of `run_remote`: the order of
 * a Run implementing a brief, sent by the `workflow-run-place` window (opened by
 * `Implement` at a brief) when a runner host is chosen. Project-scoped (through the current project's prefix):
 * the Run's project is the Codebase project of the route.
 */
export const runsApi = {
  /**
   * `201 { data: RunStartedResponse }` once the host accepted the order (or a
   * network error left it unconfirmed); a refusal is an `ApiError` carrying the
   * operation's code and its English message.
   */
  async startBrief(body: RunBriefRequest): Promise<RunStartedResponse> {
    return unwrap<RunStartedResponse>(
      await apiFetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },

  /**
   * 2.1.113 (dto `run-plan-request`) — the order of a Run executing a plan of the
   * current project, from the window where the workflow engine starts; the agent
   * is `plan-execution`. Same answer and refusals as {@link startBrief}.
   */
  async startPlan(body: RunPlanRequest): Promise<RunStartedResponse> {
    return unwrap<RunStartedResponse>(
      await apiFetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },

  /**
   * 2.1.111 (endpoint `post-api-runs-run-id-cancel`) — `POST /api/runs/:runId/cancel`,
   * no body: `200 { data: RunCancelResponse }`, the Run cancelled or, when it had
   * already finished, unchanged. A refusal is an `ApiError` carrying the
   * operation's code and its English message.
   */
  async cancel(runId: string): Promise<RunCancelResponse> {
    return unwrap<RunCancelResponse>(
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' }),
    );
  },
};
