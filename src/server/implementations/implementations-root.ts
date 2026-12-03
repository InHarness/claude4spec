/**
 * 2.1.115 — M65 (Brief Implementation): what is left of the module's own
 * implementation file once the brief implementation became a run of the
 * workflow `brief-implementation` in the M66 engine (`./workflow.ts`). The
 * engine keeps its own run file; the module no longer writes `<id>.json`, has
 * no durable and working layer of it, no serializer and no id of a new
 * implementation (code-snippet `plik-implementacji-briefu` is gone, release
 * 2.1.114 → 2.1.115).
 *
 * What stays, until the module's own surface is removed (the router
 * `/api/implementations`, the views, `c4s implement` and the root of the
 * `implementations` kind): the root resolved from the registry BY KIND
 * ({@link implementationsRoot}) and the READ of the files an earlier version
 * left in it ({@link readImplementationFile}), so the old implementations stay
 * readable. Nothing here writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import {
  IMPLEMENTATIONS_KIND,
  IMPLEMENTATION_DEVIATION_KINDS,
  IMPLEMENTATION_FINDING_SOURCES,
  IMPLEMENTATION_GATES,
  IMPLEMENTATION_PORTION_STATUSES,
  IMPLEMENTATION_SCHEMA_VERSION,
  IMPLEMENTATION_UNIT_STATUSES,
  IMPLEMENTATION_WAITING_REASONS,
  implementationChecksError,
  type ImplementationCheck,
  type ImplementationDecision,
  type ImplementationDeviation,
  type ImplementationFile,
  type ImplementationFinding,
  type ImplementationPortion,
  type ImplementationPosition,
  type ImplementationRead,
  type ImplementationStateValue,
  type ImplementationUnit,
  type ImplementationWaiting,
  type ImplementationWave,
} from '../../shared/implementations.js';
import { IMPLEMENTATION_MAX_ROUNDS_MAX, IMPLEMENTATION_MAX_ROUNDS_MIN } from './implementation-settings-fields.js';

/** The refusal of a file that does not have the implementation file's shape. */
export const IMPLEMENTATION_FILE_INVALID = 'IMPLEMENTATION_FILE_INVALID';

export class ImplementationFileError extends Error {
  readonly code = IMPLEMENTATION_FILE_INVALID;
  /** The dotted path of the offending field (`waves[0].units[1].status`). */
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${IMPLEMENTATION_FILE_INVALID}: ${field} — ${message}`);
    this.name = 'ImplementationFileError';
    this.field = field;
  }
}

// ── place and id ──────────────────────────────────────────────────────────────

/**
 * 2.1.107 — the root of the `implementations` kind as the module consumes it
 * (M65 `on2dufms`): its registry id and its directory, absolute, resolved from
 * the registry entry.
 */
export interface ImplementationsRoot {
  readonly rootId: string;
  /** Absolute directory of the root. */
  readonly dir: string;
}

/**
 * The {@link ImplementationsRoot} of a project: the registry's root of kind
 * `implementations` (one root — iteration is resolution), its `dir` resolved
 * against the project directory. `null` when the registry holds no such root.
 */
export function implementationsRoot(projectDir: string, roots: Pick<RootRegistry, 'byKind'>): ImplementationsRoot | null {
  const root = roots.byKind(IMPLEMENTATIONS_KIND)[0];
  return root ? { rootId: root.id, dir: rootDirAbs(projectDir, root) } : null;
}

/** The refusal of an id that is not a plain file name (it would leave the implementations directory). */
export const IMPLEMENTATION_ID_INVALID = 'IMPLEMENTATION_ID_INVALID';

export class ImplementationIdError extends Error {
  readonly code = IMPLEMENTATION_ID_INVALID;
  readonly id: string;
  constructor(id: string) {
    super(`${IMPLEMENTATION_ID_INVALID}: ${JSON.stringify(id)} is not a valid implementation id`);
    this.name = 'ImplementationIdError';
    this.id = id;
  }
}

/** The shape of an implementation id: one path segment of letters, digits, `.`, `_`, `-`; never `..`. */
const IMPLEMENTATION_ID_RE = /^[A-Za-z0-9._-]+$/;

/** `true` when `id` is a plain file name that stays inside the implementations root. */
export function isValidImplementationId(id: string): boolean {
  return typeof id === 'string' && IMPLEMENTATION_ID_RE.test(id) && !id.includes('..');
}

/** `<id>.json` — the file's path relative to the implementations root. Throws {@link ImplementationIdError} on a bad id. */
export function implementationRelPath(id: string): string {
  if (!isValidImplementationId(id)) throw new ImplementationIdError(id);
  return `${id}.json`;
}

/** The absolute path of the file `<id>` in the implementations root. Throws {@link ImplementationIdError} on a bad id. */
export function implementationAbsPath(root: ImplementationsRoot, id: string): string {
  return path.join(root.dir, implementationRelPath(id));
}

/**
 * The ids of the implementation files in the implementations root, sorted;
 * `[]` when the directory is absent. A `*.json` name that is not a valid id
 * names no implementation, so it is not listed.
 */
export function listImplementationIds(root: ImplementationsRoot): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(root.dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => n.slice(0, -'.json'.length))
    .filter(isValidImplementationId)
    .sort();
}

/** Reads and parses `<id>`; `null` when the file does not exist. Throws {@link ImplementationFileError} on a bad shape. */
export function readImplementationFile(root: ImplementationsRoot, id: string): ImplementationFile | null {
  const abs = implementationAbsPath(root, id);
  let text: string;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return parseImplementationFile(text);
}

/**
 * The state of a file an earlier version left behind, as seen from outside.
 * No loop of the module runs any more, so nothing is `running`: a file
 * stopped on a question is `waiting`, a finished one `done`, the rest
 * `interrupted` (it is not resumed by the module: a new run of the workflow
 * `brief-implementation` implements the brief).
 */
export function implementationFileState(file: ImplementationFile): Exclude<ImplementationStateValue, 'running'> {
  if (file.waiting) return 'waiting';
  if (file.done) return 'done';
  return 'interrupted';
}

// ── parser ────────────────────────────────────────────────────────────────────

/** Parses the file's text. Throws {@link ImplementationFileError} naming the first offending field. */
export function parseImplementationFile(text: string): ImplementationFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ImplementationFileError('$', `not JSON: ${(err as Error).message}`);
  }
  return toImplementationFile(raw);
}

/** Validates an already-parsed value as an implementation file. */
export function toImplementationFile(raw: unknown): ImplementationFile {
  const r = obj(raw, '$');
  if (r.$schemaVersion !== IMPLEMENTATION_SCHEMA_VERSION) {
    throw new ImplementationFileError('$schemaVersion', `expected ${IMPLEMENTATION_SCHEMA_VERSION}, got ${JSON.stringify(r.$schemaVersion)}`);
  }
  const brief = obj(r.brief, 'brief');
  const settings = obj(r.settings, 'settings');
  const maxRounds = settings.maxRounds;
  if (
    !Number.isInteger(maxRounds) ||
    (maxRounds as number) < IMPLEMENTATION_MAX_ROUNDS_MIN ||
    (maxRounds as number) > IMPLEMENTATION_MAX_ROUNDS_MAX
  ) {
    throw new ImplementationFileError(
      'settings.maxRounds',
      `expected an integer from ${IMPLEMENTATION_MAX_ROUNDS_MIN} to ${IMPLEMENTATION_MAX_ROUNDS_MAX}`,
    );
  }
  const waves = arr(r.waves, 'waves').map((w, i) => wave(w, `waves[${i}]`));
  return {
    $schemaVersion: IMPLEMENTATION_SCHEMA_VERSION,
    id: str(r.id, 'id'),
    brief: {
      projectId: str(brief.projectId, 'brief.projectId'),
      path: str(brief.path, 'brief.path'),
      fromRelease: str(brief.fromRelease, 'brief.fromRelease'),
      toRelease: str(brief.toRelease, 'brief.toRelease'),
    },
    createdAt: str(r.createdAt, 'createdAt'),
    createdBy: str(r.createdBy, 'createdBy'),
    baseSha: str(r.baseSha, 'baseSha'),
    settings: {
      gates: oneOf(settings.gates, IMPLEMENTATION_GATES, 'settings.gates'),
      review: bool(settings.review, 'settings.review'),
      maxRounds: maxRounds as number,
      checks: checks(settings.checks),
    },
    done: bool(r.done, 'done'),
    waves,
    waiting: r.waiting === null || r.waiting === undefined ? null : waiting(r.waiting, 'waiting'),
    decisions: (r.decisions === undefined ? [] : arr(r.decisions, 'decisions')).map((d, i) => decision(d, `decisions[${i}]`)),
  };
}

/** `settings.checks`: absent (a file from before 2.1.109) is `[]`; present, it holds the rule of `implementation.checks`. */
function checks(raw: unknown): ImplementationCheck[] {
  if (raw === undefined || raw === null) return [];
  const error = implementationChecksError(raw);
  if (error) throw new ImplementationFileError(`settings.${error.split(' ')[0]!.slice('implementation.'.length)}`, error);
  return (raw as ImplementationCheck[]).map((c) => ({ name: c.name, run: c.run, timeoutSeconds: c.timeoutSeconds }));
}

function wave(raw: unknown, at: string): ImplementationWave {
  const w = obj(raw, at);
  return {
    id: str(w.id, `${at}.id`),
    title: str(w.title, `${at}.title`),
    units: arr(w.units, `${at}.units`).map((u, i) => unit(u, `${at}.units[${i}]`)),
  };
}

function unit(raw: unknown, at: string): ImplementationUnit {
  const u = obj(raw, at);
  const round = u.round;
  if (!Number.isInteger(round) || (round as number) < 0) {
    throw new ImplementationFileError(`${at}.round`, 'expected a non-negative integer');
  }
  return {
    id: str(u.id, `${at}.id`),
    title: str(u.title, `${at}.title`),
    goal: str(u.goal, `${at}.goal`),
    dependsOn: strs(u.dependsOn, `${at}.dependsOn`),
    read: arr(u.read, `${at}.read`).map((x, i) => read(x, `${at}.read[${i}]`)),
    portions: arr(u.portions, `${at}.portions`).map((x, i) => portion(x, `${at}.portions[${i}]`)),
    status: oneOf(u.status, IMPLEMENTATION_UNIT_STATUSES, `${at}.status`),
    round: round as number,
    baseSha: u.baseSha === null || u.baseSha === undefined ? null : str(u.baseSha, `${at}.baseSha`),
    findings: (u.findings === undefined ? [] : arr(u.findings, `${at}.findings`)).map((x, i) =>
      finding(x, `${at}.findings[${i}]`),
    ),
    deviations: (u.deviations === undefined ? [] : arr(u.deviations, `${at}.deviations`)).map((x, i) =>
      deviation(x, `${at}.deviations[${i}]`),
    ),
  };
}

function read(raw: unknown, at: string): ImplementationRead {
  const r = obj(raw, at);
  const kind = oneOf(r.kind, ['page', 'entity'] as const, `${at}.kind`);
  return kind === 'page'
    ? { kind, path: str(r.path, `${at}.path`), sections: strs(r.sections, `${at}.sections`) }
    : { kind, type: str(r.type, `${at}.type`), slugs: strs(r.slugs, `${at}.slugs`) };
}

function portion(raw: unknown, at: string): ImplementationPortion {
  const p = obj(raw, at);
  return {
    id: str(p.id, `${at}.id`),
    scope: str(p.scope, `${at}.scope`),
    status: oneOf(p.status, IMPLEMENTATION_PORTION_STATUSES, `${at}.status`),
  };
}

function finding(raw: unknown, at: string): ImplementationFinding {
  const f = obj(raw, at);
  if (!Number.isInteger(f.line) || (f.line as number) < 0) {
    throw new ImplementationFileError(`${at}.line`, 'expected a non-negative integer');
  }
  return {
    from: oneOf(f.from, IMPLEMENTATION_FINDING_SOURCES, `${at}.from`),
    file: str(f.file, `${at}.file`),
    line: f.line as number,
    text: str(f.text, `${at}.text`),
  };
}

function deviation(raw: unknown, at: string): ImplementationDeviation {
  const d = obj(raw, at);
  return {
    projectId: str(d.projectId, `${at}.projectId`),
    kind: oneOf(d.kind, IMPLEMENTATION_DEVIATION_KINDS, `${at}.kind`),
    patchPath: str(d.patchPath, `${at}.patchPath`),
  };
}

function position(raw: unknown, at: string): ImplementationPosition {
  const p = obj(raw, at);
  const out: ImplementationPosition = { wave: str(p.wave, `${at}.wave`) };
  if (p.unit !== undefined && p.unit !== null) out.unit = str(p.unit, `${at}.unit`);
  return out;
}

function waiting(raw: unknown, at: string): ImplementationWaiting {
  const w = obj(raw, at);
  return {
    at: position(w.at, `${at}.at`),
    since: str(w.since, `${at}.since`),
    reason: oneOf(w.reason, IMPLEMENTATION_WAITING_REASONS, `${at}.reason`),
    question: str(w.question, `${at}.question`),
  };
}

function decision(raw: unknown, at: string): ImplementationDecision {
  const d = obj(raw, at);
  return {
    at: position(d.at, `${at}.at`),
    reason: oneOf(d.reason, IMPLEMENTATION_WAITING_REASONS, `${at}.reason`),
    question: str(d.question, `${at}.question`),
    answer: str(d.answer, `${at}.answer`),
    answeredAt: str(d.answeredAt, `${at}.answeredAt`),
    answeredBy: str(d.answeredBy, `${at}.answeredBy`),
  };
}

function obj(v: unknown, at: string): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new ImplementationFileError(at, 'expected an object');
  return v as Record<string, unknown>;
}
function arr(v: unknown, at: string): unknown[] {
  if (!Array.isArray(v)) throw new ImplementationFileError(at, 'expected an array');
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== 'string') throw new ImplementationFileError(at, 'expected a string');
  return v;
}
function strs(v: unknown, at: string): string[] {
  return arr(v, at).map((x, i) => str(x, `${at}[${i}]`));
}
function bool(v: unknown, at: string): boolean {
  if (typeof v !== 'boolean') throw new ImplementationFileError(at, 'expected a boolean');
  return v;
}
function oneOf<T extends string>(v: unknown, values: readonly T[], at: string): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
    throw new ImplementationFileError(at, `expected one of ${values.join(' | ')}, got ${JSON.stringify(v)}`);
  }
  return v as T;
}
