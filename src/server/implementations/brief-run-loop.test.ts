/**
 * 2.1.130 — M65 (Brief Implementation Template) on the graph executor (M66):
 * the loop of fixes and the gates of the template `brief-implementation`,
 * run from an imported, released Workflow project (M66 `qeq2ri25`: the graph,
 * loops as containers; `84y3pgo2`: settings in the description, values at start).
 *
 *  - a verifier that keeps answering `gaps` repeats the loop `fixes` until
 *    `maxRounds` repeats; the next repeat leaves through `exhausted`, which has
 *    no edge, so the run waits `max-rounds` and the unit is not committed
 *    (AC `ac-gdy-petla-poprawek-unitu-przebiegu-wo`);
 *  - with `gates: wave` the run waits `wave-gate` after the commit of every
 *    wave (AC `ac-przy-ustawieniu-gates-wave-przebieg-w`);
 *  - with `gates: unit` an approved unit gate resumes the run at the next unit,
 *    without running the committed one again
 *    (AC `ac-zatwierdzenie-bramki-unitu-przebiegu`);
 *  - with a command set without commands of kind `check` the node `checks`
 *    leaves through `pass` and the unit goes from the builder's portions
 *    straight to the verifier (AC `ac-przy-zestawie-przebiegu-bez-komend-ro`).
 *
 *  - on a host without bubblewrap or seatbelt (an architecture without a native
 *    sandbox) the node `planner` — row `code_reader`, base on the deny-list —
 *    runs as a turn ordered by the server process through the real gates and
 *    hands its result, so the run does not wait `no-valid-result`
 *    (AC `ac-wezel-planner-przebiegu-brief-impleme`, M05 `gb3hn349`).
 *
 * Real git over temporary repositories; the agent turns are stubs that hand
 * their results through `submit_result`'s validation against the template's
 * result schemas — except the planner turn of the sandbox test, which runs the
 * real `openThreadAndRunTurn` → `runAgentTurn` over a scripted adapter; the
 * check runner is a stub that always passes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { STEP_CLOSE, type WorkflowRunFile, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate } from '../workflow-templates/workflow-templates.js';
import type { CheckRunResult, RunCheckOptions } from '../workflows/check-runner.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { readWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowDescriptionSource } from '../workflows/workflow-candidates.js';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/chat-context.js';
import { createWorkflowThread, openThreadAndRunTurn } from '../services/server-turn.js';
import type { AgentTurnDeps } from '../routes/agent-turn.js';
import BRIEF_IMPLEMENTATION_TEMPLATE from './brief-implementation.json' with { type: 'json' };

/**
 * The scripted adapter and config of the sandbox test (M05 `gb3hn349`). Inert
 * by default: the other tests never reach `runAgentTurn`, and `agent` undefined
 * leaves the config as read.
 */
const hoisted = vi.hoisted(() => ({
  events: [] as Array<Record<string, unknown>>,
  executes: [] as Array<Record<string, unknown>>,
  /** Runs inside `execute`, before any event — the agent's own tool calls. */
  onExecute: null as ((opts: Record<string, unknown>) => void) | null,
  agent: undefined as { disallowedPaths?: string[] } | undefined,
  /** Overrides the static `pathScope` capability; null = the library's own. */
  pathScopeCapability: null as boolean | null,
  aborts: 0,
}));

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  return {
    ...actual,
    architectureCapabilities: (arch: Parameters<typeof actual.architectureCapabilities>[0]) => ({
      ...actual.architectureCapabilities(arch),
      ...(hoisted.pathScopeCapability != null ? { pathScope: hoisted.pathScopeCapability } : {}),
    }),
    createAdapter: () => ({
      abort: () => {
        hoisted.aborts += 1;
      },
      execute: async function* execute(opts: Record<string, unknown>) {
        hoisted.executes.push(opts);
        hoisted.onExecute?.(opts);
        for (const e of hoisted.events) yield e;
      },
    }),
  };
});

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return {
    ...actual,
    readConfig: (cwd: string) => {
      const cfg = actual.readConfig(cwd);
      return { ...cfg, agent: { ...cfg.agent, ...hoisted.agent } };
    },
  };
});

const WORKFLOW_PROJECT = 'brief-implementation';
const RELEASE = '1.0.0';
const CODEBASE_ID = 'codebase-app';
const RUNS_DIR = '.claude4spec/workflow-runs';
const BRIEFS_DIR = '.claude4spec/briefs';
const BRIEF_PATH = 'b1.md';
const BRIEF_FILE = `${BRIEFS_DIR}/${BRIEF_PATH}`;
const RUN_ID = 'b1';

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

const TYPECHECK = { id: 'typecheck', kind: 'check', run: 'npm run typecheck', timeoutSeconds: 60 };

/** A unit of the plan with one portion. */
const unit = (id: string, title: string) => ({
  id,
  title,
  goal: `${title} works`,
  dependsOn: [],
  read: [{ project: 'app-spec', release: '2.1.130', page: 'pages/m10.md', anchor: 'aaaaaaaa' }],
  portions: [{ id: `${id}-p1`, scope: title }],
});

let dir: string;
let wfDir: string;
let markerSha: string;
let turns: OpenThreadAndRunTurnInput[];
let results: PendingWorkflowResults;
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

/** The Workflow project: the template imported, committed and released. */
async function releasedWorkflowProject(): Promise<void> {
  initRepo(wfDir);
  await importWorkflowTemplate(wfDir, workflowRoot(), WORKFLOW_PROJECT);
  git(wfDir, 'add', '-A');
  git(wfDir, 'commit', '-q', '-m', `Release ${RELEASE}`);
  markerSha = git(wfDir, 'rev-parse', 'HEAD').trim();
  // The working tree moves on after the release: a run must not read it.
  write(wfDir, path.posix.join(workflowRoot().dir, workflowDescriptionFileName()), '{ "$schema": "c4s-workflow/1" }\n');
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
    readReleaseFile: async (_release: unknown, _rootId: string, fileName: string) => ({
      kind: 'ok',
      content: git(wfDir, 'show', `${markerSha}:${path.posix.join(workflowRoot().dir, fileName)}`),
      truncated: false,
    }),
  } as unknown as ReleaseService;
}

/** The Codebase project the run starts in; by default its registry has one check. */
function project(commands: unknown[] = [TYPECHECK]): WorkflowStartProject {
  const all = [
    { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR },
    { id: 'briefs', kind: 'briefs', dir: BRIEFS_DIR },
  ];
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
    readCommands: () => commands as ReturnType<WorkflowStartProject['readCommands']>,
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

type AgentScript = (pin: WorkflowStepPin) => Record<string, unknown>;

function deps(scripts: Record<string, AgentScript>): WorkflowLoopDeps {
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    log: () => undefined,
    runCheck: async (check: ImplementationCheck, _opts: RunCheckOptions): Promise<CheckRunResult> => {
      ran.push(check.name);
      return { name: check.name, exitCode: 0, timedOut: false, output: 'ok', truncated: false, durationMs: 1 };
    },
    runTurn: async (input): Promise<OpenThreadAndRunTurnResult> => {
      turns.push(input);
      const threadId = `sub-${turns.length}`;
      const pin = (input.thread as unknown as { workflowStepPin?: WorkflowStepPin }).workflowStepPin;
      if (!pin) throw new Error('a nudge is not expected: every stub submits in its first turn');
      const script = scripts[pin.node];
      if (!script) throw new Error(`no stub for node ${pin.node}`);
      const answer = submitWorkflowResult(threadId, workflowPinKey(dir, pin), { status: 'finished', ...script(pin) }, results);
      expect(answer, `${pin.path} submit_result`).toEqual({ accepted: true });
      return { threadId, outcome: { status: 'completed' } } as OpenThreadAndRunTurnResult;
    },
  };
}

/** A wave of the test: what the run planner hands for it, and the units its wave planner hands. */
type TestWave = { id: string; title: string; units: unknown[] };

/** The run planner's waves: each with its goal and scope, without units (M65 `atirhbai`). */
const plannedWaves = (waves: TestWave[]) =>
  waves.map((w) => ({ id: w.id, title: w.title, goal: `${w.title} is done`, scope: { sections: [], criteria: [], entities: [] } }));

/** The units the wave planner of the wave at `waves[<i>]/wavePlanner` hands. */
const unitsOfWave = (waves: TestWave[], pin: WorkflowStepPin) => {
  const i = Number(/^waves\[(\d+)\]/.exec(pin.path)?.[1]);
  return waves[i]!.units;
};

/** Every builder writes a file of its own instance, so every unit commit has a change; everyone approves. */
function scripts(waves: TestWave[], over: Record<string, AgentScript> = {}): Record<string, AgentScript> {
  return {
    planner: () => ({ waves: plannedWaves(waves) }),
    wavePlanner: (pin) => ({ units: unitsOfWave(waves, pin) }),
    builder: (pin) => {
      write(dir, `src/${pin.path.replace(/[^a-z0-9]+/gi, '_')}.ts`, 'export const x = 1;\n');
      return { deviations: [] };
    },
    fixer: () => ({ deviations: [] }),
    verifier: () => ({ verdict: 'covered', findings: [] }),
    reviewer: () => ({ verdict: 'approve', findings: [] }),
    auditor: () => ({ verdict: 'complete', findings: [] }),
    finalize: () => {
      write(dir, BRIEF_FILE, IMPLEMENTED_BRIEF);
      return {};
    },
    ...over,
  };
}

const start = (d: WorkflowLoopDeps, settings: Record<string, unknown>, commands?: unknown[]) =>
  startWorkflowRun(project(commands), { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: CODEBASE_ID, path: BRIEF_PATH }, settings }, d);

const resume = (d: WorkflowLoopDeps, answer: string) => startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer }, d);

/** The `Workflow-Step` trailers of the run's commits, oldest first. */
function runSteps(): string[] {
  const shas = git(dir, 'log', '--reverse', '--format=%H', `--grep=${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`).trim().split('\n').filter(Boolean);
  return shas.map((sha) => new RegExp(`${TRAILER_STEP}: (.+)`).exec(git(dir, 'log', '-1', '--format=%B', sha))?.[1]?.trim() ?? '');
}

const paths = (from = 0) => turns.slice(from).map((t) => (t.thread as unknown as { workflowStepPin: WorkflowStepPin }).workflowStepPin.path);
const runFile = () => readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID) as WorkflowRunFile;

beforeEach(async () => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-run-loop-'));
  wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-run-loop-wf-'));
  initRepo(dir);
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  write(dir, BRIEF_FILE, BRIEF);
  write(dir, 'README.md', '# code\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  await releasedWorkflowProject();
  turns = [];
  ran = [];
  results = new PendingWorkflowResults();
});

afterEach(() => {
  hoisted.events = [];
  hoisted.executes = [];
  hoisted.onExecute = null;
  hoisted.agent = undefined;
  hoisted.pathScopeCapability = null;
  hoisted.aborts = 0;
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(wfDir, { recursive: true, force: true });
});

describe('the loop of fixes of brief-implementation (M65, M66 qeq2ri25, 84y3pgo2)', () => {
  it('[ac:ac-gdy-petla-poprawek-unitu-przebiegu-wo] a verifier that keeps answering gaps: after maxRounds repeats the run waits max-rounds and the unit is not committed', async () => {
    const waves = [{ id: 'w1', title: 'Wave one', units: [unit('u1', 'The endpoint')] }];
    const started = await start(deps(scripts(waves, { verifier: () => ({ verdict: 'gaps', findings: ['the route is missing'] }) })), { maxRounds: 2 });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });

    // The first pass and maxRounds (2) repeats, each with the fixer; no third repeat, no reviewer.
    expect(paths()).toEqual([
      'planner',
      'waves[0]/wavePlanner',
      'waves[0]/units[0]/portions[0]/builder',
      'waves[0]/units[0]/fixes[0]/verifier',
      'waves[0]/units[0]/fixes[1]/fixer',
      'waves[0]/units[0]/fixes[1]/verifier',
      'waves[0]/units[0]/fixes[2]/fixer',
      'waves[0]/units[0]/fixes[2]/verifier',
    ]);
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck']);
    // The fixer of a repeat reads the verifier's findings of the pass before.
    expect(turns[4]!.prompt).toContain('the route is missing');

    const file = runFile();
    expect(file.settings).toMatchObject({ maxRounds: 2 });
    expect(file.waiting).toMatchObject({ at: 'waves[0]/units[0]/fixes', reason: 'max-rounds' });
    expect(file.nodes['waves[0]/units[0]/fixes']).toMatchObject({ round: 2, repeats: 2 });
    expect(file.nodes['waves[0]/units[0]/fixes[3]/fixer']).toBeUndefined();
    expect(file.nodes['waves[0]/units[0]/unitCommit']).toBeUndefined();
    expect(file.done).not.toBe(true);
    const steps = runSteps();
    expect(steps).not.toContain('waves[0]/units[0]/unitCommit');
    // The first fixer pass ends in its own commit (carrying the builder's work); the second changed nothing.
    expect(steps).toContain('waves[0]/units[0]/fixes[1]/fixCommit');
    expect(steps).not.toContain('waves[0]/units[0]/fixes[2]/fixCommit');
    // 2.1.176 (M66 `g7e2ozoz`): the stop commit of the `waiting` carries `C4s-Step` with its path `at`.
    expect(steps.at(-1)).toBe('waves[0]/units[0]/fixes');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
  });
});

describe('the checks of brief-implementation (M65, M66 qeq2ri25)', () => {
  it('[ac:ac-przy-zestawie-przebiegu-bez-komend-ro] with a command set without commands of kind check the unit goes from the builder portions straight to the verifier', async () => {
    const waves = [{ id: 'w1', title: 'Wave one', units: [unit('u1', 'The endpoint')] }];
    const commands = [{ id: 'dev', kind: 'other', run: 'npm run dev', timeoutSeconds: 60 }];
    const started = await start(deps(scripts(waves)), {}, commands);
    await expect(started.run).resolves.toEqual({ state: 'done' });

    // No check runs; the node checks passes and the verifier follows the builder at once.
    expect(ran).toEqual([]);
    expect(paths().slice(0, 4)).toEqual(['planner', 'waves[0]/wavePlanner', 'waves[0]/units[0]/portions[0]/builder', 'waves[0]/units[0]/fixes[0]/verifier']);
    expect(paths()).not.toContain('waves[0]/units[0]/fixes[1]/fixer');
    const file = runFile();
    expect(file.nodes['waves[0]/units[0]/fixes[0]/checks']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[0]/units[0]/fixes[0]/checks']?.findings ?? []).toEqual([]);
    expect(file.waiting ?? null).toBeNull();
    expect(file.done).toBe(true);
    expect(runSteps()).toContain('waves[0]/units[0]/unitCommit');
  });
});

describe('the gates of brief-implementation (M65, M66 84y3pgo2)', () => {
  it('[ac:ac-przy-ustawieniu-gates-wave-przebieg-w] with gates wave the run waits wave-gate after the commit of every wave, and an approval goes on to the next wave', async () => {
    const waves = [
      { id: 'w1', title: 'Wave one', units: [unit('u1', 'The endpoint')] },
      { id: 'w2', title: 'Wave two', units: [unit('u2', 'The route')] },
    ];
    const first = await start(deps(scripts(waves)), { gates: 'wave' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'wave-gate' });
    expect(paths()).toEqual([
      'planner',
      'waves[0]/wavePlanner',
      'waves[0]/units[0]/portions[0]/builder',
      'waves[0]/units[0]/fixes[0]/verifier',
      'waves[0]/units[0]/fixes[0]/reviewer',
    ]);
    let waiting = runFile().waiting!;
    expect(waiting).toMatchObject({ at: 'waves[0]/waveGate', reason: 'wave-gate' });
    expect(waiting.question).toContain('Wave `Wave one` committed. Continue implementing?');
    // The wave's commit comes before the wait; with gates wave no unit gate waits.
    expect(runSteps()).toEqual(['waves[0]/units[0]/unitCommit', 'waves[0]/waveGate']);
    expect(runFile().nodes['waves[0]/units[0]/unitGate']).toBeUndefined();

    const before = turns.length;
    const second = await resume(deps(scripts(waves)), 'approve');
    await expect(second.run).resolves.toEqual({ state: 'waiting', reason: 'wave-gate' });
    expect(paths(before)).toEqual([
      'waves[1]/wavePlanner',
      'waves[1]/units[0]/portions[0]/builder',
      'waves[1]/units[0]/fixes[0]/verifier',
      'waves[1]/units[0]/fixes[0]/reviewer',
    ]);
    waiting = runFile().waiting!;
    expect(waiting).toMatchObject({ at: 'waves[1]/waveGate', reason: 'wave-gate' });
    expect(waiting.question).toContain('Wave `Wave two` committed. Continue implementing?');
    expect(runSteps().slice(-2)).toEqual(['waves[1]/units[0]/unitCommit', 'waves[1]/waveGate']);

    const last = await resume(deps(scripts(waves)), 'approve');
    await expect(last.run).resolves.toEqual({ state: 'done' });
    expect(paths().slice(-2)).toEqual(['audit[0]/auditor', 'finalize']);
    const file = runFile();
    expect(file.done).toBe(true);
    expect(file.endReason ?? null).toBeNull();
    expect(file.nodes['waves[0]/waveGate']).toMatchObject({ status: 'done' });
    expect(file.nodes['waves[1]/waveGate']).toMatchObject({ status: 'done' });
    expect(runSteps().slice(-2)).toEqual(['closeCommit', STEP_CLOSE]);
  });

  it('[ac:ac-zatwierdzenie-bramki-unitu-przebiegu] with gates unit an approved unit gate resumes the run at the next unit, without running the committed unit again', async () => {
    const waves = [{ id: 'w1', title: 'Wave one', units: [unit('u1', 'The endpoint'), unit('u2', 'The route')] }];
    const first = await start(deps(scripts(waves)), { gates: 'unit' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'unit-gate' });
    expect(runFile().waiting).toMatchObject({ at: 'waves[0]/units[0]/unitGate', reason: 'unit-gate' });
    expect(runSteps()).toEqual(['waves[0]/units[0]/unitCommit', 'waves[0]/units[0]/unitGate']);

    const before = turns.length;
    const second = await resume(deps(scripts(waves)), 'approve');
    await expect(second.run).resolves.toEqual({ state: 'waiting', reason: 'unit-gate' });
    // The first agent after the approval is the builder of the next unit; the planner and unit u1 do not run again.
    expect(paths(before)).toEqual([
      'waves[0]/units[1]/portions[0]/builder',
      'waves[0]/units[1]/fixes[0]/verifier',
      'waves[0]/units[1]/fixes[0]/reviewer',
    ]);
    const waiting = runFile().waiting!;
    expect(waiting).toMatchObject({ at: 'waves[0]/units[1]/unitGate', reason: 'unit-gate' });
    expect(waiting.question).toContain('Unit `The route` committed. Continue implementing?');
    expect(runFile().nodes['waves[0]/units[0]/unitGate']).toMatchObject({ status: 'done' });
    expect(runSteps().filter((s) => s === 'waves[0]/units[0]/unitCommit')).toHaveLength(1);
    expect(runSteps().slice(-2)).toEqual(['waves[0]/units[1]/unitCommit', 'waves[0]/units[1]/unitGate']);

    const last = await resume(deps(scripts(waves)), 'approve');
    await expect(last.run).resolves.toEqual({ state: 'done' });
    expect(paths().slice(-2)).toEqual(['audit[0]/auditor', 'finalize']);
    expect(runFile().endReason ?? null).toBeNull();
    expect(read(BRIEF_FILE)).toBe(IMPLEMENTED_BRIEF);
  });
});

/**
 * 2.1.167 (M05 `gb3hn349`, `lr7b5blv`, `nue74ncb`) — the node `planner` on a
 * host without bubblewrap or seatbelt. No turn switches the hard sandbox on and
 * none requires it, so with the base on the deny-list the turn is dispatched and
 * the in-stream degradation warning is only a warning — whatever the row keeps.
 */
describe('the planner of brief-implementation on a host without a native sandbox (M05 gb3hn349)', () => {
  const CLAUDE_CODE_DEGRADED =
    'claude-code: claude_sandbox.enabled was requested but this host has no OS sandbox (bubblewrap on Linux / seatbelt on macOS) — filesystem path scope degraded hard→soft. The gate is model-visible permission rules only, NOT OS-syscall enforced.';

  let db: Database.Database;
  let chat: ChatService;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => db.close());

  /** The turn's base: the project directory, resolved (the temporary directory may sit behind a symlink). */
  const base = () => fs.realpathSync(dir);

  /** The deps of the real turn runtime in the Codebase project: the turn's base is the project directory. */
  function agentDeps(contextTypes: string[]): AgentTurnDeps {
    return {
      pluginHost: { listEntities: () => [], buildMcpServers: () => [] },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      chatService: chat,
      agentCredentialService: { getDecrypted: async () => null },
      pagesService: { rootId: 'pages', read: async () => ({ body: '' }), listTree: async () => [] },
      tagsService: { list: () => [] },
      sectionsService: { count: () => 0 },
      planService: { getByThread: async () => null },
      briefService: {},
      patchService: {},
      pageVersions: {},
      skillResolver: { resolve: () => [], resolveForContext: () => [] },
      skillRegistry: { has: () => false, resolve: () => { throw new Error('unexpected resolve() call'); } },
      ws: {},
      cwd: base(),
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      capabilities: new Set(['sources', 'commands', 'briefs']),
      contextTypes,
      mode: 'dev',
      db: { handle: {} },
    } as unknown as AgentTurnDeps;
  }

  /** The host: base on the deny-list, an architecture without a native sandbox, and the adapter's fall to the soft scope. */
  function onHostWithoutSandbox(): void {
    hoisted.agent = { disallowedPaths: [base()] };
    hoisted.pathScopeCapability = false;
    hoisted.executes = [];
    hoisted.events = [
      { type: 'warning', message: CLAUDE_CODE_DEGRADED },
      { type: 'text_delta', text: 'Plan handed over.' },
      { type: 'result', sessionId: 's-planner' },
    ];
  }

  /** The sub-thread the server turn founded last — the one the running turn belongs to. */
  function lastSubThread(): string {
    return (db.prepare('SELECT id FROM chat_thread WHERE workflow_step_pin IS NOT NULL ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id;
  }

  it('[ac:ac-wezel-planner-przebiegu-brief-impleme] the planner node of a brief-implementation run in a Codebase project, on a host without bubblewrap or seatbelt, hands its result instead of leaving the run waiting no-valid-result', async () => {
    // The template's planner is a `code_reader` turn, and that row keeps no built-in group.
    expect(BRIEF_IMPLEMENTATION_TEMPLATE.nodes.planner.contextType).toBe('code_reader');
    expect(CONTEXT_TYPE_REGISTRY.code_reader.builtinGroups).toBe('none');
    onHostWithoutSandbox();

    const waves = [{ id: 'w1', title: 'Wave one', units: [unit('u1', 'The endpoint')] }];
    const d = deps(scripts(waves));
    // The run's workflow thread is a real row: the planner's sub-thread is founded under it.
    d.workflowThreads = {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
    };
    // The planner, inside its turn, calls `submit_result` like any agent of a node.
    let submitted: unknown = null;
    hoisted.onExecute = () => {
      const threadId = lastSubThread();
      const pin = chat.getWorkflowStepPin(threadId)!;
      submitted = submitWorkflowResult(threadId, workflowPinKey(dir, pin), { status: 'finished', waves: plannedWaves(waves) }, results);
    };
    // Only the planner runs on the real server turn; the other nodes stay stubs.
    const stubTurn = d.runTurn;
    const plannerOutcomes: OpenThreadAndRunTurnResult[] = [];
    d.runTurn = async (input) => {
      const pin = (input.thread as unknown as { workflowStepPin?: WorkflowStepPin }).workflowStepPin;
      if (pin?.node !== 'planner') return stubTurn(input);
      turns.push(input);
      const out = await openThreadAndRunTurn(agentDeps(['code_reader', 'brief_implementation']), input);
      plannerOutcomes.push(out);
      return out;
    };

    const started = await start(d, {});
    await expect(started.run).resolves.toEqual({ state: 'done' });

    // The planner's turn was dispatched once and completed; its result was accepted at the first try.
    expect(plannerOutcomes).toHaveLength(1);
    expect(plannerOutcomes[0]!.outcome).toEqual({ status: 'completed' });
    expect(submitted).toEqual({ accepted: true });
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.aborts).toBe(0);
    expect(paths().filter((p) => p === 'planner')).toHaveLength(1);
    const exec = hoisted.executes[0]!;
    // The base is on the turn's deny-list and the hard sandbox is not switched on.
    expect(exec.disallowedPaths as string[]).toContain(base());
    expect((exec.architectureConfig as Record<string, { enabled?: boolean }>).claude_sandbox!.enabled).not.toBe(true);
    // The degradation is only a warning, written to the planner's thread.
    const plannerThread = plannerOutcomes[0]!.threadId;
    expect(chat.getMessages(plannerThread).filter((m) => m.role === 'warning')).toHaveLength(1);

    // The run goes on past the planner and never waits `no-valid-result`.
    const file = runFile();
    expect(file.nodes.planner).toMatchObject({ status: 'done' });
    expect(file.waiting ?? null).toBeNull();
    expect(file.done).toBe(true);
    expect(paths()).toContain('waves[0]/units[0]/portions[0]/builder');
    expect(runSteps()).toContain('waves[0]/units[0]/unitCommit');
  });

  it('2.1.167 (M05 `gb3hn349`): a server-ordered turn of a row that keeps a built-in group, on the same host, is dispatched — no SANDBOX_REQUIRED refusal any more', async () => {
    expect(CONTEXT_TYPE_REGISTRY.chat.builtinGroups).not.toBe('none');
    onHostWithoutSandbox();
    const parent = createWorkflowThread(chat, { workflowRunPin: { runPath: `${RUN_ID}.json`, workflow: WORKFLOW_PROJECT, input: { brief: BRIEF_PATH } } });
    const out = await openThreadAndRunTurn(agentDeps(['chat', 'code_reader']), {
      thread: { contextType: 'chat', parentThreadId: parent, workflowStepPin: { runPath: `${RUN_ID}.json`, node: 'planner', path: 'planner' } },
      prompt: 'plan',
      endTurnOnQuestion: true,
    });
    expect(out.outcome).not.toMatchObject({ code: 'SANDBOX_REQUIRED' });
    expect(hoisted.executes).toHaveLength(1);
    expect(hoisted.aborts).toBe(0);
  });
});
