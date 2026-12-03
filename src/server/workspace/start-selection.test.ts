import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceRegistry } from './registry.js';
import { workspaceFilePath } from './home-workspace.js';
import {
  ancestorsUpTo,
  findProjectDirUp,
  findWorkspaceHomeUp,
  WorkspaceSelectionError,
} from './start-selection.js';
import type { WorkspacesFile } from './types.js';

/**
 * 2.1.112 (M31 `m31wsel01`, `qglsgonq`, `ifqochdk`) — the selection rule as the
 * registry applies it (`selectOrCreateEntry`) and the walk-ups it is fed by.
 */
describe('workspace selection rule — registry side (M31 m31wsel01)', () => {
  let tmp: string;
  let registryHome: string;
  let registry: WorkspaceRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-start-selection-'));
    registryHome = path.join(tmp, 'registry');
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const dir = (...segments: string[]) => {
    const d = path.join(tmp, ...segments);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const stored = () => {
    const file = path.join(registryHome, 'workspaces.json');
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as WorkspacesFile).workspaces : [];
  };
  const codeOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceSelectionError);
      return (err as WorkspaceSelectionError).code;
    }
    throw new Error('expected a refusal');
  };

  it('[section:m31wsel01] --global selects default (created when absent) and refuses together with --workspace or --cwd', () => {
    expect(registry.selectOrCreateEntry({ global: true }).name).toBe('default');
    expect(codeOf(() => registry.selectOrCreateEntry({ global: true, name: 'x' }))).toBe('GLOBAL_FLAG_CONFLICT');
    expect(codeOf(() => registry.selectOrCreateEntry({ global: true, cwd: dir('y') }))).toBe('GLOBAL_FLAG_CONFLICT');
    expect(stored().map((w) => w.name)).toEqual(['default']);
  });

  it('[section:m31wsel01] no selector at all is no silent guess — neither the sole entry, default nor the most recently opened is picked', () => {
    registry.selectOrCreateEntry({ name: 'default' });
    expect(() => registry.selectOrCreateEntry({})).toThrow(/no workspace selector/);
    expect(() => registry.selectOrCreateEntry({ port: 4500 })).toThrow(/no workspace selector/);
    expect(stored().map((w) => w.name)).toEqual(['default']);
  });

  it('[section:ifqochdk] a resolved home selects the entry of that home, or founds it with workspace.json, .gitignore and the registry entry', () => {
    const home = dir('repo');
    const created = registry.selectOrCreateEntry({ home });
    expect([created.name, created.home]).toEqual(['repo', home]);
    expect(JSON.parse(fs.readFileSync(workspaceFilePath(home), 'utf8'))).toEqual({ projects: [], plugins: [] });
    expect(fs.readFileSync(path.join(home, '.claude4spec', '.gitignore'), 'utf8')).toBe('local/\n');
    // The same home again: the same entry, no second one.
    expect(registry.selectOrCreateEntry({ home }).name).toBe('repo');
    expect(stored()).toHaveLength(1);
  });

  it('[section:qglsgonq] --port overrides and persists the selected entry\'s defaultPort whatever selected it; another entry\'s port is refused', () => {
    registry.selectOrCreateEntry({ name: 'a', port: 4600 });
    const home = dir('repo');
    expect(registry.selectOrCreateEntry({ home, port: 4700 }).defaultPort).toBe(4700);
    expect(registry.selectOrCreateEntry({ home, port: 4701 }).defaultPort).toBe(4701);
    expect(registry.selectOrCreateEntry({ global: true, port: 4800 }).defaultPort).toBe(4800);
    expect(codeOf(() => registry.selectOrCreateEntry({ home, port: 4600 }))).toBe('PORT_TAKEN_BY_WORKSPACE');
    expect(stored().map((w) => [w.name, w.defaultPort])).toEqual([
      ['a', 4600],
      ['repo', 4701],
      ['default', 4800],
    ]);
  });

  it('[section:qglsgonq] --cwd under the workspace the walk-up to the repository root found is refused CWD_INSIDE_HOME; a project directory CWD_IS_PROJECT with the --global hint', () => {
    const home = dir('repo');
    const sub = dir('repo', 'svc');
    const err = (() => {
      try {
        registry.selectOrCreateEntry({ cwd: sub, enclosingHome: home });
      } catch (e) {
        return e as WorkspaceSelectionError;
      }
      throw new Error('expected a refusal');
    })();
    expect([err.code, err.hint]).toEqual(['CWD_INSIDE_HOME', `pass --cwd ${home}`]);

    const project = dir('proj');
    fs.mkdirSync(path.join(project, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(project, '.claude4spec', 'config.json'), '{}');
    try {
      registry.selectOrCreateEntry({ cwd: project });
      throw new Error('expected a refusal');
    } catch (e) {
      expect((e as WorkspaceSelectionError).code).toBe('CWD_IS_PROJECT');
      expect((e as WorkspaceSelectionError).hint).toContain('--global');
    }
    expect(stored()).toEqual([]);
  });

  it('[section:m31wsel01] the walk-ups stop at the bound they are given, and go to the file-system root without one', () => {
    const outer = dir('outer');
    fs.mkdirSync(path.join(outer, '.claude4spec'), { recursive: true });
    fs.writeFileSync(workspaceFilePath(outer), '{}');
    fs.writeFileSync(path.join(outer, '.claude4spec', 'config.json'), '{}');
    const inner = dir('outer', 'inner', 'deep');
    const bound = path.join(outer, 'inner');

    expect(findWorkspaceHomeUp(inner)).toBe(outer);
    expect(findWorkspaceHomeUp(inner, bound)).toBeNull();
    expect(findProjectDirUp(inner)).toBe(outer);
    expect(findProjectDirUp(inner, bound)).toBeNull();
    expect(ancestorsUpTo(inner, bound)).toEqual([inner, bound]);
    // The bound compared by real path: a symlinked spelling of it stops the walk too.
    const link = path.join(tmp, 'link');
    fs.symlinkSync(bound, link);
    expect(ancestorsUpTo(inner, link)).toEqual([inner, bound]);
  });
});
