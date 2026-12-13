import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import express from 'express';
import type Database from 'better-sqlite3';
import { createTestDb } from '../../helpers/test-db.js';
import { AgentCredentialService } from '../../../src/server/services/agent-credential.js';
import {
  projectAgentCredentialRouter,
  workspaceAgentCredentialRouter,
} from '../../../src/server/routes/agent-credential.js';
import { decrypt, encrypt } from '../../../src/server/services/agent-credential-crypto.js';
import { WorkspaceAgentCredentialStore } from '../../../src/server/services/workspace-agent-credential.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import type { WorkspaceRecord } from '../../../src/server/workspace/types.js';

// Keyring (`secret.key`) lives under `workspaceBaseDir()` = `C4S_HOME` — point it at a
// throwaway temp dir so tests never touch the real `~/.claude4spec/`.
let tmpHome: string;
const prevHome = process.env.C4S_HOME;

beforeAll(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cred-'));
  process.env.C4S_HOME = tmpHome;
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.C4S_HOME;
  else process.env.C4S_HOME = prevHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

const VALID_KEY = 'sk-ant-test-0123456789abcd';

const MIGRATIONS_DIR = path.join(import.meta.dirname, '../../../src/server/db/migrations');

/**
 * 2.1.158 (M05 agcrdtbl): a fresh slot database never gets `agent_credential` —
 * `createTestDb()` records `039_agent_credential` without running it. These tests
 * model a pre-2.1.158 slot database, the only place the table still exists, so
 * they create the legacy table from the historical migration explicitly.
 */
function createLegacySlotDb(): Database.Database {
  const db = createTestDb();
  db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '039_agent_credential.sql'), 'utf-8'));
  return db;
}

// --- AgentCredentialService (M05) ------------------------------------------

describe('AgentCredentialService', () => {
  let db: Database.Database;
  let svc: AgentCredentialService;

  beforeEach(() => {
    db = createLegacySlotDb();
    svc = new AgentCredentialService(db);
  });
  afterEach(() => db.close());

  it('reports not-set on an empty store', () => {
    expect(svc.getStatus()).toEqual({ isSet: false, last4: null });
    expect(svc.getDecrypted()).toBeNull();
  });

  it('encrypts at-rest (no plaintext in the row) and round-trips on decrypt', () => {
    svc.set(VALID_KEY);
    const row = db.prepare('SELECT * FROM agent_credential').get() as {
      api_key_ciphertext: string;
      key_last4: string;
    };
    expect(row.api_key_ciphertext).not.toContain(VALID_KEY);
    expect(row.key_last4).toBe('abcd');
    expect(svc.getStatus()).toEqual({ isSet: true, last4: 'abcd' });
    expect(svc.getDecrypted()).toEqual({ apiKey: VALID_KEY });
  });

  it('upserts (single row) on replace', () => {
    svc.set(VALID_KEY);
    svc.set('sk-ant-second-key-wxyz');
    expect((db.prepare('SELECT COUNT(*) AS n FROM agent_credential').get() as { n: number }).n).toBe(1);
    expect(svc.getDecrypted()).toEqual({ apiKey: 'sk-ant-second-key-wxyz' });
  });

  it('a corrupted ciphertext fails AGENT_UNAVAILABLE, not a bare Error (0.2.87)', () => {
    svc.set(VALID_KEY);
    db.prepare(`UPDATE agent_credential SET api_key_ciphertext = 'garbage'`).run();
    expect(() => svc.getDecrypted()).toThrow(expect.objectContaining({ code: 'AGENT_UNAVAILABLE' }));
  });

  it('rejects empty and bad-prefix keys with VALIDATION', () => {
    expect(() => svc.set('')).toThrow(/required/i);
    expect(() => svc.set('not-a-key')).toThrow(/sk-ant-/);
  });

  it('clear() is idempotent and returns to not-set', () => {
    svc.set(VALID_KEY);
    expect(svc.clear()).toEqual({ isSet: false, last4: null });
    expect(svc.clear()).toEqual({ isSet: false, last4: null });
    expect(svc.getStatus().isSet).toBe(false);
  });
});

describe('AgentCredentialService on a fresh slot database (no agent_credential table)', () => {
  let db: Database.Database;
  let svc: AgentCredentialService;

  beforeEach(() => {
    db = createTestDb();
    svc = new AgentCredentialService(db);
  });
  afterEach(() => db.close());

  it('reads as not-set and clears idempotently without creating the table', () => {
    expect(svc.getStatus()).toEqual({ isSet: false, last4: null });
    expect(svc.getDecrypted()).toBeNull();
    expect(svc.clear()).toEqual({ isSet: false, last4: null });
    expect(svc.clear()).toEqual({ isSet: false, last4: null });
    expect(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_credential'").get(),
    ).toBeUndefined();
  });

  it('set() refuses with a DomainError and does not create the table', () => {
    expect(() => svc.set(VALID_KEY)).toThrow(expect.objectContaining({ name: 'DomainError', code: 'AGENT_UNAVAILABLE' }));
    expect(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_credential'").get(),
    ).toBeUndefined();
  });
});

// --- shared: a workspace entry in a throwaway registry -----------------------

const OTHER_KEY = 'sk-ant-other-key-0000wxyz';
const WS_BASE = '/api/workspace/agent-credentials';
const PROJECT_BASE = '/api/projects/p1/agent-credentials';

function startWorkspace(): { registry: WorkspaceRegistry; ws: WorkspaceRecord; store: WorkspaceAgentCredentialStore } {
  const registry = new WorkspaceRegistry(fs.mkdtempSync(path.join(tmpHome, 'registry-')));
  const ws = registry.selectOrCreate({ name: 'default' });
  return { registry, ws, store: new WorkspaceAgentCredentialStore(registry, ws, ws.agentCredential) };
}

function storedRecord(registry: WorkspaceRegistry, ws: WorkspaceRecord): { apiKeyCiphertext?: string; last4?: string } | undefined {
  return registry.readStoredEntry(ws)?.agentCredential as { apiKeyCiphertext?: string; last4?: string } | undefined;
}

// --- routes /api/workspace/agent-credentials (M05 vazt6j8g) ----------------

describe('GET/PUT/DELETE /api/workspace/agent-credentials — the workspace key, outside the project prefix', () => {
  let app: express.Express;
  let w: ReturnType<typeof startWorkspace>;

  beforeEach(() => {
    w = startWorkspace();
    app = express();
    app.use(express.json());
    app.use(WS_BASE, workspaceAgentCredentialRouter(w.store));
  });

  it('GET returns not-set without a key', async () => {
    const res = await request(app).get(WS_BASE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ isSet: false, last4: null });
  });

  it('[ac:ac-put-api-agent-credentials-z-pustym-lub] PUT with an empty or non sk-ant- key → 400 VALIDATION, nothing stored', async () => {
    for (const anthropicApiKey of ['', '   ', 'nope']) {
      const res = await request(app).put(WS_BASE).send({ anthropicApiKey });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    const missing = await request(app).put(WS_BASE).send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION');
    expect(storedRecord(w.registry, w.ws)).toBeUndefined();
  });

  it('[ac:ac-get-api-agent-credentials-nigdy-nie-zwr] PUT a valid key → 200 { isSet, last4 }; GET never returns the raw key', async () => {
    const res = await request(app).put(WS_BASE).send({ anthropicApiKey: VALID_KEY });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ isSet: true, last4: 'abcd' });
    expect(JSON.stringify(res.body)).not.toContain(VALID_KEY);

    const get = await request(app).get(WS_BASE);
    expect(get.status).toBe(200);
    expect(get.body).toEqual({ isSet: true, last4: 'abcd' });
    expect(Object.keys(get.body).sort()).toEqual(['isSet', 'last4']);
    expect(JSON.stringify(get.body)).not.toContain(VALID_KEY);
  });

  it('[ac:ac-ustawienie-wlasnego-klucza-anthropic-api] PUT writes the agentCredential record of the workspace entry, which the turn source decrypts', async () => {
    await request(app).put(WS_BASE).send({ anthropicApiKey: VALID_KEY }).expect(200);
    const stored = storedRecord(w.registry, w.ws);
    expect(stored?.last4).toBe('abcd');
    expect(stored?.apiKeyCiphertext).not.toContain(VALID_KEY);
    expect(decrypt(stored!.apiKeyCiphertext!)).toBe(VALID_KEY);
    expect(w.store.getDecrypted()).toEqual({ apiKey: VALID_KEY });
  });

  it('[ac:ac-wyczyszczenie-klucza-delete-api-agent] DELETE → idempotent 200 not-set; the turn source has no key', async () => {
    await request(app).put(WS_BASE).send({ anthropicApiKey: VALID_KEY }).expect(200);
    const first = await request(app).delete(WS_BASE);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ isSet: false, last4: null });
    const second = await request(app).delete(WS_BASE);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ isSet: false, last4: null });
    expect(storedRecord(w.registry, w.ws)).toBeUndefined();
    expect(w.store.getDecrypted()).toBeNull();
  });
});

// --- routes /api/agent-credentials under the project prefix (M05 vazt6j8g, mq4qiekq) ---

describe('GET/DELETE /api/agent-credentials and POST /api/agent-credentials/adopt — the project key', () => {
  let db: Database.Database;
  let w: ReturnType<typeof startWorkspace>;

  const appOn = (slot: Database.Database) => {
    const app = express();
    app.use(express.json());
    app.use(PROJECT_BASE, projectAgentCredentialRouter({ db: slot, workspace: w.store }));
    return app;
  };
  const seedRow = (slot: Database.Database, key: string) =>
    slot
      .prepare('INSERT INTO agent_credential (provider, api_key_ciphertext, key_last4) VALUES (?, ?, ?)')
      .run('anthropic', encrypt(key), key.slice(-4));
  const rowCount = (slot: Database.Database) =>
    (slot.prepare('SELECT COUNT(*) AS n FROM agent_credential').get() as { n: number }).n;

  beforeEach(() => {
    db = createLegacySlotDb();
    w = startWorkspace();
  });
  afterEach(() => db.close());

  it('GET reports the row as { isSet, last4 }, never the key', async () => {
    seedRow(db, OTHER_KEY);
    const res = await request(appOn(db)).get(PROJECT_BASE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ isSet: true, last4: 'wxyz' });
    expect(JSON.stringify(res.body)).not.toContain(OTHER_KEY);
  });

  it('GET without a row → not-set', async () => {
    const res = await request(appOn(db)).get(PROJECT_BASE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ isSet: false, last4: null });
  });

  it('DELETE discards the row, keeps the workspace key, and is idempotent', async () => {
    w.store.set(VALID_KEY);
    seedRow(db, OTHER_KEY);
    const app = appOn(db);
    const first = await request(app).delete(PROJECT_BASE);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ isSet: false, last4: null });
    expect(rowCount(db)).toBe(0);
    const second = await request(app).delete(PROJECT_BASE);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ isSet: false, last4: null });
    expect(w.store.getDecrypted()).toEqual({ apiKey: VALID_KEY });
  });

  it('POST /adopt makes the row\'s key the workspace key (replacing it), then deletes the row', async () => {
    w.store.set(VALID_KEY);
    seedRow(db, OTHER_KEY);
    const res = await request(appOn(db)).post(`${PROJECT_BASE}/adopt`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ isSet: true, last4: 'wxyz' });
    expect(JSON.stringify(res.body)).not.toContain(OTHER_KEY);
    expect(rowCount(db)).toBe(0);
    expect(w.store.getDecrypted()).toEqual({ apiKey: OTHER_KEY });
    expect(decrypt(storedRecord(w.registry, w.ws)!.apiKeyCiphertext!)).toBe(OTHER_KEY);
  });

  it('POST /adopt without a row → 404, the workspace key untouched', async () => {
    w.store.set(VALID_KEY);
    const res = await request(appOn(db)).post(`${PROJECT_BASE}/adopt`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(w.store.getDecrypted()).toEqual({ apiKey: VALID_KEY });
  });

  it('a fresh slot database (no agent_credential table): GET not-set, DELETE 200, adopt 404 — the table is never created', async () => {
    const fresh = createTestDb();
    try {
      const app = appOn(fresh);
      expect((await request(app).get(PROJECT_BASE)).body).toEqual({ isSet: false, last4: null });
      const del = await request(app).delete(PROJECT_BASE);
      expect(del.status).toBe(200);
      expect(del.body).toEqual({ isSet: false, last4: null });
      expect((await request(app).post(`${PROJECT_BASE}/adopt`)).status).toBe(404);
      expect(
        fresh.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_credential'").get(),
      ).toBeUndefined();
    } finally {
      fresh.close();
    }
  });
});
