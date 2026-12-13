import { WorkspaceEntryGoneError, type WorkspaceRegistry } from '../workspace/registry.js';
import type { StoredWorkspaceRecord, WorkspaceRecord } from '../workspace/types.js';
import { encrypt, decrypt } from './agent-credential-crypto.js';
import { DomainError } from './tags.js';
import type { AgentCredentialResponse } from '../../shared/agent-credential.js';
import { AgentTurnError } from '../../shared/agent-turn.js';

/**
 * 2.1.158 (M05 `lvstwefd`, M31 `whxy8m3r`): the user's own Anthropic API key as
 * it lies in `agentCredential` of the workspace's registry entry
 * (`~/.claude4spec/workspaces.json`) — one record or none, both workspace kinds,
 * machine-local (never in `workspace.json`), one for every project of the
 * workspace.
 */
export interface AgentCredentialRecord {
  provider: 'anthropic';
  /** Ciphertext of the M05 secrets primitive (`agent-credential-crypto`), never the key itself. */
  apiKeyCiphertext: string;
  /** The key's last four characters — not a secret. */
  last4: string;
  /** ISO 8601 — the moment of the write. */
  updatedAt: string;
}

/** The read side every agent turn uses (`architectureConfig.custom_env` assembly). */
export interface AgentCredentialSource {
  getDecrypted(): { apiKey: string } | null | Promise<{ apiKey: string } | null>;
}

type WorkspaceKey = Pick<WorkspaceRecord, 'name' | 'home'>;

const PROVIDER = 'anthropic';

/**
 * The record of an entry's `agentCredential` (the stored entry, or the
 * workspace view at start); a value that is not a whole record is no key.
 */
export function agentCredentialOf(value: unknown): AgentCredentialRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.provider !== PROVIDER) return null;
  if (typeof v.apiKeyCiphertext !== 'string' || v.apiKeyCiphertext === '') return null;
  if (typeof v.last4 !== 'string' || typeof v.updatedAt !== 'string') return null;
  return { provider: PROVIDER, apiKeyCiphertext: v.apiKeyCiphertext, last4: v.last4, updatedAt: v.updatedAt };
}

/**
 * Validate a raw key as the settings route receives it. Throws
 * `DomainError('VALIDATION')` (→ 400, shown under the field) on an empty key or
 * a missing `sk-ant-` prefix; returns the trimmed key.
 */
export function validateAnthropicApiKey(rawKey: unknown): string {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) throw new DomainError('VALIDATION', 'API key is required');
  if (!key.startsWith('sk-ant-')) throw new DomainError('VALIDATION', 'API key should start with "sk-ant-"');
  return key;
}

/**
 * M05 `lvstwefd` / M31 `ssn335r8`: the key store of one workspace's registry
 * entry, modelled on `RemoteSessionStore`. One per process, shared by every
 * project context of the workspace, so a key set for one project is the key of
 * every project of that workspace, and a project opened through another
 * workspace reads that workspace's entry.
 *
 * Read: the process's view — the record of the workspace view this process
 * started with; this store's own writes update it at once, a write of another
 * process (or a manual edit of `workspaces.json`) is seen from this process's
 * next start.
 *
 * Write: set, replace and remove go through the M31 entry-write guarantee
 * (`WorkspaceRegistry.updateEntry`, `zovs1ohc`) on the freshly read file.
 *
 * The decrypted key is never cached: every `getDecrypted()` decrypts anew.
 */
export class WorkspaceAgentCredentialStore implements AgentCredentialSource {
  private view: AgentCredentialRecord | null;

  constructor(
    private readonly registry: WorkspaceRegistry,
    private readonly workspace: WorkspaceKey,
    initial: unknown,
  ) {
    this.view = agentCredentialOf(initial);
  }

  /** The record of the process's view, or null. */
  current(): AgentCredentialRecord | null {
    return this.view ? { ...this.view } : null;
  }

  /** `{ isSet, last4 }` — never the key. */
  getStatus(): AgentCredentialResponse {
    return this.view ? { isSet: true, last4: this.view.last4 } : { isSet: false, last4: null };
  }

  /** Validate, encrypt and write the key — the new record replaces any record as a whole. */
  set(rawKey: unknown): AgentCredentialResponse {
    const key = validateAnthropicApiKey(rawKey);
    const record: AgentCredentialRecord = {
      provider: PROVIDER,
      apiKeyCiphertext: encrypt(key),
      last4: key.slice(-4),
      updatedAt: new Date().toISOString(),
    };
    this.replace(record);
    return { isSet: true, last4: record.last4 };
  }

  /** Write an already-encrypted record (replace as a whole). */
  replace(record: AgentCredentialRecord): void {
    const stored = { ...record };
    this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
      entry.agentCredential = { ...stored };
    });
    this.view = stored;
  }

  /**
   * 2.1.158 (M05 `mq4qiekq`, migration D): write `record` only when the entry
   * has no key. The «no key» check runs inside the single entry write, on the
   * FRESHLY read `workspaces.json` — never on the process view — so two
   * projects adopting at once cannot overwrite each other. With a key already
   * there, `sameKey` tells whether it is the record's key; nothing is written.
   */
  adoptIfAbsent(
    record: AgentCredentialRecord,
    sameKey: (existing: AgentCredentialRecord) => boolean,
  ): 'moved' | 'identical' | 'different' {
    const stored = { ...record };
    const outcome = this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
      const existing = agentCredentialOf(entry.agentCredential);
      if (!existing) {
        entry.agentCredential = { ...stored };
        return 'moved' as const;
      }
      return sameKey(existing) ? ('identical' as const) : ('different' as const);
    });
    if (outcome === 'moved') this.view = stored;
    return outcome;
  }

  /** Remove the key → the next turn uses the server env or the local login. Idempotent. */
  clear(): AgentCredentialResponse {
    try {
      this.registry.updateEntry(this.workspace, (entry: StoredWorkspaceRecord) => {
        delete entry.agentCredential;
      });
    } catch (err) {
      if (!(err instanceof WorkspaceEntryGoneError)) throw err;
    }
    this.view = null;
    return { isSet: false, last4: null };
  }

  /**
   * Server-side only — read when `architectureConfig.custom_env` is assembled.
   * `null` without a key (the turn then authenticates with the server env or the
   * local login). A key that cannot be decrypted (deleted or corrupted keyring)
   * fails `AGENT_UNAVAILABLE` (503) — never a silent fall back to the local login.
   */
  getDecrypted(): { apiKey: string } | null {
    const record = this.view;
    if (!record) return null;
    try {
      return { apiKey: decrypt(record.apiKeyCiphertext) };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new AgentTurnError(
        'AGENT_UNAVAILABLE',
        `The workspace's Anthropic API key cannot be decrypted — the keyring (~/.claude4spec/secret.key) is missing or corrupted (${detail}). Re-enter the key in Workspace settings, or remove it to use the local Claude Code login.`,
      );
    }
  }
}
