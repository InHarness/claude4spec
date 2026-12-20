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
 *    `fixer` → `fixCommit` in the next pass) → `close` → `closeCommit` →
 *    `done`, with no `endReason` whether `remaining` is empty or not (2.1.149);
 *  - `close` settles the out-of-scope reports into `remaining`/`resolved`,
 *    names the follow-up plan, hands one `followupNote` item for it (an empty
 *    list when nothing remains) and calls `mark_plan_applied` on the input plan
 *    (here: the stub turn writes `applied: true`), and `closeCommit` commits
 *    it (AC `ac-agent-kontekstowy-wezla-finalize-wywo`,
 *    `ac-flaga-applied-true-planu-wejscia-wcho`) — also when `remaining` is
 *    not empty, which inverts the retired ACs
 *    `ac-approve-z-niepustymi-outofscope-koncz` and
 *    `ac-przebieg-plan-execution-z-niepustym-o` (2.1.145);
 *  - a `close` that left the input plan unchanged is `waiting: no-changes`;
 *  - exhausted review rounds wait at `review` and never reach `close`;
 *  - a plan with `applied: true` ends with `already-applied` and no stage;
 *  - `outputs` give the report's `decisions` only (the stages' decisions, the
 *    reports `close` resolved: rejected, done later in the run, merged
 *    duplicates, and `close`'s `followupNote`); the description declares no
 *    `outputs.conflicts` (2.1.149), so what remains lives only in the
 *    follow-up plan, titled with the run id, and the run ends `done`.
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
import { codeRootsFor, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { WORKFLOW_SUBJECT } from '../../shared/subjects.js';
import { STEP_CLOSE, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate, listWorkflowTemplates } from '../workflow-templates/workflow-templates.js';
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

const workflowRoot = () => codeRootsFor(new Set([WORKFLOW_SUBJECT])).find((r) => r.kind === 'workflow')!;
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
      // The Workflow project's type has the subject `workflow`; the run's project has every subject.
      capabilitiesOfCopy: (copy) => ({ has: (name: string) => copy === 'workflow' && name === WORKFLOW_SUBJECT }),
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
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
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

  it('[ac:ac-szablon-plan-execution-jest-w-katalog] 2.2.18 (M63 bvz0j1vx): the catalog lists plan-execution under the name Plan execution, with the template description and the plans input', () => {
    const row = listWorkflowTemplates().data.find((r) => r.template === 'plan-execution');
    expect(row).toEqual({
      template: 'plan-execution',
      name: 'Plan execution',
      description: 'Executes a plan stage by stage, with a commit and a review per stage, settles out-of-scope findings and marks the plan applied.',
      inputKind: 'plans',
    });
    expect(PLAN_EXECUTION_TEMPLATE_FILE).not.toHaveProperty('name');
  });

  const executorAndFixer = () => {
    const nodes = PLAN_EXECUTION_TEMPLATE_FILE.nodes as unknown as {
      stages: { body: { nodes: { executor: { prompt: string; contextType: string; planMode?: boolean } } } };
      review: { body: { nodes: { fixer: { prompt: string; contextType: string; planMode?: boolean } } } };
    };
    return { executor: nodes.stages.body.nodes.executor, fixer: nodes.review.body.nodes.fixer };
  };
  const HUMAN_OPS_POINT =
    '- operacje decyzji człowieka (`release_create`, `release_update`, `release_restore`, `delete_thread`, `accept_shadow`, `reject_shadow`) oddajesz w `outOfScope`;';
  const DISPATCH_POINT =
    '- punkt wymagający zapisu w innym projekcie zlecasz turą zleconą (`runTransagent` z `project`, ze zmianą wprost albo z `planPath`), gdy masz to narzędzie z parametrem `project`, i zapisujesz zlecenie w `decisions` z projektem docelowym i wynikiem tury;';
  const FALLBACK_POINT =
    'bez tego narzędzia, przy odmowie (`ACCESS_DENIED`) albo przy turze zakończonej `isError` oddajesz go w `outOfScope`, z projektem docelowym;';

  it('[ac:ac-wykonawca-plan-execution-zleca-zapis-w-innym-projekcie] 2.2.18 (M63 2yo19q7x): the executor dispatches a point needing a write in another project through runTransagent with project and records it in decisions', () => {
    const { executor } = executorAndFixer();
    expect(executor.contextType).toBe('chat');
    expect(executor.planMode).toBe(false);
    expect(executor).not.toHaveProperty('enableTransagent');
    expect(executor.prompt).toContain(DISPATCH_POINT);
    expect(executor.prompt).not.toContain('`ask`');
  });

  it('[ac:ac-wykonawca-plan-execution-bez-runtransagent-project-oddaje] 2.2.18 (M63 2yo19q7x): the executor without runTransagent with project hands the point needing a write in another project in outOfScope, with the target project', () => {
    const { executor } = executorAndFixer();
    expect(executor.prompt).toContain(`${DISPATCH_POINT} ${FALLBACK_POINT}`);
    expect(executor.prompt).toContain(HUMAN_OPS_POINT);
    // The retired wording handed every write in another project to outOfScope.
    expect(executor.prompt).not.toContain('i zapis w innym projekcie oddajesz w `outOfScope`');
  });

  it('[ac:ac-wykonawca-poprawek-bez-runtransagent-project-oddaje] 2.2.18 (M63 2yo19q7x): the fixer dispatches through runTransagent with project and, without it, hands the point needing a write in another project in outOfScope', () => {
    const { fixer } = executorAndFixer();
    expect(fixer.contextType).toBe('chat');
    expect(fixer.planMode).toBe(false);
    expect(fixer).not.toHaveProperty('enableTransagent');
    expect(fixer.prompt).toContain(`${DISPATCH_POINT} ${FALLBACK_POINT}`);
    expect(fixer.prompt).toContain(HUMAN_OPS_POINT);
    expect(fixer.prompt).not.toContain('i zapis w innym projekcie oddajesz w `outOfScope`');
    expect(fixer.prompt).not.toContain('`ask`');
  });

  it('[ac:ac-wykonawca-plan-execution-nie-oddaje-w-3] [ac:ac-wykonawca-poprawek-plan-execution-nie-3] 2.1.193 (M63 2yo19q7x): executor and fixer do not hand the release or brief proposal of the writing-style or skill closing step in outOfScope', () => {
    const nodes = PLAN_EXECUTION_TEMPLATE_FILE.nodes as unknown as {
      stages: { body: { nodes: { executor: { prompt: string } } } };
      review: { body: { nodes: { fixer: { prompt: string } } } };
    };
    for (const prompt of [nodes.stages.body.nodes.executor.prompt, nodes.review.body.nodes.fixer.prompt]) {
      expect(prompt).toContain(
        'propozycji wydania ani briefu, którą przepisuje krok zamknięcia tury stylu pisania albo skilla, też nie zgłaszasz, bo o tym, co po przebiegu, decyduje człowiek;',
      );
    }
  });

  it('[ac:ac-zgloszenie-outofscope-wymagajace-oper] [ac:ac-zgloszenie-niezlecone-zapisu-w-innym-projekcie-w-decisions] [ac:ac-zgloszenie-niezlecone-zapisu-w-innym-projekcie-bez-followup] [ac:ac-zgloszenie-outofscope-wymagajace-zmia] [ac:ac-zgloszenie-outofscope-wymagajace-zapi-3] [ac:ac-zgloszenie-outofscope-wymagajace-usun] [ac:ac-propozycja-wydania-albo-briefu-zglosz] 2.1.193 (M63 get7jvwb, 2yo19q7x): close settles human matters and post-run proposals in resolved; only work a next plan-execution run does goes to remaining', () => {
    const close = (PLAN_EXECUTION_TEMPLATE_FILE.nodes as unknown as { close: { prompt: string } }).close.prompt;
    expect(close).toContain('Do `resolved` (`at`, `decision`, `why`) trafia wszystko, co rozliczasz bez planu follow-upów:');
    expect(close).toContain(
      'zgłoszenie, którego żaden przebieg `plan-execution` nie wykona: operację decyzji człowieka (`release_create`, `release_update`, `release_restore`, `delete_thread`, `accept_shadow`, `reject_shadow`), zapis w innym projekcie, którego nie zlecono turą zleconą, zmianę `applied` innego planu, zapis `.gitignore` albo `config.json`, usunięcie albo przeniesienie pliku planu wejścia;',
    );
    expect(close).not.toContain('zapis w innym projekcie, zmianę `applied`');
    expect(close).toContain('propozycję dalszych kroków po przebiegu (wydanie, brief, oznaczenie planu, kolejny przebieg)');
    expect(close).toContain('tylko praca, którą wykona kolejny przebieg `plan-execution` na tym projekcie.');
    expect(close).toContain('Do planu follow-upów trafia tylko `remaining`.');
    expect(close).not.toContain('Pozostałe zgłoszenia trafiają tylko do planu follow-upów.');
    expect(close).not.toContain('z miejscem, treścią i projektem docelowym');
  });

  it('[ac:ac-pole-outputs-conflicts-opisu-plan-exe] 2.1.149 (M63 k4gqscr7): the description has no outputs.conflicts; decisions read close.followupNote through all.', () => {
    const outputs = PLAN_EXECUTION_TEMPLATE_FILE.outputs as Record<string, unknown>;
    expect(outputs).not.toHaveProperty('conflicts');
    expect(outputs.decisions).toEqual(['all.nodes.executor.decisions', 'all.nodes.fixer.decisions', 'all.nodes.close.resolved', 'all.nodes.close.followupNote']);
    const nodes = PLAN_EXECUTION_TEMPLATE_FILE.nodes as Record<string, unknown>;
    expect(nodes).not.toHaveProperty('leftOver');
    expect(nodes).not.toHaveProperty('outOfScopeEnd');
  });
});

describe('a run of plan-execution from its imported, released Workflow project (M63, M66)', () => {
  it('[ac:ac-agent-kontekstowy-wezla-finalize-wywo] [ac:ac-flaga-applied-true-planu-wejscia-wcho] [ac:ac-po-approve-przy-pustych-outofscope-pe] goes planner → stages → review → close → closeCommit → done and ends with applied: true in the closeCommit commit', async () => {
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
        close: () => {
          // `mark_plan_applied` on the input plan: the header only. Nothing reported, nothing remains.
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return { remaining: [], resolved: [], followupPlan: null, followupNote: [] };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;

    // The agents, in order, each a sub-thread: planner and reviewer in pages_reader without a pinned plan
    // and without planMode (2.2.18, M63 k4gqscr7); executor, fixer and close in chat pinned to the input plan.
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).path)).toEqual([
      'planner',
      'stages[0]/executor',
      'stages[1]/executor',
      'review[0]/reviewer',
      'review[1]/fixer',
      'review[1]/reviewer',
      'close',
    ]);
    expect(turns.map((t) => thread(t).contextType)).toEqual(['pages_reader', 'chat', 'chat', 'pages_reader', 'chat', 'pages_reader', 'chat']);
    expect(turns.map((t) => thread(t).planPath)).toEqual([undefined, PLAN_PATH, PLAN_PATH, undefined, PLAN_PATH, undefined, PLAN_PATH]);
    for (const t of turns) expect(thread(t)).not.toHaveProperty('planMode');
    expect(turns[1]!.prompt).toContain('Jesteś wykonawcą etapu `M10 changes`');
    expect(turns[1]!.prompt).toContain('- cccccccc');
    expect(turns[4]!.prompt).toContain('name the change');
    expect(turns[6]!.prompt).toContain(`Zamykasz plan \`${PLAN_PATH}\` (przebieg \`${RUN_ID}\`)`);
    expect(turns[6]!.prompt).toContain(`3. Wywołaj \`mark_plan_applied\` dla \`${PLAN_PATH}\`.`);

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
    expect(file.nodes.close).toMatchObject({ status: 'done' });
    expect(file.nodes.closeCommit).toMatchObject({ status: 'done' });

    // `outputs`: decisions of the executor and the fixer, nothing resolved by close, no conflicts.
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

  it('[ac:ac-przy-planexecution-review-false-petla] with review off close runs after the last stage, marks the plan and the run ends done', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH }, settings: { review: false } },
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [] };
        },
        close: () => {
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return { remaining: [], resolved: [], followupPlan: null, followupNote: [] };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).node)).toEqual(['planner', 'executor', 'close']);
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'closeCommit', STEP_CLOSE]);
    expect(git(dir, 'show', `${commits[1]!.sha}:${PLAN_FILE}`)).toBe(APPLIED_PLAN);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes.review).toBeUndefined();
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
  });

  it('[ac:ac-przebieg-plan-execution-z-niepustym-r] [ac:ac-przebieg-plan-execution-z-niepustym-r-2] [ac:ac-pozycja-followupnote-wezla-close-traf] with review off and a point out of scope close still runs and marks the plan; its non-empty remaining ends the run done, with no endReason and the followupNote in decisions', async () => {
    const followup = `${PLANS_DIR}/rollout-followups.md`;
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH }, settings: { review: false } },
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [{ at: 'cccccccc', detail: 'link M10 from the M11 page' }] };
        },
        close: () => {
          write(dir, followup, `---\ntype: plan\ntitle: Follow-ups of ${RUN_ID}\n---\n# Follow-ups of ${RUN_ID}\n`);
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return {
            remaining: [{ at: 'cccccccc', detail: 'link M10 from the M11 page' }],
            resolved: [],
            followupPlan: 'rollout-followups.md',
            followupNote: [{ at: 'rollout-followups.md', decision: 'moved the remaining matters to the follow-up plan (1 point)', why: 'a separate run executes it' }],
          };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).node)).toEqual(['planner', 'executor', 'close']);
    expect(turns[2]!.prompt).toContain('link M10 from the M11 page');
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'closeCommit', STEP_CLOSE]);
    // The retired ACs said the plan stays unapplied here: now close marks it, the follow-ups carry what is left.
    expect(git(dir, 'show', `${commits[1]!.sha}:${PLAN_FILE}`)).toBe(APPLIED_PLAN);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes.close).toMatchObject({ status: 'done' });
    expect(file.nodes.review).toBeUndefined();
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(1);
    expect(report.decisions[0]).toContain('rollout-followups.md');
    expect(report.decisions[0]).toContain('moved the remaining matters to the follow-up plan');
  });

  it('[ac:ac-przebieg-w-ktorym-wszystkie-zgloszeni] [ac:ac-zgloszenie-outofscope-wymagajace-oper-2] [ac:ac-zgloszenie-niezlecone-zapisu-w-innym-projekcie-w-decisions] [ac:ac-zgloszenie-niezlecone-zapisu-w-innym-projekcie-bez-followup] [ac:ac-zgloszenie-odrzucone-przez-wezel-clos] 2.2.18 (M63 get7jvwb, k4gqscr7): a run whose every outOfScope point is a human matter, a write in another project not dispatched included, ends done with no follow-up plan, the matters in decisions', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH }, settings: { review: false } },
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return {
            changed: true,
            summary: 's',
            decisions: [],
            outOfScope: [
              { at: 'cccccccc', detail: 'cut a release (release_create)' },
              { at: 'cccccccc', detail: 'write the docs of project sibling: runTransagent refused with ACCESS_DENIED' },
            ],
          };
        },
        close: () => {
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return {
            remaining: [],
            resolved: [
              { at: 'cccccccc', decision: 'a release of this project is left to create (release_create)', why: 'a person does it' },
              { at: 'cccccccc', decision: 'the docs of project sibling, not dispatched, are left to write', why: 'a person does it' },
            ],
            followupPlan: null,
            followupNote: [],
          };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(runCommits().map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'closeCommit', STEP_CLOSE]);
    expect(fs.existsSync(path.join(dir, PLANS_DIR, 'rollout-followups.md'))).toBe(false);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(2);
    expect(report.decisions[0]).toContain('release_create');
    expect(report.decisions[1]).toContain('sibling');
    expect(report.decisions.join('\n')).not.toContain('follow-up');
    // The close turn got the undispatched report and settled it in resolved, not in a follow-up plan.
    expect(turns.at(-1)!.prompt).toContain('runTransagent refused with ACCESS_DENIED');
    expect(file.nodes.close).toMatchObject({ status: 'done' });
  });

  it('[ac:ac-approve-przy-niepustym-remaining-wezl] approve with a non-empty remaining of close ends the run with applied: true of the input plan', async () => {
    const started = await start(
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [{ at: 'cccccccc', detail: 'rename the M10 heading' }] };
        },
        reviewer: () => ({ verdict: 'approve', findings: [] }),
        close: () => {
          write(dir, PLAN_FILE, APPLIED_PLAN);
          write(dir, `${PLANS_DIR}/rollout-followups.md`, `---\ntype: plan\ntitle: Follow-ups of ${RUN_ID}\n---\n# Follow-ups of ${RUN_ID}\n`);
          return {
            remaining: [{ at: 'cccccccc', detail: 'rename the M10 heading' }],
            resolved: [],
            followupPlan: 'rollout-followups.md',
            followupNote: [{ at: 'rollout-followups.md', decision: 'moved the remaining matters to the follow-up plan (1 point)', why: 'a separate run executes it' }],
          };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).path)).toEqual(['planner', 'stages[0]/executor', 'review[0]/reviewer', 'close']);
    expect(fs.readFileSync(path.join(dir, PLAN_FILE), 'utf8')).toBe(APPLIED_PLAN);
    expect(runCommits().map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'closeCommit', STEP_CLOSE]);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
  });

  it('[ac:ac-wezel-finalize-po-ktorym-plan-wejscia] a close that left the input plan unchanged waits with no-changes at closeCommit', async () => {
    const started = await start(
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [] };
        },
        reviewer: () => ({ verdict: 'approve', findings: [] }),
        close: () => ({ remaining: [], resolved: [], followupPlan: null, followupNote: [] }),
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.waiting).toMatchObject({ at: 'closeCommit', reason: 'no-changes' });
    expect(file.done ?? false).toBe(false);
    expect(runCommits().map((c) => c.step)).not.toContain('closeCommit');
    expect(fs.readFileSync(path.join(dir, PLAN_FILE), 'utf8')).toBe(PLAN);
  });

  it('[ac:ac-wyczerpany-limit-rund-recenzji-nie-ur] exhausted review rounds wait with max-rounds and never run close', async () => {
    let fixes = 0;
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: 'p', path: PLAN_PATH }, settings: { maxRounds: 1 } },
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [] };
        },
        reviewer: () => ({ verdict: 'changes', findings: [{ axis: 'coverage', at: 'pages/m10.md', text: 'not yet' }] }),
        fixer: () => {
          fixes += 1;
          write(dir, 'pages/m10.md', `# M10\n\nfix ${fixes}\n`);
          return { summary: 'fixed', decisions: [], outOfScope: [] };
        },
        close: () => {
          throw new Error('close must not run after exhausted review rounds');
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    // [ac:ac-przebieg-plan-execution-zatrzymany-pr] stopped before close: no followupNote item in decisions.
    const report = await started.report;
    expect(report.decisions.join('\n')).not.toContain('follow-up');
    expect(report.conflicts).toEqual([]);
    const nodes = turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).node);
    expect(nodes).not.toContain('close');
    expect(nodes).toEqual(['planner', 'executor', 'reviewer', 'fixer', 'reviewer']);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.waiting).toMatchObject({ at: 'review', reason: 'max-rounds' });
    expect(file.nodes.close).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, PLAN_FILE), 'utf8')).toBe(PLAN);
  });

  it('[ac:ac-zgloszenie-odrzucone-przez-wezel-clos] [ac:ac-zgloszenie-scalone-przez-wezel-close] [ac:ac-zgloszenie-outofscope-wczesniejszego-2] [ac:ac-zgloszenie-outofscope-zmiany-applied] [ac:ac-kilka-zgloszen-tej-samej-sprawy-rozny-2] [ac:ac-wezel-close-przy-niepustym-remaining] [ac:ac-wezel-close-przy-niepustym-remaining-2] [ac:ac-liczba-punktow-podana-w-pozycji-follo] [ac:ac-pozycja-followupnote-wezla-close-traf] [ac:ac-przebieg-plan-execution-z-niepustym-r] [ac:ac-przebieg-plan-execution-z-niepustym-r-2] [ac:ac-tytul-planu-follow-upow-zawiera-ident] close triages every report of the run: remaining goes only to the follow-up plan, one section each, resolved and the followupNote go to decisions, and the run ends done', async () => {
    const followupPath = 'rollout-followups.md';
    const followupFile = `${PLANS_DIR}/${followupPath}`;
    const reports = {
      applied: { at: 'aaaaaaaa', detail: 'set applied: true on the input plan' },
      release: { at: 'cccccccc', detail: 'rename the M10 heading after the term the M30 page settles' },
      link: { at: 'cccccccc', detail: 'add the M20 link (stage M20 changes)' },
      releaseAgain: { at: 'ffffffff', detail: 'retitle M10 once the M30 term is fixed' },
    };
    const remaining = [{ at: 'cccccccc', detail: 'rename the M10 heading after the M30 term', project: 'p' }];
    const resolved = [
      { at: 'aaaaaaaa', decision: 'dropped: the workflow closes the input plan', why: 'close calls mark_plan_applied' },
      { at: 'cccccccc', decision: 'dropped: the M20 link is in place', why: 'done by stages[1] (pages/m20.md)' },
      { at: 'ffffffff', decision: 'merged into remaining[0]', why: 'the same rename, other wording' },
    ];
    const sections = remaining.map((r, i) => `<!-- anchor: f0110${i}00 -->\n## ${r.detail}\n\n${r.at} (${r.project})\n`).join('\n');
    const followup = `---\ntype: plan\ntitle: Follow-ups of ${RUN_ID}\ncreated_at: 2026-12-02T00:00:00.000Z\ncreated_by: agent\n---\n${sections}`;
    const followupNote = [
      { at: followupPath, decision: `moved the remaining matters to the follow-up plan (${remaining.length} points)`, why: 'a separate run executes it' },
    ];
    const started = await start(
      deps({
        planner: () => ({
          alreadyApplied: false,
          stages: [
            { title: 'M10 changes', goal: 'g', sections: ['cccccccc'] },
            { title: 'M20 changes', goal: 'g', sections: ['ffffffff'] },
          ],
          context: ['aaaaaaaa', 'bbbbbbbb'],
        }),
        executor: (pin) => {
          if (pin.path === 'stages[0]/executor') {
            write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
            return { changed: true, summary: 's', decisions: [], outOfScope: [reports.applied, reports.release, reports.link] };
          }
          write(dir, 'pages/m20.md', '# M20\n\nlinked\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [reports.releaseAgain] };
        },
        reviewer: () => ({ verdict: 'approve', findings: [] }),
        close: () => {
          write(dir, followupFile, followup);
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return { remaining, resolved, followupPlan: followupPath, followupNote };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => (thread(t).workflowStepPin as WorkflowStepPin).path)).toEqual([
      'planner',
      'stages[0]/executor',
      'stages[1]/executor',
      'review[0]/reviewer',
      'close',
    ]);

    // The close prompt carries every report of every stage, and asks for a follow-up plan titled with the run id.
    const prompt = turns[4]!.prompt;
    for (const r of Object.values(reports)) expect(prompt).toContain(r.detail);
    expect(prompt).toContain(`wywołaj \`create_plan\` z tytułem zawierającym \`${RUN_ID}\`, jedna sekcja na pozycję`);
    expect(prompt).toContain('powtórzenie, z odesłaniem do pozycji scalonej');
    expect(prompt).toContain('sprawę załatwioną później w przebiegu, ze wskazaniem gdzie');

    // closeCommit carries the input plan's flag and the follow-up plan, nothing else.
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'stages[1]/stageCommit', 'closeCommit', STEP_CLOSE]);
    const close = commits[2]!;
    expect(close.files.sort()).toEqual([PLAN_FILE, followupFile, RUN_FILE].sort());
    expect(git(dir, 'show', `${close.sha}:${PLAN_FILE}`)).toBe(APPLIED_PLAN);
    const committedFollowup = git(dir, 'show', `${close.sha}:${followupFile}`);
    expect(/^title: (.+)$/m.exec(committedFollowup)?.[1]).toContain(RUN_ID);

    // What remains lives only in the follow-up plan: one section per matter, none in `conflicts`.
    const followupSections = committedFollowup.split('\n').filter((l) => l.startsWith('## '));
    expect(report.conflicts).toEqual([]);
    expect(followupSections).toHaveLength(remaining.length);
    expect(followupSections[0]).toContain('rename the M10 heading');
    const followupText = followupSections.join('\n');
    expect(followupText).not.toContain('applied: true');
    expect(followupText).not.toContain('M20 link');
    expect(followupText).not.toContain('retitle M10');

    // `decisions` = the stages' decisions (none here), close's `resolved` and its one `followupNote` item.
    expect(report.decisions).toHaveLength(resolved.length + 1);
    expect(report.decisions[0]).toContain('the workflow closes the input plan');
    expect(report.decisions[1]).toContain('the M20 link is in place');
    expect(report.decisions[2]).toContain('merged into remaining[0]');
    const note = report.decisions[3]!;
    expect(note).toContain(followupPath);
    // The point count the note names equals the follow-up plan's sections.
    expect(note).toContain(`(${followupSections.length} points)`);

    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes.close).toMatchObject({ status: 'done' });
    expect(report.outcome).toBe('done');
  });

  it('[ac:ac-wezel-close-przy-pustym-remaining-nie] [ac:ac-wezel-close-przy-pustym-remaining-odd] [ac:ac-zgloszenie-outofscope-zmiany-applied] a close that resolved every report creates no plan: closeCommit holds only the input plan, conflicts are empty, the run ends done', async () => {
    const started = await start(
      deps({
        planner: () => ({ alreadyApplied: false, stages: [{ title: 'M10 changes', goal: 'g', sections: ['cccccccc'] }], context: [] }),
        executor: () => {
          write(dir, 'pages/m10.md', '# M10\n\nchanged\n');
          return { changed: true, summary: 's', decisions: [], outOfScope: [{ at: 'aaaaaaaa', detail: 'set applied: true on the input plan' }] };
        },
        reviewer: () => ({ verdict: 'approve', findings: [] }),
        close: () => {
          write(dir, PLAN_FILE, APPLIED_PLAN);
          return {
            remaining: [],
            resolved: [{ at: 'aaaaaaaa', decision: 'dropped: the workflow closes the input plan', why: 'close calls mark_plan_applied' }],
            followupPlan: null,
            followupNote: [],
          };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['stages[0]/stageCommit', 'closeCommit', STEP_CLOSE]);
    expect(commits[1]!.files.sort()).toEqual([PLAN_FILE, RUN_FILE].sort());
    expect(fs.readdirSync(path.join(dir, PLANS_DIR))).toEqual([PLAN_PATH]);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
    expect(file.endReason ?? null).toBeNull();
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(1);
    expect(report.decisions[0]).toContain('the workflow closes the input plan');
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
    expect(file.waiting!.question).toContain('The commit of stage `M10 changes` is empty although the executor reported changes.');
    expect(runCommits().map((c) => c.step)).not.toContain('stages[0]/stageCommit');
  });
});
