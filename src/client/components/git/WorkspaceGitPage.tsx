import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitBranch, Loader2 } from 'lucide-react';
import type {
  GitChangedFile,
  GitChangesResponse,
  GitCommitSummary,
  GitFetchResponse,
  GitPushResponse,
  GitStatusResponse,
} from '../../../shared/git.js';
import { useGitStatus } from '../../hooks/useGitStatus.js';
import { useGitChanges } from '../../hooks/useGitChanges.js';
import { projectReleasesHref } from '../workflow-runs/WorkflowRunPlace.js';
import { useGitFetch, useGitPush, useGitSync } from '../../hooks/useGitRemoteOps.js';
import { gitApi } from '../../lib/git-api.js';
import { GIT_LOG_KEY } from '../../lib/git-ws.js';
import { BUSY_HINT, syncOutcome, type GitUiOutcome } from '../../lib/git-results.js';
import { formatRelative } from '../../lib/server-time.js';
import { openModal, toast } from '../../ui/events.js';

/** The states of the page (ui-view `workspace-git` → `states`). */
export const GIT_NO_REPO_MESSAGE = 'This workspace has no git repository.';
export const GIT_HISTORY_EMPTY_MESSAGE = 'No commits yet.';
/** History shows at most this many commits (ui-view `workspace-git` → „History”). */
export const GIT_HISTORY_LIMIT = 50;
export const PUSHED_TOAST = 'Pushed to the remote';
/** Fallback text of the `git-changes-error` state (ui-view `workspace-git` → `states`). */
export const GIT_CHANGES_ERROR_FALLBACK = 'Could not read the changed files.';
/** Tooltip of a project group's „Releases →” link (M28 8i5qf0xx, ui-view `workspace-git`). */
export const GIT_CHANGES_RELEASES_TITLE = 'Only files in release roots go into a release';

type GitAction = 'fetch' | 'sync' | 'push';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * 2.1.158 (M28 8i5qf0xx „Okna”) — what a fetch result of the GIT page turns
 * into: `fetched` a success toast (up to date, or the new commits on the
 * remote), `error` an error toast, `busy` the hint at the action;
 * `skipped`/`no-upstream` give no signal (Fetch is hidden without an upstream).
 */
export function fetchOutcome(r: GitFetchResponse): GitUiOutcome {
  switch (r.status) {
    case 'fetched': {
      const behind = r.behind ?? 0;
      return {
        toast: {
          variant: 'success',
          message: behind > 0 ? `${plural(behind, 'new commit')} on the remote` : 'Already up to date',
        },
      };
    }
    case 'busy':
      return { entryHint: BUSY_HINT };
    case 'error':
      return { toast: { variant: 'error', message: r.message ?? 'Fetch failed.' } };
    default:
      return {};
  }
}

/**
 * 2.1.158 (M28 8i5qf0xx „Okna”, u5vl07ch) — what a push result of the GIT page
 * turns into: `published` the toast „Pushed to the remote”, `busy` the hint,
 * `error` the `git-sync-recover` window (`recovery.operation: 'publish'`);
 * `nothing-to-publish`, `no-upstream` and `skipped` give no signal.
 */
export function pushOutcome(r: GitPushResponse): GitUiOutcome & { recover?: boolean } {
  switch (r.status) {
    case 'published':
      return { toast: { variant: 'success', message: PUSHED_TOAST } };
    case 'busy':
      return { entryHint: BUSY_HINT };
    case 'error':
      return r.recovery
        ? { recover: true }
        : { toast: { variant: 'error', message: r.message ?? 'Push failed.' } };
    default:
      return {};
  }
}

/** The upstream exists when ahead/behind were measured against it (M28 `GitStatusResponse`). */
const hasUpstream = (s: GitStatusResponse) => s.branch !== null && s.ahead !== null && s.behind !== null;

/**
 * 2.1.158 (ui-view `workspace-git`, M28 8i5qf0xx) — the GIT page of the
 * workspace's repository, a WORKSPACE route (`/workspace/git`): its state
 * (branch or „detached HEAD”, Uncommitted changes / Clean, remote, root,
 * ahead/behind, „Last fetched …”), the actions Fetch, `Sync ↓N` and
 * `Push ↑N`, and History (at most 50 commits of the current branch).
 * 2.2.40: between the state and the actions stands „Changed files” — the
 * uncommitted files per project (`["git-changes"]`, `GET /api/git/changes`),
 * each project group linking „Releases →” to `/p/<id>/releases`, then
 * „Outside projects” without a link; absent at `detected: false` or `total: 0`,
 * and a failed read is the state `git-changes-error` while the rest of the
 * page keeps working. While an
 * operation runs every action is blocked and the running one spins; `busy` is
 * a hint at the action. A sync that moved HEAD reloads no document — the toast
 * shows at once and the keys refresh (`useGitSync({ workspaceRoute })`).
 * Shadows are not shown here (ui-view `workspace-shadows`).
 */
export function WorkspaceGitPage() {
  const statusQuery = useGitStatus();
  const status = statusQuery.data;
  const detected = status?.detected === true;
  const logQuery = useQuery({
    queryKey: GIT_LOG_KEY,
    queryFn: () => gitApi.log(),
    enabled: detected,
  });
  const changesQuery = useGitChanges({ enabled: detected });

  const [hint, setHint] = useState<{ action: GitAction; text: string } | null>(null);
  const apply = (action: GitAction, outcome: GitUiOutcome) => {
    if (outcome.entryHint) setHint({ action, text: outcome.entryHint });
    if (outcome.toast) toast[outcome.toast.variant](outcome.toast.message);
  };

  const fetchOp = useGitFetch();
  const pushOp = useGitPush();
  const syncOp = useGitSync(
    {
      onSuccess: (result) => apply('sync', syncOutcome(result)),
      onError: (error) => toast.error(error.message || 'Sync failed.'),
    },
    { workspaceRoute: true },
  );

  const running: GitAction | null = fetchOp.isPending
    ? 'fetch'
    : syncOp.isPending
      ? 'sync'
      : pushOp.isPending
        ? 'push'
        : null;

  const start = (action: GitAction) => {
    if (running) return;
    setHint(null);
    if (action === 'fetch') {
      fetchOp.mutate(undefined, {
        onSuccess: (r) => apply('fetch', fetchOutcome(r)),
        onError: (e) => toast.error(e.message || 'Fetch failed.'),
      });
    } else if (action === 'sync') {
      syncOp.mutate();
    } else {
      pushOp.mutate(undefined, {
        onSuccess: (r) => {
          const outcome = pushOutcome(r);
          if (outcome.recover && r.recovery) void openModal('git-sync-recover', { recovery: r.recovery });
          apply('push', outcome);
        },
        onError: (e) => toast.error(e.message || 'Push failed.'),
      });
    }
  };

  let body: ReactNode;
  if (statusQuery.isLoading) {
    body = (
      <div className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
        Loading…
      </div>
    );
  } else if (statusQuery.isError) {
    body = (
      <div role="alert" className="text-[12.5px]" style={{ color: 'var(--c-danger, #b42318)' }} data-git-state="error">
        {statusQuery.error instanceof Error ? statusQuery.error.message : 'Could not read the git status.'}
      </div>
    );
  } else if (!status || !detected) {
    body = (
      <div className="text-[13px]" style={{ color: 'var(--c-muted)' }} data-git-state="git-no-repo">
        {GIT_NO_REPO_MESSAGE}
      </div>
    );
  } else {
    const upstream = hasUpstream(status);
    const ahead = status.ahead ?? 0;
    const behind = status.behind ?? 0;
    const actions: Array<{ action: GitAction; label: string }> = [];
    if (upstream) actions.push({ action: 'fetch', label: 'Fetch' });
    if (behind > 0) actions.push({ action: 'sync', label: `Sync ↓${behind}` });
    if (upstream && ahead > 0) actions.push({ action: 'push', label: `Push ↑${ahead}` });
    body = (
      <>
        <RepoState status={status} />
        <ChangedFiles data={changesQuery.data} error={changesQuery.error} />
        {actions.length > 0 && (
          <div className="flex flex-wrap items-start gap-2" data-git-actions>
            {actions.map(({ action, label }) => (
              <div key={action} className="flex flex-col gap-1">
                <button
                  type="button"
                  data-git-action={action}
                  disabled={running !== null}
                  aria-busy={running === action}
                  onClick={() => start(action)}
                  className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] disabled:opacity-60"
                  style={{ border: '1px solid var(--c-line)', color: 'var(--c-ink)', background: 'var(--c-panel, transparent)' }}
                >
                  {running === action && <Loader2 size={13} className="animate-spin" data-git-spinner />}
                  {label}
                </button>
                {hint?.action === action && (
                  <span className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }} data-git-hint={action}>
                    {hint.text}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        <History commits={logQuery.data?.commits} loading={logQuery.isLoading} error={logQuery.error} />
      </>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto nice-scroll flex flex-col gap-5 px-8 py-6" data-testid="workspace-git">
      <h1 className="text-[18px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        Git
      </h1>
      {body}
    </div>
  );
}

function RepoState({ status }: { status: GitStatusResponse }) {
  const muted = { color: 'var(--c-muted)' } as const;
  return (
    <section className="flex flex-col gap-1.5 text-[13px]" data-git-repo-state>
      <div className="flex flex-wrap items-center gap-2">
        <GitBranch size={14} style={muted} />
        <span className="font-mono font-semibold" style={{ color: 'var(--c-ink)' }} data-git-branch>
          {status.branch ?? 'detached HEAD'}
        </span>
        {status.isDirty ? (
          <span
            className="rounded px-1.5 py-0.5 text-[11px]"
            style={{ background: 'rgba(217,119,6,0.14)', color: '#b45309' }}
            data-git-dirty="dirty"
          >
            Uncommitted changes
          </span>
        ) : (
          <span
            className="rounded px-1.5 py-0.5 text-[11px]"
            style={{ background: 'rgba(22,163,74,0.14)', color: '#15803d' }}
            data-git-dirty="clean"
          >
            Clean
          </span>
        )}
      </div>
      <div data-git-remote style={status.remoteUrl ? { color: 'var(--c-ink)' } : { color: 'var(--c-subtle)' }}>
        {status.remoteUrl ?? 'No remote configured'}
      </div>
      <div className="font-mono text-[12px]" style={muted} data-git-root>
        {status.rootPath}
      </div>
      {status.ahead !== null && status.behind !== null && (
        <div style={muted} data-git-ahead-behind>
          ↑{status.ahead} ahead · ↓{status.behind} behind
        </div>
      )}
      {status.lastFetchedAt !== null && (
        <div className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-git-last-fetched>
          Last fetched {formatRelative(status.lastFetchedAt, Date.now(), { fallback: '—' })}
        </div>
      )}
    </section>
  );
}

/** The labels of one entry (brief assumption 4): `conflict` for unmerged, `untracked`, `staged:` / `not staged:`. */
function changeLabels(f: GitChangedFile): string[] {
  if (f.index === 'unmerged' || f.worktree === 'unmerged') return ['conflict'];
  if (f.worktree === 'untracked') return ['untracked'];
  const labels: string[] = [];
  if (f.index !== 'unmodified') labels.push(`staged: ${f.index}`);
  if (f.worktree !== 'unmodified') labels.push(`not staged: ${f.worktree}`);
  return labels;
}

function ChangedFileList({ files }: { files: GitChangedFile[] }) {
  return (
    <ul className="flex flex-col pl-5">
      {files.map((f) => (
        <li
          key={f.path}
          className="flex flex-wrap items-baseline gap-2 py-0.5"
          data-git-changes-file={f.path}
        >
          <span className="font-mono text-[12px]" style={{ color: 'var(--c-ink)' }} data-git-changes-path>
            {f.path}
          </span>
          {f.origPath !== undefined && (
            <span className="font-mono text-[12px]" style={{ color: 'var(--c-subtle)' }} data-git-changes-orig>
              ← {f.origPath}
            </span>
          )}
          {changeLabels(f).map((label) => (
            <span
              key={label}
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{ background: 'var(--c-line)', color: 'var(--c-muted)' }}
              data-git-changes-label
            >
              {label}
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * 2.2.40 (M28 8i5qf0xx, ui-view `workspace-git` „Changed files”) — the
 * uncommitted files of the repository per project. Renders nothing during the
 * first load, at `detected: false` or at `total: 0` with `error: null`
 * (regardless of `isDirty`); an `error` in the response or a failed request is
 * the state `git-changes-error`. Entries are not clickable.
 */
function ChangedFiles({ data, error }: { data: GitChangesResponse | undefined; error: Error | null }) {
  const failure = error ? error.message || GIT_CHANGES_ERROR_FALLBACK : data?.error ? data.error : null;
  if (failure !== null) {
    return (
      <div
        role="alert"
        className="text-[12.5px]"
        style={{ color: 'var(--c-danger, #b42318)' }}
        data-git-state="git-changes-error"
      >
        {failure}
      </div>
    );
  }
  if (!data || !data.detected || data.total === 0) return null;
  const groups = data.groups.filter((g) => g.files.length > 0);
  const shown = groups.reduce((n, g) => n + g.files.length, 0) + data.outsideProjects.length;
  const summary = { color: 'var(--c-ink)' } as const;
  return (
    <section className="flex flex-col gap-2 text-[13px]" data-git-changes>
      <h2 className="text-[14px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        Changed files
      </h2>
      {groups.map((g) => (
        <details key={g.projectId} open data-git-changes-group={g.projectId}>
          <summary className="cursor-pointer" style={summary}>
            <span className="font-medium" data-git-changes-group-title>
              {g.projectName} ({g.files.length})
            </span>{' '}
            <a
              href={projectReleasesHref(g.projectId)}
              title={GIT_CHANGES_RELEASES_TITLE}
              className="ml-2 text-[12px] underline"
              style={{ color: 'var(--c-muted)' }}
              data-git-changes-releases
            >
              Releases →
            </a>
          </summary>
          <ChangedFileList files={g.files} />
        </details>
      ))}
      {data.outsideProjects.length > 0 && (
        <details open data-git-changes-outside>
          <summary className="cursor-pointer" style={summary}>
            <span className="font-medium" data-git-changes-group-title>
              Outside projects ({data.outsideProjects.length})
            </span>
          </summary>
          <ChangedFileList files={data.outsideProjects} />
        </details>
      )}
      {data.truncated && (
        <div className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-git-changes-truncated>
          {Math.max(0, data.total - shown)} more files not shown
        </div>
      )}
    </section>
  );
}

function History({
  commits,
  loading,
  error,
}: {
  commits: GitCommitSummary[] | undefined;
  loading: boolean;
  error: Error | null;
}) {
  let content: ReactNode;
  if (loading) {
    content = <div style={{ color: 'var(--c-subtle)' }}>Loading…</div>;
  } else if (error) {
    content = (
      <div role="alert" style={{ color: 'var(--c-danger, #b42318)' }} data-git-history-error>
        {error.message}
      </div>
    );
  } else if (!commits || commits.length === 0) {
    content = (
      <div style={{ color: 'var(--c-muted)' }} data-git-state="git-history-empty">
        {GIT_HISTORY_EMPTY_MESSAGE}
      </div>
    );
  } else {
    content = (
      <ol className="flex flex-col" data-git-history-list>
        {commits.slice(0, GIT_HISTORY_LIMIT).map((c) => (
          <li
            key={c.sha}
            className="grid grid-cols-[5rem_1fr_auto_auto] items-baseline gap-3 py-1.5"
            style={{ borderBottom: '1px solid var(--c-line)' }}
            data-git-commit={c.sha}
          >
            <span className="font-mono text-[12px]" style={{ color: 'var(--c-muted)' }} title={c.sha} data-git-commit-sha>
              {c.sha.slice(0, 7)}
            </span>
            <span className="truncate" style={{ color: 'var(--c-ink)' }} data-git-commit-subject>
              {c.subject}
            </span>
            <span className="text-[12px]" style={{ color: 'var(--c-muted)' }} data-git-commit-author>
              {c.authorName}
            </span>
            <span className="text-[12px]" style={{ color: 'var(--c-subtle)' }} data-git-commit-time>
              {formatRelative(c.authoredAt)}
            </span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <section className="flex flex-col gap-2 text-[13px]" data-git-history>
      <h2 className="text-[14px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        History
      </h2>
      {content}
    </section>
  );
}
