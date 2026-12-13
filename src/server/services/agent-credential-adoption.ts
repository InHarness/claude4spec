import type Database from 'better-sqlite3';
import { AgentCredentialService } from './agent-credential.js';
import { decrypt } from './agent-credential-crypto.js';
import type { AgentCredentialRecord, WorkspaceAgentCredentialStore } from './workspace-agent-credential.js';

/** What the adoption step did with the slot database's `agent_credential` row. */
export type AgentCredentialAdoption = 'none' | 'moved' | 'identical' | 'different';

/**
 * 2.1.158 (M05 `mq4qiekq`, migration D of the per-project hook): adopt the
 * project's own Anthropic API key — the transitional `agent_credential` row of
 * the slot database (`agcrdtbl`) — into the workspace entry. Runs in every
 * context build, the background one included (it writes only the registry
 * entry and the slot database), after migration A (the database move).
 *
 * - no table or no row → nothing;
 * - workspace entry without a key → the key moves into the entry, then the row
 *   is deleted;
 * - the entry already holds the identical key → the row is deleted;
 * - the entry holds a different key → the row stays and the workspace key is
 *   not overwritten (the user decides on the project's settings page).
 *
 * The «entry has no key» check runs inside the single entry write, on the
 * freshly read file (`adoptIfAbsent`). A crash between the entry write and the
 * row delete heals on the next build through the «identical» branch.
 */
export function adoptProjectAgentCredential(
  db: Database.Database,
  store: WorkspaceAgentCredentialStore,
): AgentCredentialAdoption {
  const rows = new AgentCredentialService(db);
  const row = rows.readRecord();
  if (!row) return 'none';
  const record: AgentCredentialRecord = {
    provider: 'anthropic',
    apiKeyCiphertext: row.apiKeyCiphertext,
    last4: row.last4,
    updatedAt: new Date().toISOString(),
  };
  // The ciphertexts carry random IVs, so «identical» compares the keys. A key
  // that cannot be decrypted is never taken for identical: the row stays.
  const sameKey = (existing: AgentCredentialRecord): boolean => {
    if (existing.apiKeyCiphertext === row.apiKeyCiphertext) return true;
    try {
      return decrypt(existing.apiKeyCiphertext) === decrypt(row.apiKeyCiphertext);
    } catch {
      return false;
    }
  };
  const outcome = store.adoptIfAbsent(record, sameKey);
  if (outcome !== 'different') rows.clear();
  return outcome;
}
