/**
 * 2.1.129 — M65 (Brief Implementation Template) run end to end through the
 * graph executor (M66), from an imported, released Workflow project:
 *
 *  - the template `brief-implementation` (code-snippet
 *    `opis-workflow-brief-implementation`) is imported
 *    (`import_workflow_template`) into a Workflow project, committed and
 *    released; the run reads the description from the release marker's tree,
 *    not the working tree;
 *  - `planner` (waves only) → `waves` (forEach: `wavePlanner` → `wavePlanCommit`,
 *    `empty` → `units`) → `units` (forEach over `nodes.wavePlanner.units`) → `portions` (forEach:
 *    `builder`, `$isLast` of the last portion) → `fixes` (loop: `firstPass` →
 *    `checks`; `checks` `fail` → `@continue` → `fixer` in the next pass →
 *    `fixCommit` (`{{unit.title}}: fixes <round>`, `empty` → `checks`) →
 *    `checks` → `verifier` → `covered` → `reviewOn` → `reviewer` → `approved`
 *    → `@break`) → `unitCommit` → `unitGateOn` → `waveGateOn` → `audit` (loop,
 *    `max: settings.auditRounds`: `auditFirst` → `auditChecks` → `auditor` →
 *    `auditCommit` (`empty` → `complete`); a further pass opens with `remedy` →
 *    `remedyCommit`) → `finalize` → `closeCommit` → `followedUp` → `done`;
 *  - a red check after the unit's portions starts the node `fixer`, not a
 *    `waiting` (AC `ac-czerwony-check-po-porcjach-unitu-prze`);
 *  - only `finalize` marks the brief: the flag `implemented` is in the
 *    commit `Brief <brief path> implemented` (AC
 *    `ac-flaga-implemented-postawiona-przez-au`), the auditor never marks it
 *    (AC `ac-audytor-przebiegu-brief-implementatio`); `closeCommit` has no
 *    `empty` edge, so a `finalize` that marked nothing waits `no-changes`;
 *  - 2.1.169: `incomplete` with rounds left starts `remedy` with the gaps of
 *    the auditor in its prompt; with `auditRounds: 0` no `remedy` runs; a red
 *    check of the whole reaches the auditor in the same pass; an empty plan
 *    ends at `stopped-at-planner` with the brief not implemented;
 *  - exhausted audit rounds lead to `followUp` (a `codebase_chat` sub-thread):
 *    a follow-up brief gets its commit `Follow-up brief <run id>`, then
 *    `finalize` marks the source brief and the run ends `followed-up`; a
 *    `followUp` that resolved every gap founds no brief and the run ends
 *    `done` with no reason;
 *  - a rejected unit gate ends the run at `stopped-at-gate`;
 *  - `outputs` give the report's `decisions` (builder, fixer, remedy, the
 *    gaps `followUp` resolved and its follow-up note); there are no
 *    `conflicts`.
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
import { codeRootsFor, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { WORKFLOW_SUBJECT as WORKFLOW_CAPABILITY_NAME } from '../../shared/subjects.js';
import { STEP_CLOSE, STEP_WAITING, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate } from '../workflow-templates/workflow-templates.js';
import type { CheckRunResult, RunCheckOptions } from '../workflows/check-runner.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { readWorkflowRunFile } from '../workflows/run-file.js';
import { runDiff } from '../workflows/run-diff.js';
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
    planner: () => ({ waves: [{ id: 'w1', title: 'Wave one', goal: 'the endpoint is there', scope: { sections: ['§1'], criteria: [], entities: [] } }] }),
    wavePlanner: () => ({ units: [UNIT] }),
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
    remedy: () => ({ deviations: [] }),
    followUp: () => ({ followupBrief: '', followupNote: [], resolved: [] }),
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
      'waves[0]/wavePlanner',
      'waves[0]/units[0]/portions[0]/builder',
      'waves[0]/units[0]/portions[1]/builder',
      'waves[0]/units[0]/fixes[1]/fixer',
      'waves[0]/units[0]/fixes[1]/verifier',
      'waves[0]/units[0]/fixes[1]/reviewer',
      'audit[0]/auditor',
      'finalize',
    ]);
    // The checks of the unit's two passes, then the check of the whole before the audit.
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck']);
    expect(turns.map((t) => thread(t).contextType)).toEqual([
      'code_reader',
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
    const [planner, wavePlanner, p1, p2, fixer, verifier, reviewer, auditor, finalize] = turns.map((t) => t.prompt);
    expect(planner).toContain(`przebieg \`${RUN_ID}\``);
    expect(wavePlanner).toContain(`You plan wave \`w1\` ("Wave one") of run \`${RUN_ID}\`.`);
    expect(wavePlanner).toContain('Wave goal: the endpoint is there');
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
    expect(auditor).toContain(`Audytujesz przebieg \`${RUN_ID}\` (runda 0).`);
    expect(auditor).toContain('Każda uwaga zaczyna się od `[r0]`.');
    expect(finalize).toContain(`Wywołaj \`mark_brief_implemented\` dla briefu \`${BRIEF_PATH}\`.`);
    // Only finalize is told to call mark_brief_implemented.
    for (const p of [p1!, p2!, fixer!]) expect(p).toContain('Nie wołasz `mark_brief_implemented`.');

    // The commits: the fixer's pass (with the builders' work, under the unit's prefix, its subject starting with
    // the unit's title), the brief marked, the close — no waiting; the unit commit and the audit (no change) made none.
    const commits = runCommits();
    expect(commits.map((c) => [c.step, c.subject])).toEqual([
      ['waves[0]/units[0]/fixes[1]/fixCommit', 'The endpoint: fixes 1'],
      ['closeCommit', `Brief ${BRIEF_PATH} implemented`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    expect(commits.some((c) => c.step === STEP_WAITING)).toBe(false);
    const unit = commits[0]!;
    expect(unit.step.startsWith('waves[0]/units[0]/')).toBe(true);
    expect(unit.subject.startsWith('The endpoint')).toBe(true);
    expect(unit.files.sort()).toEqual(['src/endpoint.ts', 'src/route.ts', RUN_FILE].sort());
    expect(unit.body).toContain('Check typecheck (waves[0]/units[0]/fixes[0]/checks): failed, exit code 2');
    expect(git(dir, 'show', `${unit.sha}:src/endpoint.ts`)).toBe('export const handler = () => 1;\n');
    // The verifier's `get_run_diff` with the unit's scope shows the files of the builders and of the fixer.
    const unitDiff = await runDiff({
      repoRoot: dir,
      runsRoot: { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) },
      file: runFile(),
      include: ['.'],
      scope: 'waves[0]/units[0]',
      currentPath: null,
      stat: true,
    });
    expect(unitDiff.files.map((f) => f.path).sort()).toEqual(['src/endpoint.ts', 'src/route.ts']);
    // The check after the fixer's commit is carried by the next commit that is made.
    expect(commits[1]!.body).toContain('Check typecheck (waves[0]/units[0]/fixes[1]/checks): passed');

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
    // The wave planner wrote nothing: its commit left through `empty`, with no commit and no waiting.
    expect(file.nodes['waves[0]/wavePlanCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['audit[0]/auditChecks']).toMatchObject({ status: 'done', findings: [] });
    expect(file.nodes['audit[0]/auditCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['audit[0]/remedy']).toBeUndefined();
    expect(file.settings).toMatchObject({ auditRounds: 2 });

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

  it('[ac:ac-werdykt-incomplete-audytora-przy-niew] [ac:ac-kazda-uwaga-audytora-przebiegu-brief] [ac:ac-pole-decisions-raportu-koncowego-nies] the verdict incomplete with rounds left starts remedy with the auditor\'s gaps in its prompt; remedy\'s deviations go to decisions', async () => {
    const scripts = happyScripts({
      auditor: (pin) =>
        pin.path.startsWith('audit[0]/') ? { verdict: 'incomplete', findings: ['[r0] the route is not registered'] } : { verdict: 'complete', findings: [] },
      remedy: () => {
        write(dir, 'src/register.ts', "import { route } from './route';\nexport const routes = [route];\n");
        return { deviations: [{ kind: 'blocked', description: 'the lockfile needs a refresh' }] };
      },
    });
    const started = await start(deps(scripts));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => pinOf(t).path).slice(-4)).toEqual(['audit[0]/auditor', 'audit[1]/remedy', 'audit[1]/auditor', 'finalize']);
    const remedy = turns.find((t) => pinOf(t).node === 'remedy')!;
    expect(thread(remedy).contextType).toBe('brief_implementation');
    expect(remedy.prompt).toContain('(przejście 1)');
    expect(remedy.prompt).toContain('[r0] the route is not registered');
    const secondAudit = turns.find((t) => pinOf(t).path === 'audit[1]/auditor')!;
    expect(secondAudit.prompt).toContain('(runda 1)');
    expect(secondAudit.prompt).toContain('Każda uwaga zaczyna się od `[r1]`.');
    expect(secondAudit.prompt).toContain('[r0] the route is not registered');
    expect(runCommits().map((c) => [c.step, c.subject])).toEqual([
      ['waves[0]/units[0]/unitCommit', 'The endpoint'],
      ['audit[1]/remedyCommit', `Audit fixes ${RUN_ID} 1`],
      ['closeCommit', `Brief ${BRIEF_PATH} implemented`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    const file = runFile();
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes['audit[0]/remedy']).toBeUndefined();
    expect(report.conflicts).toEqual([]);
    expect(report.decisions.map((d) => String(d))).toEqual([
      expect.stringContaining('the handler is sync'),
      expect.stringContaining('the lockfile needs a refresh'),
    ]);
  });

  it('[ac:ac-przy-auditrounds-0-werdykt-incomplete] with auditRounds 0 the verdict incomplete starts no remedy: the exhausted loop leads to followUp', async () => {
    const scripts = happyScripts({ auditor: () => ({ verdict: 'incomplete', findings: ['[r0] the route is not registered'] }) });
    const started = await start(deps(scripts), { auditRounds: 0 });
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const nodes = turns.map((t) => pinOf(t).node);
    expect(nodes).not.toContain('remedy');
    expect(nodes.filter((n) => n === 'auditor')).toHaveLength(1);
    expect(nodes.slice(nodes.indexOf('auditor'))).toEqual(['auditor', 'followUp', 'finalize']);
    const file = runFile();
    expect(Object.keys(file.nodes).some((k) => k.endsWith('/remedy') || k === 'remedy')).toBe(false);
    expect(Object.keys(file.nodes).some((k) => k.startsWith('audit[1]'))).toBe(false);
  });

  it('[ac:ac-wyczerpanie-auditrounds-z-pozostalymi] [ac:ac-brief-follow-up-przebiegu-brief-imple] [ac:ac-cialo-briefu-follow-up-przebiegu-brie] [ac:ac-przebieg-brief-implementation-z-werdy] [ac:ac-werdykt-incomplete-roli-auditor-zosta] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-pole-decisions-raportu-koncowego-prze] [ac:ac-pole-decisions-raportu-koncowego-prze-2] exhausted audit rounds with gaps left: followUp (codebase_chat) founds the follow-up brief, its commit, then finalize marks the source brief and the run ends followed-up', async () => {
    const followupPath = `${RUN_ID}-followup.md`;
    const followupFile = `${BRIEFS_DIR}/${followupPath}`;
    const followupBrief = `---\ntype: brief\ntitle: Follow-up ${RUN_ID}\ncreated_at: 2026-12-02T00:00:00.000Z\ncreated_by: agent\nimplemented: false\n---\n# Follow-up ${RUN_ID}\n\nZ briefu źródłowego \`${BRIEF_PATH}\`, przebieg \`${RUN_ID}\`.\n\n## Register the route\n\nKryterium: the route answers.\n`;
    const scripts = happyScripts({
      auditor: () => ({ verdict: 'incomplete', findings: ['[r0] the route is not registered', '[r0] the handler is untested'] }),
      followUp: () => {
        write(dir, followupFile, followupBrief);
        return {
          followupBrief: followupPath,
          followupNote: [{ kind: 'followup-brief', description: `${followupPath} (1 zadanie)` }],
          resolved: [{ kind: 'resolved', description: '[r0] the handler is untested — src/endpoint.test.ts' }],
        };
      },
    });
    const started = await start(deps(scripts), { auditRounds: 0 });
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;

    const followUp = turns.find((t) => pinOf(t).node === 'followUp')!;
    expect(thread(followUp).contextType).toBe('codebase_chat');
    expect(followUp.prompt).toContain(`Rozliczasz braki audytu przebiegu \`${RUN_ID}\` briefu \`${BRIEF_PATH}\``);
    expect(followUp.prompt).toContain('[r0] the route is not registered');
    expect(followUp.prompt).toContain(`\`title\` zawierającym \`${RUN_ID}\``);
    expect(followUp.prompt).toContain(`odsyła do briefu źródłowego \`${BRIEF_PATH}\``);
    expect(turns.map((t) => pinOf(t).node).slice(-3)).toEqual(['auditor', 'followUp', 'finalize']);

    // The follow-up brief has its own commit before finalize; the source brief is marked after it.
    const commits = runCommits();
    expect(commits.map((c) => [c.step, c.subject])).toEqual([
      ['waves[0]/units[0]/unitCommit', 'The endpoint'],
      ['followUpCommit', `Follow-up brief ${RUN_ID}`],
      ['closeCommit', `Brief ${BRIEF_PATH} implemented`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    const followupCommit = commits[1]!;
    expect(followupCommit.files).toContain(followupFile);
    expect(followupCommit.files).not.toContain(BRIEF_FILE);
    const committed = git(dir, 'show', `${followupCommit.sha}:${followupFile}`);
    expect(committed).toContain(`title: Follow-up ${RUN_ID}`);
    expect(committed).toContain(BRIEF_PATH);
    expect(git(dir, 'show', `${commits[2]!.sha}:${BRIEF_FILE}`)).toBe(IMPLEMENTED_BRIEF);

    const file = runFile();
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('followed-up');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions.map((d) => String(d))).toEqual([
      expect.stringContaining('the handler is sync'),
      expect.stringContaining('src/endpoint.test.ts'),
      expect.stringContaining(followupPath),
    ]);
  });

  it('[ac:ac-wezel-followup-ktory-uznal-wszystkie] [ac:ac-przebieg-brief-implementation-w-ktory] [ac:ac-pole-decisions-raportu-koncowego-prze-2] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] a followUp that resolved every gap founds no brief: no follow-up commit, finalize marks the brief and the run ends done without followed-up', async () => {
    const scripts = happyScripts({
      auditor: () => ({ verdict: 'incomplete', findings: ['[r0] the route is not registered'] }),
      followUp: () => ({
        followupBrief: '',
        followupNote: [],
        resolved: [{ kind: 'resolved', description: '[r0] the route is not registered — src/route.ts' }],
      }),
    });
    const started = await start(deps(scripts), { auditRounds: 0 });
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;

    expect(turns.map((t) => pinOf(t).node).slice(-3)).toEqual(['auditor', 'followUp', 'finalize']);
    expect(runCommits().map((c) => [c.step, c.subject])).toEqual([
      ['waves[0]/units[0]/unitCommit', 'The endpoint'],
      ['closeCommit', `Brief ${BRIEF_PATH} implemented`],
      [STEP_CLOSE, `Close of workflow run ${RUN_ID}`],
    ]);
    expect(fs.readdirSync(path.join(dir, BRIEFS_DIR))).toEqual([BRIEF_PATH]);
    expect(read(BRIEF_FILE)).toBe(IMPLEMENTED_BRIEF);
    const file = runFile();
    expect(file.done).toBe(true);
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes.followUpCommit).toBeUndefined();
    expect(report.decisions.map((d) => String(d))).toEqual([
      expect.stringContaining('the handler is sync'),
      expect.stringContaining('src/route.ts'),
    ]);
  });

  it('[ac:ac-czerwony-check-calosci-nie-pomija-aud] [ac:ac-czerwony-check-calosci-przed-audytem] a red check of the whole reaches the auditor in the same pass, with its error in the prompt; the incomplete verdict starts remedy', async () => {
    let auditorPrompt = '';
    const scripts = happyScripts({
      auditor: (pin, input) => {
        if (!pin.path.startsWith('audit[0]/')) return { verdict: 'complete', findings: [] };
        auditorPrompt = input.prompt;
        return { verdict: 'incomplete', findings: ['[r0] typecheck: error TS2304'] };
      },
      remedy: () => {
        write(dir, 'src/endpoint.ts', 'export const handler = () => 1;\n');
        return { deviations: [] };
      },
    });
    // The unit's check passes, the check of the whole before the first audit fails, the next one passes.
    const started = await start(deps(scripts, [0, 2, 0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).path)).toContain('audit[0]/auditor');
    expect(auditorPrompt).toContain('error TS2304');
    const file = runFile();
    expect(file.nodes['audit[0]/auditChecks']).toMatchObject({ status: 'done', findings: [{ from: 'check', id: 'typecheck', exit: 2 }] });
    expect(file.nodes['audit[0]/auditor']).toMatchObject({ status: 'done' });
    expect(turns.map((t) => pinOf(t).path)).toContain('audit[1]/remedy');
  });

  it('[ac:ac-pusty-plan-fal-konczy-przebieg-brief] [ac:ac-pusty-plan-fal-zostawia-brief-zrodlow] an empty plan ends the run at stopped-at-planner, with no audit and the brief not implemented', async () => {
    const started = await start(deps(happyScripts({ planner: () => ({ waves: [] }) })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).node)).toEqual(['planner']);
    const file = runFile();
    expect(file.endReason).toBe('stopped-at-planner');
    expect(file.nodes.finalize).toBeUndefined();
    expect(read(BRIEF_FILE)).toBe(BRIEF);
    expect(read(BRIEF_FILE)).toContain('implemented: false');
    expect(runCommits().map((c) => c.step)).not.toContain('closeCommit');
  });

  it('[ac:ac-przejscie-fixera-przebiegu-brief-impl-2] a fixer pass that changed nothing goes through the `empty` port of fixCommit straight to checks, with no waiting', async () => {
    const started = await start(deps(happyScripts({ builder: () => ({ deviations: [] }), fixer: () => ({ deviations: [] }) }), [2, 0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).path).slice(0, 5)).toEqual([
      'planner',
      'waves[0]/wavePlanner',
      'waves[0]/units[0]/portions[0]/builder',
      'waves[0]/units[0]/portions[1]/builder',
      'waves[0]/units[0]/fixes[1]/fixer',
    ]);
    const file = runFile();
    expect(file.nodes['waves[0]/units[0]/fixes[1]/fixCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[0]/units[0]/fixes[1]/checks']).toMatchObject({ status: 'done', findings: [] });
    const steps = runCommits().map((c) => c.step);
    expect(steps).not.toContain('waves[0]/units[0]/fixes[1]/fixCommit');
    expect(steps).not.toContain(STEP_WAITING);
  });

  it('[ac:ac-plan-fali-ktory-nie-zmienil-drzewa-pr] a wave plan that changed no tree leaves wavePlanCommit through `empty` and goes on to the units of the wave, with no waiting', async () => {
    const started = await start(deps(happyScripts()));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    // Right after the wave planner the first builder of the wave runs: no gate, no waiting in between.
    expect(turns.map((t) => pinOf(t).path).slice(0, 3)).toEqual(['planner', 'waves[0]/wavePlanner', 'waves[0]/units[0]/portions[0]/builder']);
    const file = runFile();
    expect(file.nodes['waves[0]/wavePlanCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[0]/units[0]/portions[0]/builder']).toMatchObject({ status: 'done' });
    const steps = runCommits().map((c) => c.step);
    expect(steps).not.toContain('waves[0]/wavePlanCommit');
    expect(steps).not.toContain(STEP_WAITING);
    expect(steps[0]).not.toBe('waves[0]/wavePlanCommit');
  });

  it('[section:atirhbai] a wave plan that changed the tree is committed as `Wave plan <wave id> (<run id>)` before the units of the wave', async () => {
    const started = await start(
      deps(
        happyScripts({
          wavePlanner: () => {
            write(dir, 'notes/w1.md', '# w1\n');
            return { units: [UNIT] };
          },
        }),
      ),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const commits = runCommits();
    expect(commits[0]).toMatchObject({ step: 'waves[0]/wavePlanCommit', subject: `Wave plan w1 (${RUN_ID})` });
    expect(commits[0]!.files).toContain('notes/w1.md');
    expect(turns.map((t) => pinOf(t).path).slice(1, 3)).toEqual(['waves[0]/wavePlanner', 'waves[0]/units[0]/portions[0]/builder']);
  });

  it('a unit whose builders changed nothing passes its commit through `empty` to the gates and the audit', async () => {
    const started = await start(deps(happyScripts({ builder: () => ({ deviations: [] }) })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).node)).toEqual(['planner', 'wavePlanner', 'builder', 'builder', 'verifier', 'reviewer', 'auditor', 'finalize']);
    const file = runFile();
    expect(file.nodes['waves[0]/units[0]/unitCommit']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[0]/units[0]/unitGateOn']).toMatchObject({ status: 'done' });
    expect(runCommits().map((c) => c.step)).toEqual(['closeCommit', STEP_CLOSE]);
  });

  it('with gates `unit`, a rejected unit gate ends the run at stopped-at-gate before the audit', async () => {
    const first = await start(deps(happyScripts()), { gates: 'unit' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'unit-gate' });
    const waiting = runFile().waiting!;
    expect(waiting).toMatchObject({ at: 'waves[0]/units[0]/unitGate', reason: 'unit-gate' });
    expect(waiting.question).toContain('Unit `The endpoint` committed. Continue implementing?');
    // 2.1.176 (M66 `g7e2ozoz`): the gate's `waiting` is committed in the stop commit at the gate's path.
    expect(runCommits().map((c) => c.step)).toEqual(['waves[0]/units[0]/unitCommit', 'waves[0]/units[0]/unitGate']);

    const resumed = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'reject' }, deps(happyScripts()));
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    const file = runFile();
    expect(file.endReason).toBe('stopped-at-gate');
    expect(file.nodes['audit[0]/auditor']).toBeUndefined();
    expect(turns.map((t) => pinOf(t).node)).not.toContain('auditor');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
  });
});
