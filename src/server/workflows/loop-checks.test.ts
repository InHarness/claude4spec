/**
 * 2.1.129 — M66 (Workflow Runs), `rj12047l`: the `checks` node of the graph
 * walk, through the public entry of the loop (`startWorkflowRun`).
 *  - The checks of a node are the commands of its `kind` from the run's
 *    command set (`settings.commands`, frozen at start), in registry order,
 *    each through the check runner in the project directory.
 *  - All `0`, or no command of the kind — the port `pass`.
 *  - The first code other than `0` and `127`, or a time limit — the checks
 *    after it do not run, the node gets a finding `from: check` (the command's
 *    `id`, its exit code, its cut output; „limit czasu” past the limit) and
 *    leaves through `fail`; `fail` without an edge is `waiting: checks-failed`.
 *  - `127` — `waiting: unclear-state`, no finding.
 *  - The findings are read by the next nodes as `nodes.<id>.findings` and, in
 *    a `loop`, as `previous.nodes.<id>.findings`.
 *  - A check red already at the base HEAD shows in the run's first `checks` node.
 *  - 2.1.142 (M73 `kd2voqf2`): a stop during a check kills the check's
 *    process tree, the result of the interrupted check is dropped and the run
 *    reads `interrupted`.
 *
 * Real git over a temporary repository; the agent turn and (but for one case)
 * the check runner are stubs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import type { CheckRunResult, RunCheckOptions } from './check-runner.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { checkCommandsOf, startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { requestLoopRunStop, resetLoopLocksForTests, workflowRunState } from './run-state.js';
import { CHECK_OUTPUT_LIMIT, runCheck } from './check-runner.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'a'; // the input's file name (M66 1rjdg8u6)
const INPUT = { kind: 'plans', projectId: 'p', path: 'a.md' };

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
  workflow: { name: 'checks-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('executor', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties: {} } });

/** The commit every path through `checks` reaches before `end` (M66 j50xaclv); with no change it leaves through `empty`. */
const SAVE = { type: 'commit', subject: 'save' };

/** The checks of kind `check`, then the commit and the end; `fail` has no edge. */
const GATE = testWorkflowDescription(DECL, {
  entry: 'verify',
  nodes: { verify: { type: 'checks', kind: 'check' }, save: SAVE, done: { type: 'end', reason: 'green' } },
  edges: [
    { from: 'verify', port: 'pass', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

/** The checks of kind `setup`, then those of kind `check`, then the commit and the end. */
const SETUP_THEN_CHECK = testWorkflowDescription(DECL, {
  entry: 'prepare',
  nodes: { prepare: { type: 'checks', kind: 'setup' }, verify: { type: 'checks', kind: 'check' }, save: SAVE, done: { type: 'end', reason: 'green' } },
  edges: [
    { from: 'prepare', port: 'pass', to: 'verify' },
    { from: 'verify', port: 'pass', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

/** The checks first; `fail` goes to an agent that reads their findings. */
const CHECKS_THEN_FIX = testWorkflowDescription(DECL, {
  entry: 'verify',
  nodes: {
    verify: { type: 'checks', kind: 'check' },
    fix: agent('Fix these:\n{{nodes.verify.findings}}'),
    save: SAVE,
    done: { type: 'end', reason: 'fixed' },
  },
  edges: [
    { from: 'verify', port: 'pass', to: 'save' },
    { from: 'verify', port: 'fail', to: 'fix' },
    { from: 'fix', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

/** A loop: checks; `pass` breaks; `fail` goes to an agent reading this pass's and the previous pass's findings. */
const FIX_LOOP = testWorkflowDescription(DECL, {
  entry: 'rounds',
  nodes: {
    rounds: {
      type: 'loop',
      max: 3,
      body: {
        entry: 'verify',
        nodes: {
          verify: { type: 'checks', kind: 'check' },
          fix: agent('NOW:\n{{nodes.verify.findings}}\nBEFORE:\n{{previous.nodes.verify.findings}}\nEND'),
        },
        edges: [
          { from: 'verify', port: 'pass', to: '@break' },
          { from: 'verify', port: 'fail', to: 'fix' },
        ],
      },
    },
    save: SAVE,
    done: { type: 'end', reason: 'green' },
  },
  edges: [
    { from: 'rounds', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

const LINT = { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 60 };
const DEPS = { id: 'deps', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 };
const FMT = { id: 'fmt', kind: 'other', run: 'npm run fmt', timeoutSeconds: 60 };
const TYPES = { id: 'types', kind: 'check', run: 'npm run typecheck', timeoutSeconds: 120 };

let dir: string;
let turns: OpenThreadAndRunTurnInput[];
/** The checks the stub runner was asked to run, with the directory they ran in. */
let ran: Array<{ name: string; run: string; cwd: string }>;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function runsRoot() {
  return { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) };
}

function project(description: Record<string, unknown>, commands: unknown[]): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [root] : []),
    list: () => [root],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    readCommands: () => commands,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

/** A result of the stub runner. */
function outcome(exitCode: number | null, output = '', over: Partial<CheckRunResult> = {}): Omit<CheckRunResult, 'name'> {
  return { exitCode, timedOut: false, output, truncated: false, durationMs: 1, ...over };
}

/** The stub runner: every check answers with the next result of its own list (the last one repeats); a check without a list passes. */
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

/** The deps: an agent turn submits `finished` for its pinned instance; `runCheck` absent means the real executor. */
function deps(runCheck?: WorkflowLoopDeps['runCheck'], extra: Partial<WorkflowLoopDeps> = {}): WorkflowLoopDeps {
  const results = new PendingWorkflowResults();
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    runTurn: async (input) => {
      turns.push(input);
      const pin = (input.thread as unknown as { workflowStepPin: { node: string; path: string } }).workflowStepPin;
      const threadId = `sub-${turns.length}`;
      results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished' } });
      return { threadId, outcome: { status: 'completed' } };
    },
    ...(runCheck ? { runCheck } : {}),
    ...extra,
  };
}

/** The real check runner, noting every check it was asked to run. */
const recordingRunner: NonNullable<WorkflowLoopDeps['runCheck']> = async (check, opts) => {
  ran.push({ name: check.name, run: check.run, cwd: opts.cwd });
  return runCheck(check, opts);
};

/** The checks of kind `other`, then the commit and the end; `fail` has no edge. */
const OTHER_GATE = testWorkflowDescription(DECL, {
  entry: 'verify',
  nodes: { verify: { type: 'checks', kind: 'other' }, save: SAVE, done: { type: 'end', reason: 'green' } },
  edges: [
    { from: 'verify', port: 'pass', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

const start = (description: Record<string, unknown>, commands: unknown[], d: WorkflowLoopDeps) =>
  startWorkflowRun(project(description, commands), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, d);

function runFile() {
  return readWorkflowRunFile(runsRoot(), RUN_ID)!;
}

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-checks-'));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
  turns = [];
  ran = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the checks of a node are the commands of its kind (M66 rj12047l)', () => {
  it('[ac:ac-bramka-nie-uruchamia-komend-rodzaju-i] [ac:ac-silnik-uruchamia-jako-check-komende-z] [ac:ac-krok-ktorego-wszystkie-checki-koncza] a `checks` node runs only the commands of its `kind`, in registry order, in the project directory; all `0` — `pass`', async () => {
    const started = await start(SETUP_THEN_CHECK, [LINT, DEPS, FMT, TYPES], deps(stubRunner({})));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(ran.map((r) => r.name)).toEqual(['deps', 'lint', 'types']);
    expect(ran.map((r) => r.run)).toEqual([DEPS.run, LINT.run, TYPES.run]);
    expect(ran.every((r) => r.cwd === dir)).toBe(true);
    const file = runFile();
    expect(file.nodes.prepare).toEqual({ status: 'done', findings: [] });
    expect(file.nodes.verify).toEqual({ status: 'done', findings: [] });
    expect(file.endReason).toBe('green');
  });

  it('[ac:ac-bramka-nie-uruchamia-komend-rodzaju-i] [ac:ac-krok-bez-checkow-przechodzi-po-roli-p] no command of the kind in the run\'s command set — no check runs and the node leaves through `pass`', async () => {
    const started = await start(GATE, [DEPS, FMT], deps(stubRunner({})));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(ran).toEqual([]);
    expect(runFile().nodes.verify).toEqual({ status: 'done', findings: [] });
  });

  it('the checks come from the set the run froze, not from the registry later', () => {
    const settings = { commands: [LINT, DEPS, TYPES] };
    expect(checkCommandsOf(settings, 'check')).toEqual([
      { name: 'lint', run: LINT.run, timeoutSeconds: 60 },
      { name: 'types', run: TYPES.run, timeoutSeconds: 120 },
    ]);
    expect(checkCommandsOf(settings, 'other')).toEqual([]);
    expect(checkCommandsOf({}, 'check')).toEqual([]);
  });
});

describe('a red check (M66 rj12047l)', () => {
  it('[ac:ac-check-z-kodem-innym-niz-0-i-127-daje] [ac:ac-po-pierwszym-czerwonym-checku-kolejne] [ac:ac-uwaga-from-check-niesie-nazwe-checka] [ac:ac-uwaga-from-check-niesie-kod-wyjscia] a code other than `0` and `127` stops the checks after it and leaves through `fail` with a finding `from: check`; without an edge — `waiting: checks-failed`', async () => {
    const started = await start(GATE, [LINT, TYPES], deps(stubRunner({ lint: [outcome(2, 'src/a.ts: 3 problems')] })));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'checks-failed' });
    expect(ran.map((r) => r.name)).toEqual(['lint']);
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'verify', reason: 'checks-failed' });
    const findings = file.nodes.verify!.findings!;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ from: 'check', id: 'lint', exit: 2 });
    expect(findings[0]!.text).toContain('exit code 2');
    expect(findings[0]!.text).toContain('src/a.ts: 3 problems');
    expect(file.waiting!.question).toContain('src/a.ts: 3 problems');
  });

  it('[ac:ac-check-z-przekroczonym-limitem-czasu-d] past the time limit: a finding with „limit czasu” and no exit code, the checks after it do not run, and `fail`', async () => {
    const started = await start(GATE, [LINT, TYPES], deps(stubRunner({ lint: [outcome(null, 'still going', { timedOut: true })] })));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'checks-failed' });
    expect(ran.map((r) => r.name)).toEqual(['lint']);
    const finding = runFile().nodes.verify!.findings![0]!;
    expect(finding).toMatchObject({ from: 'check', id: 'lint' });
    expect(finding).not.toHaveProperty('exit');
    expect(finding.text).toContain('limit czasu');
    expect(finding.text).not.toMatch(/exit code \d/);
  });

  it('[ac:ac-check-z-kodem-innym-niz-0-i-127-daje] [ac:ac-uwaga-from-check-niesie-kod-wyjscia] the real executor: the finding carries the command\'s exit code and output', async () => {
    const loud = { id: 'loud', kind: 'check', run: `node -e "process.stdout.write('boom'); process.exit(3)"`, timeoutSeconds: 60 };
    const started = await start(GATE, [loud], deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'checks-failed' });
    const finding = runFile().nodes.verify!.findings![0]!;
    expect(finding).toMatchObject({ from: 'check', id: 'loud', exit: 3 });
    expect(finding.text).toContain('boom');
  });

  it('[ac:ac-uwaga-from-check-niesie-uciete-wyjscie] the real executor: the finding carries the command\'s output cut to the executor\'s limit', async () => {
    const long = 'x'.repeat(CHECK_OUTPUT_LIMIT * 3);
    const loud = { id: 'loud', kind: 'check', run: `node -e "process.stdout.write('${'y'.repeat(10)}' + 'x'.repeat(${CHECK_OUTPUT_LIMIT * 3})); process.exit(4)"`, timeoutSeconds: 60 };
    const started = await start(GATE, [loud], deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'checks-failed' });
    const finding = runFile().nodes.verify!.findings![0]!;
    expect(finding).toMatchObject({ from: 'check', id: 'loud', exit: 4 });
    expect(finding.text).toContain('xxxx');
    expect(finding.text).not.toContain(long);
    expect(finding.text.length).toBeLessThan(CHECK_OUTPUT_LIMIT + 1_000);
  });

  it('[ac:ac-check-z-kodem-127-daje-waiting-unclea] a check with `127`, its program missing, is `waiting: unclear-state` with no finding; the checks after it do not run', async () => {
    const started = await start(GATE, [LINT, TYPES], deps(stubRunner({ lint: [outcome(127, 'sh: npm: command not found')] })));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(ran.map((r) => r.name)).toEqual(['lint']);
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'verify', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('127');
    expect(file.nodes.verify?.findings).toBeUndefined();
  });
});

describe('a command with params in a `checks` node (M73 kd2voqf2, M68 3jem3087, 0gigzc06)', () => {
  const posix = process.platform !== 'win32';
  const node = JSON.stringify(process.execPath);
  /** Writes `<name>.ran` when it runs; exits `5` when it got any argument. */
  const marking = (name: string) => `${node} -e "require('node:fs').writeFileSync('${name}.ran', JSON.stringify(process.argv.slice(1))); process.exit(process.argv.length > 1 ? 5 : 0)"`;
  const optional = { name: 'marker', description: 'An optional narrowing.', required: false };
  const required = { name: 'file', description: 'A file to check.', required: true };

  it('[ac:ac-komenda-checka-z-parametrami-na-platf] a check command with params on a platform without `sh` gives `waiting: unclear-state`; the later checks do not run, no `fail`, no finding', async () => {
    const scoped = { id: 'scoped', kind: 'check', run: `${marking('scoped')} {{marker}}`, timeoutSeconds: 60, params: [optional] };
    const plain = { id: 'plain', kind: 'check', run: marking('plain'), timeoutSeconds: 60 };
    const started = await start(GATE, [scoped, plain], deps(recordingRunner, { shAvailable: () => false }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(ran.map((r) => r.name)).toEqual(['scoped']);
    expect(fs.existsSync(path.join(dir, 'scoped.ran'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'plain.ran'))).toBe(false);
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'verify', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('scoped');
    expect(file.waiting!.question).toContain('COMMAND_SHELL_UNAVAILABLE');
    expect(file.nodes.verify?.findings).toBeUndefined();
  });

  it.runIf(posix)('[ac:ac-komenda-checka-z-parametrem-wymaganym] a command of the node\'s `kind` (`other`) with a required param without `default` gives `waiting: unclear-state`; the later commands do not run', async () => {
    const one = { id: 'one', kind: 'other', run: `${marking('one')} {{file}}`, timeoutSeconds: 60, params: [required] };
    const two = { id: 'two', kind: 'other', run: marking('two'), timeoutSeconds: 60 };
    const started = await start(OTHER_GATE, [one, two], deps(recordingRunner));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(ran.map((r) => r.name)).toEqual(['one']);
    expect(fs.existsSync(path.join(dir, 'one.ran'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'two.ran'))).toBe(false);
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'verify', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('one');
    expect(file.waiting!.question).toContain('INVALID_ARGUMENT');
    expect(file.nodes.verify?.findings).toBeUndefined();
  });

  it.runIf(posix)('[ac:ac-wezel-checks-uruchamia-komende-z-opcj] a command with an optional param and no value runs, with the word omitted', async () => {
    // Exits `5` — a red check — when it got any argument; leaves nothing in the tree.
    const base = `${node} -e "process.exit(process.argv.length > 1 ? 5 : 0)"`;
    const scoped = { id: 'scoped', kind: 'check', run: `${base} {{marker}}`, timeoutSeconds: 60, params: [optional] };
    const results: CheckRunResult[] = [];
    const noting: NonNullable<WorkflowLoopDeps['runCheck']> = async (check, opts) => {
      const result = await recordingRunner(check, opts);
      results.push(result);
      return result;
    };
    const started = await start(GATE, [scoped], deps(noting));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(ran.map((r) => r.name)).toEqual(['scoped']);
    // The command ran with no argument: the marker's word was omitted.
    expect(results[0]).toMatchObject({ exitCode: 0, timedOut: false });
    expect(results[0]!.refused).toBeUndefined();
    expect(results[0]!.run!.trim()).toBe(base);
    expect(runFile().nodes.verify).toEqual({ status: 'done', findings: [] });
  });

  it('the checks carry the params of the frozen entry', () => {
    const scoped = { id: 'scoped', kind: 'check', run: 'npm test {{marker}}', timeoutSeconds: 60, params: [optional] };
    expect(checkCommandsOf({ commands: [scoped, LINT] }, 'check')).toEqual([
      { name: 'scoped', run: scoped.run, timeoutSeconds: 60, params: [optional] },
      { name: 'lint', run: LINT.run, timeoutSeconds: 60 },
    ]);
  });
});

describe('the findings are read by the next nodes (M66 rj12047l)', () => {
  it('[ac:ac-check-czerwony-juz-na-head-bazy-daje] [ac:ac-przebieg-startuje-na-head-bazy-na-kto] a check red already at the base HEAD gives the finding in the run\'s first `checks` node; the next node reads it as `nodes.<id>.findings`', async () => {
    const started = await start(CHECKS_THEN_FIX, [LINT], deps(stubRunner({ lint: [outcome(1, 'red at base')] })));
    // The red check at the base HEAD refused no start: the run started and went on.
    expect(started.threadId).toBeTruthy();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    // The checks ran before any agent turn: the red comes from the base HEAD.
    expect(ran.map((r) => r.name)).toEqual(['lint']);
    expect(turns).toHaveLength(1);
    const file = runFile();
    expect(file.nodes.verify).toMatchObject({ status: 'done', findings: [{ from: 'check', id: 'lint', exit: 1 }] });
    expect(turns[0]!.prompt).toContain('"from": "check"');
    expect(turns[0]!.prompt).toContain('"id": "lint"');
    expect(turns[0]!.prompt).toContain('red at base');
    expect(file.endReason).toBe('fixed');
  });

  it('in a `loop`, the next pass reads the previous pass\'s findings as `previous.nodes.<id>.findings`', async () => {
    const started = await start(FIX_LOOP, [LINT], deps(stubRunner({ lint: [outcome(1, 'first red'), outcome(1, 'second red'), outcome(0)] })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(ran.map((r) => r.name)).toEqual(['lint', 'lint', 'lint']);
    expect(turns).toHaveLength(2);
    const before = (prompt: string) => prompt.slice(prompt.indexOf('BEFORE:'), prompt.indexOf('END'));
    const now = (prompt: string) => prompt.slice(prompt.indexOf('NOW:'), prompt.indexOf('BEFORE:'));
    expect(now(turns[0]!.prompt)).toContain('first red');
    expect(before(turns[0]!.prompt)).not.toContain('red');
    expect(now(turns[1]!.prompt)).toContain('second red');
    expect(before(turns[1]!.prompt)).toContain('first red');
    expect(runFile().nodes['rounds[2]/verify']).toEqual({ status: 'done', findings: [] });
  });
});

describe('a stop during a check (M73 kd2voqf2, M68 0gigzc06)', () => {
  it('[ac:ac-zatrzymanie-przebiegu-w-trakcie-check] [ac:ac-przebieg-zatrzymany-w-trakcie-checku] the stop kills the check\'s process tree, drops the interrupted check\'s result, runs no check after it, and the run reads `interrupted`', async () => {
    // The check's child process writes `late.txt` a second after it starts — unless the stop killed it with the shell.
    const slow = { id: 'slow', kind: 'check', run: '(sleep 1; echo late > late.txt) & wait', timeoutSeconds: 60 };
    let aborted = false;
    const stopping: WorkflowLoopDeps['runCheck'] = async (check, opts) => {
      ran.push({ name: check.name, run: check.run, cwd: opts.cwd });
      const result = runCheck(check, opts);
      // The person stops the run while the check runs.
      setTimeout(() => requestLoopRunStop(dir, RUN_ID), 200);
      const ended = await result;
      aborted = opts.signal?.aborted === true;
      return ended;
    };
    const started = await start(GATE, [slow, LINT], deps(stopping));
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(aborted).toBe(true);
    expect(ran.map((r) => r.name)).toEqual(['slow']);
    // The process tree is gone: the child never writes its file.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(fs.existsSync(path.join(dir, 'late.txt'))).toBe(false);
    // The checkpoint dropped the interrupted check's result: no finding, no port, no `waiting`.
    const file = runFile();
    expect(file.nodes.verify?.findings).toBeUndefined();
    expect(file.waiting).toBeNull();
    expect(file.cursor).toBe('verify');
    expect(workflowRunState(file, dir)).toBe('interrupted');
  });
});
