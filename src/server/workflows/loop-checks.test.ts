/**
 * 2.1.117 — M66 (Workflow Runs), `rj12047l` and `cokrnwf0`: the guarantees of
 * the checks of a step, one by one.
 *  - The checks run after the writing role, each through the project command
 *    executor (M68 `0gigzc06`), in the project directory.
 *  - A red check (any code but `0` and `127`, or past its time limit) stops
 *    the checks after it, gives the step a finding `from: check` — the
 *    command's `id`, its exit code (or „limit czasu”) and its cut output — and
 *    a round of the writing role.
 *  - A check with `127`, i.e. its program is missing, ends `waiting:
 *    unclear-state`, the step's status unchanged.
 *  - No commands of the `Checki` kind in the run's command set: the step goes
 *    straight to its assessments (here, with none, to its commit).
 *  - The result of every check goes to the step commit's body.
 *
 * The loop runs for real over a temporary code repository with real git and
 * an in-memory thread store; the role turn is a stub that changes a file and
 * submits `finished`, and the check runner is a stub — save for the case of
 * the cut output, which runs a real command through the executor.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { createWorkflowThread } from '../services/server-turn.js';
import { STEP_PLAN, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import type { CheckRunResult, RunCheckOptions } from './check-runner.js';
import { COMMAND_OUTPUT_LIMIT } from '../project-commands/executor.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };
const CHECKS_KEY = 'demo.checks';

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

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: CHECKS_KEY, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step s1', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [] },
  report: stepResultsReport,
  settingsFields: [],
};

const TYPECHECK: ImplementationCheck = { name: 'typecheck', run: 'npm run typecheck', timeoutSeconds: 60 };
const LINT: ImplementationCheck = { name: 'lint', run: 'npm run lint', timeoutSeconds: 60 };

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let results: PendingWorkflowResults;
let turns: number;
/** The checks the stub runner was asked to run, with the directory they ran in. */
let ran: Array<{ name: string; run: string; cwd: string }>;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'codebase-app',
    projectDir: codeRepo,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? codeRepo : null),
    readSetting: () => undefined,
  };
}

/** A result of the stub runner. */
function outcome(exitCode: number | null, output = '', over: Partial<CheckRunResult> = {}): Omit<CheckRunResult, 'name'> {
  return { exitCode, timedOut: false, output, truncated: false, durationMs: 1, ...over };
}

/**
 * The stub runner: every check answers with the next result of its own list
 * (the last one repeats); a check without a list passes.
 */
function stubRunner(byName: Record<string, Array<Omit<CheckRunResult, 'name'>>>) {
  const seen = new Map<string, number>();
  return async (check: ImplementationCheck, opts: RunCheckOptions): Promise<CheckRunResult> => {
    ran.push({ name: check.name, run: check.run, cwd: opts.cwd });
    const list = byName[check.name] ?? [outcome(0)];
    const i = seen.get(check.name) ?? 0;
    seen.set(check.name, i + 1);
    return { name: check.name, ...list[Math.min(i, list.length - 1)]! };
  };
}

/**
 * Real git; the writing role's turn changes a file of the scope and submits
 * `finished`; `runCheck` absent means the real executor.
 */
function deps(runCheck?: WorkflowLoopDeps['runCheck']): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
    },
    runTurn: async () => {
      turns++;
      fs.writeFileSync(path.join(codeRepo, 'src.ts'), `export const turn = ${turns};\n`);
      const threadId = `sub-${turns}`;
      results.submit(threadId, { role: 'builder', result: { status: 'finished' }, status: 'finished' });
      return { threadId, outcome: { status: 'completed' } };
    },
    ...(runCheck ? { runCheck } : {}),
  };
}

/** A planned run, its plan committed: one step `s1`, `pending`, with the checks of `checks`. */
function plannedRun(checks: ImplementationCheck[], maxRounds: number): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { 'demo.maxRounds': maxRounds, [CHECKS_KEY]: checks },
  });
  file.steps = [{ id: 's1', fields: {}, status: 'pending', round: 0, baseSha: null, result: null, findings: [] }];
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
}

function runFile() {
  return readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
}

function stepS1() {
  return runFile().steps[0] as { status: string; round: number; findings: Array<{ from: string; text: string }> };
}

/** The finding `from: check` of `s1` — exactly one. */
function checkFinding(): string {
  const findings = stepS1().findings.filter((f) => f.from === 'check');
  expect(findings).toHaveLength(1);
  return findings[0]!.text;
}

/** The body of the commit of step `s1`, found by its trailer. */
function stepCommitBody(): string {
  const sha = gitIn('log', '--format=%H', `--grep=${TRAILER_STEP}: s1`).trim().split('\n')[0]!;
  expect(sha).not.toBe('');
  return gitIn('log', '-1', '--format=%B', sha);
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-checks-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  results = new PendingWorkflowResults();
  turns = 0;
  ran = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the finding of a red check (M66 rj12047l)', () => {
  it('[ac:ac-uwaga-from-check-niesie-nazwe-checka] the finding `from: check` carries the `id` of the command whose check did not pass; the checks after it do not run', async () => {
    plannedRun([TYPECHECK, LINT], 1);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps(stubRunner({ typecheck: [outcome(2, 'src.ts(1,1): error TS1005')] })));
    // One round only: the red check's round would pass the limit.
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    const text = checkFinding();
    expect(text).toContain(`'${TYPECHECK.name}'`);
    expect(text).not.toContain(LINT.name);
    expect(ran.map((r) => r.name)).toEqual([TYPECHECK.name]);
  });

  it('[ac:ac-uwaga-from-check-niesie-kod-wyjscia] the finding `from: check` carries the exit code of the command whose check did not pass', async () => {
    plannedRun([TYPECHECK], 1);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps(stubRunner({ typecheck: [outcome(2, 'broken')] })));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    expect(checkFinding()).toContain('exit code 2');
  });

  it('[ac:ac-uwaga-from-check-niesie-kod-wyjscia] past the time limit the command has no exit code: the finding says „limit czasu” instead', async () => {
    plannedRun([TYPECHECK], 1);
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(stubRunner({ typecheck: [outcome(null, 'still going', { timedOut: true })] })),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    const text = checkFinding();
    expect(text).toContain('limit czasu');
    expect(text).not.toMatch(/exit code \d/);
  });

  it('[ac:ac-uwaga-from-check-niesie-uciete-wyjscie] the finding `from: check` carries the output of the command as the executor cut it — head and tail', async () => {
    const loud: ImplementationCheck = {
      name: 'loud',
      run: `node -e "process.stdout.write('HEAD-' + 'x'.repeat(${COMMAND_OUTPUT_LIMIT * 3}) + '-TAIL'); process.exit(3)"`,
      timeoutSeconds: 60,
    };
    plannedRun([loud], 1);
    // The real executor runs the command.
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    const text = checkFinding();
    expect(text).toContain('exit code 3');
    // The finding's head line, then the output (the command line itself is in the head).
    const output = text.slice(text.indexOf('\n\n') + 2);
    expect(output.startsWith('HEAD-')).toBe(true);
    expect(output.endsWith('-TAIL')).toBe(true);
    expect(output).toMatch(/characters cut/);
    // The output is cut to the executor's limit, not carried whole.
    expect(output.length).toBeLessThan(COMMAND_OUTPUT_LIMIT + 200);
  });
});

describe('the guarantees of the checks (M66 cokrnwf0)', () => {
  it('a red check sends the step back to its writing role for a round; the result of every check goes to the step commit\'s body', async () => {
    plannedRun([TYPECHECK, LINT], 3);
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(stubRunner({ typecheck: [outcome(2, 'error TS1005'), outcome(0)], lint: [outcome(0)] })),
    );
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    // Two turns of the writing role: the first pass and the round of the red check.
    expect(turns).toBe(2);
    // Round 1: the red typecheck, lint not run; round 2: both.
    expect(ran.map((r) => r.name)).toEqual([TYPECHECK.name, TYPECHECK.name, LINT.name]);
    // Every check runs in the project directory.
    expect(ran.every((r) => r.cwd === codeRepo)).toBe(true);
    const s1 = stepS1();
    expect(s1.status).toBe('committed');
    expect(s1.round).toBe(2);
    expect(checkFinding()).toContain('exit code 2');
    const body = stepCommitBody();
    expect(body).toContain('Checks:');
    expect(body).toContain(`Check ${TYPECHECK.name} (round 1): failed, exit code 2`);
    expect(body).toContain(`Check ${TYPECHECK.name} (round 2): passed`);
    expect(body).toContain(`Check ${LINT.name} (round 2): passed`);
  });

  it('a check with `127`, its program missing, ends `waiting: unclear-state` with the step\'s status unchanged and no finding', async () => {
    plannedRun([TYPECHECK, LINT], 3);
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(stubRunner({ typecheck: [outcome(127, 'sh: npm: command not found')] })),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.waiting?.at).toEqual({ step: 's1' });
    expect(file.waiting?.question).toContain('127');
    expect(file.waiting?.question).toContain('program is missing');
    const s1 = stepS1();
    expect(s1.status).toBe('writing');
    expect(s1.round).toBe(1);
    expect(s1.findings).toEqual([]);
    expect(ran.map((r) => r.name)).toEqual([TYPECHECK.name]);
    expect(turns).toBe(1);
  });

  it('no commands of the `Checki` kind in the run\'s command set: no check runs and the step goes straight on (no assessments — its commit)', async () => {
    plannedRun([], 3);
    const runner = stubRunner({});
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps(runner));
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(ran).toEqual([]);
    expect(turns).toBe(1);
    const s1 = stepS1();
    expect(s1.status).toBe('committed');
    expect(s1.round).toBe(1);
    expect(stepCommitBody()).not.toContain('Checks:');
  });
});
