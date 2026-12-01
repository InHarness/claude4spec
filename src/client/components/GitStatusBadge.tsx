import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Download, GitBranch, GitFork, Loader2, RefreshCw, Settings } from 'lucide-react';
import { useConfig } from '../hooks/useConfig.js';
import { useGitStatus } from '../hooks/useGitStatus.js';
import { useGitBranches } from '../hooks/useGitBranches.js';
import { useGitShadows } from '../hooks/useGitShadows.js';
import { useGitCheckout } from '../hooks/useGitCheckout.js';
import { useGitFetch, useGitSync } from '../hooks/useGitRemoteOps.js';
import {
  checkoutOutcome,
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
import { Popover } from '../host-ui-kit/overlay-feedback/Popover.js';
import { toast } from '../ui/events.js';
import { hasPagesCapability } from '../lib/capabilities.js';

/**
 * M28 — sidebar git-status badge (slot `Nagłówek`). Mirrors `UserSection`'s fixed-block
 * placement, but unlike it does NOT reserve a constant height when hidden:
 * most projects won't have git wired up, and an empty reserved block would be
 * more noise than signal for a solo dev.
 *
 * 0.1.123: interactive — click opens a dropdown of local branches (including
 * in detached HEAD, so the user has a way out of it); picking one fires
 * `POST /api/git/checkout`. On `'switched'` the project route reloads so
 * every module-load-time constant and the in-memory entity/section index
 * pick up the new working tree (see M31 reload contract, `project-context.ts`).
 *
 * 2.1.10 (M28 846dmtbu): a Fetch action (icon, only with an upstream) and a
 * `Sync ↓N` button (only with `behind > 0`). While checkout, fetch or sync runs
 * the entry shows a spinner and both actions and the branch list are locked.
 * Results are toasts and hints (`lib/git-results.ts`); after a sync that moved
 * HEAD the route reloads and "Updated from the remote" is shown after it. The
 * tooltip carries the full ahead/behind counts and "Last fetched …".
 *
 * 2.1.46 (M28 8i5qf0xx / 846dmtbu): the dropdown has two sections — „Branches”
 * and, when the shadow list (`GET /api/git/shadows`) is not empty, „Shadows”:
 * set apart visually, never current, each item its id and the tip commit's
 * time (the subject in the tooltip). Picking a shadow ONLY navigates to
 * `/releases?tab=shadow&ref=<id>` (the router percent-encodes the id): no
 * checkout, no dirty/busy guard, no lock, HEAD and the disk untouched.
 *
 * 2.1.111 (M28 846dmtbu): the entry exists only with a detected repository —
 * no config switch gates it, with or without `pages`. When the branch list
 * cannot be determined (`GET /api/git/branches` fails) the entry is read-only:
 * the list shows no branch to switch to, only a note that it is unavailable.
 */

declare module '@tanstack/history' {
  interface HistoryState {
    /** The header Shadows section's per-click token: the current entry's + 1 (see `onOpenShadow`). */
    shadowVisit?: number;
  }
}

export function GitStatusBadge() {
  const { data: config } = useConfig();
  // 2.1.111 (M28 846dmtbu, L19 q0ez9vkq): the entry exists with every detected
  // repository — no config switch gates it. With `pages` it carries shadows
  // (the Shadows section is shown at every detected repository), Fetch and
  // Sync; without `pages` it is the local branch list and the switch only.
  const hasPages = config ? hasPagesCapability(config.capabilities) : true;
  // Gated on the loaded config only (the capabilities decide the entry's shape).
  const gated = config !== undefined;
  const { data: status } = useGitStatus({ enabled: gated });
  const [open, setOpen] = useState(false);
  const [entryHint, setEntryHint] = useState<string | null>(null);
  const [listHint, setListHint] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  // Only fetch the branch list while the dropdown is actually open.
  const { data: branchesData, isError: branchesUnavailable } = useGitBranches({ enabled: open && gated });
  const { data: shadowsData } = useGitShadows({ enabled: open && gated && hasPages });
  const endShadows = (shadowsData?.shadows ?? []).filter((s) => !(s.supersededBy && s.supersededBy.length > 0));
  const checkout = useGitCheckout();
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
  // Without `pages`: no Fetch, no Sync, no shadows, no ahead/behind.
  const upstream = hasPages && hasUpstream(status);
  const toPull = hasPages ? syncCount(status) : null;
  const busy = checkout.isPending || fetchOp.isPending || syncOp.isPending;

  function apply(outcome: GitUiOutcome) {
    if (outcome.reload) {
      if (outcome.toast) setGitFlashToast(outcome.toast);
      reloadProjectRoute();
      return;
    }
    if (outcome.toast) toast[outcome.toast.variant](outcome.toast.message);
    if (outcome.entryHint) setEntryHint(outcome.entryHint);
    if (outcome.listHint) setListHint(outcome.listHint);
    if (outcome.closeList) setOpen(false);
  }

  function resetHints() {
    setEntryHint(null);
    setListHint(null);
  }

  function onPick(branch: string) {
    resetHints();
    checkout.mutate(branch, {
      onSuccess: (result) => apply(checkoutOutcome(result)),
      onError: () => toast.error('Branch switch failed.'),
    });
  }

  function onOpenShadow(id: string) {
    setOpen(false);
    // Every click is a new history entry, even onto the URL already shown —
    // the router drops a navigation to the same href with the same state as a
    // no-op. The token is derived from the CURRENT entry's state (it lives in
    // the history, so it survives a page reload; a module-scoped counter would
    // restart and collide): the next entry's token always differs from it.
    navigate({
      to: '/releases',
      search: { tab: 'shadow', ref: id },
      state: (current) => ({ shadowVisit: (current.shadowVisit ?? 0) + 1 }),
    });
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
          // The `#git` settings card requires `pages` (M28 4cp5vqa6).
          hasPages ? (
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
          ) : undefined
        }
      >
        <div className="flex flex-col" style={{ minWidth: 180, maxWidth: 260 }}>
          {listHint ? (
            <span className="px-2 py-1 text-[11px]" style={{ color: '#a87033' }} role="status" data-git-list-hint>
              {listHint}
            </span>
          ) : null}
          <SectionLabel>Branches</SectionLabel>
          {branchesUnavailable ? (
            <span
              className="px-2 py-1 text-[11px]"
              style={{ color: 'var(--c-muted)' }}
              role="status"
              data-git-branches-unavailable
            >
              Branch list unavailable
            </span>
          ) : null}
          {(branchesUnavailable ? [] : (branchesData?.branches ?? [])).map((branch) => {
            const isCurrent = branch === (branchesData?.current ?? status.branch);
            return (
              <button
                key={branch}
                type="button"
                disabled={busy || isCurrent}
                onClick={() => {
                  if (isCurrent || busy) return;
                  onPick(branch);
                }}
                className="px-2 py-1 text-left rounded text-[11.5px] font-mono truncate"
                style={{
                  color: isCurrent ? 'var(--c-accent)' : 'var(--c-ink)',
                  fontWeight: isCurrent ? 600 : 400,
                  opacity: busy ? 0.5 : 1,
                  cursor: busy || isCurrent ? 'default' : 'pointer',
                }}
              >
                {branch}
              </button>
            );
          })}
          {!branchesUnavailable && branchesData && branchesData.branches.length === 0 ? (
            <span className="px-2 py-1 text-[11px]" style={{ color: 'var(--c-muted)' }}>
              No local branches
            </span>
          ) : null}
          {/* 2.1.100 (M28): only END shadows — an entry with `supersededBy` is left out
              (the API list keeps it; the /releases picker marks it „superseded”). Nothing
              left after the filter hides the section. */}
          {hasPages && endShadows.length > 0 ? (
            <div
              className="flex flex-col mt-1 pt-1"
              style={{ borderTop: '1px solid var(--c-hair)' }}
              data-git-shadows
            >
              <SectionLabel>Shadows</SectionLabel>
              {endShadows.map((shadow) => (
                <button
                  key={shadow.id}
                  type="button"
                  onClick={() => onOpenShadow(shadow.id)}
                  className="px-2 py-1 text-left rounded flex items-center gap-1.5 text-[11.5px]"
                  style={{ color: 'var(--c-muted)', cursor: 'pointer' }}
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
