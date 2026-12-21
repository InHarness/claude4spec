import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  baseOnDenyList,
  normalizeResumePathScope,
  resolveAgentExecutionScope,
  resolveAgentTurnScope,
  rowlessTurnDeniedGroups,
  TURN_ARCHITECTURE,
  withSessionScope,
} from './agent-execution-scope.js';
import { DIRECT_FILESYSTEM_DENY_GROUPS } from './agent-tool-posture.js';
import { PLAN_MODE_DENY_GROUPS } from '@inharness-ai/agent-adapters';

/**
 * 0.2.8 (A19/C15): the shared scope builder. The path arithmetic itself is covered by
 * `agent-path-scope.test.ts`; what matters here is that config is read from disk PER CALL
 * (hot-reload) and that the `claude_sandbox` shape is derived from the same lists that go
 * to `adapter.execute`.
 */
describe('resolveAgentExecutionScope', () => {
  let cwd: string;

  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-exec-scope-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('always denies the artifact dirs, even with no config file at all', () => {
    const scope = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    // 2.2.20 (M05 `nn4361ab`): every `code` kind with agentDirectFs = nie, `workflow` included.
    for (const dir of ['plans', 'briefs', 'patches', 'entities', 'releases', 'workflow-runs', 'workflow']) {
      expect(scope.disallowedPaths).toContain(path.join(cwd, '.claude4spec', dir));
    }
    expect(scope.artifactDenyDirs).toHaveLength(7);
    expect(scope.userAllowedPaths).toEqual([]);
    expect(scope.userDisallowedPaths).toEqual([]);
  });

  it('folds the user lists in and exposes them raw for the prompt layer', () => {
    writeConfig({ agent: { allowedPaths: ['src'], disallowedPaths: ['secrets'] } });
    const scope = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    expect(scope.allowedPaths).toContain(path.join(cwd, 'src'));
    expect(scope.disallowedPaths).toContain(path.join(cwd, 'secrets'));
    // The soft (prompt) layer renders the config lists verbatim, not the resolved ones.
    expect(scope.userAllowedPaths).toEqual(['src']);
    expect(scope.userDisallowedPaths).toEqual(['secrets']);
  });

  it('re-reads config on every call (hot-reload, no start-up cache)', () => {
    writeConfig({ agent: { allowedPaths: ['before'] } });
    const first = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    expect(first.allowedPaths).toEqual([path.join(cwd, 'before')]);

    writeConfig({ agent: { allowedPaths: ['after'] } });
    const second = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    expect(second.allowedPaths).toEqual([path.join(cwd, 'after')]);
  });

  it('2.1.8: ignores legacy artifact dir keys in config — the deny-set stays the fixed .claude4spec/<kind> dirs', () => {
    writeConfig({ briefsDir: 'docs/briefs', plansDir: 'docs/plans' });
    const scope = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    expect(scope.artifactDenyDirs).toEqual(
      ['plans', 'briefs', 'patches', 'entities', 'releases', 'workflow-runs', 'workflow'].map((k) =>
        path.join(cwd, '.claude4spec', k),
      ),
    );
    expect(scope.disallowedPaths).not.toContain(path.join(cwd, 'docs', 'briefs'));
    expect(scope.disallowedPaths).not.toContain(path.join(cwd, 'docs', 'plans'));
  });

  it('2.1.8: page roots passed in become pageRootDirs; system roots never do', () => {
    const scope = resolveAgentExecutionScope({ capabilities: undefined,
      cwd,
      roots: [
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'notes', name: 'Notes', dir: 'notes', kind: 'pages', builtin: false },
      ],
    });
    expect(scope.pageRootDirs).toEqual([path.join(cwd, 'pages'), path.join(cwd, 'notes')]);
    for (const d of scope.artifactDenyDirs) expect(scope.pageRootDirs).not.toContain(d);
  });

  it('[ac:ac-przy-odznaczonym-agent-disabledirectf] built-ins present → the agentDirectFs=false root dirs stay on the deny-list (soft deny rules) even when allowedPaths opens them; flag on → no built-in channel at all', () => {
    const systemDirs = ['plans', 'briefs', 'patches', 'entities', 'releases'].map((k) =>
      path.join(cwd, '.claude4spec', k),
    );
    // Unchecked `disableDirectFilesystemAccess`: the built-ins stay, and the user tries to
    // open two artifact dirs through `agent.allowedPaths`.
    writeConfig({
      agent: {
        disableDirectFilesystemAccess: false,
        allowedPaths: ['.claude4spec/plans', '.claude4spec/entities'],
      },
    });
    const open = resolveAgentTurnScope({ capabilities: undefined, cwd, roots: [] });
    // The built-in write/shell channel is present (no file/shell group denied)…
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(open.disallowedToolGroups).not.toContain(g);
    // …and the deny-list (the adapter's soft deny rules) still carries every such dir: the
    // implicit deny-set wins over the allow entries (deny > allow > base), with no opt-out.
    const fsSandbox = open.architectureConfig.claude_sandbox.filesystem;
    for (const d of systemDirs) {
      expect(open.disallowedPaths).toContain(d);
      expect(fsSandbox.denyWrite).toContain(d);
      expect(fsSandbox.denyRead).toContain(d);
    }
    expect(open.allowedPaths).toContain(path.join(cwd, '.claude4spec', 'plans'));

    // Flag on: the built-in file and shell tools are removed from the catalog — nothing to gate.
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    const closed = resolveAgentTurnScope({ capabilities: undefined, cwd, roots: [] });
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(closed.disallowedToolGroups).toContain(g);
  });

  it('derives claude_sandbox from the same resolved lists, never enabled', () => {
    writeConfig({ agent: { allowedPaths: ['src'], disallowedPaths: ['secrets'] } });
    const scope = resolveAgentExecutionScope({ capabilities: undefined, cwd, roots: [] });
    expect(scope.claudeSandbox).toEqual({
      filesystem: {
        denyRead: scope.disallowedPaths,
        denyWrite: scope.disallowedPaths,
        allowWrite: scope.allowedPaths,
      },
    });
  });
});

/**
 * 2.1.128 (M05 `tpyeltwu`, open point 1): a plugin envelope turn has no registry row,
 * and the spec does not define its keep-list. `resolveAgentTurnScope` therefore keeps
 * the plugin-facing shape unchanged (deny-list, no policy fields) — the gap is filed as
 * a patch — while the flag rule itself comes from the one policy builder.
 */
describe('resolveAgentTurnScope — the row-less plugin envelope turn (2.1.128)', () => {
  let cwd: string;
  const writeConfig = (cfg: Record<string, unknown>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify(cfg));
  };
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-exec-scope-rowless-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('keeps the plugin API shape: a deny-list, no keep-list policy fields', () => {
    const scope = resolveAgentTurnScope({ cwd, roots: [], capabilities: undefined });
    expect(Object.keys(scope).sort()).toEqual(['allowedPaths', 'architectureConfig', 'disallowedPaths', 'disallowedToolGroups']);
    expect(scope).not.toHaveProperty('keepToolGroups');
    expect(scope).not.toHaveProperty('subagentsExclusive');
  });

  it('denies exactly the project-removed groups with the flag on (also by default), none with it off', () => {
    writeConfig({});
    expect([...resolveAgentTurnScope({ cwd, roots: [], capabilities: undefined }).disallowedToolGroups].sort()).toEqual(
      [...DIRECT_FILESYSTEM_DENY_GROUPS].sort(),
    );
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    expect(resolveAgentTurnScope({ cwd, roots: [], capabilities: undefined }).disallowedToolGroups).toEqual([]);
  });

  it('adds the plan preset on top of the project posture, never weakening it', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: false } });
    expect([...rowlessTurnDeniedGroups(cwd, true)].sort()).toEqual([...PLAN_MODE_DENY_GROUPS].sort());
    writeConfig({ agent: { disableDirectFilesystemAccess: true } });
    const both = rowlessTurnDeniedGroups(cwd, true);
    for (const g of [...DIRECT_FILESYSTEM_DENY_GROUPS, ...PLAN_MODE_DENY_GROUPS]) expect(both).toContain(g);
    expect(new Set(both).size).toBe(both.length);
  });

  it('[ac:ac-regula-allow-wygenerowana-z-path-scop] agent.allowedPaths does not lift a group from the envelope turn either', () => {
    writeConfig({ agent: { disableDirectFilesystemAccess: true, allowedPaths: ['src'] } });
    const scope = resolveAgentTurnScope({ cwd, roots: [], capabilities: undefined });
    expect(scope.allowedPaths).toContain(path.join(cwd, 'src'));
    for (const g of DIRECT_FILESYSTEM_DENY_GROUPS) expect(scope.disallowedToolGroups).toContain(g);
    // …and the sandbox shape still carries the widened write scope (never enabled).
    expect(scope.architectureConfig.claude_sandbox.filesystem.allowWrite).toContain(path.join(cwd, 'src'));
  });
});

describe('normalizeResumePathScope', () => {
  it('sorts, so a reorder of the same paths compares equal', () => {
    const a = normalizeResumePathScope(['/b', '/a', '/c']);
    const b = normalizeResumePathScope(['/c', '/b', '/a']);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('dedupes', () => {
    expect(normalizeResumePathScope(['/a', '/a', '/b'])).toEqual(['/a', '/b']);
  });

  it('leaves an empty list empty', () => {
    expect(normalizeResumePathScope([])).toEqual([]);
  });
});

/**
 * 2.1.89 (rev-0001, round 3; M62 `m62ctxreg`, M05 `nn4361ab`): BOTH resolvers take the
 * project's capability set and resolve against it. A Codebase project (`code-root`;
 * 2.2.8: now the subject `sources`)
 * registers the `sources` root (dir `.`, `agentDirectFs: nie`), so the project base is on
 * the turn's deny-list (soft deny rules, no hard sandbox — 2.1.167). `resolveAgentTurnScope`
 * is the plugin envelope's door (`MountContext.agentScope`); it used to drop the set.
 */
describe('resolveAgentExecutionScope / resolveAgentTurnScope — the Codebase capability set (2.1.89)', () => {
  let cwd: string;
  const CODEBASE = new Set(['sources']);
  // 2.1.169 (M02 `l13model0`): a code root is a `config.roots[]` entry with `kind: sources`.
  const writeCodebaseConfig = (roots: Array<Record<string, unknown>>) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ projectType: 'codebase', roots }));
  };
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-exec-scope-codebase-')));
    writeCodebaseConfig([{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }]);
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[goal:codebase-type] resolveAgentExecutionScope with the subject `sources` puts the project base (the sources root) on the deny-list', () => {
    const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: CODEBASE });
    expect(scope.disallowedPaths).toContain(cwd);
    expect(scope.claudeSandbox.filesystem.denyRead).toContain(cwd);
    expect(baseOnDenyList(scope.disallowedPaths, cwd)).toBe(true);
    // Without the set the gated root is not registered — the gap the key guards against.
    const without = resolveAgentExecutionScope({ cwd, roots: [], capabilities: undefined });
    expect(baseOnDenyList(without.disallowedPaths, cwd)).toBe(false);
  });

  it('[goal:codebase-type] resolveAgentTurnScope forwards the capability set: a Codebase turn scope denies the base', () => {
    const scope = resolveAgentTurnScope({ cwd, roots: [], capabilities: CODEBASE });
    expect(scope.disallowedPaths).toContain(cwd);
    expect(scope.architectureConfig.claude_sandbox.filesystem.denyRead).toContain(cwd);
    expect(baseOnDenyList(scope.disallowedPaths, cwd)).toBe(true);
    // Same lists as the execution scope the chat turn resolves.
    const exec = resolveAgentExecutionScope({ cwd, roots: [], capabilities: CODEBASE });
    expect(scope.disallowedPaths).toEqual(exec.disallowedPaths);
    expect(scope.allowedPaths).toEqual(exec.allowedPaths);
  });

  it('[ac:ac-tura-agenta-w-projekcie-bez-przedmiot] a Codebase turn (no subject `plans`) has .claude4spec/plans and .claude4spec/workflow on the deny-list, also when allowedPaths opens them', () => {
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        projectType: 'codebase',
        roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }],
        agent: { disableDirectFilesystemAccess: false, allowedPaths: ['.claude4spec/plans', '.claude4spec/workflow'] },
      }),
    );
    const plansAbs = path.join(cwd, '.claude4spec', 'plans');
    const workflowAbs = path.join(cwd, '.claude4spec', 'workflow');
    const exec = resolveAgentExecutionScope({ cwd, roots: [], capabilities: CODEBASE });
    const turn = resolveAgentTurnScope({ cwd, roots: [], capabilities: CODEBASE });
    for (const d of [plansAbs, workflowAbs]) {
      expect(exec.artifactDenyDirs).toContain(d);
      expect(exec.disallowedPaths).toContain(d);
      expect(exec.claudeSandbox.filesystem.denyWrite).toContain(d);
      expect(turn.disallowedPaths).toContain(d);
    }
    // The allow entry stays (deny > allow is enforced downstream) and the base is denied too.
    expect(exec.allowedPaths).toContain(plansAbs);
    expect(exec.disallowedPaths).toContain(cwd);
    expect(exec.disallowedPaths.length).toBeGreaterThan(0);
  });

  it('[goal:codebase-type] a spec-like set (pages, no subject `sources`) keeps the base off the deny-list', () => {
    const scope = resolveAgentTurnScope({ cwd, roots: [], capabilities: new Set(['pages']) });
    expect(baseOnDenyList(scope.disallowedPaths, cwd)).toBe(false);
  });

  it('[ac:ac-wpis-config-roots-z-kind-sources-mont] 2.1.169: the dir of every `roots[]` entry with kind `sources` (read from the config, beside the page roots the caller passes) lands on the deny-list; without such an entry no code dir does', () => {
    writeCodebaseConfig([
      { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
      { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
    ]);
    const caps = new Set(['sources', 'multi-root']);
    const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: caps });
    expect(scope.disallowedPaths).toContain(path.join(cwd, 'api'));
    expect(scope.disallowedPaths).toContain(path.join(cwd, 'frontend'));
    expect(baseOnDenyList(scope.disallowedPaths, cwd)).toBe(false);
    // The capability alone mounts no code root: a config without a `sources` entry denies no code dir.
    fs.rmSync(path.join(cwd, '.claude4spec', 'config.json'));
    const bare = resolveAgentExecutionScope({ cwd, roots: [], capabilities: caps });
    expect(bare.disallowedPaths).not.toContain(path.join(cwd, 'api'));
    expect(baseOnDenyList(bare.disallowedPaths, cwd)).toBe(false);
  });
});

/**
 * 2.1.167 (M05 `gb3hn349`): no turn switches the hard sandbox on — not the chat turn's
 * scope, not a resumed session's pinned scope, not a plugin envelope turn's
 * `architectureConfig`, whether or not the base stands on the deny-list.
 */
describe('the hard sandbox is never switched on (2.1.167)', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-exec-scope-nosandbox-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-wywolanie-adaptera-w-turze-nie-niesie] no scope carries claude_sandbox.enabled set to true, with or without the base on the deny-list', () => {
    for (const capabilities of [undefined, new Set(['sources'])]) {
      const exec = resolveAgentExecutionScope({ cwd, roots: [], capabilities });
      expect((exec.claudeSandbox as { enabled?: unknown }).enabled).not.toBe(true);
      const turn = resolveAgentTurnScope({ cwd, roots: [], capabilities });
      expect((turn.architectureConfig.claude_sandbox as { enabled?: unknown }).enabled).not.toBe(true);
      const resumed = withSessionScope(exec, {
        lockedConfig: true,
        allowedPaths: exec.allowedPaths,
        disallowedPaths: exec.disallowedPaths,
        pageRootDirs: exec.pageRootDirs,
      } as unknown as Parameters<typeof withSessionScope>[1]);
      expect((resumed.claudeSandbox as { enabled?: unknown }).enabled).not.toBe(true);
    }
  });

  it('one turn architecture is named (the Settings badge asks the same one)', () => {
    expect(TURN_ARCHITECTURE).toBe('claude-code');
  });
});
