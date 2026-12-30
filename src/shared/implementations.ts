/**
 * 2.1.103 — M65 (Brief Implementation): the shapes the module shares between
 * the server and the client.
 *
 * 2.1.115: the brief implementation is a run of the workflow
 * `brief-implementation` in the M66 engine. The module's own implementation
 * file lived in the root of the `implementations` kind; that kind, the role
 * thread's pin (`chat_thread.implementation_pin`) and the module's own surface
 * are gone. The file's shape below stays as a type of the plan's skeleton
 * (waves, units, portions) the engine's run carries.
 */

import type { ProjectCommandParam } from './project-commands.js';

/** The file's `$schemaVersion`. */
export const IMPLEMENTATION_SCHEMA_VERSION = 1 as const;

/**
 * The context-type value of a role thread (M65): a role sub-thread of a run of
 * the workflow `brief-implementation`, pinned by `chat_thread.workflow_step_pin`.
 */
export const BRIEF_IMPLEMENTATION_CONTEXT_TYPE = 'brief_implementation' as const;

/**
 * `settings.gates` of the older implementation file ({@link ImplementationFile}):
 * where its loop stopped for a person. Since 2.1.129 (M65 `t7fw7nwq`) the gates
 * of a run are a setting of the workflow template, chosen at start — no project
 * key holds them.
 */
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

/**
 * The roles of the loop; a role thread is pinned to one (M65 `aj9u2eyh`).
 * 2.1.121 (M65 `y25ecgwj`): `auditor` — the role assessing the whole run.
 */
export const IMPLEMENTATION_ROLES = ['planner', 'builder', 'verifier', 'reviewer', 'auditor'] as const;
export type ImplementationRole = (typeof IMPLEMENTATION_ROLES)[number];

/**
 * `brief` — the brief the implementation implements. 2.1.121 (M65 `spivppxm`):
 * a path in the `briefs` root of the run's own (Codebase) project.
 */
export interface ImplementationBriefRef {
  projectId: string;
  /** The brief's path in the project's briefs root. */
  path: string;
}

/**
 * `settings` of the older implementation file ({@link ImplementationFile}).
 * Since 2.1.129 (M65 `t7fw7nwq`, M66 `84y3pgo2`) `gates`, `review` and
 * `maxRounds` of a run are settings of the workflow template, chosen at start —
 * not copied from the project config.
 */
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
  /**
   * 2.2.47 (M73 `kd2voqf2`, M68 `3jem3087`): the call params of the frozen
   * registry entry the check comes from. The `checks` node passes no values,
   * so the executor inserts the defaults; absent or empty — no params.
   */
  params?: ProjectCommandParam[];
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

/**
 * One entry of a unit's `read` — what the unit's roles read in the specification.
 * 2.1.121 (M65 `yh3s05bw`): every entry names a declared specification project
 * (`specProject`) and one of its released releases (`release`); the roles never
 * read a specification in its current state.
 */
export type ImplementationRead =
  | { kind: 'page'; specProject: string; release: string; path: string; sections: string[] }
  | { kind: 'entity'; specProject: string; release: string; type: string; slugs: string[] };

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

/**
 * 2.1.121 (M65 `y25ecgwj`, `wynik-roli-brief-implementation-builder`): a
 * deviation the builder filed in its turn with `create_patch` — its kind and
 * description, the declared specification project and the release it read when
 * it found the deviation, and the patch's path; no `patchPath` when filing failed.
 */
export interface ImplementationDeviation {
  kind: ImplementationDeviationKind;
  description: string;
  specProject: string;
  release: string;
  patchPath?: string;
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

/** The runner states after which a Run's state no longer changes. */
export const IMPLEMENTATION_RUN_FINAL_STATES: readonly string[] = ['finished'];
