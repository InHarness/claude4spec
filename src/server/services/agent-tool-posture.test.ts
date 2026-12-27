import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_TOOL_GROUPS, type ToolGroup } from '@inharness-ai/agent-adapters';
import { DIRECT_FILESYSTEM_DENY_GROUPS, resolveAgentToolPolicy } from './agent-tool-posture.js';
import { resolveAgentExecutionScope } from './agent-execution-scope.js';
import { CONTEXT_TYPE_REGISTRY, rowKeptGroups } from './context-types/registry.js';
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
    resolveAgentToolPolicy({ cwd, rowKeptGroups: rowKeptGroups(row), planMode, rowHasSubagent: row.subagent !== null });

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
});
