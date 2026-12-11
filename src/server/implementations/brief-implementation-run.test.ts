/**
 * 2.1.129 — M65 (Brief Implementation Template) run end to end through the
 * graph executor (M66), from an imported, released Workflow project:
 *
 *  - the template `brief-implementation` (code-snippet
 *    `opis-workflow-brief-implementation`) is imported
 *    (`import_workflow_template`) into a Workflow project, committed and
 *    released; the run reads the description from the release marker's tree,
 *    not the working tree;
 *  - `planner` → `waves` (forEach) → `units` (forEach) → `portions` (forEach:
 *    `builder`, `$isLast` of the last portion) → `fixes` (loop: `firstPass` →
 *    `checks`; `checks` `fail` → `@continue` → `fixer` in the next pass →
 *    `checks` → `verifier` → `covered` → `reviewOn` → `reviewer` → `approved`
 *    → `@break`) → `unitCommit` → `unitGateOn` → `waveGateOn` → `auditor` →
 *    `auditCommit` (`empty` → `complete`) → `finalize` → `closeCommit` →
 *    `done`;
 *  - a red check after the unit's portions starts the node `fixer`, not a
 *    `waiting` (AC `ac-czerwony-check-po-porcjach-unitu-prze`);
 *  - only `finalize` marks the brief: the flag `implemented` is in the
 *    commit `Brief <brief path> implemented` (AC
 *    `ac-flaga-implemented-postawiona-przez-au`), the auditor never marks it
 *    (AC `ac-audytor-przebiegu-brief-implementatio`); `closeCommit` has no
 *    `empty` edge, so a `finalize` that marked nothing waits `no-changes`;
 *  - `incomplete` ends the run at `incomplete` without `finalize`;
 *  - a rejected unit gate ends the run at `stopped-at-gate`;
 *  - `outputs` give the report's `decisions` and `conflicts`.
 *
 * Real git over temporary repositories; the agent turns are stubs that hand
 * their results through `submit_result`'s validation against the template's
 * result schemas; the check runner is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import { codeRootsFor, workflowDescriptionFileName, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { STEP_CLOSE, STEP_WAITING, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate } from '../workflow-templates/workflow-templates.js';
import type { CheckRunResult, RunCheckOptions } from '../workflows/check-runner.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { readWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowDescriptionSource } from '../workflows/workflow-candidates.js';
import BRIEF_IMPLEMENTATION_TEMPLATE_FILE from './brief-implementation.json' with { type: 'json' };

const WORKFLOW_PROJECT = 'brief-implementation';
const RELEASE = '1.0.0';
const CODEBASE_ID = 'codebase-app';
const RUNS_DIR = '.claude4spec/workflow-runs';
const BRIEFS_DIR = '.claude4spec/briefs';
const BRIEF_PATH = 'b1.md';
const BRIEF_FILE = `${BRIEFS_DIR}/${BRIEF_PATH}`;
const RUN_ID = 'b1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;

const BRIEF = `---
type: brief
title: B1
created_at: 2026-12-01T00:00:00.000Z
created_by: user
implemented: false
---
# B1

Make the endpoint.
`;

const IMPLEMENTED_BRIEF = BRIEF.replace('implemented: false', 'implemented: true');

/** The run's check: one command of kind `check` in the project's registry. */
const TYPECHECK = { id: 'typecheck', kind: 'check', run: 'npm run typecheck', timeoutSeconds: 60 };
const RED_OUTPUT = 'src/endpoint.ts(1,14): error TS2304: Cannot find name ‘Handler’.';

const UNIT = {
  id: 'u1',
  title: 'The endpoint',
  goal: 'the endpoint answers',
  dependsOn: [],
  read: [{ project: 'app-spec', release: '2.1.129', page: 'pages/m10.md', anchor: 'aaaaaaaa' }],
  portions: [
    { id: 'u1-p1', scope: 'the handler' },
    { id: 'u1-p2', scope: 'the route' },
  ],
};

/** The project's code repository (`dir`) and the Workflow project's own repository (`wfDir`). */
let dir: string;
let wfDir: string;
let markerSha: string;
let turns: OpenThreadAndRunTurnInput[];
let logs: string[];
let results: PendingWorkflowResults;
/** The checks the stub runner ran, in order. */
let ran: string[];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function initRepo(at: string): void {
  git(at, 'init', '-q');
  git(at, 'config', 'user.email', 't@example.com');
  git(at, 'config', 'user.name', 'Test');
  git(at, 'config', 'commit.gpgsign', 'false');
}

function write(at: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
  fs.writeFileSync(path.join(at, rel), text, 'utf8');
}

const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

const workflowRoot = () => codeRootsFor(new Set([WORKFLOW_CAPABILITY_NAME])).find((r) => r.kind === 'workflow')!;
const descriptionRel = () => path.posix.join(workflowRoot().dir, workflowDescriptionFileName());

/**
 * The Workflow project: the template imported, committed and released — the
 * release service stub reads the description from the marker's tree, as the
 * real one does (`readReleaseFile` at the root of kind `workflow`).
 */
async function releasedWorkflowProject(): Promise<void> {
  initRepo(wfDir);
  await importWorkflowTemplate(wfDir, workflowRoot(), WORKFLOW_PROJECT);
  git(wfDir, 'add', '-A');
  git(wfDir, 'commit', '-q', '-m', `Release ${RELEASE}`);
  markerSha = git(wfDir, 'rev-parse', 'HEAD').trim();
  // The working tree moves on after the release: a run must not read it.
  write(wfDir, descriptionRel(), '{ "$schema": "c4s-workflow/1" }\n');
}

function releaseService(): ReleaseService {
  const release = { name: RELEASE };
  return {
    listReleases: () => [release],
    releaseMarkerSha: async () => markerSha,
    releaseOfMarker: async (sha: string) => {
      if (!markerSha.startsWith(sha)) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${sha} is no marker`);
      return { release, sha: markerSha };
    },
    readReleaseFile: async (_release: unknown, rootId: string, fileName: string) => {
      expect(rootId).toBe(workflowRoot().id);
      return { kind: 'ok', content: git(wfDir, 'show', `${markerSha}:${path.posix.join(workflowRoot().dir, fileName)}`), truncated: false };
    },
  } as unknown as ReleaseService;
}

/** The Codebase project the run starts in: `kod` is its code repository, its registry has one check. */
function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const briefsRoot = { id: 'briefs', kind: 'briefs', dir: BRIEFS_DIR };
  const all = [runsRoot, briefsRoot];
  const roots = {
    byKind: (kind: string) => all.filter((r) => r.kind === kind),
    list: () => all,
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: CODEBASE_ID,
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? dir : null),
    readSetting: () => undefined,
    readCommands: () => [TYPECHECK],
    workflowSource: workflowDescriptionSource({
      currentProjectId: CODEBASE_ID,
      currentContext: { cwd: dir },
      workspaceProjects: () => [
        { id: CODEBASE_ID, projectType: 'codebase' },
        { id: WORKFLOW_PROJECT, projectType: 'workflow' },
      ],
      capabilitiesOfCopy: (copy) => ({ has: (name: string) => copy === 'workflow' && name === WORKFLOW_CAPABILITY_NAME }),
      nameOf: () => null,
      providerContext: async () => ({ cwd: wfDir, releaseService: releaseService() }),
    }),
  };
}

/** What a stub agent does in its turn: change files, and the result it submits (without `status`). */
type AgentScript = (pin: WorkflowStepPin, input: OpenThreadAndRunTurnInput) => Record<string, unknown>;

/** The stub check runner: the `n`-th run of the check gives `exits[n]` (the last one repeats). */
function stubRunner(exits: number[]) {
  return async (check: ImplementationCheck, _opts: RunCheckOptions): Promise<CheckRunResult> => {
    const exit = exits[Math.min(ran.length, exits.length - 1)]!;
    ran.push(check.name);
    return { name: check.name, exitCode: exit, timedOut: false, output: exit === 0 ? 'ok' : RED_OUTPUT, truncated: false, durationMs: 1 };
  };
}

function deps(scripts: Record<string, AgentScript>, exits: number[] = [0]): WorkflowLoopDeps {
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    log: (message) => logs.push(message),
    runCheck: stubRunner(exits),
    runTurn: async (input): Promise<OpenThreadAndRunTurnResult> => {
      turns.push(input);
      const threadId = `sub-${turns.length}`;
      const pin = (input.thread as unknown as { workflowStepPin?: WorkflowStepPin }).workflowStepPin;
      if (!pin) throw new Error('a nudge is not expected: every stub submits in its first turn');
      const script = scripts[pin.node];
      if (!script) throw new Error(`no stub for node ${pin.node}`);
      const answer = submitWorkflowResult(threadId, workflowPinKey(dir, pin), { status: 'finished', ...script(pin, input) }, results);
      expect(answer, `${pin.path} submit_result`).toEqual({ accepted: true });
      return { threadId, outcome: { status: 'completed' } } as OpenThreadAndRunTurnResult;
    },
  };
}

/** The stubs of a whole run: each portion writes its file, the fixer repairs, everyone approves. */
function happyScripts(over: Record<string, AgentScript> = {}): Record<string, AgentScript> {
  return {
    planner: () => ({ waves: [{ id: 'w1', title: 'Wave one', units: [UNIT] }] }),
    builder: (pin) => {
      if (pin.path.includes('portions[0]')) {
        write(dir, 'src/endpoint.ts', 'export const handler: Handler = () => 1;\n');
        return { deviations: [{ kind: 'drift', description: 'the handler is sync' }] };
      }
      write(dir, 'src/route.ts', "export const route = '/endpoint';\n");
      return { deviations: [] };
    },
    fixer: () => {
      write(dir, 'src/endpoint.ts', 'export const handler = () => 1;\n');
      return { deviations: [] };
    },
    verifier: () => ({ verdict: 'covered', findings: [] }),
    reviewer: () => ({ verdict: 'approve', findings: [] }),
    auditor: () => ({ verdict: 'complete', findings: [] }),
    finalize: () => {
      // `mark_brief_implemented` on the input brief: the flag only.
      write(dir, BRIEF_FILE, IMPLEMENTED_BRIEF);
      return {};
    },
    ...over,
  };
}

const start = (d: WorkflowLoopDeps, settings?: Record<string, unknown>) =>
  startWorkflowRun(
    project(),
    { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: CODEBASE_ID, path: BRIEF_PATH }, ...(settings ? { settings } : {}) },
    d,
  );

/** The run's commits, oldest first: `{ sha, step, subject, body, files }`. */
function runCommits(): { sha: string; step: string; subject: string; body: string; files: string[] }[] {
  const shas = git(dir, 'log', '--reverse', '--format=%H', `--grep=${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`).trim().split('\n').filter(Boolean);
  return shas.map((sha) => {
    const body = git(dir, 'log', '-1', '--format=%B', sha);
    const step = new RegExp(`${TRAILER_STEP}: (.+)`).exec(body)?.[1]?.trim() ?? '';
    const subject = git(dir, 'log', '-1', '--format=%s', sha).trim();
    const files = git(dir, 'show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);
    return { sha, step, subject, body, files };
  });
}

const thread = (input: OpenThreadAndRunTurnInput) => input.thread as unknown as Record<string, unknown>;
const pinOf = (input: OpenThreadAndRunTurnInput) => thread(input).workflowStepPin as WorkflowStepPin;
const runFile = () => readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID) as WorkflowRunFile;

beforeEach(async () => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-impl-run-'));
  wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-impl-wf-'));
  initRepo(dir);
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  write(dir, BRIEF_FILE, BRIEF);
  write(dir, 'README.md', '# code\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  await releasedWorkflowProject();
  turns = [];
  logs = [];
  ran = [];
  results = new PendingWorkflowResults();
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(wfDir, { recursive: true, force: true });
});

describe('the template brief-implementation.json (M65 zz8f1kjj)', () => {
  it('the released description is the host template file the import copied', () => {
    const released = git(wfDir, 'show', `${markerSha}:${descriptionRel()}`);
    expect(JSON.parse(released)).toEqual(BRIEF_IMPLEMENTATION_TEMPLATE_FILE);
  });
});

describe('a run of brief-implementation from its imported, released Workflow project (M65, M66)', () => {
  it('[ac:ac-czerwony-check-po-porcjach-unitu-prze] [ac:ac-flaga-implemented-postawiona-przez-au] [ac:ac-audytor-przebiegu-brief-implementatio] a red check after the portions goes to the fixer, and finalize alone sets implemented, in the commit `Brief <path> implemented`', async () => {
    const started = await start(deps(happyScripts(), [2, 0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;

    // The agents, in order: the red check of pass 0 starts the fixer in pass 1, never a `waiting`.
    expect(turns.map((t) => pinOf(t).path)).toEqual([
      'planner',
      'waves[0]/units[0]/portions[0]/builder',
      'waves[0]/units[0]/portions[1]/builder',
      'waves[0]/units[0]/fixes[1]/fixer',
      'waves[0]/units[0]/fixes[1]/verifier',
      'waves[0]/units[0]/fixes[1]/reviewer',
      'auditor',
      'finalize',
    ]);
    expect(ran).toEqual(['typecheck', 'typecheck']);
    expect(turns.map((t) => thread(t).contextType)).toEqual([
      'code_reader',
      'brief_implementation',
      'brief_implementation',
      'brief_implementation',
      'code_reader',
      'code_reader',
      'code_reader',
      'brief_implementation',
    ]);

    // The prompts, rendered at their instances.
    const [planner, p1, p2, fixer, verifier, reviewer, auditor, finalize] = turns.map((t) => t.prompt);
    expect(planner).toContain(`przebieg \`${RUN_ID}\``);
    expect(p1).toContain('Budujesz porcję `u1-p1` unitu `The endpoint`.');
    expect(p1).toContain('Zakres: the handler');
    expect(p1).toContain('Ostatnia porcja unitu: false');
    expect(p2).toContain('Budujesz porcję `u1-p2` unitu `The endpoint`.');
    expect(p2).toContain('Ostatnia porcja unitu: true');
    expect(fixer).toContain('Poprawiasz unit `The endpoint` (przejście 1).');
    expect(fixer).toContain('"from": "check"');
    expect(fixer).toContain('"id": "typecheck"');
    expect(fixer).toContain('error TS2304');
    expect(verifier).toContain('`scope: waves[0]/units[0]`');
    expect(reviewer).toContain('`scope: waves[0]/units[0]`');
    expect(auditor).toContain('Briefu nie oznaczasz; flaga to nie brak.');
    expect(finalize).toContain(`Wywołaj \`mark_brief_implemented\` dla briefu \`${BRIEF_PATH}\`.`);
    // Only finalize is told to call mark_brief_implemented.
    for (const p of [p1!, p2!, fixer!]) expect(p).toContain('Nie wołasz `mark_brief_implemented`.');

    // The commits: the unit, the brief marked, the close — no waiting, and the audit (no change) made none.
    const commits = runCommits();
    expect(commits.map((c) => [c.step, c.subject])).toEqual([
      ['waves[0]/units[0]/unitCommit', 'The endpoint'],
      ['closeCommit', `Brief ${BRIEF_PATH} implemented`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    expect(commits.some((c) => c.step === STEP_WAITING)).toBe(false);
    const unit = commits[0]!;
    expect(unit.files.sort()).toEqual(['src/endpoint.ts', 'src/route.ts', RUN_FILE].sort());
    expect(unit.body).toContain('Check typecheck (waves[0]/units[0]/fixes[0]/checks): failed, exit code 2');
    expect(unit.body).toContain('Check typecheck (waves[0]/units[0]/fixes[1]/checks): passed');
    expect(git(dir, 'show', `${unit.sha}:src/endpoint.ts`)).toBe('export const handler = () => 1;\n');

    // The flag `implemented: true` of the input brief is in the closeCommit commit, and only there.
    const close = commits[1]!;
    expect(close.files.sort()).toEqual([BRIEF_FILE, RUN_FILE].sort());
    expect(git(dir, 'show', `${close.sha}:${BRIEF_FILE}`)).toBe(IMPLEMENTED_BRIEF);
    expect(git(dir, 'show', `${close.sha}~1:${BRIEF_FILE}`)).toBe(BRIEF);
    expect(git(dir, 'log', '-1', '--format=%B')).toContain(`${TRAILER_DONE}: true`);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('');

    // The run file: the release it ran, the instances, done with no reason.
    const file = runFile();
    expect(file).toMatchObject({ workflowProject: WORKFLOW_PROJECT, release: RELEASE, releaseSha: markerSha, done: true, waiting: null });
    expect(file.endReason ?? null).toBeNull();
    expect(file.settings).toMatchObject({ gates: 'none', review: true, maxRounds: 3, commands: [TYPECHECK] });
    expect(file.nodes['waves[0]/units[0]/fixes[0]/checks']).toMatchObject({ status: 'done', findings: [{ from: 'check', id: 'typecheck', exit: 2 }] });
    expect(file.nodes['waves[0]/units[0]/fixes[1]/checks']).toMatchObject({ status: 'done', findings: [] });
    expect(file.nodes['waves[0]/units[0]/fixes[0]/fixer']).toBeUndefined();
    expect(file.nodes['waves[0]/units[0]/fixes[0]/verifier']).toBeUndefined();
    expect(file.nodes['waves[0]/units[0]/unitGate']).toBeUndefined();
    expect(file.nodes['waves[0]/waveGate']).toBeUndefined();
    expect(file.nodes.auditCommit).toMatchObject({ status: 'done' });
    expect(file.nodes.incomplete).toBeUndefined();

    // `outputs`: the builder's deviation, no conflicts.
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(1);
    expect(JSON.stringify(report.decisions[0])).toContain('the handler is sync');
  });

  it('[ac:ac-flaga-implemented-postawiona-przez-au] a finalize that marked nothing: closeCommit has no `empty` edge, so the run waits `no-changes` and the brief stays not implemented', async () => {
    const started = await start(deps(happyScripts({ finalize: () => ({}) })));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    expect(turns.map((t) => pinOf(t).node).at(-1)).toBe('finalize');
    expect(runCommits().map((c) => c.step)).not.toContain('closeCommit');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
    expect(runFile().waiting).toMatchObject({ at: 'closeCommit', reason: 'no-changes' });
  });

  it('[ac:ac-audytor-przebiegu-brief-implementatio] the verdict incomplete ends at incomplete: finalize does not run and the brief stays not implemented', async () => {
    const started = await start(deps(happyScripts({ auditor: () => ({ verdict: 'incomplete', findings: ['the route is not registered'] }) })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => pinOf(t).node)).not.toContain('finalize');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
    const file = runFile();
    expect(file.endReason).toBe('incomplete');
    expect(file.nodes.finalize).toBeUndefined();
    expect(runCommits().map((c) => c.step)).toEqual(['waves[0]/units[0]/unitCommit', STEP_CLOSE]);
    expect(report.outcome).toBe('partial');
    expect(report.conflicts).toHaveLength(1);
    expect(String(report.conflicts[0])).toContain('the route is not registered');
  });

  it('a unit whose builders changed nothing passes its commit through `empty` to the gates and the audit', async () => {
    const started = await start(deps(happyScripts({ builder: () => ({ deviations: [] }), auditor: () => ({ verdict: 'incomplete', findings: ['nothing built'] }) })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).node)).toEqual(['planner', 'builder', 'builder', 'verifier', 'reviewer', 'auditor']);
    const file = runFile();
    expect(file.nodes['waves[0]/units[0]/unitCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[0]/units[0]/unitGateOn']).toMatchObject({ status: 'done' });
    expect(runCommits().map((c) => c.step)).toEqual([STEP_CLOSE]);
  });

  it('with gates `unit`, a rejected unit gate ends the run at stopped-at-gate before the audit', async () => {
    const first = await start(deps(happyScripts()), { gates: 'unit' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'unit-gate' });
    const waiting = runFile().waiting!;
    expect(waiting).toMatchObject({ at: 'waves[0]/units[0]/unitGate', reason: 'unit-gate' });
    expect(waiting.question).toContain('Unit `The endpoint` zacommitowany. Wdrażać dalej?');
    expect(runCommits().map((c) => c.step)).toEqual(['waves[0]/units[0]/unitCommit', STEP_WAITING]);

    const resumed = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'reject' }, deps(happyScripts()));
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    const file = runFile();
    expect(file.endReason).toBe('stopped-at-gate');
    expect(file.nodes.auditor).toBeUndefined();
    expect(turns.map((t) => pinOf(t).node)).not.toContain('auditor');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
  });
});
