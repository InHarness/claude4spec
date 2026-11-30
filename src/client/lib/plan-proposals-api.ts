import type { ArtifactWriteResponse, PlanCreateRequest, PlanResponse } from '../../shared/entities.js';
import { handle } from './api-core.js';
import { encodeArtifactPath } from './artifact-path.js';
import { specProjectApiBase } from './code-spec-projects-api.js';

/**
 * One entry of the former `planProposals` of the shadow comparison (2.1.106).
 * 2.1.110 (M56): the field left dto `shadow-diff-response` — the server sends
 * it no more; the type is kept here until the UI of the proposals is removed.
 */
export interface PlanProposal {
  projectId: string;
  kind: 'create' | 'update';
  path?: string;
  title: string;
  content: string;
  reason: string;
  baseContent?: string;
  baseHash?: string;
  stale?: boolean;
}

/**
 * 2.1.106 (M56 `bp1ykq66` „Wniesienie po przyjęciu”) — bringing ONE Run plan
 * proposal into ITS project, after the shadow was accepted. The write goes to
 * the proposal's project through the transport prefix `/api/projects/:id/…`
 * (M31 `eb95ery1`) — never through the current project's (`apiFetch`), so it
 * uses plain `fetch` with the explicit prefix, as the spec-project reads do.
 *
 * - `create` → `create_plan` of that project (`POST /api/plans`) with the
 *   proposal's `title` and `content`. This is the ONLY way a plan proposed by
 *   a Run is born: the ordinary create on master (M10 `353mb55m`).
 * - `update` → `update_plan` of that project
 *   (`PUT /api/artifacts/plan/:path/content`) with the proposal's `content`
 *   and `expectedHash` equal to its `baseHash` — the plan write-path's guard,
 *   so a plan changed on master since the base ends in `PLAN_CONFLICT`
 *   instead of a silent merge.
 *
 * A refusal (`PLAN_ALREADY_EXISTS`, `PLAN_CONFLICT`) is thrown as the
 * `ApiError` the server answered; neither changes anything.
 */
export const planProposalsApi = {
  async create(proposal: PlanProposal): Promise<PlanResponse> {
    const body: PlanCreateRequest = { title: proposal.title, content: proposal.content };
    const res = await fetch(`${specProjectApiBase(proposal.projectId)}/plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await handle<{ data: PlanResponse }>(res)).data;
  },

  async update(proposal: PlanProposal): Promise<ArtifactWriteResponse> {
    if (proposal.kind !== 'update' || !proposal.path || proposal.baseHash === undefined) {
      throw new Error('An update proposal needs its path and baseHash');
    }
    const res = await fetch(
      `${specProjectApiBase(proposal.projectId)}/artifacts/plan/${encodeArtifactPath(proposal.path)}/content`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: proposal.content, expectedHash: proposal.baseHash }),
      },
    );
    return (await handle<{ data: ArtifactWriteResponse }>(res)).data;
  },
};
