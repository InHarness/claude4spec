import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueries, useQuery } from '@tanstack/react-query';
import { FileText, FileWarning, MessageSquarePlus, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useBriefs, useCreateBriefThread } from '../hooks/useBriefs.js';
import { usePatches, useCreatePatchThread } from '../hooks/usePatches.js';
import { encodeBriefPath, type BriefListItemView } from '../lib/briefs-api.js';
import { encodePatchPath, type PatchListItemView } from '../lib/patches-api.js';
import { stem } from '../lib/artifact-path.js';
import { useChatStore } from '../state/chat.js';
import { usePersistedState, projectKey } from '../state/persisted.js';
import { SegmentedControl } from './SegmentedControl.js';
import { AppliedBadge } from './AppliedBadge.js';
import { TitledBadge } from './TitledBadge.js';
import {
  CODE_SPEC_PROJECTS_QUERY_KEY,
  codeSpecProjectsApi,
  specProjectScopeQueryKey,
} from '../lib/code-spec-projects-api.js';
import type { CodeSpecProjectRow } from '../../shared/code-spec-projects.js';
import type { BriefOrigin } from '../../shared/entities.js';
import { CreateBriefDialog } from './CreateBriefDialog.js';

/** The releases of a spec project read to check that an origin's releases still exist. */
const ORIGIN_RELEASE_LIMIT = 1000;

type ImplementedFilter = 'all' | 'done' | 'pending';

/**
 * M21 /briefs list of a codebase project. 3-state filter (All / Done / Pending)
 * sterujący query paramem `?implemented`. Default `all`. Kolejność wierszy liczy
 * SERWER (`generated_at` malejąco, `core/briefs/order.ts`) — ekran renderuje
 * odpowiedź tak, jak przyszła, bez sortowania po stronie klienta, więc
 * `c4s list-briefs` widzi ten sam porządek, a filtr tylko usuwa wiersze, nigdy
 * ich nie przestawia.
 *
 * 2.1.121 (ui-view `briefs-list`, M21 `m21ui001`): the action "Generate brief"
 * in the header (and in the empty state) opens the `brief-generate` window. A
 * project that declares no specification shows a pointer to the settings; its
 * briefs from a conversation stay listed. Each row's Origin column reads the
 * brief's `origin` — spec and window, or "from conversation" — with a warning
 * when the spec is no longer declared or a release of the window is gone.
 *
 * M23: patches are shown nested under their originating brief. Patches with no
 * resolvable brief land in a separate "Orphaned patches" group at the bottom.
 */
export function BriefsList() {
  const [filter, setFilter] = useState<ImplementedFilter>('all');
  const [generateOpen, setGenerateOpen] = useState(false);
  const implementedFilter =
    filter === 'all' ? undefined : filter === 'done';
  const { data: briefs = [], isLoading } = useBriefs({ implemented: implementedFilter });
  const { data: patches = [] } = usePatches();
  const specsQuery = useQuery({
    queryKey: CODE_SPEC_PROJECTS_QUERY_KEY,
    queryFn: () => codeSpecProjectsApi.list(),
  });
  const specs = specsQuery.data?.projects ?? [];
  const noDeclaredSpecs = specsQuery.isSuccess && specs.length === 0;
  const originWarning = useOriginWarnings(
    briefs.map((b) => b.origin),
    specsQuery.isSuccess ? specs : null,
  );
  const [collapsed, setCollapsed] = usePersistedState<string[]>(
    projectKey('c4s:briefs:collapsed-patches'),
    [],
    1,
  );
  const toggleCollapsed = (path: string) =>
    setCollapsed(
      collapsed.includes(path)
        ? collapsed.filter((p) => p !== path)
        : [...collapsed, path],
    );

  // Group patches by their resolved brief; unresolved ⇒ orphan. `ArtifactListItem`
  // has no top-level `briefPath` (only raw `frontmatter` survives at the list
  // level, see patches-api.ts) — the server's by-filename-prefix fallback
  // (`PatchService.resolveBriefPath`) is reimplemented here since this is the
  // only place that still needs the resolved grouping.
  const briefPaths = briefs.map((b) => b.path);
  const patchesByBrief = new Map<string, PatchListItemView[]>();
  const orphans: PatchListItemView[] = [];
  for (const p of patches) {
    const briefPath = resolvePatchBriefPath(p.path, p.briefRef, briefPaths);
    if (briefPath) {
      const arr = patchesByBrief.get(briefPath) ?? [];
      arr.push(p);
      patchesByBrief.set(briefPath, arr);
    } else {
      orphans.push(p);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div
        className="flex items-center gap-3 px-8 py-4"
        style={{ borderBottom: '1px solid var(--c-hair)' }}
      >
        <FileText size={18} style={{ color: 'var(--c-accent)' }} />
        <h2
          className="text-[18px] font-semibold tracking-tight"
          style={{ color: 'var(--c-ink)' }}
        >
          Briefs
        </h2>
        <span className="font-mono text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
          {briefs.length} {briefs.length === 1 ? 'brief' : 'briefs'}
          {patches.length > 0 && ` · ${patches.length} ${patches.length === 1 ? 'patch' : 'patches'}`}
        </span>
        <span className="flex-1" />
        <SegmentedControl
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'done', label: 'Done' },
            { value: 'pending', label: 'Pending' },
          ]}
        />
        <GenerateBriefButton onClick={() => setGenerateOpen(true)} />
      </div>

      {generateOpen && <CreateBriefDialog onClose={() => setGenerateOpen(false)} />}

      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 1000, padding: '24px 32px 48px' }}>
          {noDeclaredSpecs && (
            <div
              className="mb-4 px-4 py-3 rounded-md text-[12.5px]"
              style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)', color: 'var(--c-muted)' }}
              data-testid="briefs-no-declared-specs"
            >
              This project declares no specification, so a brief cannot be generated from a release window yet.
              Declare one in{' '}
              <Link to="/settings" hash="spec-projects" style={{ color: 'var(--c-accent)' }}>
                Settings → Spec projects
              </Link>
              . Briefs from a conversation stay listed below.
            </div>
          )}
          {isLoading && (
            <div className="text-center text-[13px] py-10" style={{ color: 'var(--c-subtle)' }}>
              Loading…
            </div>
          )}
          {!isLoading && briefs.length === 0 && (
            <div
              className="text-center py-20 rounded-lg"
              style={{
                background: 'var(--c-card)',
                border: '1px dashed var(--c-hair-strong)',
                color: 'var(--c-subtle)',
              }}
            >
              <div className="text-[14px]">
                {filter === 'done'
                  ? 'No implemented briefs yet.'
                  : filter === 'pending'
                  ? 'No pending briefs — everything is done.'
                  : 'No briefs yet.'}
              </div>
              {filter === 'all' && (
                <div className="mt-3">
                  <GenerateBriefButton onClick={() => setGenerateOpen(true)} />
                </div>
              )}
            </div>
          )}
          <div className="space-y-2">
            {briefs.map((b) => {
              const briefPatches = patchesByBrief.get(b.path) ?? [];
              const isCollapsed = collapsed.includes(b.path);
              return (
                <div key={b.path}>
                  <BriefRow
                    brief={b}
                    originWarning={originWarning(b.origin)}
                    patchCount={briefPatches.length}
                    isCollapsed={isCollapsed}
                    onToggleCollapsed={() => toggleCollapsed(b.path)}
                  />
                  {briefPatches.length > 0 && !isCollapsed && (
                    <div className="mt-1 ml-6 space-y-1">
                      {briefPatches.map((p) => (
                        <PatchRow key={p.path} patch={p} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {orphans.length > 0 && (
            <div className="mt-8">
              <div
                className="flex items-center gap-2 mb-2 text-[12px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--c-subtle)' }}
              >
                <FileWarning size={13} />
                Orphaned patches
                <span className="font-mono font-normal">({orphans.length})</span>
              </div>
              <div className="space-y-1">
                {orphans.map((p) => (
                  <PatchRow key={p.path} patch={p} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Brief row — wydzielony komponent, by `useCreateBriefThread` mogło żyć w hook
 * scope na poziomie wiersza. Wyświetla `brief.path` jako tytuł (font-mono),
 * obsługuje chevron toggle dla listy patchy oraz ikoniczny przycisk „Run new
 * thread" otwierający chat side panel.
 */
function BriefRow({
  brief,
  originWarning,
  patchCount,
  isCollapsed,
  onToggleCollapsed,
}: {
  brief: BriefListItemView;
  /** Why the origin is shown with a warning; `null` = nothing to warn about. */
  originWarning: string | null;
  patchCount: number;
  isCollapsed: boolean;
  onToggleCollapsed(): void;
}) {
  const createThread = useCreateBriefThread(brief.path);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);

  const handleNewThread = async () => {
    const result = await createThread.mutateAsync(undefined);
    setChatThreadId(result.threadId);
    setChatOpen(true);
  };

  return (
    <div
      className="flex items-start gap-3 px-4 py-3 rounded-md"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
    >
      {patchCount > 0 ? (
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="rounded p-0.5 btn-ghost shrink-0"
          style={{ marginTop: 1 }}
          title={isCollapsed ? `Show ${patchCount} ${patchCount === 1 ? 'patch' : 'patches'}` : 'Hide patches'}
        >
          {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </button>
      ) : (
        <span style={{ width: 22 }} aria-hidden />
      )}
      <FileText size={14} style={{ color: 'var(--c-accent)', marginTop: 3 }} />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2 flex-wrap">
          <Link
            to="/briefs/$path"
            params={{ path: encodeBriefPath(brief.path) }}
            className="text-[13px] font-mono font-semibold truncate"
            style={{ color: 'var(--c-ink)' }}
          >
            {brief.path}
          </Link>
          <OriginBadge origin={brief.origin} warning={originWarning} />
          <ImplementedBadge implemented={brief.implemented} />
        </div>
        <div
          className="flex items-center gap-3 mt-1 text-[11px]"
          style={{ color: 'var(--c-subtle)' }}
        >
          <span>last modified {formatRelative(brief.lastModifiedAt ?? brief.generatedAt)}</span>
        </div>
      </div>
      <button
        type="button"
        onClick={handleNewThread}
        disabled={createThread.isPending}
        className="rounded-md p-1.5 btn-ghost shrink-0"
        style={{ opacity: createThread.isPending ? 0.5 : 1 }}
        title="Run new thread"
      >
        <MessageSquarePlus size={14} />
      </button>
    </div>
  );
}

/**
 * M23 patch row — nested under a brief, or in the "Orphaned patches" group.
 * Tytuł = `patch.path` (font-mono). Ikoniczny „Run new thread" zamiast długiego
 * tekstowego przycisku; usunięto informację o thread count.
 */
function PatchRow({ patch }: { patch: PatchListItemView }) {
  const createThread = useCreatePatchThread(patch.path);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const setSeedPrompt = useChatStore((s) => s.setSeedPrompt);

  const handleNewThread = async () => {
    const result = await createThread.mutateAsync(undefined);
    // Seed input z predefiniowanym promptem PRZED przelaczeniem watku, by
    // draft-restore effect w ChatOverlay go podstawil. Nie auto-wysylamy.
    setSeedPrompt('Please analyze this patch');
    setChatThreadId(result.threadId);
    setChatOpen(true);
  };

  return (
    <div
      className="flex items-start gap-2.5 px-3 py-2 rounded-md"
      style={{ background: 'var(--c-panel)', border: '1px solid var(--c-hair)' }}
    >
      <FileWarning size={12} style={{ color: 'var(--c-muted)', marginTop: 3 }} />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2 flex-wrap">
          <Link
            to="/patches/$path"
            params={{ path: encodePatchPath(patch.path) }}
            className="text-[12px] font-mono font-medium truncate"
            style={{ color: 'var(--c-ink)' }}
          >
            {patch.path}
          </Link>
          <PatchAppliedBadge applied={patch.applied} />
        </div>
        <div
          className="flex items-center gap-2.5 mt-0.5 text-[10.5px]"
          style={{ color: 'var(--c-subtle)' }}
        >
          <span>{patch.patchKind}</span>
          <span>·</span>
          <span>by {patch.createdBy || 'unknown'}</span>
          <span>·</span>
          <span>modified {formatRelative(patch.lastModified)}</span>
        </div>
      </div>
      <button
        type="button"
        onClick={handleNewThread}
        disabled={createThread.isPending}
        className="rounded-md p-1 btn-ghost shrink-0"
        style={{ opacity: createThread.isPending ? 0.5 : 1 }}
        title="Run new thread"
      >
        <MessageSquarePlus size={12} />
      </button>
    </div>
  );
}

/**
 * 0.2.14: `applied` boolean, was the `status: awaiting | completed` enum. A
 * denser variant of the shared `AppliedBadge` — these rows nest under a brief,
 * so they run one step smaller than the badge on a detail header.
 */
function PatchAppliedBadge({ applied }: { applied: boolean }) {
  return <AppliedBadge applied={applied} small />;
}

/** The "Generate brief" action of the list — opens the `brief-generate` window. */
function GenerateBriefButton({ onClick }: { onClick(): void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
      style={{ background: 'var(--c-accent)', color: '#fff' }}
      title="Generate a brief from a release window of a declared specification"
    >
      <Plus size={12} />
      Generate brief
    </button>
  );
}

/** The text of an origin: spec and window, or "from conversation". */
export function originLabel(origin: BriefOrigin | null, specName?: string | null): string {
  if (!origin) return 'from conversation';
  const from = origin.from ?? 'from the beginning';
  return `${specName ?? origin.spec} · ${from} → ${origin.to}`;
}

/**
 * 2.1.121 (ui-view `briefs-list`, column Origin) — the brief's `origin` as one
 * badge: the specification and the window `from → to` (`from the beginning →
 * to` at `from: null`), or "from conversation" without `origin`. A warning
 * (an origin whose spec is no longer declared, or whose release is gone) is
 * drawn in the warning colour with its reason in the tooltip; the brief can
 * still be implemented.
 */
export function OriginBadge({
  origin,
  warning = null,
  specName,
}: {
  origin: BriefOrigin | null;
  warning?: string | null;
  specName?: string | null;
}) {
  const label = originLabel(origin, specName);
  const roots = origin?.roots?.length ? ` (roots: ${origin.roots.join(', ')})` : '';
  const title = warning
    ? `⚠ ${warning}`
    : origin
      ? `Brief written from the specification ${origin.spec}, window ${origin.from ?? 'from the beginning'} → ${origin.to}${roots}`
      : 'Brief from a conversation — no specification window';
  return (
    <TitledBadge
      label={warning ? `⚠ ${label}` : label}
      mono
      small
      foreground={warning ? 'var(--c-yellow-ink)' : origin ? 'var(--c-accent)' : 'var(--c-muted)'}
      title={title}
    />
  );
}

/**
 * The warning of each origin: the spec is no longer declared in this project,
 * or a release of its window does not exist among the spec's released
 * releases. `specs === null` (the list is not read yet) warns about nothing; a
 * spec that cannot be read now is not checked for releases.
 */
function useOriginWarnings(
  origins: Array<BriefOrigin | null>,
  specs: CodeSpecProjectRow[] | null,
): (origin: BriefOrigin | null) => string | null {
  const readySpecs = specs
    ? [...new Set(origins.flatMap((o) => (o ? [o.spec] : [])))].filter((id) =>
        specs.some((s) => s.id === id && s.status === 'ready'),
      )
    : [];
  const scopes = useQueries({
    queries: readySpecs.map((id) => ({
      queryKey: specProjectScopeQueryKey(id),
      queryFn: () => codeSpecProjectsApi.scope(id, { limit: ORIGIN_RELEASE_LIMIT }),
    })),
  });
  const releasesOf = new Map<string, Set<string>>();
  readySpecs.forEach((id, i) => {
    const data = scopes[i]?.data;
    if (data && !data.hasMore) releasesOf.set(id, new Set(data.releases.map((r) => r.name)));
  });
  return (origin) => {
    if (!origin || !specs) return null;
    if (!specs.some((s) => s.id === origin.spec)) {
      return `The specification ${origin.spec} is no longer declared in this project — the brief can still be implemented.`;
    }
    const known = releasesOf.get(origin.spec);
    if (!known) return null;
    const missing = [origin.from, origin.to].filter((r): r is string => r !== null && !known.has(r));
    if (missing.length > 0) {
      return `Release ${missing.join(', ')} no longer exists in ${origin.spec} — the brief can still be implemented.`;
    }
    return null;
  };
}

/** Exported for reuse on `/releases` cards' Briefs section (0.1.119, M17) and the brief page. */
export function ImplementedBadge({ implemented }: { implemented: boolean }) {
  return implemented ? (
    <TitledBadge
      label="✅ implemented"
      mono
      small
      foreground="var(--c-green)"
      title="Brief implemented (declared by the implementation loop, an external harness or user)"
    />
  ) : (
    <TitledBadge
      label="⏳ pending"
      mono
      small
      foreground="var(--c-yellow-ink)"
      title="Brief pending — not yet implemented"
    />
  );
}

/**
 * Client-side mirror of the server's `PatchService.resolveBriefPath`: the
 * `brief` frontmatter field if it names an existing brief, else the brief
 * whose filename stem is the longest prefix of the patch filename stem, else
 * `null` (orphan). Reimplemented here (not sourced from the server) since the
 * generic artifact list no longer resolves this server-side — see the
 * `patchesByBrief` grouping above.
 */
function resolvePatchBriefPath(
  patchPath: string,
  briefRef: string | undefined,
  briefPaths: string[],
): string | null {
  if (briefRef && briefPaths.includes(briefRef)) return briefRef;
  const patchStem = stem(patchPath);
  let best: string | null = null;
  for (const bp of briefPaths) {
    const briefStem = stem(bp);
    if (patchStem === briefStem || patchStem.startsWith(briefStem + '-')) {
      if (best === null || stem(bp).length > stem(best).length) best = bp;
    }
  }
  return best;
}

function formatRelative(iso: string): string {
  if (!iso) return 'unknown';
  try {
    const ts = new Date(iso.replace(' ', 'T') + 'Z').getTime();
    const diff = Date.now() - ts;
    const sec = Math.round(diff / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.round(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    if (day < 30) return `${day}d ago`;
    return new Date(ts).toLocaleDateString();
  } catch {
    return iso;
  }
}
