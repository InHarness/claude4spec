import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Download, GitBranch, GitFork, Loader2, RefreshCw, Settings } from 'lucide-react';
import { useConfig } from '../hooks/useConfig.js';
import { useGitStatus } from '../hooks/useGitStatus.js';
import { useGitShadows } from '../hooks/useGitShadows.js';
import { useGitFetch, useGitSync } from '../hooks/useGitRemoteOps.js';
import {
  entryTooltip,
  fetchOutcome,
  hasUpstream,
  syncCount,
  syncOutcome,
  timeAgo,
  type GitUiOutcome,
} from '../lib/git-results.js';
import { setGitFlashToast, takeGitFlashToast } from '../lib/git-flash.js';
import { reloadProjectRoute } from '../lib/project-reload.js';
import { workspaceNavigation, workspaceShadowsHref } from '../lib/workspace-shadows.js';
import { Popover } from '../host-ui-kit/overlay-feedback/Popover.js';
import { toast } from '../ui/events.js';

/**
 * M28 — sidebar git-status badge (slot `Nagłówek`). Mirrors the (since removed) login bar's fixed-block
 * placement, but unlike it does NOT reserve a constant height when hidden:
 * most projects won't have git wired up, and an empty reserved block would be
 * more noise than signal for a solo dev.
 *
 * 2.1.131 (M28 846dmtbu): the branch name is read-only — the current branch,
 * or „detached HEAD”. The entry does not switch branches: there is no branch
 * list and no checkout.
 *
 * 2.1.10 (M28 846dmtbu): a Fetch action (icon, only with an upstream) and a
 * `Sync ↓N` button (only with `behind > 0`). While fetch or sync runs the
 * entry shows a spinner and both actions and the shadow list are locked.
 * (Picking a shadow takes no repository lock itself; the list is only locked
 * while a Fetch/Sync of the entry runs.)
 * Results are toasts and hints (`lib/git-results.ts`); after a sync that moved
 * HEAD the route reloads (M31 reload contract) and "Updated from the remote"
 * is shown after it. The tooltip carries the full ahead/behind counts and
 * "Last fetched …".
 *
 * 2.1.46 (M28 8i5qf0xx / 846dmtbu): click opens a list with, when the shadow
 * list (`GET /api/git/shadows`) is not empty, a „Shadows” section:
 * set apart visually, never current, each item its id and the tip commit's
 * time (the subject in the tooltip). Picking a shadow ONLY navigates: no
 * checkout, no dirty guard, takes no repository lock, HEAD and the disk
 * untouched (the list itself is disabled while a Fetch/Sync runs).
 * 2.1.121 (M28 `8i5qf0xx`, M56): to the comparison of that shadow on the
 * workspace screen `/workspace/shadows?ref=<id>&repoRoot=<root>` — a
 * workspace route outside the project prefix, so a document load.
 *
 * 2.1.111 (M28 846dmtbu): the entry exists only with a detected repository —
 * no config switch gates it. 2.1.121 (M28 `9k88kd4v`, `4cp5vqa6`): with the
 * same content in every project type — Fetch, Sync, the Shadows section (the
 * repository's one list) and the `Git settings` link no longer need `pages`.
 */

export function GitStatusBadge() {
  const { data: config } = useConfig();
  // 2.1.111 (M28 846dmtbu): the entry exists with every detected repository —
  // no config switch gates it. 2.1.121 (M28 `9k88kd4v`): shadows, Fetch and
  // Sync in every project type, with or without `pages`.
  // Gated on the loaded config only.
  const gated = config !== undefined;
  const { data: status } = useGitStatus({ enabled: gated });
  const [open, setOpen] = useState(false);
  const [entryHint, setEntryHint] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  // Only fetch the shadow list while the dropdown is actually open.
  const { data: shadowsData } = useGitShadows({ enabled: open && gated });
  const endShadows = (shadowsData?.shadows ?? []).filter((s) => !(s.supersededBy && s.supersededBy.length > 0));
  const fetchOp = useGitFetch();
  const syncOp = useGitSync();
  const navigate = useNavigate();

  // A toast parked across the project route reload (sync `fast-forwarded` /
  // `merged`). Deferred one tick so the toast host's listener is mounted.
  useEffect(() => {
    const flash = takeGitFlashToast();
    if (!flash) return;
    const t = window.setTimeout(() => toast[flash.variant](flash.message), 0);
    return () => window.clearTimeout(t);
  }, []);

  if (!gated || !status?.detected) return null;

  const ahead = status.ahead ?? null;
  const behind = status.behind ?? null;
  const upstream = hasUpstream(status);
  const toPull = syncCount(status);
  const busy = fetchOp.isPending || syncOp.isPending;

  function apply(outcome: GitUiOutcome) {
    if (outcome.reload) {
      if (outcome.toast) setGitFlashToast(outcome.toast);
      reloadProjectRoute();
      return;
    }
    if (outcome.toast) toast[outcome.toast.variant](outcome.toast.message);
    if (outcome.entryHint) setEntryHint(outcome.entryHint);
  }

  function resetHints() {
    setEntryHint(null);
  }

  function onOpenShadow(id: string) {
    if (busy) return;
    setOpen(false);
    // 2.1.121: the workspace screen of the repository this project lies in.
    workspaceNavigation.assign(workspaceShadowsHref(id, status?.rootPath ?? null));
  }

  function onFetch() {
    if (busy) return;
    resetHints();
    fetchOp.mutate(undefined, {
      onSuccess: (result) => apply(fetchOutcome(result)),
      onError: () => toast.error('Fetch failed.'),
    });
  }

  function onSync() {
    if (busy) return;
    resetHints();
    syncOp.mutate(undefined, {
      onSuccess: (result) => apply(syncOutcome(result)),
      onError: () => toast.error('Sync failed.'),
    });
  }

  return (
    <div className="relative w-full" data-git-entry>
      <div
        className="w-full flex items-center"
        style={{ minHeight: 40, borderBottom: entryHint ? undefined : '1px solid var(--c-hair)' }}
      >
        <button
          ref={anchorRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex-1 min-w-0 pl-3.5 pr-1 py-2 flex items-center gap-2 text-left"
          title={entryTooltip(status) || undefined}
          aria-busy={busy || undefined}
          data-git-entry-toggle
        >
          {busy ? (
            <Loader2
              size={13}
              className="animate-spin"
              style={{ color: 'var(--c-accent)', flexShrink: 0 }}
              data-git-spinner
            />
          ) : (
            <GitBranch size={13} style={{ color: 'var(--c-accent)', flexShrink: 0 }} />
          )}
          <span className="flex-1 min-w-0 truncate text-[11.5px] font-mono" style={{ color: 'var(--c-ink)' }}>
            {status.branch ?? 'detached HEAD'}
          </span>
          {upstream ? (
            <span
              className="shrink-0 text-[10.5px] font-mono"
              style={{ color: 'var(--c-muted)' }}
              title={`${ahead ?? 0} commit${ahead === 1 ? '' : 's'} ahead / ${behind ?? 0} commit${behind === 1 ? '' : 's'} behind upstream`}
            >
              ↑{ahead ?? 0} ↓{behind ?? 0}
            </span>
          ) : null}
          <span
            className="inline-block rounded-full shrink-0"
            style={{
              width: 7,
              height: 7,
              background: status.isDirty ? '#a87033' : 'var(--c-accent)',
            }}
            title={status.isDirty ? 'Uncommitted changes' : 'Clean'}
          />
        </button>
        {toPull !== null ? (
          <button
            type="button"
            onClick={onSync}
            disabled={busy}
            className="shrink-0 px-1.5 py-0.5 rounded text-[10.5px] font-mono"
            style={{
              color: 'var(--c-accent)',
              border: '1px solid var(--c-hair)',
              opacity: busy ? 0.5 : 1,
              cursor: busy ? 'default' : 'pointer',
            }}
            title={`Pull ${toPull} commit${toPull === 1 ? '' : 's'} from the remote`}
            data-git-sync
          >
            <span className="inline-flex items-center gap-0.5">
              <Download size={10} />
              Sync ↓{toPull}
            </span>
          </button>
        ) : null}
        {upstream ? (
          <button
            type="button"
            onClick={onFetch}
            disabled={busy}
            className="shrink-0 px-2 py-1"
            style={{ color: 'var(--c-muted)', opacity: busy ? 0.5 : 1, cursor: busy ? 'default' : 'pointer' }}
            title="Fetch from the remote"
            aria-label="Fetch from the remote"
            data-git-fetch
          >
            <RefreshCw size={12} />
          </button>
        ) : null}
      </div>
      {entryHint ? (
        <div
          className="px-3.5 pb-1.5 text-[10.5px]"
          style={{ color: 'var(--c-muted)', borderBottom: '1px solid var(--c-hair)' }}
          role="status"
          data-git-entry-hint
        >
          {entryHint}
        </div>
      ) : null}
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        placement="bottom"
        footer={
          // 2.1.121 (M28 4cp5vqa6): the `#git` settings card exists in every project type.
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate({ to: '/settings', hash: 'git' });
            }}
            className="w-full flex items-center gap-1.5 text-[11px]"
            style={{ color: 'var(--c-muted)' }}
          >
            <Settings size={11} />
            Git settings
          </button>
        }
      >
        <div className="flex flex-col" style={{ minWidth: 180, maxWidth: 260 }}>
          {/* 2.1.100 (M28): only END shadows — an entry with `supersededBy` is left out
              (the API list keeps it; the /releases picker marks it „superseded”). Nothing
              left after the filter hides the section. */}
          {endShadows.length > 0 ? (
            <div className="flex flex-col" data-git-shadows>
              <SectionLabel>Shadows</SectionLabel>
              {endShadows.map((shadow) => (
                <button
                  key={shadow.id}
                  type="button"
                  onClick={() => onOpenShadow(shadow.id)}
                  disabled={busy}
                  className="px-2 py-1 text-left rounded flex items-center gap-1.5 text-[11.5px]"
                  style={{
                    color: 'var(--c-muted)',
                    opacity: busy ? 0.5 : 1,
                    cursor: busy ? 'default' : 'pointer',
                  }}
                  title={shadow.tipSubject}
                  data-git-shadow={shadow.id}
                >
                  <GitFork size={11} style={{ flexShrink: 0 }} aria-hidden />
                  <span className="flex-1 min-w-0 truncate font-mono italic">{shadow.id}</span>
                  <span className="shrink-0 text-[10.5px]" style={{ color: 'var(--c-subtle)' }}>
                    {timeAgo(shadow.tipCommittedAt) ?? ''}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </Popover>
    </div>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <span
      className="px-2 pt-1 pb-0.5 text-[10px] uppercase tracking-wider font-semibold"
      style={{ color: 'var(--c-subtle)' }}
    >
      {children}
    </span>
  );
}
