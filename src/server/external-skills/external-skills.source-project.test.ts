/**
 * 2.1.99 — M22 «Projekt źródłowy specyfikacji» (`r1fh1q44`, `s5l2ulpz`,
 * `xu6wkpw8`, read table `8tvwx2ry`): the skills render for the SOURCE project
 * of the specification — the current project, or in a code project the first
 * assigned specification whose M64 status is neither `not-in-workspace` nor
 * `no-releases` (2.1.121) — never for the requesting project. 2.1.121
 * (`s5l2ulpz`): the set follows `briefs` of the CURRENT project, whose id the
 * context carries as `codebase`.
 *
 * Proven against real temporary project directories and a real workspace
 * registry (the resolver and the router as the project context wires them),
 * and once on a real Codebase project context built by the plugin-test harness.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceRegistry } from '../workspace/registry.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';
import { configPath } from '../config.js';
import { externalSkillsRouter } from '../routes/external-skills.js';
import { resolveSourceProject, sourceProjectResolver } from './source-project.js';
import * as service from './external-skills-service.js';
import {
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  capabilitiesOfProjectType,
  renderRefactorSkill,
  SPEC_CAPABILITIES,
} from './external-skills-service.js';
import type { ExternalSkillsListResponse } from './types.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

const CODEBASE_CAPS = capabilitiesOfProjectType('codebase')!;

/** Entry names and inflated contents of a ZIP, read from its central directory. */
function readZip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + compressed);
    out.set(name, (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function fetchZip(app: express.Express, url: string) {
  return request(app)
    .get(url)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
}

/** A workspace with one Codebase project and spec-side projects, all in real temp directories. */
describe('M22 source project in a Codebase project (2.1.99)', () => {
  let home: string;
  let dirs: string[];
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let codeDir: string;
  let codeId: string;
  let states: Map<string, ProjectBuildState>;

  const mkdir = (prefix: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `c4s-m22-src-${prefix}-`));
    dirs.push(d);
    return d;
  };
  /** A project directory with a `config.json` naming it, registered with the type's copy. */
  const addProject = (name: string, projectType?: string): string => {
    const dir = mkdir(name.toLowerCase().replace(/\W+/g, '-'));
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), JSON.stringify({ name, ...(projectType ? { projectType } : {}) }));
    return registry.registerProject(registry.getWorkspace(workspace.name) ?? workspace, dir, projectType).id;
  };
  // 2.2.8 (file v6): a spec project is an `access` entry with the `#spec-projects` package, in append order.
  const assign = (ids: string[]) =>
    writeAccess(Object.fromEntries(ids.map((id) => [id, { allow: ['releases:read', 'patches:write'] }])));
  const writeAccess = (access: Record<string, unknown>) =>
    fs.writeFileSync(
      configPath(codeDir),
      JSON.stringify({ $schemaVersion: 6, name: 'Shop Code', projectType: 'codebase', access }),
    );
  /** 2.2.8 (M22 `8tvwx2ry`): entries carrying `releases:read` alone — not the whole package. */
  const grantReleases = (ids: string[]) =>
    writeAccess(Object.fromEntries(ids.map((id) => [id, { allow: ['releases:read'] }])));
  const resolver = () =>
    sourceProjectResolver({
      registry,
      workspace,
      projectId: codeId,
      cwd: codeDir,
      capabilities: CODEBASE_CAPS,
      states: () => states,
    });
  const app = () =>
    express().use(
      externalSkillsRouter({ registry, workspace, projectId: codeId, capabilities: CODEBASE_CAPS, sourceProject: resolver() }),
    );

  beforeEach(() => {
    dirs = [];
    home = mkdir('home');
    registry = new WorkspaceRegistry(home);
    workspace = registry.selectOrCreate({ name: 'default' });
    codeDir = mkdir('code');
    fs.mkdirSync(path.dirname(configPath(codeDir)), { recursive: true });
    codeId = registry.registerProject(workspace, codeDir, 'codebase').id;
    assign([]);
    states = new Map();
  });

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it('[ac:ac-w-projekcie-codebase-bez-przypisanej] in a Codebase project without an assigned specification `GET /api/external-skills` returns an empty list', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ skills: [], sourceProject: null });
    // An assigned entry that is not a source (outside the workspace) changes nothing.
    assign(['ghost']);
    expect((await request(app()).get('/')).body).toEqual({ skills: [], sourceProject: null });
    // The selection has nothing to pick from: every slug is unknown.
    expect((await request(app()).get('/bundle?skills=spec-reader')).status).toBe(400);
  });

  it('[ac:ac-w-projekcie-codebase-z-przypisana-spe] in a Codebase project with an assigned specification with `briefs` `GET /api/external-skills` returns `c4s-workflow-implementer`', async () => {
    const shop = addProject('Shop Spec', 'spec');
    assign([shop]);
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    const body = res.body as ExternalSkillsListResponse;
    expect(body.skills.map((s) => s.name)).toContain('c4s-workflow-implementer');
    expect(body.skills.map((s) => s.name)).toEqual([
      'c4s-spec-reader',
      'c4s-brief-implementer',
      'c4s-refactor',
      'c4s-workflow-implementer',
    ]);
  });

  it('[ac:ac-w-projekcie-codebase-odpowiedz-listy] in a Codebase project the skill-list response carries `sourceProject.id` equal to the source project\'s `id`', async () => {
    const shop = addProject('Shop Spec', 'spec');
    assign([shop]);
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject).not.toBeNull();
    expect(body.sourceProject!.id).toBe(shop);
    expect(body.sourceProject!.id).not.toBe(codeId);
    // Not ready (no context) → the name comes from the spec project's config.json.
    expect(body.sourceProject!.name).toBe('Shop Spec');
  });

  it('[ac:ac-w-projekcie-codebase-z-dwiema-przypis] in a Codebase project with two assigned specifications the rendered skills address the specification by the `id` of the first', async () => {
    const first = addProject('First Spec', 'spec');
    const second = addProject('Second Spec', 'spec');
    assign([first, second]);
    const res = await fetchZip(app(), '/bundle?skills=spec-reader,brief-implementer');
    expect(res.status).toBe(200);
    const files = readZip(res.body as Buffer);
    expect([...files.keys()].sort()).toEqual(['c4s-brief-implementer/SKILL.md', 'c4s-spec-reader/SKILL.md']);
    // The reader knows the specification alone: every `--project` is the first entry.
    const reader = files.get('c4s-spec-reader/SKILL.md')!;
    const projects = [...reader.matchAll(/--project '([^']+)'/g)].map((m) => m[1]);
    expect(projects.length).toBeGreaterThan(0);
    expect(new Set(projects)).toEqual(new Set([first]));
    // 2.1.121 (`s5l2ulpz`): the implementer may address the codebase project too
    // (its brief commands), never the second specification.
    const implementer = files.get('c4s-brief-implementer/SKILL.md')!;
    const implementerProjects = new Set([...implementer.matchAll(/--project '([^']+)'/g)].map((m) => m[1]));
    for (const p of implementerProjects) expect([first, codeId]).toContain(p);
    expect(implementer).not.toContain(`--project '${second}'`);
  });

  it('[section:s5l2ulpz] the bundle\'s context carries `codebase` = the current Codebase project\'s id, next to the source project\'s `id`', async () => {
    const shop = addProject('Shop Spec', 'spec');
    assign([shop]);
    const spy = new Map<string, string>();
    const files = readZip((await fetchZip(app(), '/bundle')).body as Buffer);
    for (const [k, v] of files) spy.set(k, v);
    const expected = buildExternalSkillsBundle(
      buildExternalSkillContext({ id: shop }, registry.getWorkspace('default')!, undefined, capabilitiesOfProjectType('spec')!, codeId),
    );
    expect([...spy.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [k, v] of expected) expect(spy.get(k), k).toBe(v);
  });

  it('[ac:ac-w-projekcie-codebase-ktorego-pierwszy] in a Codebase project whose first `code.specProjects` entry is not in the workspace, the skills render for the second entry with `briefs`', async () => {
    const shop = addProject('Shop Spec', 'spec');
    assign(['not-in-this-workspace', shop]);
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject?.id).toBe(shop);
    expect(body.skills.map((s) => s.slug)).toEqual(['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer']);
    const files = readZip((await fetchZip(app(), '/bundle')).body as Buffer);
    expect(files.get('c4s-spec-reader/SKILL.md')).toContain(`--project '${shop}'`);
    // 2.1.121: an entry in status `no-releases` (ready, no release) is skipped the same way.
    const empty = addProject('Empty Spec', 'spec');
    states.set(empty, 'ready');
    assign([empty, shop]);
    expect(((await request(app()).get('/')).body as ExternalSkillsListResponse).sourceProject?.id).toBe(shop);
  });

  it('[ac:ac-w-projekcie-codebase-ktorego-pierwszy-2] in a Codebase project whose first `code.specProjects` entry has status `failed`, the skills render for that entry', async () => {
    const broken = addProject('Broken Spec', 'spec');
    const shop = addProject('Shop Spec', 'spec');
    assign([broken, shop]);
    states.set(broken, 'failed');
    states.set(shop, 'ready');
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject?.id).toBe(broken);
    expect(body.skills).toHaveLength(4);
    const files = readZip((await fetchZip(app(), '/bundle?skills=workflow-implementer')).body as Buffer);
    expect(files.get('c4s-workflow-implementer/SKILL.md')).toContain(`--project '${broken}'`);
  });

  it('[ac:ac-tozsamosc-projektu-externalskillcontex] the identity in ExternalSkillContext is the source project\'s, derived per invocation — in a Codebase project from the assigned specification, not from the request\'s live context', async () => {
    const first = addProject('First Spec', 'spec');
    const second = addProject('Second Spec', 'spec');
    const a = app();
    assign([first]);
    const one = readZip((await fetchZip(a, '/bundle?skills=spec-reader')).body as Buffer).get('c4s-spec-reader/SKILL.md')!;
    expect(one).toContain(`--project '${first}'`);
    // The reader's commands address the specification, never the codebase project.
    expect(one).not.toContain(`--project '${codeId}'`);
    // Per invocation: the same router, the list changed between two requests.
    assign([second]);
    const two = readZip((await fetchZip(a, '/bundle?skills=spec-reader')).body as Buffer).get('c4s-spec-reader/SKILL.md')!;
    expect(two).toContain(`--project '${second}'`);
    // The bundle is exactly the builder's FileSet for the source project's context
    // (2.1.121: with the current Codebase project as `codebase`).
    const expected = buildExternalSkillsBundle(
      buildExternalSkillContext({ id: second }, registry.getWorkspace('default')!, undefined, capabilitiesOfProjectType('spec')!, codeId),
      ['spec-reader'],
    );
    expect(two).toBe(expected.get('c4s-spec-reader/SKILL.md'));
    // Without the subject `sources` the source is the current project itself — 2.2.26
    // (M22 `1mr6c6fq`): the module is then mounted only with `pages`.
    expect(
      resolveSourceProject({
        current: { id: 'cur', name: 'Cur', capabilities: SPEC_CAPABILITIES },
        specProjects: () => {
          throw new Error('not read without sources');
        },
        capabilitiesOfCopy: () => null,
        nameOf: () => null,
      }),
    ).toEqual({ id: 'cur', name: 'Cur', capabilities: SPEC_CAPABILITIES });
  });

  it('[section:8tvwx2ry] 7.4-01: the first `releases:read` entry outside the workspace is skipped; the skills render for the second', async () => {
    const shop = addProject('Shop Spec', 'spec');
    grantReleases(['not-in-this-workspace', shop]);
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject).toEqual({ id: shop, name: 'Shop Spec' });
    expect(body.skills.map((s) => s.slug)).toEqual(['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer']);
    const files = readZip((await fetchZip(app(), '/bundle?skills=spec-reader')).body as Buffer);
    expect(files.get('c4s-spec-reader/SKILL.md')).toContain(`--project '${shop}'`);
    expect(files.get('c4s-spec-reader/SKILL.md')).not.toContain('not-in-this-workspace');
  });

  it('[section:8tvwx2ry] 7.4-02: a first `releases:read` entry with status `failed` still renders the skills for it', async () => {
    const broken = addProject('Broken Spec', 'spec');
    const shop = addProject('Shop Spec', 'spec');
    grantReleases([broken, shop]);
    states.set(broken, 'failed');
    states.set(shop, 'ready');
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject?.id).toBe(broken);
    expect(body.skills).toHaveLength(4);
    const files = readZip((await fetchZip(app(), '/bundle?skills=spec-reader')).body as Buffer);
    expect(files.get('c4s-spec-reader/SKILL.md')).toContain(`--project '${broken}'`);
  });

  it('[section:8tvwx2ry] 7.4-03: with two `releases:read` entries `c4s-brief-implementer` gets `--project` equal to the first target', async () => {
    const first = addProject('First Spec', 'spec');
    const second = addProject('Second Spec', 'spec');
    grantReleases([first, second]);
    const files = readZip((await fetchZip(app(), '/bundle?skills=brief-implementer')).body as Buffer);
    const implementer = files.get('c4s-brief-implementer/SKILL.md')!;
    const projects = new Set([...implementer.matchAll(/--project '([^']+)'/g)].map((m) => m[1]));
    // Specification commands address the first target; brief commands the codebase project.
    expect(projects).toEqual(new Set([first, codeId]));
    expect(implementer).not.toContain(`--project '${second}'`);
  });

  it('[section:8tvwx2ry] 7.4-04: with one `releases:read` entry `GET /api/external-skills` returns `c4s-workflow-implementer`', async () => {
    const shop = addProject('Shop Spec', 'spec');
    grantReleases([shop]);
    const body = (await request(app()).get('/')).body as ExternalSkillsListResponse;
    expect(body.sourceProject?.id).toBe(shop);
    expect(body.skills.map((s) => s.name)).toContain('c4s-workflow-implementer');
  });

  it('[section:8tvwx2ry] only a concrete entry allowing `releases:read` designates the source: not `"*"`, not an entry without the cell or with it denied', async () => {
    const shop = addProject('Shop Spec', 'spec');
    const empty = { skills: [], sourceProject: null };
    writeAccess({ '*': { allow: ['releases:read', 'patches:write'] } });
    expect((await request(app()).get('/')).body).toEqual(empty);
    writeAccess({ [shop]: { allow: ['patches:write'] } });
    expect((await request(app()).get('/')).body).toEqual(empty);
    writeAccess({ [shop]: { allow: ['releases:read'], deny: ['releases:read'] } });
    expect((await request(app()).get('/')).body).toEqual(empty);
    // An entry keyed by the current project never designates it.
    writeAccess({ [codeId]: { allow: ['releases:read'] } });
    expect((await request(app()).get('/')).body).toEqual(empty);
    // The `"*"` entry before a concrete one: the concrete target is the source.
    writeAccess({ '*': { allow: ['releases:read'] }, [shop]: { allow: ['releases:read'] } });
    expect(((await request(app()).get('/')).body as ExternalSkillsListResponse).sourceProject?.id).toBe(shop);
  });

  it('[entity:get-api-external-skills] GET /api/external-skills answers 200 with the ExternalSkillsListResponse of the source project', async () => {
    const shop = addProject('Shop Spec', 'spec');
    assign([shop]);
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(Object.keys(res.body).sort()).toEqual(['skills', 'sourceProject']);
    for (const s of res.body.skills) expect(Object.keys(s).sort()).toEqual(['description', 'name', 'slug']);
  });
});

describe('M22 list and bundle in a Specification project (2.1.99)', () => {
  let registryDir: string;
  let projectDir: string;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let projectId: string;

  beforeEach(() => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m22-spec-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m22-spec-project-'));
    fs.mkdirSync(path.dirname(configPath(projectDir)), { recursive: true });
    fs.writeFileSync(configPath(projectDir), JSON.stringify({ name: 'Shop Spec' }));
    registry = new WorkspaceRegistry(registryDir);
    workspace = registry.selectOrCreate({ name: 'default' });
    projectId = registry.registerProject(workspace, projectDir).id;
  });

  afterEach(() => {
    fs.rmSync(registryDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  const app = () => express().use(externalSkillsRouter({ registry, workspace, projectId }));

  it('[entity:external-skills-list-response] the answered body has exactly the DTO fields: skills (ExternalSkillSummary[] — slug, name, description) and sourceProject ({ id, name } | null)', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['skills', 'sourceProject']);
    expect(res.body.sourceProject).toEqual({ id: projectId, name: 'Shop Spec' });
    // 2.1.121: a Specification has no `briefs` — two skills.
    expect(res.body.skills).toHaveLength(2);
    for (const s of res.body.skills) {
      expect(Object.keys(s).sort()).toEqual(['description', 'name', 'slug']);
      for (const v of Object.values(s)) expect(typeof v).toBe('string');
      expect(s).not.toHaveProperty('content');
    }
    expect(res.body).not.toHaveProperty('projectId');
  });

  it('[entity:get-api-external-skills-bundle] GET /api/external-skills/bundle answers 200 with raw application/zip bytes (no envelope) and 400 for a slug outside the set', async () => {
    const res = await fetchZip(app(), '/bundle');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect((res.body as Buffer).subarray(0, 2).toString('hex')).toBe('504b');
    const bad = await request(app()).get('/bundle?skills=c4s-workflow-implementer');
    expect(bad.status).toBe(400);
  });

  it('[ac:ac-reczny-zip-z-settings-get-api-externa] the ZIP (in memory, no write on the server FS) has one SKILL.md folder per chosen skill; `?skills=` takes the slugs within the set, no parameter → the whole set', async () => {
    const before = (fs.readdirSync(projectDir, { recursive: true }) as string[]).map(String).sort();
    const all = readZip((await fetchZip(app(), '/bundle')).body as Buffer);
    // 2.1.121 (`8tvwx2ry`): a Specification has no `briefs`, so no implementer.
    expect([...all.keys()].sort()).toEqual(['c4s-refactor/SKILL.md', 'c4s-spec-reader/SKILL.md']);
    expect(all.get('c4s-refactor/SKILL.md')).toBe(
      renderRefactorSkill(buildExternalSkillContext({ id: projectId }, workspace, undefined, SPEC_CAPABILITIES)),
    );
    const one = readZip((await fetchZip(app(), '/bundle?skills=refactor')).body as Buffer);
    expect([...one.keys()]).toEqual(['c4s-refactor/SKILL.md']);
    // Outside the set: the implementers are unknown slugs without `briefs`.
    expect((await request(app()).get('/bundle?skills=refactor,workflow-implementer')).status).toBe(400);
    expect((await request(app()).get('/bundle?skills=brief-implementer')).status).toBe(400);
    // A `skill` source renders the same two.
    const skillApp = express().use(
      externalSkillsRouter({ registry, workspace, projectId, capabilities: capabilitiesOfProjectType('skill')! }),
    );
    expect((await request(skillApp).get('/bundle?skills=workflow-implementer')).status).toBe(400);
    expect([...readZip((await fetchZip(skillApp, '/bundle')).body as Buffer).keys()].sort()).toEqual([
      'c4s-refactor/SKILL.md',
      'c4s-spec-reader/SKILL.md',
    ]);
    // Nothing was written to the server's filesystem.
    expect((fs.readdirSync(projectDir, { recursive: true }) as string[]).map(String).sort()).toEqual(before);
  });
});

function seedCode(cwd: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
  git('add', 'src/main.ts');
  git('commit', '-q', '-m', 'seed');
}

describe('M22 on real project contexts (2.1.99)', () => {
  let code: PluginTestApp;
  let spec: PluginTestApp;
  let specDir: string;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    code = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: seedCode });
    spec = await createPluginTestApp([]);
    specDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m22-ctx-spec-'));
  }, 120_000);

  afterAll(async () => {
    await code?.cleanup();
    await spec?.cleanup();
    if (specDir) fs.rmSync(specDir, { recursive: true, force: true });
  });

  it('[ac:ac-m22-nie-ma-zadnego-side-effectu-bootstra] no bootstrap side-effect: building a project context writes no skill file into `.claude4spec/skills/`, and no `ensureExternalSkills` orchestrator exists', () => {
    for (const t of [spec, code]) {
      const root = path.join(t.cwd, '.claude4spec', 'skills');
      const entries = fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).map(String) : [];
      for (const pkg of ['c4s-spec-reader', 'c4s-brief-implementer', 'c4s-refactor', 'c4s-workflow-implementer']) {
        expect(entries.some((e) => e.split(path.sep)[0] === pkg), `${t.cwd}: ${pkg}`).toBe(false);
      }
    }
    expect(service).not.toHaveProperty('ensureExternalSkills');
  });

  it('[section:me0mgrms] [section:8tvwx2ry] a Codebase project (no `pages`) mounts M22: empty set without an assigned specification, the spec\'s four skills once one is assigned', async () => {
    const empty = await request(code.app).get(`${code.baseUrl}/external-skills`);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ skills: [], sourceProject: null });

    // Register a specification in the harness's workspace and assign it.
    const registry = new WorkspaceRegistry(path.join(path.dirname(code.cwd), 'home'));
    const ws = registry.getWorkspace('plugin-test')!;
    fs.mkdirSync(path.dirname(configPath(specDir)), { recursive: true });
    fs.writeFileSync(configPath(specDir), JSON.stringify({ name: 'Ctx Spec' }));
    const specId = registry.registerProject(ws, specDir).id;
    // 2.2.8 (file v6): a spec project is an `access` entry with the `#spec-projects` package.
    const patch = await request(code.app)
      .patch(`${code.baseUrl}/config`)
      .send({ access: { [specId]: { allow: ['releases:read', 'patches:write'] } } });
    expect(patch.status).toBe(200);

    const list = await request(code.app).get(`${code.baseUrl}/external-skills`);
    expect(list.status).toBe(200);
    expect(list.body.sourceProject).toEqual({ id: specId, name: 'Ctx Spec' });
    expect((list.body.skills as Array<{ name: string }>).map((s) => s.name)).toContain('c4s-workflow-implementer');
    const files = readZip((await fetchZip(code.app, `${code.baseUrl}/external-skills/bundle?skills=spec-reader`)).body as Buffer);
    expect(files.get('c4s-spec-reader/SKILL.md')).toContain(`--project '${specId}'`);
    expect(files.get('c4s-spec-reader/SKILL.md')).not.toContain(`--project '${code.projectId}'`);
  });
});
