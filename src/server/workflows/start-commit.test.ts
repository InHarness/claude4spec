/**
 * 2.1.121 — M66 (Workflow Runs), `g7e2ozoz`, `1rjdg8u6`: the start commit.
 *
 * A new start makes one commit `C4s-Step: start` of the whole project through
 * the project's `commitProject` (M28 `av612dpe`) — every uncommitted file of
 * the project's roots, nothing of another project of the repository — before
 * the planning role, the same for every workflow. `baseSha` is HEAD after it.
 * The start checks no cleanliness of the tree and never refuses for
 * uncommitted changes (`409 WORKFLOW_DIRTY_TREE` and the base commit are
 * gone). A project with nothing uncommitted makes no start commit, and a
 * resume makes none.
 *
 * The admission runs over a temporary repository with real git; the
 * project's `commitProject` is a stand-in that commits the project directory
 * `app/` only, as the git service's staging set of the project does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitCommitResult } from '../../shared/git.js';
import { STEP_START, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { loopLockHolder, resetLoopLocksForTests } from './run-state.js';
import { admitWorkflowStart, type WorkflowStartProject } from './start.js';
import { TEST_WORKFLOW_RELEASE, TEST_WORKFLOW_RELEASE_SHA, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const PROJECT_DIR = 'app';
const RUNS_DIR = '.claude4spec/workflow-runs';
/** M66 `1rjdg8u6`: the id of a new run is the input file's name without its extension. */
const RUN_ID = 'b';
const INPUT = { kind: 'brief', projectId: 'app', path: 'b.md' };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

/** `dirtyAtStart: 'refuse'` on purpose: the engine no longer reads it. */
const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: null, gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

let repo: string;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function head(): string {
  return gitIn('rev-parse', 'HEAD').trim();
}

function projectDir(): string {
  return path.join(repo, PROJECT_DIR);
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(projectDir(), RUNS_DIR) };
}

/**
 * The stand-in of the git service's `commitProject`: the project directory
 * `app/` only, the trailers last; `nothing-to-commit` without a change there.
 */
function commitProjectStandIn() {
  return vi.fn(async (opts: { subject: string; body?: string; trailers: Record<string, string> }): Promise<GitCommitResult> => {
    if (gitIn('status', '--porcelain', '--', PROJECT_DIR).trim() === '') return { status: 'nothing-to-commit' };
    gitIn('add', '-A', '--', PROJECT_DIR);
    const trailers = Object.entries(opts.trailers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n');
    gitIn('commit', '-q', '--no-verify', '-m', opts.subject, '-m', opts.body ?? '', '-m', trailers);
    return { status: 'committed', sha: head() };
  });
}

function project(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'app',
    projectDir: projectDir(),
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? repo : null),
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
    ...over,
  };
}

const deps = () => ({ registry: new Map([[DECL.workflow.name, DECL]]) });

beforeEach(() => {
  resetLoopLocksForTests();
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-start-commit-'));
  fs.mkdirSync(path.join(projectDir(), RUNS_DIR), { recursive: true });
  fs.mkdirSync(path.join(repo, 'other'), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(projectDir(), 'README.md'), '# app\n');
  fs.writeFileSync(path.join(repo, 'other', 'README.md'), '# other\n');
  gitIn('add', '-A');
  gitIn('commit', '-q', '-m', 'initial');
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('the start commit of a new run (M66 g7e2ozoz)', () => {
  it('[ac:ac-nowy-start-lokalny-commituje-niezacom] [ac:ac-pierwszym-commitem-nowego-przebiegu-w] commits the uncommitted files of the project, the input file included, as `C4s-Step: start` before anything else', async () => {
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    fs.writeFileSync(path.join(projectDir(), 'README.md'), '# app, edited\n');
    const before = head();
    const commitProject = commitProjectStandIn();
    const admitted = await admitWorkflowStart(project({ commitProject }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    expect(commitProject).toHaveBeenCalledTimes(1);
    expect(commitProject.mock.calls[0]![0].trailers).toEqual({ [TRAILER_WORKFLOW_RUN]: RUN_ID, [TRAILER_STEP]: STEP_START });
    expect(gitIn('rev-parse', 'HEAD~1').trim()).toBe(before);
    const files = gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
    expect(files).toEqual([`${PROJECT_DIR}/README.md`, `${PROJECT_DIR}/b.md`]);
    expect(admitted.startCommit).toBe(head());
    expect(gitIn('status', '--porcelain', '--', PROJECT_DIR).trim()).toBe('');
  });

  it('[ac:ac-basesha-w-pliku-nowego-przebiegu-jest] `baseSha` of the new run file is HEAD after the start commit', async () => {
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    const admitted = await admitWorkflowStart(project({ commitProject: commitProjectStandIn() }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    expect(admitted.file.baseSha).toBe(head());
    expect(admitted.file.baseSha).toBe(admitted.startCommit);
  });

  it('[ac:ac-commit-startu-nie-niesie-niezacommito] leaves a file of another project of the repository uncommitted', async () => {
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    fs.writeFileSync(path.join(repo, 'other', 'README.md'), '# other, edited\n');
    fs.writeFileSync(path.join(repo, 'other', 'new.md'), 'new\n');
    await admitWorkflowStart(project({ commitProject: commitProjectStandIn() }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    const files = gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
    expect(files.some((f) => f.startsWith('other/'))).toBe(false);
    expect(gitIn('status', '--porcelain', '--', 'other').trim()).not.toBe('');
  });

  it('[ac:ac-nowy-start-przebiegu-przy-niezacommit] never refuses for uncommitted changes — no `WORKFLOW_DIRTY_TREE`, also with a dirty tree outside the project', async () => {
    fs.writeFileSync(path.join(repo, 'other', 'new.md'), 'new\n');
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    await expect(
      admitWorkflowStart(project({ commitProject: commitProjectStandIn() }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps()),
    ).resolves.toMatchObject({ start: 'new' });
    expect(loopLockHolder(repo)).toBe(RUN_ID);
  });

  it('[ac:ac-nowy-start-w-projekcie-bez-niezacommi] a project with nothing uncommitted makes no start commit: `baseSha` is the HEAD it found', async () => {
    fs.writeFileSync(path.join(repo, 'other', 'new.md'), 'new\n');
    const before = head();
    const commitProject = commitProjectStandIn();
    const admitted = await admitWorkflowStart(project({ commitProject }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    expect(commitProject).toHaveBeenCalledTimes(1);
    expect(admitted.startCommit).toBeNull();
    expect(head()).toBe(before);
    expect(admitted.file.baseSha).toBe(before);
  });

  it('makes no base commit: no commit of the run carries `C4s-Step: base`', async () => {
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    await admitWorkflowStart(project({ commitProject: commitProjectStandIn() }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    expect(gitIn('log', '--format=%B')).not.toContain(`${TRAILER_STEP}: base`);
  });

  it('a failed start commit fails the start and releases the loop lock', async () => {
    const commitProject = vi.fn(async (): Promise<GitCommitResult> => ({ status: 'error', message: 'boom' }));
    await expect(
      admitWorkflowStart(project({ commitProject }), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps()),
    ).rejects.toThrow(/start commit failed: boom/);
    expect(loopLockHolder(repo)).toBeNull();
  });
});

describe('a resume makes no start commit (M66 g7e2ozoz)', () => {
  it('[ac:ac-wznowienie-przebiegu-nie-tworzy-commi] resuming an existing run does not call `commitProject`, also with uncommitted changes in the project', async () => {
    const file = newWorkflowRunFile({
      id: RUN_ID,
      workflowProject: DECL.workflow.name,
      source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
      input: { ...INPUT, kind: 'briefs' },
      createdBy: 'user',
      baseSha: head(),
      settings: {},
    });
    writeWorkflowRunFile(runsRootAbs(), file);
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'run file', '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: plan`);
    fs.writeFileSync(path.join(projectDir(), 'b.md'), '# brief\n');
    const before = head();
    const commitProject = commitProjectStandIn();
    const admitted = await admitWorkflowStart(project({ commitProject }), { kind: 'resume', id: RUN_ID }, deps());
    expect(commitProject).not.toHaveBeenCalled();
    expect(admitted.startCommit).toBeNull();
    expect(head()).toBe(before);
  });
});
