/**
 * 2.1.114 — M66 (Workflow Runs), `wkck84tf` and `4wjznbrz`: every start of a
 * run, new or resumed, makes sure of the run's workflow thread before the
 * first step; the start's answer carries its id (dto
 * `workflow-run-started-response`), the run file never does; every role step
 * runs in a workflow sub-thread of it, with the step pin and background tasks off.
 *
 * The loop runs for real over a temporary git repository and an in-memory
 * thread store; the role turn is a stub that records its order and fails, so
 * the run stops `interrupted` right after the first role step was ordered.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { createWorkflowThread, markWorkflowThreadSettled, type OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import type { ThreadChange } from '../../shared/types.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import {
  ensureWorkflowThread,
  startWorkflowRun,
  WorkflowLoopMemory,
  type WorkflowLoopDeps,
  type WorkflowThreadPort,
} from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_PATH = `${RUN_ID}.json`;
const INPUT = { kind: 'plans', projectId: 'p', path: `${RUN_ID}.md` };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('executor', 'writing'), role('reviewer', 'whole-assessing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

let dir: string;
let db: Database.Database;
let chat: ChatService;
let turns: OpenThreadAndRunTurnInput[];
let announced: Array<{ threadId: string; change: ThreadChange }>;
/** The application clock of the thread store: far ahead, so a settle's `updated_at` is told from a founding's. */
const CLOCK = new Date('2099-01-01T00:00:00.000Z');

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
  };
}

const threads = (): WorkflowThreadPort => ({
  findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
  create: (input) => createWorkflowThread(chat, input),
  markSettled: (threadId) => markWorkflowThreadSettled(chat, threadId),
});

function deps(): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    // Real git: the project has no `commitProject`, so no start commit; a `waiting` is committed (M66 `g7e2ozoz`).
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: threads(),
    // The role turn is ordered, recorded, and fails: the run stops `interrupted`.
    runTurn: async (input) => {
      turns.push(input);
      throw new Error('stub turn: the run stops here');
    },
  };
}

function workflowThreadIds(): string[] {
  return (db.prepare(`SELECT id FROM chat_thread WHERE thread_kind = 'workflow'`).all() as Array<{ id: string }>).map((r) => r.id);
}

function runFileText(): string {
  return fs.readFileSync(path.join(dir, RUNS_DIR, RUN_PATH), 'utf8');
}

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-thread-'));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  gitIn('add', 'README.md');
  gitIn('-c', 'user.email=t@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', 'initial');
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  chat = new ChatService(db, undefined, undefined, () => CLOCK);
  turns = [];
  announced = [];
  // As `ProjectContext` wires it: the announcer broadcasts to the project room.
  chat.setThreadAnnouncer((threadId, change) => announced.push({ threadId, change }));
});

afterEach(() => {
  resetLoopLocksForTests();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the workflow thread of a run (M66 wkck84tf)', () => {
  it('[ac:ac-start-nowego-przebiegu-zaklada-watek] [entity:workflow-run-started-response] a new run founds its workflow thread with the run pin before the first step, and the start answers its id', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    // Made sure of before the loop's first step: no role turn was ordered yet.
    expect(turns).toEqual([]);
    expect(started.threadId).toEqual(expect.any(String));
    expect(workflowThreadIds()).toEqual([started.threadId]);
    expect(chat.getThreadKind(started.threadId)).toBe('workflow');
    expect(chat.getWorkflowRunPin(started.threadId)).toEqual({ runPath: RUN_PATH, workflow: 'demo-flow', input: INPUT });
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
  });

  it('[ac:ac-wznowienie-przebiegu-ktory-ma-watek-w] a resume finds the workflow thread by its run pin and founds none', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    await first.run;
    const resumed = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    expect(resumed.threadId).toBe(first.threadId);
    expect(workflowThreadIds()).toEqual([first.threadId]);
    await resumed.run;
  });

  it('[ac:ac-wznowienie-przebiegu-bez-watku-workfl] a resume of a run without a workflow thread on this machine founds a new one with the run pin', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    await first.run;
    // The thread is gone (deleted, or the run came from another machine).
    db.prepare('DELETE FROM chat_thread WHERE id = ?').run(first.threadId);
    expect(workflowThreadIds()).toEqual([]);
    const resumed = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    expect(resumed.threadId).not.toBe(first.threadId);
    expect(workflowThreadIds()).toEqual([resumed.threadId]);
    expect(chat.getWorkflowRunPin(resumed.threadId)).toEqual({ runPath: RUN_PATH, workflow: 'demo-flow', input: INPUT });
    await resumed.run;
  });

  it('[ac:ac-plik-przebiegu-nie-zawiera-identyfika] the run file carries no thread id', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    await started.run;
    const text = runFileText();
    expect(text).not.toContain(started.threadId);
    expect(Object.keys(JSON.parse(text) as Record<string, unknown>)).not.toContain('threadId');
  });
});

describe('the role steps run in workflow sub-threads (M66 4wjznbrz)', () => {
  it('[ac:ac-watek-roli-ma-workflow-step-pin-z-run] [ac:ac-watek-roli-nie-uruchamia-zadan-w-tle] the role thread is founded under the run\'s workflow thread, with the step pin and background tasks off', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    await started.run;
    expect(turns).toHaveLength(1);
    const [turn] = turns;
    expect(turn!.thread).toMatchObject({
      contextType: 'chat',
      parentThreadId: started.threadId,
      workflowStepPin: { runPath: RUN_PATH, node: 'work', path: 'work' },
    });
    expect(turn!.disableBackgroundTasks).toBe(true);
  });
});

describe('a role question in the turn (M66 4wjznbrz, 2cfcivj6)', () => {
  const QUESTION = 'Which module goes first?';

  it('the turn ends on the question: no nudge, and the run waits role-question with the question', async () => {
    let asked = 0;
    const d: WorkflowLoopDeps = {
      ...deps(),
      // The role asks once: the server turn aborted it and reports the question.
      runTurn: async (input) => {
        turns.push(input);
        asked++;
        return { threadId: `sub-${asked}`, outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' }, question: QUESTION };
      },
    };
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, d);
    await expect(started.run).resolves.toMatchObject({ state: 'waiting', reason: 'role-question' });
    // One turn, never a nudge; every role turn asks the question to end it.
    expect(turns).toHaveLength(1);
    expect(turns[0]!.endTurnOnQuestion).toBe(true);
    const file = JSON.parse(runFileText()) as { waiting: { reason: string; question: string; at: string } };
    expect(file.waiting).toMatchObject({ reason: 'role-question', question: QUESTION, at: 'work' });
  });

  it('the answer runs the step again in a fresh sub-thread, with the question and the answer as its instruction', async () => {
    const first = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      {
        ...deps(),
        runTurn: async (input) => {
          turns.push(input);
          return { threadId: 'sub-asking', outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' }, question: QUESTION };
        },
      },
    );
    await first.run;
    turns = [];
    const resumed = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: 'M05 first' }, deps());
    await resumed.run;
    expect(turns).toHaveLength(1);
    const [turn] = turns;
    // A fresh sub-thread of the same workflow thread, never the one that asked.
    expect(turn!.thread).toMatchObject({ parentThreadId: first.threadId, workflowStepPin: { runPath: RUN_PATH, node: 'work', path: 'work' } });
    expect(turn!.prompt).toContain(QUESTION);
    expect(turn!.prompt).toContain('M05 first');
    const file = JSON.parse(runFileText()) as { decisions: Array<Record<string, unknown>> };
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'role-question', question: QUESTION, answer: 'M05 first' })]);
  });
});

describe('the workflow thread settles when the run leaves running (M66 wkck84tf, M05 64bwom2r)', () => {
  const askingTurn: WorkflowLoopDeps['runTurn'] = async (input) => {
    turns.push(input);
    return { threadId: 'sub-asking', outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' }, question: 'Which first?' };
  };
  const settledAt = (threadId: string) =>
    (db.prepare(`SELECT last_settled_at FROM chat_thread WHERE id = ?`).get(threadId) as { last_settled_at: string | null }).last_settled_at;

  it('[ac:ac-watek-przebiegu-workflow-wystartowane] founding the workflow thread announces created in the project room', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    expect(announced[0]).toEqual({ threadId: started.threadId, change: 'created' });
    await started.run;
  });

  it('[ac:ac-przejscie-przebiegu-workflow-w-stan-w] a run going waiting leaves its thread row with hasUnread: true and announces turn-settled', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, { ...deps(), runTurn: askingTurn });
    await expect(started.run).resolves.toMatchObject({ state: 'waiting' });
    expect(settledAt(started.threadId)).toBe(CLOCK.toISOString());
    const row = chat.listThreads().find((t) => t.id === started.threadId);
    expect(row).toMatchObject({ kind: 'workflow', hasUnread: true, isLive: false });
    const changes = announced.filter((a) => a.threadId === started.threadId).map((a) => a.change);
    expect(changes[0]).toBe('created');
    expect(changes.at(-1)).toBe('turn-settled');
    expect(changes.filter((c) => c === 'turn-settled')).toHaveLength(1);
  });

  it('[ac:ac-przejscie-przebiegu-workflow-w-stan-w-2] a run going waiting moves its thread to the top of the thread list', async () => {
    const other = chat.createThread('later conversation', { contextType: 'chat' });
    db.prepare(`UPDATE chat_thread SET updated_at = '2098-01-01 00:00:00' WHERE id = ?`).run(other.id);
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, { ...deps(), runTurn: askingTurn });
    // Founded with the store's `now`, the workflow thread sorts below `other` until it settles.
    expect(chat.getThreadMeta(started.threadId)!.updatedAt < '2098').toBe(true);
    await started.run;
    expect(chat.listThreads().map((t) => t.id)).toEqual([started.threadId, other.id]);
  });

  it('a run going interrupted settles its thread too', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(settledAt(started.threadId)).toBe(CLOCK.toISOString());
    expect(announced).toContainEqual({ threadId: started.threadId, change: 'turn-settled' });
  });

  it('a failing settle is logged and the run still resolves', async () => {
    const logged: string[] = [];
    const d: WorkflowLoopDeps = {
      ...deps(),
      workflowThreads: { ...threads(), markSettled: () => { throw new Error('boom'); } },
      log: (message) => logged.push(message),
    };
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: 'demo-flow', input: INPUT }, d);
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(logged.some((m) => m.includes('settled'))).toBe(true);
  });

  it('markWorkflowThreadSettled: a deleted thread is a no-op, an agent thread is refused', () => {
    expect(() => markWorkflowThreadSettled(chat, 'ghost')).not.toThrow();
    const agent = chat.createThread('conversation', { contextType: 'chat' });
    expect(() => markWorkflowThreadSettled(chat, agent.id)).toThrow(/not a workflow thread/);
    expect(announced.map((a) => a.change)).toEqual(['created']);
  });
});

describe('ensureWorkflowThread', () => {
  const admitted = (id = RUN_ID) => ({
    file: newWorkflowRunFile({ id, workflowProject: 'demo-flow', input: INPUT, createdBy: 'user', baseSha: 'a'.repeat(40), settings: {} }),
  });

  it('founds a thread once per run, then finds it; another run gets its own', () => {
    const a = ensureWorkflowThread(threads(), admitted());
    expect(ensureWorkflowThread(threads(), admitted())).toBe(a);
    const b = ensureWorkflowThread(threads(), admitted('r2'));
    expect(b).not.toBe(a);
    expect(chat.findWorkflowThreadByRunPath('r2.json')).toBe(b);
    expect(chat.findWorkflowThreadByRunPath('r3.json')).toBeNull();
  });

  it('an agent thread is never taken for a workflow thread', () => {
    chat.createThread('conversation', { contextType: 'chat' });
    expect(chat.findWorkflowThreadByRunPath(RUN_PATH)).toBeNull();
  });
});
