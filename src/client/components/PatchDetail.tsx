import { useState } from 'react';
import { SegmentedControl } from './SegmentedControl.js';
import { Link } from '@tanstack/react-router';
import { FileWarning, Settings, Check, Circle } from 'lucide-react';
import { usePatch, useCreatePatchThread, useSetPatchApplied } from '../hooks/usePatches.js';
import { useReleaseList } from '../hooks/useReleases.js';
import { useChatStore } from '../state/chat.js';
import { useArtifactThreads } from '../hooks/useArtifactThreads.js';
import { PatchEditor } from './PatchEditor.js';
import { ArtifactThreadsPanel } from './ArtifactThreadsPanel.js';
import { FileVersionHistory } from './FileVersionHistory.js';
import { AppliedBadge } from './AppliedBadge.js';
import { Badge } from '../host-ui-kit/actions/Badge.js';
import { PatchRunWorkflowAction, PatchWorkflowRunBadges } from './workflow-runs/PatchWorkflowRunActions.js';

interface Props {
  patchPath: string;
}

type ViewTab = 'artifact' | 'threads' | 'history';

/**
 * M23 patch detail page. Modelled on BriefDetail — the artifact, threads and
 * history panes collapsed into tabs. The settings popover toggles the only
 * mutable frontmatter field, `applied`.
 *
 * 2.1.102 (ui-view `patch-page`) — the History tab: the patch file's version
 * axis, the same `FileVersionHistory` panel as briefs and plans, over the
 * generic `GET /api/artifacts/patch/<path>/versions`. It shows content changes
 * only: flipping `applied` adds no entry (the `patches` axis is the body,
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
  const setApplied = useSetPatchApplied(patchPath);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const [view, setView] = useState<ViewTab>('artifact');
  const [settingsOpen, setSettingsOpen] = useState(false);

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
  // 0.2.14: a legacy `status: completed` key does not count — it reads as pending.
  const applied = fm.applied === true;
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
          <AppliedBadge applied={applied} />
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
          onClick={() => setSettingsOpen((v) => !v)}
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
            <button
              onClick={() => void setApplied.mutateAsync(!applied)}
              className="w-full text-left text-[12px] px-2 py-1 rounded btn-ghost flex items-center gap-2"
              style={{ color: 'var(--c-ink)' }}
              title="Toggle the 'applied' declaration. Nothing verifies it against the spec. The patch thread's agent can only set it; only this toggle can unset it."
            >
              {applied ? <Circle size={12} /> : <Check size={12} />}
              {applied ? 'Mark as pending' : 'Mark as applied'}
            </button>
            {/* 2.1.18 (patch-page, M23 `m23mcp01`) — who else writes the flag. */}
            <p
              data-testid="patch-applied-agent-note"
              className="mt-1.5 px-2 text-[11px] leading-snug"
              style={{ color: 'var(--c-muted)' }}
            >
              You set both values here. The patch thread's agent can only mark it applied
              (mark_patch_applied) — unsetting it stays with you.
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
