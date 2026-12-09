/**
 * 2.1.129 — M66 (Workflow Runs), `surkms5e`, `vhzwphy5`, `1pt9rpzs`: the
 * snapshot before a `context-agent` instance lives in the working layer of the
 * run file (`instanceSnapshot`), not in the process. A resume on the same
 * machine after a restart of the server — a fresh process, nothing in its
 * memory, the run file read back from the tree — compares the tree with the
 * snapshot of the interrupted instance: a change an earlier agent of the same
 * iteration left uncommitted is no change of that instance, so it gives no
 * `unclear-state`; a change made after the instance's snapshot does.
 *
 * Real git over a temporary repository.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { interruptedInstanceSnapshot } from './loop.js';
import { filesChangedSince, takeTreeSnapshot } from './posture.js';
import { durableLayer, newWorkflowRunFile, readWorkflowRunFile, restartCursorIteration, writeWorkflowRunFile } from './run-file.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const SCOPE = { runFile: RUN_FILE, excluded: [] as string[] };

let repo: string;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function runsRoot() {
  return { rootId: 'workflow-runs', dir: path.join(repo, RUNS_DIR) };
}

async function snapshot(): Promise<Record<string, string>> {
  const taken = await takeTreeSnapshot(SCOPE, repo);
  if (!taken.ok) throw new Error(taken.message);
  return taken.snapshot;
}

/**
 * A run interrupted in `second`, the second `context-agent` of the top-level
 * graph: `first` finished and changed `a.ts` without a commit (no plan mode),
 * then the loop took the snapshot before `second` and wrote it into the file.
 */
async function interruptedInSecond(): Promise<void> {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflowProject: 'wf',
    source: { release: '1.0.0', releaseSha: 'abc' },
    input: { kind: 'briefs', projectId: 'p', path: 'b.md' },
    createdBy: 'me',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: {},
  });
  // The snapshot of the run's last commit: a clean tree.
  file.treeSnapshot = await snapshot();
  file.nodes.first = { status: 'done', result: { status: 'finished' } };
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
  // The loop before `second`'s sub-thread (oneThread).
  file.cursor = 'second';
  file.nodes.second = { status: 'running', attempt: 1 };
  file.instanceSnapshot = { at: 'second', files: await snapshot() };
  writeWorkflowRunFile(runsRoot(), file);
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-resume-snapshot-'));
  fs.mkdirSync(path.join(repo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('resume on the same machine after a restart of the server (M66 surkms5e, vhzwphy5)', () => {
  it('the snapshot before the instance is read from the run file: an earlier agent\'s uncommitted change gives no `unclear-state`', async () => {
    await interruptedInSecond();
    // A fresh process: nothing but the run file in the tree.
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.instanceSnapshot?.at).toBe('second');
    const changed = await filesChangedSince(interruptedInstanceSnapshot(file, 'second'), SCOPE, repo);
    expect(changed).toEqual({ ok: true, paths: [] });
    // The snapshot of the last commit would have counted `first`'s change as the interrupted instance's.
    const sinceCommit = await filesChangedSince(file.treeSnapshot ?? {}, SCOPE, repo);
    expect(sinceCommit).toEqual({ ok: true, paths: ['a.ts'] });
  });

  it('a change made after the instance\'s snapshot is named, and only it', async () => {
    await interruptedInSecond();
    fs.writeFileSync(path.join(repo, 'b.ts'), 'export const b = 1;\n');
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    const changed = await filesChangedSince(interruptedInstanceSnapshot(file, 'second'), SCOPE, repo);
    expect(changed).toEqual({ ok: true, paths: ['b.ts'] });
  });

  it('without a snapshot of the cursor\'s instance the snapshot of the run\'s last commit is used', async () => {
    await interruptedInSecond();
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(interruptedInstanceSnapshot(file, 'third')).toEqual(file.treeSnapshot);
    file.instanceSnapshot = null;
    expect(interruptedInstanceSnapshot(file, 'second')).toEqual(file.treeSnapshot);
  });

  it('the instance snapshot is working layer only: the durable layer and a restarted iteration drop it', async () => {
    await interruptedInSecond();
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    const durable = durableLayer(file);
    expect(durable).not.toHaveProperty('instanceSnapshot');
    expect(durable).not.toHaveProperty('treeSnapshot');
    expect(restartCursorIteration(file)).not.toHaveProperty('instanceSnapshot');
  });
});
