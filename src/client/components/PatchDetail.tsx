import { useState } from 'react';
import { SegmentedControl } from './SegmentedControl.js';
import { Link } from '@tanstack/react-router';
import { FileWarning, Settings } from 'lucide-react';
import { usePatch, useCreatePatchThread, useSetPatchState } from '../hooks/usePatches.js';
import { patchStateOf } from '../lib/patches-api.js';
import type { PatchState } from '../../shared/root-kinds.js';
import { useReleaseList } from '../hooks/useReleases.js';
import { useChatStore } from '../state/chat.js';
import { useArtifactThreads } from '../hooks/useArtifactThreads.js';
import { PatchEditor } from './PatchEditor.js';
import { ArtifactThreadsPanel } from './ArtifactThreadsPanel.js';
import { FileVersionHistory } from './FileVersionHistory.js';
import { PatchStateBadge } from './AppliedBadge.js';
import { Badge } from '../host-ui-kit/actions/Badge.js';
import { EnumBadgePicker } from '../host-ui-kit/pickers/EnumBadgePicker.js';
import { PatchRunWorkflowAction, PatchWorkflowRunBadges } from './workflow-runs/PatchWorkflowRunActions.js';

interface Props {
  patchPath: string;
}

type ViewTab = 'artifact' | 'threads' | 'history';

/** 2.2.47 — the three values of the Settings popover's state picker. */
const STATE_OPTIONS: { value: PatchState; label: string; color: string }[] = [
  { value: 'pending', label: 'pending', color: 'var(--c-yellow-ink)' },
  { value: 'applied', label: 'applied', color: 'var(--c-green)' },
  { value: 'rejected', label: 'rejected', color: 'var(--c-red)' },
];

/**
 * M23 patch detail page. Modelled on BriefDetail — the artifact, threads and
 * history panes collapsed into tabs.
 *
 * 2.2.47 (ui-view `patch-page`, M23 `m23fmt01`, `z0xgexf6`) — the patch's
 * mutable field is the three-value `state` (`pending` | `applied` |
 * `rejected`) with the companion `rejected_reason`. The header shows the
 * state badge (resolved by `patchStateOf`) and, under `rejected`, the full
 * reason under the header. The Settings popover holds a three-value state
 * picker and a reason field; Save sends `{ frontmatter: { state,
 * rejected_reason? } }` and stays disabled while `rejected` has an empty
 * (trimmed) reason. The user may set any state, revert a rejection or edit
 * only the reason; the agent moves the state only out of `pending`.
 *
 * 2.1.102 (ui-view `patch-page`) — the History tab: the patch file's version
 * axis, the same `FileVersionHistory` panel as briefs and plans, over the
 * generic `GET /api/artifacts/patch/<path>/versions`. It shows content changes
 * only: a state change adds no entry (the `patches` axis is the body,
 * M36 `m10appl1`).
 *
 * 2.1.121 (ui-view `patch-page`, M23 `m23rel01`) — the header names the
 * release the patch is pinned to (its `release` field) with a link to the
 * release detail, or "Release unknown" when the field is absent (a legacy
 * patch with `brief` included) or names no release of this project. No link
 * to a brief: the relation patch↔brief is gone.
 *
 * 2.1.199 (ui-view `patch-page`, M66 `k4f5501k`) — the places of the workflow
 * engine's fragment: `Run workflow…` beside „Change spec according to patch”
 * and, in the header, the badge of the patch's last run with `Cancel`
 * (`PatchWorkflowRunActions`; 2.2.8: gone without the subject `patches`).
 */
export function PatchDetail({ patchPath }: Props) {
  const { data: patch, isLoading } = usePatch(patchPath);
  const { data: releases } = useReleaseList();
  const createThread = useCreatePatchThread(patchPath);
  // 0.1.139: the panel owns its list (generic GET /api/artifacts/patch/:path/threads)
  // instead of reading `.threads` off the detail response.
  const threadsQuery = useArtifactThreads('patch', patchPath);
  const setState = useSetPatchState(patchPath);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const [view, setView] = useState<ViewTab>('artifact');
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The popover edits a draft; it is seeded from the file each time it opens.
  const [draftState, setDraftState] = useState<PatchState>('pending');
  const [draftReason, setDraftReason] = useState('');

  if (isLoading || !patch) {
    return (
      <div className="flex-1 flex items-center justify-center px-10">
        <div className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          {isLoading ? 'Loading patch…' : 'Patch not found'}
        </div>
      </div>
    );
  }

  const fm = patch.frontmatter;
  // 2.2.47: the server sends `state` resolved (predecessor `applied`, default
  // `pending`, a dead `status` key ignored); `patchStateOf` is the one reader.
  const state = patchStateOf(fm);
  const rejectedReason =
    state === 'rejected' && typeof fm.rejected_reason === 'string' ? fm.rejected_reason : '';
  const saveBlocked = draftState === 'rejected' && draftReason.trim().length === 0;

  const toggleSettings = () => {
    if (!settingsOpen) {
      setDraftState(state);
      setDraftReason(rejectedReason);
      // A refusal from an earlier save does not outlive the popover.
      setState.reset();
    }
    setSettingsOpen((v) => !v);
  };

  const changeDraftState = (v: PatchState) => {
    if (setState.isError) setState.reset();
    setDraftState(v);
  };
  const changeDraftReason = (v: string) => {
    if (setState.isError) setState.reset();
    setDraftReason(v);
  };

  const handleSaveState = () => {
    if (saveBlocked || setState.isPending) return;
    // `mutate`, not `mutateAsync`: a refused save (400 INVALID_FIELD_VALUE, a
    // 409 after a concurrent agent write) lands in `setState.error`, shown under
    // Save, instead of an unhandled promise rejection.
    setState.mutate(
      draftState === 'rejected'
        ? { state: 'rejected', rejectedReason: draftReason.trim() }
        : { state: draftState },
    );
  };
  const saveError = setState.error
    ? setState.error instanceof Error && setState.error.message
      ? setState.error.message
      : 'The state could not be saved'
    : null;
  const releaseField = typeof fm.release === 'string' && fm.release.length > 0 ? fm.release : null;
  // Known only once the release list is read and names it; until then nothing is claimed.
  const release =
    releaseField !== null && releases?.some((r) => r.name === releaseField) ? releaseField : null;
  const releaseUnknown = releases !== undefined && release === null;

  const handleNewThread = async () => {
    const result = await createThread.mutateAsync(undefined);
    setChatThreadId(result.threadId);
    setChatOpen(true);
  };

  const handleOpenThread = (threadId: string) => {
    setChatThreadId(threadId);
    setChatOpen(true);
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0">
      <header
        className="flex items-center gap-2 px-5 py-2.5 relative"
        style={{ borderBottom: '1px solid var(--c-hair)', background: 'var(--c-bg)' }}
      >
        <FileWarning size={16} style={{ color: 'var(--c-accent)' }} />
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="text-[13px] font-semibold truncate"
            style={{ color: 'var(--c-ink)', maxWidth: 320 }}
          >
            {patch.title}
          </span>
          {/* 2.1.40: `patch_kind` is a value — the catalog `Badge`. */}
          <Badge label={String(fm.patch_kind ?? 'patch')} mono small foreground="var(--c-muted)" />
          <PatchStateBadge state={state} />
          <PatchWorkflowRunBadges patchPath={patchPath} />
        </div>
        <span className="flex-1" />
        {release !== null && (
          <Link
            to="/releases/$name"
            params={{ name: release }}
            className="text-[11.5px] font-mono"
            style={{ color: 'var(--c-accent)' }}
            title="Open the release this patch is pinned to"
            data-testid="patch-release-link"
          >
            ↗ {release}
          </Link>
        )}
        {releaseUnknown && (
          <span
            className="text-[11.5px]"
            style={{ color: 'var(--c-yellow-ink)' }}
            title={
              releaseField !== null
                ? `The release ${releaseField} does not exist in this project`
                : 'This patch names no release'
            }
            data-testid="patch-release-unknown"
          >
            Release unknown
          </span>
        )}
        <SegmentedControl
          value={view}
          onChange={setView}
          options={[
            { value: 'artifact', label: 'Artifact' },
            { value: 'threads', label: 'Threads' },
            { value: 'history', label: 'History' },
          ]}
        />
        <button
          onClick={toggleSettings}
          className="rounded-md p-1 btn-ghost"
          style={{ color: 'var(--c-muted)' }}
          title="Patch settings"
        >
          <Settings size={14} />
        </button>
        {settingsOpen && (
          <div
            className="absolute right-3 top-12 z-30 rounded-md min-w-[260px] p-3"
            style={{
              background: 'var(--c-card)',
              border: '1px solid var(--c-hair-strong)',
              boxShadow: '0 6px 24px rgba(0,0,0,0.12)',
            }}
          >
            <div className="text-[12px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
              Patch settings
            </div>
            <div className="flex items-center gap-2 px-2">
              <span className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
                State
              </span>
              <div data-testid="patch-state-picker">
                <EnumBadgePicker
                  options={STATE_OPTIONS}
                  value={draftState}
                  onChange={(v) => changeDraftState(v as PatchState)}
                />
              </div>
            </div>
            <label className="block mt-2 px-2">
              <span className="block text-[11.5px] mb-1" style={{ color: 'var(--c-muted)' }}>
                Rejection reason{draftState === 'rejected' ? ' (required)' : ''}
              </span>
              <textarea
                data-testid="patch-rejected-reason-input"
                value={draftState === 'rejected' ? draftReason : ''}
                onChange={(e) => changeDraftReason(e.target.value)}
                disabled={draftState !== 'rejected'}
                rows={3}
                placeholder={
                  draftState === 'rejected'
                    ? 'Why will this patch not be applied?'
                    : 'Only a rejected patch carries a reason'
                }
                className="w-full text-[12px] rounded px-2 py-1 resize-y"
                style={{
                  background: 'var(--c-bg)',
                  border: '1px solid var(--c-hair-strong)',
                  color: 'var(--c-ink)',
                  opacity: draftState === 'rejected' ? 1 : 0.6,
                }}
              />
            </label>
            <div className="flex items-center gap-2 mt-2 px-2">
              <span className="flex-1" />
              <button
                data-testid="patch-state-save"
                onClick={handleSaveState}
                disabled={saveBlocked || setState.isPending}
                className="text-[12px] px-3 py-1 rounded"
                style={{
                  background: 'var(--c-accent)',
                  color: '#fff',
                  opacity: saveBlocked || setState.isPending ? 0.5 : 1,
                }}
                title={
                  saveBlocked
                    ? 'A rejected patch needs a non-empty reason'
                    : 'Save the state. Nothing verifies it against the spec.'
                }
              >
                {setState.isPending ? 'Saving…' : 'Save'}
              </button>
            </div>
            {saveError !== null && (
              <p
                data-testid="patch-state-error"
                role="alert"
                className="mt-1.5 px-2 text-[11px] leading-snug"
                style={{ color: 'var(--c-red)' }}
              >
                Not saved: {saveError}
              </p>
            )}
            {/* 2.2.47 (patch-page, M23 `z0xgexf6`) — who else writes the state. */}
            <p
              data-testid="patch-applied-agent-note"
              className="mt-1.5 px-2 text-[11px] leading-snug"
              style={{ color: 'var(--c-muted)' }}
            >
              You set any state here, revert a rejection or edit only the reason. The patch
              thread's agent moves a patch only out of pending (mark_patch_applied or
              mark_patch_rejected) — reverting stays with you.
            </p>
            <div className="mt-3 pt-2" style={{ borderTop: '1px solid var(--c-hair)' }}>
              <div
                className="text-[10.5px] uppercase tracking-wide mb-1"
                style={{ color: 'var(--c-subtle)' }}
              >
                Immutable
              </div>
              <div className="text-[11px] font-mono space-y-0.5" style={{ color: 'var(--c-muted)' }}>
                <div>type: {String(fm.type)}</div>
                <div>release: {releaseField ?? '(none)'}</div>
                <div>patch_kind: {String(fm.patch_kind)}</div>
                <div>created_at: {String(fm.created_at)}</div>
                <div>created_by: {String(fm.created_by)}</div>
              </div>
            </div>
          </div>
        )}
      </header>
      {state === 'rejected' && (
        <div
          data-testid="patch-rejected-reason"
          className="px-5 py-2 text-[12px] whitespace-pre-wrap"
          style={{ borderBottom: '1px solid var(--c-hair)', background: 'var(--c-bg)', color: 'var(--c-ink)' }}
        >
          <span className="font-semibold" style={{ color: 'var(--c-red)' }}>
            Rejected:
          </span>{' '}
          {rejectedReason}
        </div>
      )}

      <div className="flex-1 flex min-w-0 min-h-0">
        {view === 'artifact' && (
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <PatchEditor patchPath={patchPath} />
            <footer
              className="px-5 py-2.5 flex items-center gap-2"
              style={{ borderTop: '1px solid var(--c-hair)', background: 'var(--c-bg)' }}
            >
              <div className="flex-1" />
              <PatchRunWorkflowAction patchPath={patchPath} />
              <button
                onClick={handleNewThread}
                disabled={createThread.isPending}
                className="text-[12.5px] px-3 py-1.5 rounded"
                style={{
                  background: 'var(--c-accent)',
                  color: '#fff',
                  opacity: createThread.isPending ? 0.6 : 1,
                }}
              >
                {createThread.isPending ? 'Starting…' : 'Change spec according to patch'}
              </button>
            </footer>
          </div>
        )}
        {view === 'threads' && (
          <ArtifactThreadsPanel
            title="Resolution threads"
            emptyHint='Click "New conversation" to start one with the spec author agent.'
            threads={threadsQuery.threads}
            onOpen={handleOpenThread}
            onCreate={handleNewThread}
            creating={createThread.isPending}
            loading={threadsQuery.isPending}
            hasMore={threadsQuery.hasNextPage}
            loadingMore={threadsQuery.isFetchingNextPage}
            onLoadMore={() => void threadsQuery.fetchNextPage()}
          />
        )}
        {view === 'history' && <FileVersionHistory kind="patch" path={patchPath} />}
      </div>
    </div>
  );
}
