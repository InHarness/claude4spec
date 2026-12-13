import { useIsMutating } from '@tanstack/react-query';
import { GitBranch, Loader2 } from 'lucide-react';
import type { GitStatusResponse } from '../../../shared/git.js';
import { useGitStatus } from '../../hooks/useGitStatus.js';
import { GIT_REMOTE_OP_MUTATION_KEY } from '../../hooks/useGitRemoteOps.js';
import { formatRelative } from '../../lib/server-time.js';

/** The ui-view `workspace-git` route the GIT button leads to and is highlighted on. */
export const WORKSPACE_GIT_PATH = '/workspace/git';

/** The label of the button in detached HEAD (M28 8i5qf0xx „Sloty”). */
export const DETACHED_HEAD_LABEL = 'detached HEAD';

/**
 * The tooltip of the GIT button: the full branch name (or „detached HEAD”),
 * `↑N ↓N`, and „Last fetched …” — that line only when the repository fetched
 * at least once (`lastFetchedAt !== null`).
 */
export function gitRailTooltip(status: GitStatusResponse, now: number = Date.now()): string {
  const lines = [status.branch ?? DETACHED_HEAD_LABEL];
  lines.push(`↑${status.ahead ?? 0} ↓${status.behind ?? 0}`);
  if (status.lastFetchedAt !== null) {
    lines.push(`Last fetched ${formatRelative(status.lastFetchedAt, now, { fallback: '—' })}`);
  }
  return lines.join('\n');
}

export interface GitRailButtonProps {
  /** The current route is `/workspace/git`: the button is highlighted. */
  active: boolean;
}

/**
 * 2.1.158 (M28 8i5qf0xx „Sloty”, `Stopka szyny`; M28 rhj0h9rl) — M28's entry in
 * the rail footer: the GIT button. Absent unless the workspace's repository is
 * detected (`GET /api/git/status` → `detected: true`). The git icon carries a
 * dirty marker with uncommitted changes, a `↓N` badge at `behind > 0`, a
 * spinner while fetch, sync or push runs (any caller — the shared mutation
 * key), and a detached-HEAD marker; under the icon the current branch name,
 * cut to the rail's width, or „detached HEAD”. The tooltip carries the full
 * branch name, `↑N ↓N` and „Last fetched …”. The button is a link to
 * `/workspace/git` — from a project route that is another document, so a real
 * `<a>` (Cmd/Ctrl+click opens a new tab); on that route it is highlighted.
 * Stands on project and workspace routes, in every project type.
 */
export function GitRailButton({ active }: GitRailButtonProps) {
  const { data: status } = useGitStatus();
  const running = useIsMutating({ mutationKey: [...GIT_REMOTE_OP_MUTATION_KEY] }) > 0;
  if (!status || status.detected !== true) return null;

  const detached = status.branch === null;
  const label = status.branch ?? DETACHED_HEAD_LABEL;
  const behind = status.behind ?? 0;

  return (
    <a
      href={WORKSPACE_GIT_PATH}
      title={gitRailTooltip(status)}
      aria-label={`Git: ${label}${status.isDirty ? ', uncommitted changes' : ''}${behind > 0 ? `, ${behind} behind` : ''}`}
      aria-current={active ? 'page' : undefined}
      data-testid="type-rail-git"
      data-git-detached={detached ? 'true' : undefined}
      className="mx-1 flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] leading-tight hover:bg-black/5"
      style={{
        background: active ? 'var(--c-accent-soft)' : undefined,
        color: active ? 'var(--c-ink)' : 'var(--c-muted)',
        textDecoration: 'none',
      }}
    >
      <span className="relative inline-flex" style={{ flexShrink: 0 }}>
        {running ? (
          <Loader2
            size={18}
            aria-hidden="true"
            className="animate-spin"
            data-git-rail-spinner
            style={{ color: active ? 'var(--c-accent)' : undefined }}
          />
        ) : (
          <GitBranch size={18} aria-hidden="true" style={{ color: active ? 'var(--c-accent)' : undefined }} />
        )}
        {status.isDirty && (
          <span
            data-git-rail-dirty
            aria-hidden="true"
            className="absolute rounded-full"
            style={{
              top: -1,
              right: -2,
              width: 7,
              height: 7,
              background: '#d97706',
              border: '1px solid var(--c-panel)',
            }}
          />
        )}
        {behind > 0 && (
          <span
            data-git-rail-behind
            className="absolute rounded px-0.5 font-semibold"
            style={{
              bottom: -4,
              right: -12,
              fontSize: 8.5,
              lineHeight: '10px',
              background: 'var(--c-accent)',
              color: 'var(--c-panel)',
            }}
          >
            ↓{behind}
          </span>
        )}
        {detached && (
          <span
            data-git-rail-detached-marker
            aria-hidden="true"
            className="absolute rounded-full"
            style={{
              bottom: -1,
              left: -2,
              width: 6,
              height: 6,
              border: '1.5px solid #b45309',
              background: 'var(--c-panel)',
            }}
          />
        )}
      </span>
      <span className="max-w-full truncate" data-git-rail-branch>
        {label}
      </span>
    </a>
  );
}
