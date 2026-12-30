import type { PatchState } from '../../shared/root-kinds.js';
import { TitledBadge } from './TitledBadge.js';

/**
 * 0.2.14 — the shared badge for the boolean `applied` flag of a PLAN ("is this
 * already applied to the specification").
 *
 * 2.2.47 (M23 `m23fmt01`, `lusu09tw`): a patch no longer carries a boolean —
 * its mutable field is the three-value `state` (`pending` | `applied` |
 * `rejected`), so patches use {@link PatchStateBadge} below and plans keep this
 * boolean badge. Both live here so the shared `applied ✅` / `pending ⏳`
 * vocabulary cannot drift between the two pages.
 *
 * 2.1.40: a value marker, so the catalog `Badge` — the state's colour is the
 * ink (`foreground`), never a fill.
 *
 * Brief keeps its own `ImplementedBadge` (BriefsList.tsx): `implemented` is a
 * claim about CODE, not about the spec, so it stays a separate vocabulary.
 */
export function AppliedBadge({ applied, small }: { applied: boolean; small?: boolean }) {
  return applied ? <PatchStateBadge state="applied" small={small} /> : <PatchStateBadge state="pending" small={small} />;
}

const PATCH_STATE_BADGE: Record<PatchState, { label: string; foreground: string; title: string }> = {
  pending: { label: 'pending ⏳', foreground: 'var(--c-yellow-ink)', title: 'Not applied yet.' },
  applied: { label: 'applied ✅', foreground: 'var(--c-green)', title: 'Applied — the specification reflects this.' },
  rejected: { label: 'rejected ✖', foreground: 'var(--c-red)', title: 'Rejected — this will not be applied.' },
};

/**
 * 2.2.47 (M23 `m23ui01`, ui-view `patch-page`) — the patch state badge:
 * `pending ⏳`, `applied ✅` or `rejected ✖`, from the resolved `state`
 * (resolved once, by `patchStateOf` in `lib/patches-api.ts` — this component
 * is presentation only).
 * The rejection reason is the caller's to show (the patch page under its
 * header, the release card on a second line); `title` overrides the tooltip.
 */
export function PatchStateBadge({ state, small, title }: { state: PatchState; small?: boolean; title?: string }) {
  const b = PATCH_STATE_BADGE[state];
  return <TitledBadge label={b.label} mono small={small} foreground={b.foreground} title={title ?? b.title} />;
}
