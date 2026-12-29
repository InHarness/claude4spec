import { execFileSync } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import request from 'supertest';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { externalSkillsRouter } from './external-skills.js';
import { patchesRouter } from './patches.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { configPath } from '../config.js';
import {
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  renderBriefImplementerSkill,
  renderRefactorSkill,
  renderSpecReaderSkill,
  renderWorkflowImplementerSkill,
  writeFileSet,
} from '../external-skills/external-skills-service.js';
import type { SkillSlug } from '../external-skills/types.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';
import { parseArgs } from '../../bin/c4s/args.js';
import { runInstallSkills } from '../../bin/c4s/commands/install-skills.js';

describe('externalSkillsRouter', () => {
  let registryDir: string;
  let projectDir: string;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let projectId: string;

  beforeEach(() => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-extskills-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-extskills-project-'));

    registry = new WorkspaceRegistry(registryDir);
    // 0.1.104 regression: `workspace` is captured BEFORE `registerProject` below,
    // mirroring claude4spec.ts's real startup order (registry.selectOrCreate(...)
    // happens first, bootstrapProject/registerProject mutates a SEPARATE
    // deserialized copy). The router must not trust this stale `.projects`
    // snapshot — it must re-read via `registry.getProject(workspace, projectId)`.
    workspace = registry.selectOrCreate({ name: 'default' });
    const project = registry.registerProject(workspace, projectDir);
    projectId = project.id;
  });

  afterEach(() => {
    fs.rmSync(registryDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  const app = () => express().use(externalSkillsRouter({ registry, workspace, projectId }));

  it('GET / returns the metadata entries of the set (2.1.121: two in a Specification — no `briefs`) and the source project, no SKILL.md content', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.body.skills.map((s: { slug: string }) => s.slug)).toEqual(['spec-reader', 'refactor']);
    expect(res.body.sourceProject?.id).toBe(projectId);
    for (const s of res.body.skills) {
      expect(s).toHaveProperty('slug');
      expect(s).toHaveProperty('name');
      expect(s).toHaveProperty('description');
      expect(s).not.toHaveProperty('content');
    }
  });

  it('GET /bundle returns a non-empty application/zip payload even though `workspace` predates registration', async () => {
    const res = await fetchZipBuffer(app(), '/bundle');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('external-skills.zip');
    expect((res.body as Buffer).length).toBeGreaterThan(0);
    // ZIP local-file-header magic bytes.
    expect((res.body as Buffer).subarray(0, 2).toString('hex')).toBe('504b');
  });

  it('GET /bundle?skills=bogus rejects an unknown slug with 400', async () => {
    const res = await request(app()).get('/bundle?skills=bogus');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('GET /bundle?skills=spec-reader narrows the selection without erroring', async () => {
    const res = await fetchZipBuffer(app(), '/bundle?skills=spec-reader');
    expect(res.status).toBe(200);
  });

  it('GET /bundle?skills=bogus&skills=spec-reader rejects an unknown slug even via a repeated query key', async () => {
    // Express's default query parser turns a repeated `?skills=` key into an
    // array, not a comma-joined string — parseSelection must validate every
    // value in that array too, not just the single-string CSV shape.
    const res = await request(app()).get('/bundle?skills=bogus&skills=spec-reader');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('[section:m22api00] 2.2.43: the local save is gone — POST /local is not handled (404)', async () => {
    const res = await request(app()).post('/local').send({});
    expect(res.status).toBe(404);
    const bare = await request(app()).post('/local');
    expect(bare.status).toBe(404);
  });
});

/**
 * The entries of a ZIP, read from its central directory (method 0 stored or 8
 * deflate) — enough to compare an archive's files against a FileSet.
 */
function readZipEntries(zip: Buffer): Map<string, string> {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a ZIP: no end-of-central-directory record');
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = zip.readUInt16LE(at + 10);
    const compSize = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const localAt = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
    const raw = zip.subarray(dataAt, dataAt + compSize);
    out.set(name, (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8'));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function fetchZipBuffer(app: express.Express, url: string) {
  return request(app)
    .get(url)
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
}

// ---------------------------------------------------------------------------
// M22 on REAL project contexts built by the plugin-test harness: the routes as the
// project context mounts them. 2.2.43 (M22 `m22api00`): the local save
// (`POST /api/external-skills/local`) is gone — the two roads are the ZIP and
// `c4s install-skills`.
// ---------------------------------------------------------------------------

const PACKAGES: Record<SkillSlug, string> = {
  'spec-reader': 'c4s-spec-reader',
  'brief-implementer': 'c4s-brief-implementer',
  refactor: 'c4s-refactor',
  'workflow-implementer': 'c4s-workflow-implementer',
};
const ALL_FOUR: SkillSlug[] = ['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer'];
/** 2.1.121 (M22 `8tvwx2ry`): the set of a Specification — no `briefs`, so no implementer. */
const SPEC_SET: SkillSlug[] = ['spec-reader', 'refactor'];

const claudeSkillsDirOf = (t: PluginTestApp) => path.join(t.cwd, '.claude', 'skills');
const listTree = (dir: string): string[] =>
  fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).map(String).sort() : [];
/** The render context the route builds for a source project of the harness workspace. */
const harnessContext = (t: PluginTestApp, sourceId: string) => {
  const registry = new WorkspaceRegistry(path.join(path.dirname(t.cwd), 'home'));
  return buildExternalSkillContext({ id: sourceId }, registry.getWorkspace('plugin-test')!);
};

describe('External skills on a Specification', () => {
  let spec: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await spec?.cleanup();
  });

  it('[section:m22api00] 2.2.43: POST /api/external-skills/local is not handled (404) on the mounted project context and writes no package into the `skills` root', async () => {
    const skillsDir = path.join(spec.cwd, '.claude4spec', 'skills');
    const before = listTree(skillsDir);
    const res = await request(spec.app).post(`${spec.baseUrl}/external-skills/local`).send({});
    expect(res.status).toBe(404);
    expect(listTree(skillsDir)).toEqual(before);
    // The two remaining routes are still served.
    expect((await request(spec.app).get(`${spec.baseUrl}/external-skills`)).status).toBe(200);
  });

  it('[ac:ac-buildexternalskillsbundle-ctx-selectio] `buildExternalSkillsBundle(ctx, selection?)` is the one core of both paths — the CLI writes its FileSet to disk, the endpoint packs the same FileSet into the ZIP; the four renderers are unchanged', async () => {
    const ctx = harnessContext(spec, spec.projectId);
    const bundle = buildExternalSkillsBundle(ctx);
    // 2.1.121: a Specification's context has no `codebase` — two skills.
    expect([...bundle.keys()]).toEqual(SPEC_SET.map((s) => `${PACKAGES[s]}/SKILL.md`));
    // Renderers unchanged: each FileSet entry is its renderer's output.
    expect(bundle.get('c4s-spec-reader/SKILL.md')).toBe(renderSpecReaderSkill(ctx));
    expect(bundle.get('c4s-refactor/SKILL.md')).toBe(renderRefactorSkill(ctx));
    // With `codebase` the same core renders all four, each its renderer's output.
    const codebaseCtx = { ...ctx, codebase: 'code-under-test' };
    const four = buildExternalSkillsBundle(codebaseCtx);
    expect([...four.keys()]).toEqual(ALL_FOUR.map((s) => `${PACKAGES[s]}/SKILL.md`));
    expect(four.get('c4s-brief-implementer/SKILL.md')).toBe(renderBriefImplementerSkill(codebaseCtx));
    expect(four.get('c4s-workflow-implementer/SKILL.md')).toBe(renderWorkflowImplementerSkill(codebaseCtx));
    // CLI path: the FileSet verbatim on disk.
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-cli-'));
    try {
      writeFileSet(cliDir, bundle);
      for (const [rel, content] of bundle) expect(fs.readFileSync(path.join(cliDir, rel), 'utf8')).toBe(content);
    } finally {
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
    // Endpoint path: `GET /bundle` packs the same FileSet into the ZIP — the same entries, byte for byte.
    const zipRes = await fetchZipBuffer(spec.app, `${spec.baseUrl}/external-skills/bundle`);
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers['content-type']).toBe('application/zip');
    const zipped = readZipEntries(zipRes.body as Buffer);
    expect([...zipped.keys()]).toEqual([...bundle.keys()]);
    for (const [rel, content] of bundle) expect(zipped.get(rel), rel).toBe(content);
    // A selection narrows the same core the same way on both paths.
    expect([...buildExternalSkillsBundle(ctx, ['refactor']).keys()]).toEqual(['c4s-refactor/SKILL.md']);
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] no skill generation (the ZIP, `c4s install-skills`) touches `.claude4spec/patches/` — in a Specification (subject `patches`) the directory comes from activation, and no FileSet path names it', async () => {
    const patches = path.join(spec.cwd, '.claude4spec', 'patches');
    // 2.2.20 (M22 `m22edge0`, M23 `yp20j51v`): activation of a project with the subject `patches` creates it.
    expect(fs.existsSync(patches)).toBe(true);
    const before = listTree(patches);
    // The ZIP of `GET /external-skills/bundle`.
    const zipRes = await fetchZipBuffer(spec.app, `${spec.baseUrl}/external-skills/bundle`);
    expect(zipRes.status).toBe(200);
    for (const rel of readZipEntries(zipRes.body as Buffer).keys()) expect(rel).not.toMatch(/patches/);
    // The CLI path: the same FileSet written to disk, outside `.claude4spec/patches/`.
    const bundle = buildExternalSkillsBundle(harnessContext(spec, spec.projectId));
    for (const [rel] of bundle) expect(rel).not.toMatch(/patches/);
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-install-skills-'));
    try {
      writeFileSet(cliDir, bundle);
    } finally {
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
    expect(listTree(patches)).toEqual(before);
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] a missing `.claude4spec/patches/` is recreated by the server process at the first patch filed through `POST /patches` (what `c4s create-patch` and a `brief-implementation` node delegate to) — absent after a skill generation, present after the first patch', async () => {
    // 2.2.20 (M22 `m22edge0`): the directory is created by activation of a project with the subject
    // `patches` (M23 `yp20j51v`); when it is missing, the server's patch write recreates it (`mkdir -p`).
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-lazy-patches-'));
    try {
      const patchesDirAbs = path.join(project, '.claude4spec', 'patches');
      // A skill generation (the CLI path, the FileSet written into the project) does not create it.
      writeFileSet(path.join(project, '.claude', 'skills'), buildExternalSkillsBundle(harnessContext(spec, spec.projectId)));
      expect(fs.existsSync(patchesDirAbs)).toBe(false);

      // 2.1.121 (M23 `m23rel01`): a patch is pinned to a release of the project.
      const releaseExists = (name: string) => name === 'v2';
      const server = express().use(express.json()).use('/patches', patchesRouter({ patchesDirAbs, releaseExists }));
      const res = await request(server)
        .post('/patches')
        .send({ release: 'v2', desc: 'First drift', body: 'what drifted' });
      expect(res.status).toBe(201);
      expect(res.body.data.path).toMatch(/^v2-first-drift-\d{8}t\d{6}z-[a-z0-9]{4}\.md$/);
      // `mkdir -p` by the server at the first patch: the directory now exists and holds it.
      expect(fs.statSync(patchesDirAbs).isDirectory()).toBe(true);
      expect(fs.readdirSync(patchesDirAbs)).toEqual([res.body.data.path]);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('External skills on a Codebase project', () => {
  let code: PluginTestApp;
  let specDir: string;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    code = await createPluginTestApp([], {
      projectType: 'codebase',
      beforeBuild: (cwd) => {
        // A code root needs a git repository with one commit.
        const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 't@example.com');
        git('config', 'user.name', 'T');
        fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
        fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
        git('add', 'src/main.ts');
        git('commit', '-q', '-m', 'seed');
      },
    });
    specDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-extskills-spec-'));
  }, 120_000);

  afterAll(async () => {
    await code?.cleanup();
    if (specDir) fs.rmSync(specDir, { recursive: true, force: true });
  });

  // Assigns a specification of the harness workspace as the source project, once
  // per suite: each test that needs a source project calls it in its own arrange step.
  let sourceId: string | undefined;
  async function assignSourceProject(): Promise<string> {
    if (sourceId) return sourceId;
    const registry = new WorkspaceRegistry(path.join(path.dirname(code.cwd), 'home'));
    const ws = registry.getWorkspace('plugin-test')!;
    fs.mkdirSync(path.dirname(configPath(specDir)), { recursive: true });
    fs.writeFileSync(configPath(specDir), JSON.stringify({ name: 'External Skills Spec' }));
    const id = registry.registerProject(ws, specDir).id;
    // 2.2.8 (M22 `8tvwx2ry`): the source is the first `access` entry whose `allow`
    // holds `releases:read` — the cell alone, not the whole `#spec-projects` package.
    const patch = await request(code.app)
      .patch(`${code.baseUrl}/config`)
      .send({ access: { [id]: { allow: ['releases:read'] } } });
    expect(patch.status).toBe(200);
    sourceId = id;
    return id;
  }

  // Runs first: the project has no assigned specification yet.
  it('GET /api/external-skills in a Codebase project without a source project answers an empty set and `sourceProject: null`; POST /local is not handled (404)', async () => {
    const list = await request(code.app).get(`${code.baseUrl}/external-skills`);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ skills: [], sourceProject: null });
    const local = await request(code.app).post(`${code.baseUrl}/external-skills/local`).send({});
    expect(local.status).toBe(404);
  });

  it('[section:8tvwx2ry] with an assigned specification the set of a Codebase project (`briefs`) is all four, rendered for the source project', async () => {
    const specId = await assignSourceProject();
    // 2.2.8 (7.4-04): with one `releases:read` entry the list carries `c4s-workflow-implementer`.
    const list = await request(code.app).get(`${code.baseUrl}/external-skills`);
    expect(list.status).toBe(200);
    expect((list.body.skills as Array<{ slug: string }>).map((e) => e.slug)).toEqual(ALL_FOUR);
    expect((list.body.skills as Array<{ name: string }>).map((e) => e.name)).toContain('c4s-workflow-implementer');
    expect(list.body.sourceProject.id).toBe(specId);
    // The ZIP carries the SOURCE project's identity, not the code project's.
    const zipRes = await fetchZipBuffer(code.app, `${code.baseUrl}/external-skills/bundle?skills=spec-reader`);
    expect(zipRes.status).toBe(200);
    const reader = readZipEntries(zipRes.body as Buffer).get('c4s-spec-reader/SKILL.md') ?? '';
    expect(reader).toContain(`--project '${specId}'`);
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] in a Codebase project (no subject `patches`) no skill generation — the ZIP, `c4s install-skills` — creates `.claude4spec/patches/`', async () => {
    const specId = await assignSourceProject();
    const patches = path.join(code.cwd, '.claude4spec', 'patches');
    // Activation of a project without the subject `patches` does not create it.
    expect(fs.existsSync(patches)).toBe(false);

    // The ZIP of `GET /external-skills/bundle`.
    const zipRes = await fetchZipBuffer(code.app, `${code.baseUrl}/external-skills/bundle`);
    expect(zipRes.status).toBe(200);
    for (const rel of readZipEntries(zipRes.body as Buffer).keys()) expect(rel).not.toMatch(/patches/);
    expect(fs.existsSync(patches)).toBe(false);

    // `c4s install-skills` into the Codebase project's `.claude/skills`, from the harness registry.
    const prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(path.dirname(code.cwd), 'home');
    try {
      await runInstallSkills(
        parseArgs(['install-skills', '--project', specId, '--workspace', 'plugin-test', '--dir', claudeSkillsDirOf(code)]),
      );
    } finally {
      if (prevHome === undefined) delete process.env.C4S_HOME;
      else process.env.C4S_HOME = prevHome;
    }
    expect(listTree(claudeSkillsDirOf(code)).some((e) => e.split(path.sep)[0] === 'c4s-spec-reader')).toBe(true);
    expect(fs.existsSync(patches)).toBe(false);
  });
});
