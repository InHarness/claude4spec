import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RemoteAuthService } from './remote-auth.js';
import { decrypt } from './agent-credential-crypto.js';
import { RemoteHttpClient, RemoteUnauthorizedError } from './remote-http-client.js';
import { RemoteSessionStore } from './remote-session-store.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';

/**
 * M24 `yuhlv2qw` (2.1.142) — the session `RemoteAuthService` writes after a
 * device-flow login is the `remoteSession` record of the workspace's entry in
 * `workspaces.json`, on a real registry directory. The token lands encrypted
 * with the M05 primitive. `C4S_HOME` points at a throwaway directory (the
 * keyring `secret.key` lands there), never the developer's `~/.claude4spec`.
 */

let dir: string;
let registryDir: string;
let savedHome: string | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-auth-'));
  registryDir = path.join(dir, 'registry');
  savedHome = process.env.C4S_HOME;
  process.env.C4S_HOME = registryDir;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.C4S_HOME;
  else process.env.C4S_HOME = savedHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

const TOKEN = 'tok-secret-0123456789';

const registryFile = () => path.join(registryDir, 'workspaces.json');
const registryText = () => fs.readFileSync(registryFile(), 'utf8');
const storedSession = (name = 'default') =>
  (JSON.parse(registryText()).workspaces as Array<{ name: string; remoteSession?: Record<string, unknown> }>).find(
    (w) => w.name === name,
  )?.remoteSession;

/** A process's start: a fresh registry and the workspace VIEW it opens. */
function startProcess(name = 'default'): { registry: WorkspaceRegistry; ws: WorkspaceRecord } {
  const registry = new WorkspaceRegistry(registryDir);
  const ws = registry.getWorkspace(name) ?? registry.selectOrCreate({ name });
  return { registry, ws };
}

/** The process's service, on the session of the view it started with. */
const serviceOf = (p: { registry: WorkspaceRegistry; ws: WorkspaceRecord }, client: RemoteHttpClient) =>
  new RemoteAuthService(new RemoteSessionStore(p.registry, p.ws, p.ws.remoteSession), client);

const fakeClient = (base = 'https://remote.example', token = TOKEN, tokenId = 'tid-1'): RemoteHttpClient =>
  ({
    base,
    startDeviceFlow: async () => ({
      device_code: 'dc-1',
      user_code: 'ABCD-1234',
      verification_uri: 'https://remote.example/device',
      verification_uri_complete: 'https://remote.example/device?code=ABCD-1234',
      expires_in: 900,
      interval: 5,
    }),
    pollDeviceToken: async () => ({
      ok: true as const,
      token: { access_token: token, token_type: 'Bearer' as const, token_id: tokenId, account_id: 'acc-1', issued_at: '2026-10-27T00:00:00Z' },
    }),
    getAccount: async () => ({ id: 'acc-1', email: 'ada@example.com', status: 'active' as const }),
  }) as unknown as RemoteHttpClient;

async function login(service: RemoteAuthService): Promise<void> {
  await service.startDeviceFlow();
  const poll = await service.pollDeviceFlow();
  expect(poll.status).toBe('authorized');
}

describe('RemoteAuthService — the session record of the workspace entry (M24 yuhlv2qw)', () => {
  it('[ac:ac-token-sesji-nie-wystepuje-w-workspace] a login stores the token encrypted with the M05 primitive — workspaces.json never holds it as plain text, and the ciphertext decrypts back to it', async () => {
    await login(serviceOf(startProcess(), fakeClient()));

    expect(registryText()).not.toContain(TOKEN);
    const session = storedSession();
    expect(typeof session?.access_token).toBe('string');
    expect(decrypt(session!.access_token as string)).toBe(TOKEN);
  });

  it('[section:yuhlv2qw] the record carries the token, token_id, issued_at, remote_account_id, account_email, account_status, connected_at and the issuer — no id of a remote or local project', async () => {
    await login(serviceOf(startProcess(), fakeClient()));

    const session = storedSession()!;
    expect(Object.keys(session).sort()).toEqual(
      [
        'access_token',
        'account_email',
        'account_status',
        'connected_at',
        'issued_at',
        'issuer_url',
        'remote_account_id',
        'token_id',
      ].sort(),
    );
    expect(session).toMatchObject({
      token_id: 'tid-1',
      issued_at: '2026-10-27T00:00:00Z',
      remote_account_id: 'acc-1',
      account_email: 'ada@example.com',
      account_status: 'active',
      issuer_url: 'https://remote.example',
    });
    expect(Number.isNaN(Date.parse(session.connected_at as string))).toBe(false);
  });

  it('[ac:ac-token-zdalnej-sesji-prze-ywa-restart-ser] the session token survives a server restart: a new process reads the record of the workspace entry, connected, with the same token', async () => {
    await login(serviceOf(startProcess(), fakeClient()));
    // The server stops; no process memory survives. A new process opens its view.
    const next = startProcess();
    expect(serviceOf(next, fakeClient()).getCurrentAccount()).toMatchObject({
      connected: true,
      remoteAccountId: 'acc-1',
      accountEmail: 'ada@example.com',
    });
    expect(decrypt(storedSession()!.access_token as string)).toBe(TOKEN);
  });

  it('[ac:ac-sesja-zalogowana-na-workspace-setting] the session is one per workspace — every project of it reads the same account — and the record stays in the registry entry, never in a home\'s workspace.json', async () => {
    const registry = new WorkspaceRegistry(registryDir);
    const home = path.join(dir, 'repo');
    const ws = registry.selectOrCreate({ cwd: home, userHome: path.join(dir, 'user-home') });
    for (const name of ['alpha', 'beta']) {
      const projectDir = path.join(home, name);
      fs.mkdirSync(path.join(projectDir, '.claude4spec'), { recursive: true });
      fs.writeFileSync(path.join(projectDir, '.claude4spec', 'config.json'), JSON.stringify({ name }, null, 2));
      registry.registerProject(ws, projectDir);
    }
    const view = registry.getWorkspace(ws.name)!;
    expect(view.projects).toHaveLength(2);

    // One process, one service: the login reaches the account of the whole workspace.
    const service = serviceOf({ registry, ws: view }, fakeClient());
    await login(service);
    expect(service.getCurrentAccount()).toMatchObject({ connected: true, accountEmail: 'ada@example.com' });
    expect(storedSession(ws.name)).toBeDefined();

    // A restarted process sees it from the workspace view, whichever project it opens.
    const restarted = startProcess(ws.name);
    expect(serviceOf(restarted, fakeClient()).getCurrentAccount()).toMatchObject({ connected: true });

    const committed = fs.readFileSync(path.join(home, '.claude4spec', 'workspace.json'), 'utf8');
    expect(committed).not.toContain('remoteSession');
    expect(committed).not.toContain(TOKEN);
    for (const name of ['alpha', 'beta']) {
      const config = fs.readFileSync(path.join(home, name, '.claude4spec', 'config.json'), 'utf8');
      expect(config).not.toContain('remoteSession');
      expect(config).not.toContain(TOKEN);
    }
  });

  it('[ac:ac-logout-kasuje-wiersz-remote-session-zer] logout removes the record from the workspace entry, also when repeated', async () => {
    const service = serviceOf(startProcess(), fakeClient());
    await login(service);
    expect(storedSession()).toBeDefined();

    service.logout();
    expect(storedSession()).toBeUndefined();
    expect(service.getCurrentAccount()).toEqual({ connected: false });

    service.logout();
    expect(storedSession()).toBeUndefined();
  });

  it('[section:yuhlv2qw] a stale view neither resurrects nor deletes another process\'s session: a logout removes only the record it read', async () => {
    const a = startProcess();
    const serviceA = serviceOf(a, fakeClient());
    await login(serviceA);

    // Process B starts with A's session, logs out and logs in anew.
    const b = startProcess();
    const serviceB = serviceOf(b, fakeClient('https://remote.example', 'tok-b', 'tid-b'));
    serviceB.logout();
    await login(serviceB);
    expect(storedSession()?.token_id).toBe('tid-b');

    // A's view still holds its old session; its logout does not delete B's.
    serviceA.logout();
    expect(storedSession()?.token_id).toBe('tid-b');
    expect(serviceA.getCurrentAccount()).toEqual({ connected: false });
  });

  it('[section:c12buble] the first 200 of the polling writes the record, and GET /v1/account fills the profile with a second write of the same record', async () => {
    let profileSeen: Record<string, unknown> | undefined;
    const client = fakeClient();
    (client as unknown as { getAccount: () => Promise<unknown> }).getAccount = async () => {
      // The record is already written when the profile is fetched: no email, no status yet.
      profileSeen = storedSession();
      return { id: 'acc-1', email: 'ada@example.com', status: 'active' as const };
    };
    const service = serviceOf(startProcess(), client);
    await login(service);

    expect(profileSeen?.token_id).toBe('tid-1');
    expect(profileSeen).not.toHaveProperty('account_email');
    expect(profileSeen).not.toHaveProperty('account_status');
    expect(storedSession()).toMatchObject({ token_id: 'tid-1', account_email: 'ada@example.com', account_status: 'active' });
    expect(service.getCurrentAccount()).toMatchObject({ connected: true, accountEmail: 'ada@example.com', accountStatus: 'active' });
  });

  it('[section:yuhlv2qw] a 401 of GET /v1/account deletes the record the login just wrote and drops the flow', async () => {
    const client = fakeClient();
    (client as unknown as { getAccount: () => Promise<unknown> }).getAccount = async () => {
      throw new RemoteUnauthorizedError();
    };
    const service = serviceOf(startProcess(), client);
    await service.startDeviceFlow();
    await expect(service.pollDeviceFlow()).rejects.toMatchObject({ code: 'REMOTE_UNAUTHORIZED' });
    expect(storedSession()).toBeUndefined();
    expect(service.getCurrentAccount()).toEqual({ connected: false });
  });

  it('[section:yuhlv2qw] a write keeps the fields of the entry it does not know', async () => {
    const p = startProcess();
    const onDisk = JSON.parse(registryText());
    onDisk.workspaces.find((w: { name: string }) => w.name === 'default').futureField = { x: 1 };
    fs.writeFileSync(registryFile(), JSON.stringify(onDisk, null, 2));

    await login(serviceOf(p, fakeClient()));

    const entry = JSON.parse(registryText()).workspaces.find((w: { name: string }) => w.name === 'default');
    expect(entry.futureField).toEqual({ x: 1 });
    expect(entry.remoteSession.token_id).toBe('tid-1');
  });
});

/**
 * 2.1.58 (M24 `ux690pt2`): the session remembers the address that issued its
 * token. Under another effective address the workspace is logged out: the
 * token is neither sent nor deleted, and returning to the issuer restores the
 * session. The remote is a stubbed `fetch` behind the REAL `RemoteHttpClient`,
 * so every outbound request the service makes is recorded with its headers.
 */
describe('RemoteAuthService — the session belongs to its issuer (M24 ux690pt2)', () => {
  const ISSUER = 'https://issuer.example';
  const OTHER = 'https://other.example';

  interface Sent {
    url: string;
    authorization: string | null;
    body: string;
  }
  let sent: Sent[];

  /** A remote answering the device flow; `/v1/account` echoes the Bearer it got. */
  function stubRemote(poll: 'authorized' | 'pending'): void {
    sent = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      sent.push({ url, authorization: headers.get('authorization'), body: typeof init?.body === 'string' ? init.body : '' });
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/v1/auth/device/code')) {
        return json(200, {
          device_code: 'dc-x',
          user_code: 'WXYZ-0001',
          verification_uri: `${url}/verify`,
          verification_uri_complete: `${url}/verify?code=WXYZ-0001`,
          expires_in: 900,
          interval: 5,
        });
      }
      if (url.endsWith('/v1/auth/device/token')) {
        return poll === 'pending'
          ? json(400, { error: 'authorization_pending' })
          : json(200, { access_token: 'tok-fresh', token_type: 'Bearer', token_id: 'tid-2', account_id: 'acc-2', issued_at: '2026-10-28T00:00:00Z' });
      }
      if (url.endsWith('/v1/account')) return json(200, { id: 'acc-2', email: 'grace@example.com', status: 'active' });
      return json(404, {});
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Logs in under ISSUER in one process; the record is in the workspace entry. */
  async function loginAtIssuer(): Promise<void> {
    await login(serviceOf(startProcess(), fakeClient(ISSUER)));
  }

  it('[section:ux690pt2] a login records the effective address it was issued under in issuer_url', async () => {
    await loginAtIssuer();
    expect(storedSession()?.issuer_url).toBe(ISSUER);
  });

  it('[ac:ac-sesja-wydana-pod-innym-adresem-zdalne] a session issued under another remote address sends its token in no outbound call: the workspace reads logged out, the device flow goes out without it, and the record is neither sent nor deleted', async () => {
    await loginAtIssuer();
    const stored = storedSession();
    expect(decrypt(stored!.access_token as string)).toBe(TOKEN);

    // The same workspace, now started on another effective address.
    stubRemote('pending');
    const elsewhere = serviceOf(startProcess(), new RemoteHttpClient(OTHER));
    expect(elsewhere.getCurrentAccount()).toEqual({ connected: false });
    await elsewhere.startDeviceFlow();
    expect((await elsewhere.pollDeviceFlow()).status).toBe('pending');

    // Every call went to the current address, and none carried the stored token.
    expect(sent.length).toBeGreaterThan(0);
    for (const call of sent) {
      expect(call.url.startsWith(OTHER)).toBe(true);
      expect(call.authorization).toBeNull();
      expect(call.url).not.toContain(TOKEN);
      expect(call.body).not.toContain(TOKEN);
    }

    // A logout there is not this session's logout: the record stays as it was.
    elsewhere.logout();
    expect(storedSession()).toEqual(stored);
  });

  it('[section:ux690pt2] a successful login under the other address sends only the fresh token — never the stored one — and then replaces the single record', async () => {
    await loginAtIssuer();
    stubRemote('authorized');
    const elsewhere = serviceOf(startProcess(), new RemoteHttpClient(OTHER));
    await elsewhere.startDeviceFlow();
    expect((await elsewhere.pollDeviceFlow()).status).toBe('authorized');

    const bearers = sent.map((c) => c.authorization).filter((a): a is string => a !== null);
    expect(bearers).toEqual(['Bearer tok-fresh']);
    for (const call of sent) expect(`${call.url} ${call.body}`).not.toContain(TOKEN);
    expect(storedSession()).toMatchObject({ issuer_url: OTHER, remote_account_id: 'acc-2' });
  });

  it('[section:ux690pt2] returning to the issuer restores the session', async () => {
    await loginAtIssuer();
    expect(serviceOf(startProcess(), fakeClient(OTHER)).getCurrentAccount()).toEqual({ connected: false });
    expect(serviceOf(startProcess(), fakeClient(ISSUER)).getCurrentAccount()).toMatchObject({
      connected: true,
      remoteAccountId: 'acc-1',
      accountEmail: 'ada@example.com',
    });
    expect(storedSession()).toBeDefined();
  });

  it('[section:ux690pt2] a differently-spelled same address is the same issuer: the login stores the normalised address, and the other spelling reads connected and logs out', async () => {
    await login(serviceOf(startProcess(), fakeClient('https://Issuer.EXAMPLE:443/')));
    expect(storedSession()?.issuer_url).toBe(ISSUER);

    const sameRemote = serviceOf(startProcess(), fakeClient('https://issuer.example'));
    expect(sameRemote.getCurrentAccount()).toMatchObject({ connected: true, remoteAccountId: 'acc-1' });
    sameRemote.logout();
    expect(storedSession()).toBeUndefined();
  });
});
