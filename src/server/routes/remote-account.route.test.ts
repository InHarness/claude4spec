import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { RemoteAuthService } from '../services/remote-auth.js';
import { RemoteSessionStore, type RemoteSessionRecord } from '../services/remote-session-store.js';
import { RemoteUnauthorizedError, type RemoteHttpClient } from '../services/remote-http-client.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { remoteAccountRouter } from './remote-account.js';

/**
 * M24 — `POST /api/workspace/remote-account/logout`, the request the settings page's User
 * card sends after its ConfirmModal (the UI half is pinned in
 * `src/client/components/account/UserCardElement.render.test.ts`). 2.1.142
 * (`yuhlv2qw`): the session is the `remoteSession` record of the workspace's
 * entry in a real `workspaces.json` (a throwaway `C4S_HOME`); logout never
 * calls the remote. A session counts only under the address that issued it,
 * so every fake client here stands on `ISSUER` and the seeded record records it.
 */
const ISSUER = 'https://remote.example';

const SEEDED: RemoteSessionRecord = {
  access_token: 'tok-1',
  issuer_url: ISSUER,
  token_id: 'tid-1',
  issued_at: '2026-10-01T00:00:00Z',
  remote_account_id: 'acc-1',
  account_email: 'ada@example.com',
  account_status: 'active',
  connected_at: '2026-10-01T00:00:05.000Z',
};

let dir: string;
let registryDir: string;
let savedHome: string | undefined;
let registry: WorkspaceRegistry;
let ws: WorkspaceRecord;

const storedSession = () =>
  (
    JSON.parse(fs.readFileSync(path.join(registryDir, 'workspaces.json'), 'utf8')).workspaces as Array<{
      name: string;
      remoteSession?: Record<string, unknown>;
    }>
  ).find((w) => w.name === ws.name)?.remoteSession;

/** The process's service: a store on the workspace view as it is now (as at a start). */
const serviceWith = (client: RemoteHttpClient) => {
  const view = registry.getWorkspace(ws.name)!;
  return new RemoteAuthService(new RemoteSessionStore(registry, view, view.remoteSession), client);
};

const app = (service = serviceWith({ base: ISSUER } as unknown as RemoteHttpClient)) =>
  express().use(express.json()).use('/api/workspace/remote-account', remoteAccountRouter(service));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-account-'));
  registryDir = path.join(dir, 'registry');
  savedHome = process.env.C4S_HOME;
  process.env.C4S_HOME = registryDir;
  registry = new WorkspaceRegistry(registryDir);
  ws = registry.selectOrCreate({ name: 'default' });
  registry.updateEntry(ws, (entry) => {
    entry.remoteSession = { ...SEEDED };
  });
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.C4S_HOME;
  else process.env.C4S_HOME = savedHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('POST /api/workspace/remote-account/logout (M24)', () => {
  it('[ac:ac-logout-w-m26-sekcja-user-z-confirmmodal] logout deletes the session record and GET /api/workspace/remote-account then reports connected: false', async () => {
    const server = app();
    const before = await request(server).get('/api/workspace/remote-account');
    expect(before.body.connected).toBe(true);
    expect(before.body.accountEmail).toBe('ada@example.com');
    expect(before.body).not.toHaveProperty('access_token');

    const res = await request(server).post('/api/workspace/remote-account/logout');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: false });
    expect(storedSession()).toBeUndefined();

    const after = await request(server).get('/api/workspace/remote-account');
    expect(after.body).toEqual({ connected: false });
  });
});

describe('POST /api/workspace/remote-account/logout — the session record (M24)', () => {
  it('[ac:ac-logout-kasuje-wiersz-remote-session-zer] logout removes the session record from the workspace entry, also when repeated', async () => {
    expect(storedSession()).toBeDefined();
    const server = app();

    await request(server).post('/api/workspace/remote-account/logout').expect(200);
    expect(storedSession()).toBeUndefined();

    // Idempotent: a second logout with no record is no change.
    await request(server).post('/api/workspace/remote-account/logout').expect(200);
    expect(storedSession()).toBeUndefined();
  });
});

describe('HTTP 401 from an owner-only remote endpoint (M24)', () => {
  it('[ac:ac-po-http-401-z-owner-only-endpointu-zdaln] a 401 from GET /v1/account removes the session record of the workspace entry and requires a new device flow', async () => {
    expect(storedSession()).toBeDefined();
    const client = {
      base: ISSUER,
      startDeviceFlow: async () => ({
        device_code: 'dc-401',
        user_code: 'QRST-0401',
        verification_uri: 'https://remote.example/device',
        verification_uri_complete: 'https://remote.example/device?code=QRST-0401',
        expires_in: 900,
        interval: 5,
      }),
      pollDeviceToken: async () => ({
        ok: true as const,
        token: { access_token: 'tok-revoked', token_type: 'Bearer' as const, token_id: 'tid-9', account_id: 'acc-9', issued_at: '2026-10-27T00:00:00Z' },
      }),
      getAccount: async () => {
        throw new RemoteUnauthorizedError();
      },
    } as unknown as RemoteHttpClient;
    const authApp = app(serviceWith(client));

    await request(authApp).post('/api/workspace/remote-account/login/start').expect(200);
    const poll = await request(authApp).post('/api/workspace/remote-account/login/poll');
    expect(poll.status).toBe(401);
    expect(poll.body.error.code).toBe('REMOTE_UNAUTHORIZED');

    // The local session is gone …
    expect(storedSession()).toBeUndefined();
    expect((await request(authApp).get('/api/workspace/remote-account')).body).toEqual({ connected: false });
    // … and the old flow is dropped: polling again needs a new login/start.
    const again = await request(authApp).post('/api/workspace/remote-account/login/poll');
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('NO_ACTIVE_FLOW');
  });
});

describe('POST /api/workspace/remote-account/login/start and /login/poll (M24)', () => {
  const startClient = (deviceCode: string) =>
    ({
      base: ISSUER,
      startDeviceFlow: async () => ({
        device_code: deviceCode,
        user_code: 'WDJB-MJHT',
        verification_uri: 'https://remote.example/device',
        verification_uri_complete: 'https://remote.example/device?user_code=WDJB-MJHT',
        expires_in: 600,
        interval: 5,
      }),
      pollDeviceToken: async (code: string) =>
        code === deviceCode ? { ok: false as const, error: 'authorization_pending' as const } : { ok: false as const, error: 'invalid_grant' as const },
    }) as unknown as RemoteHttpClient;

  it('[ac:ac-post-api-remote-account-login-start-zwr] [entity:post-api-remote-account-login-start] [entity:device-login-start-response] login/start answers user_code, verification_uri(_complete), interval and expires_in — and never the device_code, which stays server-side', async () => {
    const server = app(serviceWith(startClient('dc-secret-1')));
    const res = await request(server).post('/api/workspace/remote-account/login/start');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user_code: 'WDJB-MJHT',
      verification_uri: 'https://remote.example/device',
      verification_uri_complete: 'https://remote.example/device?user_code=WDJB-MJHT',
      interval: 5,
      expires_in: 600,
    });
    expect(JSON.stringify(res.body)).not.toContain('dc-secret-1');
    expect(res.body).not.toHaveProperty('device_code');

    // The backend polls with the device_code it kept (the stub answers pending only for it).
    const poll = await request(server).post('/api/workspace/remote-account/login/poll');
    expect(poll.status).toBe(200);
    expect(poll.body).toEqual({ status: 'pending' });
  });

  it('[entity:post-api-remote-account-login-poll] [entity:device-login-poll-response] login/poll before login/start answers 400 NO_ACTIVE_FLOW', async () => {
    const res = await request(app(serviceWith(startClient('dc-2')))).post('/api/workspace/remote-account/login/poll');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NO_ACTIVE_FLOW');
  });
});

describe('GET /api/workspace/remote-account (M24)', () => {
  const FIELDS = ['connected', 'remoteAccountId', 'accountEmail', 'accountStatus', 'connectedAt'];

  it('[entity:get-api-remote-account] GET /api/workspace/remote-account answers 200 with the RemoteAccountResponse of the session record, never the token, and { connected: false } once there is none', async () => {
    const res = await request(app()).get('/api/workspace/remote-account');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      connected: true,
      remoteAccountId: 'acc-1',
      accountEmail: 'ada@example.com',
      accountStatus: 'active',
      connectedAt: SEEDED.connected_at,
    });
    expect(JSON.stringify(res.body)).not.toContain('tok-1');

    registry.updateEntry(ws, (entry) => {
      delete entry.remoteSession;
    });
    const empty = await request(app()).get('/api/workspace/remote-account');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ connected: false });
  });

  it('[entity:remote-account-response] the payload carries exactly connected, remoteAccountId, accountEmail, accountStatus and connectedAt with their types — no token, no push/publish linkage', async () => {
    const res = await request(app()).get('/api/workspace/remote-account');
    const body = res.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([...FIELDS].sort());
    expect(typeof body.connected).toBe('boolean');
    expect(typeof body.remoteAccountId).toBe('string');
    expect(typeof body.accountEmail).toBe('string');
    expect(['active', 'deactivated']).toContain(body.accountStatus);
    expect(typeof body.connectedAt).toBe('string');
    for (const k of ['access_token', 'accessToken', 'token_id', 'remoteProjectId', 'canPush', 'canPublish']) {
      expect(body, k).not.toHaveProperty(k);
    }
  });

  it('[ac:ac-konto-z-account-status-deactivated-po] a login whose account is deactivated still saves the session record, and GET /api/workspace/remote-account reports it connected with accountStatus deactivated', async () => {
    registry.updateEntry(ws, (entry) => {
      delete entry.remoteSession;
    });
    const client = {
      base: ISSUER,
      startDeviceFlow: async () => ({
        device_code: 'dc-1',
        user_code: 'WXYZ-1234',
        verification_uri: 'https://remote.example/device',
        verification_uri_complete: 'https://remote.example/device?code=WXYZ-1234',
        expires_in: 900,
        interval: 5,
      }),
      pollDeviceToken: async () => ({
        ok: true as const,
        token: { access_token: 'tok-2', token_type: 'Bearer' as const, token_id: 'tid-2', account_id: 'acc-2', issued_at: '2026-10-27T00:00:00Z' },
      }),
      getAccount: async () => ({ id: 'acc-2', email: 'grace@example.com', status: 'deactivated' as const }),
    } as unknown as RemoteHttpClient;
    const loginApp = app(serviceWith(client));

    await request(loginApp).post('/api/workspace/remote-account/login/start').expect(200);
    const poll = await request(loginApp).post('/api/workspace/remote-account/login/poll');
    expect(poll.status).toBe(200);
    expect(poll.body.status).toBe('authorized');

    // The session is saved although the account is deactivated.
    expect(storedSession()).toMatchObject({ remote_account_id: 'acc-2', account_status: 'deactivated' });

    const res = await request(loginApp).get('/api/workspace/remote-account');
    expect(res.body).toMatchObject({ connected: true, accountEmail: 'grace@example.com', accountStatus: 'deactivated' });
  });
});
