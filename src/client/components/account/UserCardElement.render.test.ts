// @vitest-environment happy-dom
/**
 * M24 `m26usec` / `a21tr5i1` / `bvh6rrk4` — the `#user-section` element
 * (ui-view `workspace-settings-page`), 2.1.142: the ONLY place of the remote
 * account. Log in, the whole device flow (code, verification link, polling,
 * cancel), the connected identity with its deactivation badge, Log out and the
 * network-error state all live here; there is no sidebar slot any more.
 *
 * The remote account is driven through a fetch stub of the local API
 * (`/api/workspace/remote-account*`) — the same seam the browser uses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { NETWORK_ERROR_MESSAGE, REMOTE_ACCOUNT_SETTINGS } from './UserCardElement.js';
import { ConfirmLayer } from '../../ui/ConfirmModal.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UserCard = REMOTE_ACCOUNT_SETTINGS.elements![0]!.component!;

const ACCOUNT = {
  connected: true,
  remoteAccountId: 'acc-1',
  accountEmail: 'ada@example.com',
  accountStatus: 'active',
  connectedAt: '2026-10-01T10:00:00.000Z',
};

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let connected: boolean;
let accountStatus: 'active' | 'deactivated';
let startFails: 'no' | 'network';
let requests: Array<{ url: string; method: string }>;

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

beforeEach(() => {
  connected = true;
  accountStatus = 'active';
  startFails = 'no';
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({ url, method });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (url === '/api/workspace/remote-account' && method === 'GET') return json(connected ? { ...ACCOUNT, accountStatus } : { connected: false });
      if (url === '/api/workspace/remote-account/logout' && method === 'POST') {
        connected = false;
        return json({ connected: false });
      }
      if (url === '/api/workspace/remote-account/login/start' && method === 'POST') {
        if (startFails === 'network') {
          return json({ error: { code: 'INTERNAL', message: 'request to remote /v1/auth/device/code failed: ECONNREFUSED' } }, 500);
        }
        return json({
          user_code: 'WXYZ-1234',
          verification_uri: 'https://remote.example/device',
          verification_uri_complete: 'https://remote.example/device?code=WXYZ-1234',
          // Long enough that no poll fires while the test looks at the screen.
          interval: 600,
          expires_in: 900,
        });
      }
      return json({}, 404);
    }),
  );
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement('section', { 'data-testid': 'user-card' }, createElement(UserCard, {} as never)),
        createElement(ConfirmLayer),
      ),
    );
  });
  await flush();
}

const card = () => host.querySelector<HTMLElement>('[data-testid="user-card"]')!;
const buttonsIn = (el: ParentNode, label: string) =>
  Array.from(el.querySelectorAll('button')).filter((b) => b.textContent?.trim() === label);
const confirmWindow = () => document.querySelector<HTMLElement>('[data-modal-kind]');
const click = async (el: HTMLElement | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
};

describe('the User card of the workspace settings page (M24 m26usec)', () => {
  it('[section:va7hqsxc] the User card has scope workspace', () => {
    expect(REMOTE_ACCOUNT_SETTINGS.cards![0]).toMatchObject({ anchor: 'user-section', group: 'Account', weight: 10, scope: 'workspace' });
  });

  it('[ac:ac-logout-w-m26-sekcja-user-z-confirmmodal] after a confirmed logout the Remote account element returns to its Log in state', async () => {
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await render();

    const cardLogout = buttonsIn(card(), 'Log out');
    expect(cardLogout).toHaveLength(1);

    // [Log out] → ConfirmModal first; nothing is sent before the confirmation.
    await click(cardLogout[0]);
    expect(confirmWindow()?.getAttribute('data-modal-kind')).toBe('account-logout');
    expect(requests.some((r) => r.url === '/api/workspace/remote-account/logout')).toBe(false);

    // Confirm (the modal's own [Log out], rendered after the card's).
    const modalButtons = buttonsIn(document, 'Log out');
    await click(modalButtons[modalButtons.length - 1]);

    expect(requests.filter((r) => r.url === '/api/workspace/remote-account/logout')).toEqual([
      { url: '/api/workspace/remote-account/logout', method: 'POST' },
    ]);
    const keys = invalidate.mock.calls.map(([f]) => JSON.stringify((f as { queryKey?: unknown }).queryKey));
    expect(keys).toContain(JSON.stringify(['remote-account']));
    expect(keys.filter((k) => k !== JSON.stringify(['remote-account']))).toEqual([]);

    // The element is back to Log in, in place.
    expect(confirmWindow()).toBeNull();
    expect(buttonsIn(card(), 'Log in')).toHaveLength(1);
    expect(card().textContent).not.toContain('ada@example.com');
    expect(buttonsIn(document, 'Log out')).toEqual([]);
  });

  it('[ac:ac-w-trakcie-device-flow-karta-user-poka] [ac:ac-w-trakcie-device-flow-karta-user-poka-2] [ac:ac-gdy-logowanie-device-flow-jest-w-toku] during the device flow the User card shows the user_code and the verification link, and no Log out', async () => {
    connected = false;
    await render();
    expect(buttonsIn(card(), 'Log out')).toEqual([]);

    await click(buttonsIn(card(), 'Log in')[0]);
    expect(requests).toContainEqual({ url: '/api/workspace/remote-account/login/start', method: 'POST' });

    // The code, the verification link (new tab), the spinner text, Cancel.
    expect(card().querySelector('[data-testid="remote-account-user-code"]')?.textContent).toBe('WXYZ-1234');
    const link = card().querySelector<HTMLAnchorElement>('[data-testid="remote-account-verification-link"]');
    expect(link?.getAttribute('href')).toBe('https://remote.example/device?code=WXYZ-1234');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(card().textContent).toContain('Waiting for authorization');
    expect(buttonsIn(card(), 'Cancel')).toHaveLength(1);

    // Account still `connected: false`: no Log out anywhere.
    expect(qc.getQueryData<{ connected: boolean }>(['remote-account'])?.connected).toBe(false);
    expect(buttonsIn(document, 'Log out')).toEqual([]);

    // Cancel clears the local flow state and sends nothing.
    const before = requests.length;
    await click(buttonsIn(card(), 'Cancel')[0]);
    expect(requests.length).toBe(before);
    expect(buttonsIn(card(), 'Log in')).toHaveLength(1);
  });

  it('[ac:ac-konto-z-account-status-deactivated-po] after logging in to an account with account_status deactivated the User card shows the deactivation badge on the avatar', async () => {
    accountStatus = 'deactivated';
    await render();

    expect(card().textContent).toContain('ada@example.com');
    const avatar = card().querySelector<HTMLElement>('[data-testid="remote-account-avatar"]')!;
    const badge = avatar.querySelector('[data-deactivated-badge]');
    expect(badge).not.toBeNull();
    expect(avatar.textContent).toContain('AD');
    expect(badge!.getAttribute('title')).toBe('This remote account is deactivated.');
    // Still a session: Log out is offered.
    expect(buttonsIn(card(), 'Log out')).toHaveLength(1);
  });

  it('an active account shows no deactivation badge', async () => {
    await render();
    expect(card().querySelector('[data-deactivated-badge]')).toBeNull();
    expect(card().querySelector('[title="This remote account is deactivated."]')).toBeNull();
  });

  it('[section:bvh6rrk4] a connection error at login start shows the network-error state with a retry that starts the flow again', async () => {
    connected = false;
    startFails = 'network';
    await render();
    await click(buttonsIn(card(), 'Log in')[0]);
    expect(card().textContent).toContain(NETWORK_ERROR_MESSAGE);

    startFails = 'no';
    await click(buttonsIn(card(), 'Try again')[0]);
    expect(requests.filter((r) => r.url === '/api/workspace/remote-account/login/start')).toHaveLength(2);
    expect(card().querySelector('[data-testid="remote-account-user-code"]')?.textContent).toBe('WXYZ-1234');
  });
});
