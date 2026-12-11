import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ShadowArtifactFile, ShadowDiffResponse } from '../../../shared/entities.js';
import { useShadowFileDiff } from '../../hooks/useReleases.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import { useShadowRepoRoot } from '../shadows/shadow-repo-context.js';
import { FilePreviewBody } from './ShadowFileDiffEntry.js';

export interface ArtifactFileGroup {
  projectId: string;
  rootId: string;
  rootKind: ShadowArtifactFile['rootKind'];
  items: ShadowArtifactFile[];
}

/**
 * 2.1.149 (M56 L5 mom65nly, `pd86miv4`) — the patch and brief files of the
 * comparison grouped by the root holding them: one group per (`projectId`,
 * `rootId`), in the order of `artifactFiles`; items keep that order.
 */
export function groupArtifactFiles(artifactFiles: readonly ShadowArtifactFile[]): ArtifactFileGroup[] {
  const groups = new Map<string, ArtifactFileGroup>();
  for (const item of artifactFiles) {
    const key = `${item.projectId}\u0000${item.rootId}`;
    let group = groups.get(key);
    if (!group) {
      group = { projectId: item.projectId, rootId: item.rootId, rootKind: item.rootKind, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

/** The heading of a group: „Patches · {project name} (N)” or „Briefs · {project name} (N)”. */
export function artifactGroupLabel(group: Pick<ArtifactFileGroup, 'rootKind' | 'items'>, projectName: string): string {
  const kind = group.rootKind === 'patches' ? 'Patches' : 'Briefs';
  return `${kind} · ${projectName} (${group.items.length})`;
}

/** The title of a card: the file name — the last segment of its path (the headers carry no title). */
export function artifactFileName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

/**
 * 2.1.149 (ui-view `workspace-shadows` → „Grupy po projektach”) — the groups
 * „Patches · {project name} (N)” and „Briefs · {project name} (N)” of the
 * shadow screen, standing by the project whose root of kind `patches` or
 * `briefs` holds the `artifactFiles` items (also in the `shadow-no-changes`
 * state). A card carries the file name as its title, the full path and the
 * status label, and expands into the file preview (`GET /api/shadow-file-diff`)
 * as a card of a plan group does.
 */
export function ShadowArtifactFileGroups({ diff, projectId }: { diff: ShadowDiffResponse; projectId?: string }) {
  const artifactFiles = (diff.artifactFiles ?? []).filter((p) => projectId === undefined || p.projectId === projectId);
  // A name the comparison does not carry is read off the workspace listing.
  const known = new Map<string, string>([
    ...(diff.releaseProjects ?? []).map((p) => [p.projectId, p.projectName] as const),
    ...(diff.projects ?? []).map((p) => [p.projectId, p.projectName] as const),
  ]);
  const needsNames = artifactFiles.some((p) => !known.has(p.projectId));
  const { data: workspace } = useWorkspace({ enabled: needsNames });
  if (artifactFiles.length === 0) return null;
  const groups = groupArtifactFiles(artifactFiles);
  const nameOf = (id: string) => known.get(id) ?? workspace?.projects?.find((p) => p.id === id)?.name ?? id;

  return (
    <div className="space-y-6" data-shadow-artifact-groups>
      {groups.map((group) => (
        <section
          key={`${group.projectId}/${group.rootId}`}
          data-shadow-artifact-group={`${group.projectId}/${group.rootId}`}
          data-shadow-artifact-kind={group.rootKind}
        >
          <h3
            className="text-[11px] uppercase tracking-wider font-mono font-semibold mb-2"
            style={{ color: 'var(--c-subtle)' }}
            data-shadow-artifact-group-heading
          >
            {artifactGroupLabel(group, nameOf(group.projectId))}
          </h3>
          <div className="space-y-2">
            {group.items.map((item) => (
              <ShadowArtifactFileCard key={item.path} diff={diff} item={item} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function ShadowArtifactFileCard({ diff, item }: { diff: ShadowDiffResponse; item: ShadowArtifactFile }) {
  const [expanded, setExpanded] = useState(false);
  const [requested, setRequested] = useState(false);
  const repoRoot = useShadowRepoRoot();
  const { data, error, isLoading, isFetching, refetch } = useShadowFileDiff(repoRoot, diff, item.path, requested);

  function toggle() {
    // Expanding again after a failed load retries it (the query has `retry: false`).
    if (!expanded && error) void refetch();
    setExpanded((open) => !open);
    setRequested(true);
  }

  const added = item.status === 'added';
  return (
    <div
      className="rounded-md px-3 py-2"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
      data-shadow-artifact-file={item.path}
      data-expanded={expanded ? '' : undefined}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className="flex items-center gap-2 text-left w-full"
        data-shadow-artifact-file-toggle
      >
        {expanded ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span className="flex-1 min-w-0">
          <span className="block text-[13px] font-semibold truncate" style={{ color: 'var(--c-ink)' }} data-shadow-artifact-title>
            {artifactFileName(item.path)}
          </span>
          <span className="block text-[11.5px] font-mono truncate" style={{ color: 'var(--c-muted)' }} data-shadow-artifact-path>
            {item.path}
          </span>
        </span>
        <span
          className="rounded px-1.5 py-0.5 text-[11px] font-mono"
          style={{
            background: added ? 'var(--c-green-soft)' : 'rgba(217,119,6,0.10)',
            color: added ? 'var(--c-ink)' : '#a87033',
          }}
          data-shadow-artifact-status={item.status}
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
