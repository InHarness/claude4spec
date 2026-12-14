import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceRegistry } from './registry.js';
import { bootstrapFixture } from '../../../tests/helpers/bootstrap-fixture.js';
import { configPath } from '../config.js';

/**
 * 0.2.8 — the repair must survive the REAL boot order.
 *
 * `migrateConfigToV4` is well covered in config.test.ts, but every case there
 * calls it directly. That is exactly the blind spot this file exists for:
 * `bootstrapProject` used to call the VALIDATING `loadOrCreateConfig` first, so
 * on the incomplete-`roots[]` configs the repair is for, the load threw and the
 * repair never ran — green unit tests over a function nothing could reach.
 */
describe('bootstrapProject — config migrations run before the validating load', () => {
  let dir: string;
  let cwd: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-boot-order-'));
    cwd = path.join(dir, 'project');
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const boot = () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    return bootstrapFixture(registry, ws, cwd);
  };

  const writeConfigFile = (cfg: Record<string, unknown>) =>
    fs.writeFileSync(configPath(cwd), JSON.stringify(cfg, null, 2));

  const readConfigFile = () => JSON.parse(fs.readFileSync(configPath(cwd), 'utf8'));

  // 2.1.8: legacy per-root flags are unknown fields — the project opens, the
  // parsed roots carry exactly their own fields, and the file is not rewritten.
  it('opens a project whose roots[] carries the pre-2.1.8 per-root flags', () => {
    const legacyRoot = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true, releasable: true, sectionIndexed: true, referenceValidated: true, sidebar: 'accordion' };
    writeConfigFile({ $schemaVersion: 5, name: 'Legacy', roots: [legacyRoot] });

    let result!: ReturnType<typeof boot>;
    expect(() => { result = boot(); }).not.toThrow();
    expect(result.config.roots).toEqual([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    // Not materialized, not stripped — left in the file as it was.
    expect(readConfigFile().roots[0]).toEqual(legacyRoot);
  });

  // 2.1.111 (M28 `vlxf9jw8`): the migrations never write `git.enabled` and a
  // file carrying it (or the older `syncCommitOnRelease`) is not rewritten.
  it('[ac:ac-m28-config-git-enabled-nie-przepisany] a real bootstrap leaves a config.json carrying git.enabled / git.syncCommitOnRelease byte-for-byte', () => {
    writeConfigFile({
      $schemaVersion: 5,
      name: 'Legacy',
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      git: { enabled: false, syncCommitOnRelease: true },
    });
    const before = fs.readFileSync(configPath(cwd), 'utf8');

    const result = boot();

    expect(fs.readFileSync(configPath(cwd), 'utf8')).toBe(before);
    expect('git' in result.config).toBe(false);
  });

  it('still bootstraps a fresh project (no config.json) unchanged', () => {
    fs.rmSync(path.join(cwd, '.claude4spec'), { recursive: true, force: true });
    const result = boot();
    expect(result.configCreated).toBe(true);
    expect(readConfigFile().roots.find((r: { id: string }) => r.id === 'pages')).toBeTruthy();
  });
});
