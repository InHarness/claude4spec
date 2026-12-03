/**
 * 2.1.103 — M65 (Brief Implementation), API (L4 `yll3aauz`): the router
 * `/api/implementations` over real temporary git repositories.
 *
 * 2.1.115: the brief implementation is a run of the workflow
 * `brief-implementation` in the M66 engine; the module's own loop is gone.
 * Until the module's own surface is removed the router only reads what an
 * earlier version left in the root of the `implementations` kind — the tests
 * lay those files and their trailer commits down themselves — and refuses a
 * start or a resume of the gone loop.
 *
 * The last block mounts the router through the real project context: it exists
 * only where M65 is mounted (`code-write`, the Codebase type).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { IMPLEMENTATION_LOOP_REMOVED, implementationsRouter } from './implementations.js';
import { implementationAbsPath, implementationsRoot, type ImplementationsRoot } from '../implementations/implementations-root.js';
import { RootRegistry } from '../roots/registry.js';
import { IMPLEMENTATION_RUN_STATE_UNKNOWN, IMPLEMENTATION_SCHEMA_VERSION } from '../../shared/implementations.js';
import { listImplementationRuns, type ImplementationRunState } from '../runs/implementation-runs.js';
import { getRunState } from '../runs/run-read.js';
import {
  deadUrl,
  host as runnerHost,
  makeRunRemoteFixture,
  RunsApiStub,
  type RunRemoteFixture,
} from '../../../tests/helpers/run-remote-fixture.js';
import type {
  ImplementationDetail,
  ImplementationFile,
  ImplementationListRow,
  ImplementationRunRow,
  ImplementationUnit,
} from '../../shared/implementations.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

// ── the repository ────────────────────────────────────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(gitignore = 'node_modules/\n'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-api-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, '.gitignore'), gitignore);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

/** The `implementations` root of a `code-write` project at `projectDir`, resolved from the registry by kind. */
function implOf(projectDir: string): ImplementationsRoot {
  const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
    capabilities: new Set(['code-root', 'code-write']),
  });
  return implementationsRoot(projectDir, registry)!;
}

// ── the files an earlier version left ─────────────────────────────────────────

const BRIEF = { projectId: 'app-spec', path: '2-1-102-to-2-1-103.md' };
const ID = '2-1-102-to-2-1-103';

function unit(id: string, status: ImplementationUnit['status']): ImplementationUnit {
  return {
    id,
    title: `Unit ${id}`,
    goal: `Goal of ${id}`,
    dependsOn: [],
    read: [{ kind: 'page', path: 'pages/m65.md', sections: ['#x'] }],
    portions: [],
    status,
    round: status === 'committed' ? 1 : 0,
    baseSha: null,
    findings: [],
    deviations: [],
  };
}

function implFile(over: Partial<ImplementationFile> = {}): ImplementationFile {
  return {
    $schemaVersion: IMPLEMENTATION_SCHEMA_VERSION,
    id: ID,
    brief: { ...BRIEF, fromRelease: '2.1.102', toRelease: '2.1.103' },
    createdAt: '2026-11-25T10:00:00Z',
    createdBy: 'tester',
    baseSha: '0000000000000000000000000000000000000000',
    settings: { gates: 'unit', review: true, maxRounds: 3, checks: [] },
    done: false,
    waves: [{ id: 'w1', title: 'Wave w1', units: [unit('u1', 'committed'), unit('u2', 'pending')] }],
    waiting: null,
    decisions: [],
    ...over,
  };
}

function lay(impl: ImplementationsRoot, file: ImplementationFile): void {
  fs.mkdirSync(impl.dir, { recursive: true });
  fs.writeFileSync(implementationAbsPath(impl, file.id), `${JSON.stringify(file, null, 2)}\n`);
}

/** A commit with the trailers of an earlier version's unit commit; answers its sha. */
function unitCommit(root: string, id: string, unitId: string): string {
  fs.writeFileSync(path.join(root, 'src', `${id}-${unitId}.ts`), `export const v = '${unitId}';\n`);
  git(root, 'add', '-A', '--', 'src');
  git(root, 'commit', '-q', '-m', `Unit ${unitId}\n\nC4s-Implementation: ${id}\nC4s-Unit: ${unitId}\n`);
  return git(root, 'rev-parse', 'HEAD').trim();
}

interface Harness {
  root: string;
  impl: ImplementationsRoot;
  app: express.Express;
}

function harness(opts: { root?: string; impl?: (root: string) => ImplementationsRoot } = {}): Harness {
  const root = opts.root ?? makeRepo();
  const impl = opts.impl ? opts.impl(root) : implOf(root);
  const app = express();
  app.use(express.json());
  app.use('/api/implementations', implementationsRouter({ codeRoot: root, implementations: impl }));
  return { root, impl, app };
}

// ── POST /api/implementations ────────────────────────────────────────────────

describe('POST /api/implementations — the module\'s own loop is gone (2.1.115)', () => {
  it('a start, a resume and a resume with an answer are refused with 410 IMPLEMENTATION_LOOP_REMOVED, naming the workflow brief-implementation; nothing is written', async () => {
    const h = harness();
    for (const body of [{ brief: BRIEF }, { brief: BRIEF, new: true }, { id: ID }, { id: ID, answer: 'go on' }]) {
      const res = await request(h.app).post('/api/implementations').send(body);
      expect(res.status, JSON.stringify(body)).toBe(410);
      expect(res.body.error.code).toBe(IMPLEMENTATION_LOOP_REMOVED);
      expect(res.body.error.hint).toContain('brief-implementation');
    }
    expect(fs.existsSync(h.impl.dir)).toBe(false);
    expect(git(h.root, 'status', '--porcelain')).toBe('');
  });
});

// ── GET /api/implementations ─────────────────────────────────────────────────

describe('GET /api/implementations', () => {
  it('[entity:get-api-implementations] the rows of the files in the root, with the state seen from the file and the unit counts; nothing is `running`', async () => {
    const h = harness();
    lay(h.impl, implFile({ id: 'a-waiting', waiting: { at: { wave: 'w1', unit: 'u1' }, since: '2026-11-25T10:00:00Z', reason: 'gate', question: 'Go on?' } }));
    lay(h.impl, implFile({ id: 'b-done', done: true, waves: [{ id: 'w1', title: 'W', units: [unit('u1', 'committed')] }] }));
    lay(h.impl, implFile({ id: 'c-interrupted' }));

    const res = await request(h.app).get('/api/implementations');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect((res.body.data as ImplementationListRow[]).map((r) => [r.id, r.state, r.committedUnits, r.totalUnits])).toEqual([
      ['a-waiting', 'waiting', 1, 2],
      ['b-done', 'done', 1, 1],
      ['c-interrupted', 'interrupted', 1, 2],
    ]);
    expect(res.body.runs).toEqual([]);

    const page = await request(h.app).get('/api/implementations?limit=1&offset=1');
    expect((page.body.data as ImplementationListRow[]).map((r) => r.id)).toEqual(['b-done']);
    expect(page.body.total).toBe(3);
    expect((await request(h.app).get('/api/implementations?limit=0')).status).toBe(400);
  });

  it('[entity:get-api-implementations] a `*.json` whose name is not an id is not listed and a file without the shape is left out: the list still answers 200', async () => {
    const h = harness();
    lay(h.impl, implFile({ done: true }));
    fs.writeFileSync(path.join(h.impl.dir, 'notes v2.json'), '{}\n');
    fs.writeFileSync(path.join(h.impl.dir, 'broken.json'), '{ not json\n');
    fs.writeFileSync(path.join(h.impl.dir, 'wrong-shape.json'), JSON.stringify({ id: 'wrong-shape', waves: 'x' }));

    const res = await request(h.app).get('/api/implementations');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect((res.body.data as ImplementationListRow[]).map((r) => [r.id, r.state])).toEqual([[ID, 'done']]);

    const broken = await request(h.app).get('/api/implementations/broken');
    expect(broken.status).toBe(500);
    expect(broken.body.error.code).toBe('IMPLEMENTATION_FILE_INVALID');
  });
});

describe('GET /api/implementations carries the Runs implementing this project\'s briefs (2.1.109, M65 4e4yjrq8)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  const RUN_A = '01jimpla000000000000000000';
  const RUN_B = '01jimplb000000000000000000';
  const RUN_GONE = '01jimplc000000000000000000';
  const RUN_OTHER_PROJECT = '01jimpld000000000000000000';
  const RUN_PLAN = '01jimple000000000000000000';

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(runnerHost('a', await stub.listen()));
    fx.hosts.push(runnerHost('b', await deadUrl()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  /** The router as the project context wires it: the registry and the in-process `get_run`. */
  function appWithRuns(h: Harness, homeless = false, finalStates?: Map<string, ImplementationRunState>) {
    const readDeps = fx.readDeps({ homeless });
    const app = express();
    app.use(
      '/api/implementations',
      implementationsRouter({
        codeRoot: h.root,
        implementations: h.impl,
        runs: () =>
          listImplementationRuns({
            projectId: 'code',
            workspace: readDeps.workspace,
            registry: readDeps.registry,
            hosts: readDeps.hosts,
            read: (runId) => getRunState(readDeps, { runId }),
            ...(finalStates ? { finalStates } : {}),
          }),
      }),
    );
    return app;
  }

  it('[entity:get-api-implementations] [ac:ac-badge-briefu-z-runem-implementacji-po] beside the rows, `runs`: every Run with a brief whose project is this project, with runId, brief, host and the state read from its host in process; a Run of another project and a plan Run are not listed', async () => {
    const h = harness();
    lay(h.impl, implFile({ done: true }));
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_OTHER_PROJECT, hostId: 'h_a', projectId: 'docs', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_PLAN, hostId: 'h_a', threadId: 't1', threadProjectId: 'code', projectId: 'code', planPath: 'p1.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'running' } });

    const res = await request(appWithRuns(h)).get('/api/implementations');
    expect(res.status).toBe(200);
    expect((res.body.data as ImplementationListRow[]).map((r) => r.id)).toEqual([ID]);
    const runs = res.body.runs as ImplementationRunRow[];
    expect(runs).toEqual([
      {
        runId: RUN_A,
        brief: { projectId: 'app-spec', path: 'b1.md' },
        host: { hostId: 'h_a', id: 'a', name: 'name-a' },
        state: 'running',
        createdAt: expect.any(String),
      },
    ]);
    expect(stub.requests.map((r) => [r.method, r.url])).toEqual([['GET', `/runs/${RUN_A}`]]);

    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'finished', outcome: 'done' } });
    const finished = (await request(appWithRuns(h)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(finished[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
  });

  it('[entity:get-api-implementations] a host that does not answer, or is no longer known, gives its Run the unknown state — never a refusal of the list', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_B, hostId: 'h_b', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b2.md' });
    fx.registry.insert({ runId: RUN_GONE, hostId: 'h_gone', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b3.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'queued' } });

    const res = await request(appWithRuns(h)).get('/api/implementations');
    expect(res.status).toBe(200);
    const runs = [...(res.body.runs as ImplementationRunRow[])].sort((x, y) => x.runId.localeCompare(y.runId));
    expect(runs.map((r) => [r.runId, r.brief.path, r.host, r.state])).toEqual([
      [RUN_A, 'b1.md', { hostId: 'h_a', id: 'a', name: 'name-a' }, 'queued'],
      [RUN_B, 'b2.md', { hostId: 'h_b', id: 'b', name: 'name-b' }, IMPLEMENTATION_RUN_STATE_UNKNOWN],
      [RUN_GONE, 'b3.md', { hostId: 'h_gone', id: null, name: null }, IMPLEMENTATION_RUN_STATE_UNKNOWN],
    ]);
  });

  it('[entity:get-api-implementations] a Run seen in a final state is not asked about again: its state is kept across list reads', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'finished', outcome: 'done' } });
    const finalStates = new Map<string, ImplementationRunState>();

    const first = (await request(appWithRuns(h, false, finalStates)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(first[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
    expect(stub.requests).toHaveLength(1);

    const second = (await request(appWithRuns(h, false, finalStates)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(second[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
    expect(stub.requests).toHaveLength(1);
  });

  it('[entity:get-api-implementations] without a workspace home (no Runs registry) and without the `runs` dependency the list answers with `runs: []`', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    const homeless = await request(appWithRuns(h, true)).get('/api/implementations');
    expect(homeless.status).toBe(200);
    expect(homeless.body.runs).toEqual([]);
    expect(stub.requests).toEqual([]);
    expect((await request(h.app).get('/api/implementations')).body.runs).toEqual([]);
  });
});

// ── GET /api/implementations/:id ─────────────────────────────────────────────

describe('GET /api/implementations/:id', () => {
  it('[entity:get-api-implementations-id] the detail: the file, the state seen from the file, for every committed unit the sha found by its trailers, and the final report', async () => {
    const h = harness();
    const u1Sha = unitCommit(h.root, ID, 'u1');
    unitCommit(h.root, 'other', 'u2');
    const file = implFile({ waiting: { at: { wave: 'w1', unit: 'u1' }, since: '2026-11-25T10:00:00Z', reason: 'gate', question: 'Go on?' } });
    lay(h.impl, file);

    const res = await request(h.app).get(`/api/implementations/${ID}`);
    expect(res.status).toBe(200);
    const detail = res.body.data as ImplementationDetail;
    expect(detail.id).toBe(ID);
    expect(detail.state).toBe('waiting');
    expect(detail.brief).toEqual(file.brief);
    expect(detail.settings).toEqual(file.settings);
    expect(detail.waiting).toEqual(file.waiting);
    const [u1, u2] = detail.waves[0]!.units;
    expect([u1!.id, u1!.status, u1!.commitSha, u2!.id, u2!.status, u2!.commitSha]).toEqual(['u1', 'committed', u1Sha, 'u2', 'pending', null]);
    expect(detail.report).toEqual({
      outcome: 'partial',
      summary: expect.stringContaining('Go on?'),
      commits: [u1Sha],
      decisions: [],
      conflicts: [],
    });
  });

  it('[entity:get-api-implementations-id] a file that is neither waiting nor done is `interrupted` (`partial`); a done one is `done`', async () => {
    const h = harness();
    lay(h.impl, implFile());
    const interrupted = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect([interrupted.state, interrupted.report!.outcome]).toEqual(['interrupted', 'partial']);

    lay(h.impl, implFile({ done: true }));
    const done = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect([done.state, done.report!.outcome]).toEqual(['done', 'done']);
  });

  it('[entity:get-api-implementations-id] 404 IMPLEMENTATION_NOT_FOUND for an unknown id and for an id that is not a file name', async () => {
    const h = harness();
    for (const id of ['nope', '../x', 'a/b', 'a..b']) {
      const res = await request(h.app).get(`/api/implementations/${encodeURIComponent(id)}`);
      expect(res.status, id).toBe(404);
      expect(res.body.error.code).toBe('IMPLEMENTATION_NOT_FOUND');
    }
  });
});

describe('the reads take the root of the `implementations` kind (2.1.107, M65 on2dufms)', () => {
  it('[section:on2dufms] [entity:get-api-implementations] [entity:get-api-implementations-id] the list and the detail read the files from the resolved root wherever it lies, and `dirIgnored` asks git about that root', async () => {
    const elsewhere = (root: string): ImplementationsRoot => ({ rootId: 'impl-elsewhere', dir: path.join(root, 'records', 'impl') });
    const h = harness({ impl: elsewhere });
    lay(h.impl, implFile({ done: true }));

    const list = await request(h.app).get('/api/implementations');
    expect(list.status).toBe(200);
    expect((list.body.data as ImplementationListRow[]).map((r) => [r.id, r.state])).toEqual([[ID, 'done']]);
    expect(list.body.dirIgnored).toBe(false);
    expect((await request(h.app).get(`/api/implementations/${ID}`)).status).toBe(200);

    // A file at the old place is no implementation of this project.
    fs.mkdirSync(path.join(h.root, '.claude4spec', 'implementations'), { recursive: true });
    fs.copyFileSync(implementationAbsPath(h.impl, ID), path.join(h.root, '.claude4spec', 'implementations', 'stray.json'));
    expect((await request(h.app).get('/api/implementations')).body.total).toBe(1);
    expect((await request(h.app).get('/api/implementations/stray')).status).toBe(404);

    const ignoredOld = harness({ root: makeRepo('.claude4spec/\n'), impl: elsewhere });
    expect((await request(ignoredOld.app).get('/api/implementations')).body.dirIgnored).toBe(false);
    const ignoredRoot = harness({ root: makeRepo('records/\n'), impl: elsewhere });
    expect((await request(ignoredRoot.app).get('/api/implementations')).body.dirIgnored).toBe(true);
  });
});

// ── the mount (completes implementation-data: the routes depend on `code-write`) ──

describe('/api/implementations is mounted only where M65 is (code-write)', () => {
  let codebase: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    codebase = await createPluginTestApp([], {
      projectType: 'codebase',
      beforeBuild: (cwd) => {
        git(cwd, 'init', '-q');
        fs.writeFileSync(path.join(cwd, '.gitignore'), 'node_modules/\n');
      },
    });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await codebase?.cleanup();
    await spec?.cleanup();
  });

  it('[entity:get-api-implementations] a Codebase project (code-write) answers GET /api/implementations; a spec project has no such route', async () => {
    const ok = await request(codebase.app).get(`${codebase.baseUrl}/implementations`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ data: [], total: 0, dirIgnored: false, unignoreLine: '!.claude4spec/implementations/', runs: [] });

    const absent = await request(spec.app).get(`${spec.baseUrl}/implementations`);
    expect(absent.status).toBe(404);
    const absentPost = await request(spec.app).post(`${spec.baseUrl}/implementations`).send({ brief: BRIEF });
    expect(absentPost.status).toBe(404);
  });
});
