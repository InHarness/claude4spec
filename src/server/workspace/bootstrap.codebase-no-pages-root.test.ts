/**
 * 2.1.89 (M61 `9uti5l4s` «Projekt tego typu nie ma stron», `2zv0u219`; M50
 * page-tree slot) — a Codebase project has no user root: its `config.json`
 * gets no `roots[]` (not at activation, not by the v4 migration on a later
 * activation), a missing `roots[]` is no pending migration, no `pages/`
 * directory is created, and its root registry carries no root of kind `pages`
 * — the loader's default base root never reaches it. A `spec` project keeps
 * its base root unchanged (control).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configMigrationPending, readConfig } from '../config.js';
import { CODEBASE_PROJECT_TYPE } from '../project-types/entries.js';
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

  it('[section:2zv0u219] re-activating a Codebase project whose `config.json` has no `roots` leaves the file without `roots`; no migration is pending', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    expect('roots' in rawConfig(cwd)).toBe(false);
    expect(configMigrationPending(cwd, { pages: false })).toBe(false);

    activateProjectDir(registry, ws, cwd, {});
    const raw = rawConfig(cwd);
    expect('roots' in raw).toBe(false);
    expect(raw.projectType).toBe('codebase');
    expect(configMigrationPending(cwd, { pages: false })).toBe(false);
    // Without the type's answer the same file reads as a pages project's pending synthesis.
    expect(configMigrationPending(cwd)).toBe(true);
    expect(fs.existsSync(path.join(cwd, 'pages'))).toBe(false);
  });

  it('[section:9uti5l4s] the registry of a Codebase project carries no root of kind `pages` — only the system roots and `sources`', () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    const capabilities = new Set(CODEBASE_PROJECT_TYPE.capabilities);
    // The loader still fills its default base root in…
    expect(readConfig(cwd).roots.map((r) => r.id)).toEqual(['pages']);
    // …which the gate keeps out of the registry.
    const roots = new RootRegistry(userRootsFor(readConfig(cwd).roots, capabilities), { capabilities }).list();
    expect(roots.filter((r) => r.kind === 'pages')).toEqual([]);
    expect(roots.map((r) => r.id)).toContain('sources');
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
