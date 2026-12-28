import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_TOOL_GROUPS, type ToolGroup } from '@inharness-ai/agent-adapters';
import {
  DIRECT_FILESYSTEM_DENY_GROUPS,
  resolveAgentToolPolicy,
  toolGroupsRemovedBy,
  turnCallableBuiltins,
} from './agent-tool-posture.js';
import { resolveAgentExecutionScope } from './agent-execution-scope.js';
import { CONTEXT_TYPE_REGISTRY, rowKeptGroups, rowRestoredTools } from './context-types/registry.js';
import { libraryGroupCatalog } from './context-types/group-catalog.js';
import type { ContextTypeRow } from './context-types/row.js';

/**
 * 2.1.128 (M05 `tpyeltwu`, `qf9ef1jb`) — the turn's keep-list group policy.
 */
describe('resolveAgentToolPolicy', () => {
  let cwd: string;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };

  const policyFor = (row: ContextTypeRow, planMode = false) =>
    resolveAgentToolPolicy({
      cwd,
      rowKeptGroups: rowKeptGroups(row),
      rowRestoredTools: rowRestoredTools(row),
      planMode,
      rowHasSubagent: row.subagent !== null,
    });

  const rows = Object.values(CONTEXT_TYPE_REGISTRY);

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-tool-policy-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-przy-agent-disabledirectfilesystemacc-2] with agent.disableDirectFilesystemAccess on, keepToolGroups has no file-read, file-write or shell', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    for (const row of rows) {
      const { keepToolGroups } = policyFor(row);
      for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(keepToolGroups, row.value).not.toContain(g);
    }
    // The default (field absent) is the flag on.
    writeConfig({});
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(policyFor(CONTEXT_TYPE_REGISTRY.chat).keepToolGroups).not.toContain(g);
  });

  it('[ac:ac-przy-odznaczonej-fladze-agent-disable] with the flag off, keepToolGroups equals the groups the row keeps', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    for (const row of rows) {
      expect([...policyFor(row).keepToolGroups].sort(), row.value).toEqual([...rowKeptGroups(row)].sort());
    }
  });

  it('[ac:ac-grupa-narzedzi-wbudowanych-odebrana-u] a group the project setting removes is removed for every row, also one that keeps it', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    const chat = CONTEXT_TYPE_REGISTRY.chat;
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(rowKeptGroups(chat)).toContain(g);
    const keep = policyFor(chat).keepToolGroups;
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(keep).not.toContain(g);
    // The rest of the row's keep-list survives.
    expect([...keep].sort()).toEqual(['delegation', 'web']);
  });

  it('[ac:ac-grupa-z-grupy-wbudowane-wiersza-jest] a group the row does not list is removed even with the flag off', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    for (const row of rows) {
      const keep: readonly ToolGroup[] = policyFor(row).keepToolGroups;
      const kept: readonly ToolGroup[] = rowKeptGroups(row);
      for (const g of ALL_TOOL_GROUPS) {
        if (!kept.includes(g)) expect(keep, `${row.value}/${g}`).not.toContain(g);
      }
      for (const g of ['orchestration', 'product-surface', 'product-files', 'skills', 'mcp-resources'] as const satisfies readonly ToolGroup[]) {
        expect(keep, row.value).not.toContain(g);
      }
    }
    // 2.2.41 (M23 `jbcb06l2`, M02 `6exnmup9`): `patch` and `pages_reader` no longer
    // list `shell`, so their turns lose it even with the flag off.
    for (const row of [CONTEXT_TYPE_REGISTRY.patch, CONTEXT_TYPE_REGISTRY.pages_reader]) {
      expect([...policyFor(row).keepToolGroups].sort(), row.value).toEqual(['delegation', 'file-read', 'file-write']);
    }
  });

  it('[ac:ac-regula-allow-wygenerowana-z-path-scop] agent.allowedPaths does not bring back a removed built-in group', () => {
    const extra = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-tool-policy-extra-')));
    try {
      writeConfig({ agent: { disableDirectFilesystemAccess: true, allowedPaths: [extra] } });
      const keep = policyFor(CONTEXT_TYPE_REGISTRY.chat).keepToolGroups;
      for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(keep).not.toContain(g);

      writeConfig({ agent: { disableDirectFilesystemAccess: false, allowedPaths: [extra] } });
      // `codebase_chat` keeps only `delegation`; a path scope does not widen it.
      expect(policyFor(CONTEXT_TYPE_REGISTRY.codebase_chat).keepToolGroups).toEqual(['delegation']);
    } finally {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  });

  it('2.1.167 (M05 `qf9ef1jb`): with the flag on, the scope from agent.allowedPaths still rides to the adapter, and no hard sandbox is switched on', () => {
    const extra = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-tool-policy-extra-')));
    try {
      writeConfig({ agent: { disableDirectFilesystemAccess: true, allowedPaths: [extra] } });
      const policy = policyFor(CONTEXT_TYPE_REGISTRY.chat);
      for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(policy.keepToolGroups).not.toContain(g);

      const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: undefined });
      expect((scope.claudeSandbox as { enabled?: unknown }).enabled).toBeUndefined();
      expect(scope.allowedPaths).toContain(extra);
      expect(scope.claudeSandbox.filesystem.allowWrite).toContain(extra);
      expect(scope.claudeSandbox.filesystem.denyRead).toEqual(scope.disallowedPaths);
    } finally {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  });

  it('carries plan mode as its own preset, never inside keepToolGroups', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    const off = policyFor(CONTEXT_TYPE_REGISTRY.chat, false);
    const on = policyFor(CONTEXT_TYPE_REGISTRY.chat, true);
    expect(off.planMode).toBe(false);
    expect(on.planMode).toBe(true);
    expect(on.keepToolGroups).toEqual(off.keepToolGroups);
  });

  it('sets subagentsExclusive exactly for rows that bring a subagent', () => {
    for (const row of rows) {
      expect(policyFor(row).subagentsExclusive, row.value).toBe(row.subagent !== null);
    }
  });

  it('always returns a keep-list, empty for a row that keeps nothing', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    expect(policyFor(CONTEXT_TYPE_REGISTRY.code_reader).keepToolGroups).toEqual([]);
    expect(policyFor(CONTEXT_TYPE_REGISTRY.brief_implementation).keepToolGroups).toEqual([]);
  });

  it('re-reads the project flag on every call', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    expect(policyFor(CONTEXT_TYPE_REGISTRY.chat).keepToolGroups).toContain('file-read');
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    expect(policyFor(CONTEXT_TYPE_REGISTRY.chat).keepToolGroups).not.toContain('file-read');
  });

  it('2.2.41 (M05 `ucq47pqq`): carries the row\'s restorations unchanged, whatever the file-access flag or plan mode', () => {
    for (const flag of [false, true]) {
      writeConfig({ agent: { disableDirectFilesystemAccess: flag } });
      for (const planMode of [false, true]) {
        for (const row of rows) {
          expect(policyFor(row, planMode).restoredTools, `${row.value} flag=${flag} plan=${planMode}`).toEqual(rowRestoredTools(row));
        }
        expect(policyFor(CONTEXT_TYPE_REGISTRY.chat, planMode).restoredTools).toEqual(['Bash']);
      }
    }
    // A row that restores nothing passes `[]` (the field is required).
    expect(
      resolveAgentToolPolicy({ cwd, rowKeptGroups: [], rowRestoredTools: [], planMode: false, rowHasSubagent: false }).restoredTools,
    ).toEqual([]);
  });
});

/**
 * 2.2.41 (M05 `qf9ef1jb`, `tpyeltwu`, M37 `dwz4slxh`) — the turn's catalog under the
 * soft file scope: removal (`odebranie`), hiding (`ukrycie`), restoration (`przywrócenie`).
 */
describe('turnCallableBuiltins — removal, hiding and restoration', () => {
  let cwd: string;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };

  const catalogFor = (row: ContextTypeRow, opts: { flag: boolean; planMode: boolean }) => {
    writeConfig({ agent: { disableDirectFilesystemAccess: opts.flag } });
    const policy = resolveAgentToolPolicy({
      cwd,
      rowKeptGroups: rowKeptGroups(row),
      rowRestoredTools: rowRestoredTools(row),
      planMode: opts.planMode,
      rowHasSubagent: row.subagent !== null,
    });
    return { policy, catalog: turnCallableBuiltins(policy) };
  };

  const shellMembers = libraryGroupCatalog().membersOf('shell');
  const rows = Object.values(CONTEXT_TYPE_REGISTRY);

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-turn-catalog-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow] with file access unlocked and plan mode off, the chat catalog holds Bash and no other shell member', () => {
    expect(shellMembers).toContain('Bash');
    const { catalog } = catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: false, planMode: false });
    expect(catalog).toContain('Bash');
    for (const t of shellMembers.filter((m) => m !== 'Bash')) expect(catalog, t).not.toContain(t);
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow-2] with file access unlocked, Monitor is absent from the chat catalog', () => {
    for (const planMode of [false, true]) {
      expect(catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: false, planMode }).catalog).not.toContain('Monitor');
    }
  });

  it('[ac:ac-przy-odblokowanym-dostepie-do-plikow-4] with file access unlocked and plan mode on, Bash is absent from the chat catalog', () => {
    const { catalog } = catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: false, planMode: true });
    expect(catalog).not.toContain('Bash');
  });

  it('[ac:ac-bash-jest-nieobecny-w-katalogu-narzed] Bash is absent from the patch catalog', () => {
    for (const flag of [false, true]) {
      for (const planMode of [false, true]) {
        expect(catalogFor(CONTEXT_TYPE_REGISTRY.patch, { flag, planMode }).catalog, `flag=${flag} plan=${planMode}`).not.toContain('Bash');
      }
    }
  });

  it('[ac:ac-poza-trybem-planu-narzedzie-skill-jes] outside plan mode the native Skill tool is absent from every turn\'s catalog', () => {
    for (const row of rows) {
      for (const flag of [false, true]) {
        expect(catalogFor(row, { flag, planMode: false }).catalog, `${row.value} flag=${flag}`).not.toContain('Skill');
      }
    }
  });

  it('[ac:ac-pod-plan-mode-narzedzie-skill-jest-ni-2] under plan mode the native Skill tool is absent from every turn\'s catalog', () => {
    for (const row of rows) {
      for (const flag of [false, true]) {
        expect(catalogFor(row, { flag, planMode: true }).catalog, `${row.value} flag=${flag}`).not.toContain('Skill');
      }
    }
  });

  it('[ac:ac-narzedzie-zdenied-przez-gating-grupow] a tool of a removed group is absent from the catalog', () => {
    const catalogOfLibrary = libraryGroupCatalog();
    for (const row of rows) {
      for (const flag of [false, true]) {
        for (const planMode of [false, true]) {
          const { policy, catalog } = catalogFor(row, { flag, planMode });
          for (const g of toolGroupsRemovedBy(policy)) {
            for (const t of catalogOfLibrary.membersOf(g)) {
              expect(catalog, `${row.value} flag=${flag} plan=${planMode} ${g}/${t}`).not.toContain(t);
            }
          }
        }
      }
    }
    // E.g. the project setting removes file-read: Read is gone from the chat catalog.
    expect(catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: true, planMode: false }).catalog).not.toContain('Read');
  });

  it('[ac:ac-pole-autoapprovetools-nie-poszerza-po] a restoration never brings back a removed group: not under disableDirectFilesystemAccess, not under the planMode preset', () => {
    // The row restores Bash in every case — only removal decides.
    const flagOn = catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: true, planMode: false });
    expect(flagOn.policy.restoredTools).toEqual(['Bash']);
    expect(flagOn.catalog).not.toContain('Bash');
    const plan = catalogFor(CONTEXT_TYPE_REGISTRY.chat, { flag: false, planMode: true });
    expect(plan.policy.restoredTools).toEqual(['Bash']);
    expect(plan.catalog).not.toContain('Bash');
    // A restoration next to a group the row does not keep returns nothing either.
    expect(turnCallableBuiltins({ keepToolGroups: ['file-read'], planMode: false, restoredTools: ['Bash'] })).not.toContain('Bash');
    // A name outside every hidden group is not added by a restoration.
    const base = turnCallableBuiltins({ keepToolGroups: ['delegation'], planMode: false, restoredTools: [] });
    expect(turnCallableBuiltins({ keepToolGroups: ['delegation'], planMode: false, restoredTools: ['Read', 'Bash'] })).toEqual(base);
  });

  it('without restorations a kept hidden group leaves the catalog whole', () => {
    const catalog = turnCallableBuiltins({ keepToolGroups: ['shell', 'file-read'], planMode: false, restoredTools: [] });
    for (const t of shellMembers) expect(catalog, t).not.toContain(t);
    expect(catalog).toContain('Read');
  });
});
