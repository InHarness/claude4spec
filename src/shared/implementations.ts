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

export const IMPLEMENTATION_FINDING_SOURCES = ['verifier', 'reviewer', 'user'] as const;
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

/** `GET /api/implementations/:id` (endpoint `get-api-implementations-id`): the file, its state and the unit commits. */
export interface ImplementationDetail extends Omit<ImplementationFile, 'waves'> {
  state: ImplementationStateValue;
  waves: ImplementationDetailWave[];
}

/** The body of `POST /api/implementations` (endpoint `post-api-implementations`). */
export type ImplementationStartRequest =
  | { brief: { projectId: string; path: string }; new?: boolean }
  | { id: string; answer?: string };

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
