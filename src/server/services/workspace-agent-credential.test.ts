import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decrypt } from './agent-credential-crypto.js';
import { WorkspaceAgentCredentialStore } from './workspace-agent-credential.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';

/**
 * M05 `lvstwefd` (2.1.158) — the agent's own Anthropic API key is the
 * `agentCredential` record of the workspace's entry in `workspaces.json`, on a
 * real registry directory. `C4S_HOME` points at a throwaway directory (the
 * keyring `secret.key` lands there), never the developer's `~/.claude4spec`.
 */

let dir: string;
let registryDir: string;
let savedHome: string | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-agent-key-'));
  registryDir = path.join(dir, 'registry');
  savedHome = process.env.C4S_HOME;
  process.env.C4S_HOME = registryDir;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.C4S_HOME;
  else process.env.C4S_HOME = savedHome;
  fs.rmSync(dir, { recursive: true, force: true });
});

const KEY = 'sk-ant-test-0123456789abcd';

const registryText = () => fs.readFileSync(path.join(registryDir, 'workspaces.json'), 'utf8');
const storedRecord = (name = 'default') =>
  (JSON.parse(registryText()).workspaces as Array<{ name: string; agentCredential?: Record<string, unknown> }>).find(
    (w) => w.name === name,
  )?.agentCredential;

/** A process's start: a fresh registry and the workspace VIEW it opens. */
function startProcess(name = 'default'): { registry: WorkspaceRegistry; ws: WorkspaceRecord } {
  const registry = new WorkspaceRegistry(registryDir);
  const ws = registry.getWorkspace(name) ?? registry.selectOrCreate({ name });
  return { registry, ws };
}

const storeOf = (p: { registry: WorkspaceRegistry; ws: WorkspaceRecord }) =>
  new WorkspaceAgentCredentialStore(p.registry, p.ws, p.ws.agentCredential);

describe('WorkspaceAgentCredentialStore — the agentCredential record of the workspace entry (M05 lvstwefd)', () => {
  it('[ac:ac-klucz-anthropic-api-w-tabeli-agent-crede] the key lies in the workspace entry as an AES-256-GCM ciphertext — reading workspaces.json does not reveal it', () => {
    const store = storeOf(startProcess());
    expect(store.set(KEY)).toEqual({ isSet: true, last4: 'abcd' });

    expect(registryText()).not.toContain(KEY);
    const record = storedRecord()!;
    expect(record).toMatchObject({ provider: 'anthropic', last4: 'abcd' });
    expect(Number.isNaN(Date.parse(record.updatedAt as string))).toBe(false);
    expect(decrypt(record.apiKeyCiphertext as string)).toBe(KEY);
    expect(store.getDecrypted()).toEqual({ apiKey: KEY });
  });

  it('[ac:ac-workspace-json-workspace-u-z-ustawion] [ac:ac-klucz-ustawiony-na-workspace-settings] one key for every project of a workspace with a home, and workspace.json holds neither the key nor its ciphertext', () => {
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
    const store = new WorkspaceAgentCredentialStore(registry, view, view.agentCredential);
    store.set(KEY);
    const ciphertext = storedRecord(ws.name)!.apiKeyCiphertext as string;

    // A restarted process reads the key from the workspace view, whichever project it opens.
    const restarted = startProcess(ws.name);
    expect(storeOf(restarted).getDecrypted()).toEqual({ apiKey: KEY });

    const committed = fs.readFileSync(path.join(home, '.claude4spec', 'workspace.json'), 'utf8');
    expect(committed).not.toContain('agentCredential');
    expect(committed).not.toContain(KEY);
    expect(committed).not.toContain(ciphertext);
  });

  it('[ac:ac-projekt-otwarty-przez-inny-workspace] another workspace does not see the key of the first one', () => {
    storeOf(startProcess('first')).set(KEY);
    expect(storeOf(startProcess('second')).getDecrypted()).toBeNull();
    expect(storeOf(startProcess('first')).getDecrypted()).toEqual({ apiKey: KEY });
  });

  it('[ac:ac-klucz-zapisany-do-workspaces-json-prz] a key written by another process applies in this process only from its restart', () => {
    const running = storeOf(startProcess());
    expect(running.getDecrypted()).toBeNull();

    storeOf(startProcess()).set(KEY);
    expect(running.getDecrypted()).toBeNull();
    expect(storeOf(startProcess()).getDecrypted()).toEqual({ apiKey: KEY });
  });

  it('[ac:ac-zmiana-klucza-anthropic-api-jest-efektyw] a change made in this process applies at once — the next read decrypts the new key, no cache', () => {
    const store = storeOf(startProcess());
    store.set(KEY);
    store.set('sk-ant-second-key-wxyz');
    expect(store.getDecrypted()).toEqual({ apiKey: 'sk-ant-second-key-wxyz' });
    expect(store.clear()).toEqual({ isSet: false, last4: null });
    expect(store.clear()).toEqual({ isSet: false, last4: null });
    expect(store.getDecrypted()).toBeNull();
    expect(storedRecord()).toBeUndefined();
  });

  it('[ac:ac-usuniety-lub-uszkodzony-keyring-przy] a deleted keyring with a set key fails AGENT_UNAVAILABLE instead of falling back to the local login', () => {
    const store = storeOf(startProcess());
    store.set(KEY);
    fs.rmSync(path.join(registryDir, 'secret.key'));
    expect(() => store.getDecrypted()).toThrow(expect.objectContaining({ code: 'AGENT_UNAVAILABLE' }));
    expect(() => store.getDecrypted()).toThrow(/keyring/);
  });

  it('rejects an empty key and a key without the sk-ant- prefix with VALIDATION, writing nothing', () => {
    const store = storeOf(startProcess());
    expect(() => store.set('')).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
    expect(() => store.set('not-a-key')).toThrow(/sk-ant-/);
    expect(storedRecord()).toBeUndefined();
    expect(store.getStatus()).toEqual({ isSet: false, last4: null });
  });

  it('a malformed record in the entry reads as no key', () => {
    const p = startProcess();
    p.registry.updateEntry(p.ws, (entry) => {
      entry.agentCredential = { provider: 'anthropic', last4: 'abcd' };
    });
    expect(storeOf(startProcess()).getStatus()).toEqual({ isSet: false, last4: null });
  });
});
