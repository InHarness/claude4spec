/**
 * 2.2.8 (M01 `qp426hfl` step 3, M77 `m5rt1n64`, M26 `hozcm4w5`; brief §2.3,
 * criteria 2.7-12a / 2.7-12b) — the step `5 → 6` as the ACTIVATION runs it:
 * `activateProjectDir` migrates a v5 file before it validates it, with the
 * project's real id and the `skill.uses` names resolved against the workspace
 * through `listExposedProjects` (`v6MigrationInput`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateConfigToV6 } from '../config.js';
import { WorkspaceRegistry } from './registry.js';
import { activateProjectDir } from './bootstrap.js';
import { v6MigrationInput } from './config-v6-input.js';

const configFile = (cwd: string) => path.join(cwd, '.claude4spec', 'config.json');
const writeRaw = (cwd: string, cfg: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(configFile(cwd)), { recursive: true });
  fs.writeFileSync(configFile(cwd), JSON.stringify(cfg, null, 2) + '\n');
};
const onDisk = (cwd: string) => JSON.parse(fs.readFileSync(configFile(cwd), 'utf8')) as Record<string, unknown>;
const spyWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

describe('activation migrates a v5 config to v6 before validating it (2.2.8)', () => {
  let dir: string;
  let warn: ReturnType<typeof spyWarn>;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-activate-v6-')));
    warn = spyWarn();
  });
  afterEach(() => {
    warn.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const messages = () => warn.mock.calls.map(([m]) => String(m));

  it('[ac:2.7-12a] [ac:2.7-12b] activating a v5 Codebase project writes the #spec-projects entries in list order, then the skills:read entry of the resolved name, skips the unresolved one with a warning and removes the legacy keys', () => {
    const provider = path.join(dir, 'billing');
    writeRaw(provider, {
      $schemaVersion: 6,
      name: 'billing',
      projectType: 'skill',
      skill: { name: 'billing-rules', description: 'Billing rules' },
    });
    const cwd = path.join(dir, 'repo');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    writeRaw(cwd, {
      $schemaVersion: 5,
      name: 'repo',
      projectType: 'codebase',
      roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }],
      code: { specProjects: ['spec-b', 'spec-a'] },
      skill: { uses: ['ghost', 'billing-rules'], contextTypes: ['chat'] },
      onboardingCompleted: true,
    });

    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const providerId = registry.registerProject(ws, provider, 'skill').id;
    const ownId = registry.registerProject(ws, cwd, 'codebase').id;
    const view = registry.getWorkspace(ws.name)!;
    expect(view.projects.map((p) => p.id)).toEqual([providerId, ownId]);

    activateProjectDir(registry, view, cwd, { copyType: 'codebase' });

    const raw = onDisk(cwd);
    expect(raw.$schemaVersion).toBe(6);
    expect(raw).not.toHaveProperty('code');
    expect(raw).not.toHaveProperty('skill');
    const access = raw.access as Record<string, unknown>;
    expect(Object.keys(access)).toEqual(['spec-b', 'spec-a', providerId]);
    expect(access['spec-b']).toEqual({ allow: ['releases:read', 'patches:write'] });
    expect(access['spec-a']).toEqual({ allow: ['releases:read', 'patches:write'] });
    expect(access[providerId]).toEqual({ allow: ['skills:read'] });
    const keys = Object.keys(raw);
    expect(keys.indexOf('access')).toBe(keys.indexOf('onboardingCompleted') - 1);
    expect(messages().some((m) => m.includes('"ghost"') && m.includes('skipped'))).toBe(true);
    expect(messages().some((m) => m.includes('"billing-rules"'))).toBe(false);
  });

  it('[section:m5rt1n64] a skill.uses name the project exposes itself resolves to its own id and is skipped silently — no entry, no "no project exposes" warning', () => {
    const cwd = path.join(dir, 'mine');
    writeRaw(cwd, {
      $schemaVersion: 5,
      name: 'mine',
      projectType: 'skill',
      skill: { name: 'own-skill', description: 'Mine', uses: ['own-skill'] },
    });
    const projects = [{ id: 'me', cwd, projectType: 'skill' }];

    expect(migrateConfigToV6(cwd, v6MigrationInput('me', () => projects)).migrated).toBe(true);

    const raw = onDisk(cwd);
    expect(raw).not.toHaveProperty('access');
    expect(raw.skill).toEqual({ name: 'own-skill', description: 'Mine' });
    expect(messages().some((m) => m.includes('"own-skill"'))).toBe(false);
  });
});
