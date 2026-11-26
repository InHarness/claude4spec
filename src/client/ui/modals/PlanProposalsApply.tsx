import { useState } from 'react';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import { ApiError } from '../../lib/api-core.js';
import { planProposalsApi, type PlanProposal } from '../../lib/plan-proposals-api.js';
import { toast } from '../events.js';
import type { ModalFormProps } from '../ModalHost.js';

/** The hint of an inactive „Update plan” — and the note of a `stale` proposal on the Shadows tab. */
export const PROPOSAL_STALE_HINT = 'Changed on master since the Run started';

/**
 * 2.1.106 (M56 L5 mom65nly „Toasty wniesienia propozycji”) — the toasts of
 * bringing one proposal in. `{project}` is the proposal's `projectId`
 * (ASSUMPTION:dev-1067 — the record names „project”; the id is the readable
 * registry id the answer carries, no name is read for it).
 */
export const planCreatedMessage = (title: string, project: string) => `Plan ${title} created in ${project}`;
export const planUpdatedMessage = (path: string, project: string) => `Plan ${path} updated in ${project}`;
export const planAlreadyExistsMessage = (project: string) =>
  `A plan with this title already exists in ${project} — nothing was created`;
export const PLAN_CONFLICT_MESSAGE = 'The plan changed since the Run started — nothing was updated';

type RowState = 'idle' | 'pending' | 'applied';

/**
 * 2.1.106 (M56 L5 mom65nly „Okna”, `bp1ykq66`) — the `plan-proposals-apply`
 * window, opened by the Shadows tab after a SUCCESSFUL acceptance whose
 * preview answer (from before the acceptance) carried a non-empty
 * `planProposals` — after `git-sync-recover` closes when the same success
 * opened that one. Payload: those `planProposals`.
 *
 * Every proposal shows its project, title and `reason`, and one button:
 * „Create plan” for `create`, „Update plan” for `update`. A click brings THAT
 * proposal alone into its project (`planProposalsApi`); the window stays open
 * for the others. „Update plan” of a `stale` proposal is inactive with the hint
 * „Changed on master since the Run started” — it would end in `PLAN_CONFLICT`
 * anyway. A proposal brought in is marked done and cannot be sent twice; a
 * refusal changes nothing, so its button stays as it was. The window keeps
 * nothing after it closes (M56 `yi8ghc1h`).
 */
export function PlanProposalsApply({ request, onClose }: ModalFormProps<'plan-proposals-apply'>) {
  const { proposals } = request.props;
  const [rows, setRows] = useState<RowState[]>(() => proposals.map(() => 'idle'));
  const setRow = (i: number, state: RowState) => setRows((prev) => prev.map((s, j) => (j === i ? state : s)));

  async function apply(i: number) {
    const proposal = proposals[i]!;
    if (rows[i] !== 'idle') return;
    if (proposal.kind === 'update' && proposal.stale) return;
    setRow(i, 'pending');
    try {
      if (proposal.kind === 'create') {
        await planProposalsApi.create(proposal);
        toast.success(planCreatedMessage(proposal.title, proposal.projectId));
      } else {
        await planProposalsApi.update(proposal);
        toast.success(planUpdatedMessage(proposal.path ?? '', proposal.projectId));
      }
      setRow(i, 'applied');
    } catch (err) {
      setRow(i, 'idle');
      if (err instanceof ApiError && err.code === 'PLAN_ALREADY_EXISTS' && proposal.kind === 'create') {
        toast.warning(planAlreadyExistsMessage(proposal.projectId));
        return;
      }
      if (err instanceof ApiError && err.code === 'PLAN_CONFLICT' && proposal.kind === 'update') {
        toast.warning(PLAN_CONFLICT_MESSAGE);
        return;
      }
      // ASSUMPTION:dev-1068 — any other failure (validation, network) is an `error` toast with its message; the record names only the two refusals.
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title="Proposed plans"
      size="md"
      footer={
        <button
          type="button"
          data-plan-proposals-close
          onClick={() => onClose(null)}
          style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
        >
          Close
        </button>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        The accepted Run proposed these plans. Bring each one into its project.
      </div>
      <ul className="space-y-2" data-plan-proposals-apply>
        {proposals.map((proposal, i) => {
          const state = rows[i]!;
          const staleUpdate = proposal.kind === 'update' && proposal.stale === true;
          const disabled = staleUpdate || state !== 'idle';
          const hint = staleUpdate ? PROPOSAL_STALE_HINT : undefined;
          const label = proposal.kind === 'create' ? 'Create plan' : 'Update plan';
          return (
            <li
              key={i}
              className="rounded-md px-3 py-2"
              style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
              data-plan-proposal-apply={i}
              data-plan-proposal-kind={proposal.kind}
              data-plan-proposal-state={state}
            >
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0 space-y-0.5">
                  <div className="text-[11.5px] font-mono" style={{ color: 'var(--c-muted)' }} data-plan-proposal-project>
                    {proposal.projectId}
                  </div>
                  <div className="text-[13px] font-semibold" style={{ color: 'var(--c-ink)' }} data-plan-proposal-title>
                    {proposal.title}
                  </div>
                  <div className="text-[12px]" style={{ color: 'var(--c-muted)' }} data-plan-proposal-reason>
                    {proposal.reason}
                  </div>
                </div>
                {/* The hint sits on the wrapper: a disabled button gets no hover in every browser. */}
                <span title={hint} data-plan-proposal-hint={hint}>
                  <button
                    type="button"
                    onClick={() => void apply(i)}
                    disabled={disabled}
                    style={{
                      fontSize: 12,
                      padding: '6px 12px',
                      borderRadius: 4,
                      fontWeight: 500,
                      background: 'var(--c-accent)',
                      color: '#fff',
                      opacity: disabled ? 0.5 : 1,
                      cursor: disabled ? 'not-allowed' : 'pointer',
                    }}
                    data-plan-proposal-action={proposal.kind}
                  >
                    {state === 'applied' ? (proposal.kind === 'create' ? 'Created' : 'Updated') : label}
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
