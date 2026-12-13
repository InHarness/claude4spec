/**
 * 2.1.158 (M05 `mq4qiekq`, M31 `m31boot01`) — migration D of the per-project
 * hook runs in the project context build, the background build (no writes
 * into the project directory) included: a project that reached «ready» in the
 * background build has the key of its slot database's `agent_credential` row
 * adopted into the workspace entry. `C4S_HOME` points at a throwaway directory
 * (the keyring `secret.key` lands there).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPluginTestApp, type PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { openDbAt } from '../db/index.js';
import { decrypt, encrypt } from '../services/agent-credential-crypto.js';
import type { WorkspaceRegistry } from './registry.js';
import type { WorkspaceRecord } from './types.js';

const MIGRATIONS_DIR = path.join(import.meta.dirname, '../db/migrations');
const KEY = 'sk-ant-project-key-0123abcd';
const OTHER = 'sk-ant-workspace-key-9876wxyz';

interface Seeded {
  registry: WorkspaceRegistry;
  workspace: WorkspaceRecord;
}

/** A slot database from before 2.1.158 holding the project's key, created before the build opens it. */
function seedSlotRow(cwd: string, setup: Seeded & { projectId: string }, key: string): void {
  const slot = setup.registry.prepareSlot(setup.workspace, setup.projectId, cwd);
  const db = openDbAt(path.join(slot, 'db.sqlite'));
  try {
    db.handle.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '039_agent_credential.sql'), 'utf-8'));
    db.handle
      .prepare('INSERT INTO agent_credential (provider, api_key_ciphertext, key_last4) VALUES (?, ?, ?)')
      .run('anthropic', encrypt(key), key.slice(-4));
  } finally {
    db.close();
  }
}

const storedKey = (s: Seeded): string | null => {
  const record = s.registry.readStoredEntry(s.workspace)?.agentCredential as { apiKeyCiphertext?: string } | undefined;
  return record?.apiKeyCiphertext ? decrypt(record.apiKeyCiphertext) : null;
};
const rowCount = (t: PluginTestApp) =>
  (t.db.prepare('SELECT COUNT(*) AS n FROM agent_credential').get() as { n: number }).n;

describe('migration D in the project context build (M05 mq4qiekq)', () => {
  let keyHome: string;
  const savedHome = process.env.C4S_HOME;
  let adopted: PluginTestApp | undefined;
  let kept: PluginTestApp | undefined;
  let adoptedSetup: Seeded;
  let keptSetup: Seeded;

  beforeAll(async () => {
    keyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-key-adopt-ctx-'));
    process.env.C4S_HOME = keyHome;
    adopted = await createPluginTestApp([], {
      projectWrites: 'none',
      beforeBuild: (cwd, setup) => {
        adoptedSetup = setup;
        seedSlotRow(cwd, setup, KEY);
      },
    });
    kept = await createPluginTestApp([], {
      projectWrites: 'none',
      beforeBuild: (cwd, setup) => {
        keptSetup = setup;
        seedSlotRow(cwd, setup, KEY);
        // Another key written into the entry after this process's view was read.
        setup.registry.updateEntry(setup.workspace, (entry) => {
          entry.agentCredential = { provider: 'anthropic', apiKeyCiphertext: encrypt(OTHER), last4: 'wxyz', updatedAt: new Date().toISOString() };
        });
      },
    });
  }, 120_000);

  afterAll(async () => {
    await adopted?.cleanup();
    await kept?.cleanup();
    if (savedHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = savedHome;
    fs.rmSync(keyHome, { recursive: true, force: true });
  });

  it('[ac:ac-projekt-ktory-doszedl-do-stanu-gotowy] [ac:ac-budowa-kontekstu-projektu-z-wierszem] a project built in the background without activation has its row\'s key in the workspace entry, and the row is gone', () => {
    expect(storedKey(adoptedSetup)).toBe(KEY);
    expect(rowCount(adopted!)).toBe(0);
  });

  it('[ac:ac-gdy-workspace-ma-juz-inny-klucz-klucz] [ac:ac-gdy-workspace-ma-juz-inny-klucz-wiers] with a different workspace key the build keeps both: the entry\'s key and the row', () => {
    expect(storedKey(keptSetup)).toBe(OTHER);
    expect(rowCount(kept!)).toBe(1);
  });
});
