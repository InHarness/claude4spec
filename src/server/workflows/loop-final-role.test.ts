/**
 * 2.1.122 — M66 (Workflow Runs) `st109le9`, `qkwk4tui`, `2cfcivj6`, as M65 `zz8f1kjj` uses them:
 *  - the whole assessment that led on ends with its own commit (`wholeAssessmentCommit`, the node
 *    `auditCommit` of `brief-implementation`);
 *  - the context agent that closes the work (`closing.finalRole`, the node `finalize`) runs after
 *    the verdict that lets it, its change enters the close commit under the declaration's subject
 *    (the node `closeCommit`); an operation it did not do is `waiting: no-changes`;
 *  - the run ends with the declaration's `endReason` (`incomplete`), and a rejected gate ends it
 *    with `endReason: stopped-at-gate`.
 *
 * The loop runs for real over a temporary code repository with real git and an in-memory thread
 * store; the role turns are stubs.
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
import { STEP_PLAN, STEP_WHOLE, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { gateAnswerPort, isGateRejection, startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const BRIEF = 'b.md';
const INPUT = { kind: 'brief', projectId: 'codebase-app', path: BRIEF };

const role = (name: string, kind: WorkflowRole['kind'], verdicts: WorkflowRole['verdicts'] = null): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts,
});

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let results: PendingWorkflowResults;
let turns: string[];
let verdict: 'complete' | 'incomplete';
let finalizeMarks: boolean;

const marked = () => fs.readFileSync(path.join(codeRepo, BRIEF), 'utf8').includes('implemented: true');
const verdictOf = (file: WorkflowRunFile) => (file.wholeResult as { verdict?: string } | null | undefined)?.verdict;

const DECL: WorkflowDeclaration = {
  workflow: { name: 'brief-flow', input: { kind: 'brief', project: 'current' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [
    role('planner', 'planning'),
    role('builder', 'writing'),
    role('auditor', 'whole-assessing', { complete: 'next', incomplete: 'next' }),
    role('finalize', 'writing'),
  ],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: {
    checksKey: null,
    stepAssessments: [],
    wholeAssessment: { role: 'auditor' },
    maxRoundsKey: 'demo.maxRounds',
    gatesKey: 'demo.gates',
    wholeAssessmentCommit: { subject: (file) => `Audit ${file.id}` },
  },
  commitScope: { paths: { kind: 'whole-tree' }, subject: (_file, stepId) => `step ${stepId}`, beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: {
    done: () => true,
    actions: [],
    finalRole: {
      role: 'finalize',
      when: (file) => verdictOf(file) === 'complete',
      done: () => marked(),
      question: (file) => `finalize did not mark ${file.input.path}`,
    },
    subject: (file) => (verdictOf(file) === 'complete' && !file.endReason ? `Brief ${file.input.path} implemented` : `Close of workflow run ${file.id}`),
    endReason: (file) => (verdictOf(file) === 'incomplete' ? 'incomplete' : null),
  },
  report: stepResultsReport,
  settingsFields: [],
};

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

function deps(): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
    },
    runTurn: async (input) => {
      const pin = (input.thread as { workflowStepPin?: { role: string; stepId?: string } }).workflowStepPin;
      const name = pin?.role ?? 'nudge';
      turns.push(name);
      const threadId = `sub-${turns.length}`;
      if (name === 'builder') {
        fs.writeFileSync(path.join(codeRepo, `${pin?.stepId ?? 'x'}.ts`), `export const turn = ${turns.length};\n`);
        results.submit(threadId, { role: 'builder', result: { status: 'finished' }, status: 'finished' });
      } else if (name === 'auditor') {
        const findings = verdict === 'complete' ? [] : ['the endpoint is missing'];
        results.submit(threadId, { role: 'auditor', result: { verdict, findings }, verdict, findings });
      } else if (name === 'finalize') {
        if (finalizeMarks) fs.writeFileSync(path.join(codeRepo, BRIEF), '---\nimplemented: true\n---\n# Brief\n');
        results.submit(threadId, { role: 'finalize', result: { status: 'finished' }, status: 'finished' });
      }
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

/** A planned run, its plan committed: the steps `ids`, `pending`. */
function plannedRun(ids: string[], settings: Record<string, unknown> = {}): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { 'demo.maxRounds': 3, ...settings },
  });
  file.steps = ids.map((id) => ({ id, fields: {}, status: 'pending' as const, round: 0, baseSha: null, result: null, findings: [] }));
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
}

const subjects = () => gitIn('log', '--format=%s').trim().split('\n');
const commitOf = (grep: string) => gitIn('log', '--format=%H', `--grep=${grep}`).trim().split('\n')[0]!;
const filesOf = (sha: string) => gitIn('show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-final-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, BRIEF), '---\nimplemented: false\n---\n# Brief\n');
  gitIn('add', BRIEF);
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  results = new PendingWorkflowResults();
  turns = [];
  verdict = 'complete';
  finalizeMarks = true;
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the whole assessment commit, the closing context agent and the end reason (M66 st109le9, M65 zz8f1kjj)', () => {
  it('[ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-flaga-implemented-postawiona-przez-au] complete: Audit commit, then the agent finalize, its flag in the commit `Brief <path> implemented`', async () => {
    plannedRun(['s1']);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder', 'auditor', 'finalize']);

    expect(subjects().slice(0, 3)).toEqual([`Brief ${BRIEF} implemented`, `Audit ${RUN_ID}`, 'step s1']);
    const audit = commitOf(`${TRAILER_STEP}: ${STEP_WHOLE}`);
    expect(filesOf(audit)).toEqual([`${RUNS_DIR}/${RUN_ID}.json`]);
    const close = commitOf(`${TRAILER_DONE}: true`);
    expect(filesOf(close)).toContain(BRIEF);
    expect(gitIn('show', `${close}:${BRIEF}`)).toContain('implemented: true');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason ?? null).toBeNull();
  });

  it('[ac:ac-przebieg-brief-implementation-z-werdy] [ac:ac-werdykt-incomplete-roli-auditor-zosta] incomplete: no finalize, the brief stays pending, the run ends with endReason incomplete', async () => {
    verdict = 'incomplete';
    plannedRun(['s1']);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder', 'auditor']);
    expect(subjects()[0]).toBe(`Close of workflow run ${RUN_ID}`);
    expect(marked()).toBe(false);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('incomplete');
    expect(JSON.parse(gitIn('show', `HEAD:${RUNS_DIR}/${RUN_ID}.json`)).endReason).toBe('incomplete');
  });

  it('[ac:ac-wezel-finalize-ktory-nie-oznaczyl-bri] a finalize that did not mark the brief is waiting: no-changes; the answer runs it again and the run closes', async () => {
    finalizeMarks = false;
    plannedRun(['s1']);
    const first = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    expect(turns).toEqual(['builder', 'auditor', 'finalize']);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.done).toBe(false);

    // The auditor does not run again: its commit is in history.
    finalizeMarks = true;
    const second = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'call mark_brief_implemented' }, deps());
    await expect(second.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder', 'auditor', 'finalize', 'finalize']);
    expect(subjects()[0]).toBe(`Brief ${BRIEF} implemented`);
  });

  it('[ac:ac-odrzucenie-bramki-przebiegu-brief-imp] [ac:ac-przy-implementation-gates-unit-przebi-2] a rejected gate ends the run done with endReason stopped-at-gate; an approved one goes on', async () => {
    plannedRun(['s1', 's2'], { 'demo.gates': 'krok' });
    const first = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(turns).toEqual(['builder']);

    const second = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'Reject.' }, deps());
    await expect(second.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('stopped-at-gate');
    expect(file.steps.map((s) => ('status' in s ? s.status : null))).toEqual(['committed', 'pending']);
    expect(subjects()[0]).toBe(`Close of workflow run ${RUN_ID}`);
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_DONE}: true`);
    expect(marked()).toBe(false);
  });

  it('[section:2cfcivj6] the first word of an answer picks the gate\'s port; an answer that is neither is no port', () => {
    for (const a of ['reject', 'Reject.', ' stop ', 'nie', 'odrzuć', 'Nie, zatrzymaj przebieg', 'no, stop here please']) {
      expect(gateAnswerPort(a)).toBe('reject');
      expect(isGateRejection(a)).toBe(true);
    }
    for (const a of ['approve', 'go on', 'yes', 'Tak, dalej', 'continue, but do not reject the next one']) expect(gateAnswerPort(a)).toBe('approve');
    for (const a of ['', 'M05 first', 'hmm, not sure']) expect(gateAnswerPort(a)).toBeNull();
  });

  it('[ac:ac-odrzucenie-bramki-przebiegu-brief-imp] the gate\'s question names both answers, and a refusal in a sentence ends the run', async () => {
    plannedRun(['s1', 's2'], { 'demo.gates': 'krok' });
    const first = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    const question = readWorkflowRunFile(runsRootAbs(), RUN_ID)!.waiting!.question;
    expect(question).toContain('`approve`');
    expect(question).toContain('`reject`');

    const second = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'Nie, zatrzymaj przebieg' }, deps());
    await expect(second.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder']);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.endReason).toBe('stopped-at-gate');
  });

  it('[section:2cfcivj6] an answer that neither approves nor rejects asks the gate again instead of going on', async () => {
    plannedRun(['s1', 's2'], { 'demo.gates': 'krok' });
    const first = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });

    const unclear = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'hmm, not sure' }, deps());
    await expect(unclear.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file.waiting).toMatchObject({ reason: 'gate', at: { step: 's1' } });
    expect(file.waiting!.question).toMatch(/^The answer "hmm, not sure" neither approves nor rejects the gate\. /);
    expect(file.waiting!.question).toContain('`reject`');

    const approved = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'approve' }, deps());
    await expect(approved.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder', 'builder', 'auditor', 'finalize']);
  });
});
