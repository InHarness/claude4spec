/**
 * 2.1.103 — M65 (Brief Implementation): the shape of the implementation file
 * (code-snippet `plik-implementacji-briefu`, M65 `spivppxm`, `qrtk4std`) and
 * of a role thread's pin (`chat_thread.implementation_pin`, M65 `aj9u2eyh`).
 * Shared by the server (the file's parser and serializer, the thread store)
 * and the client (the implementation views, later units).
 *
 * The file is `<id>.json` in the single root of the `implementations` kind
 * (M65 `7hayx8ii`), whose directory comes from that kind's registry entry
 * ({@link IMPLEMENTATIONS_DIR}). It is a plan processed from the brief, not a copy of it:
 * the skeleton of waves, units and portions is written once, in the plan's
 * commit, and only statuses, rounds, findings, deviations, `waiting`,
 * `decisions` and `done` change after that.
 */

import { systemRootDir, type SystemRootKind } from './root-kinds.js';

/** The file's `$schemaVersion`. */
export const IMPLEMENTATION_SCHEMA_VERSION = 1 as const;

/**
 * 2.1.107 — the root kind M65 declares and alone consumes (`7hayx8ii`,
 * `on2dufms`). The implementation root is recognised by this kind, never by
 * its id.
 */
export const IMPLEMENTATIONS_KIND = 'implementations' as const satisfies SystemRootKind;

/**
 * The directory of implementation files, relative to the project directory —
 * resolved from the registry entry of the {@link IMPLEMENTATIONS_KIND} kind,
 * never spelled here (M65 `on2dufms`, no-hardcode assert).
 */
export const IMPLEMENTATIONS_DIR: string = systemRootDir(IMPLEMENTATIONS_KIND);

/**
 * The context-type value of a role thread (M65). Its registry row arrives with
 * the role-context unit; the thread store already keeps the L1 invariant
 * `context_type = 'brief_implementation' ⇔ implementation_pin IS NOT NULL`.
 */
export const BRIEF_IMPLEMENTATION_CONTEXT_TYPE = 'brief_implementation' as const;

/** `settings.gates` — where the loop stops for a person (key `implementation.gates`). */
export const IMPLEMENTATION_GATES = ['none', 'wave', 'unit'] as const;
export type ImplementationGates = (typeof IMPLEMENTATION_GATES)[number];

/** A unit's status. `pending` and `committed` are durable; the rest are working-layer only. */
export const IMPLEMENTATION_UNIT_STATUSES = ['pending', 'building', 'verifying', 'reviewing', 'committed'] as const;
export type ImplementationUnitStatus = (typeof IMPLEMENTATION_UNIT_STATUSES)[number];

export const IMPLEMENTATION_PORTION_STATUSES = ['pending', 'done'] as const;
export type ImplementationPortionStatus = (typeof IMPLEMENTATION_PORTION_STATUSES)[number];

/** 2.1.109 (M65 `dagpb1rf`): `check` — a check of `settings.checks` that did not end with `0`. */
export const IMPLEMENTATION_FINDING_SOURCES = ['verifier', 'reviewer', 'user', 'check'] as const;
export type ImplementationFindingSource = (typeof IMPLEMENTATION_FINDING_SOURCES)[number];

export const IMPLEMENTATION_DEVIATION_KINDS = ['drift', 'missing', 'incorrect', 'clarification'] as const;
export type ImplementationDeviationKind = (typeof IMPLEMENTATION_DEVIATION_KINDS)[number];

export const IMPLEMENTATION_WAITING_REASONS = ['gate', 'max-rounds', 'unclear-state', 'no-valid-result'] as const;
export type ImplementationWaitingReason = (typeof IMPLEMENTATION_WAITING_REASONS)[number];

/** The four roles of the loop; a role thread is pinned to one (M65 `aj9u2eyh`). */
export const IMPLEMENTATION_ROLES = ['planner', 'builder', 'verifier', 'reviewer'] as const;
export type ImplementationRole = (typeof IMPLEMENTATION_ROLES)[number];

/** `brief` — the brief the implementation implements, in the specification project. */
export interface ImplementationBriefRef {
  projectId: string;
  /** The brief's path in the specification project's briefs root. */
  path: string;
  fromRelease: string;
  toRelease: string;
}

/** `settings` — copied from the project config at start; binding for the implementation's life. */
export interface ImplementationSettings {
  gates: ImplementationGates;
  review: boolean;
  maxRounds: number;
  /**
   * 2.1.109 (M65 `ao0op0lo`, key `implementation.checks`): the checks the loop
   * runs after the builder's last portion of every round, in this order. A file
   * written before 2.1.109 has none — the parser reads it as `[]`, and the
   * serializer always writes the list.
   */
  checks?: ImplementationCheck[];
}

/**
 * One entry of `implementation.checks` (M65 `8chskqxk`, 2.1.109): a command the
 * loop runs from the code root after the builder's step, with its own time
 * limit. `name` is unique and non-empty, `run` non-empty, `timeoutSeconds`
 * from {@link CHECK_TIMEOUT_MIN_SECONDS} to {@link CHECK_TIMEOUT_MAX_SECONDS}.
 */
export interface ImplementationCheck {
  name: string;
  run: string;
  timeoutSeconds: number;
}

/** The bounds of a check's `timeoutSeconds` (key `implementation.checks`). */
export const CHECK_TIMEOUT_MIN_SECONDS = 1;
export const CHECK_TIMEOUT_MAX_SECONDS = 3600;

/**
 * The whole rule of `implementation.checks` — shape and values: a list of
 * objects `{ name, run, timeoutSeconds }`, `name` unique and non-empty, `run`
 * non-empty, `timeoutSeconds` an integer within the bounds. Returns the first
 * violation as a message pinned to the key, or `null` when the list holds.
 */
export function implementationChecksError(value: unknown): string | null {
  const key = 'implementation.checks';
  if (!Array.isArray(value)) return `${key} must be a list of { name, run, timeoutSeconds }`;
  const names = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const e = value[i] as unknown;
    const at = `${key}[${i}]`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return `${at} must be an object { name, run, timeoutSeconds }`;
    const c = e as Record<string, unknown>;
    if (typeof c.name !== 'string' || c.name.trim() === '') return `${at}.name must be a non-empty string`;
    if (names.has(c.name)) return `${at}.name '${c.name}' is not unique`;
    names.add(c.name);
    if (typeof c.run !== 'string' || c.run.trim() === '') return `${at}.run must be a non-empty string`;
    if (
      !Number.isInteger(c.timeoutSeconds) ||
      (c.timeoutSeconds as number) < CHECK_TIMEOUT_MIN_SECONDS ||
      (c.timeoutSeconds as number) > CHECK_TIMEOUT_MAX_SECONDS
    ) {
      return `${at}.timeoutSeconds must be an integer from ${CHECK_TIMEOUT_MIN_SECONDS} to ${CHECK_TIMEOUT_MAX_SECONDS}`;
    }
  }
  return null;
}

/** One entry of a unit's `read` — what the unit's roles read in the specification. */
export type ImplementationRead =
  | { kind: 'page'; path: string; sections: string[] }
  | { kind: 'entity'; type: string; slugs: string[] };

export interface ImplementationPortion {
  id: string;
  scope: string;
  status: ImplementationPortionStatus;
}

export interface ImplementationFinding {
  from: ImplementationFindingSource;
  file: string;
  line: number;
  text: string;
}

export interface ImplementationDeviation {
  projectId: string;
  kind: ImplementationDeviationKind;
  patchPath: string;
}

export interface ImplementationUnit {
  id: string;
  title: string;
  goal: string;
  dependsOn: string[];
  read: ImplementationRead[];
  portions: ImplementationPortion[];
  status: ImplementationUnitStatus;
  round: number;
  /** HEAD when the unit entered `building`; `null` before it did. */
  baseSha: string | null;
  findings: ImplementationFinding[];
  deviations: ImplementationDeviation[];
}

export interface ImplementationWave {
  id: string;
  title: string;
  units: ImplementationUnit[];
}

/** A position in the plan: a wave and, optionally, one of its units. */
export interface ImplementationPosition {
  wave: string;
  unit?: string;
}

export interface ImplementationWaiting {
  at: ImplementationPosition;
  since: string;
  reason: ImplementationWaitingReason;
  question: string;
}

export interface ImplementationDecision {
  at: ImplementationPosition;
  reason: ImplementationWaitingReason;
  question: string;
  answer: string;
  answeredAt: string;
  answeredBy: string;
}

/** The whole file (code-snippet `plik-implementacji-briefu`). */
export interface ImplementationFile {
  $schemaVersion: typeof IMPLEMENTATION_SCHEMA_VERSION;
  /** The brief's file name without its extension; `-2`, `-3` for a later implementation of the same brief. */
  id: string;
  brief: ImplementationBriefRef;
  createdAt: string;
  createdBy: string;
  /** HEAD at start, before the plan's commit. */
  baseSha: string;
  settings: ImplementationSettings;
  done: boolean;
  waves: ImplementationWave[];
  // ASSUMPTION:implementation-file-waiting-null — the snippet shows `waiting` as
  // an object; a file that is not waiting writes `null` there (the key is always present).
  waiting: ImplementationWaiting | null;
  decisions: ImplementationDecision[];
}

/**
 * `chat_thread.implementation_pin` — the pin of a role thread, JSON. Set once
 * when the loop founds the thread, never changed. `implementationPath` is
 * `<id>.json`, relative to the root of the `implementations` kind (2.1.107,
 * M65 `u8q0d4zj`) — never to the code root, never carrying the root's
 * directory.
 */
export interface ImplementationPin {
  implementationPath: string;
  role: ImplementationRole;
  unitId?: string;
  portionId?: string;
}

// ── the API (M65 L4 `yll3aauz`, router `/api/implementations`) ────────────────

/** The state of an implementation as seen from outside (M65 `ao0op0lo`): computed, never stored. */
export const IMPLEMENTATION_STATES = ['running', 'waiting', 'interrupted', 'done'] as const;
export type ImplementationStateValue = (typeof IMPLEMENTATION_STATES)[number];

/** One row of `GET /api/implementations` (endpoint `get-api-implementations`). */
export interface ImplementationListRow {
  id: string;
  brief: { projectId: string; path: string };
  state: ImplementationStateValue;
  /** Units with status `committed`. */
  committedUnits: number;
  /** All units of the plan (0 before the plan exists). */
  totalUnits: number;
}

/** A unit of `GET /api/implementations/:id`: the file's unit plus the sha of its commit, found in history. */
export interface ImplementationDetailUnit extends ImplementationUnit {
  /** The commit carrying `C4s-Implementation: <id>` and `C4s-Unit: <unit>`; `null` for a unit not `committed` (or one whose commit is not in history). */
  commitSha: string | null;
}

export interface ImplementationDetailWave extends Omit<ImplementationWave, 'units'> {
  units: ImplementationDetailUnit[];
}

/**
 * `GET /api/implementations/:id` (endpoint `get-api-implementations-id`): the
 * file, its state and the unit commits; 2.1.109 — and, when `state` is not
 * `running`, the final report (`report`, M65 `y5fht61t`).
 */
export interface ImplementationDetail extends Omit<ImplementationFile, 'waves'> {
  state: ImplementationStateValue;
  waves: ImplementationDetailWave[];
  /** The final report; absent while the implementation runs. */
  report?: ImplementationReport;
}

// ── the final report (2.1.109, M65 `uzoshfkk`, L21 `y5fht61t`) ───────────────

/** `outcome` of the final report — the outcomes of the runner's handoff. */
export const IMPLEMENTATION_OUTCOMES = ['done', 'partial', 'failed'] as const;
export type ImplementationOutcome = (typeof IMPLEMENTATION_OUTCOMES)[number];

/**
 * The final report of an implementation, in the shape of the runner's handoff
 * (`summary`, `decisions`, `conflicts`, `commits`, plus `outcome`), composed at
 * every exit of the loop — also at a refused start and at an error.
 */
export interface ImplementationReport {
  outcome: ImplementationOutcome;
  summary: string;
  /** The sha of the unit commits since the implementation's base, oldest first (the plan's commit is not a unit's). */
  commits: string[];
  /** The builder's deviations accepted by the verifier — never the person's answers of the file's `decisions`. */
  decisions: string[];
  /** Always empty. */
  conflicts: string[];
}

/** How the implementation ended, as the report sees it: a state, or an error with its description. */
export type ImplementationReportEnd =
  | { state: 'done' }
  | { state: 'waiting' }
  | { state: 'interrupted' }
  | { state: 'failed'; error: string };

/** The state → `outcome` table of `y5fht61t`; `null` for `running` (no report yet). */
export function implementationOutcome(state: ImplementationStateValue | 'failed'): ImplementationOutcome | null {
  switch (state) {
    case 'done':
      return 'done';
    case 'waiting':
    case 'interrupted':
      return 'partial';
    case 'failed':
      return 'failed';
    default:
      return null;
  }
}

/**
 * `commits` of the report: the sha of every committed unit, in plan order (the
 * order the loop commits them in, from the base on), out of `unit → sha` found
 * in history. A committed unit whose commit is not in history has no sha.
 */
export function reportCommits(file: ImplementationFile, shas: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const w of file.waves) {
    for (const u of w.units) {
      const sha = u.status === 'committed' ? shas.get(u.id) : undefined;
      if (sha) out.push(sha);
    }
  }
  return out;
}

/**
 * `decisions` of the report: the builder's deviations accepted by the verifier.
 * The file records a deviation only once its unit passed the verifier (it is
 * filed as a patch at the unit's commit), so these are the `deviations` of the
 * units, in plan order. `descriptions` (by patch path) adds the builder's text
 * when the loop still remembers it.
 */
export function reportDecisions(file: ImplementationFile, descriptions?: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const w of file.waves) {
    for (const u of w.units) {
      for (const d of u.deviations) {
        const text = descriptions?.get(d.patchPath);
        out.push(`${u.id}: ${d.kind}${text ? ` — ${text}` : ''} (patch ${d.patchPath} in ${d.projectId})`);
      }
    }
  }
  return out;
}

/** The final report of an implementation that ended as `end`. */
export function implementationReport(
  file: ImplementationFile,
  end: ImplementationReportEnd,
  commits: readonly string[],
  descriptions?: ReadonlyMap<string, string>,
): ImplementationReport {
  const units = file.waves.flatMap((w) => w.units);
  const committed = units.filter((u) => u.status === 'committed').length;
  const progress = `${committed} of ${units.length} units committed`;
  let summary = '';
  switch (end.state) {
    case 'done':
      summary = `Implementation '${file.id}' of brief '${file.brief.path}' is done: ${progress}.`;
      break;
    case 'waiting': {
      const w = file.waiting;
      const at = w ? (w.at.unit === undefined ? `wave '${w.at.wave}'` : `unit '${w.at.unit}' of wave '${w.at.wave}'`) : null;
      summary = w
        ? `Implementation '${file.id}' is waiting (${w.reason}) at ${at}: ${w.question} — ${progress}. Resume with \`c4s implement --resume ${file.id} --answer <text>\`.`
        : `Implementation '${file.id}' is waiting — ${progress}. Resume with \`c4s implement --resume ${file.id} --answer <text>\`.`;
      break;
    }
    case 'interrupted':
      summary = `Implementation '${file.id}' is interrupted — ${progress}. Resume with \`c4s implement --resume ${file.id}\`.`;
      break;
    case 'failed':
      summary = `Implementation '${file.id}' failed: ${end.error} — ${progress}.`;
      break;
  }
  return {
    outcome: implementationOutcome(end.state)!,
    summary,
    commits: [...commits],
    decisions: reportDecisions(file, descriptions),
    conflicts: [],
  };
}

/** The report of an exit with no readable implementation file: `failed` with the description. */
export function failedImplementationReport(description: string, commits: readonly string[] = []): ImplementationReport {
  return { outcome: 'failed', summary: description, commits: [...commits], decisions: [], conflicts: [] };
}

/** The report of a refused start (or resume): `failed`, with the refusal's code, message and hint. */
export function startRefusalReport(refusal: { code?: string; message: string; hint?: string }): ImplementationReport {
  const code = refusal.code ? ` (${refusal.code})` : '';
  const hint = refusal.hint ? ` — ${refusal.hint}` : '';
  return failedImplementationReport(`The start of the implementation was refused${code}: ${refusal.message}${hint}`);
}

/** The body of `POST /api/implementations` (endpoint `post-api-implementations`). */
export type ImplementationStartRequest =
  | { brief: { projectId: string; path: string }; new?: boolean }
  | { id: string; answer?: string };

/**
 * The state of an implementation Run whose read failed (the host does not
 * answer, or is not known any more): the Run is still listed, with this state.
 */
export const IMPLEMENTATION_RUN_STATE_UNKNOWN = 'unknown';

/** The runner states after which a Run's state no longer changes. */
export const IMPLEMENTATION_RUN_FINAL_STATES: readonly string[] = ['finished'];

/**
 * One Run of `runs` in `GET /api/implementations` (2.1.109, M65 `4e4yjrq8`): a
 * Run implementing a brief (registry columns `brief_project_id` + `brief_path`)
 * whose project is this code project.
 */
// ASSUMPTION:implementation-run-row-shape — the endpoint record names the
// content (`runId`, `brief`, the host, the state), not the field names.
export interface ImplementationRunRow {
  runId: string;
  brief: { projectId: string; path: string };
  /** The host of the registry row: its record id and name when the host is still known, else only `hostId`. */
  host: { hostId: string; id: string | null; name: string | null };
  /**
   * The runner's state verbatim (`queued`, `preparing`, `running`, `finished`
   * or one this master does not know), or {@link IMPLEMENTATION_RUN_STATE_UNKNOWN}
   * when the Run could not be read.
   */
  state: string;
  /** The Run's outcome, when the read gave one (a finished Run). */
  outcome?: string;
  /** When the Run was registered (the registry row's `created_at`). */
  createdAt: string;
}

/** The `202` payload of `POST /api/implementations`: the id and the state at the moment of the order. */
export interface ImplementationStartResponse {
  id: string;
  state: ImplementationStateValue;
}

/**
 * The body of `GET /api/implementations`: the page of rows and the layer's
 * `total`, plus whether the code repository ignores the implementations
 * directory. The list view (`implementations-list`, state `dir-ignored`) shows
 * the exception line to add to `.gitignore` and blocks the start.
 */
// ASSUMPTION:implementations-list-dir-ignored — the endpoint record names no
// such field; the view's `dir-ignored` state has no other source (dev-0018).
export interface ImplementationsListResponse {
  data: ImplementationListRow[];
  total: number;
  /**
   * 2.1.109 (endpoint `get-api-implementations`): the Runs implementing briefs
   * whose project is this project, from the Runs registry, each with the state
   * of its in-process `get_run` read. Not windowed by `limit`/`offset`.
   */
  runs: ImplementationRunRow[];
  /** `git check-ignore` takes `.claude4spec/implementations/` as ignored. */
  dirIgnored: boolean;
  /** The line that lifts the ignore: `!.claude4spec/implementations/`. */
  unignoreLine: string;
}

/**
 * The request the implementation view sends for an answer to `waiting`
 * (window `implementation-answer`): a resume of `id` with the answer. The
 * answer is sent as the person wrote it; the loop records it in `decisions`.
 */
export function implementationAnswerBody(id: string, answer: string): ImplementationStartRequest {
  return { id, answer };
}

/** The request of the view's "Resume" (an interrupted implementation, no answer). */
export function implementationResumeBody(id: string): ImplementationStartRequest {
  return { id };
}

/** The request of the `Implement` action at a brief of `spec-briefs-list`. */
export function implementationStartBody(brief: { projectId: string; path: string }): ImplementationStartRequest {
  return { brief: { projectId: brief.projectId, path: brief.path } };
}
