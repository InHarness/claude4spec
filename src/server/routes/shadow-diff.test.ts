/**
 * 2.1.46 (M17) — the shadow comparison `GET /api/shadow-diff` (endpoint
 * `get-api-shadow-diff`, dto `shadow-diff-response`, spec-operation
 * `shadow-diff`): `ReleaseService.shadowDiff` → `computeShadowDiff` over the
 * M28 primitives and the M17 two-state delta core.
 *
 * 2.1.121 (M56 `22u3o5bx`, `jssreefn`, `nemiv2qh`, L13 `n8q4uesw`): the
 * subject is the REPOSITORY. The route lies outside the project prefix and
 * is addressed by `repoRoot` + the shadow id; the delta is grouped by the
 * projects of the repository the shadow changes, with `releaseProjects`,
 * `outsideProjectFiles` (outside the roots of the repository's projects, the
 * set R) and `planFiles` (every plan file, no exemptions — no set E).
 *
 * Everything runs against a real temporary repository holding three
 * projects: `app-spec` at the root (pages + entities), `other-spec` in
 * `other/` (pages + entities) and `app-code` in `code/` (a Codebase project:
 * one code root of kind `sources`). Shadows are `refs/runs/<id>` refs grown
 * from an older master commit. The trial merge needs git ≥ 2.38; its version
 * is INJECTED.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { EntityStore } from '../services/entity-store.js';
import { FileSerializer } from '../services/file-serializer.js';
import type { FileVersionService } from '../services/file-version.js';
import { GitService } from '../services/git.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseService, type WorkspaceProjectDir } from '../services/release.js';
import { ReleaseFileStore } from '../services/release-store.js';
import type { TagsService } from '../services/tags.js';
import type { VersionService } from '../services/versions.js';
import type { ShadowDiffResponse } from '../../shared/entities.js';
import { errorHandler } from './errors.js';
import { shadowDiffRouter } from './shadow-diff.js';
import { workspaceShadowRepos } from './shadow-repo.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

const pageSerializer = new FileSerializer({} as unknown as ConstructorParameters<typeof FileSerializer>[0]);
const host = {
  getEntity: () => null,
  listEntities: () => [],
  getAvailable: () => true,
  diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
} as unknown as PluginHost;

const STAMP = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', payloadVersion: 1 };
const entityFile = (payload: Record<string, unknown>): string => JSON.stringify({ ...payload, ...STAMP }, null, 2) + '\n';
const noSuppress = { suppress: () => {} } as SelfWriteSuppressor;

type GitVersionHolder = { gitVersion(): Promise<string | null> };

/** 2.1.116 (M55 `j8svkkoq`, dto `remote-run-task`): the `task` of a Remote Run of `projectId` on the plan `artifactPath`. */
const planTask = (projectId: string, artifactPath: string): Record<string, unknown> => ({
  version: 1,
  projectId,
  workflow: 'plan-execution',
  artifact: { kind: 'plan', projectId, path: artifactPath },
});
const runRecord = (runId: string, task: unknown): string => JSON.stringify({ runId, task, outcome: 'done' }) + '\n';

describe('M56 shadow diff — GET /api/shadow-diff, addressed by the repository (2.1.121)', () => {
  let dir: string;
  let otherDir: string;
  let codeDir: string;
  const dbs: Database.Database[] = [];
  let app: express.Express;
  let appSpec: ReleaseService;
  let n = 0;
  /** The master commit the shadows branch from. */
  let c1: string;

  const write = (rel: string, content: string | Buffer): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const rmFile = (rel: string): void => fs.rmSync(path.join(dir, rel));
  const commitAll = async (message: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  /** A `refs/runs/<id>` ref: `edit()` on top of `from`, committed; HEAD comes back to `main`. */
  const shadow = async (id: string, from: string, edit: () => void, message = 'Shadow turn'): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    const tip = await commitAll(message);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const get = (query: Record<string, string>) => request(app).get('/api/shadow-diff').query(query);
  const getShadow = (ref: string) => get({ repoRoot: dir, ref });

  /** A spec project (pages + entities) in `projectDir`. */
  const specService = (projectDir: string, projectId: string): ReleaseService => {
    const pages = path.join(projectDir, 'pages');
    fs.mkdirSync(pages, { recursive: true });
    const db = new Database(':memory:');
    runMigrations(db);
    dbs.push(db);
    const store = new ReleaseFileStore(projectDir, '.claude4spec/releases', noSuppress);
    store.ensureRoot();
    const svc = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      projectDir,
      ['pages'],
      [pages],
    );
    svc.setReleaseStore(store);
    svc.setGitService(new GitService(projectDir, [pages]));
    svc.setReleaseFlagRootDirs([pages, path.join(projectDir, '.claude4spec', 'entities')]);
    svc.setEntityStore(new EntityStore(projectDir, '.claude4spec/entities', noSuppress, {} as RawEntityReader, host));
    svc.setProjectId(projectId);
    return svc;
  };

  /** A Codebase project in `projectDir`: one code root of kind `sources` at `.`, without `.claude4spec`. */
  const codeService = (projectDir: string, projectId: string): ReleaseService => {
    const db = new Database(':memory:');
    runMigrations(db);
    dbs.push(db);
    const store = new ReleaseFileStore(projectDir, '.claude4spec/releases', noSuppress);
    store.ensureRoot();
    const svc = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      projectDir,
      [],
      [],
    );
    svc.setReleaseStore(store);
    svc.setGitService(new GitService(projectDir, [], undefined, null, null, { sourceRootDirs: [projectDir], hasPages: false }));
    svc.setReleaseFlagRootDirs([projectDir]);
    svc.setFileRoots([
      { rootId: 'sources', dir: projectDir, excludes: (rel) => rel === '.claude4spec' || rel.startsWith('.claude4spec/') },
    ]);
    svc.setEntitiesCapability(false);
    svc.setProjectId(projectId);
    return svc;
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-diff-')));
    otherDir = path.join(dir, 'other');
    codeDir = path.join(dir, 'code');
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'App spec' }, null, 2));
    write('other/.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'Other spec' }, null, 2));
    write('code/.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'App code' }, null, 2));

    appSpec = specService(dir, 'app-spec');
    const otherSpec = specService(otherDir, 'other-spec');
    const appCode = codeService(codeDir, 'app-code');
    const all = [appSpec, otherSpec, appCode];
    const projectDirs: WorkspaceProjectDir[] = [
      { id: 'app-spec', name: 'App spec', dir },
      { id: 'other-spec', name: 'Other spec', dir: otherDir },
      { id: 'app-code', name: 'App code', dir: codeDir, projectType: 'codebase' },
    ];
    for (const svc of all) {
      svc.setWorkspaceHome(() => dir);
      svc.setWorkspaceProjects(() => projectDirs.map((p) => p.id));
      svc.setWorkspaceProjectDirs(() => projectDirs);
      svc.setRepoReleaseServices(() => all);
    }

    app = express();
    app.use(express.json());
    app.use(
      '/api/shadow-diff',
      shadowDiffRouter(
        workspaceShadowRepos(() => [
          { dir, releases: appSpec },
          { dir: otherDir, releases: otherSpec },
          { dir: codeDir, releases: appCode },
        ]),
      ),
    );
    app.use(errorHandler);

    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    write('pages/a.md', 'A one');
    write('pages/b.md', 'B one');
    write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'v1' }));
    write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: false\n---\n# P\n\nThe entry plan.\n');
    write('.claude4spec/plans/gone.md', '---\ntitle: Gone\n---\n# Gone\n');
    write('other/pages/x.md', 'X one');
    write('code/src/a.ts', 'export const a = 1;\n');
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const db of dbs.splice(0)) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ── addressing ────────────────────────────────────────────────────────────

  it('[entity:get-api-shadow-diff] [section:22u3o5bx] GET /api/shadow-diff?repoRoot=<abs>&ref=<id> answers 200 outside the project prefix; no, empty, relative or project-less repoRoot → 400 VALIDATION; no ref → 400 VALIDATION; unknown ref → 404 SHADOW_NOT_FOUND; no repository under repoRoot → 400 GIT_UNAVAILABLE', async () => {
    const tip = await shadow('run-1/spec', c1, () => write('pages/a.md', 'A shadow'));

    const ok = await getShadow('run-1/spec');
    expect(ok.status).toBe(200);
    expect(ok.body.shadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    // Both travel percent-encoded in the query.
    const encoded = await request(app).get(`/api/shadow-diff?repoRoot=${encodeURIComponent(dir)}&ref=${encodeURIComponent('run-1/spec')}`);
    expect(encoded.status).toBe(200);

    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-diff-none-')));
    try {
      for (const bad of [
        await get({ ref: 'run-1/spec' }),
        await get({ repoRoot: '', ref: 'run-1/spec' }),
        await get({ repoRoot: 'relative/dir', ref: 'run-1/spec' }),
        await get({ repoRoot: elsewhere, ref: 'run-1/spec' }),
        await get({ repoRoot: dir }),
        await get({ repoRoot: dir, ref: '' }),
      ]) {
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe('VALIDATION');
      }
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }

    const unknown = await getShadow('no-such-shadow');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('SHADOW_NOT_FOUND');

    fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));
    const off = await getShadow('run-1/spec');
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[ac:ac-workspace-shadows-otwiera-sie-poza-pr] [section:2obw0p2u] mounting: the shadow routes are mounted once per process outside the project prefix — the project context no longer mounts them', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const index = fs.readFileSync(path.resolve(here, '../index.ts'), 'utf8');
    expect(index).toMatch(/app\.use\('\/api\/shadow-diff', shadowDiffRouter\(shadowRepos\)\)/);
    expect(index).toMatch(/app\.use\('\/api\/shadow-conflict', shadowConflictRouter\(shadowRepos\)\)/);
    expect(index).toMatch(/app\.use\('\/api\/shadow-file-diff', shadowFileDiffRouter\(shadowRepos\)\)/);
    expect(index).toMatch(/app\.use\('\/api\/shadow-reject', shadowRejectRouter\(shadowRepos\)\)/);
    expect(index).toMatch(/app\.use\('\/api\/shadow-accept', shadowAcceptRouter\(shadowRepos\)\)/);
    const ctx = fs.readFileSync(path.resolve(here, '../workspace/project-context.ts'), 'utf8');
    expect(ctx).not.toMatch(/router\.use\('\/shadow-(diff|conflict|file-diff|accept|reject)'/);
  });

  // ── the groups, releaseProjects, outsideProjectFiles ─────────────────────

  it('[ac:ac-get-api-shadow-diff-cienia-zmieniajac] [section:jssreefn] [entity:shadow-diff-response] a shadow changing two spec projects and a Codebase project answers one group per project — the spec groups with their page and entity delta, the Codebase group with its files — and releaseProjects names the three', async () => {
    await shadow('run-1/spec', c1, () => {
      write('pages/a.md', 'A shadow');
      write('.claude4spec/entities/endpoint/e3.json', entityFile({ summary: 'fresh' }));
      write('other/pages/x.md', 'X shadow');
      write('code/src/a.ts', 'export const a = 2;\n');
      write('code/src/b.ts', 'export const b = 1;\n');
    });
    // The master moves on after the shadow branched: the merge keeps its change out of the delta.
    write('pages/b.md', 'B master');
    await commitAll('C2');

    const res = await getShadow('run-1/spec');
    expect(res.status).toBe(200);
    const body = res.body as ShadowDiffResponse;
    expect(body.mode).toBe('merge');
    expect(body.projects.map((p) => [p.projectId, p.projectName, p.kind])).toEqual([
      ['app-code', 'App code', 'files'],
      ['app-spec', 'App spec', 'spec'],
      ['other-spec', 'Other spec', 'spec'],
    ]);
    const [code, spec, other] = body.projects;
    expect(code!.files).toEqual([
      { path: 'code/src/a.ts', status: 'modified' },
      { path: 'code/src/b.ts', status: 'added' },
    ]);
    expect(code!.entities).toBeUndefined();
    expect(spec!.pages!.map((p) => `${p.rootId}/${p.path}:${p.op}`)).toEqual(['pages/a.md:modified']);
    expect(spec!.entities!.map((e) => `${e.type}/${e.slug}:${e.op}`)).toEqual(['endpoint/e3:created']);
    expect(spec!.before).toEqual({});
    expect(other!.pages!.map((p) => `${p.rootId}/${p.path}:${p.op}`)).toEqual(['pages/x.md:modified']);
    expect(body.releaseProjects).toEqual([
      { projectId: 'app-code', projectName: 'App code' },
      { projectId: 'app-spec', projectName: 'App spec' },
      { projectId: 'other-spec', projectName: 'Other spec' },
    ]);
    expect(body.outsideProjectFiles).toEqual([]);
    expect(body.touchesReleases).toBe(false);
  });

  it('[ac:ac-get-api-shadow-diff-cienia-zmieniajac-2] [section:nemiv2qh] [section:n8q4uesw] outsideProjectFiles lists the paths outside the roots of the repository\'s projects — a file at the repository root, `.claude4spec` of the Codebase project outside its code root — and skips the own Remote Run\'s record directory', async () => {
    await shadow('run-plan-0007/work', c1, () => {
      write('README.md', '# readme\n');
      write('code/.claude4spec/config.json', JSON.stringify({ name: 'changed' }));
      write('code/src/a.ts', 'export const a = 3;\n');
      write('.claude4spec/runs/run-plan-0007/run.json', runRecord('run-plan-0007', planTask('app-spec', 'p.md')));
      write('.claude4spec/runs/run-plan-0008/run.json', runRecord('run-plan-0008', planTask('app-spec', 'p.md')));
    });
    const body = (await getShadow('run-plan-0007/work')).body as ShadowDiffResponse;
    expect(body.outsideProjectFiles).toEqual(['.claude4spec/runs/run-plan-0008/run.json', 'README.md', 'code/.claude4spec/config.json']);
    expect(body.releaseProjects).toEqual([{ projectId: 'app-code', projectName: 'App code' }]);
    expect(body.plan).toEqual({ projectId: 'app-spec', path: 'p.md' });
  });

  it('[section:nemiv2qh] [entity:shadow-diff-response] a shadow changing nothing but plans has releaseProjects with the Remote Run\'s project as a stand-in (`noContentChanges: true`); without a readable Remote Run record the list is empty', async () => {
    await shadow('run-plan-0002/work', c1, () => {
      write('.claude4spec/runs/run-plan-0002/run.json', runRecord('run-plan-0002', planTask('app-spec', 'p.md')));
      write('other/.claude4spec/plans/new.md', '---\ntitle: New\n---\n# New\n');
    });
    const withRecord = (await getShadow('run-plan-0002/work')).body as ShadowDiffResponse;
    expect(withRecord.releaseProjects).toEqual([{ projectId: 'app-spec', projectName: 'App spec', noContentChanges: true }]);
    expect(withRecord.outsideProjectFiles).toEqual([]);
    // The plan's project is changed only in its plans root: a spec group with empty lists.
    expect(withRecord.projects).toEqual([
      { projectId: 'other-spec', projectName: 'Other spec', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} },
    ]);

    await shadow('misc/spec', c1, () => write('other/.claude4spec/plans/new.md', '---\ntitle: New\n---\n# New\n'));
    const without = (await getShadow('misc/spec')).body as ShadowDiffResponse;
    expect(without.releaseProjects).toEqual([]);
  });

  it('[section:nemiv2qh] touchesReleases is set by a change in the `releases` root of any project of the repository; that root is no release-flag root', async () => {
    await shadow('rel/spec', c1, () => write('other/.claude4spec/releases/v9.json', '{}\n'));
    const body = (await getShadow('rel/spec')).body as ShadowDiffResponse;
    expect(body.touchesReleases).toBe(true);
    expect(body.outsideProjectFiles).toEqual([]);
    expect(body.releaseProjects).toEqual([]);
  });

  // ── planFiles ─────────────────────────────────────────────────────────────

  it('[ac:ac-cien-runu-dodajacy-plan-w-innym-proje] [ac:ac-cien-runu-usuwajacy-plan-inny-niz-pla] [ac:ac-cien-ustawiajacy-applied-true-w-plani-5] [section:zafy2bde] [entity:shadow-diff-response] planFiles lists every plan file the shadow adds, modifies or deletes in the plans roots of the repository\'s projects — the entry plan with `entryPlan` and `entryPlanFlag` — and none of them is outside', async () => {
    await shadow('run-plan-0003/work', c1, () => {
      write('.claude4spec/runs/run-plan-0003/run.json', runRecord('run-plan-0003', planTask('app-spec', 'p.md')));
      write('.claude4spec/plans/p.md', '---\ntitle: P done\napplied: true\n---\n# P\n\nThe entry plan, executed.\n');
      rmFile('.claude4spec/plans/gone.md');
      write('other/.claude4spec/plans/new.md', '---\ntitle: New in other\napplied: true\n---\n# New\n');
    });
    const body = (await getShadow('run-plan-0003/work')).body as ShadowDiffResponse;
    expect(body.planFiles).toEqual([
      { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/gone.md', title: 'Gone', status: 'deleted' },
      {
        projectId: 'app-spec',
        rootId: 'plans',
        path: '.claude4spec/plans/p.md',
        title: 'P done',
        status: 'modified',
        entryPlan: true,
        entryPlanFlag: true,
      },
      { projectId: 'other-spec', rootId: 'plans', path: 'other/.claude4spec/plans/new.md', title: 'New in other', status: 'added' },
    ]);
    expect(body.outsideProjectFiles).toEqual([]);
  });

  it('[ac:ac-cien-ustawiajacy-applied-false-w-plan] [section:zafy2bde] the entry plan set to `applied: false` is a `planFiles` item with `entryPlan` and no `entryPlanFlag`, and it forecasts no refusal', async () => {
    await shadow('run-plan-0004/work', c1, () => {
      write('.claude4spec/runs/run-plan-0004/run.json', runRecord('run-plan-0004', planTask('app-spec', 'p.md')));
      write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: false\nowner: x\n---\n# P\n');
    });
    const body = (await getShadow('run-plan-0004/work')).body as ShadowDiffResponse;
    expect(body.planFiles).toEqual([
      { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/p.md', title: 'P', status: 'modified', entryPlan: true },
    ]);
    expect(body.outsideProjectFiles).toEqual([]);
  });

  it('[section:88mvpxhp] 2.2.20: the shadow list admits a Remote Run shadow by a plan in `.claude4spec/plans` of another project only when that project\'s type copy has the subject `plans` (agent, spec) — not in a codebase or workflow project, nor under an unknown copy', async () => {
    const tip = await shadow('run-plan-0009/work', c1, () => {
      write('.claude4spec/runs/run-plan-0009/run.json', runRecord('run-plan-0009', planTask('app-spec', 'p.md')));
      write('other/.claude4spec/plans/new.md', '---\ntitle: New in other\n---\n# New\n');
    });
    const admits = async (projectType: string | undefined): Promise<boolean> => {
      appSpec.setWorkspaceProjectDirs(() => [
        { id: 'app-spec', name: 'App spec', dir },
        { id: 'other-spec', name: 'Other spec', dir: otherDir, ...(projectType ? { projectType } : {}) },
        { id: 'app-code', name: 'App code', dir: codeDir, projectType: 'codebase' },
      ]);
      return appSpec.shadowListAdmitsByPlans({ id: 'run-plan-0009/work', tipSha: tip, baseSha: c1 }, dir);
    };
    // The subjects come from the record's type copy (no context of `other-spec` is built here).
    expect(await admits(undefined)).toBe(true);
    expect(await admits('spec')).toBe(true);
    expect(await admits('agent')).toBe(true);
    expect(await admits('codebase')).toBe(false);
    expect(await admits('workflow')).toBe(false);
    expect(await admits('no-such-type')).toBe(false);
    // An injected reading of the copies decides: the same record without `plans` gives no plans root.
    appSpec.setCapabilitiesOfCopy(() => new Set(['pages']));
    appSpec.setWorkspaceProjectDirs(() => [
      { id: 'app-spec', name: 'App spec', dir },
      { id: 'other-spec', name: 'Other spec', dir: otherDir },
    ]);
    expect(await appSpec.shadowListAdmitsByPlans({ id: 'run-plan-0009/work', tipSha: tip, baseSha: c1 }, dir)).toBe(false);
  });

  // ── artifactFiles (2.1.149, M56 pd86miv4) ─────────────────────────────────

  it('[ac:ac-get-api-shadow-diff-dla-cienia-dodaja] [section:pd86miv4] [entity:shadow-diff-response] a shadow adding a patch in the specification carries that patch in `artifactFiles`, not in `outsideProjectFiles` nor in a project group', async () => {
    await shadow('run-patch/spec', c1, () => write('.claude4spec/patches/p-1.md', '---\napplied: false\n---\n# Patch\n'));
    const body = (await getShadow('run-patch/spec')).body as ShadowDiffResponse;
    expect(body.artifactFiles).toEqual([
      { projectId: 'app-spec', rootId: 'patches', rootKind: 'patches', path: '.claude4spec/patches/p-1.md', status: 'added' },
    ]);
    expect(body.outsideProjectFiles).toEqual([]);
    expect(body.planFiles).toEqual([]);
    const group = body.projects.find((p) => p.projectId === 'app-spec');
    expect(group?.pages ?? []).toEqual([]);
    expect(group?.entities ?? []).toEqual([]);
  });

  it('[ac:ac-get-api-shadow-diff-dla-cienia-zmieni] [section:pd86miv4] a shadow changing only the `implemented` flag of a brief carries the brief in `artifactFiles` with the status `modified`', async () => {
    write('code/.claude4spec/briefs/b-1.md', '---\ntype: brief\nimplemented: false\n---\n# Brief\n');
    const c2 = await commitAll('C2 brief');
    await shadow('run-brief/work', c2, () =>
      write('code/.claude4spec/briefs/b-1.md', '---\ntype: brief\nimplemented: true\n---\n# Brief\n'),
    );
    const body = (await getShadow('run-brief/work')).body as ShadowDiffResponse;
    expect(body.artifactFiles).toEqual([
      { projectId: 'app-code', rootId: 'briefs', rootKind: 'briefs', path: 'code/.claude4spec/briefs/b-1.md', status: 'modified' },
    ]);
    expect(body.outsideProjectFiles).toEqual([]);
  });

  it('[section:pd86miv4] a shadow without changes in the patch and brief roots carries an empty `artifactFiles`', async () => {
    await shadow('run-1/spec', c1, () => write('pages/a.md', 'A shadow'));
    const body = (await getShadow('run-1/spec')).body as ShadowDiffResponse;
    expect(body.artifactFiles).toEqual([]);
  });

  // ── modes ─────────────────────────────────────────────────────────────────

  it('[section:jssreefn] a conflicting trial merge falls to `shadow-only` for the whole merge: the groups are read off merge-base..tip and the conflicted paths are listed', async () => {
    await shadow('run-1/spec', c1, () => {
      write('pages/a.md', 'A shadow');
      write('other/pages/x.md', 'X shadow');
    });
    write('pages/a.md', 'A master');
    await commitAll('C2');
    const body = (await getShadow('run-1/spec')).body as ShadowDiffResponse;
    expect(body.mode).toBe('shadow-only');
    expect(body.conflicts).toEqual(['pages/a.md']);
    expect(body.mergePreview).toBe(true);
    expect(body.projects.map((p) => p.projectId)).toEqual(['app-spec', 'other-spec']);
    expect(body.projects[0]!.pages!.map((p) => p.path)).toEqual(['a.md']);
  });

  it('[ac:ac-get-api-shadow-diff-w-trybie-shadow-o] [section:jssreefn] [entity:shadow-diff-response] in `shadow-only` mode each group carries the conflicted files lying in its project\'s roots — spec and files groups alike; a group without one has `[]`, and a conflicted file outside every project is only in the top-level list', async () => {
    await shadow('run-1/spec', c1, () => {
      write('pages/a.md', 'A shadow');
      write('other/pages/x.md', 'X shadow');
      write('code/src/a.ts', 'export const a = 2;\n');
      write('README.md', '# shadow readme\n');
    });
    write('pages/a.md', 'A master');
    write('code/src/a.ts', 'export const a = 3;\n');
    write('README.md', '# master readme\n');
    await commitAll('C2');
    const body = (await getShadow('run-1/spec')).body as ShadowDiffResponse;
    expect(body.mode).toBe('shadow-only');
    expect([...body.conflicts].sort()).toEqual(['README.md', 'code/src/a.ts', 'pages/a.md']);
    expect(body.projects.map((p) => [p.projectId, p.kind, p.conflicts])).toEqual([
      ['app-code', 'files', ['code/src/a.ts']],
      ['app-spec', 'spec', ['pages/a.md']],
      ['other-spec', 'spec', []],
    ]);
  });

  it('[ac:ac-get-api-shadow-diff-w-trybie-merge-zw] [section:jssreefn] [entity:shadow-diff-response] in `merge` mode every group — spec and files — carries an empty `conflicts` list', async () => {
    await shadow('run-1/spec', c1, () => {
      write('pages/a.md', 'A shadow');
      write('other/pages/x.md', 'X shadow');
      write('code/src/a.ts', 'export const a = 2;\n');
    });
    write('pages/b.md', 'B master');
    await commitAll('C2');
    const body = (await getShadow('run-1/spec')).body as ShadowDiffResponse;
    expect(body.mode).toBe('merge');
    expect(body.conflicts).toEqual([]);
    expect(body.projects.map((p) => [p.projectId, p.kind, p.conflicts])).toEqual([
      ['app-code', 'files', []],
      ['app-spec', 'spec', []],
      ['other-spec', 'spec', []],
    ]);
  });

  it('[section:jssreefn] without a git ≥ 2.38 the trial merge is unavailable: `shadow-only` with `mergePreview: false`', async () => {
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.30.0');
    await shadow('run-1/spec', c1, () => write('pages/a.md', 'A shadow'));
    const body = (await getShadow('run-1/spec')).body as ShadowDiffResponse;
    expect(body.mode).toBe('shadow-only');
    expect(body.mergePreview).toBe(false);
    expect(body.conflicts).toEqual([]);
  });

  // ── runState / stopSignal (2.1.176) ──────────────────────────────────────

  /**
   * A Remote Run shadow as the runner leaves it after a stop: the stop commit
   * (`edit`, the work of the stopped instance) and on top of it the record
   * commit with the record `record`.
   */
  const stoppedRunShadow = async (runId: string, record: Record<string, unknown>, edit: () => void): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, c1], dir);
    edit();
    await commitAll('Stop at waiting');
    write(`.claude4spec/runs/${runId}/run.json`, JSON.stringify({ runId, task: planTask('app-spec', 'p.md'), ...record }) + '\n');
    const tip = await commitAll(`run ${runId}: record`);
    await git(['update-ref', `refs/runs/${runId}/work`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const handoff = (runState?: string) => ({ summary: 's', decisions: [], conflicts: [], commits: [], ...(runState ? { runState } : {}) });

  it('[ac:ac-porownanie-cienia-remote-runu-zatrzym] [ac:ac-cien-remote-runu-zatrzymanego-na-wait] [section:7mnfazxx] [entity:shadow-diff-response] [entity:shadow-diff] a Remote Run stopped on `waiting` answers `runState: waiting`, carries the files of its stop commit and forecasts no refusal', async () => {
    await stoppedRunShadow('run-wait-0001', { outcome: 'done', handoff: handoff('waiting') }, () => write('pages/a.md', 'A by the agent'));
    const body = (await getShadow('run-wait-0001/work')).body as ShadowDiffResponse;
    expect(body.runState).toBe('waiting');
    expect(body.stopSignal).toBeUndefined();
    const spec = body.projects.find((p) => p.projectId === 'app-spec');
    expect(spec!.pages!.map((p) => `${p.rootId}/${p.path}:${p.op}`)).toEqual(['pages/a.md:modified']);
    // Nothing forecasts a refusal: the state of the run never gates the acceptance.
    expect(body.supersededBy).toBeUndefined();
    expect(body.conflicts).toEqual([]);
    expect(body.outsideProjectFiles).toEqual([]);
    expect(body.touchesReleases).toBe(false);
    expect(body.releaseProjects).toEqual([{ projectId: 'app-spec', projectName: 'App spec' }]);
  });

  it('[ac:ac-cien-remote-runu-anulowanego-w-runnin] [section:7mnfazxx] a Remote Run cancelled in `running` answers `runState: interrupted` with `stopSignal: cancel` and carries the files of the interrupted turn from its stop commit', async () => {
    await stoppedRunShadow('run-canc-0001', { outcome: 'partial', stopSignal: 'cancel', handoff: handoff('interrupted') }, () => {
      write('pages/b.md', 'B by the interrupted turn');
      write('code/src/a.ts', 'export const a = 9;\n');
    });
    const body = (await getShadow('run-canc-0001/work')).body as ShadowDiffResponse;
    expect(body.runState).toBe('interrupted');
    expect(body.stopSignal).toBe('cancel');
    expect(body.projects.map((p) => p.projectId)).toEqual(['app-code', 'app-spec']);
    expect(body.projects[0]!.files).toEqual([{ path: 'code/src/a.ts', status: 'modified' }]);
    expect(body.projects[1]!.pages!.map((p) => `${p.rootId}/${p.path}:${p.op}`)).toEqual(['pages/b.md:modified']);
  });

  it('[ac:ac-porownanie-cienia-remote-runu-ktorego] [section:7mnfazxx] a record without `handoff` gives no `runState` (its `stopSignal` still goes); a handoff without a state, a shadow outside a Remote Run and an unreadable record give neither — never a refusal', async () => {
    await stoppedRunShadow('run-nohd-0001', { outcome: 'failed', stopSignal: 'deadline' }, () => write('pages/a.md', 'A'));
    const noHandoff = await getShadow('run-nohd-0001/work');
    expect(noHandoff.status).toBe(200);
    expect(noHandoff.body.runState).toBeUndefined();
    expect(noHandoff.body.stopSignal).toBe('deadline');

    await stoppedRunShadow('run-nost-0001', { outcome: 'done', handoff: handoff() }, () => write('pages/a.md', 'A'));
    const noState = (await getShadow('run-nost-0001/work')).body as Record<string, unknown>;
    expect('runState' in noState).toBe(false);
    expect('stopSignal' in noState).toBe(false);

    await shadow('run-bad-00001/work', c1, () => {
      write('pages/a.md', 'A');
      write('.claude4spec/runs/run-bad-00001/run.json', '{ not json');
    });
    const unreadable = await getShadow('run-bad-00001/work');
    expect(unreadable.status).toBe(200);
    expect('runState' in unreadable.body).toBe(false);

    await shadow('misc/spec', c1, () => write('pages/a.md', 'A'));
    const notARun = (await getShadow('misc/spec')).body as Record<string, unknown>;
    expect('runState' in notARun).toBe(false);
    expect('stopSignal' in notARun).toBe(false);
  });

  // ── DTO ───────────────────────────────────────────────────────────────────

  it('[entity:shadow-diff-response] the payload carries every required field — mode, shadow, planFiles, artifactFiles, head, base, masterAhead, conflicts, mergePreview, outsideProjectFiles, releaseProjects, touchesReleases, commits, projects — plus the optional rejectSet, and no flat entities/pages/before or outsideSpecFiles', async () => {
    const tip = await shadow('run-1/spec', c1, () => write('pages/a.md', 'A shadow'), 'Shadow turn');
    const body = (await getShadow('run-1/spec')).body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        'artifactFiles',
        'base',
        'commits',
        'conflicts',
        'head',
        'masterAhead',
        'mergePreview',
        'mode',
        'outsideProjectFiles',
        'planFiles',
        'projects',
        'rejectSet',
        'releaseProjects',
        'shadow',
        'touchesReleases',
      ].sort(),
    );
    expect(body.rejectSet).toEqual([{ id: 'run-1/spec', tipSha: tip }]);
    expect((body.commits as Array<{ subject: string }>).map((c) => c.subject)).toEqual(['Shadow turn']);
    expect(body.base).toEqual({ sha: c1 });
  });
});
