import { useState } from 'react';
import { SegmentedControl } from './SegmentedControl.js';
import { Link } from '@tanstack/react-router';
import { FileText, Settings, Check, Circle, ChevronRight } from 'lucide-react';
import {
  useBrief,
  useCreateBriefThread,
  useSetBriefImplemented,
} from '../hooks/useBriefs.js';
import { briefOriginOf, type BriefFrontmatterView } from '../lib/briefs-api.js';
import { useChatStore } from '../state/chat.js';
import { useArtifactThreads } from '../hooks/useArtifactThreads.js';
import { BriefEditor } from './BriefEditor.js';
import { ArtifactThreadsPanel } from './ArtifactThreadsPanel.js';
import { FileVersionHistory } from './FileVersionHistory.js';
import { ImplementedBadge, OriginBadge } from './BriefsList.js';

interface Props {
  briefPath: string;
}

type ViewTab = 'artifact' | 'threads' | 'history';

/**
 * M21 brief detail page. Three-pane layout zwiniety w taby (mniejszy ekran-real-estate
 * niz Plans, brief jest mocno read+chat, threads sa bardziej peryferyjne).
 *
 * Header pokazuje badge pochodzenia (2.1.121: specyfikacja i okno z `origin`
 * albo "from conversation", jak na liście) + status (implemented/pending).
 * Settings popover edytuje wyłącznie `implemented` (toggle); pola niezmienne
 * (`type`, `origin`, `generated_at`) są read-only.
 */
export function BriefDetail({ briefPath }: Props) {
  const { data: brief, isLoading } = useBrief(briefPath);
  const setImplementedMutation = useSetBriefImplemented(briefPath);
  const createThread = useCreateBriefThread(briefPath);
  // 0.1.139: the panel owns its list (generic GET /api/artifacts/brief/:path/threads)
  // instead of reading `.threads` off the detail response.
  const threadsQuery = useArtifactThreads('brief', briefPath);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const [view, setView] = useState<ViewTab>('artifact');
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (isLoading || !brief) {
    return (
      <div className="flex-1 flex items-center justify-center px-10">
        <div className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          {isLoading ? 'Loading brief…' : 'Brief not found'}
        </div>
      </div>
    );
  }

  const fm = brief.frontmatter as BriefFrontmatterView;
  const origin = briefOriginOf(fm);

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
        <FileText size={16} style={{ color: 'var(--c-accent)' }} />
        <div className="flex items-center gap-1.5 min-w-0 text-[12px]" style={{ color: 'var(--c-muted)' }}>
          <Link
            to="/briefs"
            className="inline-flex items-center rounded px-1 -mx-1 transition"
            style={{ color: 'var(--c-muted)' }}
          >
            Briefs
          </Link>
          <ChevronRight size={11} />
          <span
            className="font-mono truncate"
            style={{ color: 'var(--c-ink)', fontWeight: 600, maxWidth: 320 }}
          >
            {briefPath}
          </span>
          {/* 2.1.121: the origin — spec and window, or "from conversation" — as on the list. */}
          <OriginBadge origin={origin} />
          <ImplementedBadge implemented={fm.implemented === true} />
        </div>
        <span className="flex-1" />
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
          title="Brief settings"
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
              Brief settings
            </div>
            <div className="space-y-2">
              <button
                onClick={() => void setImplementedMutation.mutateAsync(!fm.implemented)}
                className="w-full text-left text-[12px] px-2 py-1 rounded btn-ghost flex items-center gap-2"
                style={{ color: 'var(--c-ink)' }}
                title="Toggle the public 'implemented' declaration. Set true when the brief has been realized in the target repo (committed, tested, accepted)."
              >
                {fm.implemented ? <Circle size={12} /> : <Check size={12} />}
                {fm.implemented ? 'Mark as pending' : 'Mark as implemented'}
              </button>
            </div>
            <div className="mt-3 pt-2" style={{ borderTop: '1px solid var(--c-hair)' }}>
              <div className="text-[10.5px] uppercase tracking-wide mb-1" style={{ color: 'var(--c-subtle)' }}>
                Immutable
              </div>
              <div className="text-[11px] font-mono space-y-0.5" style={{ color: 'var(--c-muted)' }}>
                <div>type: {String(fm.type)}</div>
                <div>
                  origin:{' '}
                  {origin
                    ? `${origin.spec} · ${origin.from ?? 'from the beginning'} → ${origin.to}${
                        origin.roots?.length ? ` · roots: ${origin.roots.join(', ')}` : ''
                      }`
                    : '(from conversation)'}
                </div>
                <div>generated_at: {String(fm.generated_at)}</div>
              </div>
            </div>
          </div>
        )}
      </header>

      <div className="flex-1 flex min-w-0 min-h-0">
        {view === 'artifact' && (
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <BriefEditor briefPath={briefPath} />
            <footer
              className="px-5 py-2.5 flex items-center gap-2"
              style={{ borderTop: '1px solid var(--c-hair)', background: 'var(--c-bg)' }}
            >
              <div className="flex-1" />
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
                {createThread.isPending ? 'Starting…' : 'Run in new thread'}
              </button>
            </footer>
          </div>
        )}
        {view === 'threads' && (
          <ArtifactThreadsPanel
            title="Editorial threads"
            emptyHint='Click "New conversation" to start one with the brief author agent.'
            threads={threadsQuery.threads}
            onOpen={handleOpenThread}
            onCreate={() => void handleNewThread()}
            creating={createThread.isPending}
            loading={threadsQuery.isPending}
            hasMore={threadsQuery.hasNextPage}
            loadingMore={threadsQuery.isFetchingNextPage}
            onLoadMore={() => void threadsQuery.fetchNextPage()}
          />
        )}
        {view === 'history' && <FileVersionHistory kind="brief" path={briefPath} />}
      </div>
    </div>
  );
}
