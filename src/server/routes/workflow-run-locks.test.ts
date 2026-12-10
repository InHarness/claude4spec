/**
 * 2.1.139 — M66 (Workflow Runs), API (L4 `zr4pu38c`), `wkck84tf`: the router
 * `/api/workflow-run-locks` (endpoint `get-api-workflow-run-locks`, dto
 * `workflow-run-lock-row`) over two projects of one repository, each with its
 * own runs root. The loop lock is taken directly, keyed by the repository root.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workflowRunLocksRouter, type WorkflowRunLockProject } from './workflow-run-locks.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import { resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import type { WorkflowRunLockRow } from '../../shared/workflow-runs.js';

const RUNS_DIR = '.claude4spec/workflow-runs';

/** The repository root; the projects `app` (current) and `auth` (sibling) lie in it. */
let repo: string;
let appRuns: WorkflowRunsRoot;
let authRuns: WorkflowRunsRoot;

function runsRootOf(projectDir: string): WorkflowRunsRoot {
  const root = { rootId: 'workflow-runs', dir: path.join(projectDir, RUNS_DIR) };
  fs.mkdirSync(root.dir, { recursive: true });
  return root;
}

function writeRun(root: WorkflowRunsRoot, id: string, workflowProject: string): void {
  writeWorkflowRunFile(
    root,
    newWorkflowRunFile({
      id,
      workflowProject,
      source: { release: 'v1', releaseSha: 'f'.repeat(40) },
      input: { kind: 'plans', projectId: 'app', path: `${id}.md` },
      createdBy: 'user',
      baseSha: 'a'.repeat(40),
      settings: {},
    }),
  );
}

function app() {
  const projects: WorkflowRunLockProject[] = [
    { projectId: 'app', runsRoot: appRuns, repoRoots: () => [repo, null], workflowThreadOf: () => null },
    {
      projectId: 'auth',
      runsRoot: authRuns,
      repoRoots: () => [repo],
      workflowThreadOf: (runPath) => (runPath === 'plan-auth.json' ? 't_01' : null),
    },
  ];
  return express().use(
    '/api/workflow-run-locks',
    workflowRunLocksRouter({ repoRoots: () => [repo, null], projects: () => projects }),
  );
}

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-locks-')));
  appRuns = runsRootOf(path.join(repo, 'app'));
  authRuns = runsRootOf(path.join(repo, 'auth'));
  resetLoopLocksForTests();
});
afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('GET /api/workflow-run-locks', () => {
  it('[ac:ac-odczyt-trwajacego-przebiegu-zwraca-pr] [entity:get-api-workflow-run-locks] [entity:workflow-run-lock-row] returns the running run of a sibling project of the same repository', async () => {
    writeRun(authRuns, 'plan-auth', 'plan-execution');
    // A run of the current project that does not hold the lock is not the row.
    writeRun(appRuns, 'other', 'plan-execution');
    expect(tryTakeLoopLock(repo, 'plan-auth')).toBe(true);

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    const expected: WorkflowRunLockRow[] = [
      { runId: 'plan-auth', workflowProject: 'plan-execution', projectId: 'auth', threadId: 't_01' },
    ];
    expect(res.body.data).toEqual(expected);
  });

  it('prefers the current project and leaves `threadId` out without a workflow thread', async () => {
    writeRun(appRuns, 'mine', 'brief-implementation');
    writeRun(authRuns, 'mine', 'plan-execution');
    tryTakeLoopLock(repo, 'mine');

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ runId: 'mine', workflowProject: 'brief-implementation', projectId: 'app' }]);
  });

  it('[ac:ac-odczyt-trwajacego-przebiegu-gdy-zaden] [entity:get-api-workflow-run-locks] returns an empty list when no run of the repository is running', async () => {
    // A run file without the lock — `waiting`, `interrupted` or `done` — is not running.
    writeRun(authRuns, 'plan-auth', 'plan-execution');

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('ignores the lock of another repository', async () => {
    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-locks-other-')));
    try {
      writeRun(authRuns, 'plan-auth', 'plan-execution');
      tryTakeLoopLock(elsewhere, 'plan-auth');

      const res = await request(app()).get('/api/workflow-run-locks');

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
