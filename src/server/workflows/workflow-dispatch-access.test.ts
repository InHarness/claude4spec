/**
 * 2.2.8 — M66 (Workflow Runs) `j50xaclv`, `84y3pgo2`, `35o2s4hr`, `zr4pu38c`;
 * M77 `q7663nq1`, `v11xnvt3`, `3wkpfj2n`; brief §10.2: the workflow list and
 * `POST /api/workflow-runs` filter by the run project's `workflow:dispatch`
 * toward the Workflow project (`access/evaluate.ts`).
 *
 *  - with no entry of the relation every released Workflow project with the
 *    requested input kind is on the list, as before (the cell is `open`);
 *  - a `deny` entry with the cell removes the Workflow project of its target
 *    from the list — an unavailable one (`available: false`) too;
 *  - a new start of a denied Workflow project is `403 ACCESS_DENIED`, before
 *    `WORKFLOW_NOT_RELEASED` → `RELEASE_CONTENT_UNAVAILABLE` →
 *    `WORKFLOW_DESCRIPTION_INVALID`; `WORKFLOW_NOT_FOUND` stays for an id with
 *    no `workflow` subject.
 */
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccessConfig } from '../config.js';
import type { ReleaseFileResult, ReleaseService } from '../services/release.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { workflowRunsRouter } from '../routes/workflow-runs.js';
import { workflowRunsRoot } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import { admitWorkflowStart, WorkflowStartRefusalError, type WorkflowStartProject, type WorkflowStartRequest } from './start.js';
import type { StartedWorkflowRun } from './loop.js';
import { listWorkflows } from './workflow-list.js';
import {
  admitWorkflowDispatch,
  workflowCandidates,
  workflowDescriptionSource,
  type WorkflowCandidateContext,
  type WorkflowCandidateSourceDeps,
} from './workflow-candidates.js';

/** A valid description whose `artifact` input has `kind`. */
function description(kind: string): Record<string, unknown> {
  return {
    $schema: 'c4s-workflow/1',
    description: `A workflow over ${kind}.`,
    inputs: { artifact: { type: 'artifact', kind } },
    commitRepository: 'spec',
    entry: 'work',
    nodes: {
      work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
      save: { type: 'commit', subject: 'work' },
      done: { type: 'end' },
    },
    edges: [
      { from: 'work', port: 'next', to: 'save' },
      { from: 'save', port: 'next', to: 'done' },
    ],
  };
}

const ok = (desc: unknown): ReleaseFileResult => ({ kind: 'ok', content: JSON.stringify(desc), truncated: false });

/** A Workflow project's context: one release `v1` holding `desc`, or no release. */
function context(id: string, desc: Record<string, unknown> | null): WorkflowCandidateContext {
  const release = { name: 'v1' };
  const releaseService = {
    listReleases: () => (desc ? [release] : []),
    releaseMarkerSha: async () => 'f'.repeat(40),
    readReleaseFile: async () => ok(desc),
  } as unknown as ReleaseService;
  return { cwd: `/ws/${id}`, releaseService };
}

/**
 * The workspace: the run project `app` (a spec project) and three Workflow
 * projects — `plan-execution` (plans, released), `unreleased` (no release) and
 * `brief-flow` (briefs, released).
 */
const CONTEXTS: Record<string, WorkflowCandidateContext> = {
  'plan-execution': context('plan-execution', description('plans')),
  unreleased: context('unreleased', null),
  'brief-flow': context('brief-flow', description('briefs')),
};

function sourceDeps(access?: AccessConfig, opened: string[] = []): WorkflowCandidateSourceDeps {
  return {
    currentProjectId: 'app',
    currentContext: { cwd: '/ws/app' },
    workspaceProjects: () => [
      { id: 'app', projectType: 'spec' },
      { id: 'plan-execution', projectType: 'workflow' },
      { id: 'unreleased', projectType: 'workflow' },
      { id: 'brief-flow', projectType: 'workflow' },
    ],
    capabilitiesOfCopy: (copy) => (copy === 'workflow' ? new Set(['workflow']) : new Set(['pages', 'workflow-runs'])),
    nameOf: () => null,
    withReleasedContext: async (id, call) => {
      opened.push(id);
      return { state: 'ready', value: await call(CONTEXTS[id]!, new AbortController().signal) };
    },
    warn: () => {},
    dispatchSource: () => ({
      id: 'app',
      capabilities: new Set(['pages', 'workflow-runs']),
      others: { 'workflow:dispatch': 'open' },
      ...(access ? { access } : {}),
    }),
  };
}

const list = (access?: AccessConfig, opened?: string[]) =>
  listWorkflows({ candidates: () => workflowCandidates(sourceDeps(access, opened)) }, 'plans');

describe('M66 j50xaclv — the workflow list filtered by workflow:dispatch (2.2.8)', () => {
  it('[section:j50xaclv] [section:84y3pgo2] without access entries: every Workflow project with the requested input kind, as before (an unavailable one too)', async () => {
    const { workflows } = await list();
    expect(workflows.map((w) => [w.workflowProject, w.available, w.reason?.code ?? null])).toEqual([
      ['plan-execution', true, null],
      ['unreleased', false, 'WORKFLOW_NOT_RELEASED'],
    ]);
  });

  it('[section:q7663nq1] [section:v11xnvt3] a deny entry removes the Workflow project from the list, before its context is read', async () => {
    const opened: string[] = [];
    const { workflows } = await list({ 'plan-execution': { deny: ['workflow:dispatch'] } }, opened);
    expect(workflows.map((w) => w.workflowProject)).toEqual(['unreleased']);
    expect(opened).not.toContain('plan-execution');
  });

  it('[section:q7663nq1] a deny entry removes an unavailable Workflow project (available: false) too', async () => {
    const { workflows } = await list({ unreleased: { deny: ['workflow:dispatch'] } });
    expect(workflows.map((w) => w.workflowProject)).toEqual(['plan-execution']);
  });

  it('[section:q7663nq1] a "*" deny entry removes every Workflow project; a target entry without the cell wins over it', async () => {
    expect((await list({ '*': { deny: ['workflow:dispatch'] } })).workflows).toEqual([]);
    const { workflows } = await list({ '*': { deny: ['workflow:dispatch'] }, 'plan-execution': { allow: ['workflow:dispatch'] } });
    expect(workflows.map((w) => w.workflowProject)).toEqual(['plan-execution']);
  });

  it('a deny entry of another cell leaves the list as it is', async () => {
    const { workflows } = await list({ 'plan-execution': { deny: ['consultations:dispatch'] } });
    expect(workflows.map((w) => w.workflowProject)).toEqual(['plan-execution', 'unreleased']);
  });
});

describe('M66 35o2s4hr — a new start refused 403 ACCESS_DENIED before the registry conditions (2.2.8)', () => {
  let dir: string;
  const RUNS_DIR = '.claude4spec/workflow-runs';

  beforeEach(() => {
    resetLoopLocksForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-dispatch-access-'));
    fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  });

  afterEach(() => {
    resetLoopLocksForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function startProject(access?: AccessConfig): WorkflowStartProject {
    const deps = sourceDeps(access);
    const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
    return {
      projectId: 'app',
      projectDir: dir,
      roots: { byKind: (k: string) => (k === 'workflow-runs' ? [root] : []), list: () => [root] } as unknown as WorkflowStartProject['roots'],
      capabilities: { has: () => true },
      repoRootFor: () => null,
      readSetting: () => undefined,
      workflowSource: workflowDescriptionSource(deps),
      admitWorkflowDispatch: (id) => admitWorkflowDispatch(deps, id),
    };
  }

  const NEW = (workflowProject: string): WorkflowStartRequest => ({
    kind: 'new',
    workflowProject,
    input: { kind: '', projectId: 'app', path: 'p.md' },
  });

  async function errorOf(p: Promise<unknown>): Promise<unknown> {
    return p.then(
      () => null,
      (e: unknown) => e,
    );
  }

  it('[section:35o2s4hr] [section:3wkpfj2n] a deny entry is ACCESS_DENIED (level 2) instead of WORKFLOW_NOT_RELEASED', async () => {
    const allowed = await errorOf(admitWorkflowStart(startProject(), NEW('unreleased')));
    expect(allowed).toBeInstanceOf(WorkflowStartRefusalError);
    expect((allowed as WorkflowStartRefusalError).code).toBe('WORKFLOW_NOT_RELEASED');

    const denied = await errorOf(admitWorkflowStart(startProject({ unreleased: { deny: ['workflow:dispatch'] } }), NEW('unreleased')));
    expect(denied).toBeInstanceOf(AccessDeniedError);
    expect((denied as AccessDeniedError).code).toBe('ACCESS_DENIED');
    expect((denied as AccessDeniedError).details).toMatchObject({ level: 2, cell: 'workflow:dispatch', target: 'unreleased' });
  });

  it('[section:35o2s4hr] an id with no workflow subject stays WORKFLOW_NOT_FOUND, even under a "*" deny entry', async () => {
    const err = await errorOf(admitWorkflowStart(startProject({ '*': { deny: ['workflow:dispatch'] } }), NEW('app')));
    expect(err).toBeInstanceOf(WorkflowStartRefusalError);
    expect((err as WorkflowStartRefusalError).code).toBe('WORKFLOW_NOT_FOUND');
  });

  it('[section:zr4pu38c] [section:3wkpfj2n] POST /api/workflow-runs answers 403 ACCESS_DENIED with its details, before the release checks', async () => {
    const appFor = (access?: AccessConfig) => {
      const project = startProject(access);
      const runsRoot = workflowRunsRoot(dir, project.roots)!;
      return express()
        .use(express.json())
        .use(
          '/api/workflow-runs',
          workflowRunsRouter({
            runsRoot,
            project,
            start: async (req) => {
              await admitWorkflowStart(project, req);
              return { id: 'never' } as StartedWorkflowRun;
            },
          }),
        );
    };
    const body = { workflowProject: 'unreleased', input: { projectId: 'app', path: 'p.md' } };

    const released = await request(appFor()).post('/api/workflow-runs').send(body);
    expect([released.status, released.body.error.code]).toEqual([422, 'WORKFLOW_NOT_RELEASED']);

    const denied = await request(appFor({ unreleased: { deny: ['workflow:dispatch'] } })).post('/api/workflow-runs').send(body);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('ACCESS_DENIED');
    expect(denied.body.error.details).toMatchObject({ level: 2, cell: 'workflow:dispatch', target: 'unreleased' });
  });
});
