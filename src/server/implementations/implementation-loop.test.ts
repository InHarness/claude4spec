/**
 * 2.1.103 — M65 (Brief Implementation): the implementation loop (M65
 * `ao0op0lo`, `dagpb1rf`, `sxj0oq1u`, `q1eqh2kp`, `7x7v80zd`, `1zgve19j`,
 * `iwlvtnj7`; L10 `iyzsanl9`), over real temporary git repositories.
 *
 * The role turns never reach a model: `runTurn` (the M05 "open thread and run
 * turn") is a fake that plays each role — it writes code as the builder would,
 * and hands the role's result over the pending results exactly as
 * `submit_result` does.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ANSWER_NOT_EXPECTED,
  ANSWER_REQUIRED,
  ANSWERED_BY_USER,
  IMPLEMENTATION_DONE,
  IMPLEMENTATION_RUNNING,
  IMPLEMENTATIONS_DIR_IGNORED,
  ImplementationLoopLocks,
  ImplementationLoopMemory,
  finalReport,
  implementationState,
  MAX_NUDGES,
  refusedStartReport,
  startImplementation,
  WORKTREE_NOT_CLEAN,
  type ImplementationLoopDeps,
  type ImplementationSpecPort,
  type StartImplementationInput,
} from './implementation-loop.js';
import { PendingRoleResults, roleThreadKey, type RoleResult } from './role-results.js';
import {
  implementationRelPath,
  implementationsRoot,
  parseImplementationFile,
  readImplementationFile,
  type ImplementationsRoot,
} from './implementation-file.js';
import { implementationsDirIgnored, IMPLEMENTATIONS_DIR_UNIGNORE_LINE } from './code-git.js';
import { RootRegistry } from '../roots/registry.js';
import type { PlanDraftWave } from './plan-validator.js';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult, ServerTurnOutcome } from '../services/server-turn.js';
import {
  BRIEF_IMPLEMENTATION_CONTEXT_TYPE,
  IMPLEMENTATIONS_DIR,
  implementationOutcome,
  type ImplementationCheck,
  type ImplementationPin,
  type ImplementationRole,
  type ImplementationSettings,
} from '../../shared/implementations.js';
import { DomainError } from '../services/tags.js';
import { CHECK_OUTPUT_LIMIT, runCheck, type CheckRunResult } from './check-runner.js';

// ── the repository ────────────────────────────────────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(gitignore = 'node_modules/\n'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-loop-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, '.gitignore'), gitignore);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

const head = (root: string) => git(root, 'rev-parse', 'HEAD').trim();
const status = (root: string) => git(root, 'status', '--porcelain', '--untracked-files=all');

interface CommitInfo {
  sha: string;
  subject: string;
  body: string;
  files: string[];
}

/** The commits after `since`, oldest first. */
function commitsSince(root: string, since: string): CommitInfo[] {
  const shas = git(root, 'rev-list', '--reverse', `${since}..HEAD`).split('\n').filter(Boolean);
  return shas.map((sha) => ({
    sha,
    subject: git(root, 'log', '-1', '--format=%s', sha).trim(),
    body: git(root, 'log', '-1', '--format=%B', sha),
    files: git(root, 'show', '--name-only', '--format=', sha).split('\n').filter(Boolean),
  }));
}

function trailers(c: CommitInfo): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of c.body.trim().split('\n')) {
    const m = /^(C4s-[A-Za-z]+): (.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

/**
 * 2.1.107 — the `implementations` root of a `code-write` project at
 * `projectDir`, resolved from the registry by kind (the code root of these
 * repositories is the project directory).
 */
function implOf(projectDir: string): ImplementationsRoot {
  const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
    capabilities: new Set(['code-root', 'code-write']),
  });
  return implementationsRoot(projectDir, registry)!;
}

/** The implementation file's path relative to the repository (= project directory) — as git shows it. */
function implFile(id: string): string {
  return `${IMPLEMENTATIONS_DIR}/${implementationRelPath(id)}`;
}

function fileAt(root: string, sha: string, id: string) {
  return parseImplementationFile(git(root, 'show', `${sha}:${implFile(id)}`));
}

// ── the spec project and the roles ───────────────────────────────────────────

const BRIEF = { projectId: 'app-spec', path: '2-1-102-to-2-1-103.md' };
const ID = '2-1-102-to-2-1-103';

interface FakeSpec extends ImplementationSpecPort {
  implemented: boolean;
  patches: Array<{ kind: string; desc: string; body: string }>;
  failPatch: boolean;
  failMark: boolean;
}

function fakeSpec(): FakeSpec {
  const spec: FakeSpec = {
    implemented: false,
    patches: [],
    failPatch: false,
    failMark: false,
    readBrief: async (ref) => {
      if (ref.path !== BRIEF.path) throw new DomainError('BRIEF_NOT_FOUND', `brief '${ref.path}' not found`);
      return { fromRelease: '2.1.102', toRelease: '2.1.103', implemented: spec.implemented };
    },
    createPatch: async (ref, input) => {
      if (spec.failPatch) throw new DomainError('SPEC_PROJECT_UNAVAILABLE', 'unreachable');
      spec.patches.push(input);
      return { path: `${ref.path.replace(/\.md$/, '')}-p${spec.patches.length}.md` };
    },
    markBriefImplemented: async () => {
      if (spec.failMark) throw new DomainError('SPEC_PROJECT_UNAVAILABLE', 'unreachable');
      spec.implemented = true;
    },
  };
  return spec;
}

interface TurnCall {
  pin: ImplementationPin;
  threadId: string;
  /** 0 = the thread's first turn; 1, 2 = the nudges. */
  turn: number;
  /** The n-th thread (0-based) of this role at this unit / portion. */
  attempt: number;
  prompt: string;
  root: string;
  submit: (result: RoleResult) => void;
}

/** A handler may return the turn's outcome (default `completed`), as M05 reports a failed turn. */
type RoleHandler = (call: TurnCall) => void | ServerTurnOutcome | Promise<void | ServerTurnOutcome>;

interface FakeThread {
  id: string;
  pin: ImplementationPin;
  prompts: string[];
}

function unitPlan(units: Array<{ wave: string; id: string; portions?: string[] }>): PlanDraftWave[] {
  const waves: PlanDraftWave[] = [];
  for (const u of units) {
    let w = waves.find((x) => x.id === u.wave);
    if (!w) waves.push((w = { id: u.wave, title: `Wave ${u.wave}`, units: [] }));
    const prev = waves.flatMap((x) => x.units).filter((x) => x.id !== u.id);
    w.units.push({
      id: u.id,
      title: `Unit ${u.id}`,
      goal: `Goal of ${u.id}`,
      dependsOn: prev.length > 0 && waves.indexOf(w) > 0 ? [prev[prev.length - 1]!.id] : [],
      read: [{ kind: 'page', path: 'pages/m65.md', sections: ['#x'] }],
      portions: (u.portions ?? []).map((p) => ({ id: p, scope: `scope ${p}` })),
    });
  }
  return waves;
}

const DEFAULT_ROLES = (plan: PlanDraftWave[]): Record<ImplementationRole, RoleHandler> => ({
  planner: (c) => c.submit({ role: 'planner', waves: plan }),
  builder: (c) => {
    const name = `${c.pin.unitId}${c.pin.portionId ? `-${c.pin.portionId}` : ''}`;
    fs.writeFileSync(path.join(c.root, 'src', `${name}.ts`), `export const v = '${name} r${c.attempt}';\n`);
    c.submit({ role: 'builder', status: 'finished', deviations: [] });
  },
  verifier: (c) => c.submit({ role: 'verifier', verdict: 'covered', findings: [] }),
  reviewer: (c) => c.submit({ role: 'reviewer', verdict: 'approve', findings: [] }),
});

interface Harness {
  root: string;
  spec: FakeSpec;
  threads: FakeThread[];
  roles: Record<ImplementationRole, RoleHandler>;
  deps: ImplementationLoopDeps;
  locks: ImplementationLoopLocks;
  start: (input: StartImplementationInput) => ReturnType<typeof startImplementation>;
  /** A server restart: the locks, the memory and the pending results start empty. */
  restart: () => void;
  threadsOf: (role: ImplementationRole, unitId?: string) => FakeThread[];
  /** 2.1.108 — every input the loop handed to `runTurn`, in order. */
  turnInputs: OpenThreadAndRunTurnInput[];
}

function harness(opts: {
  root?: string;
  /** 2.1.107 — the implementations root; default: the registry's under the project directory. */
  implementations?: ImplementationsRoot;
  plan?: PlanDraftWave[];
  settings?: Partial<ImplementationSettings>;
  roles?: Partial<Record<ImplementationRole, RoleHandler>>;
  /** 2.1.109 — the runner of one check; default: the loop's own (`check-runner.ts`). */
  runCheck?: ImplementationLoopDeps['runCheck'];
} = {}): Harness {
  const root = opts.root ?? makeRepo();
  const spec = fakeSpec();
  const plan = opts.plan ?? unitPlan([{ wave: 'w1', id: 'u1' }]);
  const roles = { ...DEFAULT_ROLES(plan), ...opts.roles };
  const threads: FakeThread[] = [];
  let results = new PendingRoleResults();
  let locks = new ImplementationLoopLocks();
  let memory = new ImplementationLoopMemory();
  let n = 0;
  const attempts = new Map<string, number>();
  const turnInputs: OpenThreadAndRunTurnInput[] = [];

  const runTurn = async (input: OpenThreadAndRunTurnInput): Promise<OpenThreadAndRunTurnResult> => {
    turnInputs.push(input);
    let thread: FakeThread;
    let attempt: number;
    if ('threadId' in input.thread) {
      thread = threads.find((t) => t.id === (input.thread as { threadId: string }).threadId)!;
      attempt = attempts.get(thread.id)!;
    } else {
      expect(input.thread.contextType).toBe(BRIEF_IMPLEMENTATION_CONTEXT_TYPE);
      const pin = input.thread.implementationPin!;
      thread = { id: `t${++n}`, pin, prompts: [] };
      const key = `${pin.role}/${pin.unitId ?? ''}/${pin.portionId ?? ''}`;
      attempt = threads.filter((t) => `${t.pin.role}/${t.pin.unitId ?? ''}/${t.pin.portionId ?? ''}` === key).length;
      threads.push(thread);
      attempts.set(thread.id, attempt);
    }
    thread.prompts.push(input.prompt);
    const r = results;
    const outcome = await roles[thread.pin.role]({
      pin: thread.pin,
      threadId: thread.id,
      turn: thread.prompts.length - 1,
      attempt,
      prompt: input.prompt,
      root,
      submit: (result) => r.submit(thread.id, result),
    });
    return { threadId: thread.id, outcome: outcome ?? { status: 'completed' } };
  };

  const settings: ImplementationSettings = { gates: 'none', review: true, maxRounds: 3, ...opts.settings };
  const h: Harness = {
    root,
    spec,
    threads,
    roles,
    get locks() {
      return locks;
    },
    get deps(): ImplementationLoopDeps {
      return {
        projectId: 'code',
        codeRoot: root,
        implementations: opts.implementations ?? implOf(root),
        runTurn,
        spec,
        defaults: () => settings,
        results,
        locks,
        memory,
        now: () => new Date('2026-11-25T10:00:00Z'),
        ...(opts.runCheck ? { runCheck: opts.runCheck } : {}),
      };
    },
    start: (input) => startImplementation(h.deps, input),
    restart: () => {
      results = new PendingRoleResults();
      locks = new ImplementationLoopLocks();
      memory = new ImplementationLoopMemory();
    },
    threadsOf: (role, unitId) => threads.filter((t) => t.pin.role === role && (unitId === undefined || t.pin.unitId === unitId)),
    turnInputs,
  };
  return h;
}

async function runToEnd(h: Harness, input: StartImplementationInput = { brief: BRIEF }) {
  const { id, run } = await h.start(input);
  return { id, end: await run };
}

// ── criteria ──────────────────────────────────────────────────────────────────

describe('M65 implementation loop — start and the plan', () => {
  it('[ac:ac-start-implementacji-briefu-tworzy-w-r] a start creates one implementation file in the code repo, and the first commit is the processed plan with C4s-Implementation', async () => {
    const h = harness({ plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]) });
    const base = head(h.root);
    const { id, end } = await runToEnd(h);
    expect(id).toBe(ID);
    expect(end).toEqual({ state: 'done' });

    // one file under .claude4spec/implementations/, and no other new state
    expect(fs.readdirSync(path.join(h.root, '.claude4spec', 'implementations'))).toEqual([`${ID}.json`]);
    expect(fs.readdirSync(path.join(h.root, '.claude4spec'))).toEqual(['implementations']);

    const [first] = commitsSince(h.root, base);
    expect(trailers(first!)).toEqual({ 'C4s-Implementation': ID, 'C4s-Unit': 'plan' });
    expect(first!.files).toEqual([implFile(ID)]);
    const planned = fileAt(h.root, first!.sha, ID);
    expect(planned.baseSha).toBe(base);
    expect(planned.brief).toEqual({ ...BRIEF, fromRelease: '2.1.102', toRelease: '2.1.103' });
    expect(planned.waves.map((w) => w.units.map((u) => [u.id, u.status, u.round, u.baseSha]))).toEqual([
      [
        ['u1', 'pending', 0, null],
        ['u2', 'pending', 0, null],
      ],
    ]);
    // the planner's thread is pinned without a unit
    // 2.1.107: `implementationPath` is relative to the `implementations` root (M65 `u8q0d4zj`).
    expect(h.threadsOf('planner').map((t) => t.pin)).toEqual([{ implementationPath: `${ID}.json`, role: 'planner' }]);
    expect(implementationRelPath(ID)).toBe(`${ID}.json`);
  });
});

/**
 * 2.1.107 (M65 `on2dufms`) — the loop takes the file's place from the
 * `implementations` root it is given, never from a literal joined onto the
 * code root: a root at another directory is read, written, refused and
 * committed where it is.
 */
describe('M65 implementation loop — the implementations root from the registry (2.1.107)', () => {
  const elsewhere = (root: string): ImplementationsRoot => ({ rootId: 'implementations', dir: path.join(root, 'records', 'impl') });

  it('[section:on2dufms] the file lives in the given root; the plan\'s commit and every unit\'s commit carry it there, and nothing appears at .claude4spec/implementations', async () => {
    const root = makeRepo();
    const impl = elsewhere(root);
    const h = harness({ root, implementations: impl, plan: unitPlan([{ wave: 'w1', id: 'u1' }]) });
    const base = head(root);
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });

    expect(fs.existsSync(path.join(root, '.claude4spec'))).toBe(false);
    expect(fs.readdirSync(impl.dir)).toEqual([`${ID}.json`]);
    expect(readImplementationFile(impl, ID)!.done).toBe(true);
    const [plan, unit] = commitsSince(root, base);
    expect(plan!.files).toEqual([`records/impl/${ID}.json`]);
    expect(unit!.files.sort()).toEqual([`records/impl/${ID}.json`, 'src/u1.ts']);
    expect(status(root)).toBe('');
    // the pin names the file relative to the root
    expect(h.threadsOf('builder').map((t) => t.pin.implementationPath)).toEqual([`${ID}.json`]);
  });

  it('[section:ao0op0lo] the start refuses when the directory of the given root is ignored by git — whatever directory that is', async () => {
    const root = makeRepo('records/\n');
    const h = harness({ root, implementations: elsewhere(root) });
    await expect(h.start({ brief: BRIEF })).rejects.toMatchObject({ code: IMPLEMENTATIONS_DIR_IGNORED });
    expect(fs.existsSync(path.join(root, 'records'))).toBe(false);
    // the default place is not ignored there, so the refusal comes from the root's own directory
    expect(await implementationsDirIgnored(root, implOf(root))).toBe(false);
  });
});

/**
 * 2.1.108 (M65 `9db3elwt`) — the loop picks neither the model nor the reasoning level
 * of a role: it hands `runTurn` no `model` and no `effort`, so the server function
 * (M05 `nue74ncb`) resolves them — the default model at `medium` on a fresh thread,
 * the turn-1 values on a nudge. The resolution itself is exercised in
 * `services/server-turn.test.ts`.
 */
describe('M65 implementation loop — model and reasoning level of the roles (2.1.108)', () => {
  it('[ac:ac-tura-roli-petli-implementacji-biegnie] [section:9db3elwt] no role turn — first turn or nudge — carries a model or a level of the loop\'s own', async () => {
    let nudged = false;
    const h = harness({
      plan: unitPlan([{ wave: 'w1', id: 'u1' }]),
      roles: {
        // The verifier answers only after one nudge, so a continuation is in the record too.
        verifier: (c) => {
          if (c.turn === 0) return;
          nudged = true;
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(nudged).toBe(true);
    expect(new Set(h.threads.map((t) => t.pin.role))).toEqual(new Set(['planner', 'builder', 'verifier', 'reviewer']));
    expect(h.turnInputs.length).toBeGreaterThan(h.threads.length);
    for (const input of h.turnInputs) {
      expect(input).not.toHaveProperty('model');
      expect(input).not.toHaveProperty('effort');
    }
  });
});

describe('M65 implementation loop — the unit commit', () => {
  it('[ac:ac-kazdy-unit-konczy-sie-dokladnie-jedny] every unit ends with exactly one commit carrying its code, the file with the unit committed, and C4s-Implementation + C4s-Unit', async () => {
    const h = harness({ plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w2', id: 'u2' }]) });
    const base = head(h.root);
    await runToEnd(h);
    const commits = commitsSince(h.root, base).slice(1); // after the plan
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['u1', 'u2']);
    for (const c of commits) {
      const unitId = trailers(c)['C4s-Unit']!;
      expect(trailers(c)['C4s-Implementation']).toBe(ID);
      expect(c.subject).toBe(`Unit ${unitId}`);
      expect(c.files.sort()).toEqual([implFile(ID), `src/${unitId}.ts`].sort());
      const f = fileAt(h.root, c.sha, ID);
      const u = f.waves.flatMap((w) => w.units).find((x) => x.id === unitId)!;
      expect(u.status).toBe('committed');
      expect(u.findings).toEqual([]);
    }
  });

  it('[ac:ac-commit-ostatniego-unitu-niesie-done-t] the last unit commit carries done: true and C4s-Done: true; the file holds no sha of a unit commit', async () => {
    const h = harness({ plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]) });
    const base = head(h.root);
    await runToEnd(h);
    const commits = commitsSince(h.root, base);
    const last = commits[commits.length - 1]!;
    expect(trailers(last)).toEqual({ 'C4s-Implementation': ID, 'C4s-Unit': 'u2', 'C4s-Done': 'true' });
    expect(fileAt(h.root, last.sha, ID).done).toBe(true);
    // only the last carries C4s-Done, and only its file says done
    for (const c of commits.slice(0, -1)) {
      expect(trailers(c)['C4s-Done']).toBeUndefined();
      expect(fileAt(h.root, c.sha, ID).done).toBe(false);
    }
    // No unit's own commit sha is in the file — neither in the committed one nor in the working tree.
    const text = fs.readFileSync(path.join(h.root, implFile(ID)), 'utf8');
    for (const c of commits.slice(1)) {
      const own = git(h.root, 'show', `${c.sha}:${implFile(ID)}`);
      expect(own).not.toContain(c.sha);
      const unitId = trailers(c)['C4s-Unit']!;
      const u = parseImplementationFile(text).waves.flatMap((w) => w.units).find((x) => x.id === unitId)!;
      expect(u.baseSha).not.toBe(c.sha);
    }
    expect(text).not.toContain(last.sha);
  });

  it('[ac:ac-w-repo-kodu-po-implementacji-nie-ma-k] after the implementation there is no .c4s-impl/ and no commit after the last unit commit that changes only the implementation file', async () => {
    const h = harness({ plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w2', id: 'u2' }]) });
    const base = head(h.root);
    await runToEnd(h);
    expect(fs.existsSync(path.join(h.root, '.c4s-impl'))).toBe(false);
    const commits = commitsSince(h.root, base);
    // HEAD is the last unit's commit; nothing is left uncommitted behind it
    expect(head(h.root)).toBe(commits[commits.length - 1]!.sha);
    expect(trailers(commits[commits.length - 1]!)['C4s-Done']).toBe('true');
    expect(status(h.root)).toBe('');
    // the only commit that changes nothing but the file is the plan's
    const stateOnly = commits.filter((c) => c.files.length === 1 && c.files[0] === implFile(ID));
    expect(stateOnly.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan']);
  });
});

describe('M65 implementation loop — deviations and the brief flag', () => {
  it('[ac:ac-odchylenie-zgloszone-przez-buildera-s] a builder deviation becomes a patch at the brief, and its path is in the unit deviations of that unit commit', async () => {
    const h = harness({
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), 'export const u1 = 1;\n');
          c.submit({ role: 'builder', status: 'finished', deviations: [{ kind: 'missing', description: 'The brief does not say X.' }] });
        },
      },
    });
    const base = head(h.root);
    await runToEnd(h);
    expect(h.spec.patches).toHaveLength(1);
    expect(h.spec.patches[0]!.kind).toBe('missing');
    expect(h.spec.patches[0]!.body).toContain('The brief does not say X.');
    const unitCommit = commitsSince(h.root, base).find((c) => trailers(c)['C4s-Unit'] === 'u1')!;
    const u = fileAt(h.root, unitCommit.sha, ID).waves[0]!.units[0]!;
    expect(u.deviations).toEqual([{ projectId: BRIEF.projectId, kind: 'missing', patchPath: '2-1-102-to-2-1-103-p1.md' }]);
  });

  it('[ac:ac-odchylenie-ktore-petla-implementacji] a deviation already filed is not filed again after a resume of an interrupted unit commit, because its path is already in deviations', async () => {
    const root = makeRepo();
    // The unit's commit fails once (after the file was written: `committed`, the patch path in
    // `deviations`), as an interruption would leave it. A held lock of the branch ref makes it fail —
    // a git hook no longer can, the loop turns hooks off (2.1.106, 7x7v80zd) — and the failed commit
    // ends the run waiting `unclear-state` instead of interrupted. u1 is the last unit, so step (2)
    // also wrote `done: true`: the waiting must still be the state the resume answers.
    const refLock = path.join(root, '.git', `${git(root, 'symbolic-ref', 'HEAD').trim()}.lock`);
    const h = harness({
      root,
      roles: {
        builder: (c) => {
          fs.writeFileSync(refLock, '');
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), 'export const u1 = 1;\n');
          c.submit({ role: 'builder', status: 'finished', deviations: [{ kind: 'drift', description: 'Drift D.' }] });
        },
      },
    });
    const base = head(root);
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(h.spec.patches).toHaveLength(1);
    const working = readImplementationFile(implOf(root), ID)!;
    expect(working.waves[0]!.units[0]!.status).toBe('committed');
    expect(working.done).toBe(true);
    expect(working.waiting).toMatchObject({ reason: 'unclear-state', at: { wave: 'w1', unit: 'u1' } });
    expect(implementationState(working, 'code', h.locks)).toBe('waiting');
    expect(working.waves[0]!.units[0]!.deviations.map((d) => d.patchPath)).toEqual(['2-1-102-to-2-1-103-p1.md']);
    expect(commitsSince(root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan']);

    fs.rmSync(refLock);
    await expect(h.start({ id: ID })).rejects.toMatchObject({ code: ANSWER_REQUIRED });
    const second = await runToEnd(h, { id: ID, answer: 'commit again' });
    expect(second.end).toEqual({ state: 'done' });
    expect(h.spec.patches).toHaveLength(1);
    const unitCommit = commitsSince(root, base).find((c) => trailers(c)['C4s-Unit'] === 'u1')!;
    const committed = fileAt(root, unitCommit.sha, ID);
    expect(committed.waiting).toBeNull();
    expect(committed.decisions).toEqual([expect.objectContaining({ reason: 'unclear-state', answer: 'commit again' })]);
    expect(committed.waves[0]!.units[0]!.deviations).toEqual([
      { projectId: BRIEF.projectId, kind: 'drift', patchPath: '2-1-102-to-2-1-103-p1.md' },
    ]);
    // the unit was not built again
    expect(h.threadsOf('builder')).toHaveLength(1);
  });

  it('[ac:ac-po-zakonczeniu-implementacji-brief-w] after the implementation ends the brief has implemented: true — also when the brief project was unreachable at the end and a resume retries it', async () => {
    const h = harness();
    await runToEnd(h);
    expect(h.spec.implemented).toBe(true);

    const h2 = harness();
    h2.spec.failMark = true;
    const first = await runToEnd(h2);
    expect(first.end).toEqual({ state: 'done' });
    expect(h2.spec.implemented).toBe(false);
    expect(implementationState(readImplementationFile(implOf(h2.root), ID)!, 'code', h2.locks)).toBe('done');
    h2.spec.failMark = false;
    const before = head(h2.root);
    const resumed = await runToEnd(h2, { id: ID });
    expect(resumed.end).toEqual({ state: 'done' });
    expect(h2.spec.implemented).toBe(true);
    // the resume only marked the brief: no thread, no commit
    expect(head(h2.root)).toBe(before);
    await expect(h2.start({ id: ID })).rejects.toMatchObject({ code: IMPLEMENTATION_DONE });
  });
});

describe('M65 implementation loop — the unit state machine', () => {
  it('[ac:ac-przy-review-false-unit-przechodzi-z-v] with review: false a unit goes from verifying to committed without a reviewer thread', async () => {
    const h = harness({ settings: { review: false } });
    const base = head(h.root);
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'done' });
    expect(h.threadsOf('verifier')).toHaveLength(1);
    expect(h.threadsOf('reviewer')).toHaveLength(0);
    const unitCommit = commitsSince(h.root, base).find((c) => trailers(c)['C4s-Unit'] === 'u1')!;
    expect(fileAt(h.root, unitCommit.sha, ID).waves[0]!.units[0]!.status).toBe('committed');
  });

  it('[ac:ac-gdy-runda-przekroczy-maxrounds-unit-z] when the round passes maxRounds the unit keeps its status and the implementation waits with reason max-rounds', async () => {
    const h = harness({
      settings: { maxRounds: 2 },
      roles: { verifier: (c) => c.submit({ role: 'verifier', verdict: 'gaps', findings: [{ file: 'src/u1.ts', line: 1, text: 'gap' }] }) },
    });
    const base = head(h.root);
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'waiting', reason: 'max-rounds' });
    const f = readImplementationFile(implOf(h.root), ID)!;
    const u = f.waves[0]!.units[0]!;
    expect(u.status).toBe('building');
    expect(u.round).toBe(3);
    expect(f.waiting).toMatchObject({ reason: 'max-rounds', at: { wave: 'w1', unit: 'u1' } });
    expect(h.threadsOf('builder')).toHaveLength(2); // rounds 1 and 2; round 3 did not start
    expect(commitsSince(h.root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan']);

    // The answer: a `from: user` finding, the limit counted afresh, the builder starts.
    h.roles.verifier = (c) => c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
    const resumed = await runToEnd(h, { id: ID, answer: 'Drop the gap, ship it.' });
    expect(resumed.end).toEqual({ state: 'done' });
    expect(h.threadsOf('builder')).toHaveLength(3);
    const done = readImplementationFile(implOf(h.root), ID)!;
    expect(done.decisions).toEqual([
      expect.objectContaining({ reason: 'max-rounds', answer: 'Drop the gap, ship it.', answeredBy: ANSWERED_BY_USER, at: { wave: 'w1', unit: 'u1' } }),
    ]);
  });

  it('[section:dagpb1rf] portions split the first round only; gaps open a round of the whole unit with the verifier findings; changes with the reviewer findings', async () => {
    let verdicts = 0;
    let reviews = 0;
    const h = harness({
      plan: unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1', 'p2'] }]),
      roles: {
        verifier: (c) => {
          verdicts++;
          c.submit(verdicts === 1
            ? { role: 'verifier', verdict: 'gaps', findings: [{ file: 'src/a.ts', line: 1, text: 'v-gap' }] }
            : { role: 'verifier', verdict: 'covered', findings: [] });
        },
        reviewer: (c) => {
          reviews++;
          c.submit(reviews === 1
            ? { role: 'reviewer', verdict: 'changes', findings: [{ file: 'src/a.ts', line: 2, text: 'r-change' }] }
            : { role: 'reviewer', verdict: 'approve', findings: [] });
        },
      },
    });
    const base = head(h.root);
    await runToEnd(h);
    // round 1: p1, p2; round 2 (after gaps) and round 3 (after changes): the whole unit, no portion
    expect(h.threadsOf('builder').map((t) => t.pin.portionId ?? null)).toEqual(['p1', 'p2', null, null]);
    expect(h.threadsOf('builder')[2]!.prompts[0]).toContain('round 2');
    expect(h.threadsOf('builder')[3]!.prompts[0]).toContain('round 3');
    const unitCommit = commitsSince(h.root, base).find((c) => trailers(c)['C4s-Unit'] === 'u1')!;
    // the commit message carries the verdicts and findings of every round
    expect(unitCommit.body).toContain('Round 1 — verifier: gaps');
    expect(unitCommit.body).toContain('src/a.ts:1 v-gap');
    expect(unitCommit.body).toContain('Round 2 — reviewer: changes');
    expect(unitCommit.body).toContain('src/a.ts:2 r-change');
    expect(unitCommit.body).toContain('Round 3 — reviewer: approve');
    expect(fileAt(h.root, unitCommit.sha, ID).waves[0]!.units[0]!.round).toBe(3);
  });

  it('[section:dagpb1rf] a builder stopped-early repeats the same portion in a fresh thread', async () => {
    const h = harness({
      plan: unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1'] }]),
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', `u1-${c.attempt}.ts`), 'x\n');
          c.submit({ role: 'builder', status: c.attempt === 0 ? 'stopped-early' : 'finished', deviations: [] });
        },
      },
    });
    await runToEnd(h);
    const builders = h.threadsOf('builder');
    expect(builders.map((t) => [t.pin.portionId, t.prompts.length])).toEqual([['p1', 1], ['p1', 1]]);
    expect(new Set(builders.map((t) => t.id)).size).toBe(2);
  });
});

describe('M65 implementation loop — role turns without a valid result', () => {
  it(`[ac:ac-tura-roli-bez-poprawnego-submit-resul] a role turn without a valid submit_result gets at most ${MAX_NUDGES} nudges in the same thread, then the step starts again in a fresh thread`, async () => {
    const h = harness({
      roles: {
        builder: (c) => {
          if (c.attempt === 0) return; // never submits
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), 'x\n');
          c.submit({ role: 'builder', status: 'finished', deviations: [] });
        },
      },
    });
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'done' });
    const [first, second] = h.threadsOf('builder');
    expect(first!.prompts).toHaveLength(1 + MAX_NUDGES);
    expect(first!.prompts.slice(1).every((p) => p.includes('submit_result'))).toBe(true);
    expect(second!.id).not.toBe(first!.id);
    expect(second!.prompts).toHaveLength(1);
  });

  it('[section:1zgve19j] after maxRounds failed attempts of the same step the implementation waits no-valid-result; the answer restarts the step with it as an instruction', async () => {
    const h = harness({ settings: { maxRounds: 2 }, roles: { verifier: () => {} } });
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'waiting', reason: 'no-valid-result' });
    expect(h.threadsOf('verifier')).toHaveLength(2);
    expect(h.threadsOf('verifier').every((t) => t.prompts.length === 1 + MAX_NUDGES)).toBe(true);

    h.roles.verifier = (c) => c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
    const resumed = await runToEnd(h, { id: ID, answer: 'Look at src/u1.ts only.' });
    expect(resumed.end).toEqual({ state: 'done' });
    expect(h.threadsOf('verifier')[2]!.prompts[0]).toContain('Look at src/u1.ts only.');
  });
});

describe('M65 implementation loop — the second layer and outside changes', () => {
  it('[ac:ac-zmiana-pliku-sledzonego-po-watku-roli] a tracked-file change after a role thread other than the builder ends the step waiting unclear-state, and the change stays in the tree', async () => {
    const h = harness({
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'a.ts'), 'export const a = 2;\n');
          c.submit({ role: 'builder', status: 'finished', deviations: [] });
        },
        // edits a file the builder already modified: the status letters stay ` M`, the content changes
        verifier: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'a.ts'), 'export const a = 3;\n');
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
    });
    const base = head(h.root);
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(fs.readFileSync(path.join(h.root, 'src', 'a.ts'), 'utf8')).toBe('export const a = 3;\n');
    const f = readImplementationFile(implOf(h.root), ID)!;
    expect(f.waiting).toMatchObject({ reason: 'unclear-state', at: { wave: 'w1', unit: 'u1' } });
    expect(f.waves[0]!.units[0]!.status).toBe('verifying');
    expect(commitsSince(h.root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan']);
  });

  it('[ac:ac-commit-spoza-petli-na-head-w-trakcie] a commit outside the loop on HEAD during a unit ends the step waiting unclear-state, and the loop undoes nothing', async () => {
    let foreign = '';
    const h = harness({
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), 'x\n');
          fs.writeFileSync(path.join(c.root, 'other.txt'), 'someone else\n');
          git(c.root, 'add', 'other.txt');
          git(c.root, 'commit', '-q', '-m', 'outside the loop');
          foreign = head(c.root);
          c.submit({ role: 'builder', status: 'finished', deviations: [] });
        },
      },
    });
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    // nothing undone: the foreign commit is HEAD, the builder's change is in the tree
    expect(head(h.root)).toBe(foreign);
    expect(fs.existsSync(path.join(h.root, 'src', 'u1.ts'))).toBe(true);
    expect(readImplementationFile(implOf(h.root), ID)!.waiting!.reason).toBe('unclear-state');

    // The answer takes the tree and HEAD as expected: the unit's base moves to HEAD and the step repeats.
    h.roles.builder = (c) => c.submit({ role: 'builder', status: 'finished', deviations: [] });
    const resumed = await runToEnd(h, { id: ID, answer: 'Keep it.' });
    expect(resumed.end).toEqual({ state: 'done' });
    const f = readImplementationFile(implOf(h.root), ID)!;
    expect(f.waves[0]!.units[0]!.baseSha).toBe(foreign);
    expect(f.decisions[0]).toMatchObject({ reason: 'unclear-state', answer: 'Keep it.', answeredBy: 'user' });
    expect(h.threadsOf('builder')[1]!.prompts[0]).toContain('Keep it.');
  });

  it('[ac:ac-wznowienie-implementacji-przerwanej-p] a resume after a server restart does not repeat committed units and continues the unit in progress on its working-tree changes', async () => {
    let crash = true;
    const h = harness({
      plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w2', id: 'u2' }]),
      roles: {
        verifier: (c) => {
          if (c.pin.unitId === 'u2' && crash) throw new Error('server went down');
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
    });
    const base = head(h.root);
    const first = await runToEnd(h);
    expect(first.end.state).toBe('interrupted');
    expect(commitsSince(h.root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1']);
    expect(fs.readFileSync(path.join(h.root, 'src', 'u2.ts'), 'utf8')).toContain('u2 r0');

    h.restart();
    crash = false;
    const f = readImplementationFile(implOf(h.root), ID)!;
    expect(implementationState(f, 'code', h.locks)).toBe('interrupted');
    expect(f.waves[1]!.units[0]!.status).toBe('verifying');
    const resumed = await runToEnd(h, { id: ID });
    expect(resumed.end).toEqual({ state: 'done' });
    // no builder thread again — neither for the committed u1 nor for u2 in progress
    expect(h.threadsOf('builder').map((t) => t.pin.unitId)).toEqual(['u1', 'u2']);
    const commits = commitsSince(h.root, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1', 'u2']);
    // u2's commit carries the change made before the restart
    expect(commits[2]!.files).toContain('src/u2.ts');
    expect(git(h.root, 'show', `${commits[2]!.sha}:src/u2.ts`)).toContain('u2 r0');
  });
});

describe('M65 implementation loop — waiting, gates and answers', () => {
  it('[section:sxj0oq1u] gates: wave stops after the last unit of a wave but the last wave; its waiting enters the unit commit; the answer goes on', async () => {
    const h = harness({
      settings: { gates: 'wave' },
      plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }, { wave: 'w2', id: 'u3' }]),
    });
    const base = head(h.root);
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'gate' });
    const commits = commitsSince(h.root, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1', 'u2']);
    expect(fileAt(h.root, commits[2]!.sha, ID).waiting).toMatchObject({ reason: 'gate', at: { wave: 'w1', unit: 'u2' } });
    expect(fileAt(h.root, commits[1]!.sha, ID).waiting).toBeNull();

    await expect(h.start({ id: ID })).rejects.toMatchObject({ code: ANSWER_REQUIRED });
    const resumed = await runToEnd(h, { id: ID, answer: 'go' });
    expect(resumed.end).toEqual({ state: 'done' });
    const last = commitsSince(h.root, base).pop()!;
    expect(trailers(last)['C4s-Unit']).toBe('u3');
    const f = fileAt(h.root, last.sha, ID);
    expect(f.waiting).toBeNull();
    expect(f.decisions).toEqual([expect.objectContaining({ reason: 'gate', answer: 'go', answeredBy: 'user' })]);
    await expect(h.start({ id: ID, answer: 'again' })).rejects.toMatchObject({ code: IMPLEMENTATION_DONE });
  });

  it('[section:sxj0oq1u] gates: unit stops after every unit but the last; an answer without waiting is ANSWER_NOT_EXPECTED', async () => {
    const h = harness({ settings: { gates: 'unit' }, plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]) });
    expect((await runToEnd(h)).end).toEqual({ state: 'waiting', reason: 'gate' });
    expect((await runToEnd(h, { id: ID, answer: 'next' })).end).toEqual({ state: 'done' });

    const h2 = harness({ settings: { maxRounds: 1 }, roles: { verifier: (c) => { if (c.attempt === 0 && c.turn === 0) throw new Error('down'); c.submit({ role: 'verifier', verdict: 'covered', findings: [] }); } } });
    expect((await runToEnd(h2)).end.state).toBe('interrupted');
    await expect(h2.start({ id: ID, answer: 'unasked' })).rejects.toMatchObject({ code: ANSWER_NOT_EXPECTED });
  });
});

describe('M65 implementation loop — the lock and the refusals of a start (L10 iyzsanl9, ao0op0lo)', () => {
  it('[section:iyzsanl9] the loop lock is keyed by the Codebase project: a start while it is held is IMPLEMENTATION_RUNNING, also for another implementation; it is released at the end of the run', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({
      roles: {
        planner: async (c) => {
          await gate;
          c.submit({ role: 'planner', waves: unitPlan([{ wave: 'w1', id: 'u1' }]) });
        },
      },
    });
    const { id, run } = await h.start({ brief: BRIEF });
    expect(h.locks.isHeld('code')).toBe(true);
    expect(implementationState(readImplementationFile(implOf(h.root), id)!, 'code', h.locks)).toBe('running');
    await expect(h.start({ id })).rejects.toMatchObject({ code: IMPLEMENTATION_RUNNING });
    await expect(h.start({ brief: BRIEF, new: true })).rejects.toMatchObject({ code: IMPLEMENTATION_RUNNING });
    release();
    expect(await run).toEqual({ state: 'done' });
    expect(h.locks.isHeld('code')).toBe(false);
    // the lock is per project: another project's loop is not blocked by it
    expect(h.locks.tryTake('other')).toBe(true);
  });

  it('[section:ao0op0lo] a start refuses an ignored implementations directory (naming the line to add), an unclean tree for a new implementation, and a done brief', async () => {
    const ignored = makeRepo('.claude4spec/\n');
    expect(await implementationsDirIgnored(ignored, implOf(ignored))).toBe(true);
    const hi = harness({ root: ignored });
    const err = (await hi.start({ brief: BRIEF }).catch((e: unknown) => e)) as DomainError;
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(IMPLEMENTATIONS_DIR_IGNORED);
    expect(err.hint).toContain(IMPLEMENTATIONS_DIR_UNIGNORE_LINE);
    expect(hi.locks.isHeld('code')).toBe(false);
    expect(fs.existsSync(path.join(ignored, '.claude4spec'))).toBe(false);

    const dirty = harness();
    fs.writeFileSync(path.join(dirty.root, 'src', 'a.ts'), 'dirty\n');
    await expect(dirty.start({ brief: BRIEF })).rejects.toMatchObject({ code: WORKTREE_NOT_CLEAN });
    expect(fs.existsSync(path.join(dirty.root, '.claude4spec'))).toBe(false);

    const done = harness();
    await runToEnd(done);
    await expect(done.start({ brief: BRIEF })).rejects.toMatchObject({ code: IMPLEMENTATION_DONE });
    // an explicit new implementation gets the `-2` suffix
    const again = await runToEnd(done, { brief: BRIEF, new: true });
    expect(again.id).toBe(`${ID}-2`);
  });

  it('[section:ao0op0lo] a start passes on the refusal of the brief project read (not confirmed on this machine) and takes the lock back', async () => {
    const h = harness();
    h.spec.readBrief = async () => {
      throw new DomainError('SPEC_PROJECT_NOT_CONFIRMED', 'not confirmed');
    };
    await expect(h.start({ brief: BRIEF })).rejects.toMatchObject({ code: 'SPEC_PROJECT_NOT_CONFIRMED' });
    expect(h.locks.isHeld('code')).toBe(false);
    expect(fs.existsSync(path.join(h.root, '.claude4spec'))).toBe(false);
  });

  it('[section:ao0op0lo] a plain start of a brief with an unfinished implementation is its resume', async () => {
    let crash = true;
    const h = harness({ roles: { reviewer: (c) => { if (crash) throw new Error('down'); c.submit({ role: 'reviewer', verdict: 'approve', findings: [] }); } } });
    expect((await runToEnd(h)).end.state).toBe('interrupted');
    crash = false;
    const resumed = await runToEnd(h, { brief: BRIEF });
    expect(resumed.id).toBe(ID);
    expect(resumed.end).toEqual({ state: 'done' });
    expect(h.threadsOf('planner')).toHaveLength(1);
  });
});

// ── review round: the unit commit, stopped-early, failed turns, late filings ──

/** A repository whose code root is its subdirectory `app/`. */
function makeNestedRepo(): { top: string; app: string } {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-loop-nested-'));
  dirs.push(top);
  git(top, 'init', '-q');
  git(top, 'config', 'user.email', 't@example.com');
  git(top, 'config', 'user.name', 't');
  git(top, 'config', 'commit.gpgsign', 'false');
  const app = path.join(top, 'app');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(top, 'outside.txt'), 'v1\n');
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'base');
  return { top, app };
}

const staged = (root: string) => git(root, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);

describe('M65 implementation loop — review findings (implementation-loop round 2)', () => {
  it('[section:7x7v80zd] a change staged outside the code root stays out of the plan and unit commits and stays staged', async () => {
    const { top, app } = makeNestedRepo();
    fs.writeFileSync(path.join(top, 'outside.txt'), 'v2 staged by the user\n');
    git(top, 'add', 'outside.txt');
    const h = harness({ root: app, plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]) });
    const base = head(top);
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'done' });
    const commits = commitsSince(top, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1', 'u2']);
    for (const c of commits) expect(c.files).not.toContain('outside.txt');
    expect(commits[1]!.files).toContain('app/src/u1.ts');
    // still staged, with the user's content; nothing of the loop is left staged
    expect(staged(top)).toEqual(['outside.txt']);
    expect(git(top, 'show', ':outside.txt')).toBe('v2 staged by the user\n');
    expect(git(top, 'show', 'HEAD:outside.txt')).toBe('v1\n');
  });

  it('[section:7x7v80zd] a failed unit commit ends the step waiting unclear-state and leaves nothing staged; the answered resume retries it, and the gate is asked once after it', async () => {
    const root = makeRepo();
    // A held lock of the branch ref makes the commit fail (hooks no longer can: the loop turns them off).
    const refLock = path.join(root, '.git', `${git(root, 'symbolic-ref', 'HEAD').trim()}.lock`);
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]);
    const h = harness({
      root,
      settings: { gates: 'unit' },
      plan,
      roles: {
        builder: (c) => {
          if (c.pin.unitId === 'u1') fs.writeFileSync(refLock, '');
          DEFAULT_ROLES(plan).builder(c);
        },
      },
    });
    const base = head(root);
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(commitsSince(root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan']);
    // the failed attempt staged nothing in the repository's index
    expect(staged(root)).toEqual([]);
    expect(readImplementationFile(implOf(root), ID)!.waiting).toMatchObject({ reason: 'unclear-state', at: { wave: 'w1', unit: 'u1' } });

    fs.rmSync(refLock);
    await expect(h.start({ id: ID })).rejects.toMatchObject({ code: ANSWER_REQUIRED });
    const retried = await runToEnd(h, { id: ID, answer: 'commit again' });
    expect(retried.end).toEqual({ state: 'waiting', reason: 'gate' });
    expect(commitsSince(root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1']);
    expect(readImplementationFile(implOf(root), ID)!.decisions).toEqual([expect.objectContaining({ reason: 'unclear-state', answer: 'commit again' })]);
    expect(h.threadsOf('builder', 'u1')).toHaveLength(1);

    const resumed = await runToEnd(h, { id: ID, answer: 'go' });
    expect(resumed.end).toEqual({ state: 'done' });
    const f = readImplementationFile(implOf(root), ID)!;
    expect(f.decisions.map((d) => d.reason)).toEqual(['unclear-state', 'gate']);
    expect(f.decisions[1]).toMatchObject({ answer: 'go', at: { wave: 'w1', unit: 'u1' } });
    expect(status(root)).toBe('');
  });

  it('[section:7x7v80zd] a failed plan commit ends waiting unclear-state at the plan; the answered resume retries the plan commit, so history keeps its own `C4s-Unit: plan` commit', async () => {
    const root = makeRepo();
    const refLock = path.join(root, '.git', `${git(root, 'symbolic-ref', 'HEAD').trim()}.lock`);
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const roles = DEFAULT_ROLES(plan);
    const h = harness({
      root,
      plan,
      roles: {
        planner: (c) => {
          // the plan's commit fails: the branch ref is locked when the planner hands over its waves
          fs.writeFileSync(refLock, '');
          roles.planner(c);
        },
      },
    });
    const base = head(root);
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(commitsSince(root, base)).toEqual([]);
    const waiting = readImplementationFile(implOf(root), ID)!;
    expect(waiting.waiting).toMatchObject({ reason: 'unclear-state', at: { wave: 'plan' } });
    expect(waiting.waves.map((w) => w.id)).toEqual(['w1']);
    expect(staged(root)).toEqual([]);

    fs.rmSync(refLock);
    const retried = await runToEnd(h, { id: ID, answer: 'commit again' });
    expect(retried.end).toEqual({ state: 'done' });
    const commits = commitsSince(root, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1']);
    expect(commits[0]!.files).toEqual([implFile(ID)]);
    expect(commits[1]!.files).toContain('src/u1.ts');
    // the planner is not asked again: the waves it handed over are the ones committed
    expect(h.threadsOf('planner')).toHaveLength(1);
    expect(fileAt(root, commits[0]!.sha, ID).waves.map((w) => w.id)).toEqual(['w1']);
    expect(status(root)).toBe('');
  });

  it('[section:dagpb1rf] a builder that keeps stopping early ends waiting no-valid-result after maxRounds attempts', async () => {
    const h = harness({
      settings: { maxRounds: 2 },
      plan: unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1'] }]),
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), `x${c.attempt}\n`);
          c.submit({ role: 'builder', status: 'stopped-early', deviations: [] });
        },
      },
    });
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'waiting', reason: 'no-valid-result' });
    expect(h.threadsOf('builder')).toHaveLength(2);
    const f = readImplementationFile(implOf(h.root), ID)!;
    expect(f.waiting).toMatchObject({ reason: 'no-valid-result', at: { wave: 'w1', unit: 'u1' } });
    expect(f.waves[0]!.units[0]!.status).toBe('building');
    expect(f.waves[0]!.units[0]!.portions[0]!.status).toBe('pending');
  });

  it('[section:1zgve19j] a turn that ends with an error outcome gets no nudges; the step goes on in a fresh thread', async () => {
    const h = harness({
      roles: {
        verifier: (c) => {
          if (c.attempt === 0) return { status: 'error', code: 'STREAM_IN_PROGRESS', message: 'a stream is in progress' };
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
    });
    const logs: string[] = [];
    const { id, run } = await startImplementation({ ...h.deps, log: (m) => logs.push(m) }, { brief: BRIEF });
    expect(id).toBe(ID);
    expect(await run).toEqual({ state: 'done' });
    const [first, second] = h.threadsOf('verifier');
    expect(first!.prompts).toHaveLength(1);
    expect(second!.id).not.toBe(first!.id);
    expect(second!.prompts).toHaveLength(1);
    expect(logs.some((m) => m.includes('STREAM_IN_PROGRESS'))).toBe(true);
  });

  it('[section:ao0op0lo] the run does not reject when the implementation file is removed before its waiting is written', async () => {
    const h = harness({
      roles: {
        verifier: (c) => {
          fs.rmSync(path.join(c.root, implFile(ID)));
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
    });
    const { run } = await h.start({ brief: BRIEF });
    const end = await run;
    expect(end.state).toBe('interrupted');
    expect(h.locks.isHeld('code')).toBe(false);
  });

  it('[section:q1eqh2kp] a deviation filed late, after the last unit commit, leaves the tree clean and the brief is marked only once it is filed', async () => {
    const h = harness({
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', 'u1.ts'), 'export const u1 = 1;\n');
          c.submit({ role: 'builder', status: 'finished', deviations: [{ kind: 'missing', description: 'Late D.' }] });
        },
      },
    });
    h.spec.failPatch = true;
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'done' });
    expect(h.spec.patches).toHaveLength(0);
    // the pending filing keeps the brief unmarked, so the done implementation stays resumable
    expect(h.spec.implemented).toBe(false);
    expect(status(h.root)).toBe('');
    const last = head(h.root);

    h.spec.failPatch = false;
    const resumed = await runToEnd(h, { id: ID });
    expect(resumed.end).toEqual({ state: 'done' });
    expect(h.spec.patches.map((p) => p.body)).toEqual([expect.stringContaining('Late D.')]);
    expect(h.spec.implemented).toBe(true);
    // ASSUMPTION:implementation-late-deviation-tree — no commit and no change in the tree after the last unit commit
    expect(head(h.root)).toBe(last);
    expect(status(h.root)).toBe('');
    // so a new implementation of the brief is not refused as WORKTREE_NOT_CLEAN
    expect((await runToEnd(h, { brief: BRIEF, new: true })).id).toBe(`${ID}-2`);
  });
});

describe('M65 implementation loop — review findings (implementation-loop round 3)', () => {
  /** A reviewer that holds the repository's `index.lock` from the given unit's review until the test lets go of it. */
  /**
   * Leaves `index.lock` behind once — at the first review of `unitId` — so the index
   * sync after that unit's commit fails. One-shot: a later run of the same harness
   * reviews `unitId` again and must not fail its sync a second time.
   */
  function lockingReviewer(unitId: string, lockPath: string): RoleHandler {
    let locked = false;
    return (c) => {
      if (c.pin.unitId === unitId && !locked) {
        locked = true;
        fs.writeFileSync(lockPath, '');
      }
      c.submit({ role: 'reviewer', verdict: 'approve', findings: [] });
    };
  }

  it('[section:7x7v80zd] a failed index sync after a unit commit is logged, the commit is reported, and the resume cleans the stale entries instead of refusing', async () => {
    const root = makeRepo();
    const lock = path.join(root, '.git', 'index.lock');
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]);
    const h = harness({ root, plan, settings: { gates: 'unit' }, roles: { reviewer: lockingReviewer('u1', lock) } });
    const base = head(root);
    const logs: string[] = [];
    const deps = { ...h.deps, log: (m: string) => logs.push(m) };

    const first = await (await startImplementation(deps, { brief: BRIEF })).run;
    // the commit exists and the run goes on to the gate — not `interrupted`
    expect(first).toEqual({ state: 'waiting', reason: 'gate' });
    const commits = commitsSince(root, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1']);
    expect(head(root)).toBe(commits[1]!.sha);
    expect(logs.some((m) => m.includes(`implementation '${ID}'`) && m.includes('syncing the repository index'))).toBe(true);

    // the sync did not happen: the repository's index still holds u1's pre-commit state
    fs.rmSync(lock);
    expect(staged(root)).toContain('src/u1.ts');
    expect(status(root)).not.toBe('');

    // the resume brings the stale entries in line and is not refused
    const resumed = await (await startImplementation(deps, { id: ID, answer: 'go' })).run;
    expect(resumed).toEqual({ state: 'done' });
    expect(commitsSince(root, base).map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1', 'u2']);
    expect(readImplementationFile(implOf(root), ID)!.decisions.map((d) => d.reason)).toEqual(['gate']);
    expect(staged(root)).toEqual([]);
    expect(status(root)).toBe('');
  });

  it('[section:7x7v80zd] a failed index sync after the last unit commit does not refuse a new implementation as WORKTREE_NOT_CLEAN, and a real change still does', async () => {
    const root = makeRepo();
    const lock = path.join(root, '.git', 'index.lock');
    const h = harness({ root, roles: { reviewer: lockingReviewer('u1', lock) } });
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'done' });
    expect(trailers(commitsSince(root, 'HEAD~1')[0]!)).toMatchObject({ 'C4s-Unit': 'u1', 'C4s-Done': 'true' });
    fs.rmSync(lock);
    expect(staged(root)).toContain('src/u1.ts');

    // a path changed in the working tree after the commit is a real change, not a stale entry
    fs.writeFileSync(path.join(root, 'src', 'u1.ts'), 'changed by hand\n');
    await expect(h.start({ brief: BRIEF, new: true })).rejects.toMatchObject({ code: WORKTREE_NOT_CLEAN });
    expect(staged(root)).toContain('src/u1.ts');

    // back to HEAD's content by hand — the index is left as the failed sync left it
    fs.writeFileSync(path.join(root, 'src', 'u1.ts'), git(root, 'show', 'HEAD:src/u1.ts'));
    expect(staged(root)).toContain('src/u1.ts');
    const second = await runToEnd(h, { brief: BRIEF, new: true });
    expect(second.id).toBe(`${ID}-2`);
    expect(second.end).toEqual({ state: 'done' });
    expect(status(root)).toBe('');
  });
});

// ── 2.1.106 (unit u9-builder-role-posture) ──────────────────────────────────

describe('M65 implementation loop — the builder posture (2.1.106, 7x7v80zd, 1zgve19j)', () => {
  it('[ac:ac-commit-unitu-nie-uruchamia-hooka-pre] the unit commit does not run a `pre-commit` hook written in the working tree', async () => {
    const root = makeRepo();
    // The repository runs its hooks from a directory of the working tree, and `.git/hooks/` has one too.
    git(root, 'config', 'core.hooksPath', 'hooks');
    const marker = path.join(root, 'HOOK_RAN');
    const hookBody = `#!/bin/sh\ntouch "${marker}"\nexit 1\n`;
    fs.writeFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), hookBody, { mode: 0o755 });
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const h = harness({
      root,
      plan,
      roles: {
        builder: (c) => {
          // The builder writes the hook file into the tree (`hooks/pre-commit`), next to its code.
          fs.mkdirSync(path.join(c.root, 'hooks'), { recursive: true });
          fs.writeFileSync(path.join(c.root, 'hooks', 'pre-commit'), hookBody, { mode: 0o755 });
          DEFAULT_ROLES(plan).builder(c);
        },
      },
    });
    const base = head(root);
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'done' });
    expect(fs.existsSync(marker)).toBe(false);
    const commits = commitsSince(root, base);
    expect(commits.map((c) => trailers(c)['C4s-Unit'])).toEqual(['plan', 'u1']);
    // The hook file is part of the unit, committed as any file — and never run.
    expect(commits[1]!.files).toContain('hooks/pre-commit');
  });

  it('[ac:ac-plik-pasujacy-do-wzorca-z-gitignore-u] a file matching a `.gitignore` pattern, created by the builder, does not enter the unit commit', async () => {
    const root = makeRepo('node_modules/\n*.log\n');
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const h = harness({
      root,
      plan,
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'build.log'), 'ignored\n');
          fs.mkdirSync(path.join(c.root, 'node_modules', 'x'), { recursive: true });
          fs.writeFileSync(path.join(c.root, 'node_modules', 'x', 'index.js'), 'ignored\n');
          DEFAULT_ROLES(plan).builder(c);
        },
      },
    });
    const base = head(root);
    await runToEnd(h);
    const unit = commitsSince(root, base)[1]!;
    expect(trailers(unit)['C4s-Unit']).toBe('u1');
    expect(unit.files.sort()).toEqual([implFile(ID), 'src/u1.ts'].sort());
    expect(unit.files).not.toContain('build.log');
    expect(unit.files.some((f) => f.startsWith('node_modules/'))).toBe(false);
    // The ignored files stay in the tree, untouched and untracked.
    expect(fs.readFileSync(path.join(root, 'build.log'), 'utf8')).toBe('ignored\n');
    expect(git(root, 'ls-files', '--', 'build.log', 'node_modules')).toBe('');
  });

  it('[section:1zgve19j] the loop holds its snapshot of the tree for the builder\'s thread alone, while the thread runs, and drops it after', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const seen: Array<[ImplementationRole, boolean]> = [];
    let h!: Harness;
    const probe = (c: TurnCall) => seen.push([c.pin.role, h.deps.results!.snapshotOf(roleThreadKey(c.root, c.pin)) !== undefined]);
    const roles = DEFAULT_ROLES(plan);
    h = harness({
      plan,
      roles: {
        planner: (c) => (probe(c), roles.planner(c)),
        builder: (c) => (probe(c), roles.builder(c)),
        verifier: (c) => (probe(c), roles.verifier(c)),
        reviewer: (c) => (probe(c), roles.reviewer(c)),
      },
    });
    await runToEnd(h);
    expect(seen).toEqual([
      ['planner', false],
      ['builder', true],
      ['verifier', false],
      ['reviewer', false],
    ]);
    const builderPin = h.threadsOf('builder')[0]!.pin;
    expect(h.deps.results!.snapshotOf(roleThreadKey(h.root, builderPin))).toBeUndefined();
  });
});

// ── 2.1.109: the checks ─────────────────────────────────────────────────────────────

/** A check's result as the runner gives it. */
function checkResult(name: string, over: Partial<CheckRunResult> = {}): CheckRunResult {
  return { name, exitCode: 0, timedOut: false, output: '', truncated: false, durationMs: 1, ...over };
}

const LINT: ImplementationCheck = { name: 'lint', run: 'npm run lint', timeoutSeconds: 60 };
const TSC: ImplementationCheck = { name: 'tsc', run: 'npm run typecheck', timeoutSeconds: 600 };

/** A script outside the repository, run by `node` — the command of a real check. */
function nodeScript(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-check-'));
  dirs.push(dir);
  const p = path.join(dir, 'check.js');
  fs.writeFileSync(p, body);
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(p)}`;
}

/** The roles of `plan`, each logging `<role> <unit>[/<portion>] r<round>` into `events` before it acts. */
function loggingRoles(plan: PlanDraftWave[], events: string[], over: Partial<Record<ImplementationRole, RoleHandler>> = {}) {
  const base = { ...DEFAULT_ROLES(plan), ...over };
  const wrap =
    (role: ImplementationRole): RoleHandler =>
    (c) => {
      if (role !== 'planner') {
        const u = readImplementationFile(implOf(c.root), ID)!.waves.flatMap((w) => w.units).find((x) => x.id === c.pin.unitId)!;
        events.push(`${role} ${c.pin.unitId}${c.pin.portionId ? `/${c.pin.portionId}` : ''} r${u.round}`);
      }
      return base[role](c);
    };
  return { planner: wrap('planner'), builder: wrap('builder'), verifier: wrap('verifier'), reviewer: wrap('reviewer') };
}

describe('M65 implementation loop — the checks (2.1.109)', () => {
  it('[ac:ac-po-finished-buildera-w-ostatniej-porc] [ac:ac-po-finished-buildera-w-porcji-ktora-n] the checks run after the builder\'s last portion, before verifying — never after a portion that is not the last', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1', 'p2', 'p3'] }]);
    const events: string[] = [];
    const h = harness({
      plan,
      settings: { checks: [LINT] },
      roles: loggingRoles(plan, events),
      runCheck: async (check, opts) => {
        const u = readImplementationFile(implOf(opts.cwd), ID)!.waves[0]!.units[0]!;
        events.push(`check ${check.name} ${u.status} ${u.portions.map((p) => p.status).join(',')}`);
        return checkResult(check.name);
      },
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(events).toEqual([
      'builder u1/p1 r1',
      'builder u1/p2 r1',
      'builder u1/p3 r1',
      // every portion done, the unit still `building`: the checks run before `verifying`
      'check lint building done,done,done',
      'verifier u1 r1',
      'reviewer u1 r1',
    ]);
  });

  it('[ac:ac-gdy-wszystkie-checki-z-settings-check] when every check ends with 0 — run in their order, in the code root — the unit goes to verifying', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const calls: Array<[string, string]> = [];
    const statuses: string[] = [];
    const h = harness({
      plan,
      settings: { checks: [TSC, LINT] },
      roles: {
        verifier: (c) => {
          statuses.push(readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!.status);
          c.submit({ role: 'verifier', verdict: 'covered', findings: [] });
        },
      },
      runCheck: async (check, opts) => {
        calls.push([check.name, opts.cwd]);
        return checkResult(check.name);
      },
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(calls).toEqual([
      ['tsc', h.root],
      ['lint', h.root],
    ]);
    expect(statuses).toEqual(['verifying']);
    expect(h.threadsOf('builder')).toHaveLength(1);
  });

  it('[ac:ac-przy-pustym-implementation-checks-uni] with no check in settings.checks the unit goes from the builder\'s finished straight to verifying', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1'] }]);
    const events: string[] = [];
    let ran = 0;
    const h = harness({
      plan,
      settings: { checks: [] },
      roles: loggingRoles(plan, events),
      runCheck: async (check) => {
        ran++;
        return checkResult(check.name);
      },
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(ran).toBe(0);
    expect(events).toEqual(['builder u1/p1 r1', 'verifier u1 r1', 'reviewer u1 r1']);
    // the file the start founded carries the empty list
    expect(readImplementationFile(implOf(h.root), ID)!.settings.checks).toEqual([]);
  });

  it('[ac:ac-check-zakonczony-kodem-roznym-od-0-wr] a check ending with a code other than 0 sends the unit back to building, round + 1, with a finding from: check; the checks after it do not run', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const calls: string[] = [];
    const seenByBuilder: unknown[] = [];
    const h = harness({
      plan,
      settings: { checks: [TSC, LINT] },
      roles: {
        builder: (c) => {
          const u = readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!;
          seenByBuilder.push({ status: u.status, round: u.round, findings: u.findings });
          DEFAULT_ROLES(plan).builder(c);
        },
      },
      runCheck: async (check) => {
        calls.push(check.name);
        // tsc fails once, with its output; then everything passes
        if (check.name === 'tsc' && calls.filter((n) => n === 'tsc').length === 1) {
          return checkResult(check.name, { exitCode: 2, output: 'src/a.ts(1,1): error TS2304' });
        }
        return checkResult(check.name);
      },
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    // round 1: tsc red — lint not run; round 2: both
    expect(calls).toEqual(['tsc', 'tsc', 'lint']);
    expect(seenByBuilder).toHaveLength(2);
    expect(seenByBuilder[0]).toEqual({ status: 'building', round: 1, findings: [] });
    const second = seenByBuilder[1] as { status: string; round: number; findings: Array<{ from: string; text: string }> };
    expect(second.status).toBe('building');
    expect(second.round).toBe(2);
    expect(second.findings).toHaveLength(1);
    expect(second.findings[0]!.from).toBe('check');
    expect(second.findings[0]!.text).toContain("Check 'tsc'");
    expect(second.findings[0]!.text).toContain('exit code 2');
    expect(second.findings[0]!.text).toContain('src/a.ts(1,1): error TS2304');
    // the fix round is not split into portions and its builder works on the findings
    expect(h.threadsOf('builder')[1]!.prompts[0]).toContain('round 2');
  });

  it('[ac:ac-check-ktory-przekracza-timeoutseconds] a check past its timeoutSeconds gives a finding from: check marked with the time limit', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    let call = 0;
    const findings: Array<{ from: string; text: string }> = [];
    const h = harness({
      plan,
      settings: { checks: [LINT] },
      roles: {
        builder: (c) => {
          findings.push(...readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!.findings);
          DEFAULT_ROLES(plan).builder(c);
        },
      },
      runCheck: async (check) =>
        ++call === 1 ? checkResult(check.name, { exitCode: null, timedOut: true, output: 'still linting…' }) : checkResult(check.name),
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.from).toBe('check');
    expect(findings[0]!.text).toContain('limit czasu');
    expect(findings[0]!.text).toContain(`${LINT.timeoutSeconds} s`);
    expect(findings[0]!.text).toContain('still linting…');
  });

  it.runIf(process.platform !== 'win32')(
    '[ac:ac-check-ktory-przekracza-timeoutseconds] with the real runner: a hanging check is killed at its limit and the unit goes on to a fix round',
    async () => {
      const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
      const hang = nodeScript('console.log("waiting forever"); setInterval(() => {}, 1000);');
      const marker = path.join(os.tmpdir(), `c4s-impl-check-hang-${process.pid}-${Date.now()}`);
      dirs.push(marker);
      // the check hangs in round 1 and passes afterwards (the marker exists from round 2 on)
      const run = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`require('fs').existsSync(${JSON.stringify(marker)}) || process.exit(9)`)} || ${hang}`;
      const findings: Array<{ from: string; text: string }> = [];
      const h = harness({
        plan,
        settings: { checks: [{ name: 'hang', run, timeoutSeconds: 1 }] },
        roles: {
          builder: (c) => {
            const u = readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!;
            findings.push(...u.findings);
            if (u.round > 1) fs.writeFileSync(marker, '');
            DEFAULT_ROLES(plan).builder(c);
          },
        },
      });
      expect((await runToEnd(h)).end).toEqual({ state: 'done' });
      expect(findings).toHaveLength(1);
      expect(findings[0]!.text).toContain('limit czasu');
      expect(findings[0]!.text).toContain('waiting forever');
    },
    30_000,
  );

  it('[ac:ac-check-zakonczony-kodem-127-przenosi-i] a check ending with 127 puts the implementation in waiting unclear-state with the unit\'s status unchanged; the answer runs the checks again, not the builder', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1', portions: ['p1'] }]);
    let missing = true;
    const calls: string[] = [];
    const h = harness({
      plan,
      settings: { checks: [TSC] },
      runCheck: async (check) => {
        calls.push(check.name);
        return missing ? checkResult(check.name, { exitCode: 127, output: 'sh: npm: command not found' }) : checkResult(check.name);
      },
    });
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    const waiting = readImplementationFile(implOf(h.root), ID)!;
    expect(waiting.waiting).toMatchObject({ at: { wave: 'w1', unit: 'u1' }, reason: 'unclear-state' });
    expect(waiting.waiting!.question).toContain("'tsc'");
    expect(waiting.waiting!.question).toContain('127');
    const u = waiting.waves[0]!.units[0]!;
    expect([u.status, u.round, u.findings]).toEqual(['building', 1, []]);
    expect(u.portions.map((p) => p.status)).toEqual(['done']);
    expect(h.threadsOf('verifier')).toHaveLength(0);

    missing = false;
    const { run } = await h.start({ id: ID, answer: 'installed npm, go on' });
    expect(await run).toEqual({ state: 'done' });
    expect(calls).toEqual(['tsc', 'tsc']);
    expect(h.threadsOf('builder')).toHaveLength(1);
    expect(h.threadsOf('verifier')).toHaveLength(1);
  });

  it('[ac:ac-check-zakonczony-kodem-127-przenosi-i] a 127 in a fix round of a unit with no portions: the answer runs the checks again, not the builder', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const calls: string[] = [];
    const h = harness({
      plan,
      settings: { checks: [TSC] },
      runCheck: async (check) => {
        calls.push(check.name);
        // round 1: red (a fix round follows); round 2: the command is missing; then green
        if (calls.length === 1) return checkResult(check.name, { exitCode: 2, output: 'error TS2304' });
        if (calls.length === 2) return checkResult(check.name, { exitCode: 127, output: 'sh: npm: command not found' });
        return checkResult(check.name);
      },
    });
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'unclear-state' });
    const u = readImplementationFile(implOf(h.root), ID)!.waves[0]!.units[0]!;
    expect([u.status, u.round]).toEqual(['building', 2]);
    expect(h.threadsOf('builder')).toHaveLength(2);

    const { run } = await h.start({ id: ID, answer: 'installed npm, go on' });
    expect(await run).toEqual({ state: 'done' });
    expect(calls).toEqual(['tsc', 'tsc', 'tsc']);
    // the round-2 builder is not called again
    expect(h.threadsOf('builder')).toHaveLength(2);
    expect(h.threadsOf('verifier')).toHaveLength(1);
  });

  it('[ac:ac-tresc-commitu-unitu-niesie-wynik-kazd] the unit commit\'s body carries the result of every check of every round: name, exit code, round', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    let lintCalls = 0;
    const h = harness({
      plan,
      settings: { checks: [TSC, LINT] },
      runCheck: async (check) => {
        if (check.name === 'lint' && ++lintCalls === 1) return checkResult(check.name, { exitCode: 1, output: 'lint: 3 problems' });
        return checkResult(check.name);
      },
    });
    const base = head(h.root);
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    const unit = commitsSince(h.root, base).find((c) => trailers(c)['C4s-Unit'] === 'u1')!;
    const lines = unit.body.split('\n');
    expect(lines).toContain('Round 1 — check tsc: exit code 0');
    expect(lines).toContain('Round 1 — check lint: exit code 1');
    expect(lines).toContain('Round 2 — check tsc: exit code 0');
    expect(lines).toContain('Round 2 — check lint: exit code 0');
    // in the order they ran, with the verdicts of the rounds between them, before the trailers
    const order = ['Round 1 — check tsc', 'Round 1 — check lint', 'Round 2 — check tsc', 'Round 2 — check lint', 'Round 2 — verifier: covered', 'C4s-Implementation'];
    const at = order.map((s) => unit.body.indexOf(s));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('[ac:ac-wyjscie-checka-dluzsze-niz-staly-limi] a check\'s output longer than the fixed limit reaches the finding cut to its head and tail', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    const loud = nodeScript(`process.stdout.write('FIRST-LINE ' + 'y'.repeat(${CHECK_OUTPUT_LIMIT * 3}) + ' LAST-LINE'); process.exit(1);`);
    let calls = 0;
    const findings: Array<{ from: string; text: string }> = [];
    const h = harness({
      plan,
      settings: { checks: [{ name: 'loud', run: loud, timeoutSeconds: 60 }] },
      roles: {
        builder: (c) => {
          findings.push(...readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!.findings);
          DEFAULT_ROLES(plan).builder(c);
        },
      },
      // the real runner the first time, a pass afterwards
      runCheck: async (check, opts) => (++calls === 1 ? runCheck(check, opts) : checkResult(check.name)),
    });
    expect((await runToEnd(h)).end).toEqual({ state: 'done' });
    expect(findings).toHaveLength(1);
    const text = findings[0]!.text;
    expect(text).toContain('FIRST-LINE');
    expect(text).toContain('LAST-LINE');
    expect(text).toMatch(/\[\d+ characters cut\]/);
    expect(text.length).toBeLessThan(CHECK_OUTPUT_LIMIT + 1_000);
  });

  it('[ac:ac-implementacja-startuje-na-head-na-kto] an implementation starts on a HEAD where a check is red; its errors reach the builder as findings from: check after the first building', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }]);
    // red at the base: src/fixed.ts does not exist; run in the code root
    const check = nodeScript("if (!require('fs').existsSync('src/fixed.ts')) { console.log('src/fixed.ts is missing'); process.exit(1); }");
    const events: string[] = [];
    const findings: Array<{ from: string; text: string }> = [];
    const h = harness({
      plan,
      settings: { checks: [{ name: 'fixed', run: check, timeoutSeconds: 60 }] },
      roles: loggingRoles(plan, events, {
        builder: (c) => {
          const u = readImplementationFile(implOf(c.root), ID)!.waves[0]!.units[0]!;
          findings.push(...u.findings);
          // the first build does not touch the error of the base; the fix round repairs it
          if (u.findings.some((f) => f.from === 'check')) fs.writeFileSync(path.join(c.root, 'src', 'fixed.ts'), 'export {};\n');
          DEFAULT_ROLES(plan).builder(c);
        },
      }),
      runCheck: async (c, opts) => {
        events.push(`check ${c.name}`);
        return runCheck(c, opts);
      },
    });
    // the start is not refused and runs no check before the first build
    const { end } = await runToEnd(h);
    expect(end).toEqual({ state: 'done' });
    expect(events).toEqual(['builder u1 r1', 'check fixed', 'builder u1 r2', 'check fixed', 'verifier u1 r2', 'reviewer u1 r2']);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.from).toBe('check');
    expect(findings[0]!.text).toContain('src/fixed.ts is missing');
  });
});

// ── the final report (2.1.109, M65 `uzoshfkk`, L21 `y5fht61t`) ──────────────────

describe('M65 final report — composed at every exit of the loop (2.1.109)', () => {
  it('[section:y5fht61t] the state maps onto `outcome`: done → done, waiting and interrupted → partial, an error → failed, running → no report', () => {
    expect(implementationOutcome('done')).toBe('done');
    expect(implementationOutcome('waiting')).toBe('partial');
    expect(implementationOutcome('interrupted')).toBe('partial');
    expect(implementationOutcome('failed')).toBe('failed');
    expect(implementationOutcome('running')).toBeNull();
  });

  it('[ac:ac-pole-decisions-raportu-koncowego-nies] `decisions` carries the builder\'s deviations accepted by the verifier, never the person\'s answers; `commits` the unit commits from the base; `conflicts` is empty', async () => {
    const plan = unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]);
    const h = harness({
      plan,
      settings: { gates: 'unit' },
      roles: {
        builder: (c) => {
          fs.writeFileSync(path.join(c.root, 'src', `${c.pin.unitId}.ts`), `export const v = '${c.pin.unitId}';\n`);
          c.submit({
            role: 'builder',
            status: 'finished',
            deviations: c.pin.unitId === 'u1' ? [{ kind: 'drift', description: 'Accepted drift of u1' }] : [],
          });
        },
      },
    });
    const base = head(h.root);

    // The gate after u1: the exit is `waiting`, the report `partial`.
    const first = await h.start({ brief: BRIEF });
    expect(await first.run).toEqual({ state: 'waiting', reason: 'gate' });
    const waiting = await first.report;
    expect(waiting.outcome).toBe('partial');
    expect(waiting.decisions).toHaveLength(1);
    expect(waiting.decisions[0]).toContain('u1: drift');
    expect(waiting.decisions[0]).toContain('Accepted drift of u1');
    expect(waiting.decisions[0]).toContain(`${ID}-p1.md`);

    // The answer goes into the file's `decisions`, not into the report's.
    const second = await h.start({ id: ID, answer: 'Go on with u2' });
    expect(await second.run).toEqual({ state: 'done' });
    const done = await second.report;
    const unitShas = commitsSince(h.root, base)
      .filter((c) => ['u1', 'u2'].includes(trailers(c)['C4s-Unit'] ?? ''))
      .map((c) => c.sha);
    expect(unitShas).toHaveLength(2);
    expect(done).toEqual({
      outcome: 'done',
      summary: expect.stringContaining('is done'),
      commits: unitShas,
      decisions: [expect.stringContaining('Accepted drift of u1')],
      conflicts: [],
    });
    expect(done.decisions.join('\n')).not.toContain('Go on with u2');
    expect(readImplementationFile(implOf(h.root), ID)!.decisions.map((d) => d.answer)).toEqual(['Go on with u2']);
  });

  it('[ac:ac-implementacja-w-waiting-daje-w-pliku] a `waiting` exit gives `outcome: partial` with the reason and the question in `summary`', async () => {
    const h = harness({ plan: unitPlan([{ wave: 'w1', id: 'u1' }, { wave: 'w1', id: 'u2' }]), settings: { gates: 'unit' } });
    const started = await h.start({ brief: BRIEF });
    await started.run;
    const report = await started.report;
    const question = readImplementationFile(implOf(h.root), ID)!.waiting!.question;
    expect(report.outcome).toBe('partial');
    expect(report.summary).toContain('(gate)');
    expect(report.summary).toContain(question);
    expect(report.conflicts).toEqual([]);
  });

  it('[ac:ac-implementacja-w-stanie-interrupted-da] a run that stops on an error reports `failed` with the error; once that memory is gone (a restart), the `interrupted` implementation reports `partial`', async () => {
    const h = harness({
      roles: {
        builder: () => {
          throw new Error('server stopped');
        },
      },
    });
    const started = await h.start({ brief: BRIEF });
    expect((await started.run).state).toBe('interrupted');
    const atExit = await started.report;
    expect(atExit.outcome).toBe('failed');
    expect(atExit.summary).toContain('server stopped');

    const file = readImplementationFile(implOf(h.root), ID)!;
    expect(implementationState(file, 'code', h.locks)).toBe('interrupted');
    // Read later in the same process: still the run's failure.
    expect(finalReport('code', file, 'interrupted', new Map(), h.deps.memory).outcome).toBe('failed');

    h.restart();
    const later = finalReport('code', file, 'interrupted', new Map(), h.deps.memory);
    expect(later.outcome).toBe('partial');
    expect(later.summary).toContain('interrupted');
    expect(later.commits).toEqual([]);
    expect(later.conflicts).toEqual([]);
  });

  it('[ac:ac-odmowa-startu-implementacji-daje-rapo] a refused start gives a report with `outcome: failed` and the refusal\'s description', async () => {
    const h = harness();
    fs.writeFileSync(path.join(h.root, 'src', 'dirty.ts'), 'export {};\n');
    const err = await h.start({ brief: BRIEF }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DomainError);
    const report = refusedStartReport(err);
    expect(report.outcome).toBe('failed');
    expect(report.summary).toContain(WORKTREE_NOT_CLEAN);
    expect(report.summary).toContain((err as DomainError).message);
    expect(report).toMatchObject({ commits: [], decisions: [], conflicts: [] });

    const notFound = await h.start({ id: 'nope' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refusedStartReport(notFound)).toMatchObject({ outcome: 'failed', summary: expect.stringContaining('IMPLEMENTATION_NOT_FOUND') });
    expect(refusedStartReport(new Error('git is missing'))).toMatchObject({ outcome: 'failed', summary: expect.stringContaining('git is missing') });
  });
});
