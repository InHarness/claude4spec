import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, LogOut } from 'lucide-react';
import { useRemoteAccount } from '../../hooks/useRemoteAccount.js';
import { ApiError, remoteAccountApi } from '../../lib/api.js';
import { confirmDestructive, toast } from '../../ui/events.js';
import type { DeviceLoginPollResponse } from '../../../shared/remote-account.js';
import type { SettingsContribution } from '../settings/registry.js';

/**
 * 0.2.113 — the remote-account module's card; 2.1.142 (M24 `va7hqsxc`,
 * `m26usec`, `a21tr5i1`): the card has scope `workspace` — it stands on
 * `/workspace/settings`, never on `/settings` — and the WHOLE device flow lives
 * in its element. The project sidebar no longer carries a login bar (M50
 * `8h2a734u`), so there is no slot to hand the flow to.
 *
 * States: not connected ([Log in]) / flow in progress (`user_code`, the
 * verification link, a polling spinner, [Cancel]) / connected (avatar, e-mail,
 * `connected_at`, the deactivation badge, [Log out]) / network error (a message
 * and a retry that starts the flow again). While the flow runs the account is
 * still `connected: false`, so [Log out] is never offered then.
 */
export const REMOTE_ACCOUNT_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'user-section',
      title: 'User',
      description: 'Your remote account identity, shared by every project of this workspace. Logging out removes the local session only.',
      group: 'Account',
      weight: 10,
      owner: 'remote-account',
      scope: 'workspace',
    },
  ],
  elements: [
    {
      id: 'remote-account',
      card: 'user-section',
      weight: 10,
      kind: 'custom',
      owner: 'remote-account',
      component: UserCardElement,
    },
  ],
};

/** M24 `m26usec`: the tooltip of the deactivation badge. */
export const DEACTIVATED_TOOLTIP = 'This remote account is deactivated.';

/** M24 `m26usec`: the network-error state's message. */
export const NETWORK_ERROR_MESSAGE = 'Cannot reach the remote server. Check your connection and try again.';

/** 1–2 chars before `@`, uppercase; `?` fallback. */
export function initialsFor(email: string): string {
  const local = email.split('@')[0] ?? '';
  const cleaned = local.replace(/[^a-zA-Z0-9]/g, '');
  if (!cleaned) return '?';
  return cleaned.slice(0, 2).toUpperCase();
}

/** Active device-flow state (client-side). `nonce` keys the polling effect so a
 *  fresh start restarts the loop. */
interface Flow {
  nonce: number;
  userCode: string;
  verificationUriComplete: string;
  interval: number;
}

/**
 * A connection error: `fetch` itself failed (no `ApiError`), or the server's
 * relay to the remote failed (a remote connection error surfaces as a 5xx).
 */
function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return err.status >= 500;
  return true;
}

function UserCardElement() {
  const { data, isLoading } = useRemoteAccount();
  const qc = useQueryClient();
  const [flow, setFlow] = useState<Flow | null>(null);
  const [starting, setStarting] = useState(false);
  const [networkError, setNetworkError] = useState(false);

  // --- polling loop while a device flow is active --------------------------
  useEffect(() => {
    if (!flow) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let currentInterval = flow.interval;

    const schedule = (sec: number) => {
      timer = setTimeout(tick, Math.max(1, sec) * 1000);
    };

    const fail = (msg: string) => {
      toast.error(msg);
      setFlow(null);
    };

    const tick = async () => {
      if (cancelled) return;
      let res: DeviceLoginPollResponse;
      try {
        res = await remoteAccountApi.poll();
      } catch (err) {
        if (cancelled) return;
        setFlow(null);
        if (isNetworkError(err)) {
          setNetworkError(true);
        } else {
          // Lost flow (e.g. server restart) → back to Log in.
          toast.error(err instanceof ApiError ? err.message : 'Login failed');
        }
        return;
      }
      if (cancelled) return;
      switch (res.status) {
        case 'pending':
          schedule(currentInterval);
          break;
        case 'slow_down':
          if (res.interval) currentInterval = res.interval;
          schedule(currentInterval);
          break;
        case 'authorized':
          if (res.account) qc.setQueryData(['remote-account'], res.account);
          void qc.invalidateQueries({ queryKey: ['remote-account'] });
          toast.success(`Connected as ${res.account?.accountEmail ?? 'account'}`);
          setFlow(null);
          break;
        case 'expired':
          fail('Code expired. Start again.');
          break;
        case 'denied':
          fail('Authorization denied.');
          break;
        case 'invalid':
          fail('Something went wrong. Try again.');
          break;
      }
    };

    schedule(currentInterval);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [flow, qc]);

  async function handleLogin() {
    if (flow || starting) return;
    setStarting(true);
    setNetworkError(false);
    try {
      const r = await remoteAccountApi.startLogin();
      setFlow({
        nonce: Date.now(),
        userCode: r.user_code,
        verificationUriComplete: r.verification_uri_complete,
        interval: r.interval,
      });
    } catch (err) {
      if (isNetworkError(err)) setNetworkError(true);
      else toast.error(err instanceof ApiError ? err.message : 'Could not start login');
    } finally {
      setStarting(false);
    }
  }

  async function handleLogout() {
    const email = data?.accountEmail ?? 'the remote account';
    const ok = await confirmDestructive('account-logout', {
      title: 'Log out',
      body: `Log out of ${email}? The session token will be removed locally.`,
      confirmLabel: 'Log out',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!ok) return;
    try {
      await remoteAccountApi.logout();
      // The card moves to the signed-out view in place. 2.1.55: logout
      // refreshes the account state only (M24 m26usec).
      await qc.invalidateQueries({ queryKey: ['remote-account'] });
      toast.success('Logged out');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Logout failed');
    }
  }

  // --- flow in progress ------------------------------------------------------
  if (flow) {
    return (
      <div className="flex flex-col gap-1.5" data-testid="remote-account-flow">
        <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
          <Loader2 size={12} className="animate-spin" />
          <span>Waiting for authorization…</span>
        </div>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(flow.userCode);
            toast.info('Code copied');
          }}
          className="self-start text-[18px] font-mono font-semibold tracking-wider select-all text-left leading-tight"
          style={{ color: 'var(--c-ink)' }}
          title="Click to copy"
          data-testid="remote-account-user-code"
        >
          {flow.userCode}
        </button>
        <div className="flex items-center gap-4">
          <a
            href={flow.verificationUriComplete}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[12px]"
            style={{ color: 'var(--c-accent)' }}
            data-testid="remote-account-verification-link"
          >
            <ExternalLink size={12} /> Open verification page
          </a>
          <button
            type="button"
            onClick={() => setFlow(null)}
            className="text-[12px]"
            style={{ color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="text-[12px]" style={{ color: 'var(--c-subtle)' }}>
        Loading…
      </div>
    );
  }

  // --- network error ---------------------------------------------------------
  if (networkError && !data?.connected) {
    return (
      <div className="flex items-center justify-between gap-3" data-testid="remote-account-network-error">
        <span className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          {NETWORK_ERROR_MESSAGE}
        </span>
        <button
          type="button"
          onClick={() => void handleLogin()}
          disabled={starting}
          className="rounded-md px-3 py-1.5 text-[12px] font-medium"
          style={{ background: 'var(--c-accent)', color: '#fff', opacity: starting ? 0.6 : 1 }}
        >
          Try again
        </button>
      </div>
    );
  }

  // --- not connected ---------------------------------------------------------
  if (!data?.connected) {
    return (
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          You are not signed in to a remote account.
        </span>
        <button
          type="button"
          onClick={() => void handleLogin()}
          disabled={starting}
          className="rounded-md px-3 py-1.5 text-[12px] font-medium"
          style={{ background: 'var(--c-accent)', color: '#fff', opacity: starting ? 0.6 : 1 }}
        >
          {starting ? 'Connecting…' : 'Log in'}
        </button>
      </div>
    );
  }

  // --- connected -------------------------------------------------------------
  const email = data.accountEmail ?? '';
  const deactivated = data.accountStatus === 'deactivated';
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <span
          className="relative inline-flex shrink-0 items-center justify-center rounded-full text-[12px] font-semibold"
          style={{
            width: 34,
            height: 34,
            background: 'var(--c-accent-soft)',
            color: 'var(--c-accent)',
            opacity: deactivated ? 0.55 : 1,
          }}
          title={deactivated ? DEACTIVATED_TOOLTIP : undefined}
          data-testid="remote-account-avatar"
        >
          {initialsFor(email)}
          {deactivated ? (
            <span
              data-deactivated-badge=""
              className="absolute -top-0.5 -right-0.5 rounded-full"
              style={{ width: 10, height: 10, background: '#a87033', border: '1.5px solid var(--c-panel)' }}
              title={DEACTIVATED_TOOLTIP}
            />
          ) : null}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium truncate" style={{ color: 'var(--c-ink)' }}>
              {email || 'Connected'}
            </span>
            {deactivated ? (
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide"
                style={{ background: 'rgba(168, 112, 51, 0.18)', color: '#a87033' }}
                title={DEACTIVATED_TOOLTIP}
              >
                deactivated
              </span>
            ) : null}
          </div>
          {data.connectedAt ? (
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--c-subtle)' }}>
              Connected {new Date(data.connectedAt).toLocaleString()}
            </div>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void handleLogout()}
        className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium"
        style={{ border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
      >
        <LogOut size={13} />
        Log out
      </button>
    </div>
  );
}
