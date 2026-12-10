import { DomainError } from './tags.js';
import { encrypt } from './agent-credential-crypto.js';
import {
  RemoteHttpClient,
  RemoteUnauthorizedError,
  remoteAddressIdentity,
  type AccountProfileResponse,
  type DeviceTokenError,
  type DeviceTokenResponse,
} from './remote-http-client.js';
import type { RemoteSessionRecord, RemoteSessionStore } from './remote-session-store.js';
import type {
  DeviceLoginPollResponse,
  DeviceLoginStartResponse,
  DeviceLoginStatus,
  RemoteAccountResponse,
} from '../../shared/remote-account.js';

/**
 * In-memory device-flow state — single flow per c4s process. Lives only in
 * memory: the `device_code` is a secret the browser must never see, and a flow
 * is meaningless across restarts. Re-entry (login/start during an active flow)
 * overwrites this — the user may have closed and reopened the slot.
 */
interface FlowState {
  deviceCode: string;
  interval: number;
  expiresAt: number; // epoch ms — informational; the remote is the authority on expiry
}

/**
 * M24 — authenticates c4s against the remote API via OAuth Device Authorization
 * Grant. Login is a human action (no MCP tool): the agent never logs in or
 * touches the device flow. The token is an operational secret and never
 * returned to the UI.
 *
 * 2.1.142 (`o65ffoym`, `yuhlv2qw`): one instance per PROCESS — a process
 * serves one workspace, and the account is one for all its projects. The
 * session is the `remoteSession` record of the workspace's registry entry
 * and its routes stand under `/api/workspace/remote-account` (`vzzlu2qz`),
 * kept through `RemoteSessionStore` (one-record writes under the M31
 * entry-write guarantee; reads from the process's view). No project database
 * is a source of the session.
 *
 * The token is stored encrypted at-rest with the M05 secrets primitive — the
 * same AES-256-GCM and keyring file as the agent's own API key; it never lies
 * in `workspaces.json` as plain text. ASSUMPTION:dev-0010 — no call reads the
 * stored token today (the only owner-only call, the post-login
 * `GET /v1/account`, uses the fresh token), so there is no decrypt path here yet.
 *
 * `ux690pt2`: the session remembers its issuer. A login records the client's
 * effective address (its identity form) in `issuer_url`, and every read and
 * delete of the session — the identity, the logout, the wipe on a 401 — is
 * scoped to that issuer: under another effective address the workspace is
 * logged out, and the record is neither sent nor deleted, so returning to the
 * issuer restores the session.
 * ASSUMPTION:dev-0801 — logout and the 401 wipe delete only the session of the
 * current effective address; a login elsewhere replaces the single record.
 */
export class RemoteAuthService {
  private flow: FlowState | null = null;
  /**
   * The current effective address in its identity form (`remoteAddressIdentity`,
   * computed once) — the value a login stores in `issuer_url` and every
   * read/delete compares against, so two spellings of the same remote are the
   * same issuer. Requests still go to `client.base` as configured.
   */
  private readonly issuer: string;

  constructor(
    private store: RemoteSessionStore,
    private client: RemoteHttpClient,
  ) {
    this.issuer = remoteAddressIdentity(client.base);
  }

  /** POST /api/workspace/remote-account/login/start. */
  async startDeviceFlow(): Promise<DeviceLoginStartResponse> {
    const r = await this.client.startDeviceFlow();
    this.flow = {
      deviceCode: r.device_code,
      interval: r.interval,
      expiresAt: Date.now() + r.expires_in * 1000,
    };
    // device_code is intentionally NOT returned — the backend supplies it when polling.
    return {
      user_code: r.user_code,
      verification_uri: r.verification_uri,
      verification_uri_complete: r.verification_uri_complete,
      interval: r.interval,
      expires_in: r.expires_in,
    };
  }

  /** POST /api/workspace/remote-account/login/poll. */
  async pollDeviceFlow(): Promise<DeviceLoginPollResponse> {
    if (!this.flow) {
      throw new DomainError('NO_ACTIVE_FLOW', 'no active device flow; call login/start first');
    }
    const result = await this.client.pollDeviceToken(this.flow.deviceCode);
    if (result.ok) {
      const account = await this.persistSession(result.token);
      this.flow = null;
      return { status: 'authorized', account };
    }
    const status = mapPollStatus(result.error);
    if (status === 'slow_down') {
      this.flow.interval += 5; // RFC 8628: back off by a fixed step
      return { status, interval: this.flow.interval };
    }
    if (status !== 'pending') {
      this.flow = null; // terminal — drop the flow
      return { status, message: result.description };
    }
    return { status }; // pending — keep polling
  }

  /** GET /api/workspace/remote-account. Never exposes access_token. */
  getCurrentAccount(): RemoteAccountResponse {
    const session = this.readSession();
    return session ? toRemoteAccount(session) : { connected: false };
  }

  /**
   * POST /api/workspace/remote-account/logout. Idempotent; also aborts an in-flight device
   * flow. Deletes only the session of the current effective address — a session
   * issued elsewhere is not the login here and stays for its issuer.
   */
  logout(): RemoteAccountResponse {
    this.flow = null;
    this.deleteSession();
    return { connected: false };
  }

  // --- internals ----------------------------------------------------------

  /** The session issued under the current effective address, or null (logged out here). */
  private readSession(): RemoteSessionRecord | null {
    const session = this.store.current();
    return session && session.issuer_url === this.issuer ? session : null;
  }

  /** Deletes the session of the current effective address; one issued elsewhere is kept. */
  private deleteSession(): void {
    const session = this.readSession();
    if (session) this.store.remove(session.token_id);
  }

  /**
   * M24 `c12buble` step 4: the first `200` of the polling writes the session
   * record in one write — it replaces whatever session there is (also one
   * issued under another address) and records this token's issuer. Then
   * `GET /v1/account` fills `account_email` and `account_status` with a second
   * write of the same record. A 401 there means the fresh token was already
   * rejected: its record is deleted (M24 `yuhlv2qw`) and the flow dropped, so
   * the user must start a new device flow.
   */
  private async persistSession(token: DeviceTokenResponse): Promise<RemoteAccountResponse> {
    this.store.replace({
      access_token: encrypt(token.access_token),
      issuer_url: this.issuer,
      token_id: token.token_id,
      issued_at: token.issued_at,
      remote_account_id: token.account_id,
      connected_at: new Date().toISOString(),
    });
    let profile: AccountProfileResponse;
    try {
      profile = await this.client.getAccount(token.access_token);
    } catch (err) {
      if (err instanceof RemoteUnauthorizedError) {
        this.store.remove(token.token_id);
        this.flow = null;
        throw new DomainError('REMOTE_UNAUTHORIZED', 'remote session expired; log in again');
      }
      throw err;
    }
    this.store.completeProfile(token.token_id, { account_email: profile.email, account_status: profile.status });
    return this.getCurrentAccount();
  }
}

/** Maps the remote device-token enum onto M24's own poll-status enum. */
function mapPollStatus(error: DeviceTokenError): DeviceLoginStatus {
  switch (error) {
    case 'authorization_pending':
      return 'pending';
    case 'slow_down':
      return 'slow_down';
    case 'expired_token':
      return 'expired';
    case 'access_denied':
      return 'denied';
    case 'invalid_grant':
      return 'invalid';
  }
}

function toRemoteAccount(session: RemoteSessionRecord): RemoteAccountResponse {
  return {
    connected: true,
    remoteAccountId: session.remote_account_id,
    ...(session.account_email !== undefined ? { accountEmail: session.account_email } : {}),
    ...(session.account_status !== undefined ? { accountStatus: session.account_status === 'deactivated' ? ('deactivated' as const) : ('active' as const) } : {}),
    connectedAt: session.connected_at,
  };
}
