import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ShadowDiffResponse } from '../../../shared/entities.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { useShadowFileDiff } from '../../hooks/useReleases.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import { FilePreviewBody } from './ShadowFileDiffEntry.js';

type PlanFile = ShadowDiffResponse['planFiles'][number];

/** 2.1.113 (M56 L5 mom65nly): the dopisek of the entry plan's card (`entryPlan`). */
export const ENTRY_PLAN_NOTE = 'entry plan';

/** The completion of the entry plan's dopisek when `applied` goes to `true` (`entryPlanFlag`). */
export const ENTRY_PLAN_FLAG_NOTE = 'applied: false → true';

/**
 * 2.1.113 (M56 L5 mom65nly, `zafy2bde`): the dopisek of a plan card —
 * „entry plan” for the entry plan's item (`entryPlan`, also changed in its
 * body or `title`), completed with „applied: false → true” at
 * `entryPlanFlag`; `null` for any other item. An item carrying only
 * `entryPlanFlag` (a response of an older server) is still the entry plan.
 */
export function entryPlanNote(item: Pick<PlanFile, 'entryPlan' | 'entryPlanFlag'>): string | null {
  if (!item.entryPlan && !item.entryPlanFlag) return null;
  return item.entryPlanFlag ? `${ENTRY_PLAN_NOTE} · ${ENTRY_PLAN_FLAG_NOTE}` : ENTRY_PLAN_NOTE;
}

export interface PlanFileGroup {
  projectId: string;
  rootId: string;
  /** The project of the Run (the current project): „Plans (N)”. */
  own: boolean;
  items: PlanFile[];
}

/**
 * 2.1.110 (M56 L5 mom65nly, `zafy2bde`) — the plan files of the comparison
 * grouped by their root of the set E: one group per (`projectId`, `rootId`),
 * the groups of the own project first, then those of every other project in
 * the order of `planFiles` (sorted by path). Items keep the order of
 * `planFiles`.
 *
 * ASSUMPTION:dev-1103 — „the Run's project” of the spec is the current
 * project: the comparison carries no Run project id, and the shadow tab is
 * read in the project whose repository holds the shadow (the entry plan's
 * flag item is always of the current project, `scope.projectId`).
 */
export function groupPlanFiles(planFiles: readonly PlanFile[], ownProjectId: string): PlanFileGroup[] {
  const groups = new Map<string, PlanFileGroup>();
  for (const item of planFiles) {
    const key = `${item.projectId}\u0000${item.rootId}`;
    let group = groups.get(key);
    if (!group) {
      group = { projectId: item.projectId, rootId: item.rootId, own: item.projectId === ownProjectId, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  const all = [...groups.values()];
  return [...all.filter((g) => g.own), ...all.filter((g) => !g.own)];
}

/** The heading of a group: „Plans (N)” for the own project, „Plans · {project name} (N)” for another one. */
export function planGroupLabel(group: PlanFileGroup, projectName: string): string {
  const n = group.items.length;
  return group.own ? `Plans (${n})` : `Plans · ${projectName} (${n})`;
}

/**
 * 2.1.110 (M56 L5 mom65nly) — the plan groups of the Shadows tab, after the
 * render of the delta (and also in the `shadow-no-changes` state). Each
 * group has the form of a Compare section — a heading with the name and the
 * counter, a card per item. A card carries the plan's title, its path and the
 * label `added` / `modified`; the entry plan's item (`entryPlan`, 2.1.113 also
 * changed in its body or `title`) is a `modified` card with „entry plan”,
 * completed with „applied: false → true” at `entryPlanFlag`. A card expands into the file
 * preview (`GET /api/shadow-file-diff`), loaded on the first expansion, with
 * the spinner and the error message of an outside-spec banner entry.
 */
export function ShadowPlanFileGroups({ diff }: { diff: ShadowDiffResponse }) {
  const planFiles = diff.planFiles ?? [];
  // Only an other project's group needs a name: the workspace listing is read only then.
  const needsNames = planFiles.some((p) => p.projectId !== PROJECT_ID);
  const { data: workspace } = useWorkspace({ enabled: needsNames });
  if (planFiles.length === 0) return null;
  const groups = groupPlanFiles(planFiles, PROJECT_ID);
  const nameOf = (projectId: string) =>
    workspace?.projects?.find((p) => p.id === projectId)?.name ?? projectId;

  return (
    <div className="space-y-6" data-shadow-plan-groups>
      {groups.map((group) => (
        <section
          key={`${group.projectId}/${group.rootId}`}
          data-shadow-plan-group={`${group.projectId}/${group.rootId}`}
          data-shadow-plan-group-own={group.own ? '' : undefined}
        >
          <h3
            className="text-[11px] uppercase tracking-wider font-mono font-semibold mb-2"
            style={{ color: 'var(--c-subtle)' }}
            data-shadow-plan-group-heading
          >
            {planGroupLabel(group, nameOf(group.projectId))}
          </h3>
          <div className="space-y-2">
            {group.items.map((item) => (
              <ShadowPlanFileCard key={item.path} diff={diff} item={item} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function ShadowPlanFileCard({ diff, item }: { diff: ShadowDiffResponse; item: PlanFile }) {
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState(false);
  const { data, error, isLoading, isFetching, refetch } = useShadowFileDiff(diff, item.path, requested);

  function toggle() {
    // Expanding again after a failed load retries it (the query has `retry: false`).
    if (!expanded && error) void refetch();
    setExpanded((open) => !open);
    setRequested(true);
  }

  const added = item.status === 'added';
  const note = entryPlanNote(item);
  return (
    <div
      className="rounded-md px-3 py-2"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
      data-shadow-plan-file={item.path}
      data-shadow-plan-entry={note !== null ? '' : undefined}
      data-shadow-plan-entry-flag={item.entryPlanFlag ? '' : undefined}
      data-expanded={expanded ? '' : undefined}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex items-center gap-2 text-left w-full"
        data-shadow-plan-file-toggle
      >
        {expanded ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span className="flex-1 min-w-0">
          <span className="block text-[13px] font-semibold truncate" style={{ color: 'var(--c-ink)' }} data-shadow-plan-title>
            {item.title}
          </span>
          <span className="block text-[11.5px] font-mono truncate" style={{ color: 'var(--c-muted)' }} data-shadow-plan-path>
            {item.path}
          </span>
        </span>
        {note !== null && (
          <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-muted)' }} data-shadow-plan-entry-note>
            {note}
          </span>
        )}
        <span
          className="rounded px-1.5 py-0.5 text-[11px] font-mono"
          style={{
            background: added ? 'var(--c-green-soft)' : 'rgba(217,119,6,0.10)',
            color: added ? 'var(--c-ink)' : '#a87033',
          }}
          data-shadow-plan-status={item.status}
        >
          {item.status}
        </span>
      </button>
      {expanded && (
        <div className="mt-2" data-shadow-file-preview>
          {/* A retry keeps the old `error` while it is in flight: the spinner wins until it answers. */}
          <FilePreviewBody data={data} error={isFetching ? null : error} loading={isLoading || isFetching} />
        </div>
      )}
    </div>
  );
}
