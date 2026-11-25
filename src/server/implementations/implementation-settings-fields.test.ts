/**
 * 2.1.103 — M65 `Project Settings (L17) > Plik konfiguracyjny` (`8chskqxk`):
 * the keys `implementation.gates` / `.review` / `.maxRounds` — their rows in
 * the field registry, their defaults, their validation through PATCH /config,
 * and their absence in a project without `code-write` (M65 `kku0ujzx`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { configRouter } from '../routes/config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir } from '../workspace/bootstrap.js';
import { configPath, normalizeImplementationConfig, readConfig } from '../config.js';

const KEYS = ['implementation.gates', 'implementation.review', 'implementation.maxRounds'];

describe('M65 L17 — the `implementation.*` rows (2.1.103)', () => {
  it('[section:8chskqxk] three rows: enum none|wave|unit default none, boolean default true, integer default 3; per-operation, no resume lock, API-writable, requiring `code-write`', () => {
    const rows = KEYS.map((k) => STATIC_FIELD_REGISTRY.get(k)!);
    expect(rows.map((r) => [r.key, r.type, r.default, r.effect, r.resumeLock, r.apiWritable, r.requires])).toEqual([
      ['implementation.gates', { enum: ['none', 'wave', 'unit'] }, 'none', 'per-operation', false, true, ['code-write']],
      ['implementation.review', 'boolean', true, 'per-operation', false, true, ['code-write']],
      ['implementation.maxRounds', 'integer', 3, 'per-operation', false, true, ['code-write']],
    ]);
    expect(STATIC_FIELD_REGISTRY.resumeLockedKeys()).not.toEqual(expect.arrayContaining(KEYS));
    expect(STATIC_FIELD_REGISTRY.contextRebuildKeys()).not.toEqual(expect.arrayContaining(KEYS));
  });

  it('[section:kku0ujzx] the keys exist only in a project with `code-write`: the Codebase type has them, every other host type does not', () => {
    for (const entry of hostProjectTypeRegistry().list()) {
      const inactive = STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(entry.capabilities));
      for (const k of KEYS) expect(inactive.includes(k), `${entry.slug}/${k}`).toBe(entry.slug !== 'codebase');
    }
    // `code-root` alone is not enough.
    expect(STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['code-root']))).toEqual(expect.arrayContaining(KEYS));
  });

  it('[section:8chskqxk] the normalizer applies the defaults key by key — what a new implementation copies into its `settings`', () => {
    expect(normalizeImplementationConfig({})).toEqual({ gates: 'none', review: true, maxRounds: 3 });
    expect(normalizeImplementationConfig({ implementation: { review: false } })).toEqual({ gates: 'none', review: false, maxRounds: 3 });
    expect(normalizeImplementationConfig({ implementation: { gates: 'unit', maxRounds: 7 } })).toEqual({ gates: 'unit', review: true, maxRounds: 7 });
  });

  it('[section:8chskqxk] a hand-edited `implementation.maxRounds` outside 1..10 falls back to the default, so a new implementation\'s file still parses', () => {
    expect(normalizeImplementationConfig({ implementation: { maxRounds: 0 } }).maxRounds).toBe(3);
    expect(normalizeImplementationConfig({ implementation: { maxRounds: 50 } }).maxRounds).toBe(3);
    expect(normalizeImplementationConfig({ implementation: { maxRounds: -2 } }).maxRounds).toBe(3);
    expect(normalizeImplementationConfig({ implementation: { maxRounds: 1 } }).maxRounds).toBe(1);
    expect(normalizeImplementationConfig({ implementation: { maxRounds: 10 } }).maxRounds).toBe(10);
  });
});

describe('M65 L17 — GET / PATCH /config with `implementation.*` (2.1.103)', () => {
  let dir: string;
  let cwd: string;
  let caps: ReadonlySet<string>;
  const app = (capabilities: ReadonlySet<string>) =>
    express()
      .use(express.json())
      .use(
        configRouter({
          cwd,
          skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
          capabilities: capabilities as never,
        }),
      );

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-settings-')));
    cwd = path.join(dir, 'repo');
    fs.mkdirSync(cwd, { recursive: true });
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    caps = activateProjectDir(registry, ws, cwd, { inputType: 'codebase' }).type.capabilities;
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:8chskqxk] a Codebase project answers the keys with their defaults, saves valid values to the file and refuses out-of-rule ones', async () => {
    expect(caps.has('code-write')).toBe(true);
    const got = await request(app(caps)).get('/config');
    expect(got.status).toBe(200);
    expect(got.body.implementation).toEqual({ gates: 'none', review: true, maxRounds: 3 });

    const saved = await request(app(caps)).patch('/config').send({ implementation: { gates: 'wave', maxRounds: 10 } });
    expect(saved.status).toBe(200);
    const file = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as { implementation?: unknown };
    expect(file.implementation).toEqual({ gates: 'wave', maxRounds: 10 });
    // A later save of one key keeps the other.
    expect((await request(app(caps)).patch('/config').send({ implementation: { review: false } })).status).toBe(200);
    expect(normalizeImplementationConfig(readConfig(cwd))).toEqual({ gates: 'wave', review: false, maxRounds: 10 });
    expect((await request(app(caps)).get('/config')).body.implementation).toEqual({ gates: 'wave', review: false, maxRounds: 10 });

    for (const [body, field] of [
      [{ implementation: { gates: 'always' } }, 'implementation.gates'],
      [{ implementation: { review: 'yes' } }, 'implementation.review'],
      [{ implementation: { maxRounds: 0 } }, 'implementation.maxRounds'],
      [{ implementation: { maxRounds: 11 } }, 'implementation.maxRounds'],
      [{ implementation: { maxRounds: 2.5 } }, 'implementation.maxRounds'],
    ] as const) {
      const res = await request(app(caps)).patch('/config').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.details.field).toBe(field);
    }
    // Nothing of the refused saves reached the file.
    expect(normalizeImplementationConfig(readConfig(cwd))).toEqual({ gates: 'wave', review: false, maxRounds: 10 });
  });

  it('[section:kku0ujzx] a project without `code-write` does not have the keys: GET does not answer them and PATCH skips them', async () => {
    const without = projectCapabilitySet(['code-root']);
    const got = await request(app(without)).get('/config');
    expect(got.status).toBe(200);
    expect(got.body).not.toHaveProperty('implementation');
    const res = await request(app(without)).patch('/config').send({ implementation: { gates: 'unit' } });
    expect(res.status).toBe(200);
    const file = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as { implementation?: unknown };
    expect(file.implementation).toBeUndefined();
  });
});
