import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, GitMerge, Loader2, X } from 'lucide-react';
import type {
  CreateReleaseResponse,
  ShadowAcceptRequest,
  ShadowDiffResponse,
  ShadowRejectRequest,
  ShadowRejectResponse,
} from '../../shared/entities.js';
import type { GitErrorRecovery } from '../../shared/git.js';
import { useGitShadows } from '../hooks/useGitShadows.js';
import { useAcceptShadow, useRejectShadow, useShadowDiff } from '../hooks/useReleases.js';
import { ApiError } from '../lib/api-core.js';
import type { PlanProposal } from '../lib/plan-proposals-api.js';
import { shadowDiffKey } from '../lib/release-diff-invalidation.js';
import { openModal, showGitErrorModal, toast } from '../ui/events.js';
import { EmptyState } from '../host-ui-kit/list/EmptyState.js';
import { DeltaSection } from './release/DeltaSection.js';
import { ShadowConflictEntry } from './release/ShadowConflictEntry.js';
import { ShadowFileDiffEntry } from './release/ShadowFileDiffEntry.js';
import { ShadowPlanProposals } from './release/ShadowPlanProposals.js';

/** The states of the Shadows tab (ui-view `releases-list` → `states`). */
const SHADOW_NONE_MESSAGE = 'No shadows to compare.';
const SHADOW_GONE_MESSAGE = 'This shadow no longer exists, has been accepted or rejected.';
const SHADOW_NO_CHANGES_MESSAGE = 'Accepting this shadow would change nothing in the specification.';
const SHADOW_CONFLICTS_HEADING = 'Conflicts with master — showing what the shadow changed';
const SHADOW_ACCEPTING_MESSAGE = 'Accepting the shadow…';
const SHADOW_REJECTING_MESSAGE = 'Rejecting the shadow…';

/**
 * 2.1.110 (M56): `planProposals` left dto `shadow-diff-response` and the
 * server sends it no more, so this reads `undefined` — kept only until the UI
 * of the proposals is removed (unit m56-shadows-ui-plans).
 */
const legacyPlanProposals = (diff: ShadowDiffResponse): PlanProposal[] | undefined =>
  (diff as unknown as { planProposals?: PlanProposal[] }).planProposals;

/**
 * 2.1.97 (M56 L5 mom65nly „Toasty odrzucenia”) — the rejection's toasts. Every
 * refusal below is a `warning` with the reason; `REJECT_STALE` has its own
 * text (and refetches the preview); `REJECT_FAILED` is an `error`.
 */
const REJECT_WARNING_CODES: ReadonlySet<string> = new Set([
  'REJECT_BUSY',
  'REJECT_NO_BRANCH',
  'REJECT_SUPERSEDED',
  'SHADOW_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'VALIDATION',
]);
export const REJECT_STALE_MESSAGE = 'The shadow changed since you reviewed it — run Fetch and review it again';
export const REJECT_FAILED_MESSAGE = 'Shadow was not rejected. Local shadows were not changed.';
export const REJECT_LOCAL_ONLY_MESSAGE =
  'Shadow removed locally only — this branch has no upstream, so it may come back after Fetch on a branch that has one';
export const REJECT_REMOTE_ONLY_MESSAGE = 'Shadow removed from the remote; the local copy will be cleaned up on the next Fetch';

/**
 * The `success` toast of `outcome: 'deleted'`: „Shadow rejected”, with the
 * number of rejected ancestors when the reject set has more than one element.
 */
export function rejectedToastMessage(rejectSetSize: number): string {
  const ancestors = rejectSetSize - 1;
  // ASSUMPTION:dev-9701 — the spec names only „Shadow rejected” and „the number of ancestors”; the joining words are ours.
  return ancestors > 0 ? `Shadow rejected, along with ${ancestors} ${ancestors === 1 ? 'ancestor' : 'ancestors'}` : 'Shadow rejected';
}

/**
 * 2.1.97 — why Reject is inactive, or `null` when it is active: only a shadow
 * with `supersededBy` cannot be rejected („Superseded by {id} — reject the end
 * of the chain”).
 */
export function rejectBlockedReason(diff: ShadowDiffResponse): string | null {
  if (diff.supersededBy && diff.supersededBy.length > 0) {
    return `Superseded by ${diff.supersededBy.join(', ')} — reject the end of the chain`;
  }
  return null;
}

/** The preview's reject set; a server answer without one (an older server) stands for the shadow alone. */
function rejectSetOf(diff: ShadowDiffResponse): Array<{ id: string; tipSha: string }> {
  return diff.rejectSet ?? [{ id: diff.shadow.id, tipSha: diff.shadow.tipSha }];
}

/**
 * 2.1.47 (M17 L5 m17ui001 „Toasty przyjęcia”) — the refusals answered with a
 * `warning` toast carrying the reason: every `ACCEPT_*` code except
 * `ACCEPT_FAILED` (an `error`) and `ACCEPT_ABORT_FAILED` (the repair window),
 * `SHADOW_NOT_FOUND`, `GIT_UNAVAILABLE` and the validation of the release name
 * and description (the release-mutation taxonomy).
 */
const ACCEPT_WARNING_CODES: ReadonlySet<string> = new Set([
  'SHADOW_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'VALIDATION',
  'RELEASE_NAME_CONFLICT',
  'RELEASE_SLUG_CONFLICT',
  'RELEASE_NAME_RESERVED',
  'RELEASE_DESCRIPTION_REQUIRED',
  'RELEASE_DESCRIPTION_TOO_LONG',
]);
const isAcceptWarning = (code: string) =>
  ACCEPT_WARNING_CODES.has(code) || (code.startsWith('ACCEPT_') && code !== 'ACCEPT_FAILED' && code !== 'ACCEPT_ABORT_FAILED');

/**
 * The repair window's `recovery` of one git result of a success (`gitSync` or
 * `gitPush`): only `status: 'error'` gives one (M28 rhj0h9rl) — the same rule
 * as `surfaceGitSync`. A `gitSync` error answers `gitPush: null`, so one
 * acceptance has at most one.
 */
function gitRecoveryOf(
  result: { status: string; recovery?: GitErrorRecovery } | null | undefined,
): GitErrorRecovery | null {
  return result?.status === 'error' && result.recovery ? result.recovery : null;
}

function recoveryOf(error: ApiError): GitErrorRecovery | null {
  const recovery = error.details?.recovery;
  return recovery && typeof recovery === 'object' ? (recovery as GitErrorRecovery) : null;
}

/**
 * 2.1.100 (M56 → M31/M10): the plan screen of a shadow's entry plan —
 * `/p/{projectId}/plans/{path}`, the plan file path WITH its `.md` — the
 * plan route's slug is the file name (the brief's "slug without .md" was wrong).
 */
export function planScreenHref(plan: { projectId: string; path: string }): string {
  return `/p/${encodeURIComponent(plan.projectId)}/plans/${encodeURIComponent(plan.path)}`;
}

/** 2.1.68 — the picker's mark of a shadow with `supersededBy`. */
export const SUPERSEDED_MARK = 'superseded';

/**
 * Why Accept is inactive, or `null` when it is active: it needs no
 * `conflicts`, no `outsideSpecFiles`, `touchesReleases: false` and (2.1.68)
 * no `supersededBy`. A conflict names its files; a superseded shadow names the
 * shadows that supersede it („Superseded by {id} — accept the end of the chain”);
 * 2.1.106: files outside the specification name their paths.
 */
export function acceptBlockedReason(diff: ShadowDiffResponse): string | null {
  const reasons: string[] = [];
  if (diff.supersededBy && diff.supersededBy.length > 0) {
    reasons.push(`Superseded by ${diff.supersededBy.join(', ')} — accept the end of the chain`);
  }
  if (diff.conflicts.length > 0) {
    reasons.push(`Conflicts with master in ${diff.conflicts.length} ${diff.conflicts.length === 1 ? 'file' : 'files'}:\n${diff.conflicts.join('\n')}`);
  }
  // 2.1.106 (M56 mom65nly): with a non-empty `outsideSpecFiles`, the hint lists those paths.
  if (diff.outsideSpecFiles.length > 0) {
    reasons.push(`The shadow changes files outside the specification:\n${diff.outsideSpecFiles.join('\n')}`);
  }
  if (diff.touchesReleases) reasons.push('The shadow changes release files.');
  return reasons.length > 0 ? reasons.join('\n') : null;
}

const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * 2.1.46 (M17 `releases-list` → Shadows) — what accepting a shadow (someone
 * else's not-yet-accepted version of the specification) would change in the
 * master's specification.
 *
 * 2.1.47 — and its acceptance, one of the tab's two actions (2.1.97: with
 * the rejection below). Accept in the
 * header is active only without `conflicts`, without `outsideSpecFiles`,
 * with `touchesReleases: false` and (2.1.68) without `supersededBy`
 * (otherwise inactive, the reason — the conflicting files, the superseding
 * shadows — in its hint); a superseded shadow is marked in the picker; it opens the `shadow-accept` window and
 * sends `POST /api/shadow-accept`. While the request runs the tab is
 * `shadow-accepting`: a spinner, the picker locked (the screen locks the tab
 * switcher).
 *
 * 2.1.97 — and its rejection: Reject next to Accept, inactive only with
 * `supersededBy`, opens the `shadow-reject` window listing the whole
 * `rejectSet` and sends `POST /api/shadow-reject`; meanwhile the tab is
 * `shadow-rejecting` (spinner, picker and tab switcher locked). A `deleted` /
 * `local-only` outcome lets go of the shadow (selection and `ref`).
 *
 * - The picker „Compare shadow:” is fed by `GET /api/git/shadows` and preset
 *   from the screen's `ref` param (`requestedRef`).
 * - The header names the shadow, `base @ <sha> → shadow @ <sha>` and, with
 *   `masterAhead > 0`, „master +N commits since base”; next to it the flag
 *   banners (`outsideSpecFiles`, `touchesReleases`, `mergePreview: false`).
 * - `merge` mode renders the delta as Compare does (`DeltaSection`);
 *   `shadow-only` puts the conflicting files above it; 2.1.98: each of them
 *   expands into its lazily loaded conflict preview (`ShadowConflictEntry`).
 * - The cards are in their shadow form (m17ui002): `added` has no link and
 *   reads `shadow only`, `modified` / `deleted` link to the master's version,
 *   a deleted entity renders the response's `before`.
 * - States: `shadow-none` (empty list), `shadow-gone` (`404 SHADOW_NOT_FOUND`
 *   for the chosen ref — gone, accepted or rejected), `shadow-no-changes`, `shadow-error` (the delta's or
 *   the list's failure). They hold also when they arise under an open tab
 *   (`git:status-changed` invalidates both reads): an emptied list shows
 *   `shadow-none`, an accepted / deleted chosen shadow `shadow-gone`, a failed
 *   refetch `shadow-error` — never next to the previous, stale delta.
 */
export function ReleasesShadowsTab({
  requestedRef,
  visit,
  onAccepted,
  onRejected,
}: {
  requestedRef?: string;
  visit?: string;
  /** 2.1.47: a successful acceptance moves the screen to the List tab. */
  onAccepted?: () => void;
  /**
   * 2.1.97: a rejection with `outcome` `deleted` or `local-only` — the screen
   * drops its `ref` param (the tab has already let go of the shadow).
   */
  onRejected?: () => void;
}) {
  const { data: list, isLoading: listLoading, error: listError } = useGitShadows();
  const shadows = list?.shadows ?? [];

  // The user's own pick; every new visit (the header's Shadows section, even
  // with the same `ref`) replaces it.
  const [picked, setPicked] = useState<string | null>(null);
  // 2.1.97: the ids a rejection (`deleted` / `local-only`) has just removed. The
  // selection lets go of them at once — neither the screen's `ref` nor the
  // first-listed fallback picks one again while the list refetches.
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());
  // 2.1.97: set when a rejection has asked the screen to drop its `ref`
  // (`onRejected`). The screen's answer — the entry replaced without `ref`,
  // which also brings a new `visit` — is that rejection's own echo, not a new
  // visit: it must not wipe `dropped` while `['git-shadows']` still refetches,
  // or the stale list's first entry (a just-rejected shadow) would be picked.
  const [releasingRef, setReleasingRef] = useState(false);
  const [seen, setSeen] = useState({ ref: requestedRef, visit });
  if (seen.ref !== requestedRef || seen.visit !== visit) {
    const rejectionEcho = releasingRef && requestedRef === undefined;
    setSeen({ ref: requestedRef, visit });
    setPicked(null);
    setReleasingRef(false);
    if (!rejectionEcho) setDropped(new Set());
  }
  const presetRef = requestedRef && !dropped.has(requestedRef) ? requestedRef : null;
  // ASSUMPTION:dev-4602 — without a `ref` the first listed shadow is preselected, as Compare presets the latest release.
  const activeRef = picked ?? presetRef ?? shadows.find((s) => !dropped.has(s.id))?.id ?? null;

  const { data: diff, isLoading: diffLoading, error } = useShadowDiff(activeRef);

  // 2.1.47 — the acceptance. A success: the toast „Shadow accepted as release
  // {name}” (or, with `gitSync.status === 'error'` — 2.1.91: or
  // `gitPush.status === 'error'`, with the `recovery` of `gitPush` — the repair
  // window instead) and the List tab. Every other push result (`pushed`,
  // `nothing-to-push`, `skipped`) and `null` gives no signal of its own (M28
  // rhj0h9rl). A `gitSync` error answers `gitPush: null`, so one acceptance
  // opens the window at most once (M56 mom65nly). A refusal: a `warning` with the reason (`ACCEPT_STALE`
  // also refetches the preview), `ACCEPT_FAILED` an `error` noting that nothing
  // was changed, `ACCEPT_ABORT_FAILED` the repair window with its `recovery`.
  //
  // 2.1.106 (M56 mom65nly „Okna”): with a non-empty `planProposals` in the
  // preview answer from BEFORE the acceptance, a success also opens
  // `plan-proposals-apply` with them — and when the same success opens
  // `git-sync-recover`, only after that window closes. The proposals are held
  // from the click on Accept (`acceptedProposals`), because a success
  // invalidates `['shadow-diff']` and moves the screen to List at once.
  const qc = useQueryClient();
  const acceptedProposals = useRef<PlanProposal[] | undefined>(undefined);
  const accept = useAcceptShadow({
    onSuccess: (release: CreateReleaseResponse) => {
      const proposals = acceptedProposals.current;
      acceptedProposals.current = undefined;
      const recovery = gitRecoveryOf(release.gitSync) ?? gitRecoveryOf(release.gitPush);
      const gitError = release.gitSync?.status === 'error' || release.gitPush?.status === 'error';
      if (!gitError) toast.success(`Shadow accepted as release ${release.name}`);
      onAccepted?.();
      void (async () => {
        if (recovery) await openModal('git-sync-recover', { recovery });
        if (proposals && proposals.length > 0) void openModal('plan-proposals-apply', { proposals });
      })();
    },
    onError: (err: Error, input: ShadowAcceptRequest) => {
      // A refused or failed acceptance brings no proposal in (`bp1ykq66`: only after a successful one).
      acceptedProposals.current = undefined;
      if (err instanceof ApiError) {
        const recovery = err.code === 'ACCEPT_ABORT_FAILED' ? recoveryOf(err) : null;
        if (recovery) {
          showGitErrorModal(recovery);
          return;
        }
        if (err.code === 'ACCEPT_FAILED') {
          toast.error(`${err.message} — Nothing was changed`);
          return;
        }
        if (isAcceptWarning(err.code)) {
          toast.warning(err.message);
          if (err.code === 'ACCEPT_STALE') void qc.invalidateQueries({ queryKey: shadowDiffKey(input.ref) });
          return;
        }
      }
      toast.error(err.message);
    },
  });
  const accepting = accept.isPending;

  // 2.1.97 — the rejection. Every 200 answer invalidates `['git-shadows']` and
  // `['shadow-diff']` (the hook). `deleted` / `local-only` also clear the
  // selection and the screen's `ref`; with `remote-only` the shadow stays in
  // the picker until the next Fetch.
  const reject = useRejectShadow({
    onSuccess: (result: ShadowRejectResponse, input: ShadowRejectRequest) => {
      if (result.outcome === 'remote-only') {
        toast.warning(REJECT_REMOTE_ONLY_MESSAGE);
        return;
      }
      if (result.outcome === 'deleted') toast.success(rejectedToastMessage(input.expectedRejectSet.length));
      else toast.warning(REJECT_LOCAL_ONLY_MESSAGE);
      const gone = new Set([input.ref, ...result.rejected, ...input.expectedRejectSet.map((s) => s.id)]);
      setDropped(gone);
      setPicked(null);
      if (onRejected) {
        setReleasingRef(true);
        onRejected();
      }
    },
    onError: (err: Error, input: ShadowRejectRequest) => {
      if (err instanceof ApiError) {
        if (err.code === 'REJECT_STALE') {
          toast.warning(REJECT_STALE_MESSAGE);
          void qc.invalidateQueries({ queryKey: shadowDiffKey(input.ref) });
          return;
        }
        if (err.code === 'REJECT_FAILED') {
          toast.error(`${REJECT_FAILED_MESSAGE} ${err.message}`);
          return;
        }
        if (REJECT_WARNING_CODES.has(err.code)) {
          toast.warning(err.message);
          return;
        }
      }
      toast.error(err.message);
    },
  });
  const rejecting = reject.isPending;
  /** `shadow-accepting` or `shadow-rejecting`: the picker is locked and the view is a spinner. */
  const busy = accepting || rejecting;

  /** Reject → the `shadow-reject` window over the CURRENT preview answer → the request. */
  async function onReject(current: ShadowDiffResponse) {
    const rejectSet = rejectSetOf(current);
    const confirmed = await openModal('shadow-reject', {
      shadowId: current.shadow.id,
      tipSha: current.shadow.tipSha,
      rejectSet,
    });
    if (!confirmed) return;
    reject.mutate({ ref: current.shadow.id, expectedTipSha: current.shadow.tipSha, expectedRejectSet: rejectSet });
  }

  /** Accept → the `shadow-accept` window over the CURRENT preview answer → the request. */
  async function onAccept(current: ShadowDiffResponse) {
    const fields = await openModal('shadow-accept', {
      shadowId: current.shadow.id,
      tipSha: current.shadow.tipSha,
      headSha: current.head.sha,
      commits: current.commits,
    });
    if (!fields) return;
    acceptedProposals.current = legacyPlanProposals(current);
    accept.mutate({
      ref: current.shadow.id,
      name: fields.name,
      description: fields.description,
      expectedTipSha: current.shadow.tipSha,
      expectedHeadSha: current.head.sha,
    });
  }

  // The tab's data changes under it: `git:status-changed` refetches the list
  // and the delta while the tab is open. A failed refetch keeps React Query's
  // previous `data` next to the new `error`; the tab never shows that stale
  // data — a failure of either read is the tab's state, alone.
  if (listError) {
    return (
      <Frame>
        <ShadowDiffFailure error={listError} />
      </Frame>
    );
  }

  if (!listLoading && activeRef === null) {
    return (
      <Frame>
        <EmptyState title={SHADOW_NONE_MESSAGE} />
      </Frame>
    );
  }

  // A shadow named by the URL but no longer listed stays selectable, so the
  // picker shows what the tab is about.
  const listed = shadows.map((s) => s.id);
  const options = activeRef && !listed.includes(activeRef) ? [activeRef, ...listed] : listed;
  // 2.1.68: a listed shadow with `supersededBy` is marked „superseded” in the picker.
  const superseded = new Set(shadows.filter((s) => s.supersededBy && s.supersededBy.length > 0).map((s) => s.id));

  return (
    <Frame>
      <div className="flex items-center gap-2 mb-4 text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
        <GitMerge size={14} style={{ color: 'var(--c-accent)' }} />
        <span>Compare shadow:</span>
        <select
          value={activeRef ?? ''}
          onChange={(e) => setPicked(e.target.value || null)}
          disabled={busy}
          className="rounded-md px-2 py-1 text-[12.5px] font-mono"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
          data-shadow-picker
        >
          {options.map((id) => (
            <option key={id} value={id} data-superseded={superseded.has(id) ? '' : undefined}>
              {superseded.has(id) ? `${id} (${SUPERSEDED_MARK})` : id}
            </option>
          ))}
        </select>
      </div>

      {accepting && (
        <div
          className="flex items-center justify-center gap-2 text-[13px] py-10"
          style={{ color: 'var(--c-muted)' }}
          role="status"
          data-shadow-state="accepting"
        >
          <Loader2 size={14} className="animate-spin" aria-hidden />
          {SHADOW_ACCEPTING_MESSAGE}
        </div>
      )}

      {rejecting && (
        <div
          className="flex items-center justify-center gap-2 text-[13px] py-10"
          style={{ color: 'var(--c-muted)' }}
          role="status"
          data-shadow-state="rejecting"
        >
          <Loader2 size={14} className="animate-spin" aria-hidden />
          {SHADOW_REJECTING_MESSAGE}
        </div>
      )}

      {!busy && diffLoading && (
        <div className="text-center text-[13px] py-10" style={{ color: 'var(--c-subtle)' }}>
          Loading…
        </div>
      )}

      {!busy && error && <ShadowDiffFailure error={error} />}

      {!busy && !diffLoading && !error && diff && (
        <ShadowDiffView diff={diff} onAccept={() => void onAccept(diff)} onReject={() => void onReject(diff)} />
      )}
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 overflow-auto nice-scroll">
      <div className="mx-auto" style={{ maxWidth: 920, padding: '24px 32px 48px' }}>
        {children}
      </div>
    </div>
  );
}

/** `shadow-gone` for a refused ref, `shadow-error` for anything else. */
function ShadowDiffFailure({ error }: { error: Error }) {
  if (error instanceof ApiError && error.code === 'SHADOW_NOT_FOUND') {
    return (
      <div data-shadow-state="gone">
        <EmptyState title={SHADOW_GONE_MESSAGE} />
      </div>
    );
  }
  return (
    <div
      className="rounded-md px-3 py-2 text-[12.5px]"
      style={{ background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.3)', color: '#dc2626' }}
      role="alert"
      data-shadow-state="error"
    >
      The shadow comparison failed: {error.message}
    </div>
  );
}

function ShadowDiffView({
  diff,
  onAccept,
  onReject,
}: {
  diff: ShadowDiffResponse;
  onAccept: () => void;
  onReject: () => void;
}) {
  const outside = diff.outsideSpecFiles.length;
  const blocked = acceptBlockedReason(diff);
  const rejectBlocked = rejectBlockedReason(diff);
  return (
    <div className="space-y-4">
      <div className="space-y-1" data-shadow-header>
        <div className="flex items-center gap-3">
          <div className="flex-1 min-w-0 truncate text-[14px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
            {diff.shadow.id}
          </div>
          {/* The reason sits on the wrapper: a disabled button gets no hover in every browser. */}
          <span title={blocked ?? undefined} data-shadow-accept-reason={blocked ?? undefined}>
            <button
              type="button"
              onClick={onAccept}
              disabled={blocked !== null}
              className="rounded-md flex items-center gap-1.5 px-2.5 py-1 text-[12.5px]"
              style={{
                background: 'var(--c-accent)',
                color: '#fff',
                opacity: blocked !== null ? 0.5 : 1,
                cursor: blocked !== null ? 'not-allowed' : 'pointer',
              }}
              data-shadow-accept
            >
              <Check size={13} aria-hidden />
              Accept
            </button>
          </span>
          {/* 2.1.97: Reject next to Accept — inactive only for a superseded shadow. */}
          <span title={rejectBlocked ?? undefined} data-shadow-reject-reason={rejectBlocked ?? undefined}>
            <button
              type="button"
              onClick={onReject}
              disabled={rejectBlocked !== null}
              className="rounded-md flex items-center gap-1.5 px-2.5 py-1 text-[12.5px]"
              style={{
                background: 'var(--c-card)',
                border: '1px solid rgba(220,38,38,0.45)',
                color: '#dc2626',
                opacity: rejectBlocked !== null ? 0.5 : 1,
                cursor: rejectBlocked !== null ? 'not-allowed' : 'pointer',
              }}
              data-shadow-reject
            >
              <X size={13} aria-hidden />
              Reject
            </button>
          </span>
        </div>
        <div className="flex flex-wrap items-baseline gap-3 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
          <span>
            base @ {shortSha(diff.base.sha)} → shadow @ {shortSha(diff.shadow.tipSha)}
          </span>
          {diff.masterAhead > 0 && (
            <span data-master-ahead>
              master +{diff.masterAhead} {diff.masterAhead === 1 ? 'commit' : 'commits'} since base
            </span>
          )}
          {/* 2.1.100 (M56): the Run's entry plan — an ABSOLUTE href (the router's basepath
              is this project's; the plan may lie in another), opened in a new tab. */}
          {diff.plan && (
            <span data-shadow-plan>
              Started from plan:{' '}
              <a
                href={planScreenHref(diff.plan)}
                target="_blank"
                rel="noopener"
                className="underline"
                style={{ color: 'var(--c-accent)' }}
                data-shadow-plan-link
              >
                {diff.plan.path}
              </a>
            </span>
          )}
        </div>
      </div>

      {outside > 0 && (
        <Banner
          testId="outside-spec"
          title={diff.outsideSpecFiles.join('\n')}
          below={
            // 2.1.106 (M56 mom65nly): every path of `outsideSpecFiles`, each expanding into
            // its preview (`GET /api/shadow-file-diff`) on the first expansion.
            <ul className="space-y-0.5 text-[12px] font-mono" data-shadow-outside-files>
              {diff.outsideSpecFiles.map((path) => (
                <ShadowFileDiffEntry key={path} diff={diff} path={path} />
              ))}
            </ul>
          }
        >
          This shadow also changes {outside} {outside === 1 ? 'file' : 'files'} outside the specification.
        </Banner>
      )}
      {diff.touchesReleases && <Banner testId="touches-releases">This shadow changes release files.</Banner>}
      {!diff.mergePreview && <Banner testId="no-merge-preview">Merge preview requires git 2.38 or newer</Banner>}

      {/* 2.1.106 (M56 mom65nly): under the banners, the Run's plan proposals — read-only, no buttons before the acceptance. */}
      {(legacyPlanProposals(diff)?.length ?? 0) > 0 && <ShadowPlanProposals proposals={legacyPlanProposals(diff)!} />}

      {diff.mode === 'shadow-only' && diff.conflicts.length > 0 && (
        <section
          className="rounded-md px-3 py-2"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
          data-shadow-conflicts
        >
          <h3 className="text-[12.5px] font-semibold mb-1" style={{ color: 'var(--c-ink)' }}>
            {SHADOW_CONFLICTS_HEADING}
          </h3>
          <ul className="space-y-0.5 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
            {/* 2.1.98: every entry expands into its conflict preview (`GET /api/shadow-conflict`). */}
            {diff.conflicts.map((path) => (
              <ShadowConflictEntry key={path} diff={diff} path={path} />
            ))}
          </ul>
        </section>
      )}

      <div data-shadow-delta>
        <DeltaSection
          entityChanges={diff.entities}
          pageChanges={diff.pages}
          emptyMessage={SHADOW_NO_CHANGES_MESSAGE}
          shadow={{ before: diff.before }}
        />
      </div>
    </div>
  );
}

function Banner({
  testId,
  title,
  below,
  children,
}: {
  testId: string;
  title?: string;
  below?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="rounded-md px-3 py-2 text-[12.5px]"
      style={{ background: 'rgba(217,119,6,0.10)', border: '1px solid rgba(217,119,6,0.35)', color: '#a87033' }}
      data-shadow-banner={testId}
    >
      {/* The tooltip sits on the message row only: `below` (the expandable list and its hunks) must not pop it up. */}
      <div className="flex items-center gap-2" role="status" title={title} data-shadow-banner-message>
        <AlertTriangle size={13} aria-hidden />
        <span>{children}</span>
      </div>
      {below && <div className="mt-1 ml-5">{below}</div>}
    </div>
  );
}
