/**
 * 2.1.89 (M61 `9uti5l4s` «Projekt tego typu nie ma stron», `2zv0u219`; M50
 * page-tree slot) — a Codebase project has no root of kind `pages`: no `pages/`
 * directory is created, and its root registry carries no root of kind `pages`.
 * 2.1.169 (M01 `v878dqht`): its `config.json` gets the code root
 * `{ id: code, name: Code, dir: ., kind: sources }` at activation, which a later
 * activation leaves as it is (no migration pending). A `spec` project keeps its
 * base root unchanged (control).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configMigrationPending, readConfig } from '../config.js';
import { CODEBASE_PROJECT_TYPE } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';
import { userRootsFor } from '../project-types/resolve.js';
import { RootRegistry } from '../roots/registry.js';
import { WorkspaceRegistry } from './registry.js';
import { activateProjectDir } from './bootstrap.js';

const rawConfig = (cwd: string) =>
  JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as Record<string, unknown>;

describe('a Codebase project has no `pages` root (2.1.89)', () => {
  let dir: string;
  let cwd: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-codebase-roots-')));
    cwd = path.join(dir, 'repo');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const x = 1;\n');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:2zv0u219] re-activating a Codebase project leaves its `roots` — the one code root — as they are; no migration is pending', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    const codeRoot = { id: 'code', name: 'Code', dir: '.', kind: 'sources' };
    expect(rawConfig(cwd).roots).toEqual([codeRoot]);
    expect(configMigrationPending(cwd, { pages: false })).toBe(false);

    activateProjectDir(registry, ws, cwd, {});
    const raw = rawConfig(cwd);
    expect(raw.roots).toEqual([codeRoot]);
    expect(raw.projectType).toBe('codebase');
    expect(configMigrationPending(cwd, { pages: false })).toBe(false);
    expect(fs.existsSync(path.join(cwd, 'pages'))).toBe(false);
  });

  it('[section:9uti5l4s] the registry of a Codebase project carries no root of kind `pages` — only the system roots and the code root of kind `sources`', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    const capabilities = new Set(typeItemsOf(CODEBASE_PROJECT_TYPE));
    // 2.1.169: the file holds the code root only — no base root of kind `pages`.
    expect(readConfig(cwd).roots.map((r) => [r.id, r.kind])).toEqual([['code', 'sources']]);
    const roots = new RootRegistry(userRootsFor(readConfig(cwd).roots, capabilities), { capabilities }).list();
    expect(roots.filter((r) => r.kind === 'pages')).toEqual([]);
    // 2.1.169 (M02 `l13model0`): the code root is the `roots[]` entry, of the kind its `kind` names.
    expect(roots.filter((r) => r.kind === 'sources').map((r) => [r.id, r.dir])).toEqual([['code', '.']]);
    expect(roots.map((r) => r.id)).not.toContain('sources');
  });

  it('control: a Specification project keeps its base `pages` root in the file and the registry', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType: 'spec' });
    expect(Array.isArray(rawConfig(cwd).roots)).toBe(true);
    const roots = new RootRegistry(userRootsFor(readConfig(cwd).roots, result.type.capabilities), {
      capabilities: result.type.capabilities,
    }).list();
    expect(roots.filter((r) => r.kind === 'pages').map((r) => r.id)).toEqual(['pages']);
    expect(fs.existsSync(path.join(cwd, 'pages'))).toBe(true);
  });
});
