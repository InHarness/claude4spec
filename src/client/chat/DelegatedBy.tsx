import { useQuery } from '@tanstack/react-query';
import { foreignThreadHref, isCurrentProject, projectFetch } from './projectRoutes.js';

/**
 * 2.1.193 (M53 `wraq0g4h`, `d9gykwf8`): the delegator of a delegated thread —
 * the thread whose `delegatedBy` marker (`<workspace>/<project>/<threadId>`,
 * M05 `oxnbtn9p`) names the calling thread, in this project or another one.
 */
export interface DelegationAddress {
  workspace: string;
  project: string;
  threadId: string;
}

/** The marker's three segments, or `null` for anything else. */
export function parseDelegationMarker(marker: string | null | undefined): DelegationAddress | null {
  if (typeof marker !== 'string') return null;
  const parts = marker.split('/');
  if (parts.length !== 3 || parts.some((p) => p === '')) return null;
  const [workspace, project, threadId] = parts as [string, string, string];
  return { workspace, project, threadId };
}

/**
 * The caller's title, read through the detail route of the project it lies
 * in. `null` = the caller is gone (`404`) — the thread shows "deleted thread".
 */
async function fetchCallerTitle(address: DelegationAddress): Promise<string | null> {
  const res = await projectFetch(address.project, `/threads/${encodeURIComponent(address.threadId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`caller thread read failed: ${res.status}`);
  const body = (await res.json()) as { data?: { title?: string | null } };
  return body.data?.title ?? address.threadId;
}

/**
 * "Delegated from: <thread>". With `onOpenThread` the caller is a link: in this
 * project it opens the caller's thread in the overlay, in another one a new tab
 * under that project's prefix. A caller that is gone reads "deleted thread"
 * instead of a link.
 */
export function DelegatedByLabel({
  marker,
  onOpenThread,
  className,
}: {
  marker: string;
  onOpenThread?: (threadId: string) => void;
  className?: string;
}) {
  const address = parseDelegationMarker(marker);
  const { data: title, isSuccess } = useQuery({
    queryKey: ['delegated-by', address?.project ?? '', address?.threadId ?? ''],
    queryFn: () => fetchCallerTitle(address!),
    enabled: address !== null,
    staleTime: 60_000,
    retry: false,
  });
  if (!address) return null;
  const deleted = isSuccess && title === null;
  const name = deleted ? 'deleted thread' : (title ?? address.threadId);
  const local = isCurrentProject(address.project);
  const label = local || deleted ? name : `${address.project} / ${name}`;
  const style = { color: 'var(--c-muted)' } as const;
  return (
    <span data-delegated-by={marker} className={className} title={`Delegated from: ${label}`} style={style}>
      Delegated from:{' '}
      {deleted || !onOpenThread ? (
        <span data-delegated-by-deleted={deleted ? '' : undefined}>{label}</span>
      ) : local ? (
        <button
          type="button"
          className="underline"
          style={style}
          onClick={(e) => {
            e.stopPropagation();
            onOpenThread(address.threadId);
          }}
        >
          {label}
        </button>
      ) : (
        <a
          href={foreignThreadHref(address.project, address.threadId)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
          style={style}
          onClick={(e) => e.stopPropagation()}
        >
          {label}
        </a>
      )}
    </span>
  );
}
