/**
 * 2.1.77 — M26 `ournm78e`: the GET/PATCH /config answer carries ACTIVE keys only.
 * An inactive key is stripped at its RESPONSE path, which is not always its file
 * path: `onboardingCompleted` lies at the file's top level but is answered as
 * `onboarding.completed`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { configPath } from '../config.js';
import { configRouter, responsePath, stripInactiveKeys } from './config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { fieldPath, getPath, hasPath } from '../settings/field-registry.js';
import { installInactiveConfigKeys } from '../settings/inactive-config-keys.js';
import { hostProjectTypeRegistry, typeItemsOf } from '../project-types/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';

describe('GET /config — inactive keys stripped by response path (2.1.77, M26)', () => {
  let dir: string;
  const app = () =>
    express()
      .use(express.json())
      .use(configRouter({ cwd: dir, skillRegistry: { isSelectable: () => true } as unknown as SkillRegistry }));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-inactive-'));
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ $schemaVersion: 4, name: 'X', description: 'D', onboardingCompleted: true }, null, 2) + '\n',
    );
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('maps the non-mirrored file key onboardingCompleted to the response path onboarding.completed', async () => {
    const decl = STATIC_FIELD_REGISTRY.get('onboardingCompleted')!;
    expect(decl).toBeDefined();
    const body = (await request(app()).get('/config')).body as Record<string, unknown>;
    // The file path is not where the response carries the value…
    expect(hasPath(body, fieldPath(decl))).toBe(false);
    // …the response path is.
    expect(responsePath('onboardingCompleted', STATIC_FIELD_REGISTRY)).toEqual(['onboarding', 'completed']);
    expect(getPath(body, responsePath('onboardingCompleted', STATIC_FIELD_REGISTRY))).toBe(true);
  });

  it('an inactive onboardingCompleted is not returned, and a mirrored inactive key is stripped too', async () => {
    const body = (await request(app()).get('/config')).body as Record<string, unknown>;
    expect(getPath(body, ['onboarding', 'completed'])).toBe(true);
    expect(body.description).toBe('D');

    stripInactiveKeys(body, ['onboardingCompleted', 'description'], STATIC_FIELD_REGISTRY);

    expect(hasPath(body, ['onboarding', 'completed'])).toBe(false);
    expect(hasPath(body, ['description'])).toBe(false);
    // Active keys stay as they were.
    expect(body.name).toBe('X');
  });

  it('a mount without a capability set reports the posture of the ungated roots: no `sources` root, no hard-sandbox requirement (codebase-type rev-0002)', async () => {
    const body = (await request(app()).get('/config')).body as { agent: Record<string, unknown> };
    // 2.1.167 (M05 `gb3hn349`, dto `app-config-response`): the response carries no
    // hard-sandbox requirement at all — no turn switches the hard sandbox on.
    expect('hardSandboxRequired' in body.agent).toBe(false);
    expect('hardSandbox' in body.agent).toBe(false);
    // A Codebase set (base on the deny-list, a row keeping a built-in group) neither.
    const withCodeRoot = express()
      .use(express.json())
      .use(
        configRouter({
          cwd: dir,
          skillRegistry: { isSelectable: () => true } as unknown as SkillRegistry,
          capabilities: new Set(['sources', 'briefs']) as never,
        }),
      );
    const cb = (await request(withCodeRoot).get('/config')).body;
    expect('hardSandboxRequired' in cb.agent).toBe(false);
    expect('hardSandbox' in cb.agent).toBe(false);
  });

  it('2.1.167 (M05 `gb3hn349`): base on the deny-list but no registry row keeping a built-in group → no hardSandboxRequired', async () => {
    // The subject `sources` alone puts the `sources` root (dir `.`) on the deny-list, but
    // its registry keeps only rows with `Grupy wbudowane: —` (`code_reader`) —
    // every turn of the project is exempt from the requirement.
    const onlyCodeRoot = express()
      .use(express.json())
      .use(
        configRouter({
          cwd: dir,
          skillRegistry: { isSelectable: () => true } as unknown as SkillRegistry,
          capabilities: new Set(['sources']) as never,
        }),
      );
    const body = (await request(onlyCodeRoot).get('/config')).body;
    expect('hardSandboxRequired' in body.agent).toBe(false);
    expect('hardSandbox' in body.agent).toBe(false);
  });

  it('2.1.167 (dto `app-config-response`): agent.hardSandboxRequired is not a field — PATCH ignores it', async () => {
    const res = await request(app()).patch('/config').send({ agent: { hardSandboxRequired: true } });
    expect(res.status).toBe(200);
    expect('hardSandboxRequired' in res.body.agent).toBe(false);
    const file = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { agent?: Record<string, unknown> };
    expect(file.agent && 'hardSandboxRequired' in file.agent).toBeFalsy();
  });

  it('a mirrored nested key is answered at its file path', () => {
    expect(responsePath('agent.allowedPaths', STATIC_FIELD_REGISTRY)).toEqual(['agent', 'allowedPaths']);
    const body: Record<string, unknown> = { agent: { allowedPaths: ['a'], disallowedPaths: [] } };
    stripInactiveKeys(body, ['agent.allowedPaths'], STATIC_FIELD_REGISTRY);
    expect(body).toEqual({ agent: { disallowedPaths: [] } });
  });
});

/**
 * 2.2.8 — M26 `ournm78e`, `hozcm4w5`: a key whose declarant requires a subject
 * or a switch the project's Capability Model lacks is skipped by PATCH without
 * an error, like any field outside the writable list; its value in the file
 * stays untouched, byte for byte, and the read does not return it.
 */
describe('PATCH /config — a key of a missing subject or switch (2.2.8, M26 `ournm78e`)', () => {
  let dir: string;
  const capsOf = (type: string) => projectCapabilitySet(typeItemsOf(hostProjectTypeRegistry().get(type)!));
  const app = (type: string) =>
    express()
      .use(express.json())
      .use(
        configRouter({
          cwd: dir,
          skillRegistry: { isSelectable: () => true } as unknown as SkillRegistry,
          capabilities: capsOf(type),
        }),
      );
  const writeFile = (content: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(content, null, 2) + '\n');
  };
  const fileJson = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
  const CODE_ROOT = { id: 'code', name: 'code', dir: '.', kind: 'sources' };

  beforeAll(() => {
    installInactiveConfigKeys();
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-missing-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the premises: `codebase` lacks the subject `pages`, `spec` lacks the switch `skill-exposure`', () => {
    expect(capsOf('codebase').has('pages')).toBe(false);
    expect(capsOf('spec').has('pages')).toBe(true);
    expect(capsOf('spec').has('skill-exposure')).toBe(false);
    expect(capsOf('skill').has('skill-exposure')).toBe(true);
    expect(STATIC_FIELD_REGISTRY.get('language')!.requires).toEqual(['pages']);
    expect(STATIC_FIELD_REGISTRY.get('skill.name')!.requires).toEqual(['skill-exposure']);
  });

  it('a key of a missing SUBJECT (`language`, subject `pages`, in a `codebase` project): success, file value unchanged, not returned', async () => {
    writeFile({ $schemaVersion: 6, projectType: 'codebase', name: 'Code', roots: [CODE_ROOT], language: 'pl' });
    const before = fileJson();
    const res = await request(app('codebase')).patch('/config').send({ language: 'en', description: 'Saved' });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('language');
    const after = fileJson();
    // The active key was written…
    expect(after.description).toBe('Saved');
    // …the key of the missing subject was skipped, its value as before.
    expect(after.language).toBe('pl');
    expect(JSON.stringify(after.language)).toBe(JSON.stringify(before.language));
  });

  it('a PATCH carrying ONLY a key of a missing subject succeeds and changes nothing of that key', async () => {
    writeFile({ $schemaVersion: 6, projectType: 'codebase', name: 'Code', roots: [CODE_ROOT], language: 'pl' });
    const res = await request(app('codebase')).patch('/config').send({ language: 'not-a-language' });
    // Not validated: an invalid value of an inactive key is no error either.
    expect(res.status).toBe(200);
    expect(fileJson().language).toBe('pl');
  });

  it('a key of a missing SWITCH (`skill.*`, switch `skill-exposure`, in a `spec` project): success, file value unchanged, not returned', async () => {
    const skill = { name: 'kept-name', description: 'Kept', entry: 'index.md' };
    writeFile({ $schemaVersion: 6, projectType: 'spec', name: 'Spec', skill });
    const before = fileJson();
    const res = await request(app('spec'))
      .patch('/config')
      .send({ skill: { name: 'other-name', description: 'Other', entry: 'nowhere.md' }, description: 'Saved' });
    expect(res.status).toBe(200);
    expect(getPath(res.body, ['skill', 'name'])).toBeUndefined();
    expect(getPath(res.body, ['skill', 'description'])).toBeUndefined();
    expect(getPath(res.body, ['skill', 'entry'])).toBeUndefined();
    const after = fileJson();
    expect(after.description).toBe('Saved');
    expect(after.skill).toEqual(skill);
    expect(JSON.stringify(after.skill)).toBe(JSON.stringify(before.skill));
  });

  it('the same switch key in a project that HAS the switch is written (the contrast)', async () => {
    writeFile({ $schemaVersion: 6, projectType: 'skill', name: 'Skill', skill: { name: 'kept-name' } });
    const res = await request(app('skill')).patch('/config').send({ skill: { name: 'other-name' } });
    expect(res.status).toBe(200);
    expect(getPath(fileJson(), ['skill', 'name'])).toBe('other-name');
    expect(getPath(res.body, ['skill', 'name'])).toBe('other-name');
  });
});
