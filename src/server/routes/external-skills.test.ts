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
import matter from 'gray-matter';
import { configPath } from '../config.js';
import { RootRegistry } from '../roots/registry.js';
import { SkillRegistry, SkillResolver } from '../services/skill-registry.js';
import { registerProjectRootedSkills } from '../services/project-rooted-skills.js';
import { buildSystemPrompt } from '../services/chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import {
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  renderBriefImplementerSkill,
  renderRefactorSkill,
  renderSpecReaderSkill,
  renderWorkflowImplementerSkill,
  writeFileSet,
} from '../external-skills/external-skills-service.js';
import { LOCAL_SKILL_TITLES, saveExternalSkillsLocally, withRegistryHeader } from '../external-skills/local-save.js';
import type {
  SaveExternalSkillsLocallyRequest,
  SaveExternalSkillsLocallyResponse,
  SkillSlug,
} from '../external-skills/types.js';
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
// 2.1.99 — M22 local save (`ix972143`, `fgpzee6h`): `POST /api/external-skills/local`
// (endpoint `post-api-external-skills-local`, DTOs `save-external-skills-locally-request`
// / `-response`), the `rest` rendering of `save_external_skills_locally`. Proven on
// REAL project contexts built by the plugin-test harness: the route as the project
// context mounts it, the `skills` root with its M52 facade, the M17 capture on
// its `file_version` track and the project database.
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

const skillsDirOf = (t: PluginTestApp) => path.join(t.cwd, '.claude4spec', 'skills');
const claudeSkillsDirOf = (t: PluginTestApp) => path.join(t.cwd, '.claude', 'skills');
const listTree = (dir: string): string[] =>
  fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).map(String).sort() : [];
const saveLocal = (t: PluginTestApp, body?: unknown) => {
  const req = request(t.app).post(`${t.baseUrl}/external-skills/local`);
  return body === undefined ? req : req.send(body as object);
};
/** The render context the route builds for a source project of the harness workspace. */
const harnessContext = (t: PluginTestApp, sourceId: string) => {
  const registry = new WorkspaceRegistry(path.join(path.dirname(t.cwd), 'home'));
  return buildExternalSkillContext({ id: sourceId }, registry.getWorkspace('plugin-test')!);
};
const versionRows = (t: PluginTestApp, relPath: string) =>
  t.db
    .prepare("SELECT version, op, changed_by AS changedBy, data FROM file_version WHERE path = ? AND rootId = 'skills' ORDER BY id")
    .all(relPath) as Array<{ version: number; op: string; changedBy: string; data: string }>;

describe('POST /api/external-skills/local on a Specification (2.1.99)', () => {
  let spec: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await spec?.cleanup();
  });

  it('[entity:post-api-external-skills-local] POST /api/external-skills/local answers 200 with the response DTO and writes the set as packages of the `skills` root — also when it only refreshes them; POST only', async () => {
    const res = await saveLocal(spec, {});
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(Object.keys(res.body)).toEqual(['skills']);
    expect((res.body as SaveExternalSkillsLocallyResponse).skills.map((s) => s.slug)).toEqual(SPEC_SET);
    for (const slug of SPEC_SET) {
      expect(fs.existsSync(path.join(skillsDirOf(spec), PACKAGES[slug], 'SKILL.md')), slug).toBe(true);
    }
    // A refresh of existing packages is still 200, same answer.
    const again = await saveLocal(spec, {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    // A refusal travels in the layer's shared envelope.
    const bad = await saveLocal(spec, { skills: ['bogus'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_ARGUMENT');
    expect((await request(spec.app).get(`${spec.baseUrl}/external-skills/local`)).status).toBe(404);
  });

  it('[entity:save-external-skills-locally-request] the request has exactly one optional field `skills` (SkillSlug[]): `{}` saves the whole set, a selection narrows the save to its skills', async () => {
    const all: SaveExternalSkillsLocallyRequest = {};
    const selection: SaveExternalSkillsLocallyRequest = { skills: ['refactor'] };
    expect(Object.keys(all)).toEqual([]);
    expect(Object.keys(selection)).toEqual(['skills']);

    const whole = await saveLocal(spec, all);
    expect(whole.status).toBe(200);
    expect((whole.body as SaveExternalSkillsLocallyResponse).skills.map((s) => s.slug)).toEqual(SPEC_SET);
    // No body at all is the omitted field too.
    const noBody = await saveLocal(spec);
    expect(noBody.status).toBe(200);
    expect((noBody.body as SaveExternalSkillsLocallyResponse).skills.map((s) => s.slug)).toEqual(SPEC_SET);

    const narrowed = await saveLocal(spec, selection);
    expect(narrowed.status).toBe(200);
    expect((narrowed.body as SaveExternalSkillsLocallyResponse).skills.map((s) => s.slug)).toEqual(['refactor']);
    // 2.1.121: an implementer is outside a Specification's set — the whole call is refused.
    const implementer = await saveLocal(spec, { skills: ['spec-reader', 'workflow-implementer'] });
    expect(implementer.status).toBe(400);
    expect(implementer.body.error.code).toBe('INVALID_ARGUMENT');
    // An empty array is a refusal of the whole call, not "all".
    const empty = await saveLocal(spec, { skills: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:save-external-skills-locally-response] the response has exactly `skills`: one `{ slug, files }` per saved package — the short selection slug and the written paths relative to the `skills` root (`<package>/...`)', async () => {
    const res = await saveLocal(spec, { skills: ['spec-reader', 'refactor'] });
    expect(res.status).toBe(200);
    const body = res.body as SaveExternalSkillsLocallyResponse;
    expect(Object.keys(body)).toEqual(['skills']);
    // Two saved packages, in the set's order.
    expect(body).toEqual({
      skills: [
        { slug: 'spec-reader', files: ['c4s-spec-reader/SKILL.md'] },
        { slug: 'refactor', files: ['c4s-refactor/SKILL.md'] },
      ],
    });
    for (const entry of body.skills) {
      expect(Object.keys(entry).sort()).toEqual(['files', 'slug']);
      for (const f of entry.files) {
        expect(path.isAbsolute(f)).toBe(false);
        expect(f.startsWith(`${PACKAGES[entry.slug as SkillSlug]}/`)).toBe(true);
        expect(fs.existsSync(path.join(skillsDirOf(spec), f)), f).toBe(true);
      }
    }
  });

  it('[ac:ac-post-api-external-skills-local-tworzy] the local save writes `c4s-workflow-implementer/SKILL.md` into the `skills` root of a current project with `briefs` and without `code-write`; a Specification has no `briefs`, so there it is outside the set', async () => {
    // 2.1.121: no shipped type has `briefs` without `code-write` — the save is
    // proven on the core with a recording facade of the `skills` root.
    const written = new Map<string, string>();
    const facade = {
      pages: { records: { write: async (rel: string, doc: { raw: string }) => void written.set(rel, doc.raw) } },
    } as unknown as { pages: import('../services/pages.js').PagesService };
    const ctx = { ...harnessContext(spec, spec.projectId), codebase: 'code-under-test' };
    const res = await saveExternalSkillsLocally(
      {
        currentCapabilities: new Set(['briefs']),
        sourceProject: () => ({ id: spec.projectId, name: 'Spec', capabilities: ctx.capabilities }),
        contextFor: () => ctx,
        skillsRoot: () => facade,
      },
      { skills: ['workflow-implementer'] },
    );
    expect(res).toEqual({ skills: [{ slug: 'workflow-implementer', files: ['c4s-workflow-implementer/SKILL.md'] }] });
    expect(written.get('c4s-workflow-implementer/SKILL.md')).toContain('# c4s-workflow-implementer');
    expect(written.get('c4s-workflow-implementer/SKILL.md')).toContain(`--project '${spec.projectId}'`);
    // In the Specification itself the slug is unknown and nothing is created.
    const target = path.join(skillsDirOf(spec), 'c4s-workflow-implementer', 'SKILL.md');
    fs.rmSync(path.dirname(target), { recursive: true, force: true });
    const refused = await saveLocal(spec, { skills: ['workflow-implementer'] });
    expect(refused.status).toBe(400);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('[ac:ac-skill-md-zapisany-zapisem-lokalnym-ma] [section:ix972143] a `SKILL.md` saved by the local save has `scope: contextual` in its header — with the registry fields `title`, `language: en` and `contextTypes: [chat]`, and no `version` or `compatVersion`', async () => {
    expect((await saveLocal(spec, {})).status).toBe(200);
    for (const slug of SPEC_SET) {
      const raw = fs.readFileSync(path.join(skillsDirOf(spec), PACKAGES[slug], 'SKILL.md'), 'utf8');
      const data = matter(raw, {}).data as Record<string, unknown>;
      expect(data.scope, slug).toBe('contextual');
      expect(data.title, slug).toBe(LOCAL_SKILL_TITLES[slug]);
      // 2.1.127: the content version is gone from the skill contract; absent compatVersion = compatible.
      expect(data, slug).not.toHaveProperty('version');
      expect(data, slug).not.toHaveProperty('compatVersion');
      expect(data.language, slug).toBe('en');
      // 2.1.103 (`ix972143` point 2): the content calls `c4s`, which a turn without a shell cannot run.
      expect(data.contextTypes, slug).toEqual(['chat']);
      expect(raw, slug).toMatch(/\ncontextTypes: \[chat\]\n/);
      expect(typeof data.description === 'string' && data.description.length > 0, slug).toBe(true);
    }
    expect(LOCAL_SKILL_TITLES).toEqual({
      'spec-reader': 'C4S Spec Reader',
      'brief-implementer': 'C4S Brief Implementer',
      refactor: 'C4S Refactor',
      'workflow-implementer': 'C4S Workflow Implementer',
    });
  });

  it('[ac:ac-zapis-lokalny-nadpisuje-plik-skilla-z] the local save overwrites a skill file changed locally', async () => {
    expect((await saveLocal(spec, { skills: ['refactor'] })).status).toBe(200);
    const target = path.join(skillsDirOf(spec), 'c4s-refactor', 'SKILL.md');
    const fresh = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, fresh.replace('# c4s-refactor', '# c4s-refactor (tuned by the team)'), 'utf8');
    expect(fs.readFileSync(target, 'utf8')).toContain('tuned by the team');
    const res = await saveLocal(spec, { skills: ['refactor'] });
    expect(res.status).toBe(200);
    expect(fs.readFileSync(target, 'utf8')).toBe(fresh);
    expect(fs.readFileSync(target, 'utf8')).not.toContain('tuned by the team');
  });

  it('[ac:ac-zapis-lokalny-nie-usuwa-pliku-spoza-f] the local save does not delete a file outside the FileSet in the package directory', async () => {
    const pkg = path.join(skillsDirOf(spec), 'c4s-spec-reader');
    fs.mkdirSync(path.join(pkg, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'NOTES.md'), 'our own notes\n', 'utf8');
    fs.writeFileSync(path.join(pkg, 'workflows', 'team.md'), '# Team workflow\n', 'utf8');
    const res = await saveLocal(spec, { skills: ['spec-reader'] });
    expect(res.status).toBe(200);
    expect(fs.readFileSync(path.join(pkg, 'NOTES.md'), 'utf8')).toBe('our own notes\n');
    expect(fs.readFileSync(path.join(pkg, 'workflows', 'team.md'), 'utf8')).toBe('# Team workflow\n');
    // Only the FileSet's file is reported (and written).
    expect(res.body).toEqual({ skills: [{ slug: 'spec-reader', files: ['c4s-spec-reader/SKILL.md'] }] });
  });

  it('[ac:ac-zapis-lokalny-nie-zapisuje-niczego-w] the local save writes nothing into `.claude/skills`', async () => {
    const claudeSkills = claudeSkillsDirOf(spec);
    // A user's own package of the same name there stays as it is.
    fs.mkdirSync(path.join(claudeSkills, 'c4s-spec-reader'), { recursive: true });
    fs.writeFileSync(path.join(claudeSkills, 'c4s-spec-reader', 'SKILL.md'), 'mine\n', 'utf8');
    const before = listTree(claudeSkills);
    const res = await saveLocal(spec, {});
    expect(res.status).toBe(200);
    expect(listTree(claudeSkills)).toEqual(before);
    expect(fs.readFileSync(path.join(claudeSkills, 'c4s-spec-reader', 'SKILL.md'), 'utf8')).toBe('mine\n');
    for (const entry of (res.body as SaveExternalSkillsLocallyResponse).skills) {
      for (const f of entry.files) expect(f.startsWith('.claude')).toBe(false);
    }
    fs.rmSync(path.join(spec.cwd, '.claude'), { recursive: true, force: true });
  });

  it('[ac:ac-plik-skilla-zmieniony-przy-dzialajacy] a skill file changed while the server runs has, after the local save overwrites it, its pre-overwrite version in the history', async () => {
    const rel = 'c4s-refactor/SKILL.md';
    expect((await saveLocal(spec, { skills: ['refactor'] })).status).toBe(200);
    const target = path.join(skillsDirOf(spec), rel);
    const MARKER = 'LOCAL-TUNING-MARKER-7f3';
    fs.writeFileSync(target, fs.readFileSync(target, 'utf8') + `\n${MARKER}\n`, 'utf8');
    // The running server's watcher sees the change (the M40 chain of the `skills` source).
    await spec.runWatchChain('skills', rel, 'external');
    const seen = versionRows(spec, rel);
    expect(seen.some((r) => r.data.includes(MARKER))).toBe(true);

    const res = await saveLocal(spec, { skills: ['refactor'] });
    expect(res.status).toBe(200);
    expect(fs.readFileSync(target, 'utf8')).not.toContain(MARKER);
    const after = versionRows(spec, rel);
    // The overwrite is a new version on top; the tuned one is still in the history, below it.
    expect(after.length).toBeGreaterThan(seen.length);
    const tuned = after.findIndex((r) => r.data.includes(MARKER));
    expect(tuned).toBeGreaterThanOrEqual(0);
    expect(after[after.length - 1]!.data).not.toContain(MARKER);
    expect(after[after.length - 1]!.version).toBeGreaterThan(after[tuned]!.version);
  });

  it('[ac:ac-slug-spoza-zestawu-biezacego-projektu] a slug outside the current project\'s set in `skills` of the local save request gives `INVALID_ARGUMENT` — the whole call refused before the first write', async () => {
    const pkg = path.join(skillsDirOf(spec), 'c4s-spec-reader');
    fs.rmSync(pkg, { recursive: true, force: true });
    for (const skills of [['bogus'], ['spec-reader', 'bogus'], ['c4s-spec-reader']]) {
      const res = await saveLocal(spec, { skills });
      expect(res.status, JSON.stringify(skills)).toBe(400);
      expect(res.body.error.code, JSON.stringify(skills)).toBe('INVALID_ARGUMENT');
    }
    // Validated whole: the valid `spec-reader` of the mixed call was not written.
    expect(fs.existsSync(pkg)).toBe(false);
  });

  it('[ac:ac-buildexternalskillsbundle-ctx-selectio] `buildExternalSkillsBundle(ctx, selection?)` is the one core of every path — the CLI writes its FileSet to disk, the endpoint packs the same FileSet into the ZIP, the local save writes the same FileSet into the `skills` root (plus the registry header only); the four renderers are unchanged', async () => {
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
    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-local-save-cli-'));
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
    // Local save: the same FileSet, the registry header added to SKILL.md and nothing else.
    const res = await saveLocal(spec, {});
    expect(res.status).toBe(200);
    for (const slug of SPEC_SET) {
      const rel = `${PACKAGES[slug]}/SKILL.md`;
      const saved = fs.readFileSync(path.join(skillsDirOf(spec), rel), 'utf8');
      expect(saved).toBe(withRegistryHeader(bundle.get(rel)!, LOCAL_SKILL_TITLES[slug]));
      // The render's body is byte-identical after the header.
      expect(matter(saved, {}).content).toBe(matter(bundle.get(rel)!, {}).content);
    }
    // A selection narrows the same core the same way on every path.
    expect([...buildExternalSkillsBundle(ctx, ['refactor']).keys()]).toEqual(['c4s-refactor/SKILL.md']);
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] no skill generation touches `.claude4spec/patches/` — in a Specification (subject `patches`) the directory comes from activation, the local save leaves it as it was, and no FileSet path names it', async () => {
    const patches = path.join(spec.cwd, '.claude4spec', 'patches');
    // 2.2.20 (M22 `m22edge0`, M23 `yp20j51v`): activation of a project with the subject `patches` creates it.
    expect(fs.existsSync(patches)).toBe(true);
    const existed = fs.existsSync(patches);
    const before = listTree(patches);
    const res = await saveLocal(spec, {});
    expect(res.status).toBe(200);
    expect(fs.existsSync(patches)).toBe(existed);
    expect(listTree(patches)).toEqual(before);
    for (const entry of (res.body as SaveExternalSkillsLocallyResponse).skills) {
      for (const f of entry.files) expect(f).not.toMatch(/patches/);
    }
    for (const [rel] of buildExternalSkillsBundle(harnessContext(spec, spec.projectId))) expect(rel).not.toMatch(/patches/);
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

describe('POST /api/external-skills/local on a Codebase project (2.1.99)', () => {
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
    specDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-local-save-spec-'));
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
    fs.writeFileSync(configPath(specDir), JSON.stringify({ name: 'Local Save Spec' }));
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
  it('[ac:ac-zapis-lokalny-w-projekcie-codebase-be] the local save in a Codebase project without a source project answers `skills: []`', async () => {
    const res = await saveLocal(code, {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ skills: [] });
    const tree = listTree(skillsDirOf(code));
    for (const pkg of Object.values(PACKAGES)) expect(tree.some((e) => e.split(path.sep)[0] === pkg), pkg).toBe(false);
    // Without a source project the set is empty: any slug is outside it.
    const named = await saveLocal(code, { skills: ['spec-reader'] });
    expect(named.status).toBe(400);
    expect(named.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('[section:nv0d2znd] [section:8tvwx2ry] [section:ix972143] the local save in a Codebase project (`code-write`) copies the set without `c4s-brief-implementer` and `c4s-workflow-implementer` — skipped, also when the selection names them', async () => {
    // Assign a specification of the harness workspace: it becomes the source project.
    const specId = await assignSourceProject();

    // The current project has `briefs` (2.1.121): the set (`8tvwx2ry` row `Zestaw skilli`) is all four…
    // 2.2.8 (7.4-04): with one `releases:read` entry the list carries `c4s-workflow-implementer`.
    const list = await request(code.app).get(`${code.baseUrl}/external-skills`);
    expect(list.status).toBe(200);
    expect((list.body.skills as Array<{ slug: string }>).map((e) => e.slug)).toEqual(ALL_FOUR);
    expect((list.body.skills as Array<{ name: string }>).map((e) => e.name)).toContain('c4s-workflow-implementer');
    expect(list.body.sourceProject.id).toBe(specId);
    // …but the local save in a `code-write` project copies it without the implementers.
    const res = await saveLocal(code, {});
    expect(res.status).toBe(200);
    expect((res.body as SaveExternalSkillsLocallyResponse).skills.map((e) => e.slug)).toEqual(['spec-reader', 'refactor']);
    const tree = listTree(skillsDirOf(code));
    expect(tree.some((e) => e.split(path.sep)[0] === 'c4s-spec-reader')).toBe(true);
    expect(tree.some((e) => e.split(path.sep)[0] === 'c4s-refactor')).toBe(true);
    expect(tree.some((e) => e.split(path.sep)[0] === 'c4s-brief-implementer')).toBe(false);
    expect(tree.some((e) => e.split(path.sep)[0] === 'c4s-workflow-implementer')).toBe(false);
    // The saved reader carries the SOURCE project's identity, not the code project's.
    const saved = fs.readFileSync(path.join(skillsDirOf(code), 'c4s-spec-reader', 'SKILL.md'), 'utf8');
    expect(saved).toContain(`--project '${specId}'`);
    expect(saved).not.toContain(`--project '${code.projectId}'`);

    // The UI's default: every listed slug, implementers included. The save skips
    // them instead of refusing the call (the goal: "the local save skips…").
    const all = await saveLocal(code, { skills: ALL_FOUR });
    expect(all.status).toBe(200);
    expect((all.body as SaveExternalSkillsLocallyResponse).skills.map((e) => e.slug)).toEqual(['spec-reader', 'refactor']);
    const mixed = await saveLocal(code, { skills: ['spec-reader', 'brief-implementer'] });
    expect(mixed.status).toBe(200);
    expect((mixed.body as SaveExternalSkillsLocallyResponse).skills.map((e) => e.slug)).toEqual(['spec-reader']);
    // Only implementers named: nothing to copy, nothing written.
    const before = listTree(skillsDirOf(code));
    const only = await saveLocal(code, { skills: ['workflow-implementer'] });
    expect(only.status).toBe(200);
    expect(only.body).toEqual({ skills: [] });
    expect(listTree(skillsDirOf(code))).toEqual(before);
    expect(listTree(skillsDirOf(code)).some((e) => e.split(path.sep)[0] === 'c4s-brief-implementer')).toBe(false);
    expect(listTree(skillsDirOf(code)).some((e) => e.split(path.sep)[0] === 'c4s-workflow-implementer')).toBe(false);
    // A slug outside the source project's set still refuses the whole call.
    const unknown = await saveLocal(code, { skills: ['spec-reader', 'nope'] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] in a Codebase project (no subject `patches`) no skill generation — the ZIP, `c4s install-skills`, the local save — creates `.claude4spec/patches/`', async () => {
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

    // The local save into the `skills` root.
    const res = await saveLocal(code, {});
    expect(res.status).toBe(200);
    expect((res.body as SaveExternalSkillsLocallyResponse).skills.length).toBeGreaterThan(0);
    for (const entry of (res.body as SaveExternalSkillsLocallyResponse).skills) {
      for (const f of entry.files) expect(f).not.toMatch(/patches/);
    }
    expect(fs.existsSync(patches)).toBe(false);
  });

  it('[section:ix972143] a package saved by the local save in a Codebase project declares `contextTypes: [chat]`, so it is not on the `<available_skills>` list of a `codebase_chat` or `code_reader` turn (no shell to run `c4s`)', async () => {
    // Arrange on its own: a source project with `briefs`, and a local save of `c4s-refactor`
    // and `c4s-spec-reader` (no state taken from another test).
    await assignSourceProject();
    const saved = await saveLocal(code, { skills: ['spec-reader', 'refactor'] });
    expect(saved.status).toBe(200);
    expect((saved.body as SaveExternalSkillsLocallyResponse).skills.map((e) => e.slug)).toEqual(['spec-reader', 'refactor']);
    const raw = fs.readFileSync(path.join(skillsDirOf(code), 'c4s-refactor', 'SKILL.md'), 'utf8');
    expect(matter(raw, {}).data.contextTypes).toEqual(['chat']);

    // A new thread's listing: the project's registry over its `skills` root, as the
    // context builds it, read for the first turn of a `code_reader` thread.
    // Only to locate the root of kind `skills` (`.claude4spec/skills`), as the project-rooted source does.
    const roots = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    expect(path.join(code.cwd, roots.byKind('skills')[0]!.dir)).toBe(skillsDirOf(code));
    const skillRegistry = SkillRegistry.load([], { rescanTtlMs: 0 });
    registerProjectRootedSkills(skillRegistry, roots, code.cwd);
    const { listing } = new SkillResolver(skillRegistry, code.cwd).resolveForContext('code_reader', { writingStyle: null });
    expect(listing.map((e) => e.slug)).not.toContain('c4s-refactor');
    expect(listing.map((e) => e.slug)).not.toContain('c4s-spec-reader');
    // 2.1.151 (`ix972143`): nor of a `codebase_chat` turn — it has no shell either.
    const codebaseChat = new SkillResolver(skillRegistry, code.cwd).resolveForContext('codebase_chat', { writingStyle: null });
    expect(codebaseChat.listing.map((e) => e.slug)).not.toContain('c4s-refactor');
    expect(codebaseChat.listing.map((e) => e.slug)).not.toContain('c4s-spec-reader');
    // The package is a valid registry entry: the same registry resolves it for a `chat` turn.
    const chat = new SkillResolver(skillRegistry, code.cwd).resolveForContext('chat', { writingStyle: null });
    expect(chat.listing.map((e) => e.slug)).toEqual(expect.arrayContaining(['c4s-refactor', 'c4s-spec-reader']));
    const prompt = buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'shop-code',
      cwd: code.cwd,
      roots: [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as unknown as Parameters<typeof buildSystemPrompt>[0]['roots'],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'code_reader',
      interactionRules: CONTEXT_TYPE_REGISTRY.code_reader.interactionRules,
      pages: false,
      entities: false,
      projectType: 'codebase',
      mcpInventory: [{ name: 'skill-tools', tools: ['load_skill_file'] }],
      availableSkills: listing,
      specLanguage: 'Polish',
      conversationalLanguage: 'English',
      planMode: false,
      agentPathScope: { allowedPaths: [], disallowedPaths: [], artifactDenyDirs: [], pageRootDirs: [] },
      agentFilesystemAccess: { enabled: false },
    });
    const block = /<available_skills>[\s\S]*?<\/available_skills>/.exec(prompt)?.[0] ?? '';
    expect(block).not.toContain('slug="c4s-refactor"');
    expect(block).not.toContain('slug="c4s-spec-reader"');
  });
});
