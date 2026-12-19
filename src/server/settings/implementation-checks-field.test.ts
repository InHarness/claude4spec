/**
 * 2.1.109 — `implementation.checks`: its row in the field registry, its
 * default, its rule, and its absence in a project that does not admit brief
 * implementation (`sources` + `commands` + `briefs`; M65 `kku0ujzx`).
 *
 * 2.1.129 (M65 `t7fw7nwq`, M63 `kxc054ww`): the module's `Project Settings (L17)`
 * section is gone — `implementation.gates`, `.review`, `.maxRounds` and
 * `planExecution.*` are no project settings any more; the templates declare
 * `gates`, `review` and `maxRounds`, chosen when a run starts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { STATIC_FIELD_REGISTRY } from './registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { configRouter } from '../routes/config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir } from '../workspace/bootstrap.js';
import { configPath, normalizeImplementationConfig, readConfig } from '../config.js';
import { implementationChecksError } from '../../shared/implementations.js';

const GONE = ['implementation.gates', 'implementation.review', 'implementation.maxRounds', 'planExecution.review', 'planExecution.maxRounds'];

describe('M65 / M63 — no project settings of the workflow templates (2.1.129)', () => {
  it('[section:t7fw7nwq] [section:kxc054ww] the field registry has no `implementation.gates|review|maxRounds` nor `planExecution.*`', () => {
    for (const key of GONE) expect(STATIC_FIELD_REGISTRY.get(key), key).toBeUndefined();
  });

  it('[section:t7fw7nwq] the normalizer answers only `checks`', () => {
    expect(normalizeImplementationConfig({})).toEqual({ checks: [] });
  });
});

describe('M65 — the `implementation.checks` row (2.1.109)', () => {
  it('`implementation.checks`: a list of { name, run, timeoutSeconds }, default [], per-operation, no resume lock, NOT API-writable, requiring `sources` + `commands` + `briefs` (2.2.8; `code-write` is gone)', () => {
    const row = STATIC_FIELD_REGISTRY.get('implementation.checks')!;
    expect([row.type, row.default, row.effect, row.resumeLock, row.apiWritable, row.requires]).toEqual([
      'object',
      [],
      'per-operation',
      false,
      false,
      ['sources', 'commands', 'briefs'],
    ]);
    expect(STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['sources']))).toContain('implementation.checks');
  });

  it('the checks rule: `name` unique and non-empty, `run` non-empty, `timeoutSeconds` 1..3600', () => {
    const ok = (v: unknown) => implementationChecksError(v) === null;
    expect(ok([])).toBe(true);
    expect(ok([{ name: 'test', run: 'npm test', timeoutSeconds: 600 }, { name: 'lint', run: 'npm run lint', timeoutSeconds: 1 }])).toBe(true);
    expect(ok([{ name: 'max', run: 'x', timeoutSeconds: 3600 }])).toBe(true);
    for (const bad of [
      {},
      'npm test',
      [null],
      [{ run: 'x', timeoutSeconds: 5 }],
      [{ name: '', run: 'x', timeoutSeconds: 5 }],
      [{ name: '  ', run: 'x', timeoutSeconds: 5 }],
      [{ name: 'a', run: '', timeoutSeconds: 5 }],
      [{ name: 'a', timeoutSeconds: 5 }],
      [{ name: 'a', run: 'x' }],
      [{ name: 'a', run: 'x', timeoutSeconds: 0 }],
      [{ name: 'a', run: 'x', timeoutSeconds: 3601 }],
      [{ name: 'a', run: 'x', timeoutSeconds: 1.5 }],
      [
        { name: 'a', run: 'x', timeoutSeconds: 5 },
        { name: 'a', run: 'y', timeoutSeconds: 5 },
      ],
    ]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
    const row = STATIC_FIELD_REGISTRY.get('implementation.checks')!;
    expect(row.validate!([{ name: 'a', run: 'x', timeoutSeconds: 0 }], {} as never)).toMatchObject({ ok: false });
    expect(row.validate!([{ name: 'a', run: 'x', timeoutSeconds: 5 }], {} as never)).toEqual({ ok: true });
  });

  it('[ac:ac-przy-pustym-implementation-checks-uni] the normalizer copies the checks in file order; absent means []', () => {
    const checks = [
      { name: 'test', run: 'npm test', timeoutSeconds: 600 },
      { name: 'lint', run: 'npm run lint', timeoutSeconds: 120 },
    ];
    expect(normalizeImplementationConfig({ implementation: { checks } }).checks).toEqual(checks);
    expect(normalizeImplementationConfig({ implementation: { checks } }).checks).not.toBe(checks);
    expect(normalizeImplementationConfig({ implementation: {} }).checks).toEqual([]);
  });
});

describe('M65 — GET / PATCH /config with `implementation.checks`', () => {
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

  it('[section:t7fw7nwq] a Codebase project answers `implementation` with `checks` alone', async () => {
    expect(['sources', 'commands', 'briefs'].every((s) => caps.has(s))).toBe(true);
    const got = await request(app(caps)).get('/config');
    expect(got.status).toBe(200);
    expect(got.body.implementation).toEqual({ checks: [] });
    expect(got.body).not.toHaveProperty('planExecution');
  });

  it('`implementation.checks` is read from the file, answered by GET and dropped from PATCH', async () => {
    const checks = [{ name: 'test', run: 'npm test', timeoutSeconds: 600 }];
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    const before = fs.existsSync(configPath(cwd)) ? (JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>) : {};
    fs.writeFileSync(configPath(cwd), JSON.stringify({ ...before, implementation: { checks } }, null, 2));

    expect(normalizeImplementationConfig(readConfig(cwd)).checks).toEqual(checks);
    expect((await request(app(caps)).get('/config')).body.implementation.checks).toEqual(checks);

    // Not API-writable: a PATCH carrying it changes nothing of it.
    const res = await request(app(caps))
      .patch('/config')
      .send({ implementation: { checks: [{ name: 'evil', run: 'rm -rf /', timeoutSeconds: 1 }] } });
    expect(res.status).toBe(200);
    expect(normalizeImplementationConfig(readConfig(cwd)).checks).toEqual(checks);
  });

  it('a hand-edited `implementation.checks` that breaks its rule is refused when the file is read', () => {
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    const before = fs.existsSync(configPath(cwd)) ? (JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>) : {};
    fs.writeFileSync(
      configPath(cwd),
      JSON.stringify({ ...before, implementation: { checks: [{ name: 'slow', run: 'npm test', timeoutSeconds: 7200 }] } }, null, 2),
    );
    expect(() => readConfig(cwd)).toThrow(/implementation\.checks\[0\]\.timeoutSeconds/);
  });

  it('[section:kku0ujzx] a project without brief implementation (`sources` alone) does not have the key: GET does not answer it', async () => {
    const without = projectCapabilitySet(['sources']);
    const got = await request(app(without)).get('/config');
    expect(got.status).toBe(200);
    expect(got.body).not.toHaveProperty('implementation');
  });
});
