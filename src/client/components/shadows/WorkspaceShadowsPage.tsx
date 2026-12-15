import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, GitMerge, Loader2, X } from 'lucide-react';
import type {
  ShadowAcceptRequest,
  ShadowAcceptResponse,
  ShadowDiffProject,
  ShadowDiffResponse,
  ShadowRejectRequest,
  ShadowRejectResponse,
} from '../../../shared/entities.js';
import type { GitErrorRecovery } from '../../../shared/git.js';
import { useAcceptShadow, useRejectShadow, useShadowDiff } from '../../hooks/useReleases.js';
import { useWorkspaceRepoRoot, useWorkspaceShadowList } from '../../hooks/useWorkspaceShadows.js';
import { ApiError } from '../../lib/api-core.js';
import { shadowDiffKey } from '../../lib/release-diff-invalidation.js';
import { openModal, showGitErrorModal, toast } from '../../ui/events.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { DeltaSection } from '../release/DeltaSection.js';
import { ShadowConflictEntry } from '../release/ShadowConflictEntry.js';
import { ShadowCodeFileEntry, ShadowFileDiffEntry } from '../release/ShadowFileDiffEntry.js';
import { ShadowPlanFileGroups } from '../release/ShadowPlanFileGroups.js';
import { ShadowArtifactFileGroups } from '../release/ShadowArtifactFileGroups.js';
import { ShadowRepoRootContext } from './shadow-repo-context.js';
import {
  INTERRUPTED_LABEL,
  STOPPED_AT_TIME_LIMIT_LABEL,
  STOPPED_ON_CANCEL_LABEL,
} from '../workspace-runs/remote-runs-shared.js';

/** The states of the screen (ui-view `workspace-shadows` → `states`). */
export const SHADOW_NONE_MESSAGE = 'No shadows to compare.';
export const SHADOW_GONE_MESSAGE = 'This shadow no longer exists, has been accepted or rejected.';
export const SHADOW_NO_CHANGES_MESSAGE = 'Accepting this shadow would change nothing in the release content of any project.';
export const SHADOW_NO_REPO_MESSAGE = 'Shadows need a git repository — this workspace has none.';
const SHADOW_CONFLICTS_HEADING = 'Conflicts with master — showing what the shadow changed';
const SHADOW_ACCEPTING_MESSAGE = 'Accepting the shadow…';
const SHADOW_REJECTING_MESSAGE = 'Rejecting the shadow…';
/** The dopisek of a project group whose project gets a release (`releaseProjects`). */
export const NEW_RELEASE_NOTE = 'new release';
export const NO_RELEASE_PROJECT_REASON = 'No project would get a release';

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

/** 2.1.121 (M56 mom65nly): the success toast — „Shadow accepted as release {name} in {N} project(s)”. */
export function acceptedToastMessage(accepted: ShadowAcceptResponse): string {
  const n = accepted.releases.length;
  return `Shadow accepted as release ${accepted.releases[0]?.release.name ?? ''} in ${n} ${n === 1 ? 'project' : 'projects'}`;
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
 * 2.1.47 (M56 L5 mom65nly „Toasty przyjęcia”) — the refusals answered with a
 * `warning` toast carrying the reason: every `ACCEPT_*` code except
 * `ACCEPT_FAILED` (an `error`) and `ACCEPT_ABORT_FAILED` (the repair window) —
 * 2.1.121: `ACCEPT_PROJECT_NOT_READY` and `ACCEPT_NO_RELEASE_PROJECT`
 * included — `SHADOW_NOT_FOUND`, `GIT_UNAVAILABLE` and the validation of the
 * release name and description (the release-mutation taxonomy).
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
export const isAcceptWarning = (code: string) =>
  ACCEPT_WARNING_CODES.has(code) || (code.startsWith('ACCEPT_') && code !== 'ACCEPT_FAILED' && code !== 'ACCEPT_ABORT_FAILED');

/**
 * The repair window's `recovery` of one git result of a success (`gitSync` or
 * `gitPush`): only `status: 'error'` gives one (M28 rhj0h9rl). A `gitSync`
 * error answers `gitPush: null`, and the commit and the push are one per
 * acceptance, so one acceptance has at most one.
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
 * Why Accept is inactive, or `null` when it is active (the result forecasts no
 * refusal, M56 `nemiv2qh`): no `supersededBy`, no `conflicts` (the hint lists
 * the files), an empty `outsideProjectFiles` (the hint lists the paths),
 * `touchesReleases: false` and (2.1.121) a non-empty `releaseProjects`
 * („No project would get a release”).
 */
export function acceptBlockedReason(diff: ShadowDiffResponse): string | null {
  const reasons: string[] = [];
  if (diff.supersededBy && diff.supersededBy.length > 0) {
    reasons.push(`Superseded by ${diff.supersededBy.join(', ')} — accept the end of the chain`);
  }
  if (diff.conflicts.length > 0) {
    reasons.push(`Conflicts with master in ${diff.conflicts.length} ${diff.conflicts.length === 1 ? 'file' : 'files'}:\n${diff.conflicts.join('\n')}`);
  }
  if (diff.outsideProjectFiles.length > 0) {
    reasons.push(`The shadow changes files outside the workspace projects:\n${diff.outsideProjectFiles.join('\n')}`);
  }
  if (diff.touchesReleases) reasons.push('The shadow changes release files.');
  if ((diff.releaseProjects ?? []).length === 0) reasons.push(NO_RELEASE_PROJECT_REASON);
  return reasons.length > 0 ? reasons.join('\n') : null;
}

/** 2.1.176 — the badge of a Remote Run stopped on a question of its workflow run. */
export const RUN_STATE_WAITING_LABEL = 'waiting';

/**
 * 2.1.176 (ui-view `workspace-shadows` → „Nagłówek”, M56 `7mnfazxx`): the
 * badge of the Remote Run's state beside the plan line, labelled as in the
 * row of `workspace-runs` — „waiting” at `runState = waiting`; at
 * `runState = interrupted` by `stopSignal`: „Stopped at time limit”
 * (`deadline`), „Stopped on cancel” (`cancel`), „Interrupted” (none).
 * `null` — no badge — at `runState = done` and without `runState`. The
 * state never touches Accept or Reject.
 */
export function runStateBadgeLabel(diff: Pick<ShadowDiffResponse, 'runState' | 'stopSignal'>): string | null {
  if (diff.runState === 'waiting') return RUN_STATE_WAITING_LABEL;
  if (diff.runState === 'interrupted') {
    if (diff.stopSignal === 'deadline') return STOPPED_AT_TIME_LIMIT_LABEL;
    if (diff.stopSignal === 'cancel') return STOPPED_ON_CANCEL_LABEL;
    return INTERRUPTED_LABEL;
  }
  return null;
}

/** The hint of an active Accept: „Creates a release in: {project names}”. */
export function acceptActiveHint(diff: ShadowDiffResponse): string {
  return `Creates a release in: ${(diff.releaseProjects ?? []).map((p) => p.projectName).join(', ')}`;
}

/** Whether a project group carries any change of release content (pages, entities, files). */
function groupHasChanges(group: ShadowDiffProject): boolean {
  if (group.kind === 'files') return (group.files ?? []).length > 0;
  return (
    (group.entities ?? []).some((e) => e.op !== 'noop') || (group.pages ?? []).some((p) => p.op !== 'noop')
  );
}

const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * 2.1.139 (M56 mom65nly, ui-view `workspace-shadows` → „Filtr”, param `scope`):
 * the scope of the screen's filter — `project:<projectId>` for a project of the
 * comparison's groups, `outside` for the files outside the projects; absent = All.
 */
export const OUTSIDE_SCOPE = 'outside';
export const ALL_FILTER_LABEL = 'All';
export const OUTSIDE_FILTER_LABEL = 'Outside projects';
export const projectScope = (projectId: string) => `project:${projectId}`;

/** „No conflicts in this project ({N} in other projects)” — a project filter whose group has no conflict. */
export function noProjectConflictsMessage(otherConflicts: number): string {
  return `No conflicts in this project (${otherConflicts} in other projects)`;
}

/** One entry of the filter beside `All`: its `scope` value, its name and its count. */
export interface ShadowFilterEntry {
  scope: string;
  label: string;
  count: number;
}

/** The entities and pages of a `spec` group, or the files of a code group — the changes the group renders. */
function groupChangeCount(group: ShadowDiffProject): number {
  if (group.kind === 'files') return (group.files ?? []).length;
  return (
    (group.entities ?? []).filter((e) => e.op !== 'noop').length + (group.pages ?? []).filter((p) => p.op !== 'noop').length
  );
}

/**
 * The filter's entries beside `All`, in the order of the groups: one per
 * project of `projects` whose count — its group's entities and pages (or
 * files) plus its `planFiles` and (2.1.149) `artifactFiles` items — is above
 * zero, then `Outside projects` at a non-empty `outsideProjectFiles` (its
 * length). A project whose `spec` group has no pages, entities, plans, patches
 * and briefs (changed only in roots the screen does not show) gets no entry;
 * its group stands at `All`.
 */
export function shadowFilterEntries(diff: ShadowDiffResponse): ShadowFilterEntry[] {
  const planFiles = diff.planFiles ?? [];
  const artifactFiles = diff.artifactFiles ?? [];
  const entries: ShadowFilterEntry[] = [];
  for (const group of diff.projects ?? []) {
    const count =
      groupChangeCount(group) +
      planFiles.filter((p) => p.projectId === group.projectId).length +
      artifactFiles.filter((p) => p.projectId === group.projectId).length;
    if (count > 0) entries.push({ scope: projectScope(group.projectId), label: group.projectName, count });
  }
  if (diff.outsideProjectFiles.length > 0) {
    entries.push({ scope: OUTSIDE_SCOPE, label: OUTSIDE_FILTER_LABEL, count: diff.outsideProjectFiles.length });
  }
  return entries;
}

/** The label of an entry: „{name} (N)”. */
export const filterEntryLabel = (entry: { label: string; count: number }) => `${entry.label} (${entry.count})`;

/**
 * 2.1.121 (M56 L5 mom65nly, ui-view `workspace-shadows`) — the shadows of the
 * workspace's repository on one WORKSPACE screen, `/workspace/shadows`: what
 * accepting a shadow would change in the repository's projects, its
 * acceptance and its rejection. The screen replaces the Shadows tab of
 * `/releases`.
 *
 * - The repository is the `repoRoot` param, else the workspace's repository
 *   (`useWorkspaceRepoRoot`); without one the screen is `shadow-no-repo`.
 *   Every call carries `repoRoot` (`ShadowRepoRootContext` for the entries).
 * - The picker „Shadow:” is fed by `GET /api/git/shadows` and preset from
 *   `ref` (`requestedRef`); a shadow with `supersededBy` is marked
 *   „superseded”.
 * - The header names the shadow, `base @ <sha> → shadow @ <sha>`, „master +N
 *   commits since base” at `masterAhead > 0` and „Started from plan: {path}”
 *   with `plan`; Accept and Reject sit beside it.
 * - Banners: `outsideProjectFiles` (each path expands into its file preview),
 *   `touchesReleases`, `mergePreview: false`.
 * - `shadow-only` mode puts the conflict list above the groups.
 * - A group per project the shadow changes: „{project name}” with „new
 *   release” for a project of `releaseProjects`; a spec project renders its
 *   delta as Compare does (cards in their shadow form, links absolute in the
 *   group's project), a code project lists its files; the plan group and
 *   (2.1.149) the patch and brief groups of the project stand by it.
 * - States: `shadow-no-repo`, `shadow-none`, `shadow-gone`,
 *   `shadow-no-changes` (plan groups still shown, Accept stays active),
 *   `shadow-error`, `shadow-accepting`, `shadow-rejecting`.
 */
export function WorkspaceShadowsPage({
  requestedRef,
  requestedRepoRoot,
  requestedScope,
  onClearShadowRef,
  onScopeChange,
}: {
  requestedRef?: string;
  requestedRepoRoot?: string;
  /** The `scope` param: `project:<projectId>`, `outside`, absent = All. */
  requestedScope?: string;
  /** Drops the screen's `ref` and `scope` params — after an acceptance and a `deleted` / `local-only` rejection. */
  onClearShadowRef?: () => void;
  /** Writes the `scope` param (replacing the history entry); `undefined` drops it (All). */
  onScopeChange?: (scope: string | undefined) => void;
}) {
  const { repoRoot, isLoading: repoLoading } = useWorkspaceRepoRoot(requestedRepoRoot);
  const { data: list, isLoading: listLoading, error: listError } = useWorkspaceShadowList(repoRoot);
  const shadows = list?.shadows ?? [];

  // The user's own pick; a new `ref` replaces it.
  const [picked, setPicked] = useState<string | null>(null);
  // The ids an acceptance or a rejection has just removed: the selection lets
  // go of them at once — neither `ref` nor the first-listed fallback picks one
  // again while the list refetches.
  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());
  const [releasingRef, setReleasingRef] = useState(false);
  const [seenRef, setSeenRef] = useState(requestedRef);
  if (seenRef !== requestedRef) {
    // The screen's own echo (the `ref` dropped after an accept / reject) keeps `dropped`.
    const echo = releasingRef && requestedRef === undefined;
    setSeenRef(requestedRef);
    setPicked(null);
    setReleasingRef(false);
    if (!echo) setDropped(new Set());
  }
  // The filter's scope: the `scope` param, and the user's pick until the param echoes it.
  const [scope, setScope] = useState(requestedScope);
  const [seenScope, setSeenScope] = useState(requestedScope);
  if (seenScope !== requestedScope) {
    setSeenScope(requestedScope);
    setScope(requestedScope);
  }
  function selectScope(next: string | undefined) {
    setScope(next);
    onScopeChange?.(next);
  }
  const presetRef = requestedRef && !dropped.has(requestedRef) ? requestedRef : null;
  // ASSUMPTION:dev-4602 — without a `ref` the first listed shadow is preselected.
  const activeRef = picked ?? presetRef ?? shadows.find((s) => !dropped.has(s.id))?.id ?? null;

  const { data: diff, isLoading: diffLoading, error } = useShadowDiff(repoRoot, activeRef);

  // 2.1.139 (ui-view `workspace-shadows` → param `scope`): a `scope` without an
  // entry in the current shadow is dropped once its comparison arrives (the
  // history entry is replaced) and the screen shows everything. The picker
  // keeps `scope`: a new shadow only re-checks it against its own comparison.
  const diffShadowId = diff?.shadow.id ?? null;
  useEffect(() => {
    if (!diff || scope === undefined || diffShadowId !== activeRef) return;
    if (shadowFilterEntries(diff).some((e) => e.scope === scope)) return;
    setScope(undefined);
    onScopeChange?.(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check only when the comparison or the scope changes
  }, [diff, scope, diffShadowId, activeRef]);

  /** An accepted or a `deleted` / `local-only` rejected shadow: the selection lets go, `ref` and `scope` leave the URL. */
  function letGo(ids: Iterable<string>) {
    setDropped(new Set(ids));
    setPicked(null);
    setScope(undefined);
    if ((requestedRef || requestedScope) && onClearShadowRef) {
      if (requestedRef) setReleasingRef(true);
      onClearShadowRef();
    }
  }

  const qc = useQueryClient();
  // The acceptance: a success toasts „Shadow accepted as release {name} in {N}
  // project(s)” (or opens the repair window on a git error) and drops `ref`. A
  // refusal: a `warning` with the reason (`ACCEPT_STALE` also refetches the
  // preview), `ACCEPT_FAILED` an `error` noting that nothing was changed,
  // `ACCEPT_ABORT_FAILED` the repair window with its `recovery`.
  const accept = useAcceptShadow({
    onSuccess: (accepted: ShadowAcceptResponse, input: ShadowAcceptRequest) => {
      const recovery = gitRecoveryOf(accepted.gitSync) ?? gitRecoveryOf(accepted.gitPush);
      const gitError = accepted.gitSync?.status === 'error' || accepted.gitPush?.status === 'error';
      if (!gitError) toast.success(acceptedToastMessage(accepted));
      letGo([input.ref]);
      if (recovery) void openModal('git-sync-recover', { recovery });
    },
    onError: (err: Error, input: ShadowAcceptRequest) => {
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
          if (err.code === 'ACCEPT_STALE') void qc.invalidateQueries({ queryKey: shadowDiffKey(input.repoRoot, input.ref) });
          return;
        }
      }
      toast.error(err.message);
    },
  });
  const accepting = accept.isPending;

  // The rejection. Every 200 answer invalidates `['git-shadows']` and
  // `['shadow-diff']` (the hook). `deleted` / `local-only` also clear the
  // selection and `ref`; with `remote-only` the shadow stays until the next Fetch.
  const reject = useRejectShadow({
    onSuccess: (result: ShadowRejectResponse, input: ShadowRejectRequest) => {
      if (result.outcome === 'remote-only') {
        toast.warning(REJECT_REMOTE_ONLY_MESSAGE);
        return;
      }
      if (result.outcome === 'deleted') toast.success(rejectedToastMessage(input.expectedRejectSet.length));
      else toast.warning(REJECT_LOCAL_ONLY_MESSAGE);
      letGo([input.ref, ...result.rejected, ...input.expectedRejectSet.map((s) => s.id)]);
    },
    onError: (err: Error, input: ShadowRejectRequest) => {
      if (err instanceof ApiError) {
        if (err.code === 'REJECT_STALE') {
          toast.warning(REJECT_STALE_MESSAGE);
          void qc.invalidateQueries({ queryKey: shadowDiffKey(input.repoRoot, input.ref) });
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
  async function onReject(root: string, current: ShadowDiffResponse) {
    const rejectSet = rejectSetOf(current);
    const confirmed = await openModal('shadow-reject', {
      repoRoot: root,
      shadowId: current.shadow.id,
      tipSha: current.shadow.tipSha,
      rejectSet,
    });
    if (!confirmed) return;
    reject.mutate({ repoRoot: root, ref: current.shadow.id, expectedTipSha: current.shadow.tipSha, expectedRejectSet: rejectSet });
  }

  /** Accept → the `shadow-accept` window over the CURRENT preview answer → the request. */
  async function onAccept(root: string, current: ShadowDiffResponse) {
    const fields = await openModal('shadow-accept', {
      repoRoot: root,
      shadowId: current.shadow.id,
      tipSha: current.shadow.tipSha,
      headSha: current.head.sha,
      commits: current.commits,
      releaseProjects: current.releaseProjects ?? [],
    });
    if (!fields) return;
    accept.mutate({
      repoRoot: root,
      ref: current.shadow.id,
      name: fields.name,
      description: fields.description,
      expectedTipSha: current.shadow.tipSha,
      expectedHeadSha: current.head.sha,
    });
  }

  if (repoLoading) {
    return (
      <Frame>
        <Loading />
      </Frame>
    );
  }

  if (!repoRoot) {
    return (
      <Frame>
        <div data-shadow-state="no-repo">
          <EmptyState title={SHADOW_NO_REPO_MESSAGE} />
        </div>
      </Frame>
    );
  }

  // A failed refetch keeps React Query's previous `data` next to the new
  // `error`; the screen never shows that stale data — a failure is the state, alone.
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
        <div data-shadow-state="none">
          <EmptyState title={SHADOW_NONE_MESSAGE} />
        </div>
      </Frame>
    );
  }

  // A shadow named by the URL but no longer listed stays selectable, so the
  // picker shows what the screen is about.
  const listed = shadows.map((s) => s.id);
  const options = activeRef && !listed.includes(activeRef) ? [activeRef, ...listed] : listed;
  const superseded = new Set(shadows.filter((s) => s.supersededBy && s.supersededBy.length > 0).map((s) => s.id));

  return (
    <ShadowRepoRootContext.Provider value={repoRoot}>
      <Frame>
        <div className="flex items-center gap-2 mb-4 text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
          <GitMerge size={14} style={{ color: 'var(--c-accent)' }} />
          <span>Shadow:</span>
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

        {accepting && <BusyState state="accepting" message={SHADOW_ACCEPTING_MESSAGE} />}
        {rejecting && <BusyState state="rejecting" message={SHADOW_REJECTING_MESSAGE} />}

        {!busy && diffLoading && <Loading />}

        {!busy && error && <ShadowDiffFailure error={error} />}

        {!busy && !diffLoading && !error && diff && (
          <ShadowDiffView
            diff={diff}
            scope={scope}
            onScope={selectScope}
            onAccept={() => void onAccept(repoRoot, diff)}
            onReject={() => void onReject(repoRoot, diff)}
          />
        )}
      </Frame>
    </ShadowRepoRootContext.Provider>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 overflow-auto nice-scroll" data-workspace-shadows>
      <div className="mx-auto" style={{ maxWidth: 920, padding: '24px 32px 48px' }}>
        <h2 className="text-[18px] font-semibold tracking-tight mb-4" style={{ color: 'var(--c-ink)' }}>
          Shadows
        </h2>
        {children}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="text-center text-[13px] py-10" style={{ color: 'var(--c-subtle)' }}>
      Loading…
    </div>
  );
}

function BusyState({ state, message }: { state: 'accepting' | 'rejecting'; message: string }) {
  return (
    <div
      className="flex items-center justify-center gap-2 text-[13px] py-10"
      style={{ color: 'var(--c-muted)' }}
      role="status"
      data-shadow-state={state}
    >
      <Loader2 size={14} className="animate-spin" aria-hidden />
      {message}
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
  scope,
  onScope,
  onAccept,
  onReject,
}: {
  diff: ShadowDiffResponse;
  scope?: string;
  onScope: (scope: string | undefined) => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const outside = diff.outsideProjectFiles.length;
  const allGroups = diff.projects ?? [];
  const releaseProjectIds = new Set((diff.releaseProjects ?? []).map((p) => p.projectId));
  const noChanges = !allGroups.some(groupHasChanges);

  // The filter is a view only: it narrows what is shown, never the diff that
  // Accept and Reject (and their windows and payloads) work on. A scope without
  // an entry in this shadow narrows nothing.
  const filterEntries = shadowFilterEntries(diff);
  const activeScope = scope !== undefined && filterEntries.some((e) => e.scope === scope) ? scope : undefined;
  const scopedProjectId = activeScope?.startsWith('project:') ? activeScope.slice('project:'.length) : null;
  const outsideScope = activeScope === OUTSIDE_SCOPE;
  const scopedGroup = scopedProjectId !== null ? allGroups.find((g) => g.projectId === scopedProjectId) : undefined;

  const groups = outsideScope ? [] : scopedProjectId !== null ? allGroups.filter((g) => g.projectId === scopedProjectId) : allGroups;
  // A plan, patch or brief file of a project without a delta group still gets
  // its group, after the groups (at All only).
  const grouped = new Set(allGroups.map((g) => g.projectId));
  const orphanPlanProjects =
    activeScope === undefined
      ? [...new Set((diff.planFiles ?? []).map((p) => p.projectId))].filter((id) => !grouped.has(id))
      : [];
  const orphanArtifactProjects =
    activeScope === undefined
      ? [...new Set((diff.artifactFiles ?? []).map((p) => p.projectId))].filter((id) => !grouped.has(id))
      : [];

  // The conflict list: a project's own `conflicts`, the outside files' conflicts, or all of them.
  const outsideFiles = new Set(diff.outsideProjectFiles);
  const shownConflicts = scopedGroup
    ? (scopedGroup.conflicts ?? [])
    : outsideScope
      ? diff.conflicts.filter((path) => outsideFiles.has(path))
      : diff.conflicts;
  const showConflictList = diff.mode === 'shadow-only' && diff.conflicts.length > 0 && (!outsideScope || shownConflicts.length > 0);

  const blocked = acceptBlockedReason(diff);
  const rejectBlocked = rejectBlockedReason(diff);
  const acceptHint = blocked ?? acceptActiveHint(diff);
  const runStateBadge = runStateBadgeLabel(diff);
  return (
    <div className="space-y-4">
      <div className="space-y-1" data-shadow-header>
        <div className="flex items-center gap-3">
          <div className="flex-1 min-w-0 truncate text-[14px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
            {diff.shadow.id}
          </div>
          {/* The hint sits on the wrapper: a disabled button gets no hover in every browser. */}
          <span title={acceptHint} data-shadow-accept-reason={blocked ?? undefined} data-shadow-accept-hint={acceptHint}>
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
          {/* The Run's entry plan — an ABSOLUTE href in its project, opened in a new tab. */}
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
          {/* 2.1.176: the Remote Run's state — only when it is present and not `done`. */}
          {runStateBadge !== null && (
            <span
              className="rounded px-1.5 py-0.5 text-[11.5px] font-sans"
              style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: 'var(--c-ink)' }}
              data-shadow-run-state={diff.runState}
            >
              {runStateBadge}
            </span>
          )}
        </div>
      </div>

      {filterEntries.length >= 2 && (
        <ShadowFilter entries={filterEntries} active={activeScope} onSelect={onScope} />
      )}

      {outside > 0 && (
        <Banner
          testId="outside-projects"
          title={diff.outsideProjectFiles.join('\n')}
          below={
            // Every path of `outsideProjectFiles`, each expanding into its preview
            // (`GET /api/shadow-file-diff`) on the first expansion. A project
            // filter shortens the banner to its sentence.
            scopedProjectId === null ? (
              <ul className="space-y-0.5 text-[12px] font-mono" data-shadow-outside-files>
                {diff.outsideProjectFiles.map((path) => (
                  <ShadowFileDiffEntry key={path} diff={diff} path={path} />
                ))}
              </ul>
            ) : undefined
          }
        >
          This shadow also changes {outside} {outside === 1 ? 'file' : 'files'} outside the workspace projects.
        </Banner>
      )}
      {diff.touchesReleases && <Banner testId="touches-releases">This shadow changes release files.</Banner>}
      {!diff.mergePreview && <Banner testId="no-merge-preview">Merge preview requires git 2.38 or newer</Banner>}

      {showConflictList && (
        <section
          className="rounded-md px-3 py-2"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
          data-shadow-conflicts
        >
          <h3 className="text-[12.5px] font-semibold mb-1" style={{ color: 'var(--c-ink)' }}>
            {SHADOW_CONFLICTS_HEADING}
          </h3>
          {shownConflicts.length > 0 ? (
            <ul className="space-y-0.5 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
              {shownConflicts.map((path) => (
                <ShadowConflictEntry key={path} diff={diff} path={path} />
              ))}
            </ul>
          ) : (
            <div className="text-[12px]" style={{ color: 'var(--c-muted)' }} data-shadow-conflicts-none>
              {noProjectConflictsMessage(diff.conflicts.length)}
            </div>
          )}
        </section>
      )}

      {noChanges && (
        <div
          className="text-center py-12 rounded-lg text-[12.5px]"
          style={{ background: 'var(--c-card)', border: '1px dashed var(--c-hair-strong)', color: 'var(--c-subtle)' }}
          data-shadow-state="no-changes"
        >
          {SHADOW_NO_CHANGES_MESSAGE}
        </div>
      )}

      <div className="space-y-8" data-shadow-delta>
        {groups.map((group) => (
          <ProjectGroup
            key={group.projectId}
            diff={diff}
            group={group}
            newRelease={releaseProjectIds.has(group.projectId)}
            showDelta={!noChanges}
          />
        ))}
        {orphanPlanProjects.map((projectId) => (
          <ShadowPlanFileGroups key={projectId} diff={diff} projectId={projectId} />
        ))}
        {orphanArtifactProjects.map((projectId) => (
          <ShadowArtifactFileGroups key={`artifacts/${projectId}`} diff={diff} projectId={projectId} />
        ))}
      </div>
    </div>
  );
}

/**
 * One project of the repository the shadow changes: the heading „{project
 * name}” (with „new release” for a project of `releaseProjects`), the delta —
 * pages and entities as in Compare, or the list of changed files for a project
 * with a code root — the plan group of the project and (2.1.149) its patch
 * and brief groups.
 */
function ProjectGroup({
  diff,
  group,
  newRelease,
  showDelta,
}: {
  diff: ShadowDiffResponse;
  group: ShadowDiffProject;
  newRelease: boolean;
  showDelta: boolean;
}) {
  const hasChanges = groupHasChanges(group);
  return (
    <section className="space-y-3" data-shadow-project={group.projectId} data-shadow-project-kind={group.kind}>
      <h3 className="flex items-baseline gap-2 text-[14px] font-semibold" style={{ color: 'var(--c-ink)' }} data-shadow-project-heading>
        <span>{group.projectName}</span>
        {newRelease && (
          <span className="text-[11.5px] font-mono font-normal" style={{ color: 'var(--c-accent)' }} data-shadow-project-new-release>
            {NEW_RELEASE_NOTE}
          </span>
        )}
      </h3>
      {showDelta && hasChanges && group.kind === 'spec' && (
        <DeltaSection
          entityChanges={group.entities ?? []}
          pageChanges={group.pages ?? []}
          emptyMessage={SHADOW_NO_CHANGES_MESSAGE}
          shadow={{ before: group.before, projectId: group.projectId }}
        />
      )}
      {showDelta && hasChanges && group.kind === 'files' && <ProjectFileList diff={diff} files={group.files ?? []} />}
      <ShadowPlanFileGroups diff={diff} projectId={group.projectId} />
      <ShadowArtifactFileGroups diff={diff} projectId={group.projectId} />
    </section>
  );
}

/**
 * The filter switcher „All (N) | {project name} (N) | … | Outside projects (N)”:
 * `All` carries the sum of the entries; picking an entry writes `scope`, `All`
 * drops it.
 */
function ShadowFilter({
  entries,
  active,
  onSelect,
}: {
  entries: ShadowFilterEntry[];
  active: string | undefined;
  onSelect: (scope: string | undefined) => void;
}) {
  const total = entries.reduce((sum, e) => sum + e.count, 0);
  const items: Array<{ scope: string | undefined; label: string }> = [
    { scope: undefined, label: filterEntryLabel({ label: ALL_FILTER_LABEL, count: total }) },
    ...entries.map((e) => ({ scope: e.scope, label: filterEntryLabel(e) })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 text-[12.5px]" role="group" aria-label="Filter" data-shadow-filter>
      {items.map((item) => {
        const selected = item.scope === active;
        return (
          <button
            key={item.scope ?? ''}
            type="button"
            onClick={() => {
              if (!selected) onSelect(item.scope);
            }}
            aria-pressed={selected}
            className="rounded-md px-2.5 py-1"
            style={{
              background: selected ? 'var(--c-accent)' : 'var(--c-card)',
              border: '1px solid var(--c-hair)',
              color: selected ? '#fff' : 'var(--c-ink)',
            }}
            data-shadow-filter-entry={item.scope ?? 'all'}
            data-selected={selected ? '' : undefined}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The changed files of a project with a code root: the path and its label;
 * 2.1.139 (M56 `pxj5amp1`) each entry expands into the file preview.
 */
function ProjectFileList({ diff, files }: { diff: ShadowDiffResponse; files: NonNullable<ShadowDiffProject['files']> }) {
  return (
    <ul className="space-y-1" data-shadow-project-files>
      {files.map((f) => (
        <ShadowCodeFileEntry key={f.path} diff={diff} file={f} />
      ))}
    </ul>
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
