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
import {
  commitScopePaths,
  exceptKindsPaths,
  filesChangedSince,
  filesToCommitSince,
  postureAfterRole,
  scopeSnapshot,
  stepPrecondition,
  takeTreeSnapshot,
  withoutExceptKinds,
} from './posture.js';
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

function ctx(extraRoots: { id: string; kind: string; dir: string }[] = []): WorkflowStartContext {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const all = [runsRoot, ...extraRoots];
  return {
    projectId: 'app',
    projectDir: repo,
    roots: {
      byKind: (kind: string) => all.filter((r) => r.kind === kind),
      list: () => all,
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

describe('the commit scope of a run without a declaration (M66 g7e2ozoz)', () => {
  it('is the whole tree, the run file and the records directory left out', () => {
    const expected = { paths: ['.'], runFile: RUN_FILE, excluded: ['records'] };
    expect(commitScopePaths(null, ctx(), RUN_ID)).toEqual(expected);
    expect(commitScopePaths(undefined, ctx(), RUN_ID)).toEqual(expected);
  });

  it('reads the whole tree as the files changed: the run file and records out, another project in', async () => {
    const scope = commitScopePaths(null, ctx(), RUN_ID);
    const taken = await takeTreeSnapshot(scope, repo);
    if (!taken.ok) throw new Error(taken.message);
    fs.mkdirSync(path.join(repo, 'other'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'other', 'spec.md'), 'patch\n');
    fs.mkdirSync(path.join(repo, 'records'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'records', 'r.json'), '{}\n');
    fs.appendFileSync(path.join(repo, RUN_FILE), '\n');
    await expect(filesChangedSince(taken.snapshot, scope, repo)).resolves.toEqual({ ok: true, paths: ['other/spec.md'] });
  });
});

describe('the roots of `exceptKinds` (M66 g7e2ozoz)', () => {
  const RELEASES = { id: 'releases', kind: 'releases', dir: '.claude4spec/releases' };
  const PAGES = { id: 'pages', kind: 'pages', dir: 'pages' };

  it('names the directories of the roots of the excepted kinds, from the registry by kind', () => {
    const c = ctx([RELEASES, PAGES]);
    expect(exceptKindsPaths(c, ['releases'])).toEqual(['.claude4spec/releases']);
    expect(exceptKindsPaths(c, [])).toEqual([]);
    expect(exceptKindsPaths(c, ['no-such-kind'])).toEqual([]);
    expect(withoutExceptKinds(['pages/a.md', '.claude4spec/releases/1.json', '.claude4spec/releases-x/b.md'], c, ['releases'])).toEqual([
      'pages/a.md',
      '.claude4spec/releases-x/b.md',
    ]);
  });

  it('[ac:ac-commit-kroku-niesie-plik-zmieniony-w] the files to commit carry a file of another project and leave the excepted roots in the tree', async () => {
    const c = ctx([RELEASES, PAGES]);
    const scope = commitScopePaths(null, c, RUN_ID);
    const taken = await takeTreeSnapshot(scope, repo);
    if (!taken.ok) throw new Error(taken.message);
    fs.mkdirSync(path.join(repo, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'pages', 'a.md'), 'page\n');
    fs.mkdirSync(path.join(repo, '.claude4spec', 'releases'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude4spec', 'releases', '1.json'), '{}\n');
    fs.mkdirSync(path.join(repo, 'other-project'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'other-project', 'patch.md'), 'patch\n');
    await expect(filesToCommitSince(taken.snapshot, scope, c, ['releases'])).resolves.toEqual({
      ok: true,
      paths: ['other-project/patch.md', 'pages/a.md'],
    });
    await expect(filesToCommitSince(taken.snapshot, scope, c)).resolves.toEqual({
      ok: true,
      paths: ['.claude4spec/releases/1.json', 'other-project/patch.md', 'pages/a.md'],
    });
    // What is excepted stays in the tree.
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'releases', '1.json'))).toBe(true);
  });

  it('a file left untouched since the snapshot is not among the files to commit', async () => {
    fs.writeFileSync(path.join(repo, 'README.md'), '# changed before\n');
    const c = ctx();
    const scope = commitScopePaths(null, c, RUN_ID);
    const taken = await takeTreeSnapshot(scope, repo);
    if (!taken.ok) throw new Error(taken.message);
    await expect(filesToCommitSince(taken.snapshot, scope, c, [])).resolves.toEqual({ ok: true, paths: [] });
  });
});

describe('the precondition of a step (M66 surkms5e)', () => {
  it('holds on a dirty tree: cleanliness is the precondition of no step', async () => {
    fs.writeFileSync(path.join(repo, 'README.md'), '# dirty\n');
    fs.writeFileSync(path.join(repo, 'untracked.md'), 'new\n');
    await expect(stepPrecondition(DECL, ctx(), runFile())).resolves.toEqual({ ok: true });
  });
});
