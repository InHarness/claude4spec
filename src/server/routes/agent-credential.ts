import { Router } from 'express';
import type Database from 'better-sqlite3';
import type { AgentCredentialResponse } from '../../shared/agent-credential.js';
import { AgentCredentialService } from '../services/agent-credential.js';
import { DomainError } from '../services/tags.js';
import type { AgentCredentialRecord } from '../services/workspace-agent-credential.js';
import { errorHandler } from './errors.js';

/** The workspace key store the workspace routes manage (`WorkspaceAgentCredentialStore`). */
export interface AgentCredentialManagedStore {
  getStatus(): AgentCredentialResponse;
  set(rawKey: string): AgentCredentialResponse;
  clear(): AgentCredentialResponse;
}

/** The workspace store as the adopt route writes it: an already-encrypted record, replaced as a whole. */
export interface AgentCredentialAdoptingStore {
  getStatus(): AgentCredentialResponse;
  replace(record: AgentCredentialRecord): void;
}

/**
 * 2.1.158 (M05 `vazt6j8g`, `agcrdinj`): `/api/workspace/agent-credentials` — the
 * workspace's own Anthropic API key, one for every project of the workspace.
 * Mounted once per process, outside the project prefix (the subject is the
 * workspace's key, not a project). Write-only API: GET/PUT/DELETE return only
 * `{ isSet, last4 }`, never the raw key. No toggle: a stored key always wins
 * over the server env and the local login; removing it restores them.
 */
export function workspaceAgentCredentialRouter(credentials: AgentCredentialManagedStore): Router {
  const router = Router();

  // GET /api/workspace/agent-credentials — the key state, from the process's view.
  router.get('/', (_req, res, next) => {
    try {
      res.json(credentials.getStatus());
    } catch (err) {
      next(err);
    }
  });

  // PUT /api/workspace/agent-credentials — set/replace the key. `set` throws
  // DomainError('VALIDATION') (→ 400, shown under the field) on an empty key or
  // a missing `sk-ant-` prefix.
  router.put('/', (req, res, next) => {
    try {
      const rawKey = typeof req.body?.anthropicApiKey === 'string' ? req.body.anthropicApiKey : '';
      res.json(credentials.set(rawKey));
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/workspace/agent-credentials — back to the server env / local login. Idempotent.
  router.delete('/', (_req, res, next) => {
    try {
      res.json(credentials.clear());
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}

/**
 * 2.1.158 (M05 `vazt6j8g`, `mq4qiekq`, `agcrdtbl`): `/api/agent-credentials`
 * under the project prefix — the key the adoption step did not move into the
 * workspace entry because the workspace already holds a different one. It lies
 * in the slot database's transitional `agent_credential` table; a fresh slot
 * database has no table, which reads as no key.
 *
 * - GET → `{ isSet, last4 }` of the row (never the key);
 * - DELETE → the row is discarded, the workspace key untouched; idempotent;
 * - POST /adopt → the row's key becomes the workspace key (replacing it under
 *   the entry-write guarantee), then the row is deleted; no row → 404.
 */
export function projectAgentCredentialRouter(deps: {
  db: Database.Database;
  workspace: AgentCredentialAdoptingStore;
}): Router {
  const router = Router();
  const rows = () => new AgentCredentialService(deps.db);

  // GET /api/agent-credentials — the project key state.
  router.get('/', (_req, res, next) => {
    try {
      res.json(rows().getStatus());
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/agent-credentials — discard the project key. Idempotent, also without a table.
  router.delete('/', (_req, res, next) => {
    try {
      res.json(rows().clear());
    } catch (err) {
      next(err);
    }
  });

  // POST /api/agent-credentials/adopt — use the project key as the workspace key.
  router.post('/adopt', (_req, res, next) => {
    try {
      const store = rows();
      const row = store.readRecord();
      if (!row) {
        throw new DomainError('NOT_FOUND', 'This project has no API key of its own to use as the workspace key.');
      }
      // The ciphertext moves as stored: same primitive and keyring as the workspace record.
      deps.workspace.replace({
        provider: 'anthropic',
        apiKeyCiphertext: row.apiKeyCiphertext,
        last4: row.last4,
        updatedAt: new Date().toISOString(),
      });
      store.clear();
      res.json(deps.workspace.getStatus());
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
