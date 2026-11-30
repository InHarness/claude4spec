/**
 * 2.1.103 — M65 (Brief Implementation): the implementation loop (M65 `ao0op0lo`,
 * `dagpb1rf`, `sxj0oq1u`, `q1eqh2kp`, `7x7v80zd`, `1zgve19j`, `iwlvtnj7`; L10
 * `iyzsanl9`).
 *
 * The loop is a script in the server, not a managing agent. From the
 * implementation file it works out the next step, founds a role thread for it
 * (`brief_implementation`, pinned to `{ implementationPath, role, unitId?,
 * portionId? }`), runs the turn through the M05 server function "open thread
 * and run turn", takes the role's result from the pending results (L10, key
 * `threadId`) and writes the file. The file is written by nothing else.
 *
 *  - **Start** ({@link startImplementation}) only orders the run: it checks the
 *    refusals under the loop lock, applies an answer to `waiting`, and returns
 *    the implementation's id; the run goes on in the background and its end
 *    follows from the file. The API router and `c4s implement` (later units)
 *    call it; nothing here is a route.
 *  - **One loop per working tree.** The lock lives in the server's memory,
 *    keyed by the Codebase project's id ({@link ImplementationLoopLocks}); a
 *    start while it is taken is `IMPLEMENTATION_RUNNING`, also for another
 *    implementation of the same project. It is released when the run ends
 *    (`done`, `waiting`, an error or an interruption). A restart drops it, so
 *    an implementation in progress is `interrupted` and comes back by a manual
 *    resume — the loop never gets up by itself.
 *  - **The unit's state machine** is the table of `dagpb1rf`; rounds are fix-up
 *    cycles after a verdict, portions split only the first round; `review:
 *    false` skips the reviewer; `maxRounds` stops at `waiting` `max-rounds`.
 *  - **The checks** (2.1.109, `ao0op0lo`): the only commands the loop runs
 *    from the tree are those of `settings.checks`, in the code root, one after
 *    another, after the builder's `finished` in the last portion of round one
 *    or in a fix round ({@link runChecks}); a red check is a fix round with a
 *    finding `from: check`, `127` a `waiting` `unclear-state`, and every result
 *    goes into the unit commit's body. No check runs on the base.
 *  - **Each unit ends with exactly one commit** of its files and the file
 *    (`7x7v80zd`): deviations filed as patches first, then `committed` (and
 *    `done`, or a gate's `waiting`) written, then one commit with the trailers.
 *    The file never holds a commit sha.
 *  - **The second layer** (`iwlvtnj7`): HEAD and `git status --porcelain` (with
 *    the content of each changed path) before and after every role turn; a
 *    change after a role other than the builder, or a new commit after any
 *    role, ends the step `waiting` `unclear-state`. The loop never undoes
 *    anything — no checkout, reset, stash, amend, push or branch switch.
 *  - **The file's place** (2.1.107, M65 `on2dufms`): the root of the
 *    `implementations` kind, resolved from the registry by kind
 *    (`deps.implementations`) — reads, writes, the start's refusal and the
 *    exclusions all take it from there; the pin's `implementationPath` is
 *    relative to that root; nothing assumes it lies under the code root. The
 *    file enters the repository only in a commit of the loop (the plan's or a
 *    unit's): the kind's `zapis: nie` keeps it out of the release commit.
 */
import path from 'node:path';
import {
  BRIEF_IMPLEMENTATION_CONTEXT_TYPE,
  IMPLEMENTATION_SCHEMA_VERSION,
  type ImplementationBriefRef,
  type ImplementationDeviationKind,
  type ImplementationFile,
  type ImplementationFinding,
  type ImplementationPin,
  type ImplementationPosition,
  type ImplementationRole,
  type ImplementationSettings,
  type ImplementationCheck,
  type ImplementationUnit,
  type ImplementationWaitingReason,
  type ImplementationWave,
  type ImplementationReport,
  type ImplementationReportEnd,
  failedImplementationReport,
  implementationReport,
  reportCommits,
  startRefusalReport,
} from '../../shared/implementations.js';
import { CHECK_COMMAND_NOT_FOUND, runCheck, type CheckRunResult, type RunCheckOptions } from './check-runner.js';
import { DomainError } from '../services/tags.js';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import {
  implementationAbsPath,
  implementationRelPath,
  listImplementationIds,
  implementationBaseId,
  isValidImplementationId,
  nextImplementationId,
  readImplementationFile,
  writeImplementationFile,
  type ImplementationsRoot,
} from './implementation-file.js';
import { PENDING_ROLE_RESULTS, roleThreadKey, type PendingRoleResults, type RoleDeviation, type RoleFinding, type RoleResult } from './role-results.js';
import type { PlanDraftWave } from './plan-validator.js';
import { getSpecProjectBrief, specProjectWrite, type SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import {
  CodeGitError,
  checkResultLine,
  commitFiles,
  commitMessage,
  headSha,
  implementationCommits,
  implementationFilePathspec,
  implementationsDirIgnored,
  type ImplementationCommit,
  IMPLEMENTATIONS_DIR_UNIGNORE_LINE,
  PLAN_UNIT_ID,
  TRAILER_DONE,
  TRAILER_IMPLEMENTATION,
  TRAILER_UNIT,
  syncIndexAfterLoopCommit,
  treeClean,
  treeCleanExceptImplementations,
  treeFingerprint,
  unitCommitShas,
  type TreeFingerprint,
} from './code-git.js';

// ── refusals of a start (the codes of `post-api-implementations`) ─────────────

export const IMPLEMENTATION_RUNNING = 'IMPLEMENTATION_RUNNING';
export const IMPLEMENTATION_DONE = 'IMPLEMENTATION_DONE';
export const IMPLEMENTATIONS_DIR_IGNORED = 'IMPLEMENTATIONS_DIR_IGNORED';
export const WORKTREE_NOT_CLEAN = 'WORKTREE_NOT_CLEAN';
export const ANSWER_REQUIRED = 'ANSWER_REQUIRED';
export const ANSWER_NOT_EXPECTED = 'ANSWER_NOT_EXPECTED';
export const IMPLEMENTATION_NOT_FOUND = 'IMPLEMENTATION_NOT_FOUND';
/**
 * ASSUMPTION:implementation-brief-file-name — the id of an implementation is
 * the brief's file name without its extension (M65), and the spec does not say
 * what happens when that name is not a plain id (`[A-Za-z0-9._-]`, no `..`).
 * A start of such a brief is refused under this code before anything is read
 * or written, naming the file name; the id is never rewritten (dev-0017).
 */
export const BRIEF_FILE_NAME_INVALID = 'BRIEF_FILE_NAME_INVALID';

/** A turn without a valid result gets at most this many nudges in the same thread (M65 `1zgve19j`, a constant). */
export const MAX_NUDGES = 2;

/** `answeredBy` of an answer given by a person (M65 `sxj0oq1u`). */
export const ANSWERED_BY_USER = 'user';

// ── the loop lock and the loop run (L10 `iyzsanl9`) ───────────────────────────

/**
 * The loop lock, keyed by the Codebase project's id, in the process (lifetime
 * `proces`, created on the first request, released explicitly at the end of the
 * run). Its holder is the implementation the run works on.
 */
export class ImplementationLoopLocks {
  private readonly held = new Map<string, { implementationId: string | null; run: Promise<ImplementationRunEnd> | null }>();

  /** Takes the lock for `projectId`; `false` when it is taken. */
  tryTake(projectId: string): boolean {
    if (this.held.has(projectId)) return false;
    this.held.set(projectId, { implementationId: null, run: null });
    return true;
  }

  /** Names the implementation the lock's run works on, once the start knows it. */
  setHolder(projectId: string, implementationId: string, run?: Promise<ImplementationRunEnd>): void {
    const entry = this.held.get(projectId);
    if (!entry) return;
    entry.implementationId = implementationId;
    if (run) entry.run = run;
  }

  release(projectId: string): void {
    this.held.delete(projectId);
  }

  isHeld(projectId: string): boolean {
    return this.held.has(projectId);
  }

  /** The implementation whose run holds the lock; `null` when free (or not yet named). */
  holder(projectId: string): string | null {
    return this.held.get(projectId)?.implementationId ?? null;
  }

  /** The run in progress — the loop run of L10 (lifetime `proces`); `null` when none. */
  run(projectId: string): Promise<ImplementationRunEnd> | null {
    return this.held.get(projectId)?.run ?? null;
  }
}

/** The process's locks — the one store every project context shares, so a rebuilt context keeps them. */
export const IMPLEMENTATION_LOOP_LOCKS = new ImplementationLoopLocks();

/**
 * What the loop keeps in the server's memory between steps, keyed by
 * `<projectId>/<implementationId>/<unitId>` — only what the file has no place
 * for and the repository can do without:
 *  - the deviations the builder reported that are not filed as patches yet
 *    (the file holds a deviation only with its patch path);
 *  - the verdicts and findings of every round, for the unit's commit message;
 *  - the round whose builder has finished and whose checks are left (2.1.109):
 *    a run stopped on a check (`127`, an interruption) resumes at the checks,
 *    not at the builder, in every round and in a unit with no portions.
 * ASSUMPTION:implementation-loop-memory — a restart drops all three: deviations
 * not yet filed are lost, the commit message carries the rounds since, and a
 * fix round (or a unit with no portions) stopped in its checks runs its
 * builder once more (round one of a unit with portions still resumes at the
 * checks, from the portions' `done` in the file).
 */
export class ImplementationLoopMemory {
  readonly deviations = new Map<string, RoleDeviation[]>();
  readonly verdicts = new Map<string, string[]>();
  readonly builderDone = new Map<string, number>();
  /**
   * 2.1.109 (M65 `y5fht61t`) — the error of the last run of an implementation
   * that stopped on one, keyed by `<projectId>/<implementationId>`: its final
   * report is `failed` with that description, also when read later while the
   * implementation is `interrupted`. Cleared when a new run of it starts.
   * ASSUMPTION:implementation-report-failure-memory — a restart drops it; the
   * implementation is then `interrupted`, and its report `partial`.
   */
  readonly failures = new Map<string, string>();
  /** 2.1.109 — the builder's text of every filed deviation, by its patch path, for `decisions` of the final report. */
  readonly deviationTexts = new Map<string, string>();
}

export const IMPLEMENTATION_LOOP_MEMORY = new ImplementationLoopMemory();

// ── what the loop needs ───────────────────────────────────────────────────────

/** The brief's project — read and written through the consented spec project (M64 gate). */
export interface ImplementationSpecPort {
  /**
   * The brief's window and flag. Refuses as the M64 read does
   * (`SPEC_PROJECT_NOT_CONFIRMED`, `SPEC_PROJECT_UNAVAILABLE`, …) and
   * `BRIEF_NOT_FOUND`.
   */
  readBrief(ref: { projectId: string; path: string }): Promise<{ fromRelease: string | null; toRelease: string | null; implemented: boolean }>;
  /** `create-patch` in the brief's project; answers the patch's path. */
  createPatch(
    ref: ImplementationBriefRef,
    input: { kind: ImplementationDeviationKind; desc: string; body: string },
  ): Promise<{ path: string }>;
  /** `mark-brief-implemented` in the brief's project. */
  markBriefImplemented(ref: ImplementationBriefRef): Promise<void>;
}

/** `createdBy` of the patches the loop files. */
export const PATCH_CREATED_BY = 'brief-implementation';

/**
 * The port over the code project's declared, confirmed spec projects (M64): the
 * brief read by `get_spec_project_brief`, the two writes over the spec
 * project's own operations (`m65-requires-m21`, `m65-requires-m23`).
 */
export function specProjectPort(reads: SpecProjectReadsDeps): ImplementationSpecPort {
  return {
    readBrief: async (ref) => {
      const brief = await getSpecProjectBrief(reads, { specProject: ref.projectId, path: ref.path });
      return {
        fromRelease: brief.frontmatter.from_release,
        toRelease: brief.frontmatter.to_release,
        implemented: brief.frontmatter.implemented === true,
      };
    },
    createPatch: (ref, input) =>
      specProjectWrite(reads, ref.projectId, (w) =>
        w.createPatch({ brief: ref.path, desc: input.desc, patchKind: input.kind, body: input.body, createdBy: PATCH_CREATED_BY }),
      ),
    markBriefImplemented: (ref) => specProjectWrite(reads, ref.projectId, (w) => w.markBriefImplemented(ref.path)),
  };
}

export interface ImplementationLoopDeps {
  /** The Codebase project — the lock's key. */
  projectId: string;
  /** The code root (the `sources` root's directory) — where git runs. */
  codeRoot: string;
  /**
   * 2.1.107 — the root of the `implementations` kind, resolved from the
   * registry by kind (`implementationsRoot`): where every implementation file
   * is read and written. Not derived from `codeRoot`.
   */
  implementations: ImplementationsRoot;
  /** M05 "open thread and run turn" (`ProjectContext.openThreadAndRunTurn`). */
  runTurn: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>;
  spec: ImplementationSpecPort;
  /** The project config's `implementation.*`, copied into `settings` of a new implementation. */
  defaults: () => ImplementationSettings;
  results?: PendingRoleResults;
  locks?: ImplementationLoopLocks;
  memory?: ImplementationLoopMemory;
  now?: () => Date;
  /** `createdBy` of a new implementation. */
  actor?: string;
  /** Where a run's error (or a failed patch / mark) is reported; the run itself never rejects. */
  log?: (message: string, err?: unknown) => void;
  /**
   * 2.1.109 — runs one check of `settings.checks` in the code root (M65
   * `ao0op0lo`). Default {@link runCheck}; tests pass a fake.
   */
  runCheck?: (check: ImplementationCheck, opts: RunCheckOptions) => Promise<CheckRunResult>;
}

export type StartImplementationInput =
  | { brief: { projectId: string; path: string }; new?: boolean }
  | { id: string; answer?: string };

/** How a run ended. */
export type ImplementationRunEnd =
  | { state: 'done' }
  | { state: 'waiting'; reason: ImplementationWaitingReason }
  | { state: 'interrupted'; error: string };

export interface StartImplementationResult {
  id: string;
  /** The run, already going; resolves when the lock is released. Never rejects. */
  run: Promise<ImplementationRunEnd>;
  /**
   * 2.1.109 (M65 `uzoshfkk`, `y5fht61t`) — the final report the loop composes
   * at the run's exit (`done`, `waiting`, or `failed` on an error). Resolves
   * before {@link run}. Never rejects.
   */
  report: Promise<ImplementationReport>;
}

/** The state of an implementation as seen from outside (M65 `ao0op0lo`). */
export type ImplementationState = 'running' | 'waiting' | 'interrupted' | 'done';

export function implementationState(
  file: ImplementationFile,
  projectId: string,
  locks: ImplementationLoopLocks = IMPLEMENTATION_LOOP_LOCKS,
): ImplementationState {
  // A failed commit of the last unit leaves `done` (step 2) and the `unclear-state` waiting together:
  // until its answered retry makes the commit, the implementation waits.
  if (file.waiting) return 'waiting';
  if (file.done) return 'done';
  if (locks.holder(projectId) === file.id) return 'running';
  return 'interrupted';
}

// ── start ─────────────────────────────────────────────────────────────────────

/**
 * Orders a start or a resume. All refusals are thrown before the run begins,
 * under the lock; on success the lock is held by the run until it ends.
 */
export async function startImplementation(
  deps: ImplementationLoopDeps,
  input: StartImplementationInput,
): Promise<StartImplementationResult> {
  const locks = deps.locks ?? IMPLEMENTATION_LOOP_LOCKS;
  if (!locks.tryTake(deps.projectId)) {
    throw new DomainError(
      IMPLEMENTATION_RUNNING,
      `an implementation loop already runs in this working tree (implementation '${locks.holder(deps.projectId) ?? '…'}')`,
      'wait for it to stop (done or waiting) — one loop per working tree',
    );
  }
  let handedOver = false;
  try {
    const prepared = await prepare(deps, input);
    const memory = deps.memory ?? IMPLEMENTATION_LOOP_MEMORY;
    const key = failureKey(deps.projectId, prepared.id);
    memory.failures.delete(key);
    // Every exit of the run composes the final report, before the lock is released.
    const ended = runLoop(deps, prepared).then(async (end) => {
      if (end.state === 'interrupted') memory.failures.set(key, end.error);
      return { end, report: await runEndReport(deps, prepared.id, end, memory) };
    });
    const run = ended.then((x) => x.end).finally(() => locks.release(deps.projectId));
    const report = ended.then((x) => x.report);
    locks.setHolder(deps.projectId, prepared.id, run);
    handedOver = true;
    return { id: prepared.id, run, report };
  } finally {
    if (!handedOver) locks.release(deps.projectId);
  }
}

// ── the final report (2.1.109, M65 `uzoshfkk`, L21 `y5fht61t`) ───────────────

function failureKey(projectId: string, id: string): string {
  return `${projectId}/${id}`;
}

/**
 * The final report of a refused start or resume: every refusal
 * {@link startImplementation} throws (a `DomainError` with its code and hint,
 * or any other error) is `failed`, with the refusal as its description.
 */
export function refusedStartReport(err: unknown): ImplementationReport {
  if (err instanceof DomainError) return startRefusalReport({ code: err.code, message: err.message, hint: err.hint });
  const code = typeof (err as { code?: unknown })?.code === 'string' ? ((err as { code: string }).code) : undefined;
  return startRefusalReport({ code, message: err instanceof Error ? err.message : String(err) });
}

/**
 * The final report of an implementation that is not running (`state` other
 * than `running`), as `GET /api/implementations/:id` answers it: from the file,
 * the unit shas found in history, and — for an `interrupted` one whose last
 * run in this process stopped on an error — that error (`failed`).
 */
export function finalReport(
  projectId: string,
  file: ImplementationFile,
  state: Exclude<ImplementationState, 'running'>,
  shas: ReadonlyMap<string, string>,
  memory: ImplementationLoopMemory = IMPLEMENTATION_LOOP_MEMORY,
): ImplementationReport {
  const failure = state === 'interrupted' ? memory.failures.get(failureKey(projectId, file.id)) : undefined;
  const end: ImplementationReportEnd = failure !== undefined ? { state: 'failed', error: failure } : { state };
  return implementationReport(file, end, reportCommits(file, shas), memory.deviationTexts);
}

/** The report of the run's exit; never rejects — a report that cannot be composed is `failed` with why. */
async function runEndReport(
  deps: ImplementationLoopDeps,
  id: string,
  end: ImplementationRunEnd,
  memory: ImplementationLoopMemory,
): Promise<ImplementationReport> {
  const failure = end.state === 'interrupted' ? end.error : null;
  const reportEnd: ImplementationReportEnd =
    failure !== null ? { state: 'failed', error: failure } : end.state === 'done' ? { state: 'done' } : { state: 'waiting' };
  try {
    const file = readImplementationFile(deps.implementations, id);
    if (!file) {
      return failedImplementationReport(
        `Implementation '${id}' failed: ${failure ?? 'its implementation file is gone from the working tree'}.`,
      );
    }
    const shas = await unitCommitShas(deps.codeRoot, id);
    return implementationReport(file, reportEnd, reportCommits(file, shas), memory.deviationTexts);
  } catch (err) {
    deps.log?.(`implementation '${id}': the final report could not be composed`, err);
    const why = err instanceof Error ? err.message : String(err);
    return failedImplementationReport(
      `Implementation '${id}' failed: ${failure !== null ? `${failure}; ` : ''}the final report could not be composed (${why}).`,
    );
  }
}

interface PreparedRun {
  id: string;
  /** The person's answer, as an additional instruction of the repeated step (`unclear-state`, `no-valid-result`). */
  instruction: string | null;
  /** `unclear-state` answered: the current tree and HEAD are taken as expected. */
  acceptState: boolean;
}

async function prepare(deps: ImplementationLoopDeps, input: StartImplementationInput): Promise<PreparedRun> {
  const { codeRoot, implementations } = deps;
  if (await implementationsDirIgnored(codeRoot, implementations)) {
    const shown = path.relative(codeRoot, implementations.dir).split(path.sep).join('/');
    throw new DomainError(
      IMPLEMENTATIONS_DIR_IGNORED,
      `the directory ${shown}/ of the implementations root is ignored by git in the code repository`,
      `add the line \`${IMPLEMENTATIONS_DIR_UNIGNORE_LINE}\` to .gitignore — the loop does not write it itself`,
    );
  }

  if ('brief' in input) {
    const ref = input.brief;
    const baseId = implementationBaseId(ref.path);
    if (!isValidImplementationId(baseId)) {
      throw new DomainError(
        BRIEF_FILE_NAME_INVALID,
        `the brief's file name '${baseId}' cannot be an implementation id: the id is the file name without its extension, and it may hold only letters A-Z a-z, digits, '.', '_' and '-' (never '..')`,
        'rename the brief file in the spec project so that its name holds only those characters, then start again',
      );
    }
    const mine = listImplementationIds(implementations)
      .map((id) => readImplementationFile(implementations, id))
      .filter((f): f is ImplementationFile => f !== null && f.brief.projectId === ref.projectId && f.brief.path === ref.path);
    if (!input.new && mine.length > 0) {
      // A start for a brief with an implementation is its resume (unfinished) or a refusal (done).
      const open = mine.find((f) => !f.done || f.waiting);
      if (!open) {
        throw new DomainError(IMPLEMENTATION_DONE, `the brief's implementation '${mine[mine.length - 1]!.id}' is done`, 'start a new one explicitly (`new: true`)');
      }
      return prepare(deps, { id: open.id });
    }
    // A failed index sync after the last loop commit leaves stale entries, not a change (code-git `commitFiles`).
    await syncIndexAfterLoopCommit(codeRoot, deps.log);
    if (!(await treeClean(codeRoot))) {
      throw new DomainError(WORKTREE_NOT_CLEAN, 'the working tree of the code repository is not clean', 'commit or put aside the changes before a new implementation');
    }
    const brief = await deps.spec.readBrief(ref);
    const id = nextImplementationId(ref.path, listImplementationIds(implementations));
    const settings = { ...deps.defaults() };
    const file: ImplementationFile = {
      $schemaVersion: IMPLEMENTATION_SCHEMA_VERSION,
      id,
      brief: {
        projectId: ref.projectId,
        path: ref.path,
        // ASSUMPTION:implementation-open-window — an open end of the brief's window is written as `initial` / `current`.
        fromRelease: brief.fromRelease ?? 'initial',
        toRelease: brief.toRelease ?? 'current',
      },
      createdAt: now(deps).toISOString(),
      createdBy: deps.actor ?? ANSWERED_BY_USER,
      baseSha: await headSha(codeRoot),
      settings,
      done: false,
      // The skeleton comes from the planner and enters the plan's commit.
      waves: [],
      waiting: null,
      decisions: [],
    };
    writeImplementationFile(implementations, file);
    return { id, instruction: null, acceptState: false };
  }

  const file = readImplementationFile(implementations, input.id);
  if (!file) throw new DomainError(IMPLEMENTATION_NOT_FOUND, `implementation '${input.id}' not found`);
  const brief = await deps.spec.readBrief(file.brief);
  const answer = typeof input.answer === 'string' && input.answer.trim() !== '' ? input.answer.trim() : null;
  if (file.done && !file.waiting) {
    // A done implementation is resumable only for its pending marking of the brief.
    // (`done` with a `waiting`: the last unit's commit failed after step (2) — it is answered below.)
    if (brief.implemented) throw new DomainError(IMPLEMENTATION_DONE, `implementation '${file.id}' is done`);
    if (answer !== null) throw new DomainError(ANSWER_NOT_EXPECTED, `implementation '${file.id}' is not waiting`);
    return { id: file.id, instruction: null, acceptState: false };
  }
  if (file.waiting && answer === null) {
    // An interrupted unit commit whose step (2) already wrote the gate's `waiting`:
    // the resume only finishes that commit — the gate is asked once, after it.
    if (file.waiting.reason === 'gate' && (await interruptedCommit(codeRoot, file))) return { id: file.id, instruction: null, acceptState: false };
    throw new DomainError(ANSWER_REQUIRED, `implementation '${file.id}' is waiting (${file.waiting.reason}): ${file.waiting.question}`, 'resume it with an answer');
  }
  if (!file.waiting && answer !== null) {
    throw new DomainError(ANSWER_NOT_EXPECTED, `implementation '${file.id}' is not waiting`, 'resume it without an answer');
  }
  if (!file.waiting || answer === null) return { id: file.id, instruction: null, acceptState: false };

  // The answer: the loop, already holding the lock, appends it to `decisions`,
  // takes `waiting` off and goes on (M65 `ao0op0lo`, `sxj0oq1u`).
  const waiting = file.waiting;
  file.decisions.push({
    at: waiting.at,
    reason: waiting.reason,
    question: waiting.question,
    answer,
    answeredAt: now(deps).toISOString(),
    answeredBy: ANSWERED_BY_USER,
  });
  file.waiting = null;
  const unit = waiting.at.unit !== undefined ? findUnit(file, waiting.at.unit) : null;
  let prepared: PreparedRun = { id: file.id, instruction: null, acceptState: false };
  switch (waiting.reason) {
    case 'gate':
      break;
    case 'max-rounds':
      // The answer becomes a `from: user` finding; the limit counts afresh from
      // the current round (see `roundLimit`), and the builder starts.
      if (unit) unit.findings.push({ from: 'user', file: '', line: 0, text: answer });
      break;
    case 'unclear-state':
      prepared = { id: file.id, instruction: answer, acceptState: true };
      break;
    case 'no-valid-result':
      prepared = { id: file.id, instruction: answer, acceptState: false };
      break;
  }
  writeImplementationFile(implementations, file);
  return prepared;
}

// ── the run ───────────────────────────────────────────────────────────────────

function now(deps: ImplementationLoopDeps): Date {
  return deps.now ? deps.now() : new Date();
}

/**
 * The unit `committed` in the working file but absent from history: its commit
 * was interrupted after step (2) of the unit's commit wrote the file.
 */
async function interruptedCommit(codeRoot: string, file: ImplementationFile, commits?: ImplementationCommit[]): Promise<ImplementationUnit | null> {
  const units = file.waves.flatMap((w) => w.units).filter((u) => u.status === 'committed');
  if (units.length === 0) return null;
  const inHistory = new Set((commits ?? (await implementationCommits(codeRoot, file.id))).map((c) => c.unit));
  return units.find((u) => !inHistory.has(u.id)) ?? null;
}

function findUnit(file: ImplementationFile, unitId: string): ImplementationUnit | null {
  for (const w of file.waves) for (const u of w.units) if (u.id === unitId) return u;
  return null;
}

function waveOf(file: ImplementationFile, unitId: string): ImplementationWave {
  return file.waves.find((w) => w.units.some((u) => u.id === unitId))!;
}

function memoryKey(deps: ImplementationLoopDeps, id: string, unitId: string): string {
  return `${deps.projectId}/${id}/${unitId}`;
}

/**
 * The round past which the unit waits `max-rounds`: `maxRounds`, counted
 * afresh from the current round after every answer to `max-rounds` at the unit
 * (the answered round is round one of the new count).
 */
export function roundLimit(file: ImplementationFile, unitId: string): number {
  const answered = file.decisions.filter((d) => d.reason === 'max-rounds' && d.at.unit === unitId).length;
  return file.settings.maxRounds * (answered + 1);
}

class StepWaiting extends Error {
  constructor(
    readonly reason: ImplementationWaitingReason,
    readonly at: ImplementationPosition,
    readonly question: string,
  ) {
    super(question);
  }
}

interface RunCtx {
  deps: ImplementationLoopDeps;
  id: string;
  /** `<id>.json` — relative to the implementations root (the pin's `implementationPath`). */
  relPath: string;
  instruction: string | null;
  acceptState: boolean;
  results: PendingRoleResults;
  memory: ImplementationLoopMemory;
  /** The builder's `stopped-early` results of this run, per step (`<unitId>/<portionId | round>`). */
  stoppedEarly: Map<string, number>;
}

async function runLoop(deps: ImplementationLoopDeps, prepared: PreparedRun): Promise<ImplementationRunEnd> {
  const ctx: RunCtx = {
    deps,
    id: prepared.id,
    relPath: implementationRelPath(prepared.id),
    instruction: prepared.instruction,
    acceptState: prepared.acceptState,
    results: deps.results ?? PENDING_ROLE_RESULTS,
    memory: deps.memory ?? IMPLEMENTATION_LOOP_MEMORY,
    stoppedEarly: new Map(),
  };
  // Let the start return before the first step (`202` before the loop acts).
  await Promise.resolve();
  try {
    for (;;) {
      const end = await step(ctx);
      if (end) return end;
    }
  } catch (err) {
    if (err instanceof StepWaiting) {
      // The waiting's own write may fail too (the file removed, an fs error): the run still never rejects.
      try {
        const file = read(ctx);
        file.waiting = { at: err.at, since: now(deps).toISOString(), reason: err.reason, question: err.question };
        writeImplementationFile(deps.implementations, file);
        return { state: 'waiting', reason: err.reason };
      } catch (writeErr) {
        return interrupted(ctx, writeErr);
      }
    }
    return interrupted(ctx, err);
  }
}

function interrupted(ctx: RunCtx, err: unknown): ImplementationRunEnd {
  ctx.deps.log?.(`implementation '${ctx.id}': the run stopped on an error`, err);
  return { state: 'interrupted', error: err instanceof Error ? err.message : String(err) };
}

function read(ctx: RunCtx): ImplementationFile {
  const file = readImplementationFile(ctx.deps.implementations, ctx.id);
  if (!file) throw new DomainError(IMPLEMENTATION_NOT_FOUND, `implementation '${ctx.id}' disappeared from the working tree`);
  return file;
}

/** The run's log, prefixed with the implementation. */
function logOf(ctx: RunCtx): (message: string, err?: unknown) => void {
  return (message, err) => ctx.deps.log?.(`implementation '${ctx.id}': ${message}`, err);
}

function write(ctx: RunCtx, file: ImplementationFile): void {
  writeImplementationFile(ctx.deps.implementations, file);
}

/** The implementation file as a pathspec of the loop's commits — wherever its root lies in the repository. */
function filePathspec(ctx: RunCtx): Promise<string> {
  return implementationFilePathspec(ctx.deps.codeRoot, implementationAbsPath(ctx.deps.implementations, ctx.id));
}

/** One step of the loop; an end when the run stops. */
async function step(ctx: RunCtx): Promise<ImplementationRunEnd | null> {
  const { deps } = ctx;
  const file = read(ctx);
  const commits = await implementationCommits(deps.codeRoot, ctx.id);
  // A unit `committed` in the working file but absent from history: its commit
  // was interrupted after the file was written (step 2) — finish it first, even
  // when that write already set `done` or a gate's `waiting`, and keep what
  // step (2) wrote: the gate is not computed (nor asked) a second time.
  const pendingCommit = await interruptedCommit(deps.codeRoot, file, commits);
  if (pendingCommit) {
    // 2.1.106: a failed loop commit waited `unclear-state`; its answer takes the current HEAD as
    // expected, and the gate its waiting replaced is put back before the retried commit
    // (ASSUMPTION:dev-1070).
    const accepted = ctx.acceptState;
    ctx.acceptState = false;
    if (!accepted) {
      await expectHead(ctx, pendingCommit.baseSha ?? commits[0]?.sha ?? file.baseSha, { wave: waveOf(file, pendingCommit.id).id, unit: pendingCommit.id });
    } else if (!file.waiting && !file.done) {
      const gate = gateAfter(deps, file, pendingCommit);
      if (gate) {
        file.waiting = gate;
        write(ctx, file);
      }
    }
    await fileDeviations(ctx, file, pendingCommit);
    return makeUnitCommit(ctx, file, pendingCommit);
  }
  if (file.done) {
    await fileLateDeviations(ctx, file);
    await markBriefWhenFiled(ctx, file);
    return { state: 'done' };
  }
  if (file.waiting) return { state: 'waiting', reason: file.waiting.reason };

  if (file.waves.length === 0) {
    // ASSUMPTION:implementation-plan-position — before the plan exists, `waiting.at` is `{ wave: 'plan' }`.
    if (ctx.acceptState) ctx.acceptState = false;
    else await expectHead(ctx, file.baseSha, { wave: PLAN_UNIT_ID });
    await planStep(ctx, file);
    return null;
  }

  if (!commits.some((c) => c.unit === PLAN_UNIT_ID)) {
    // 2.1.106: the waves are written but the plan's commit failed (`unclear-state`, answered
    // "commit again"): the plan commit is retried before any unit, so history keeps its
    // `C4s-Unit: plan` commit and the plan never rides in the first unit's commit.
    if (ctx.acceptState) ctx.acceptState = false;
    else await expectHead(ctx, file.baseSha, { wave: PLAN_UNIT_ID });
    await commitPlan(ctx, file);
    return null;
  }

  const unit = file.waves.flatMap((w) => w.units).find((u) => u.status !== 'committed');
  if (!unit) {
    // Every unit committed and none carries `done` (not reachable through the loop's own commits).
    file.done = true;
    write(ctx, file);
    return null;
  }
  const wave = waveOf(file, unit.id);
  const at: ImplementationPosition = { wave: wave.id, unit: unit.id };
  const inProgress = unit.status !== 'pending' && unit.baseSha !== null;
  const expected = inProgress ? unit.baseSha! : (commits[0]?.sha ?? file.baseSha);

  if (ctx.acceptState) {
    // `unclear-state` answered: the current tree and HEAD are the expected ones; the unit's base moves to HEAD.
    ctx.acceptState = false;
    if (inProgress) {
      unit.baseSha = await headSha(deps.codeRoot);
      write(ctx, file);
    } else {
      await startUnit(ctx, file, unit);
    }
    return null;
  }
  await expectHead(ctx, expected, at);

  switch (unit.status) {
    case 'pending':
      await syncIndexAfterLoopCommit(deps.codeRoot, deps.log);
      if (!(await treeCleanExceptImplementations(deps.codeRoot, deps.implementations))) {
        throw new StepWaiting('unclear-state', at, `the working tree is not clean before unit '${unit.id}' — take the current tree as the unit's start?`);
      }
      await startUnit(ctx, file, unit);
      return null;
    case 'building':
      await buildStep(ctx, file, unit, at);
      return null;
    case 'verifying':
      return verifyStep(ctx, file, unit, at);
    case 'reviewing':
      return reviewStep(ctx, file, unit, at);
    case 'committed':
      return null; // not reached: `unit` is the first one not committed
  }
}

async function expectHead(ctx: RunCtx, expected: string, at: ImplementationPosition): Promise<void> {
  const head = await headSha(ctx.deps.codeRoot);
  if (head !== expected) {
    throw new StepWaiting(
      'unclear-state',
      at,
      `HEAD is ${head}, the loop expected ${expected} — a commit outside the loop? Take the current tree and HEAD as expected?`,
    );
  }
}

/** `pending` → `building`, round 1, `baseSha` = HEAD. */
async function startUnit(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit): Promise<void> {
  unit.status = 'building';
  unit.round = 1;
  unit.baseSha = await headSha(ctx.deps.codeRoot);
  unit.findings = [];
  write(ctx, file);
}

// ── the role steps ────────────────────────────────────────────────────────────

const WITH_INSTRUCTION = (prompt: string, instruction: string | null) =>
  instruction ? `${prompt}\n\nAn additional instruction from the person: ${instruction}` : prompt;

const NUDGE =
  'Your turn ended without a valid result. Call submit_result now with the result of your role, fixing what it refused if it did.';

/**
 * Runs one step of a role: a fresh pinned thread, at most {@link MAX_NUDGES}
 * nudges in it, then — without a valid result — a failed attempt and a fresh
 * thread; after `maxRounds` failed attempts `waiting` `no-valid-result`. Every
 * turn is checked by the second layer.
 */
async function runRole(
  ctx: RunCtx,
  file: ImplementationFile,
  pin: ImplementationPin,
  prompt: string,
  at: ImplementationPosition,
): Promise<RoleResult> {
  const { deps } = ctx;
  const maxAttempts = file.settings.maxRounds;
  for (let attempt = 1; ; attempt++) {
    const instruction = ctx.instruction;
    ctx.instruction = null;
    const outcome = await oneThread(ctx, pin, WITH_INSTRUCTION(prompt, instruction), at);
    if ('waiting' in outcome) throw outcome.waiting;
    if (outcome.result) return outcome.result;
    if (attempt >= maxAttempts) {
      throw new StepWaiting(
        'no-valid-result',
        at,
        `the ${pin.role} gave no valid result in ${attempt} attempts — how should the step go on?`,
      );
    }
    deps.log?.(`implementation '${ctx.id}': ${pin.role} attempt ${attempt} gave no valid result; a fresh thread`);
  }
}

async function oneThread(
  ctx: RunCtx,
  pin: ImplementationPin,
  prompt: string,
  at: ImplementationPosition,
): Promise<{ result: RoleResult | null } | { waiting: StepWaiting }> {
  const { deps } = ctx;
  const before = await treeFingerprint(deps.codeRoot);
  // 2.1.106 (M65 `1zgve19j`): the builder's snapshot from before its thread, without the
  // implementation file — `submit_result` refuses a `finished` that changed nothing (`NO_CHANGES`).
  const snapshotKey = roleThreadKey(deps.codeRoot, pin);
  if (pin.role === 'builder') {
    ctx.results.setSnapshot(snapshotKey, await treeFingerprint(deps.codeRoot, { withoutImplementations: deps.implementations }));
  }
  try {
    return await runThread(ctx, pin, prompt, at, before);
  } finally {
    ctx.results.clearSnapshot(snapshotKey);
  }
}

async function runThread(
  ctx: RunCtx,
  pin: ImplementationPin,
  prompt: string,
  at: ImplementationPosition,
  before: TreeFingerprint,
): Promise<{ result: RoleResult | null } | { waiting: StepWaiting }> {
  const { deps } = ctx;
  const title = pin.unitId ? `${pin.role} — ${pin.unitId}${pin.portionId ? ` / ${pin.portionId}` : ''}` : `${pin.role} — ${ctx.id}`;
  // 2.1.108 (M65 `9db3elwt`): no `model` and no `effort` — the loop picks neither and keeps
  // neither in `settings`. The server function resolves them (M05 `nue74ncb`, `2fzrop8j`):
  // this fresh thread runs on the default model at `medium`, and a nudge below, in the same
  // thread, runs on the turn-1 values (M05 `z9g82hug`).
  const turn = await deps.runTurn({
    thread: { contextType: BRIEF_IMPLEMENTATION_CONTEXT_TYPE, title, implementationPin: pin },
    prompt,
  });
  const threadId = turn.threadId;
  let outcome = turn.outcome;
  for (let nudges = 0; ; nudges++) {
    const changed = await secondLayer(deps.codeRoot, pin.role, before);
    if (changed) {
      ctx.results.discard(threadId);
      return { waiting: new StepWaiting('unclear-state', at, changed) };
    }
    const result = ctx.results.take(threadId);
    if (result && result.role === pin.role) return { result };
    if (outcome.status !== 'completed') {
      // The turn itself failed (a stream in progress, an ask timeout, the model): no nudge into that
      // thread — the attempt fails and the step goes on in a fresh one.
      deps.log?.(`implementation '${ctx.id}': the ${pin.role}'s turn ended with ${outcome.code} (${outcome.message}); a fresh attempt`);
      return { result: null };
    }
    if (nudges >= MAX_NUDGES) return { result: null };
    outcome = (await deps.runTurn({ thread: { threadId }, prompt: NUDGE })).outcome;
  }
}

/** The second layer (M65 `iwlvtnj7`): the question of `unclear-state`, or `null` when nothing moved that may not. */
async function secondLayer(codeRoot: string, role: ImplementationRole, before: TreeFingerprint): Promise<string | null> {
  const after = await treeFingerprint(codeRoot);
  if (after.head !== before.head) {
    return `a new commit appeared during the ${role}'s thread (HEAD ${before.head} → ${after.head}); the loop undid nothing — take the current tree and HEAD as expected?`;
  }
  if (role !== 'builder' && after.status !== before.status) {
    return `the working tree changed during the ${role}'s thread, which writes nothing; the change stays in the tree — take the current tree as expected?`;
  }
  return null;
}

function pinOf(ctx: RunCtx, role: ImplementationRole, unitId?: string, portionId?: string): ImplementationPin {
  return {
    implementationPath: ctx.relPath,
    role,
    ...(unitId !== undefined ? { unitId } : {}),
    ...(portionId !== undefined ? { portionId } : {}),
  };
}

async function planStep(ctx: RunCtx, file: ImplementationFile): Promise<void> {
  const at = { wave: PLAN_UNIT_ID };
  const result = await runRole(
    ctx,
    file,
    pinOf(ctx, 'planner'),
    `Plan the implementation of the brief ${file.brief.path} (${file.brief.fromRelease} → ${file.brief.toRelease}): read it with get_brief, cut it into waves, units and portions, check the draft with validate_plan and hand the waves over with submit_result.`,
    at,
  );
  if (result.role !== 'planner') return;
  const fresh = read(ctx);
  fresh.waves = skeletonOf(result.waves);
  write(ctx, fresh);
  await commitPlan(ctx, fresh);
}

/** The plan's commit: the implementation file with its waves, `C4s-Unit: plan`. */
async function commitPlan(ctx: RunCtx, fresh: ImplementationFile): Promise<void> {
  const at = { wave: PLAN_UNIT_ID };
  await loopCommit(ctx, at, async () => commitFiles(
    ctx.deps.codeRoot,
    commitMessage(
      `Plan of the implementation ${ctx.id}`,
      `Brief ${fresh.brief.projectId}:${fresh.brief.path} (${fresh.brief.fromRelease} → ${fresh.brief.toRelease}): ${fresh.waves.length} wave(s), ${fresh.waves.reduce((n, w) => n + w.units.length, 0)} unit(s).`,
      [
        [TRAILER_IMPLEMENTATION, ctx.id],
        [TRAILER_UNIT, PLAN_UNIT_ID],
      ],
    ),
    [await filePathspec(ctx)],
    { log: logOf(ctx) },
  ));
}

/**
 * 2.1.106 (M65 `7x7v80zd`): a loop commit that fails (git hooks are off, so a
 * lock, a broken repository) ends the step `waiting` `unclear-state`.
 */
async function loopCommit(ctx: RunCtx, at: ImplementationPosition, commit: () => Promise<string>): Promise<string> {
  try {
    return await commit();
  } catch (err) {
    if (!(err instanceof CodeGitError)) throw err;
    logOf(ctx)('the loop commit failed', err);
    throw new StepWaiting('unclear-state', at, `the loop's commit failed (${err.message}); the tree is left as it is — take the current tree and HEAD as expected and commit again?`);
  }
}

/** The skeleton, written once: every unit `pending`, round 0, no base, every portion `pending`. */
export function skeletonOf(waves: PlanDraftWave[]): ImplementationWave[] {
  return waves.map((w) => ({
    id: w.id,
    title: w.title,
    units: w.units.map((u) => ({
      id: u.id,
      title: u.title,
      goal: u.goal,
      dependsOn: [...u.dependsOn],
      read: u.read,
      portions: u.portions.map((p) => ({ id: p.id, scope: p.scope, status: 'pending' as const })),
      status: 'pending' as const,
      round: 0,
      baseSha: null,
      findings: [],
      deviations: [],
    })),
  }));
}

async function buildStep(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit, at: ImplementationPosition): Promise<void> {
  if (unit.round > roundLimit(file, unit.id)) {
    throw new StepWaiting('max-rounds', at, `unit '${unit.id}' reached round ${unit.round}, over maxRounds ${file.settings.maxRounds} — how should the builder go on?`);
  }
  // 2.1.109: round one with every portion done and the unit still `building` — the builder's
  // part of the round is over and only its checks are left (a run stopped on a check's `127`
  // and answered, or interrupted): the checks run again, the builder does not.
  // Any round, with or without portions: the loop's memory says this round's builder finished.
  const doneKey = memoryKey(ctx.deps, ctx.id, unit.id);
  if (
    ctx.memory.builderDone.get(doneKey) === unit.round ||
    (unit.round === 1 && unit.portions.length > 0 && unit.portions.every((p) => p.status === 'done'))
  ) {
    await runChecks(ctx, file, unit, at);
    return;
  }
  const portion = unit.round === 1 ? unit.portions.find((p) => p.status === 'pending') : undefined;
  const prompt =
    unit.round === 1
      ? `Build unit ${unit.id} — ${unit.title}${portion ? `, portion ${portion.id}: ${portion.scope}` : ''}. Read your unit with get_my_unit, change the code, and finish with submit_result (finished, or stopped-early when the work does not fit the turn), reporting deviations from the brief.`
      : `Fix unit ${unit.id} — ${unit.title}, round ${unit.round}: work through the open findings from get_my_unit across the whole unit, and finish with submit_result.`;
  const result = await runRole(ctx, file, pinOf(ctx, 'builder', unit.id, portion?.id), prompt, at);
  if (result.role !== 'builder') return;
  const fresh = read(ctx);
  const u = findUnit(fresh, unit.id)!;
  if (result.deviations.length > 0) {
    const key = memoryKey(ctx.deps, ctx.id, u.id);
    ctx.memory.deviations.set(key, [...(ctx.memory.deviations.get(key) ?? []), ...result.deviations]);
  }
  if (result.status === 'stopped-early') {
    // The same portion again, in a fresh thread, as the next attempt of the step — and like
    // every attempt it counts: after `maxRounds` of them the implementation waits.
    const stepKey = `${u.id}/${portion?.id ?? `round-${u.round}`}`;
    const stops = (ctx.stoppedEarly.get(stepKey) ?? 0) + 1;
    ctx.stoppedEarly.set(stepKey, stops);
    if (stops >= fresh.settings.maxRounds) {
      throw new StepWaiting(
        'no-valid-result',
        at,
        `the builder stopped early ${stops} times at unit '${u.id}'${portion ? `, portion '${portion.id}'` : ''} — how should the step go on?`,
      );
    }
    return;
  }
  if (portion) {
    const p = u.portions.find((x) => x.id === portion.id)!;
    p.status = 'done';
    // A portion that is not the last: the next portion, and no check runs.
    if (u.portions.some((x) => x.status === 'pending')) {
      write(ctx, fresh);
      return;
    }
  }
  // The last portion of round one, or a fix round: the portion's `done` is in the file and the
  // round's finished builder in the loop's memory before any check runs, so a check that stops
  // the run does not repeat the builder.
  write(ctx, fresh);
  ctx.memory.builderDone.set(memoryKey(ctx.deps, ctx.id, u.id), u.round);
  await runChecks(ctx, fresh, u, at);
}

/**
 * 2.1.109 (M65 `ao0op0lo`, `dagpb1rf`, `sxj0oq1u`): the checks of
 * `settings.checks`, after the builder's `finished` in the last portion of
 * round one or in a fix round — in the code root, one after another, each with
 * its `timeoutSeconds`. Every result goes into the unit commit's body. The
 * first check that does not end with `0` decides:
 *  - `127` (the shell did not find the command) — `waiting` `unclear-state`,
 *    the status unchanged;
 *  - any other code, or the time limit exceeded — `building`, round + 1, one
 *    finding `from: check` with the check's name, exit code and cut output.
 * All `0` (or no check at all) — `verifying`. There is no base check: a check
 * red already at the base fails here, after the first `building`, like any other.
 */
async function runChecks(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit, at: ImplementationPosition): Promise<void> {
  const { deps } = ctx;
  const run = deps.runCheck ?? runCheck;
  for (const check of file.settings.checks ?? []) {
    const result = await run(check, { cwd: deps.codeRoot });
    rememberVerdict(ctx, unit, checkResultLine(unit.round, result, check.timeoutSeconds));
    if (!result.timedOut && result.exitCode === 0) continue;
    if (!result.timedOut && result.exitCode === CHECK_COMMAND_NOT_FOUND) {
      throw new StepWaiting(
        'unclear-state',
        at,
        `the check '${check.name}' ended with exit code 127: the shell did not find its command (\`${check.run}\`) — install the command or fix implementation.checks, then answer to run the checks again?`,
      );
    }
    nextRound(unit, [checkFinding(unit.round, check, result)]);
    write(ctx, file);
    ctx.memory.builderDone.delete(memoryKey(deps, ctx.id, unit.id));
    return;
  }
  unit.status = 'verifying';
  write(ctx, file);
  ctx.memory.builderDone.delete(memoryKey(deps, ctx.id, unit.id));
}

/** The finding of a check that did not end with `0`: its name, exit code (or the time limit) and cut output. */
export function checkFinding(round: number, check: ImplementationCheck, result: CheckRunResult): ImplementationFinding {
  const head = result.timedOut
    ? `Check '${check.name}' (\`${check.run}\`), round ${round}: time limit (limit czasu) — killed after ${check.timeoutSeconds} s, no exit code.`
    : `Check '${check.name}' (\`${check.run}\`), round ${round}: exit code ${result.exitCode}.`;
  const output = result.output.trim() === '' ? '(no output)' : result.output;
  return { from: 'check', file: '', line: 0, text: `${head}\n\n${output}` };
}

/** One line of the unit commit's body, kept in the loop's memory until the commit. */
function rememberVerdict(ctx: RunCtx, unit: ImplementationUnit, line: string): void {
  const key = memoryKey(ctx.deps, ctx.id, unit.id);
  ctx.memory.verdicts.set(key, [...(ctx.memory.verdicts.get(key) ?? []), line]);
}

function asFindings(from: 'verifier' | 'reviewer', findings: RoleFinding[]): ImplementationFinding[] {
  return findings.map((f) => ({ from, file: f.file, line: f.line, text: f.text }));
}

function logVerdict(ctx: RunCtx, unit: ImplementationUnit, role: 'verifier' | 'reviewer', verdict: string, findings: RoleFinding[]): void {
  const lines = [`Round ${unit.round} — ${role}: ${verdict}`, ...findings.map((f) => `  - ${f.file}:${f.line} ${f.text}`)];
  rememberVerdict(ctx, unit, lines.join('\n'));
}

/**
 * A verdict with findings: `building`, round + 1, the findings. Past the limit
 * the build step stops `waiting` `max-rounds` with the status unchanged.
 */
function nextRound(unit: ImplementationUnit, findings: ImplementationFinding[]): void {
  unit.status = 'building';
  unit.round += 1;
  unit.findings = findings;
}

async function verifyStep(
  ctx: RunCtx,
  file: ImplementationFile,
  unit: ImplementationUnit,
  at: ImplementationPosition,
): Promise<ImplementationRunEnd | null> {
  const result = await runRole(
    ctx,
    file,
    pinOf(ctx, 'verifier', unit.id),
    `Verify unit ${unit.id} — ${unit.title}: from get_unit_diff and the unit's read, judge whether it covers its goal and criteria; submit_result with covered or gaps and findings.`,
    at,
  );
  if (result.role !== 'verifier') return null;
  const fresh = read(ctx);
  const u = findUnit(fresh, unit.id)!;
  logVerdict(ctx, u, 'verifier', result.verdict, result.findings);
  if (result.verdict === 'gaps') {
    nextRound(u, asFindings('verifier', result.findings));
    write(ctx, fresh);
    return null;
  }
  if (fresh.settings.review) {
    u.status = 'reviewing';
    write(ctx, fresh);
    return null;
  }
  // `review: false` — no reviewer thread: the unit's commit and `committed`.
  return commitUnit(ctx, fresh, u);
}

async function reviewStep(
  ctx: RunCtx,
  file: ImplementationFile,
  unit: ImplementationUnit,
  at: ImplementationPosition,
): Promise<ImplementationRunEnd | null> {
  const result = await runRole(
    ctx,
    file,
    pinOf(ctx, 'reviewer', unit.id),
    `Review unit ${unit.id} — ${unit.title}: judge the quality of get_unit_diff; submit_result with approve or changes and findings.`,
    at,
  );
  if (result.role !== 'reviewer') return null;
  const fresh = read(ctx);
  const u = findUnit(fresh, unit.id)!;
  logVerdict(ctx, u, 'reviewer', result.verdict, result.findings);
  if (result.verdict === 'changes') {
    nextRound(u, asFindings('reviewer', result.findings));
    write(ctx, fresh);
    return null;
  }
  return commitUnit(ctx, fresh, u);
}

// ── the unit's commit ─────────────────────────────────────────────────────────

/**
 * The unit's commit (M65 `7x7v80zd`), in the order of its steps: (1) the
 * unit's deviations filed as patches, their paths in `deviations`; (2) in the
 * file `committed`, no `findings`, `done: true` at the last unit, a gate's
 * `waiting`; (3) the unit's files added and one commit. Resumed after an
 * interruption, a deviation already in `deviations` is not filed again.
 */
async function commitUnit(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit): Promise<ImplementationRunEnd | null> {
  const { deps } = ctx;
  // (1)
  await fileDeviations(ctx, file, unit);
  // (2)
  const units = file.waves.flatMap((w) => w.units);
  const isLast = units[units.length - 1]!.id === unit.id;
  unit.status = 'committed';
  unit.findings = [];
  if (isLast) file.done = true;
  const gate = gateAfter(deps, file, unit);
  if (gate) file.waiting = gate;
  write(ctx, file);
  // (3)
  return makeUnitCommit(ctx, file, unit);
}

/** The gate's `waiting` after `unit`'s commit, or `null` when the settings put no gate there (none after the last unit). */
function gateAfter(deps: ImplementationLoopDeps, file: ImplementationFile, unit: ImplementationUnit): ImplementationFile['waiting'] {
  const units = file.waves.flatMap((w) => w.units);
  const isLast = units[units.length - 1]!.id === unit.id;
  const wave = waveOf(file, unit.id);
  const isLastOfWave = wave.units[wave.units.length - 1]!.id === unit.id;
  const isLastWave = file.waves[file.waves.length - 1]!.id === wave.id;
  const gate =
    !isLast && (file.settings.gates === 'unit' || (file.settings.gates === 'wave' && isLastOfWave && !isLastWave));
  if (!gate) return null;
  return {
    at: { wave: wave.id, unit: unit.id },
    since: now(deps).toISOString(),
    reason: 'gate',
    question: `Unit '${unit.id}' (${unit.title}) is committed${isLastOfWave ? `, closing wave '${wave.id}'` : ''}. Go on with the next unit?`,
  };
}

/**
 * Step (3) of the unit's commit, over the file as step (2) wrote it: the
 * unit's files and one commit; the run's end follows from that file (`done`,
 * a gate's `waiting`, or on). Also the retry of an interrupted commit.
 */
async function makeUnitCommit(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit): Promise<ImplementationRunEnd | null> {
  const { deps } = ctx;
  const isLast = file.done;
  const key = memoryKey(deps, ctx.id, unit.id);
  const verdicts = ctx.memory.verdicts.get(key) ?? [];
  const trailers: Array<[string, string]> = [
    [TRAILER_IMPLEMENTATION, ctx.id],
    [TRAILER_UNIT, unit.id],
  ];
  if (isLast) trailers.push([TRAILER_DONE, 'true']);
  // The unit's files (everything under the code root) and the implementation file, named on its own: its
  // root need not lie under the code root. This is the only commit, beside the plan's, that carries it.
  await loopCommit(ctx, { wave: waveOf(file, unit.id).id, unit: unit.id }, async () =>
    commitFiles(deps.codeRoot, commitMessage(unit.title, [unit.goal, ...verdicts].join('\n\n'), trailers), ['.', await filePathspec(ctx)], {
      log: logOf(ctx),
    }),
  );
  ctx.memory.verdicts.delete(key);

  if (isLast) {
    await markBriefWhenFiled(ctx, file);
    return { state: 'done' };
  }
  if (file.waiting?.reason === 'gate') return { state: 'waiting', reason: 'gate' };
  return null;
}

/**
 * Files the unit's deviations not filed yet; a failure leaves them for the next
 * commit or resume. `late`: the implementation is done and its last commit is
 * made, so the patch path is not written to the file (see
 * {@link fileLateDeviations}).
 */
async function fileDeviations(ctx: RunCtx, file: ImplementationFile, unit: ImplementationUnit, late = false): Promise<void> {
  const { deps } = ctx;
  const key = memoryKey(deps, ctx.id, unit.id);
  const pending = ctx.memory.deviations.get(key) ?? [];
  while (pending.length > 0) {
    const d = pending[0]!;
    let patchPath: string;
    try {
      ({ path: patchPath } = await deps.spec.createPatch(file.brief, {
        kind: d.kind,
        desc: shortDesc(d.description),
        body: `## What I found\n\n${d.description}\n\n## Context\n\nImplementation \`${ctx.id}\`, unit \`${unit.id}\` (${unit.title}).\n`,
      }));
    } catch (err) {
      // The brief's project unreachable: the unit commits anyway; every resume retries.
      deps.log?.(`implementation '${ctx.id}': filing a deviation of unit '${unit.id}' failed; it is retried on resume`, err);
      break;
    }
    pending.shift();
    if (late) {
      deps.log?.(`implementation '${ctx.id}': a late deviation of unit '${unit.id}' was filed as ${patchPath} (not recorded in the done file)`);
      continue;
    }
    unit.deviations.push({ projectId: file.brief.projectId, kind: d.kind, patchPath });
    ctx.memory.deviationTexts.set(patchPath, d.description);
    // The path is in the file before anything else, so an interrupted commit never files it twice.
    write(ctx, file);
  }
  if (pending.length === 0) ctx.memory.deviations.delete(key);
  else ctx.memory.deviations.set(key, pending);
}

/**
 * At a done implementation's resume: the deviations still not filed, of any
 * unit. ASSUMPTION:implementation-late-deviation-tree (dev-0014) — a late
 * filing leaves the working tree as the last unit's commit left it: the patch
 * is filed in the brief's project, but its path is not written to the done
 * file, because no commit may follow the last unit's (`qrtk4std`,
 * `ac-w-repo-kodu-po-implementacji-nie-ma-k`) and a modified file would refuse
 * every later start with `WORKTREE_NOT_CLEAN`.
 */
async function fileLateDeviations(ctx: RunCtx, file: ImplementationFile): Promise<void> {
  for (const u of file.waves.flatMap((w) => w.units)) {
    if (ctx.memory.deviations.has(memoryKey(ctx.deps, ctx.id, u.id))) await fileDeviations(ctx, file, u, true);
  }
}

/**
 * Marks the brief once no deviation of the implementation waits to be filed:
 * a brief marked `implemented` closes the done implementation for good, so a
 * pending filing keeps it unmarked and the resume that retries the filing
 * possible (ASSUMPTION:implementation-late-deviation-tree).
 */
async function markBriefWhenFiled(ctx: RunCtx, file: ImplementationFile): Promise<void> {
  const prefix = `${ctx.deps.projectId}/${ctx.id}/`;
  for (const k of ctx.memory.deviations.keys()) {
    if (k.startsWith(prefix)) {
      ctx.deps.log?.(`implementation '${ctx.id}': deviations not filed yet; the brief stays unmarked until a resume files them`);
      return;
    }
  }
  await markBrief(ctx, file);
}

function shortDesc(description: string): string {
  const first = description.split('\n')[0]!.trim();
  return first.length > 80 ? `${first.slice(0, 77)}...` : first || 'deviation';
}

async function markBrief(ctx: RunCtx, file: ImplementationFile): Promise<void> {
  try {
    await ctx.deps.spec.markBriefImplemented(file.brief);
  } catch (err) {
    // The brief stays unmarked; the done implementation remains resumable for this alone.
    ctx.deps.log?.(`implementation '${ctx.id}': marking the brief implemented failed; resume to retry`, err);
  }
}
