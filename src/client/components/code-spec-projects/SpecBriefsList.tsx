/**
 * 2.1.93 (M64 — Code Spec Projects, L5 `t7xz36fk`, L12 `hj1y7f5g`) — the Spec
 * briefs view (`ui-view` `spec-briefs-list`, url `/spec-briefs`, a project
 * route registered directly): the briefs of the spec projects the current code
 * project takes briefs from, one section per project, in the order of
 * `GET /api/code-spec-projects` (`list_code_spec_projects`).
 *
 * - One filter for the whole view — the labels, the implemented marker and the
 *   form (outside the URL, screen state) of `briefs-list` — passed to each
 *   section's briefs route as `implemented`.
 * - A section reads its briefs only for a `ready` project, through the SPEC
 *   project's explicit API prefix (`specProjectBriefsApi`), one page at a time
 *   ("Show more" fetches the next `limit`/`offset` page). Every section owns its
 *   own query, so a failing one never blocks the others.
 * - A click on a brief opens a new window on the spec project's brief page.
 * - Refresh: on entering the view, on a filter change, when focus returns to the
 *   window and — while some project is `building` — at an interval. No events of
 *   other projects are subscribed.
 *
 * 2.1.103 (M65 L5 `4e4yjrq8`, „Wkład w cudze ekrany”): where the project has
 * `code-write`, each brief row carries M65's fragment — the `Implement` action
 * and the badge of its implementation's state (`BriefImplementAction`). The
 * implementations list is read once for the whole view.
 *
 * 2.1.109 (M65 `4e4yjrq8`): the same list carries the Runs implementing this
 * project's briefs (`runs`); a brief's newest Run is shown beside its
 * implementation badge.
 *
 * 2.1.115 (M65 `4e4yjrq8`): `Implement` stands at every brief wherever the
 * project has `code-write` — it no longer waits for the implementations list.
 * It starts the workflow `brief-implementation` through the engine's place
 * window (`workflow-run-place`) and, after a local start, opens the run's
 * workflow thread in the agent panel. The workflow runs list (`GET
 * /api/workflow-runs`) is read once for the whole view and is the only source
 * of the badges: the brief's last `brief-implementation` run and the brief's
 * newest Run (the list's `runs`). The implementations list is no longer read.
 *
 * The "Spec briefs" entry of the sidebar's OTHERS list is M50's (unit
 * `m50-others-spec-briefs`); this file brings only the route's screen.
 *
 * Catalog components only (L12 `hj1y7f5g`, Components consumed):
 * `GroupedEntityList`, `EntityListRow`, `SegmentedControlTabs`, `Badge`,
 * `ActionButton`, `EmptyState`, `LoadingState`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FileText } from 'lucide-react';
import type { CodeSpecProjectRow, CodeSpecProjectsResponse } from '../../../shared/code-spec-projects.js';
import type { Tag } from '../../../shared/plugin-host/tag.js';
import { ApiError } from '../../lib/api-core.js';
import type { BriefListItemView } from '../../lib/briefs-api.js';
import {
  CODE_SPEC_PROJECTS_QUERY_KEY,
  SPEC_BRIEFS_PAGE_SIZE,
  codeSpecProjectsApi,
  specBriefUrl,
  specProjectBriefsApi,
  specProjectBriefsQueryKey,
  specProjectUrl,
} from '../../lib/code-spec-projects-api.js';
import { GroupedEntityList } from '../../host-ui-kit/list/GroupedEntityList.js';
import { EntityListRow } from '../../host-ui-kit/list/EntityListRow.js';
import { SegmentedControlTabs } from '../../host-ui-kit/detail/SegmentedControlTabs.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { ImplementedBadge } from '../BriefsList.js';
import { useConfig } from '../../hooks/useConfig.js';
import { hasCodeWriteCapability } from '../../lib/implementations-api.js';
import { BriefImplementAction, briefInputRun, lastBriefImplementationRun } from '../implementations/BriefImplementAction.js';
import { useWorkflowRunsList } from '../workflow-runs/WorkflowRunsList.js';
import type { WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';

/**
 * M65's fragment of the view: present only where the project has `code-write`.
 * `workflowRuns` is `null` until read (or when the read fails); the
 * `Implement` action stands regardless.
 */
export interface BriefImplementContext {
  workflowRuns: WorkflowRunsListResponse | null;
}

export type SpecBriefsFilter = 'all' | 'done' | 'pending';

/** The filter of `briefs-list`: the same three labels. */
export const SPEC_BRIEFS_FILTER_TABS: { id: SpecBriefsFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'done', label: 'Done' },
  { id: 'pending', label: 'Pending' },
];

/** `all` → no parameter, `done` → `implemented=true`, `pending` → `implemented=false`. */
export function implementedOf(filter: SpecBriefsFilter): boolean | null {
  return filter === 'all' ? null : filter === 'done';
}

/** The interval of the list re-read while some project is `building`. */
export const SPEC_BRIEFS_BUILDING_POLL_MS = 3000;

/** `refetchInterval` of the list read: polling only while some project is `building`. */
export function buildingPollInterval(data: CodeSpecProjectsResponse | undefined): number | false {
  return data?.projects.some((p) => p.status === 'building') ? SPEC_BRIEFS_BUILDING_POLL_MS : false;
}

/** A section's header: `name`, or `id` when `name` is `null`. */
export function sectionHeader(project: Pick<CodeSpecProjectRow, 'id' | 'name'>): string {
  return project.name ?? project.id;
}

/** Opens a new window on the spec project's brief page. */
export function openSpecBrief(projectId: string, briefPath: string): void {
  window.open(specBriefUrl(projectId, briefPath), '_blank', 'noopener');
}

/** Opens a new window on the spec project itself (`/p/<id>/`). */
export function openSpecProject(projectId: string): void {
  window.open(specProjectUrl(projectId), '_blank', 'noopener');
}

const NO_TAGS: ReadonlyMap<string, Tag> = new Map();

export function SpecBriefsList() {
  const [filter, setFilter] = useState<SpecBriefsFilter>('all');
  const implemented = implementedOf(filter);
  const navigate = useNavigate();
  const { data: config } = useConfig();
  const canImplement = hasCodeWriteCapability(config?.capabilities);
  const workflowRuns = useWorkflowRunsList(canImplement);
  const impl: BriefImplementContext | null = canImplement ? { workflowRuns: workflowRuns.data ?? null } : null;

  const list = useQuery({
    queryKey: CODE_SPEC_PROJECTS_QUERY_KEY,
    queryFn: () => codeSpecProjectsApi.list(),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => buildingPollInterval(query.state.data),
  });

  // A filter change re-reads the list as well (the sections re-read through
  // their new keys). The first render is the mount read, not a change.
  const firstFilter = useRef(true);
  const refetchList = list.refetch;
  useEffect(() => {
    if (firstFilter.current) {
      firstFilter.current = false;
      return;
    }
    void refetchList();
  }, [filter, refetchList]);

  let body;
  if (list.isPending) {
    body = (
      <div data-spec-briefs-state="loading">
        <LoadingState lines={4} height={14} />
      </div>
    );
  } else if (list.isError) {
    body = (
      <div data-spec-briefs-state="error">
        <EmptyState
          title="Could not read the spec projects."
          hint={errorText(list.error)}
          action={<ActionButton label="Retry" onClick={() => void list.refetch()} />}
        />
      </div>
    );
  } else if (list.data.projects.length === 0) {
    body = (
      <div data-spec-briefs-state="empty">
        <EmptyState
          title="No spec projects."
          hint="Choose the spec projects this code project takes briefs from in Settings."
          action={
            <ActionButton
              label="Open Spec projects settings"
              variant="primary"
              onClick={() => void navigate({ to: '/settings', hash: 'spec-projects' })}
            />
          }
        />
      </div>
    );
  } else {
    body = (
      <GroupedEntityList
        groups={list.data.projects.map((p) => ({
          key: p.id,
          label: <span data-spec-section-header={p.id}>{sectionHeader(p)}</span>,
          items: [p],
        }))}
        renderRow={(p) => <SpecProjectSection key={p.id} project={p} implemented={implemented} implementations={impl} />}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 px-8 py-4" style={{ borderBottom: '1px solid var(--c-hair)' }}>
        <FileText size={18} style={{ color: 'var(--c-accent)' }} />
        <h2 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--c-ink)' }}>
          Spec briefs
        </h2>
        <span className="flex-1" />
        <SegmentedControlTabs
          tabs={SPEC_BRIEFS_FILTER_TABS}
          active={filter}
          onChange={(id) => setFilter(id as SpecBriefsFilter)}
        />
      </div>
      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 1000, padding: '24px 32px 48px' }}>
          {body}
        </div>
      </div>
    </div>
  );
}

/** One project's section body — its content depends on the project's status. */
function SpecProjectSection({
  project,
  implemented,
  implementations,
}: {
  project: CodeSpecProjectRow;
  implemented: boolean | null;
  /** M65's fragment where the project has `code-write`, else `null`. */
  implementations: BriefImplementContext | null;
}) {
  const wrap = (state: string, children: ReactNode) => (
    <div data-spec-section={project.id} data-status={project.status} data-section-state={state}>
      {children}
    </div>
  );
  switch (project.status) {
    case 'ready':
      return wrap(
        'ready',
        <ReadySectionBriefs projectId={project.id} implemented={implemented} implementations={implementations} />,
      );
    case 'building':
      return wrap('loading', <LoadingState lines={3} height={14} />);
    case 'needs-activation':
      return wrap(
        'needs-activation',
        <SectionMessage
          text="This project has not been opened yet."
          action={<ActionButton label="Open project" onClick={() => openSpecProject(project.id)} />}
        />,
      );
    case 'failed':
      return wrap(
        'failed',
        <SectionMessage
          text="This project failed to build."
          action={<ActionButton label="Open project" onClick={() => openSpecProject(project.id)} />}
        />,
      );
    case 'not-in-workspace':
      return wrap('not-in-workspace', <SectionMessage text="This project is not in the workspace." />);
    case 'no-briefs':
      return wrap('no-briefs', <SectionMessage text="This project type has no briefs." />);
  }
}

function SectionMessage({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2 text-[13px]" style={{ color: 'var(--c-muted)' }}>
      <span data-section-message>{text}</span>
      {action}
    </div>
  );
}

/** A `ready` project's briefs: page by page, through the spec project's prefix. */
function ReadySectionBriefs({
  projectId,
  implemented,
  implementations,
}: {
  projectId: string;
  implemented: boolean | null;
  implementations: BriefImplementContext | null;
}) {
  const briefs = useInfiniteQuery({
    queryKey: specProjectBriefsQueryKey(projectId, implemented),
    queryFn: ({ pageParam }) =>
      specProjectBriefsApi.list(projectId, { implemented, limit: SPEC_BRIEFS_PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length < SPEC_BRIEFS_PAGE_SIZE ? undefined : pages.reduce((n, p) => n + p.length, 0),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    retry: false,
  });

  if (briefs.isPending) return <LoadingState lines={3} height={14} />;
  if (briefs.isError) {
    return (
      <div data-section-error>
        <SectionMessage
          text={`Could not read the briefs of this project${errorSuffix(briefs.error)}.`}
          action={<ActionButton label="Retry" onClick={() => void briefs.refetch()} />}
        />
      </div>
    );
  }
  const rows = briefs.data.pages.flat();
  if (rows.length === 0) return <SectionMessage text="No briefs match this filter." />;
  return (
    <div>
      {rows.map((b) => (
        <SpecBriefRow key={b.path} projectId={projectId} brief={b} implementations={implementations} />
      ))}
      {briefs.hasNextPage && (
        <div className="pt-1">
          <ActionButton
            label={briefs.isFetchingNextPage ? 'Loading…' : 'Show more'}
            variant="ghost"
            disabled={briefs.isFetchingNextPage}
            onClick={() => void briefs.fetchNextPage()}
          />
        </div>
      )}
    </div>
  );
}

/** A brief row: its path, its window `from → to` and the implemented marker of `briefs-list`. */
function SpecBriefRow({
  projectId,
  brief,
  implementations,
}: {
  projectId: string;
  brief: BriefListItemView;
  implementations: BriefImplementContext | null;
}) {
  const row = (
    <EntityListRow icon={FileText} tagLookup={NO_TAGS} onClick={() => openSpecBrief(projectId, brief.path)}>
      <span data-spec-brief={brief.path} className="flex items-baseline gap-2 flex-wrap">
        <span className="text-[13px] font-mono font-semibold truncate" style={{ color: 'var(--c-ink)' }}>
          {brief.path}
        </span>
        <Badge label={brief.fromRelease ?? 'initial'} mono small />
        <span style={{ color: 'var(--c-subtle)', fontSize: 11 }}>→</span>
        <Badge label={brief.toRelease ?? '(unreleased)'} mono small />
        <ImplementedBadge implemented={brief.implemented} />
      </span>
    </EntityListRow>
  );
  if (!implementations) return row;
  const ref = { projectId, path: brief.path };
  const runs = implementations.workflowRuns;
  // M65's fragment sits beside the row, not inside it: the row is a button.
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 min-w-0">{row}</div>
      <BriefImplementAction
        projectId={projectId}
        briefPath={brief.path}
        lastRun={lastBriefImplementationRun(runs?.data, ref)}
        run={briefInputRun(runs?.runs, ref)}
        dirIgnored={runs?.dirIgnored === true}
        unignoreLine={runs?.unignoreLine ?? ''}
      />
    </div>
  );
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function errorSuffix(error: unknown): string {
  return error instanceof ApiError ? ` (${error.code})` : '';
}
