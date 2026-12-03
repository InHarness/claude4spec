/**
 * 2.1.46 (M17) — the shadow comparison `GET /api/shadow-diff` (endpoint
 * `get-api-shadow-diff`, dto `shadow-diff-response`, spec-operation
 * `shadow-diff`): `ReleaseService.shadowDiff` → `computeShadowDiff` over the
 * M28 primitives and the M17 two-state delta core.
 *
 * Everything runs against a real temporary repository: the master on `main`,
 * shadows as `refs/runs/<id>` refs grown from an older master commit. The trial
 * merge needs git ≥ 2.38; its version is INJECTED (the `gitVersion` read the
 * M28 gate uses), so the old-git path never depends on the host's git.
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
import { GitRepoLock, GitService } from '../services/git.js';
import { recordBlobReads } from '../../../tests/helpers/record-blob-reads.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseService } from '../services/release.js';
import { ReleaseFileStore } from '../services/release-store.js';
import type { TagsService } from '../services/tags.js';
import type { VersionService } from '../services/versions.js';
import type { ShadowDiffResponse } from '../../shared/entities.js';
import { errorHandler } from './errors.js';
import { releasesRouter } from './releases.js';
import { shadowDiffRouter } from './shadow-diff.js';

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

type GitVersionHolder = { gitVersion(): Promise<string | null> };

describe('M17 shadow diff — GET /api/shadow-diff (2.1.46)', () => {
  let dir: string;
  let pagesDir: string;
  let db: Database.Database;
  let gitService: GitService;
  let releaseService: ReleaseService;
  let app: express.Express;
  let n = 0;
  /** The master commits of the base scenario. */
  let c1: string;
  let c2: string;

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commitAll = async (message: string, body?: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', message, ...(body ? ['-m', body] : [])], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  /** A `refs/runs/<id>` ref: `edit()` on top of `from`, committed (one commit per message); HEAD comes back to `main`. */
  const shadow = async (
    id: string,
    from: string,
    commits: Array<{ edit: () => void; message: string; body?: string }>,
  ): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    let tip = from;
    for (const c of commits) {
      c.edit();
      tip = await commitAll(c.message, c.body);
    }
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const rmFile = (rel: string): void => fs.rmSync(path.join(dir, rel));
  /** 2.1.111 (M28): the only way to take git away — no repository is detected any more (no `git.enabled` switch). */
  const hideRepo = (): void => fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));

  /** The repository as a value — the index bytes read first, status without optional locks. */
  const repoState = async (): Promise<{ head: string; symbolicHead: string; refs: string; index: string; worktree: Record<string, string | null>; status: string; mergeInProgress: boolean }> => {
    const index = fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64');
    const read = (rel: string): string | null => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null);
    return {
      index,
      head: (await git(['rev-parse', 'HEAD'], dir)).trim(),
      symbolicHead: (await git(['symbolic-ref', '-q', 'HEAD'], dir)).trim(),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
      worktree: Object.fromEntries(
        ['pages/a.md', 'pages/b.md', 'pages/c.md', '.claude4spec/entities/endpoint/e2.json'].map((f) => [f, read(f)]),
      ),
      mergeInProgress: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')),
    };
  };

  const get = (ref?: string) => {
    const req = request(app).get('/api/shadow-diff');
    return ref === undefined ? req : req.query({ ref });
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-diff-')));
    pagesDir = path.join(dir, 'pages');
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test' }, null, 2));

    db = new Database(':memory:');
    runMigrations(db);
    gitService = new GitService(dir, [pagesDir]);
    const releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    releaseService = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    releaseService.setReleaseStore(releaseStore);
    releaseService.setGitService(gitService);
    releaseService.setReleaseFlagRootDirs([pagesDir, path.join(dir, '.claude4spec', 'entities')]);
    releaseService.setEntityStore(
      new EntityStore(dir, '.claude4spec/entities', { suppress: () => {} } as SelfWriteSuppressor, {} as RawEntityReader, host),
    );

    app = express();
    app.use(express.json());
    app.use('/api/releases', releasesRouter(releaseService));
    app.use('/api/shadow-diff', shadowDiffRouter(releaseService));
    app.use(errorHandler);

    // The trial merge is available unless a test injects an older git.
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    // C1: the commit the shadows branch from.
    write('pages/a.md', 'A one');
    write('pages/b.md', 'B one');
    write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'v1' }));
    write('.claude4spec/entities/endpoint/e2.json', entityFile({ summary: 'keep' }));
    write('.claude4spec/releases/v1.json', JSON.stringify({ name: 'v1' }) + '\n');
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The base scenario: the shadow edits `a.md`, deletes `e2`, creates `e3`; the master then edits `b.md` (C2, HEAD). */
  const baseScenario = async (): Promise<string> => {
    const tip = await shadow('run-1/spec', c1, [
      {
        edit: () => {
          write('pages/a.md', 'A shadow');
          rmFile('.claude4spec/entities/endpoint/e2.json');
          write('.claude4spec/entities/endpoint/e3.json', entityFile({ summary: 'fresh' }));
        },
        message: 'Shadow turn',
      },
    ]);
    write('pages/b.md', 'B master');
    c2 = await commitAll('C2');
    return tip;
  };

  /** The conflict scenario: like the base one, but the master also edits `a.md` — the trial merge conflicts. */
  const conflictScenario = async (): Promise<string> => {
    const tip = await shadow('run-1/spec', c1, [
      {
        edit: () => {
          write('pages/a.md', 'A shadow');
          rmFile('.claude4spec/entities/endpoint/e2.json');
          write('.claude4spec/entities/endpoint/e3.json', entityFile({ summary: 'fresh' }));
        },
        message: 'Shadow turn',
      },
    ]);
    write('pages/a.md', 'A master');
    write('pages/b.md', 'B master');
    c2 = await commitAll('C2');
    return tip;
  };

  const ops = (body: ShadowDiffResponse) => ({
    entities: body.entities.map((e) => `${e.type}/${e.slug}:${e.op}`).sort(),
    pages: body.pages.map((p) => `${p.rootId}/${p.path}:${p.op}`).sort(),
  });

  const addedLines = (body: ShadowDiffResponse, page: string): string[] =>
    (body.pages.find((p) => p.path === page)?.modified_sections ?? []).flatMap((s) =>
      s.line_diff.lines.filter((l) => l.op === 'added').map((l) => l.content),
    );

  // ── endpoint + DTO ────────────────────────────────────────────────────────

  it('[entity:get-api-shadow-diff] GET /api/shadow-diff?ref=<id> answers 200 with ShadowDiffResponse; no ref → 400 VALIDATION; no repository → 400 GIT_UNAVAILABLE; unknown ref → 404 SHADOW_NOT_FOUND', async () => {
    const tip = await baseScenario();

    const ok = await get('run-1/spec');
    expect(ok.status).toBe(200);
    expect(ok.body.shadow).toEqual({ id: 'run-1/spec', tipSha: tip });

    // The id contains `/`: it travels percent-encoded in the query, never in a path segment.
    const encoded = await request(app).get(`/api/shadow-diff?ref=${encodeURIComponent('run-1/spec')}`);
    expect(encoded.status).toBe(200);
    expect(encoded.body.shadow.id).toBe('run-1/spec');

    for (const bad of [await get(), await get(''), await request(app).get('/api/shadow-diff?ref=a&ref=b')]) {
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }

    const unknown = await get('no-such-shadow');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('SHADOW_NOT_FOUND');

    hideRepo();
    const off = await get('run-1/spec');
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[entity:get-api-shadow-diff] [section:nemiv2qh] GET /api/shadow-diff?ref=<runId>/work (2.1.64) — in a workspace with a home, outsideSpecFiles skips the own Run record directory and keeps another Run\'s record directory, a root of another project and other files', async () => {
    // The workspace home is the repository root; another project of the workspace lives in `other/`.
    releaseService.setWorkspaceHome(() => dir);
    const tip = await shadow('run-7/work', c1, [
      {
        edit: () => {
          write('pages/a.md', 'A shadow');
          write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7"}\n');
          write('.claude4spec/runs/run-7/report.md', '# Run 7\n');
          write('.claude4spec/runs/run-8/run.json', '{"runId":"run-8"}\n');
          write('other/pages/x.md', 'X shadow');
          write('src/app.ts', 'export {};\n');
        },
        message: 'Run turn',
      },
    ]);
    const res = await get('run-7/work');
    expect(res.status).toBe(200);
    expect(res.body.shadow).toEqual({ id: 'run-7/work', tipSha: tip });
    expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/runs/run-8/run.json', 'other/pages/x.md', 'src/app.ts']);
    expect(res.body.touchesReleases).toBe(false);

    // Without a home there is no exemption: the own record directory is outside the specification too.
    releaseService.setWorkspaceHome(() => null);
    const noHome = await get('run-7/work');
    expect(noHome.body.outsideSpecFiles).toEqual(
      expect.arrayContaining(['.claude4spec/runs/run-7/report.md', '.claude4spec/runs/run-7/run.json']),
    );
  });

  describe('2.1.100 (M56) — `plan`: the entry plan of the Run, read off the Run record in the shadow tip', () => {
    const RUN = 'run-plan-0001';
    /** A `<RUN>/work` shadow whose tip carries `record` (raw text) as the Run's `run.json`; the home is the repo root. */
    const runShadow = async (record: string | null, id = `${RUN}/work`): Promise<string> => {
      releaseService.setWorkspaceHome(() => dir);
      releaseService.setWorkspaceProjects(() => ['app-spec', 'other-spec']);
      return shadow(id, c1, [
        {
          edit: () => {
            write('pages/a.md', 'A shadow');
            if (record !== null) write(`.claude4spec/runs/${id.replace(/\/work$/, '')}/run.json`, record);
          },
          message: 'Run turn',
        },
      ]);
    };
    const rec = (input: unknown): string => JSON.stringify({ runId: RUN, input, outcome: 'done' }) + '\n';

    it('[ac:ac-porownanie-cienia-runu-zleconego-z-pl] the comparison of a Run shadow ordered from a plan carries `plan` with the project and path of the record input in the tip — also with no local Run registry row', async () => {
      await runShadow(rec({ kind: 'plan', projectId: 'other-spec', path: 'feature-x.md' }));
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.plan).toEqual({ projectId: 'other-spec', path: 'feature-x.md' });
      // Between `rejectSet` and (2.1.110) `planFiles`, which comes right before `head`.
      const keys = Object.keys(res.body);
      expect(keys.indexOf('plan')).toBe(keys.indexOf('planFiles') - 1);
      expect(keys.indexOf('planFiles')).toBe(keys.indexOf('head') - 1);
    });

    it('[ac:ac-porownanie-cienia-runu-zleconego-z-pl] the record is read in the TIP: a record only in the working tree gives no `plan`', async () => {
      await runShadow(null);
      write(`.claude4spec/runs/${RUN}/run.json`, rec({ kind: 'plan', projectId: 'app-spec', path: 'p.md' }));
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('plan');
    });

    it('[ac:ac-porownanie-cienia-runu-zleconego-z-pr] the comparison of a Run shadow ordered from a prompt carries no `plan`', async () => {
      await runShadow(rec({ kind: 'prompt', projectId: 'app-spec', prompt: 'do it' }));
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('plan');
    });

    it('[ac:ac-porownanie-cienia-runu-ze-sciezka-pla] the comparison of a Run shadow with a plan path containing `/` (or not ending in .md) carries no `plan`', async () => {
      await runShadow(rec({ kind: 'plan', projectId: 'app-spec', path: 'sub/p.md' }));
      expect((await get(`${RUN}/work`)).body).not.toHaveProperty('plan');
      await git(['update-ref', '-d', `refs/runs/${RUN}/work`], dir);
      await runShadow(rec({ kind: 'plan', projectId: 'app-spec', path: 'p.txt' }));
      expect((await get(`${RUN}/work`)).body).not.toHaveProperty('plan');
    });

    it("[ac:ac-porownanie-cienia-runu-z-projektem-sp] the comparison of a Run shadow with a project outside the workspace carries no `plan`", async () => {
      await runShadow(rec({ kind: 'plan', projectId: 'foreign-spec', path: 'p.md' }));
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('plan');
    });

    it('[ac:ac-porownanie-cienia-bez-czytelnego-reko] the comparison of a shadow without a readable Run record in the tip carries no `plan` (missing record, invalid JSON, no home, not a Run shadow)', async () => {
      await runShadow(null);
      expect((await get(`${RUN}/work`)).body).not.toHaveProperty('plan');
      await git(['update-ref', '-d', `refs/runs/${RUN}/work`], dir);
      await runShadow('{not json');
      expect((await get(`${RUN}/work`)).body).not.toHaveProperty('plan');
      // No workspace home → no record path, no `plan`.
      await git(['update-ref', '-d', `refs/runs/${RUN}/work`], dir);
      await runShadow(rec({ kind: 'plan', projectId: 'app-spec', path: 'p.md' }));
      releaseService.setWorkspaceHome(() => null);
      expect((await get(`${RUN}/work`)).body).not.toHaveProperty('plan');
      // A runId off the runner pattern / an id not of the form `<runId>/work`.
      await runShadow(rec({ kind: 'plan', projectId: 'app-spec', path: 'p.md' }), 'run-7/work');
      expect((await get('run-7/work')).body).not.toHaveProperty('plan');
    });

    it('[ac:ac-porownanie-cienia-bez-czytelnego-reko-2] the comparison of a shadow without a readable Run record in the tip succeeds (no error from the endpoint)', async () => {
      await runShadow('{not json');
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('merge');
      expect(res.body.shadow.id).toBe(`${RUN}/work`);
    });
  });

  describe('2.1.110 (M56 qiujabss / vtilrlp4 / zafy2bde) — `planFiles`: the plan files of a Run shadow in the set E and the entry plan\'s flag, exempted from outsideSpecFiles', () => {
    const RUN = 'run-prop-0001';
    const P_BASE = '---\ntitle: P\napplied: false\n---\n# P\n\nThe entry plan.\n';
    const Q_BASE = '---\ntitle: Q\n---\n# Q\n\nThe base body.\n';
    const O_BASE = '---\ntitle: O\n---\n# O (other project)\n';
    const PLAN_INPUT = { kind: 'plan', projectId: 'app-spec', path: 'p.md' };
    type ProjectDir = { id: string; name: string; dir: string; projectType?: string };

    /**
     * Plans on the master (app-spec: p.md, q.md; other-spec in `other/`: o.md) committed as the
     * base; a `<id>` shadow on top of it writing `record` (raw text, `null`: none) as the Run's
     * `run.json` and applying `edit`. The home is the repository root; the workspace is app-spec
     * (current) + other-spec, unless `projects` says otherwise.
     */
    const planShadow = async (
      record: string | null,
      edit: () => void,
      opts: { id?: string; projects?: ProjectDir[] } = {},
    ): Promise<string> => {
      const id = opts.id ?? `${RUN}/work`;
      releaseService.setWorkspaceHome(() => dir);
      releaseService.setWorkspaceProjects(() => ['app-spec', 'other-spec']);
      releaseService.setProjectId('app-spec');
      releaseService.setWorkspaceProjectDirs(
        () => opts.projects ?? [
          { id: 'app-spec', name: 'App', dir },
          { id: 'other-spec', name: 'Other', dir: path.join(dir, 'other') },
        ],
      );
      write('.claude4spec/plans/p.md', P_BASE);
      write('.claude4spec/plans/q.md', Q_BASE);
      write('other/.claude4spec/plans/o.md', O_BASE);
      const base = await commitAll('plans');
      return shadow(id, base, [
        {
          edit: () => {
            if (record !== null) write(`.claude4spec/runs/${id.replace(/\/work$/, '')}/run.json`, record);
            edit();
          },
          message: `run ${id.replace(/\/work$/, '')}: done`,
        },
      ]);
    };
    const rec = (input: unknown = PLAN_INPUT, handoff?: Record<string, unknown>): string =>
      JSON.stringify({ runId: RUN, input, outcome: 'done', ...(handoff ? { handoff } : {}) }) + '\n';
    /** Back to the first commit, with no shadow ref — to grow the next scenario. */
    const restart = async (id = `${RUN}/work`): Promise<void> => {
      await git(['update-ref', '-d', `refs/runs/${id}`], dir);
      await git(['reset', '-q', '--hard', c1], dir);
    };

    it('[ac:ac-get-api-shadow-diff-dla-cienia-runu-d] [entity:get-api-shadow-diff] GET /api/shadow-diff for a Run shadow adding a plan in another project carries that plan in `planFiles`, not in outsideSpecFiles', async () => {
      await planShadow(rec(), () => {
        write('pages/a.md', 'A shadow');
        write('other/.claude4spec/plans/new.md', '---\ntitle: New in other\n---\n# New\n');
      });
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.planFiles).toEqual([
        { projectId: 'other-spec', rootId: 'plans', path: 'other/.claude4spec/plans/new.md', title: 'New in other', status: 'added' },
      ]);
      expect(res.body.outsideSpecFiles).toEqual([]);
      // After `plan`, before `head`.
      const keys = Object.keys(res.body);
      expect(keys.indexOf('planFiles')).toBe(keys.indexOf('plan') + 1);
      expect(keys.indexOf('planFiles')).toBe(keys.indexOf('head') - 1);
    });

    it('[section:qiujabss] [section:zafy2bde] [entity:shadow-diff-response] a plan added or changed in the Run\'s project without a change of `applied`, and the entry plan\'s flag, are `planFiles` items sorted by path — the entry plan one with `entryPlan: true` and `entryPlanFlag: true`; outsideSpecFiles stays empty', async () => {
      await planShadow(rec(), () => {
        write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: true\n---\n# P\n\nThe entry plan.\n');
        write('.claude4spec/plans/q.md', '---\ntitle: Q\n---\n# Q\n\nThe new body.\n');
        write('.claude4spec/plans/new.md', '---\ntitle: New\napplied: false\n---\n# New\n');
        write('.claude4spec/plans/untitled.md', '# No header\n');
      });
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      const body = res.body as ShadowDiffResponse;
      expect(body.plan).toEqual({ projectId: 'app-spec', path: 'p.md' });
      expect(body.outsideSpecFiles).toEqual([]);
      expect(body.planFiles).toEqual([
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/new.md', title: 'New', status: 'added' },
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/p.md', title: 'P', status: 'modified', entryPlan: true, entryPlanFlag: true },
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/q.md', title: 'Q', status: 'modified' },
        // ASSUMPTION:dev-1103 — a plan without a header `title` is titled by its file name.
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/untitled.md', title: 'untitled', status: 'added' },
      ]);
      expect(Object.keys(body.planFiles[1]!)).toEqual(['projectId', 'rootId', 'path', 'title', 'status', 'entryPlan', 'entryPlanFlag']);
      for (const item of body.planFiles) {
        for (const k of ['projectId', 'rootId', 'path', 'title'] as const) expect(typeof item[k]).toBe('string');
        expect(['added', 'modified']).toContain(item.status);
      }
    });

    it('[section:qiujabss] [section:88o6tt2w] a deletion, a change of `applied` of a plan other than the entry plan (an added plan with `applied: true` included) and a change of the entry plan beyond the exemption (another header key) stay in outsideSpecFiles and out of `planFiles`', async () => {
      await planShadow(rec(), () => {
        write('pages/a.md', 'A shadow');
        rmFile('.claude4spec/plans/q.md');
        write('.claude4spec/plans/flagged.md', '---\ntitle: Flagged\napplied: true\n---\n# F\n');
        write('other/.claude4spec/plans/o.md', '---\ntitle: O\napplied: true\n---\n# O (other project)\n');
        write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: true\nowner: someone\n---\n# P\n\nThe entry plan, rewritten.\n');
      });
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.outsideSpecFiles).toEqual([
        '.claude4spec/plans/flagged.md',
        '.claude4spec/plans/p.md',
        '.claude4spec/plans/q.md',
        'other/.claude4spec/plans/o.md',
      ]);
      expect(res.body.planFiles).toEqual([]);
    });

    it('[section:88o6tt2w] the entry plan\'s flag is exempted only for a plan of the current project — with another current project it stays in outsideSpecFiles', async () => {
      await planShadow(rec(), () => write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: true\n---\n# P\n\nThe entry plan.\n'));
      releaseService.setProjectId('other-spec');
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/plans/p.md']);
      expect(res.body.planFiles.some((p: { entryPlanFlag?: boolean }) => p.entryPlanFlag)).toBe(false);
    });

    it('[ac:ac-pozycja-planu-wejscia-w-planfiles-ma] [section:88o6tt2w] [section:zafy2bde] [entity:shadow-diff-response] the entry plan changed in its body (an injected anchor included) and its `title`, `applied` kept, is a `planFiles` item with `entryPlan: true` and no `entryPlanFlag`; outsideSpecFiles stays empty', async () => {
      await planShadow(rec(), () =>
        write('.claude4spec/plans/p.md', '---\ntitle: P renamed\napplied: false\n---\n<!-- anchor: abcd1234 -->\n# P\n\nThe entry plan, rewritten.\n'),
      );
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.outsideSpecFiles).toEqual([]);
      expect(res.body.planFiles).toEqual([
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/p.md', title: 'P renamed', status: 'modified', entryPlan: true },
      ]);
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-i-wstrz] [section:88o6tt2w] the entry plan with `applied: true` and an anchor injected into its body is exempted, marked with `entryPlan` and `entryPlanFlag`', async () => {
      await planShadow(rec(), () =>
        write('.claude4spec/plans/p.md', '---\ntitle: P\napplied: true\n---\n<!-- anchor: abcd1234 -->\n# P\n\nThe entry plan.\n'),
      );
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.outsideSpecFiles).toEqual([]);
      expect(res.body.planFiles).toEqual([
        { projectId: 'app-spec', rootId: 'plans', path: '.claude4spec/plans/p.md', title: 'P', status: 'modified', entryPlan: true, entryPlanFlag: true },
      ]);
    });

    it('[section:88o6tt2w] the entry plan deleted stays in outsideSpecFiles and out of `planFiles`', async () => {
      await planShadow(rec(), () => {
        write('pages/a.md', 'A shadow');
        rmFile('.claude4spec/plans/p.md');
      });
      const res = await get(`${RUN}/work`);
      expect(res.status).toBe(200);
      expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/plans/p.md']);
      expect(res.body.planFiles).toEqual([]);
    });

    it('[section:vtilrlp4] the set E holds the plans roots of the Run\'s project and of every workspace project whose plans root lies in the Run\'s repository — no git.enabled qualifier; not of a project outside the repository, nor of a Codebase project', async () => {
      const edit = (): void => write('other/.claude4spec/plans/new.md', '---\ntitle: New\n---\n# New\n');
      const other = (over: Partial<ProjectDir>): ProjectDir[] => [
        { id: 'app-spec', name: 'App', dir },
        { id: 'other-spec', name: 'Other', dir: path.join(dir, 'other'), ...over },
      ];

      // 2.1.111: other-spec in the Run's repository, not the Run's project, no git switch to consult: inside E.
      await planShadow(rec(), edit, { projects: other({}) });
      let res = await get(`${RUN}/work`);
      expect(res.body.outsideSpecFiles).toEqual([]);
      expect(res.body.planFiles.map((p: { path: string }) => p.path)).toEqual(['other/.claude4spec/plans/new.md']);

      // A project whose plans root lies outside the Run's repository: outside E.
      await restart();
      await planShadow(rec(), edit, { projects: other({ dir: path.join(path.dirname(dir), `${path.basename(dir)}-elsewhere`) }) });
      res = await get(`${RUN}/work`);
      expect(res.body.outsideSpecFiles).toEqual(['other/.claude4spec/plans/new.md']);
      expect(res.body.planFiles).toEqual([]);

      // A Codebase project has no plans root.
      await restart();
      await planShadow(rec(), edit, { projects: other({ projectType: 'codebase' }) });
      res = await get(`${RUN}/work`);
      expect(res.body.outsideSpecFiles).toEqual(['other/.claude4spec/plans/new.md']);
      expect(res.body.planFiles).toEqual([]);
    });

    it('[section:qiujabss] the exemption needs a `<runId>/work` shadow whose own record has an input of kind `plan` or `prompt` — `prompt` exempts, `brief`, no record and a shadow that is not a Run\'s do not', async () => {
      const edit = (): void => {
        write('pages/a.md', 'A shadow');
        write('.claude4spec/plans/new.md', '---\ntitle: New\n---\n# New\n');
      };
      await planShadow(rec({ kind: 'prompt', projectId: 'app-spec', prompt: 'do it' }), edit);
      let res = await get(`${RUN}/work`);
      expect(res.body).not.toHaveProperty('plan');
      expect(res.body.outsideSpecFiles).toEqual([]);
      expect(res.body.planFiles.map((p: { path: string }) => p.path)).toEqual(['.claude4spec/plans/new.md']);

      for (const record of [rec({ kind: 'brief', projectId: 'app-spec', path: 'b.md' }), null, '{not json']) {
        await restart();
        await planShadow(record, edit);
        res = await get(`${RUN}/work`);
        expect(res.status).toBe(200);
        expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/plans/new.md']);
        expect(res.body.planFiles).toEqual([]);
      }

      await restart();
      await planShadow(null, edit, { id: 'run-1/spec' });
      res = await get('run-1/spec');
      expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/plans/new.md']);
      expect(res.body.planFiles).toEqual([]);
    });

    it('[ac:ac-rekord-runu-z-polem-planproposals-w-h] [entity:get-api-shadow-diff] a Run record with `planProposals` in its handoff does not change the answer of GET /api/shadow-diff — no `planProposals` field, the same plan files and flags', async () => {
      const create = { projectId: 'app-spec', kind: 'create', title: 'Export to CSV', content: '# Export\n', reason: 'A new plan.' };
      const updateQ = { projectId: 'app-spec', kind: 'update', path: 'q.md', title: 'Q', content: '# Q new\n', reason: 'Q needs a step.' };
      const handoff = (planProposals?: unknown[]): Record<string, unknown> => ({
        summary: 'Done.',
        decisions: [],
        conflicts: [],
        commits: [],
        ...(planProposals ? { planProposals } : {}),
      });
      const edit = (): void => {
        write('pages/a.md', 'A shadow');
        write('.claude4spec/plans/new.md', '---\ntitle: New\n---\n# New\n');
        write('src/app.ts', 'export {};\n');
      };
      const view = (body: ShadowDiffResponse) => ({
        mode: body.mode,
        plan: body.plan,
        planFiles: body.planFiles,
        outsideSpecFiles: body.outsideSpecFiles,
        touchesReleases: body.touchesReleases,
        conflicts: body.conflicts,
        mergePreview: body.mergePreview,
        entities: body.entities,
        pages: ops(body).pages,
      });
      await planShadow(rec(PLAN_INPUT, handoff()), edit);
      const without = (await get(`${RUN}/work`)).body as ShadowDiffResponse;
      await restart();
      await planShadow(rec(PLAN_INPUT, handoff([create, updateQ])), edit);
      const withProposals = (await get(`${RUN}/work`)).body as ShadowDiffResponse;
      expect(withProposals).not.toHaveProperty('planProposals');
      expect(view(withProposals)).toEqual(view(without));
      expect(withProposals.outsideSpecFiles).toEqual(['src/app.ts']);
      expect(withProposals.planFiles.map((p) => p.path)).toEqual(['.claude4spec/plans/new.md']);
    });
  });

  it('[entity:shadow-diff-response] [section:n8q4uesw] (2.1.110) a plan file of a shadow that is not a Run\'s lies outside the set B and no exemption covers it — it stays in outsideSpecFiles and `planFiles` is empty', async () => {
    write('.claude4spec/plans/q.md', '---\ntitle: Q\n---\n# Q\n');
    const base = await commitAll('plans');
    await shadow('run-1/spec', base, [
      {
        edit: () => {
          write('pages/a.md', 'A shadow');
          write('.claude4spec/plans/q.md', '---\ntitle: Q\n---\n# Q\n\nedited\n');
        },
        message: 'Shadow turn',
      },
    ]);
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/plans/q.md']);
    expect(res.body.planFiles).toEqual([]);
  });

  it('[entity:shadow-diff-response] the payload carries every required field with its type — mode, shadow, (2.1.110) planFiles, head, base, masterAhead, conflicts, mergePreview, outsideSpecFiles, touchesReleases, commits, entities, pages, before — plus (2.1.97) the optional rejectSet of a shadow without supersededBy, and nothing else (no planProposals)', async () => {
    const tip = await baseScenario();
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    const body = res.body as ShadowDiffResponse;

    expect(Object.keys(body).sort()).toEqual(
      ['base', 'before', 'commits', 'conflicts', 'entities', 'head', 'masterAhead', 'mergePreview', 'mode', 'outsideSpecFiles', 'pages', 'planFiles', 'rejectSet', 'shadow', 'touchesReleases'].sort(),
    );
    // 2.1.110: `planFiles` is always present — `[]` for a shadow without plan changes.
    expect(body.planFiles).toEqual([]);
    // 2.1.97: `rejectSet` — `{ id: string, tipSha: string }[]`; a lone shadow's set is the shadow itself.
    expect(body.rejectSet).toEqual([{ id: 'run-1/spec', tipSha: tip }]);
    for (const pair of body.rejectSet!) {
      expect(Object.keys(pair).sort()).toEqual(['id', 'tipSha']);
      expect([typeof pair.id, typeof pair.tipSha]).toEqual(['string', 'string']);
    }
    expect(['merge', 'shadow-only']).toContain(body.mode);
    expect(body.shadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect(body.head).toEqual({ sha: c2 });
    expect(body.base).toEqual({ sha: c1 });
    expect(typeof body.masterAhead).toBe('number');
    expect(Array.isArray(body.conflicts) && body.conflicts.every((p) => typeof p === 'string')).toBe(true);
    expect(typeof body.mergePreview).toBe('boolean');
    expect(Array.isArray(body.outsideSpecFiles) && body.outsideSpecFiles.every((p) => typeof p === 'string')).toBe(true);
    expect(typeof body.touchesReleases).toBe('boolean');
    expect(body.commits.length).toBeGreaterThan(0);
    for (const c of body.commits) {
      expect(Object.keys(c).sort()).toEqual(['body', 'sha', 'subject']);
      expect([typeof c.sha, typeof c.subject, typeof c.body]).toEqual(['string', 'string', 'string']);
    }
    // `entities` / `pages` in the shape of RawDelta's fields of those names.
    for (const e of body.entities) {
      expect(typeof e.type).toBe('string');
      expect(typeof e.slug).toBe('string');
      expect(['created', 'deleted', 'updated']).toContain(e.op);
      expect(Array.isArray(e.changes)).toBe(true);
    }
    for (const p of body.pages) {
      expect(Object.keys(p).sort()).toEqual(
        ['added_sections', 'frontmatter_diff', 'modified_sections', 'moved_sections', 'op', 'path', 'removed_sections', 'rootId', 'xml_refs_diff'].sort(),
      );
    }
    // `before`: type → slug → payload object.
    expect(typeof body.before).toBe('object');
    for (const bySlug of Object.values(body.before)) {
      for (const payload of Object.values(bySlug)) expect(payload !== null && typeof payload === 'object').toBe(true);
    }
    // No release pair: the response carries SHAs, not `from`/`to`.
    expect(body).not.toHaveProperty('from');
    expect(body).not.toHaveProperty('to');
  });

  // ── modes ─────────────────────────────────────────────────────────────────

  // ── 2.1.68: continuation chains (M28 dadc3w49, M17 nemiv2qh) ─────────────

  /** parent `run-7` ← child `run-8` (grown from the parent's tip), each Run's commit `run <runId>: done` with its record. */
  const chainScenario = async (): Promise<{ parentTip: string; childTip: string }> => {
    releaseService.setWorkspaceHome(() => dir);
    const parentTip = await shadow('run-7/work', c1, [
      {
        edit: () => {
          write('pages/a.md', 'A parent');
          write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7","outcome":"done"}\n');
        },
        message: 'run run-7: done',
      },
    ]);
    const childTip = await shadow('run-8/work', parentTip, [
      {
        edit: () => {
          write('pages/c.md', 'C child');
          write('.claude4spec/runs/run-8/run.json', '{"runId":"run-8","parentRunId":"run-7","outcome":"done"}\n');
        },
        message: 'run run-8: done',
      },
    ]);
    return { parentTip, childTip };
  };

  it('[entity:shadow-diff-response] [entity:shadow-diff] a superseded shadow is compared, not refused: the answer carries supersededBy with the ids of the terminal shadows; the end of the chain carries no supersededBy', async () => {
    const { parentTip, childTip } = await chainScenario();
    const parent = await get('run-7/work');
    expect(parent.status).toBe(200);
    expect(parent.body.shadow).toEqual({ id: 'run-7/work', tipSha: parentTip });
    expect(parent.body.supersededBy).toEqual(['run-8/work']);
    const child = await get('run-8/work');
    expect(child.status).toBe(200);
    expect(child.body.shadow).toEqual({ id: 'run-8/work', tipSha: childTip });
    expect(child.body).not.toHaveProperty('supersededBy');
  });

  // ── 2.1.97: the reject set (M56 r1eeccsx) ───────────────────────────────

  it('[ac:ac-rejectset-cienia-z-jednym-przodkiem-b] [entity:shadow-diff-response] the rejectSet of a shadow with one ancestor and no other end of the chain holds the shadow\'s id and the ancestor\'s id, each with its tip SHA', async () => {
    const { parentTip, childTip } = await chainScenario();
    const res = await get('run-8/work');
    expect(res.status).toBe(200);
    const body = res.body as ShadowDiffResponse;
    expect(body).not.toHaveProperty('supersededBy');
    expect(body.rejectSet).toEqual([
      { id: 'run-8/work', tipSha: childTip },
      { id: 'run-7/work', tipSha: parentTip },
    ]);
  });

  it('[ac:ac-odpowiedz-podgladu-dla-cienia-z-super] [entity:shadow-diff-response] the answer of the preview for a shadow with supersededBy carries no rejectSet field', async () => {
    await chainScenario();
    const res = await get('run-7/work');
    expect(res.status).toBe(200);
    expect(res.body.supersededBy).toEqual(['run-8/work']);
    expect(res.body).not.toHaveProperty('rejectSet');
  });

  it('[entity:shadow-diff] [section:r1eeccsx] the reject set takes ancestors on every level; an ancestor with another end of the chain (two children, or two shadows with the same tip) stays out; the preview deletes nothing', async () => {
    const grand = await shadow('grand/work', c1, [{ edit: () => write('pages/a.md', 'A grand'), message: 'grand' }]);
    const parent = await shadow('parent/work', grand, [{ edit: () => write('pages/a.md', 'A parent'), message: 'parent' }]);
    const child = await shadow('child/work', parent, [{ edit: () => write('pages/a.md', 'A child'), message: 'child' }]);
    const before = await repoState();

    // A chain grandparent → parent → child: the child's set is the whole chain.
    expect((await get('child/work')).body.rejectSet).toEqual([
      { id: 'child/work', tipSha: child },
      { id: 'grand/work', tipSha: grand },
      { id: 'parent/work', tipSha: parent },
    ]);
    expect(await repoState()).toEqual(before); // nothing is deleted by the preview

    // A second child of the parent: the parent and the grandparent now have two ends — neither child's set takes them.
    const sibling = await shadow('sibling/work', parent, [{ edit: () => write('pages/b.md', 'B sibling'), message: 'sibling' }]);
    expect((await get('child/work')).body.rejectSet).toEqual([{ id: 'child/work', tipSha: child }]);
    expect((await get('sibling/work')).body.rejectSet).toEqual([{ id: 'sibling/work', tipSha: sibling }]);

    // Two shadows with the same tip: both are ends, so the ancestor stays out of either set, and the twin is not in the set.
    await git(['update-ref', '-d', 'refs/runs/sibling/work'], dir);
    await git(['update-ref', 'refs/runs/twin/work', child], dir);
    expect((await get('child/work')).body.rejectSet).toEqual([{ id: 'child/work', tipSha: child }]);
    expect((await get('twin/work')).body.rejectSet).toEqual([{ id: 'twin/work', tipSha: child }]);
  });

  it('[entity:shadow-diff] [section:r1eeccsx] an ancestor that is not on the project\'s shadow list (filtered by the release-root filter) stays out of the reject set', async () => {
    // The ancestor changes nothing under a release-flag root — it is not listed.
    const offList = await shadow('off/work', c1, [{ edit: () => write('notes.txt', 'outside'), message: 'off-list' }]);
    const tip = await shadow('on/work', offList, [{ edit: () => write('pages/a.md', 'A on'), message: 'on-list' }]);
    const listed = (await gitService.listShadows())!.map((s) => s.id);
    expect(listed).toEqual(['on/work']);
    const res = await get('on/work');
    expect(res.status).toBe(200);
    expect(res.body.rejectSet).toEqual([{ id: 'on/work', tipSha: tip }]);
    expect((await git(['for-each-ref', '--format=%(refname)', 'refs/runs/'], dir)).trim().split('\n').sort()).toEqual(['refs/runs/off/work', 'refs/runs/on/work']);
  });

  it('[section:nemiv2qh] the comparison of the end of a chain: commits cover the whole chain from merge-base, and outsideSpecFiles skips the ancestor\'s record directory identical in both tips', async () => {
    const { parentTip, childTip } = await chainScenario();
    const res = await get('run-8/work');
    expect(res.status).toBe(200);
    expect((res.body as ShadowDiffResponse).commits.map((c) => [c.sha, c.subject])).toEqual([
      [childTip, 'run run-8: done'],
      [parentTip, 'run run-7: done'],
    ]);
    expect(res.body.outsideSpecFiles).toEqual([]);
  });

  // ── 2.1.69: the ancestor's tip is the newest commit with the reserved subject (M17 cd3mxjn7) ──

  it('[ac:ac-katalog-przodka-bez-commita-run-runid] [section:cd3mxjn7] the record directory of an ancestor with no commit whose subject starts with `run <runId>: ` in the shadow tip\'s history stays in outsideSpecFiles', async () => {
    releaseService.setWorkspaceHome(() => dir);
    // The parent's history holds its record, but no commit whose subject STARTS with `run run-7: `
    // (a near miss that only contains it does not count).
    const parentTip = await shadow('run-7/work', c1, [
      {
        edit: () => write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7","outcome":"done"}\n'),
        message: 'Parent turn',
      },
      { edit: () => write('pages/a.md', 'A parent'), message: 'Re: run run-7: done' },
    ]);
    await shadow('run-8/work', parentTip, [
      {
        edit: () => {
          write('pages/c.md', 'C child');
          write('.claude4spec/runs/run-8/run.json', '{"runId":"run-8","parentRunId":"run-7","outcome":"done"}\n');
        },
        message: 'run run-8: done',
      },
    ]);
    const res = await get('run-8/work');
    expect(res.status).toBe(200);
    // The ancestor's record directory is identical in both tips, yet without a reserved commit it is not exempt;
    // the own Run's directory still is.
    expect(res.body.outsideSpecFiles).toEqual(['.claude4spec/runs/run-7/run.json']);

    // Contrast: the same chain WITH the reserved subject exempts the ancestor's directory.
    const reservedTip = await shadow('run-17/work', c1, [
      {
        edit: () => write('.claude4spec/runs/run-17/run.json', '{"runId":"run-17","outcome":"done"}\n'),
        message: 'run run-17: done',
      },
    ]);
    await shadow('run-18/work', reservedTip, [
      {
        edit: () => write('.claude4spec/runs/run-18/run.json', '{"runId":"run-18","parentRunId":"run-17","outcome":"done"}\n'),
        message: 'run run-18: done',
      },
    ]);
    const exempt = await get('run-18/work');
    expect(exempt.status).toBe(200);
    expect(exempt.body.outsideSpecFiles).toEqual([]);
  });

  it('[ac:ac-przy-kilku-commitach-run-runid-przodk] [section:cd3mxjn7] with several `run <ancestor runId>: ` commits in the shadow tip\'s history the ancestor\'s record directory is compared with the newest of them', async () => {
    releaseService.setWorkspaceHome(() => dir);
    // An older chain: the parent's history carries two reserved commits, the older with record v1, the newer with v2.
    const parentTip = await shadow('run-7/work', c1, [
      {
        edit: () => write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7","outcome":"failed"}\n'),
        message: 'run run-7: failed',
      },
      {
        edit: () => write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7","outcome":"done"}\n'),
        message: 'run run-7: done',
      },
    ]);
    const childRecord = (id: string) => `{"runId":"${id}","parentRunId":"run-7","outcome":"done"}\n`;

    // The child keeps the ancestor's directory as at the NEWEST reserved commit → exempt.
    await shadow('run-8/work', parentTip, [
      { edit: () => write('.claude4spec/runs/run-8/run.json', childRecord('run-8')), message: 'run run-8: done' },
    ]);
    const newest = await get('run-8/work');
    expect(newest.status).toBe(200);
    expect(newest.body.outsideSpecFiles).toEqual([]);

    // A child that puts the ancestor's directory back as at the OLDER reserved commit differs from the newest → not exempt.
    await shadow('run-9/work', parentTip, [
      {
        edit: () => {
          write('.claude4spec/runs/run-7/run.json', '{"runId":"run-7","outcome":"failed"}\n');
          write('.claude4spec/runs/run-9/run.json', childRecord('run-9'));
        },
        message: 'run run-9: done',
      },
    ]);
    const older = await get('run-9/work');
    expect(older.status).toBe(200);
    expect(older.body.outsideSpecFiles).toEqual(['.claude4spec/runs/run-7/run.json']);
  });

  it('[ac:ac-porownanie-cienia-ktorego-dziecko-zni] the comparison of a shadow whose child vanished from the remote carries no supersededBy', async () => {
    const remote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-diff-remote-')));
    try {
      await git(['init', '-q', '--bare', '-b', 'main'], remote);
      await git(['remote', 'add', 'origin', remote], dir);
      await git(['push', '-q', '-u', 'origin', 'main'], dir);
      await chainScenario();
      await git(['push', '-q', 'origin', 'refs/runs/run-7/work:refs/runs/run-7/work', 'refs/runs/run-8/work:refs/runs/run-8/work'], dir);
      expect((await gitService.fetch()).status).toBe('fetched');
      expect((await get('run-7/work')).body.supersededBy).toEqual(['run-8/work']);

      // The child's ref disappears from the remote; fetch() prunes the local one.
      await git(['push', '-q', 'origin', ':refs/runs/run-8/work'], dir);
      expect((await gitService.fetch()).status).toBe('fetched');
      expect((await git(['for-each-ref', '--format=%(refname)', 'refs/runs/'], dir)).trim()).toBe('refs/runs/run-7/work');
      const res = await get('run-7/work');
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('supersededBy');
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });

  it('[ac:ac-bez-konfliktu-get-api-shadow-diff-zwr] without a conflict GET /api/shadow-diff answers mode: merge', async () => {
    await baseScenario();
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('merge');
    expect(res.body.conflicts).toEqual([]);
    expect(res.body.mergePreview).toBe(true);
  });

  it('[ac:ac-przy-konflikcie-get-api-shadow-diff-z] on a conflict GET /api/shadow-diff answers mode: shadow-only', async () => {
    await conflictScenario();
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('shadow-only');
    expect(res.body.mergePreview).toBe(true);
  });

  it('[ac:ac-przy-konflikcie-get-api-shadow-diff-z-2] on a conflict GET /api/shadow-diff answers a non-empty conflicts list', async () => {
    await conflictScenario();
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.conflicts.length).toBeGreaterThan(0);
    expect(res.body.conflicts).toEqual(['pages/a.md']);
  });

  it('[ac:ac-w-trybie-merge-delta-get-api-shadow-d] in merge mode the delta of GET /api/shadow-diff is the difference HEAD → trial-merge result', async () => {
    const tip = await baseScenario();
    const diffRefs = vi.spyOn(gitService, 'diffRefs');
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('merge');

    // The trial merge's result tree, computed by git itself.
    const tree = (await git(['merge-tree', '--write-tree', c2, tip], dir)).trim().split('\n')[0]!;
    // The core ran on HEAD → result tree (the other diffRefs call is the flags' merge-base..tip).
    expect(diffRefs.mock.calls.map((c) => [c[0], c[1]])).toContainEqual([c2, tree]);
    // …and its delta is exactly what HEAD → result contains: what the shadow brings, nothing of the master.
    const changed = (await git(['diff', '--no-renames', '--name-status', c2, tree], dir)).trim().split('\n').sort();
    expect(changed).toEqual(['A\t.claude4spec/entities/endpoint/e3.json', 'D\t.claude4spec/entities/endpoint/e2.json', 'M\tpages/a.md']);
    expect(ops(res.body)).toEqual({
      entities: ['endpoint/e2:deleted', 'endpoint/e3:created'],
      pages: ['pages/a.md:modified'],
    });
    expect(addedLines(res.body, 'a.md')).toEqual(['A shadow']);
  });

  it('[ac:ac-w-trybie-merge-zmiana-mastera-zrobion] in merge mode a master change made after the shadow branched does not appear in the delta of GET /api/shadow-diff', async () => {
    await baseScenario(); // C2 (after the branch point) edits b.md on the master
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('merge');
    expect(res.body.pages.map((p: { path: string }) => p.path)).not.toContain('b.md');
    expect(res.body.masterAhead).toBe(1);
  });

  it('[ac:ac-niezacommitowana-zmiana-mastera-nie-p] an uncommitted master change does not appear in the delta of GET /api/shadow-diff', async () => {
    await baseScenario();
    write('pages/b.md', 'B uncommitted');
    write('pages/c.md', 'C staged');
    await git(['add', 'pages/c.md'], dir);
    write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'v1 uncommitted' }));

    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(ops(res.body)).toEqual({
      entities: ['endpoint/e2:deleted', 'endpoint/e3:created'],
      pages: ['pages/a.md:modified'],
    });
  });

  it('[ac:ac-przy-gicie-starszym-niz-2-38-get-api] with git older than 2.38 GET /api/shadow-diff answers mergePreview: false', async () => {
    await baseScenario(); // would merge cleanly — the old git cannot try
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.37.1');
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mergePreview).toBe(false);
    expect(res.body.mode).toBe('shadow-only');
    expect(res.body.conflicts).toEqual([]);
    // shadow-only: merge-base..tip — what the shadow did.
    expect(ops(res.body)).toEqual({
      entities: ['endpoint/e2:deleted', 'endpoint/e3:created'],
      pages: ['pages/a.md:modified'],
    });
  });

  // ── refusals ──────────────────────────────────────────────────────────────

  it('[ac:ac-get-api-shadow-diff-z-nieznanym-ref-z] GET /api/shadow-diff with an unknown ref answers 404 SHADOW_NOT_FOUND', async () => {
    await baseScenario();
    for (const ref of ['missing', 'run-1', 'run-1/spec~1', 'heads/main']) {
      const res = await get(ref);
      expect(res.status, ref).toBe(404);
      expect(res.body.error.code, ref).toBe('SHADOW_NOT_FOUND');
    }
  });

  it('[ac:ac-get-api-shadow-diff-z-refem-bedacym-p] GET /api/shadow-diff with a ref that is an ancestor of HEAD answers 404 SHADOW_NOT_FOUND', async () => {
    await baseScenario();
    await git(['update-ref', 'refs/runs/accepted', c1], dir);
    const res = await get('accepted');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHADOW_NOT_FOUND');
  });

  it('[ac:ac-przy-git-off-get-api-shadow-diff-zwra] without a detected repository GET /api/shadow-diff answers 400 GIT_UNAVAILABLE; a legacy git.enabled = false is ignored', async () => {
    await baseScenario();
    // 2.1.111 (M28): a legacy `git.enabled: false` loads and has no effect — the repository is detected.
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: false } }, null, 2));
    const legacy = await get('run-1/spec');
    expect(legacy.status).toBe(200);
    hideRepo();
    const res = await get('run-1/spec');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[section:22u3o5bx] SHADOW_NOT_FOUND (404) refuses an id with no ref, a ref with no common ancestor with HEAD and a ref already contained in HEAD; GIT_UNAVAILABLE (400) refuses a missing repository — never an empty delta, never the SQLite track', async () => {
    await baseScenario();
    // No common ancestor with HEAD: an orphan commit under refs/runs/.
    await git(['checkout', '-q', '--orphan', 'lonely'], dir);
    await git(['rm', '-q', '-rf', '--cached', '.'], dir);
    write('lonely.md', 'lonely');
    await git(['add', 'lonely.md'], dir);
    await git(['commit', '-q', '-m', 'lonely root'], dir);
    await git(['update-ref', 'refs/runs/unrelated', (await git(['rev-parse', 'HEAD'], dir)).trim()], dir);
    rmFile('lonely.md');
    await git(['checkout', '-q', '-f', 'main'], dir);
    await git(['branch', '-q', '-D', 'lonely'], dir);
    await git(['update-ref', 'refs/runs/accepted', c1], dir);

    for (const ref of ['missing', 'unrelated', 'accepted']) {
      const res = await get(ref);
      expect(res.status, ref).toBe(404);
      expect(res.body.error.code, ref).toBe('SHADOW_NOT_FOUND');
    }

    // A release in SQLite changes nothing: the comparison never falls back to it.
    db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('v1', 'v1', 'v1', 'user', '2026-01-01T00:00:00.000Z')`).run();

    // No repository around the project and its page roots.
    const noRepo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-norepo-')));
    try {
      fs.mkdirSync(path.join(noRepo, '.claude4spec'), { recursive: true });
      fs.writeFileSync(path.join(noRepo, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 't' }));
      fs.mkdirSync(path.join(noRepo, 'pages'));
      const svc = new ReleaseService(db, host, {} as VersionService, {} as FileVersionService, pageSerializer, {} as RawEntityReader, {} as TagsService, {} as PagesService, () => null, noRepo, ['pages'], [path.join(noRepo, 'pages')]);
      svc.setReleaseStore(new ReleaseFileStore(noRepo, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor));
      svc.setGitService(new GitService(noRepo, [path.join(noRepo, 'pages')]));
      await expect(svc.shadowDiff('run-1/spec')).rejects.toMatchObject({ code: 'GIT_UNAVAILABLE' });
    } finally {
      fs.rmSync(noRepo, { recursive: true, force: true });
    }

    // The project's own repository gone: the same refusal over the route.
    hideRepo();
    const off = await get('run-1/spec');
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');
    expect(off.body).not.toHaveProperty('entities');
  });

  it('[review:rev-0001] [section:22u3o5bx] a missing release store is a wiring fault (500), not GIT_UNAVAILABLE — no repository and no git service still answer GIT_UNAVAILABLE', async () => {
    await baseScenario();
    const unwired = (withGit: boolean): ReleaseService => {
      const svc = new ReleaseService(db, host, {} as VersionService, {} as FileVersionService, pageSerializer, {} as RawEntityReader, {} as TagsService, {} as PagesService, () => null, dir, ['pages'], [pagesDir]);
      if (withGit) svc.setGitService(gitService);
      svc.setReleaseFlagRootDirs([pagesDir, path.join(dir, '.claude4spec', 'entities')]);
      return svc;
    };
    const route = (svc: ReleaseService) => {
      const a = express();
      a.use('/api/shadow-diff', shadowDiffRouter(svc));
      a.use(errorHandler);
      return (ref: string) => request(a).get('/api/shadow-diff').query({ ref });
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Git wired and a repository present, only the store missing: a server fault, the cause named truthfully.
    await expect(unwired(true).shadowDiff('run-1/spec')).rejects.toThrow(/release store is not wired/);
    const fault = await route(unwired(true))('run-1/spec');
    expect(fault.status).toBe(500);
    expect(fault.body.error?.code).not.toBe('GIT_UNAVAILABLE');
    expect(fault.body).not.toHaveProperty('mode');

    // No git service at all: still the refusal.
    const noGit = await route(unwired(false))('run-1/spec');
    expect(noGit.status).toBe(400);
    expect(noGit.body.error.code).toBe('GIT_UNAVAILABLE');

    // No repository with the store missing: the refusal, not the wiring fault.
    hideRepo();
    const off = await route(unwired(true))('run-1/spec');
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');
    errors.mockRestore();
  });

  it('ASSUMPTION:dev-4601 — a trial merge that fails on a supported git is a server fault (500), not a fall to shadow-only', async () => {
    await baseScenario();
    vi.spyOn(gitService, 'mergeTree').mockResolvedValue({ status: 'error' });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get('run-1/spec');
    expect(res.status).toBe(500);
    expect(res.body).not.toHaveProperty('mode');
    errors.mockRestore();
  });

  // ── read-only ─────────────────────────────────────────────────────────────

  /** Both modes, with a dirty working tree and a staged file present. */
  const readOnlyRun = async (scenario: () => Promise<string>): Promise<{ before: Awaited<ReturnType<typeof repoState>>; after: Awaited<ReturnType<typeof repoState>>; mode: string }> => {
    await scenario();
    write('pages/b.md', 'B dirty');
    write('pages/c.md', 'C staged');
    await git(['add', 'pages/c.md'], dir);
    const before = await repoState();
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    return { before, after: await repoState(), mode: res.body.mode };
  };

  it('[ac:ac-probne-scalenie-nie-zmienia-head] the trial merge does not change HEAD', async () => {
    for (const scenario of [baseScenario, conflictScenario]) {
      if (scenario === conflictScenario) {
        // Fresh start for the second scenario: drop the first shadow and its master commit.
        await git(['reset', '-q', '--hard', c1], dir);
        await git(['update-ref', '-d', 'refs/runs/run-1/spec'], dir);
      }
      const { before, after, mode } = await readOnlyRun(scenario);
      expect(mode).toBe(scenario === baseScenario ? 'merge' : 'shadow-only');
      expect(after.head).toBe(before.head);
      expect(after.symbolicHead).toBe('refs/heads/main');
      expect(after.symbolicHead).toBe(before.symbolicHead);
      expect(after.refs).toBe(before.refs);
      expect(after.mergeInProgress).toBe(false);
    }
  });

  it('[ac:ac-probne-scalenie-nie-zmienia-indeksu] the trial merge does not change the index', async () => {
    for (const scenario of [baseScenario, conflictScenario]) {
      if (scenario === conflictScenario) {
        await git(['reset', '-q', '--hard', c1], dir);
        await git(['update-ref', '-d', 'refs/runs/run-1/spec'], dir);
      }
      const { before, after } = await readOnlyRun(scenario);
      expect(after.index).toBe(before.index);
      expect(after.status).toBe(before.status);
      expect(after.status).toContain('A  pages/c.md');
    }
  });

  it('[ac:ac-probne-scalenie-nie-zmienia-drzewa-ro] the trial merge does not change the working tree', async () => {
    for (const scenario of [baseScenario, conflictScenario]) {
      if (scenario === conflictScenario) {
        await git(['reset', '-q', '--hard', c1], dir);
        await git(['update-ref', '-d', 'refs/runs/run-1/spec'], dir);
      }
      const { before, after } = await readOnlyRun(scenario);
      expect(after.worktree).toEqual(before.worktree);
      // No conflict markers, no shadow content on disk.
      expect(after.worktree['pages/a.md']).not.toContain('<<<<<<<');
      expect(after.worktree['pages/a.md']).not.toBe('A shadow');
      expect(after.worktree['pages/b.md']).toBe('B dirty');
    }
  });

  // ── sections ──────────────────────────────────────────────────────────────

  it('[section:jssreefn] the comparison is computed from git alone, by the two-state core, in the mode the trial merge decides — no SQLite read, no repository lock', async () => {
    const tip = await baseScenario();
    const prepare = vi.spyOn(db, 'prepare');
    const run = vi.spyOn(GitRepoLock.prototype, 'run');
    const tryRun = vi.spyOn(GitRepoLock.prototype, 'tryRun');
    const mergeTree = vi.spyOn(gitService, 'mergeTree');

    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(mergeTree).toHaveBeenCalledTimes(1);
    expect(mergeTree.mock.calls[0]!.slice(0, 2)).toEqual([c2, tip]);
    expect(res.body.mode).toBe('merge');
    expect(prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(tryRun).not.toHaveBeenCalled();
  });

  it('[section:pu2g4dms] merge mode: the delta is the core on HEAD → result tree — what changes on the master once accepted; master changes after the branch point are no revert; uncommitted changes stay out', async () => {
    const tip = await baseScenario();
    write('pages/b.md', 'B uncommitted');
    const { reads } = recordBlobReads(gitService);
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('merge');
    const tree = (await git(['merge-tree', '--write-tree', c2, tip], dir)).trim().split('\n')[0]!;
    // Every file read of the delta is at HEAD or at the result tree.
    expect(new Set(reads.map(([state]) => state))).toEqual(new Set([c2, tree]));
    expect(ops(res.body).pages).toEqual(['pages/a.md:modified']);
    // The master's b.md change (C2) is in the result tree, so it never shows as a revert to 'B one'.
    expect(res.body.pages.find((p: { path: string }) => p.path === 'b.md')).toBeUndefined();
  });

  it('[section:ce8plh8i] shadow-only on a conflict (or an old git): the delta is the core on merge-base..tip plus the conflicted files; the conflicted tree is never read', async () => {
    const tip = await conflictScenario();
    const { reads } = recordBlobReads(gitService);
    const diffRefs = vi.spyOn(gitService, 'diffRefs');
    const res = await get('run-1/spec');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('shadow-only');
    expect(res.body.conflicts).toEqual(['pages/a.md']);
    // merge-base..tip only: no read of HEAD, of a tree, or of anything else.
    expect(new Set(reads.map(([state]) => state))).toEqual(new Set([c1, tip]));
    for (const call of diffRefs.mock.calls) expect([call[0], call[1]]).toEqual([c1, tip]);
    // "What the shadow did": a.md as the shadow wrote it, never the conflict markers.
    expect(addedLines(res.body, 'a.md')).toEqual(['A shadow']);
    expect(JSON.stringify(res.body.pages)).not.toContain('<<<<<<<');
    expect(ops(res.body)).toEqual({
      entities: ['endpoint/e2:deleted', 'endpoint/e3:created'],
      pages: ['pages/a.md:modified'],
    });
  });

  it('[section:0xvhubti] the left side of the delta is the source of the deleted entities\' "before" — HEAD in merge mode, the base in shadow-only; the header is base @ sha → shadow @ sha plus master +N commits since the base', async () => {
    const tip = await baseScenario();
    const merge = (await get('run-1/spec')).body as ShadowDiffResponse;
    expect(merge.mode).toBe('merge');
    expect(merge.before).toEqual({ endpoint: { e2: { summary: 'keep' } } });
    const atHead = JSON.parse(await git(['show', `${c2}:.claude4spec/entities/endpoint/e2.json`], dir)) as Record<string, unknown>;
    expect(atHead.summary).toBe(merge.before.endpoint!.e2!.summary);
    // The payload, not the file envelope.
    expect(merge.before.endpoint!.e2).not.toHaveProperty('createdAt');
    expect(merge.before.endpoint!.e2).not.toHaveProperty('payloadVersion');
    expect(merge.base).toEqual({ sha: c1 });
    expect(merge.shadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect(merge.masterAhead).toBe(1);

    // shadow-only: the master edits e2 after the branch point too → a modify/delete conflict; "before" is the BASE's e2.
    await git(['reset', '-q', '--hard', c1], dir);
    await git(['update-ref', '-d', 'refs/runs/run-1/spec'], dir);
    const tip2 = await shadow('run-1/spec', c1, [{ edit: () => rmFile('.claude4spec/entities/endpoint/e2.json'), message: 'Delete e2' }]);
    write('.claude4spec/entities/endpoint/e2.json', entityFile({ summary: 'keep (master)' }));
    await commitAll('C2b');
    write('pages/b.md', 'B again');
    const c3 = await commitAll('C3');
    const only = (await get('run-1/spec')).body as ShadowDiffResponse;
    expect(only.mode).toBe('shadow-only');
    expect(only.conflicts).toEqual(['.claude4spec/entities/endpoint/e2.json']);
    expect(only.before).toEqual({ endpoint: { e2: { summary: 'keep' } } });
    expect(only.head).toEqual({ sha: c3 });
    expect(only.base).toEqual({ sha: c1 });
    expect(only.shadow.tipSha).toBe(tip2);
    expect(only.masterAhead).toBe(2);
  });

  it('[section:nemiv2qh] the acceptance flags are computed on merge-base..tip in both modes — outsideSpecFiles, touchesReleases, conflicts, commits — and the result carries the tip and HEAD SHAs', async () => {
    const tip = await shadow('run-1/spec', c1, [
      { edit: () => write('pages/a.md', 'A shadow'), message: 'Edit a' },
      {
        edit: () => {
          write('other/x.txt', 'outside');
          write('README.md', 'readme');
          write('.claude4spec/releases/v9.json', JSON.stringify({ name: 'v9' }) + '\n');
          write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'v1 shadow' }));
        },
        message: 'Edit the rest',
        body: 'Second paragraph of the message.',
      },
    ]);
    const first = (await git(['rev-parse', `${tip}~1`], dir)).trim();
    // A master commit outside the spec after the branch point: not the shadow's, so no flag.
    write('master-only.txt', 'master');
    c2 = await commitAll('C2');

    for (const version of ['git version 2.38.0', 'git version 2.37.1']) {
      vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue(version);
      const body = (await get('run-1/spec')).body as ShadowDiffResponse;
      expect(body.mode, version).toBe(version.endsWith('2.38.0') ? 'merge' : 'shadow-only');
      expect(body.outsideSpecFiles, version).toEqual(['README.md', 'other/x.txt']);
      expect(body.touchesReleases, version).toBe(true);
      expect(body.conflicts, version).toEqual([]);
      expect(body.commits, version).toEqual([
        { sha: tip, subject: 'Edit the rest', body: 'Second paragraph of the message.' },
        { sha: first, subject: 'Edit a', body: '' },
      ]);
      expect(body.shadow.tipSha, version).toBe(tip);
      expect(body.head.sha, version).toBe(c2);
      // The release file is never delta content.
      expect(body.pages.map((p) => p.path), version).not.toContain('v9.json');
    }

    // A shadow that leaves the releases root and everything outside the registry alone.
    const clean = await shadow('run-2/spec', c1, [{ edit: () => write('pages/a.md', 'A two'), message: 'Only a' }]);
    const body = (await get('run-2/spec')).body as ShadowDiffResponse;
    expect(body.touchesReleases).toBe(false);
    expect(body.outsideSpecFiles).toEqual([]);
    expect(body.commits).toEqual([{ sha: clean, subject: 'Only a', body: '' }]);
  });

  it('[section:856sq0nw] the result is not reproducible: it moves with HEAD and with a rewrite of the shadow, and says on which SHAs it was computed', async () => {
    const tip = await baseScenario();
    const one = (await get('run-1/spec')).body as ShadowDiffResponse;
    expect([one.head.sha, one.shadow.tipSha, one.masterAhead]).toEqual([c2, tip, 1]);

    write('pages/b.md', 'B later');
    const c3 = await commitAll('C3');
    const two = (await get('run-1/spec')).body as ShadowDiffResponse;
    expect([two.head.sha, two.shadow.tipSha, two.masterAhead]).toEqual([c3, tip, 2]);

    // The shadow is rewritten (a forced fetch moves the ref).
    const rewritten = await shadow('run-1/spec', c1, [{ edit: () => write('pages/a.md', 'A rewritten'), message: 'Rewrite' }]);
    const three = (await get('run-1/spec')).body as ShadowDiffResponse;
    expect(three.shadow.tipSha).toBe(rewritten);
    expect(addedLines(three, 'a.md')).toEqual(['A rewritten']);
    expect(ops(three).entities).toEqual([]);
  });

  it('[section:m17api001] releaseService.shadowDiff(ref) is the public M17 entry — the git track only: with no git service it refuses GIT_UNAVAILABLE instead of reading SQLite', async () => {
    const tip = await baseScenario();
    const direct = await releaseService.shadowDiff('run-1/spec');
    expect(direct.shadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect(direct.mode).toBe('merge');

    const bare = new ReleaseService(db, host, {} as VersionService, {} as FileVersionService, pageSerializer, {} as RawEntityReader, {} as TagsService, {} as PagesService, () => null, dir, ['pages'], [pagesDir]);
    const prepare = vi.spyOn(db, 'prepare');
    await expect(bare.shadowDiff('run-1/spec')).rejects.toMatchObject({ code: 'GIT_UNAVAILABLE' });
    await expect(bare.shadowDiff(undefined)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('[section:xkpt256d] the same structural difference shows what changes in the specification once a not-yet-accepted version is accepted — section- and field-level, not text', async () => {
    await baseScenario();
    const body = (await get('run-1/spec')).body as ShadowDiffResponse;
    const a = body.pages.find((p) => p.path === 'a.md')!;
    expect(a.rootId).toBe('pages');
    expect(a.modified_sections).toHaveLength(1);
    expect(a.modified_sections[0]!.line_diff.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: 'removed', content: 'A one' }),
        expect.objectContaining({ op: 'added', content: 'A shadow' }),
      ]),
    );
    const e3 = body.entities.find((e) => e.slug === 'e3')!;
    expect(e3.op).toBe('created');
  });

  it('[section:m17api401] mounting: M17 has two own routers — /api/releases for releases and /api/shadow-diff for the shadow comparison; /api/releases/shadow-diff is a release name, not this route', async () => {
    await baseScenario();
    expect((await get('run-1/spec')).status).toBe(200);
    const underReleases = await request(app).get('/api/releases/shadow-diff').query({ ref: 'run-1/spec' });
    expect(underReleases.status).toBe(404);
    expect(underReleases.body.error.code).toBe('RELEASE_NOT_FOUND');
    // The router is mounted in the project context under its own prefix.
    const ctx = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace/project-context.ts'), 'utf8');
    expect(ctx).toMatch(/router\.use\('\/shadow-diff', shadowDiffRouter\(releaseService\)\)/);
    expect(ctx).toMatch(/router\.use\('\/releases', releasesRouter\(/);
  });
});
