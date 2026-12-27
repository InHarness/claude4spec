import { useState } from 'react';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import { startSeededThread } from '../../chat/startSeededThread.js';
import { useConfig } from '../../hooks/useConfig.js';
import { useGitSync } from '../../hooks/useGitRemoteOps.js';
import { syncOutcome } from '../../lib/git-results.js';
import { setGitFlashToast } from '../../lib/git-flash.js';
import { reloadProjectRoute } from '../../lib/project-reload.js';
import { toast } from '../events.js';
import type { GitErrorRecovery } from '../../../shared/git.js';
import type { ModalFormProps } from '../ModalHost.js';

const OPERATION_LABEL: Record<GitErrorRecovery['operation'], string> = {
  'commit-on-release': 'Committing the release',
  push: 'Pushing to the remote',
  // 2.1.158 (M28 u5vl07ch): `Push ↑N` of the GIT page — no release involved.
  publish: 'Pushing to the remote',
};

/**
 * Narrows WHY an operation failed — orthogonal to `OPERATION_LABEL` (WHAT was
 * running). Absent for ordinary git failures. 2.1.131: the commit-target and
 * post-release switch kinds are gone with those modes (M28 u5vl07ch).
 */
const KIND_HINT: Record<NonNullable<GitErrorRecovery['kind']>, string> = {
  // 2.1.10 (M28 u5vl07ch): the window offers Sync instead of the agent.
  'non-fast-forward': "The remote has commits you don't have yet.",
  // 2.1.47 (M28 eu1rffp6): a shadow acceptance left a merge open.
  'merge-open': 'The release was created, but its merge commit failed — the merge is still open.',
  'merge-abort-failed': 'Accepting the shadow failed and undoing its merge failed too — the merge is still open.',
};

/**
 * 0.1.124: M28 git-sync error recovery. Replaces the old
 * `toast.warning('Git commit/push failed: ...')` pattern on
 * `gitSync.status === 'error'` — a persistent modal instead of a
 * fire-and-forget toast, framed as post-hoc ("the business action already
 * succeeded — only git sync hit a problem"), with a "Fix it with Agent"
 * action that seeds a chat thread with a backend-composed recovery prompt.
 * 0.2.110: the `git-sync-recover` modal kind (`showGitErrorModal` →
 * `openModal('git-sync-recover', { recovery })`), rendered by `<ModalHost/>`.
 * 2.1.10: `kind: 'non-fast-forward'` (push) offers `Sync` instead of
 * "Fix it with Agent".
 * 2.1.55: the push runs after the release commit (`gitPush` of createRelease);
 * `operation: 'push'` gets its own release-created framing.
 * 2.1.158: `operation: 'publish'` (`Push ↑N` of the GIT page) — no release
 * involved, so the header does not mention one; `non-fast-forward` offers
 * `Sync` for both `push` and `publish`. `no-upstream` never opens the window.
 * 2.1.47: the shadow acceptance opens it too — `merge-open` (from a success
 * whose `gitSync.status === 'error'`) and `merge-abort-failed` (from the
 * refusal `ACCEPT_ABORT_FAILED`); both go through "Fix it with Agent".
 */
export function GitSyncRecover({ request, onClose }: ModalFormProps<'git-sync-recover'>) {
  const { data: config } = useConfig();
  // Absent field = the flag is on, matching the server default.
  const blockedByPosture = config?.agent?.disableDirectFilesystemAccess ?? true;
  const [expanded, setExpanded] = useState(false);
  const [syncHint, setSyncHint] = useState<string | null>(null);
  const { recovery } = request.props;
  // 2.1.10 (M28 u5vl07ch): a push the remote rejected as non-fast-forward is
  // repaired by pulling the remote commits in, not by the agent.
  const offersSync = recovery.kind === 'non-fast-forward';
  // 2.1.47 (M28 u5vl07ch): the one exception to the success framing — with
  // `merge-abort-failed` the shadow acceptance really did not happen (no
  // release), so the window says so instead of "Done — but…".
  const acceptFailed = recovery.kind === 'merge-abort-failed';
  // 2.1.55 (M28 u5vl07ch): a push is a step of creating a release, so its
  // failure is framed as "the release exists — only the push failed".
  const title = acceptFailed
    ? 'The shadow was not accepted — its merge is still open'
    : recovery.operation === 'push'
      ? 'Release created — but git push hit a problem'
      : recovery.operation === 'publish'
        ? 'Push to the remote hit a problem'
        : 'Done — but git sync hit a problem';

  /**
   * `Sync` calls `POST /api/git/sync`; its result is handled by the sync toasts
   * of the header entry (M28 8i5qf0xx) — the same `syncOutcome` table. After a
   * sync that moved HEAD the project route reloads with the toast parked
   * across it.
   *
   * The outcome is handled by mutation-level callbacks (`useGitSync(handlers)`),
   * not `mutate()` callbacks: those die with the component, and a sync whose
   * window was taken off screen mid-flight would lose its reload and leave
   * a `'sync'` entry in `useGitOpsStore`. While Sync is in flight the window
   * itself cannot be dismissed either (Dismiss, Esc, scrim, ✕).
   *
   * ASSUMPTION:dev-0002 `busy` (a hint at the header entry, not a toast) is
   * shown inside this window, which stays open so Sync can be retried.
   */
  // 2.1.158 (M28 8i5qf0xx „Stan”, M50 `1bd92aq2`): `publish` comes only from
  // the GIT page, a WORKSPACE route — a Sync that moved HEAD there reloads no
  // document: "Updated from the remote" shows at once and the keys refresh.
  const workspaceRoute = recovery.operation === 'publish';
  const syncOp = useGitSync({
    onSuccess: (result) => {
      const outcome = syncOutcome(result);
      if (outcome.reload && !workspaceRoute) {
        if (outcome.toast) setGitFlashToast(outcome.toast);
        onClose(null);
        reloadProjectRoute();
        return;
      }
      if (outcome.entryHint) {
        setSyncHint(outcome.entryHint);
        return;
      }
      if (outcome.toast) toast[outcome.toast.variant](outcome.toast.message);
      onClose(null);
    },
    onError: () => {
      toast.error('Sync failed.');
      onClose(null);
    },
  }, { workspaceRoute });
  const syncing = syncOp.isPending;

  function onSync() {
    if (syncing) return;
    setSyncHint(null);
    syncOp.mutate();
  }

  function dismiss() {
    if (syncing) return;
    onClose(null);
  }

  return (
    <Dialog
      open
      onClose={dismiss}
      dismissible={!syncing}
      title={title}
      size="md"
      footer={
        <>
          <button
            data-git-recover-dismiss
            onClick={dismiss}
            disabled={syncing}
            style={{
              fontSize: 12,
              padding: '6px 12px',
              borderRadius: 4,
              color: 'var(--c-muted)',
              opacity: syncing ? 0.6 : 1,
            }}
          >
            Dismiss
          </button>
          {/*
            * 0.2.53: git recovery drives git through the built-in `Bash`, and no
            * core operation replaces it — this is the most painful of the four
            * capabilities the default posture costs. So say what is in the way
            * instead of opening a thread whose agent has nothing to work with:
            * the turn would start, fail to find a shell, and improvise.
            */}
          {offersSync ? (
            <button
              data-git-recover-sync
              onClick={onSync}
              disabled={syncing}
              style={{
                fontSize: 12,
                padding: '6px 14px',
                borderRadius: 4,
                fontWeight: 500,
                background: 'var(--c-accent)',
                color: '#fff',
                opacity: syncing ? 0.6 : 1,
              }}
            >
              {syncing ? 'Syncing…' : 'Sync'}
            </button>
          ) : blockedByPosture ? (
            <span style={{ fontSize: 11.5, color: 'var(--c-subtle)', maxWidth: 320, textAlign: 'right' }}>
              Fixing this with the agent needs a shell. Uncheck “Block direct file access” in Settings → Agent first.
            </span>
          ) : (
            <button
              data-git-recover-agent
              onClick={() => {
                startSeededThread(recovery.intentPrompt, { autoSubmit: true, planMode: false });
                onClose(null);
              }}
              style={{
                fontSize: 12,
                padding: '6px 14px',
                borderRadius: 4,
                fontWeight: 500,
                background: 'var(--c-accent)',
                color: '#fff',
              }}
            >
              Fix it with Agent
            </button>
          )}
        </>
      }
    >
      <div
        style={{
          fontSize: 13.5,
          color: 'var(--c-muted)',
          lineHeight: 1.5,
          marginBottom: recovery.kind ? 4 : 12,
        }}
      >
        {acceptFailed ? 'Undoing the shadow merge' : OPERATION_LABEL[recovery.operation]} failed: {recovery.reason}
      </div>

      {recovery.kind && (
        <div
          data-git-recover-kind-hint
          style={{ fontSize: 12.5, color: 'var(--c-subtle)', lineHeight: 1.5, marginBottom: 12 }}
        >
          {KIND_HINT[recovery.kind]}
        </div>
      )}

      {syncHint && (
        <div data-git-recover-sync-hint style={{ fontSize: 12, color: 'var(--c-subtle)', marginBottom: 12 }}>
          {syncHint}
        </div>
      )}

      <button
        data-git-recover-details-toggle
        onClick={() => setExpanded((v) => !v)}
        style={{ fontSize: 11.5, color: 'var(--c-subtle)', marginBottom: expanded ? 10 : 0 }}
      >
        {expanded ? '▾ Hide details' : '▸ Show details'}
      </button>

      {expanded && (
        <div
          data-git-recover-details
          className="font-mono"
          style={{
            fontSize: 11,
            color: 'var(--c-subtle)',
            background: 'var(--c-bg)',
            border: '1px solid var(--c-hair)',
            borderRadius: 6,
            padding: 10,
            maxHeight: 180,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          <div style={{ marginBottom: 6 }}>operation: {recovery.operation}</div>
          {recovery.kind && <div style={{ marginBottom: 6 }}>kind: {recovery.kind}</div>}
          <div style={{ marginBottom: 6 }}>reason: {recovery.reason}</div>
          <div>gitStderr:{'\n'}{recovery.gitStderr || '(empty)'}</div>
        </div>
      )}
    </Dialog>
  );
}
