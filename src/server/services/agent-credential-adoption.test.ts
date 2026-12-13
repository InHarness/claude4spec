import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { openDbAt } from '../db/index.js';
import { decrypt, encrypt } from './agent-credential-crypto.js';
import { adoptProjectAgentCredential } from './agent-credential-adoption.js';
import { WorkspaceAgentCredentialStore } from './workspace-agent-credential.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { migrateLegacyDbIfNeeded } from '../workspace/db-migration.js';
import type { WorkspaceRecord } from '../workspace/types.js';

/**
 * M05 `mq4qiekq` (2.1.158) — migration D: the project's own key in the slot
 * database's transitional `agent_credential` table (`agcrdtbl`) is adopted into
 * the workspace entry of `workspaces.json`. `C4S_HOME` points at a throwaway
 * directory (the keyring `secret.key` lands there).
 */

const MIGRATIONS_DIR = path.join(import.meta.dirname, '../db/migrations');
const KEY = 'sk-ant-project-key-0123abcd';
const OTHER = 'sk-ant-workspace-key-9876wxyz';

let dir: string;
let registryDir: string;
let savedHome: string | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-key-adopt-'));
  registryDir = path.join(dir, 'registry');
  savedHome = process.env.C4S_HOME;
  process.env.C4S_HOME = registryDir;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.C4S_HOME;
  else process.env.C4S_HOME = savedHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The table of a slot database created before 2.1.158 (a fresh one has none). */
function addLegacyTable(db: Database.Database): void {
  db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '039_agent_credential.sql'), 'utf-8'));
}
function insertRow(db: Database.Database, key: string): void {
  db.prepare('INSERT INTO agent_credential (provider, api_key_ciphertext, key_last4) VALUES (?, ?, ?)').run(
    'anthropic',
    encrypt(key),
    key.slice(-4),
  );
}
const rowCount = (db: Database.Database) =>
  (db.prepare('SELECT COUNT(*) AS n FROM agent_credential').get() as { n: number }).n;

function startProcess(name = 'default'): { registry: WorkspaceRegistry; ws: WorkspaceRecord; store: WorkspaceAgentCredentialStore } {
  const registry = new WorkspaceRegistry(registryDir);
  const ws = registry.getWorkspace(name) ?? registry.selectOrCreate({ name });
  return { registry, ws, store: new WorkspaceAgentCredentialStore(registry, ws, ws.agentCredential) };
}
const storedKey = (registry: WorkspaceRegistry, ws: WorkspaceRecord): string | null => {
  const record = registry.readStoredEntry(ws)?.agentCredential as { apiKeyCiphertext?: string } | undefined;
  return record?.apiKeyCiphertext ? decrypt(record.apiKeyCiphertext) : null;
};

describe('adoptProjectAgentCredential — migration D (M05 mq4qiekq)', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createTestDb();
  });
  afterEach(() => db.close());

  it('a fresh slot database (no table) → nothing, the table is not created', () => {
    const p = startProcess();
    expect(adoptProjectAgentCredential(db, p.store)).toBe('none');
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_credential'").get()).toBeUndefined();
    expect(storedKey(p.registry, p.ws)).toBeNull();
  });

  it('a table without a row → nothing', () => {
    addLegacyTable(db);
    const p = startProcess();
    expect(adoptProjectAgentCredential(db, p.store)).toBe('none');
    expect(storedKey(p.registry, p.ws)).toBeNull();
  });

  it('[ac:ac-budowa-kontekstu-projektu-z-wierszem] a workspace without a key takes the row\'s key, then the row is deleted', () => {
    addLegacyTable(db);
    insertRow(db, KEY);
    const p = startProcess();
    expect(adoptProjectAgentCredential(db, p.store)).toBe('moved');
    expect(storedKey(p.registry, p.ws)).toBe(KEY);
    expect(p.store.getDecrypted()).toEqual({ apiKey: KEY });
    expect(p.store.getStatus()).toEqual({ isSet: true, last4: 'abcd' });
    expect(rowCount(db)).toBe(0);
  });

  it('[ac:ac-gdy-workspace-ma-juz-identyczny-klucz] a workspace with the identical key → the row is deleted, the entry is left as it was', () => {
    addLegacyTable(db);
    insertRow(db, KEY);
    const p = startProcess();
    p.store.set(KEY);
    const before = p.registry.readStoredEntry(p.ws)?.agentCredential;
    expect(adoptProjectAgentCredential(db, p.store)).toBe('identical');
    expect(rowCount(db)).toBe(0);
    expect(p.registry.readStoredEntry(p.ws)?.agentCredential).toEqual(before);
  });

  it('[ac:ac-gdy-workspace-ma-juz-inny-klucz-klucz] [ac:ac-gdy-workspace-ma-juz-inny-klucz-wiers] a workspace with a different key keeps it, and the row stays', () => {
    addLegacyTable(db);
    insertRow(db, KEY);
    const p = startProcess();
    p.store.set(OTHER);
    expect(adoptProjectAgentCredential(db, p.store)).toBe('different');
    expect(storedKey(p.registry, p.ws)).toBe(OTHER);
    expect(p.store.getDecrypted()).toEqual({ apiKey: OTHER });
    expect(rowCount(db)).toBe(1);
    // A second build changes nothing.
    expect(adoptProjectAgentCredential(db, p.store)).toBe('different');
    expect(rowCount(db)).toBe(1);
  });

  it('the «no key» check reads the freshly read file, not the process view — a key written meanwhile is not overwritten', () => {
    addLegacyTable(db);
    insertRow(db, KEY);
    const running = startProcess(); // its view: no key
    startProcess().store.set(OTHER); // another project / process wrote one
    expect(adoptProjectAgentCredential(db, running.store)).toBe('different');
    expect(storedKey(running.registry, running.ws)).toBe(OTHER);
    expect(rowCount(db)).toBe(1);
  });

  it('two projects adopting in turn: the first key wins the empty entry, the second project keeps its different row', () => {
    const second = createTestDb();
    try {
      addLegacyTable(db);
      insertRow(db, KEY);
      addLegacyTable(second);
      insertRow(second, OTHER);
      const p = startProcess();
      expect(adoptProjectAgentCredential(db, p.store)).toBe('moved');
      expect(adoptProjectAgentCredential(second, p.store)).toBe('different');
      expect(storedKey(p.registry, p.ws)).toBe(KEY);
      expect(rowCount(db)).toBe(0);
      expect(rowCount(second)).toBe(1);
    } finally {
      second.close();
    }
  });

  it('a crash between the entry write and the row delete heals on the next build through the «identical» branch', () => {
    addLegacyTable(db);
    insertRow(db, KEY);
    const p = startProcess();
    // The crashed build: the entry got the row's record, the row was not deleted.
    const row = db.prepare('SELECT api_key_ciphertext, key_last4 FROM agent_credential').get() as {
      api_key_ciphertext: string;
      key_last4: string;
    };
    p.store.replace({
      provider: 'anthropic',
      apiKeyCiphertext: row.api_key_ciphertext,
      last4: row.key_last4,
      updatedAt: new Date().toISOString(),
    });
    expect(adoptProjectAgentCredential(db, startProcess().store)).toBe('identical');
    expect(rowCount(db)).toBe(0);
    expect(storedKey(p.registry, p.ws)).toBe(KEY);
  });
});

describe('a second workspace registering the same project directory (M05 mq4qiekq, M31 vzkw903j)', () => {
  it('[ac:ac-drugi-workspace-rejestrujacy-ten-sam] does not adopt the key the migration already moved to the first workspace', () => {
    const cwd = path.join(dir, 'project');
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ name: 'project' }, null, 2));
    // The pre-workspace database in the project directory, with the project's key.
    const legacy = openDbAt(path.join(cwd, '.claude4spec', 'db.sqlite'));
    addLegacyTable(legacy.handle);
    insertRow(legacy.handle, KEY);
    legacy.close();

    const first = startProcess('first');
    const projectA = first.registry.registerProject(first.ws, cwd);
    expect(migrateLegacyDbIfNeeded(first.registry, first.ws, cwd, projectA.id)).toBe(true);
    const slotA = openDbAt(path.join(first.registry.slotDir(first.ws, projectA.id), 'db.sqlite'));
    try {
      expect(adoptProjectAgentCredential(slotA.handle, first.store)).toBe('moved');
    } finally {
      slotA.close();
    }

    const second = startProcess('second');
    const projectB = second.registry.registerProject(second.ws, cwd);
    expect(migrateLegacyDbIfNeeded(second.registry, second.ws, cwd, projectB.id)).toBe(false);
    const slotB = openDbAt(path.join(second.registry.slotDir(second.ws, projectB.id), 'db.sqlite'));
    try {
      expect(adoptProjectAgentCredential(slotB.handle, second.store)).toBe('none');
    } finally {
      slotB.close();
    }
    expect(storedKey(second.registry, second.ws)).toBeNull();
    expect(storedKey(first.registry, first.ws)).toBe(KEY);
  });
});
