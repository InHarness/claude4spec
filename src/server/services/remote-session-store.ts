import { WorkspaceEntryGoneError, type WorkspaceRegistry } from '../workspace/registry.js';
import type { StoredWorkspaceRecord, WorkspaceRecord } from '../workspace/types.js';

/**
 * M24 `yuhlv2qw`: the remote-account session as it lies in `remoteSession` of
 * the workspace's registry entry (`~/.claude4spec/workspaces.json`, M31
 * `whxy8m3r`) — one record or none, one for every project of the workspace.
 * It carries no id of a remote or local project.
 */
export interface RemoteSessionRecord {
  /** Ciphertext of the M05 secrets primitive (`agent-credential-crypto`), never the token itself. */
  access_token: string;
  /** The effective remote address the token was issued under, in its identity form (`remoteAddressIdentity`). */
  issuer_url: string;
  token_id: string;
  issued_at: string;
  remote_account_id: string;
  /**
   * M24 `c12buble` step 4: the profile — absent between the login's write and
   * the profile's write (`GET /v1/account`), which fills it on the same record.
   */
  account_email?: string;
  account_status?: string;
  /** ISO 8601 — the local moment of the login. */
  connected_at: string;
}

type WorkspaceKey = Pick<WorkspaceRecord, 'name' | 'home'>;

type RequiredField = Exclude<keyof RemoteSessionRecord, ProfileField>;
type ProfileField = 'account_email' | 'account_status';

const FIELDS: ReadonlyArray<RequiredField> = ['access_token', 'issuer_url', 'token_id', 'issued_at', 'remote_account_id', 'connected_at'];
const PROFILE_FIELDS: ReadonlyArray<ProfileField> = ['account_email', 'account_status'];

/**
 * The session record of an entry's `remoteSession` (the stored entry, or the
 * workspace view at start); a value that is not a whole record is no session.
 */
export function remoteSessionOf(value: unknown): RemoteSessionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!FIELDS.every((f) => typeof v[f] === 'string')) return null;
  if (!PROFILE_FIELDS.every((f) => v[f] === undefined || typeof v[f] === 'string')) return null;
  const record = {} as RemoteSessionRecord;
  for (const f of FIELDS) record[f] = v[f] as string;
  for (const f of PROFILE_FIELDS) if (typeof v[f] === 'string') record[f] = v[f] as string;
  return record;
}

/**
 * M24 `yuhlv2qw` / M31 `ssn335r8`: the session store of one workspace's
 * registry entry.
 *
 * Read: the process's view — the record of the workspace view this process
 * started with; this store's own writes update it at once, a write of another
 * process on the same workspace is seen from this process's next start.
 *
 * Write: every write (login, the profile's completion, logout, the wipe after HTTP 401) is an operation
 * on ONE record on the freshly read file, with the M31 entry-write guarantee
 * (`WorkspaceRegistry.updateEntry`, `zovs1ohc`). A write never copies the
 * record from the view into the file, so a stale view neither resurrects nor
 * deletes another process's session: a removal deletes only the record with
 * the token id it was given.
 */
export class RemoteSessionStore {
  private view: RemoteSessionRecord | null;

  constructor(
    private readonly registry: WorkspaceRegistry,
    private readonly workspace: WorkspaceKey,
    initial: unknown,
  ) {
    this.view = remoteSessionOf(initial);
  }

  /** The session of the process's view, or null. */
  current(): RemoteSessionRecord | null {
    return this.view ? { ...this.view } : null;
  }

  /** A login: the new record replaces whatever session the entry holds, as a whole. */
  replace(record: RemoteSessionRecord): void {
    const stored = { ...record };
    this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
      entry.remoteSession = { ...stored };
    });
    this.view = stored;
  }

  /**
   * M24 `c12buble` step 4: the profile's write — fills `account_email` and
   * `account_status` of the record whose token id is `tokenId`, on the freshly
   * read file. Another record (a later login) or no record is no change.
   */
  completeProfile(tokenId: string, profile: { account_email: string; account_status: string }): void {
    try {
      this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
        const session = remoteSessionOf(entry.remoteSession);
        if (session?.token_id === tokenId) entry.remoteSession = { ...session, ...profile };
      });
    } catch (err) {
      if (!(err instanceof WorkspaceEntryGoneError)) throw err;
    }
    if (this.view?.token_id === tokenId) this.view = { ...this.view, ...profile };
  }

  /**
   * Delete the session whose token id is `tokenId` (logout, HTTP 401).
   * Idempotent: no record, another record, or a gone entry is no change in the file.
   */
  remove(tokenId: string): void {
    try {
      this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
        if (remoteSessionOf(entry.remoteSession)?.token_id === tokenId) delete entry.remoteSession;
      });
    } catch (err) {
      if (!(err instanceof WorkspaceEntryGoneError)) throw err;
    }
    if (this.view?.token_id === tokenId) this.view = null;
  }
}
