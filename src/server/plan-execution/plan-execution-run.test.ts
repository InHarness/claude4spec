/**
 * 2.1.129 — M63 (Plan Execution Template) run end to end through the graph
 * executor (M66), from an imported, released Workflow project:
 *
 *  - the template `plan-execution` is imported (`import_workflow_template`)
 *    into a Workflow project, committed and released; the run reads the
 *    description from the release marker's tree, not the working tree;
 *  - `planner` → `applied` (false) → `stages` (forEach over the planner's
 *    stages: `executor` → `stageCommit`, an empty commit of an unchanged stage
 *    through `unchanged`, and `emptyStage` when the executor reported changes)
 *    → `reviewOn` → `review` (loop: `firstPass`, `reviewer`, `verdict`,
 *    `fixer` → `fixCommit` in the next pass) → `execClean` → `fixClean` →
 *    `finalize` → `closeCommit` → `done`;
 *  - `finalize` calls `mark_plan_applied` on the input plan (here: the stub
 *    turn writes `applied: true`), and `closeCommit` commits it (AC
 *    `ac-agent-kontekstowy-wezla-finalize-wywo`,
 *    `ac-flaga-applied-true-planu-wejscia-wcho`);
 *  - a plan with `applied: true` ends with `already-applied` and no stage;
 *  - `outputs` give the report's `decisions` and `conflicts`.
 *
 * Real git over temporary repositories; the agent turns are stubs that hand
 * their results through `submit_result`'s validation against the template's
 * result schemas.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import { codeRootsFor, workflowDescriptionFileName, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { STEP_CLOSE, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate } from '../workflow-templates/workflow-templates.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { readWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowDescriptionSource } from '../workflows/workflow-candidates.js';
import PLAN_EXECUTION_TEMPLATE_FILE from './plan-execution.json' with { type: 'json' };

const WORKFLOW_PROJECT = 'plan-execution';
const RELEASE = '1.0.0';
const RUNS_DIR = '.claude4spec/workflow-runs';
const PLANS_DIR = '.claude4spec/plans';
const PLAN_PATH = 'rollout.md';
const PLAN_FILE = `${PLANS_DIR}/${PLAN_PATH}`;
const RUN_ID = 'rollout';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;

const PLAN = `---
type: plan
title: Rollout
created_at: 2026-12-01T00:00:00.000Z
created_by: user
---
<!-- anchor: aaaaaaaa -->
# Rollout

<!-- anchor: bbbbbbbb -->
## Intent

why

<!-- anchor: cccccccc -->
## M10 changes

<!-- anchor: ffffffff -->
## Verification
`;

const APPLIED_PLAN = PLAN.replace('created_by: user', 'created_by: user\napplied: true');

/** The project's run repository (`dir`) and the Workflow project's own repository (`wfDir`). */
let dir: string;
let wfDir: string;
let markerSha: string;
let turns: OpenThreadAndRunTurnInput[];
let logs: string[];
let results: PendingWorkflowResults;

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

function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const plansRoot = { id: 'plans', kind: 'plans', dir: PLANS_DIR };
  const releasesRoot = { id: 'releases', kind: 'releases', dir: '.claude4spec/releases' };
  const all = [runsRoot, plansRoot, releasesRoot];
  const roots = {
    byKind: (kind: string) => all.filter((r) => r.kind === kind),
    list: () => all,
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'spec' ? dir : null),
    readSetting: () => undefined,
    workflowSource: workflowDescriptionSource({
      currentProjectId: 'p',
      currentContext: { cwd: dir },
      workspaceProjects: () => [
        { id: 'p', projectType: 'spec' },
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

function deps(scripts: Record<string, AgentScript>): WorkflowLoopDeps {
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread' },
    log: (message) => logs.push(message),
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

const start = (d: WorkflowLoopDeps) =>
  startWorkflowRun(project(), { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH } }, d);

/** The run's commits, oldest first: `{ sha, step, subject, files }`. */
function runCommits(): { sha: string; step: string; subject: string; files: string[] }[] {
  const shas = git(dir, 'log', '--reverse', '--format=%H', `--grep=${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`).trim().split('\n').filter(Boolean);
  return shas.map((sha) => {
    const body = git(dir, 'log', '-1', '--format=%B', sha);
    const step = new RegExp(`${TRAILER_STEP}: (.+)`).exec(body)?.[1]?.trim() ?? '';
    const subject = git(dir, 'log', '-1', '--format=%s', sha).trim();
    const files = git(dir, 'show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);
    return { sha, step, subject, files };
  });
}

const thread = (input: OpenThreadAndRunTurnInput) => input.thread as unknown as Record<string, unknown>;

beforeEach(async () => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-exec-run-'));
  wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-exec-wf-'));
  initRepo(dir);
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  write(dir, PLAN_FILE, PLAN);
  write(dir, 'pages/m10.md', '# M10\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  await releasedWorkflowProject();
  turns = [];
  logs = [];
  results = new PendingWorkflowResults();
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(wfDir, { recursive: true, force: true });
});

describe('the template plan-execution.json (M63 bvz0j1vx)', () => {
  it('the released description is the host template file the import copied', () => {
    const released = git(wfDir, 'show', `${markerSha}:${descriptionRel()}`);
    expect(JSON.parse(released)).toEqual(PLAN_EXECUTION_TEMPLATE_FILE);
  });

  it('[ac:ac-wykonawca-poprawek-plan-execution-odd-5] 2.1.142 (M63 2yo19q7x): the fixer hands a point needing a write in another project in outOfScope; executor and fixer no longer name a request through `ask`', () => {
    const nodes = PLAN_EXECUTION_TEMPLATE_FILE.nodes as unknown as {
      stages: { body: { nodes: { executor: { prompt: string } } } };
      review: { body: { nodes: { fixer: { prompt: string } } } };
    };
    const executor = nodes.stages.body.nodes.executor.prompt;
    const fixer = nodes.review.body.nodes.fixer.prompt;
    expect(fixer).toContain('i zapis w innym projekcie oddajesz w `outOfScope`;');
    expect(executor).toContain('i zapis w innym projekcie oddajesz w `outOfScope`, z projektem docelowym;');
    for (const prompt of [executor, fixer]) expect(prompt).not.toContain('`ask`');
  });
});

describe('a run of plan-execution from its imported, released Workflow project (M63, M66)', () => {
  it('[ac:ac-agent-kontekstowy-wezla-finalize-wywo] [ac:ac-flaga-applied-true-planu-wejscia-wcho] goes planner → stages → review → finalize → closeCommit and ends with applied: true in the closeCommit commit', async () => {
    const started = await start(
      deps({
        planner: () => ({
          alreadyApplied: false,
          stages: [
            { title: 'M10 changes', goal: 'M10 is changed', sections: ['cccccccc'] },
            { title: 'Verification', goal: 'the plan is verified', sections: ['ffffffff'] },
          ],
          context: ['aaaaaaaa', 'bbbbbbbb'],
        }),
        executor: (pin) => {
          if (pin.path === 'stages[0]/executor') {
            write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
            return { changed: true, summary: 'M10 changed', decisions: [{ at: 'cccccccc', decision: 'kept the name', why: 'no rename asked' }], outOfScope: [] };
          }
          // The verification stage writes nothing: its commit is empty and `unchanged` holds.
          return { changed: false, summary: 'verified', decisions: [], outOfScope: [] };
        },
        reviewer: (pin) =>
          pin.path === 'review[0]/reviewer'
            ? { verdict: 'changes', findings: [{ axis: 'coverage', at: 'pages/m10.md', text: 'name the change' }] }
            : { verdict: 'approve', findings: [] },
        fixer: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged, named\n');
          return { summary: 'named the change', decisions: [{ at: 'pages/m10.md', decision: 'named it', why: 'review' }], outOfScope: [] };
        },
        finalize: () => {
          // `mark_plan_applied` on the input plan: the header only.
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return {};
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;

    // The agents, in order, each a sub-thread pinned to the input plan; planMode as the template says.
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).path)).toEqual([
      'planner',
      'stages[0]/executor',
      'stages[1]/executor',
      'review[0]/reviewer',
      'review[1]/fixer',
      'review[1]/reviewer',
      'finalize',
    ]);
    for (const t of turns) expect(thread(t).planPath).toBe(PLAN_PATH);
    expect(turns.map((t) => thread(t).planMode === true)).toEqual([true, false, false, true, false, true, false]);
    expect(turns[1]!.prompt).toContain('Jesteś wykonawcą etapu `M10 changes`');
    expect(turns[1]!.prompt).toContain('- cccccccc');
    expect(turns[4]!.prompt).toContain('name the change');
    expect(turns[6]!.prompt).toContain(`Wywołaj \`mark_plan_applied\` dla przypiętego planu \`${PLAN_PATH}\``);

    // The commits: a stage commit, the fixes, the close of the plan, the close of the run — the empty stage made none.
    const commits = runCommits();
    expect(commits.map((c) => [c.step, c.subject])).toEqual([
      ['stages[0]/stageCommit', 'M10 changes'],
      ['review[1]/fixCommit', 'Plan review fixes 1'],
      ['closeCommit', `Plan ${PLAN_PATH} applied`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    expect(commits[0]!.files).toEqual(expect.arrayContaining(['pages/m10.md', RUN_FILE]));
    expect(commits[1]!.files).toEqual(expect.arrayContaining(['pages/m10.md', RUN_FILE]));

    // The flag `applied: true` of the input plan is in the closeCommit commit, and only there.
    const close = commits[2]!;
    expect(close.files.sort()).toEqual([PLAN_FILE, RUN_FILE].sort());
    expect(git(dir, 'show', `${close.sha}:${PLAN_FILE}`)).toBe(APPLIED_PLAN);
    expect(git(dir, 'show', `${close.sha}~1:${PLAN_FILE}`)).toBe(PLAN);
    expect(git(dir, 'log', '-1', '--format=%B')).toContain(`${TRAILER_DONE}: true`);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('');

    // The run file: the release it ran, the instances, done with no reason.
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID) as WorkflowRunFile;
    expect(file).toMatchObject({ workflowProject: WORKFLOW_PROJECT, release: RELEASE, releaseSha: markerSha, done: true });
    expect(file.endReason ?? null).toBeNull();
    expect(file.settings).toMatchObject({ review: true, maxRounds: 2 });
    expect(file.nodes['stages[1]/stageCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['stages[1]/unchanged']).toMatchObject({ status: 'done' });
    expect(file.nodes['stages[1]/emptyStage']).toBeUndefined();
    expect(file.nodes.execClean).toMatchObject({ status: 'done' });
    expect(file.nodes.fixClean).toMatchObject({ status: 'done' });
    expect(file.nodes.leftOver).toBeUndefined();

    // `outputs`: decisions of the executor and the fixer, no conflicts.
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(2);
    expect(report.decisions[0]).toContain('kept the name');
    expect(report.decisions[1]).toContain('named it');
  });

  it('a plan already applied ends at alreadyApplied with no stage and no plan commit', async () => {
    write(dir, PLAN_FILE, APPLIED_PLAN);
    git(dir, 'commit', '-q', '-am', 'applied');
    const started = await start(deps({ planner: () => ({ alreadyApplied: true, stages: [], context: [] }) }));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns).toHaveLength(1);
    expect(runCommits().map((c) => c.step)).toEqual([STEP_CLOSE]);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason).toBe('already-applied');
    expect(file.nodes.stages).toBeUndefined();
  });

  it('with review off and a point out of scope it ends at leftOver: finalize does not run and the plan stays unapplied', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH }, settings: { review: false } },
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [{ at: 'cccccccc', detail: 'cut a release (release_create)' }] };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).node)).toEqual(['planner', 'executor']);
    expect(runCommits().map((c) => c.step)).toEqual(['stages[0]/stageCommit', STEP_CLOSE]);
    expect(fs.readFileSync(path.join(dir, PLAN_FILE), 'utf8')).toBe(PLAN);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason).toBe('out-of-scope');
    expect(file.nodes.review).toBeUndefined();
    expect(report.outcome).toBe('partial');
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]).toContain('cut a release');
  });

  it('a stage whose executor reported changes but whose commit is empty waits at emptyStage', async () => {
    const started = await start(
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => ({ changed: true, summary: 'claimed', decisions: [], outOfScope: [] }),
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'empty-stage' });
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.waiting).toMatchObject({ at: 'stages[0]/emptyStage', reason: 'empty-stage' });
    expect(file.waiting!.question).toContain('Commit etapu `M10 changes` jest pusty');
    expect(runCommits().map((c) => c.step)).not.toContain('stages[0]/stageCommit');
  });
});
