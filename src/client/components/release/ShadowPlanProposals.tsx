import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DiffView } from '../../host-ui-kit/detail/DiffView.js';
import { computeLineDiffClient } from '../../lib/release-diff/compute-line-diff.js';
import { toDiffViewHunks } from '../../lib/release-diff/to-diff-view.js';
import type { PlanProposal } from '../../lib/plan-proposals-api.js';
import { PROPOSAL_STALE_HINT } from '../../ui/modals/PlanProposalsApply.js';

export const PROPOSED_PLANS_HEADING = 'Proposed plans';
export const PROPOSAL_NEW_PLAN_LABEL = 'New plan';
export const proposalUpdatesLabel = (path: string) => `Updates ${path}`;

/**
 * 2.1.106 (M56 L5 mom65nly, `zp99d7b2`) — the „Proposed plans” section of the
 * Shadows tab, under the banners, shown with a non-empty `planProposals`.
 *
 * Every proposal shows its project, title, `reason` and „New plan” for
 * `create` or „Updates {path}” for `update`, plus „Changed on master since
 * the Run started” for a `stale` one. An entry expands into the plan's content
 * (`create`) or into the line diff of `content` against `baseContent`
 * (`update`), in the style of the Compare tab's line diff.
 *
 * Before the acceptance the section is read-only: it has NO buttons — the
 * proposals come from the Run's work and lose their ground with a rejected
 * shadow (`bp1ykq66`). The expansion is a native disclosure
 * (`<details>`/`<summary>`), not a button; bringing a proposal in is the
 * `plan-proposals-apply` window's, after a successful acceptance.
 */
export function ShadowPlanProposals({ proposals }: { proposals: PlanProposal[] }) {
  return (
    <section
      className="rounded-md px-3 py-2"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
      data-shadow-plan-proposals
    >
      <h3 className="text-[12.5px] font-semibold mb-1" style={{ color: 'var(--c-ink)' }}>
        {PROPOSED_PLANS_HEADING}
      </h3>
      <ul className="space-y-1">
        {proposals.map((proposal, i) => (
          <ProposalEntry key={i} proposal={proposal} index={i} />
        ))}
      </ul>
    </section>
  );
}

function ProposalEntry({ proposal, index }: { proposal: PlanProposal; index: number }) {
  const [open, setOpen] = useState(false);
  const kindLabel = proposal.kind === 'create' ? PROPOSAL_NEW_PLAN_LABEL : proposalUpdatesLabel(proposal.path ?? '');
  return (
    <li data-shadow-plan-proposal={index} data-plan-proposal-kind={proposal.kind}>
      <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="flex items-start gap-1 cursor-pointer list-none text-[12px]" data-shadow-plan-proposal-summary>
          <span className="mt-0.5" style={{ color: 'var(--c-muted)' }}>
            {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
          </span>
          <span className="flex-1 min-w-0 space-y-0.5">
            <span className="flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-[11.5px]" style={{ color: 'var(--c-muted)' }} data-plan-proposal-project>
                {proposal.projectId}
              </span>
              <span className="font-semibold" style={{ color: 'var(--c-ink)' }} data-plan-proposal-title>
                {proposal.title}
              </span>
              <span className="font-mono text-[11.5px]" style={{ color: 'var(--c-accent)' }} data-plan-proposal-label>
                {kindLabel}
              </span>
              {proposal.kind === 'update' && proposal.stale && (
                <span className="text-[11.5px]" style={{ color: '#a87033' }} data-plan-proposal-stale>
                  {PROPOSAL_STALE_HINT}
                </span>
              )}
            </span>
            <span className="block" style={{ color: 'var(--c-muted)' }} data-plan-proposal-reason>
              {proposal.reason}
            </span>
          </span>
        </summary>
        <div className="mt-1 mb-2 ml-4" data-shadow-plan-proposal-body>
          {proposal.kind === 'create' ? <ProposalContent content={proposal.content} /> : <ProposalDiff proposal={proposal} />}
        </div>
      </details>
    </li>
  );
}

/** The CODE typography tokens of `DiffView` (record `diff-view`). */
const CODE_TYPE = { fontFamily: 'var(--font-mono)', fontSize: 'var(--text-code)' } as const;

function ProposalContent({ content }: { content: string }) {
  return (
    <pre
      className="whitespace-pre-wrap break-words rounded px-2 py-1"
      style={{ ...CODE_TYPE, background: 'var(--c-panel)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
      data-plan-proposal-content
    >
      {content}
    </pre>
  );
}

/** `content` against `baseContent`, as the Compare tab renders a page section's line diff. */
function ProposalDiff({ proposal }: { proposal: PlanProposal }) {
  const hunks = useMemo(
    () => toDiffViewHunks(computeLineDiffClient(proposal.baseContent ?? '', proposal.content)),
    [proposal.baseContent, proposal.content],
  );
  return (
    <div data-plan-proposal-diff>
      <DiffView hunks={hunks} />
    </div>
  );
}
