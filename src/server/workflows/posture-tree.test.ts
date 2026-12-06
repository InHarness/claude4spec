/**
 * 2.1.121 — M66 (Workflow Runs), `surkms5e`, `vhzwphy5`, `g7e2ozoz`: the
 * base posture over the whole tree and the files changed in a turn.
 *
 *  - after the planning role or a step's assessing role, a change of a file
 *    anywhere in the tree (ignored files and the Remote Run records directory
 *    aside) is `unclear-state`;
 *  - after the whole assessment it is no discrepancy: it belongs to its turn;
 *  - the files changed in a turn are the tree's difference against the
 *    snapshot taken before it, in any project of the repository;
 *  - the cleanliness of the tree is the precondition of no step.
 *
 * Real git over a temporary repository.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowDeclaration, WorkflowStartContext } from './declaration.js';
import { commitScopePaths, filesChangedSince, postureAfterRole, scopeSnapshot, stepPrecondition, takeTreeSnapshot } from './posture.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;

const DECL = {
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
} as unknown as Pick<WorkflowDeclaration, 'commitScope' | 'posture'>;

let repo: string;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function ctx(): WorkflowStartContext {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  return {
    projectId: 'app',
    projectDir: repo,
    roots: {
      byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
      list: () => [runsRoot],
    } as unknown as WorkflowStartContext['roots'],
    repoRoot: repo,
    input: { kind: 'brief', projectId: 'app', path: 'b.md' },
    remoteRunRecordsDir: path.join(repo, 'records'),
  } as unknown as WorkflowStartContext;
}

function runFile() {
  return newWorkflowRunFile({ id: RUN_ID, workflow: 'code-flow', input: ctx().input, createdBy: 'user', baseSha: gitIn('rev-parse', 'HEAD').trim(), settings: {} });
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-posture-tree-'));
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(repo, RUNS_DIR), { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), '# code\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n');
  gitIn('add', '-A');
  gitIn('commit', '-q', '-m', 'initial');
  writeWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(repo, RUNS_DIR) }, runFile());
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('the posture after a role over the whole tree (M66 surkms5e)', () => {
  it('[ac:ac-zmiana-w-zakresie-commitu-po-roli-nie] a file changed in another project after the planning role or a step assessing role is `unclear-state`', async () => {
    const scope = commitScopePaths(DECL, ctx(), RUN_ID);
    for (const kind of ['planning', 'assessing'] as const) {
      const before = await scopeSnapshot(scope, repo);
      fs.mkdirSync(path.join(repo, 'other'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'other', `${kind}.md`), 'changed\n');
      const verdict = await postureAfterRole(DECL, ctx(), runFile(), kind, before);
      expect(verdict).toMatchObject({ ok: false, reason: 'unclear-state' });
    }
  });

  it('[ac:ac-plik-zmieniony-w-turze-roli-oceniajac] a file changed in the whole assessment\'s turn is no discrepancy', async () => {
    const scope = commitScopePaths(DECL, ctx(), RUN_ID);
    const before = await scopeSnapshot(scope, repo);
    fs.writeFileSync(path.join(repo, 'README.md'), '# code, assessed\n');
    await expect(postureAfterRole(DECL, ctx(), runFile(), 'assessing', before, undefined, { wholeAssessment: true })).resolves.toEqual({ ok: true });
  });

  it('a change of an ignored file, of the records directory or of the run file is no change', async () => {
    const scope = commitScopePaths(DECL, ctx(), RUN_ID);
    const before = await scopeSnapshot(scope, repo);
    fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'dist', 'out.js'), 'built\n');
    fs.mkdirSync(path.join(repo, 'records', 'run-1'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'records', 'run-1', 'record.json'), '{}\n');
    const file = runFile();
    file.reviewRound = 1;
    writeWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(repo, RUNS_DIR) }, file);
    await expect(postureAfterRole(DECL, ctx(), file, 'planning', before)).resolves.toEqual({ ok: true });
  });
});

describe('the files changed in a turn (M66 g7e2ozoz, vhzwphy5)', () => {
  it('[ac:ac-plik-zmieniony-przed-startem-przebieg] are the tree\'s difference against the snapshot, in any project of the repository', async () => {
    fs.mkdirSync(path.join(repo, 'other'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'other', 'before.md'), 'before\n');
    fs.writeFileSync(path.join(repo, 'README.md'), '# before\n');
    const scope = { runFile: RUN_FILE, excluded: ['records'] };
    const taken = await takeTreeSnapshot(scope, repo);
    if (!taken.ok) throw new Error(taken.message);
    expect(Object.keys(taken.snapshot).sort()).toEqual(['README.md', 'other/before.md']);
    // The turn: README back to HEAD, a new file of another project, a record, an ignored file.
    gitIn('checkout', '--', 'README.md');
    fs.writeFileSync(path.join(repo, 'other', 'during.md'), 'during\n');
    fs.mkdirSync(path.join(repo, 'records'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'records', 'r.json'), '{}\n');
    fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'dist', 'out.js'), 'built\n');
    const changed = await filesChangedSince(taken.snapshot, scope, repo);
    expect(changed).toEqual({ ok: true, paths: ['README.md', 'other/during.md'] });
  });
});

describe('the precondition of a step (M66 surkms5e)', () => {
  it('holds on a dirty tree: cleanliness is the precondition of no step', async () => {
    fs.writeFileSync(path.join(repo, 'README.md'), '# dirty\n');
    fs.writeFileSync(path.join(repo, 'untracked.md'), 'new\n');
    await expect(stepPrecondition(DECL, ctx(), runFile())).resolves.toEqual({ ok: true });
  });
});
