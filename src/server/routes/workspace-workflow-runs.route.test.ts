/**
 * 2.1.161 — M66 (Workflow Runs), API (L4 `zr4pu38c`), Project Scoping (L10
 * `stke4n4t`): `GET /api/workspace/workflow-runs` (endpoint
 * `get-api-workspace-workflow-runs`, dto `workflow-run-row`) over the run files
 * of two projects in temporary runs roots and a stand-in `list_runs` window.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowRunRow } from '../../shared/entities.js';
import type { RemoteRunRow } from '../../shared/runs.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { RunListError, type ListRunsInput } from '../runs/run-list.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import {
  localCursorOf,
  readRunsInContext,
  readRunsWithoutContext,
  workspaceWorkflowRunsRouter,
  type WorkspaceWorkflowRunsProject,
} from './workspace-workflow-runs.js';

const BASE = '/api/workspace/workflow-runs';

/** Remote runIds, oldest to newest (ULID-like, lowercase). */
const RUN_A = '01jrun0000000000000000000a';
const RUN_B = '01jrun0000000000000000000b';
const RUN_C = '01jrun0000000000000000000c';

let dir: string;
let appRoot: WorkflowRunsRoot;
let apiRoot: WorkflowRunsRoot;
let remote: RemoteRunRow[];
let remoteCalls: ListRunsInput[];

function at(minute: number): Date {
  return new Date(Date.UTC(2026, 11, 7, 10, minute, 0));
}

function iso(minute: number): string {
  return at(minute).toISOString();
}

function run(root: WorkflowRunsRoot, id: string, minute: number, over: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({
    id,
    workflowProject: 'plan-execution',
    source: { release: 'v1', releaseSha: 'f'.repeat(40) },
    input: { kind: 'plans', projectId: 'app', path: `${id}.md` },
    createdBy: 'user',
    baseSha: 'a'.repeat(40),
    settings: {},
    now: at(minute),
  });
  const full = { ...file, ...over };
  writeWorkflowRunFile(root, full);
  return full;
}

function remoteRun(runId: string, minute: number, over: Partial<RemoteRunRow> = {}): RemoteRunRow {
  return {
    runId,
    createdAt: iso(minute),
    projectId: 'app',
    workflow: 'plan-execution',
    artifact: { kind: 'plans', projectId: 'app', path: 'plan.md' },
    host: { hostId: 'h1', label: 'Build box', hostName: 'build-1' },
    state: 'running',
    ...over,
  };
}

/** The workflow project source of a built context: no Workflow project is known, so no loop lock is read. */
const NO_WORKFLOWS = { read: async () => ({ kind: 'not-found' as const }) } as unknown as WorkflowStartProject['workflowSource'];

function projects(): WorkspaceWorkflowRunsProject[] {
  return [
    {
      projectId: 'app',
      projectName: 'App Spec',
      // A built context: the run `l-app-1` has a workflow thread on this machine.
      ...readRunsInContext({
        runsRoot: appRoot,
        project: { repoRootFor: () => null, workflowSource: NO_WORKFLOWS },
        workflowThreadOf: (runPath) => (runPath === 'l-app-1.json' ? 't-123' : null),
      }),
    },
    { projectId: 'api', projectName: 'API', ...readRunsWithoutContext(apiRoot) },
    { projectId: 'docs', projectName: 'Docs', listRunFiles: async () => null, deriveRuns: async () => [] },
  ];
}

function app() {
  return express().use(
    BASE,
    workspaceWorkflowRunsRouter({
      projects,
      // `list_runs`: the registry by runId DESC, strictly older than `before`, at most `limit`.
      listRemoteRuns: async (input) => {
        remoteCalls.push(input);
        if (!Number.isInteger(input.limit) || input.limit <= 0) throw new RunListError('INVALID_ARGS', 'bad limit');
        return [...remote]
          .sort((a, b) => (a.runId < b.runId ? 1 : -1))
          .filter((r) => input.before === undefined || r.runId < input.before)
          .slice(0, input.limit);
      },
    }),
  );
}

async function list(query: Record<string, string> = {}): Promise<WorkflowRunRow[]> {
  const res = await request(app()).get(BASE).query(query);
  expect(res.status).toBe(200);
  return res.body.data as WorkflowRunRow[];
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-wf-runs-route-')));
  appRoot = { rootId: 'workflow-runs', dir: path.join(dir, 'app/.claude4spec/workflow-runs') };
  apiRoot = { rootId: 'workflow-runs', dir: path.join(dir, 'api/.claude4spec/workflow-runs') };
  fs.mkdirSync(appRoot.dir, { recursive: true });
  fs.mkdirSync(apiRoot.dir, { recursive: true });
  remote = [];
  remoteCalls = [];
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/workspace/workflow-runs', () => {
  it('[entity:ac-get-api-workspace-workflow-runs-zwrac] returns the rows newest first by createdAt, local runs and Remote Runs interleaved', async () => {
    run(appRoot, 'l-app-1', 1);
    run(apiRoot, 'l-api-1', 3);
    remote = [remoteRun(RUN_A, 2), remoteRun(RUN_B, 4)];
    const rows = await list();
    expect(rows.map((r) => r.id)).toEqual([RUN_B, 'l-api-1', RUN_A, 'l-app-1']);
    expect(rows.map((r) => r.createdAt)).toEqual([iso(4), iso(3), iso(2), iso(1)]);
  });

  it('breaks a tie of createdAt by id', async () => {
    run(appRoot, 'l-a', 5);
    run(apiRoot, 'l-b', 5);
    expect((await list()).map((r) => r.id)).toEqual(['l-b', 'l-a']);
  });

  it('[entity:ac-okno-get-api-workspace-workflow-runs] holds the local runs of the other projects of the workspace, each with its project', async () => {
    run(appRoot, 'l-app-1', 1);
    run(apiRoot, 'l-api-1', 2);
    const rows = await list();
    expect(rows.map((r) => [r.id, r.projectId, r.projectName])).toEqual([
      ['l-api-1', 'api', 'API'],
      ['l-app-1', 'app', 'App Spec'],
    ]);
  });

  it('[entity:ac-okno-get-api-workspace-workflow-runs-2] holds the Remote Runs ordered from this workspace', async () => {
    remote = [remoteRun(RUN_A, 1, { state: 'finished', outcome: 'done', handoff: { summary: '', decisions: [], conflicts: [], commits: [], runState: 'done' } })];
    const [row] = await list();
    expect(row).toEqual({
      where: { kind: 'remote', hostId: 'h1', label: 'Build box', hostName: 'build-1' },
      id: RUN_A,
      projectId: 'app',
      projectName: 'App Spec',
      workflowProject: 'plan-execution',
      input: { kind: 'plans', projectId: 'app', path: 'plan.md' },
      state: 'done',
      outcome: 'done',
      createdAt: iso(1),
    });
  });

  it('[entity:ac-remote-run-zatrzymany-na-pytaniu-ma-w] a Remote Run stopped on a question has the state `waiting`', async () => {
    remote = [
      remoteRun(RUN_A, 1, {
        state: 'finished',
        outcome: 'done',
        handoff: { summary: 'asks', decisions: [], conflicts: [], commits: [], runState: 'waiting' },
      }),
    ];
    const [row] = await list();
    expect(row.state).toBe('waiting');
    expect(row.outcome).toBe('done');
  });

  it('[entity:ac-remote-run-w-przygotowaniu-ma-w-wiers] a Remote Run in preparation has the state `preparing`, verbatim', async () => {
    remote = [remoteRun(RUN_A, 1, { state: 'preparing' }), remoteRun(RUN_B, 2, { state: 'queued' }), remoteRun(RUN_C, 3, { state: 'paused-by-host' })];
    const rows = await list();
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      [RUN_C, 'paused-by-host'],
      [RUN_B, 'queued'],
      [RUN_A, 'preparing'],
    ]);
    expect(rows.every((r) => r.outcome === undefined)).toBe(true);
  });

  it('[entity:ac-remote-run-zakonczony-raportem-failed] a Remote Run ended by a `failed` report from before the loop started has the state `done`, its outcome beside it', async () => {
    remote = [remoteRun(RUN_A, 1, { state: 'finished', outcome: 'failed', reason: 'prepare-failed' })];
    const [row] = await list();
    expect(row.state).toBe('done');
    expect(row.outcome).toBe('failed');
  });

  it('[entity:ac-wiersz-get-api-workspace-workflow-run] a Remote Run on an unreachable host carries `readError` and no state', async () => {
    const unread = remoteRun(RUN_A, 1);
    delete unread.state;
    remote = [{ ...unread, readError: { code: 'RUN_HOST_UNREACHABLE', message: "runner host 'build-1' is unreachable" } }];
    const [row] = await list();
    expect(row.readError).toEqual({ code: 'RUN_HOST_UNREACHABLE', message: "runner host 'build-1' is unreachable" });
    expect(row).not.toHaveProperty('state');
    expect(row).not.toHaveProperty('outcome');
    expect(row.where).toEqual({ kind: 'remote', hostId: 'h1', label: 'Build box', hostName: 'build-1' });
  });

  it('[entity:ac-wiersz-przebiegu-lokalnego-ma-where-k] a local run row has `where.kind` `local`, its derived state, its thread and its end reason', async () => {
    run(appRoot, 'l-app-1', 1, { waiting: { at: 'work', since: iso(2), reason: 'question', question: 'Which?' } });
    run(apiRoot, 'l-api-1', 2, { done: true, endReason: 'finished' });
    run(apiRoot, 'l-api-2', 3);
    const rows = await list();
    expect(rows.find((r) => r.id === 'l-app-1')).toEqual({
      where: { kind: 'local' },
      id: 'l-app-1',
      projectId: 'app',
      projectName: 'App Spec',
      workflowProject: 'plan-execution',
      input: { kind: 'plans', projectId: 'app', path: 'l-app-1.md' },
      state: 'waiting',
      createdAt: iso(1),
      threadId: 't-123',
    });
    expect(rows.find((r) => r.id === 'l-api-1')).toMatchObject({ where: { kind: 'local' }, state: 'done', endReason: 'finished' });
    expect(rows.find((r) => r.id === 'l-api-1')).not.toHaveProperty('threadId');
    // Not done, not waiting, no loop lock: interrupted.
    expect(rows.find((r) => r.id === 'l-api-2')).toMatchObject({ where: { kind: 'local' }, state: 'interrupted' });
    expect(rows.every((r) => r.where.kind === 'local')).toBe(true);
  });

  it('[entity:ac-wiersz-remote-runu-ma-w-where-host-na] a Remote Run row has in `where` the host it runs on', async () => {
    remote = [remoteRun(RUN_A, 1, { host: { hostId: 'h2' } }), remoteRun(RUN_B, 2)];
    const rows = await list();
    expect(rows.map((r) => r.where)).toEqual([
      { kind: 'remote', hostId: 'h1', label: 'Build box', hostName: 'build-1' },
      { kind: 'remote', hostId: 'h2' },
    ]);
  });

  it('[entity:ac-remote-run-odciety-z-okna-get-api-wor] a Remote Run cut from the window by newer local runs appears in the next window', async () => {
    run(appRoot, 'l-app-1', 5);
    run(appRoot, 'l-app-2', 6);
    run(apiRoot, 'l-api-1', 1);
    remote = [remoteRun(RUN_A, 2), remoteRun(RUN_B, 4)];

    const first = await list({ limit: '2' });
    expect(first.map((r) => r.id)).toEqual(['l-app-2', 'l-app-1']);
    // The client: `beforeLocal` from the oldest local row it loaded; no Remote Run loaded — no `beforeRun`.
    const oldestLocal = first.filter((r) => r.where.kind === 'local').at(-1)!;
    const second = await list({ limit: '2', beforeLocal: localCursorOf(oldestLocal) });
    expect(second.map((r) => r.id)).toEqual([RUN_B, RUN_A]);
    expect(remoteCalls.at(-1)).toEqual({ limit: 2 });

    const third = await list({ limit: '2', beforeLocal: localCursorOf(oldestLocal), beforeRun: RUN_A });
    expect(third.map((r) => r.id)).toEqual(['l-api-1']);
    expect(remoteCalls.at(-1)).toEqual({ limit: 2, before: RUN_A });
  });

  it('[entity:ac-nieczytelny-plik-przebiegu-w-jednym-p] an unreadable run file in one project, a file of another `$schemaVersion` and a project without the root leave rows out without refusing the list', async () => {
    run(appRoot, 'l-app-1', 1);
    run(apiRoot, 'l-api-1', 2);
    fs.writeFileSync(path.join(apiRoot.dir, 'broken.json'), '{ not json');
    const old = { ...run(apiRoot, 'l-api-old', 3), $schemaVersion: 2 };
    fs.writeFileSync(path.join(apiRoot.dir, 'l-api-old.json'), JSON.stringify(old));
    const rows = await list();
    expect(rows.map((r) => r.id)).toEqual(['l-api-1', 'l-app-1']);
  });

  it('[entity:ac-nieczytelny-plik-przebiegu-w-jednym-p] a run file that fails to read with an I/O error leaves only its own row out, the good runs of the same project stay', async () => {
    run(appRoot, 'l-app-1', 1);
    run(apiRoot, 'l-api-1', 2);
    // `<id>.json` as a directory: `readFileSync` throws EISDIR — an I/O error, not a bad shape.
    fs.mkdirSync(path.join(appRoot.dir, 'l-app-dir.json'));
    fs.mkdirSync(path.join(apiRoot.dir, 'l-api-dir.json'));
    const rows = await list();
    expect(rows.map((r) => r.id)).toEqual(['l-api-1', 'l-app-1']);
  });

  it('keeps the rows of every other project when one project cannot be read at all', async () => {
    run(appRoot, 'l-app-1', 1);
    const res = await request(
      express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects: () => [
            ...projects(),
            {
              projectId: 'gone',
              projectName: 'Gone',
              listRunFiles: async () => {
                throw new Error('EACCES');
              },
              deriveRuns: async () => [],
            },
          ],
          listRemoteRuns: async () => [],
        }),
      ),
    ).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: WorkflowRunRow) => r.id)).toEqual(['l-app-1']);
  });

  it('keeps the row of a run whose state cannot be derived, with the state of its file alone, and reports it', async () => {
    run(appRoot, 'l-app-1', 1, { waiting: { at: 'work', since: iso(2), reason: 'question', question: 'Which?' } });
    run(appRoot, 'l-app-2', 2);
    run(appRoot, 'l-app-3', 3, { done: true, endReason: 'finished' });
    const logged: string[] = [];
    const reader = readRunsInContext({
      runsRoot: appRoot,
      project: { repoRootFor: () => null, workflowSource: NO_WORKFLOWS },
      workflowThreadOf: (runPath) => {
        if (runPath === 'l-app-2.json') throw new Error('database is locked');
        return runPath === 'l-app-1.json' ? 't-1' : null;
      },
    });
    const res = await request(
      express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects: () => [{ projectId: 'app', projectName: 'App Spec', ...reader }],
          listRemoteRuns: async () => [],
          log: (message) => logged.push(message),
        }),
      ),
    ).get(BASE);
    expect(res.status).toBe(200);
    const rows = res.body.data as WorkflowRunRow[];
    expect(rows.map((r) => [r.id, r.state, r.threadId])).toEqual([
      ['l-app-3', 'done', undefined],
      ['l-app-2', 'interrupted', undefined],
      ['l-app-1', 'waiting', 't-1'],
    ]);
    expect(logged).toEqual(["the state of workflow run 'l-app-2' of project 'app' could not be derived"]);
  });

  describe('[criterion 4] derives the state only for the runs in the window', () => {
    const DESCRIPTION = {
      $schema: 'c4s-workflow/1',
      description: 'Demo workflow.',
      inputs: { artifact: { type: 'artifact', kind: 'plans' } },
      commitRepository: 'spec',
      entry: 'work',
      nodes: {
        work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
        save: { type: 'commit', subject: 'work' },
        done: { type: 'end', reason: 'finished' },
      },
      edges: [
        { from: 'work', port: 'next', to: 'save' },
        { from: 'save', port: 'next', to: 'done' },
      ],
    };
    const COUNT = 120;
    const idOf = (i: number) => `l-${String(i).padStart(3, '0')}`;
    const shaOf = (i: number) => i.toString(16).padStart(40, '0');

    let described: string[];
    let repoRoots: string[];
    let threads: string[];

    function countingApp() {
      const source = {
        async read(_workflowProject: string, version: { kind: 'sha'; sha: string }) {
          described.push(version.sha);
          return { kind: 'read', release: 'v1', releaseSha: version.sha, file: { kind: 'ok', content: JSON.stringify(DESCRIPTION), truncated: false } };
        },
      } as unknown as WorkflowStartProject['workflowSource'];
      return express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects: () => [
            {
              projectId: 'app',
              projectName: 'App Spec',
              ...readRunsInContext({
                runsRoot: appRoot,
                project: {
                  repoRootFor: (repo) => {
                    repoRoots.push(repo);
                    return null;
                  },
                  workflowSource: source,
                },
                workflowThreadOf: (runPath) => {
                  threads.push(runPath);
                  return null;
                },
              }),
            },
            { projectId: 'docs', projectName: 'Docs', listRunFiles: async () => null, deriveRuns: async () => [] },
          ],
          listRemoteRuns: async () => [],
        }),
      );
    }

    async function window(query: Record<string, string>): Promise<WorkflowRunRow[]> {
      described = [];
      repoRoots = [];
      threads = [];
      const res = await request(countingApp()).get(BASE).query(query);
      expect(res.status).toBe(200);
      return res.body.data as WorkflowRunRow[];
    }

    beforeEach(() => {
      for (let i = 1; i <= COUNT; i++) run(appRoot, idOf(i), i, { workflowProject: 'demo-flow', releaseSha: shaOf(i) });
      // Newer than every good run, yet never a row nor a position of the window.
      fs.writeFileSync(path.join(appRoot.dir, 'l-broken.json'), '{ not json');
      const old = { ...run(appRoot, 'l-old', COUNT + 10, { workflowProject: 'demo-flow', releaseSha: shaOf(999) }), $schemaVersion: 2 };
      fs.writeFileSync(path.join(appRoot.dir, 'l-old.json'), JSON.stringify(old));
    });

    it('reads the description, the repository and the thread of at most `limit` runs, those of the window, and the next window follows without a gap', async () => {
      const newestFirst = Array.from({ length: COUNT }, (_, k) => COUNT - k);

      const first = await window({ limit: '50' });
      const firstIdx = newestFirst.slice(0, 50);
      expect(first.map((r) => r.id)).toEqual(firstIdx.map(idOf));
      expect(threads.length).toBeLessThanOrEqual(50);
      expect([...threads].sort()).toEqual(firstIdx.map((i) => `${idOf(i)}.json`).sort());
      expect([...described].sort()).toEqual(firstIdx.map(shaOf).sort());
      expect(repoRoots).toHaveLength(50);
      expect(repoRoots.every((r) => r === 'spec')).toBe(true);
      expect(first.every((r) => r.state === 'interrupted')).toBe(true);

      const second = await window({ limit: '50', beforeLocal: localCursorOf(first.at(-1)!) });
      const secondIdx = newestFirst.slice(50, 100);
      expect(second.map((r) => r.id)).toEqual(secondIdx.map(idOf));
      expect(threads.length).toBeLessThanOrEqual(50);
      expect([...threads].sort()).toEqual(secondIdx.map((i) => `${idOf(i)}.json`).sort());
      expect([...described].sort()).toEqual(secondIdx.map(shaOf).sort());
      expect(repoRoots).toHaveLength(50);

      const third = await window({ limit: '50', beforeLocal: localCursorOf(second.at(-1)!) });
      expect(third.map((r) => r.id)).toEqual(newestFirst.slice(100).map(idOf));
      expect(threads).toHaveLength(20);
      expect([...first, ...second, ...third].map((r) => r.id)).toEqual(newestFirst.map(idOf));
      expect([...first, ...second, ...third].some((r) => r.id === 'l-broken' || r.id === 'l-old')).toBe(false);
    });
  });

  it('[criterion 3] starts `list_runs` before the local runs are read, and answers once both are', async () => {
    run(appRoot, 'l-app-1', 1);
    remote = [remoteRun(RUN_A, 2)];
    let remoteStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      remoteStarted = resolve;
    });
    const order: string[] = [];
    const local = readRunsWithoutContext(appRoot);
    const res = await request(
      express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects: () => [
            {
              projectId: 'app',
              projectName: 'App Spec',
              // The local read settles only after `list_runs` has started: a sequential route would hang.
              listRunFiles: async () => {
                await started;
                order.push('local');
                return local.listRunFiles();
              },
              deriveRuns: local.deriveRuns,
            },
          ],
          listRemoteRuns: async () => {
            order.push('remote');
            remoteStarted();
            return remote;
          },
        }),
      ),
    )
      .get(BASE)
      .timeout(5_000);
    expect(res.status).toBe(200);
    expect(order).toEqual(['remote', 'local']);
    expect(res.body.data.map((r: WorkflowRunRow) => r.id)).toEqual([RUN_A, 'l-app-1']);
  });

  it('[criterion 3] refuses with 400 INVALID_ARGS when `list_runs` refuses, while the local runs are read beside it', async () => {
    run(appRoot, 'l-app-1', 1);
    const res = await request(
      express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects,
          listRemoteRuns: async () => {
            throw new RunListError('INVALID_ARGS', 'bad cursor');
          },
        }),
      ),
    ).get(BASE);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'INVALID_ARGS', message: 'bad cursor' });
  });

  it('[criterion 6] reads the name of a project only when its rows are answered, once per request', async () => {
    run(appRoot, 'l-app-1', 2);
    run(appRoot, 'l-app-2', 3);
    // Older than the window of 3: the project `api` has no row in the answer.
    run(apiRoot, 'l-api-1', 1);
    // A Remote Run of the project `docs`, which has no local root.
    remote = [remoteRun(RUN_A, 4, { projectId: 'docs', artifact: { kind: 'plans', projectId: 'docs', path: 'plan.md' } })];
    const reads: string[] = [];
    const named = (projectId: string, name: string) => () => {
      reads.push(projectId);
      return name;
    };
    const appRouter = () =>
      express().use(
        BASE,
        workspaceWorkflowRunsRouter({
          projects: () => [
            { projectId: 'app', projectName: named('app', 'App Spec'), ...readRunsWithoutContext(appRoot) },
            { projectId: 'api', projectName: named('api', 'API'), ...readRunsWithoutContext(apiRoot) },
            { projectId: 'docs', projectName: named('docs', 'Docs'), listRunFiles: async () => null, deriveRuns: async () => [] },
          ],
          listRemoteRuns: async () => remote,
        }),
      );

    const instance = appRouter();
    const res = await request(instance).get(BASE).query({ limit: '3' });
    expect(res.status).toBe(200);
    expect((res.body.data as WorkflowRunRow[]).map((r) => [r.id, r.projectId, r.projectName])).toEqual([
      [RUN_A, 'docs', 'Docs'],
      ['l-app-2', 'app', 'App Spec'],
      ['l-app-1', 'app', 'App Spec'],
    ]);
    expect([...reads].sort()).toEqual(['app', 'docs']);

    // Nothing kept between requests: the next request reads the names again.
    reads.length = 0;
    const next = await request(instance).get(BASE).query({ limit: '3' });
    expect(next.status).toBe(200);
    expect([...reads].sort()).toEqual(['app', 'docs']);
  });

  it('does not join a Remote Run with a local run of the same input (open question #99)', async () => {
    run(appRoot, 'l-app-1', 1, { input: { kind: 'plans', projectId: 'app', path: 'plan.md' } });
    remote = [remoteRun(RUN_A, 2)];
    expect((await list()).map((r) => r.id)).toEqual([RUN_A, 'l-app-1']);
  });

  it('answers a window shorter than `limit` at the end of the list', async () => {
    run(appRoot, 'l-app-1', 1);
    expect(await list({ limit: '5' })).toHaveLength(1);
  });

  it.each([
    [{ limit: '0' }],
    [{ limit: '201' }],
    [{ limit: 'ten' }],
    [{ beforeRun: 'NOT A RUN' }],
    [{ beforeLocal: 'yesterday,app,l-1' }],
    [{ beforeLocal: `${iso(1)},app` }],
    [{ beforeLocal: `${iso(1)},app,../x` }],
    [{ offset: '5', beforeRun: '' }],
  ])('refuses a bad query %j with 400 INVALID_ARGS', async (query) => {
    const res = await request(app()).get(BASE).query(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGS');
  });

  it('refuses a repeated parameter with 400 INVALID_ARGS', async () => {
    const res = await request(app()).get(`${BASE}?limit=1&limit=2`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGS');
  });
});

/**
 * 2.2.8 — dto `workflow-run-row`: `createdAt` is the sort key across both
 * sources, the optional `finishedAt` comes from each source, and a row cut off
 * from one source by the window comes back in the next window.
 */
describe('GET /api/workspace/workflow-runs — createdAt and finishedAt (2.2.8)', () => {
  const FINISHED = { summary: '', decisions: [], conflicts: [], commits: [], runState: 'done' };

  it('[entity:workflow-run-row] sorts local runs and Remote Runs by createdAt, whatever the order of the ids', async () => {
    // Local ids sort against the times; the order is the times'.
    run(appRoot, 'l-z', 1);
    run(apiRoot, 'l-a', 4);
    remote = [remoteRun(RUN_C, 2), remoteRun(RUN_A, 3), remoteRun(RUN_B, 5)];
    const rows = await list();
    expect(rows.map((r) => r.createdAt)).toEqual([iso(5), iso(4), iso(3), iso(2), iso(1)]);
    expect(rows.map((r) => r.id)).toEqual([RUN_B, 'l-a', RUN_A, RUN_C, 'l-z']);
  });

  it('[entity:workflow-run-row] a local run carries `finishedAt` from its file only when done', async () => {
    run(appRoot, 'l-done', 1, { done: true, endReason: 'finished', finishedAt: iso(9) });
    run(appRoot, 'l-done-old', 2, { done: true, endReason: 'finished' });
    run(appRoot, 'l-waiting', 3, { waiting: { at: 'work', since: iso(4), reason: 'question', question: 'Which?' } });
    run(apiRoot, 'l-open', 4);
    const rows = await list();
    expect(rows.find((r) => r.id === 'l-done')).toMatchObject({ state: 'done', createdAt: iso(1), finishedAt: iso(9) });
    // A file from before the field: no `finishedAt`, and still a row.
    expect(rows.find((r) => r.id === 'l-done-old')).not.toHaveProperty('finishedAt');
    expect(rows.find((r) => r.id === 'l-waiting')).not.toHaveProperty('finishedAt');
    expect(rows.find((r) => r.id === 'l-open')).not.toHaveProperty('finishedAt');
  });

  it('[entity:workflow-run-row] a Remote Run carries `finishedAt` from its remote-run-row, and none without it', async () => {
    remote = [
      remoteRun(RUN_A, 1, { state: 'finished', outcome: 'done', handoff: FINISHED, finishedAt: iso(7) }),
      remoteRun(RUN_B, 2),
    ];
    const rows = await list();
    expect(rows.find((r) => r.id === RUN_A)).toMatchObject({ createdAt: iso(1), finishedAt: iso(7), state: 'done' });
    expect(rows.find((r) => r.id === RUN_B)).not.toHaveProperty('finishedAt');
  });

  it('[entity:workflow-run-row] a row with `readError` has no `finishedAt`', async () => {
    const unread: RemoteRunRow = { ...remoteRun(RUN_A, 1, { finishedAt: iso(8) }), readError: { code: 'RUN_HOST_UNREACHABLE', message: 'unreachable' } };
    delete unread.state;
    remote = [unread];
    const [row] = await list();
    expect(row.readError).toBeDefined();
    expect(row).not.toHaveProperty('finishedAt');
    expect(row).not.toHaveProperty('state');
    expect(row.createdAt).toBe(iso(1));
  });

  it('[entity:workflow-run-row] loses no row and repeats none between windows, both sources interleaved', async () => {
    const remoteId = (n: number) => `01jrun${'0'.repeat(18)}${String(n).padStart(2, '0')}`;
    const expected: string[] = [];
    for (let minute = 1; minute <= 12; minute++) {
      if (minute % 3 === 0) {
        remote.push(remoteRun(remoteId(minute), minute));
        expected.push(remoteId(minute));
      } else {
        const id = `l-${String(minute).padStart(2, '0')}`;
        run(minute % 2 === 0 ? appRoot : apiRoot, id, minute);
        expected.push(id);
      }
    }
    expected.reverse();

    const seen: WorkflowRunRow[] = [];
    for (let guard = 0; guard < 20; guard++) {
      // The client's cursors: the oldest loaded row of each source.
      const query: Record<string, string> = { limit: '4' };
      const lastLocal = seen.filter((r) => r.where.kind === 'local').at(-1);
      const lastRemote = seen.filter((r) => r.where.kind === 'remote').at(-1);
      if (lastLocal) query.beforeLocal = localCursorOf(lastLocal);
      if (lastRemote) query.beforeRun = lastRemote.id;
      const window = await list(query);
      seen.push(...window);
      if (window.length < 4) break;
    }
    expect(seen.map((r) => r.id)).toEqual(expected);
    expect(new Set(seen.map((r) => r.id)).size).toBe(seen.length);
  });
});
