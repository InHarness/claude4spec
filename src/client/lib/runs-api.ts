import { apiFetch, unwrap } from './api-core.js';
import type { RemoteRunRequest, RunCancelResponse, RunStartedResponse } from '../../shared/runs.js';

/**
 * 2.1.109 (M55 `7afo6tc0`, endpoint `post-api-runs`; M65 L5 `4e4yjrq8` „Okna”) —
 * the client of `POST /api/runs`, the REST channel of `run_remote`, sent by the
 * `workflow-run-place` window when a runner host is chosen. Project-scoped
 * (through the current project's prefix): the Remote Run's project is the
 * project of the route. 2.1.116 (dto `remote-run-request`): one shape for every
 * workflow and every artifact kind.
 */
export const runsApi = {
  /**
   * `201 { data: RunStartedResponse }` once the host accepted the order (or a
   * network error left it unconfirmed), with the trust warnings when there are
   * any; a refusal is an `ApiError` carrying the operation's code and its
   * English message.
   */
  async start(body: RemoteRunRequest): Promise<RunStartedResponse> {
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
