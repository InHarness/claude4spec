/**
 * 2.1.103 — M65 (Brief Implementation) — the implementation file `<id>.json`
 * (code-snippet `plik-implementacji-briefu`, M65 `spivppxm`, `qrtk4std`): its
 * parser, its canonical serializer, the projection onto its durable layer, its
 * id rule and its place.
 *
 * 2.1.107 (M65 `7hayx8ii`, `on2dufms`) — its place is the single root of the
 * `implementations` kind, resolved from the root registry BY KIND
 * ({@link implementationsRoot}); never from a directory literal, never from the
 * root's id, and never by joining a directory onto the code root: every read
 * and write takes the resolved {@link ImplementationsRoot}.
 *
 * The file is the only state the module keeps in the repository. Two layers
 * of it exist (`qrtk4std`):
 *
 *  - the DURABLE layer — the file as it entered the last implementation commit:
 *    the skeleton, units `pending` / `committed`, the deviations of committed
 *    units, `decisions`, `waiting` of reason `gate`, and `done`. Only it moves
 *    between machines: a resume elsewhere starts from the first unit that is
 *    not `committed`, from scratch ({@link durableLayer});
 *  - the WORKING layer — the same file in the working tree between commits:
 *    `building` / `verifying` / `reviewing`, `round`, `findings`, portion
 *    statuses, the deviations of the unit in progress and `waiting` of any
 *    other reason. A resume on the same machine reads it and goes on.
 *
 * Neither layer ever carries a thread id or a run log.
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
  type ImplementationSettings,
  type ImplementationUnit,
  type ImplementationWaiting,
  type ImplementationWave,
} from '../../shared/implementations.js';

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

/** M65 L17 (`8chskqxk`) — the defaults of `implementation.*`, copied into `settings` at start. */
export const DEFAULT_IMPLEMENTATION_SETTINGS: Readonly<ImplementationSettings> = Object.freeze({
  gates: 'none',
  review: true,
  maxRounds: 3,
});

/** The bounds of `settings.maxRounds` (and of the key `implementation.maxRounds`). */
export const MAX_ROUNDS_MIN = 1;
export const MAX_ROUNDS_MAX = 10;

// ── place and id ──────────────────────────────────────────────────────────────

/**
 * 2.1.107 — the root of the `implementations` kind as the module consumes it
 * (M65 `on2dufms`): its registry id (the `rootId` of its `file:changed`) and
 * its directory, absolute, resolved from the registry entry. The module's one
 * handle on where implementation files live.
 */
export interface ImplementationsRoot {
  readonly rootId: string;
  /** Absolute directory of the root. */
  readonly dir: string;
}

/**
 * The {@link ImplementationsRoot} of a project: the registry's root of kind
 * `implementations` (one root — iteration is resolution), its `dir` resolved
 * against the project directory. `null` when the registry holds no such root
 * (a project without `code-write`, M65 `x2soqpwu`).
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

function assertImplementationId(id: string): void {
  if (!isValidImplementationId(id)) throw new ImplementationIdError(id);
}

/**
 * `<id>.json` — the file's path relative to the implementations root (the
 * `path` of its `(rootId, path)` key and the pin's `implementationPath`, M65
 * `on2dufms`, `u8q0d4zj`). Throws {@link ImplementationIdError} on a bad id.
 */
export function implementationRelPath(id: string): string {
  assertImplementationId(id);
  return `${id}.json`;
}

/**
 * The absolute path of the file `<id>` in the implementations root — the
 * single path builder every read and write goes through, so it is where the id
 * is checked. Throws {@link ImplementationIdError} on a bad id.
 */
export function implementationAbsPath(root: ImplementationsRoot, id: string): string {
  return path.join(root.dir, implementationRelPath(id));
}

/** `<id>` of a brief: its file name without the extension (`2-1-99-to-2-1-100.md` → `2-1-99-to-2-1-100`). */
export function implementationBaseId(briefPath: string): string {
  const base = path.posix.basename(briefPath.replace(/\\/g, '/'));
  const ext = path.posix.extname(base);
  return ext ? base.slice(0, -ext.length) : base;
}

/**
 * The id of a NEW implementation of the brief (M65 `spivppxm`): the base id
 * when no file carries it, otherwise the first free `<base>-2`, `<base>-3`, ….
 * Whether a start is a new implementation, a resume or a refusal
 * (`IMPLEMENTATION_DONE`) is the start's decision, not this function's.
 */
export function nextImplementationId(briefPath: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  const base = implementationBaseId(briefPath);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The ids of the implementation files in the implementations root, sorted;
 * `[]` when the directory is absent. A `*.json` name that is not a valid id (a stray
 * `notes v2.json`) names no implementation, so it is not listed: no read of
 * the list stops on it.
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
 * Writes the file in its canonical form, atomically (tmp + rename). Returns
 * the absolute path. The loop's own write — the file's single writer — goes
 * here, outside every facade (the kind is `hidden`, `zapis: nie`); the root's
 * watcher announces it with the base `file:changed { rootId }` (L13).
 */
export function writeImplementationFile(root: ImplementationsRoot, file: ImplementationFile): string {
  const abs = implementationAbsPath(root, file.id);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp`;
  fs.writeFileSync(tmp, serializeImplementationFile(file), 'utf8');
  fs.renameSync(tmp, abs);
  return abs;
}

// ── serializer ────────────────────────────────────────────────────────────────

/**
 * The canonical text of the file: the snippet's key order, two-space JSON, a
 * trailing newline. Keys outside the shape are not written. Serializing a
 * parsed file gives the same text, so a commit shows only what changed.
 */
export function serializeImplementationFile(file: ImplementationFile): string {
  return `${JSON.stringify(canonical(file), null, 2)}\n`;
}

function canonical(f: ImplementationFile): ImplementationFile {
  return {
    $schemaVersion: f.$schemaVersion,
    id: f.id,
    brief: {
      projectId: f.brief.projectId,
      path: f.brief.path,
      fromRelease: f.brief.fromRelease,
      toRelease: f.brief.toRelease,
    },
    createdAt: f.createdAt,
    createdBy: f.createdBy,
    baseSha: f.baseSha,
    settings: {
      gates: f.settings.gates,
      review: f.settings.review,
      maxRounds: f.settings.maxRounds,
      checks: (f.settings.checks ?? []).map((c) => ({ name: c.name, run: c.run, timeoutSeconds: c.timeoutSeconds })),
    },
    done: f.done,
    waves: f.waves.map((w) => ({
      id: w.id,
      title: w.title,
      units: w.units.map(canonicalUnit),
    })),
    waiting: f.waiting
      ? { at: canonicalAt(f.waiting.at), since: f.waiting.since, reason: f.waiting.reason, question: f.waiting.question }
      : null,
    decisions: f.decisions.map((d) => ({
      at: canonicalAt(d.at),
      reason: d.reason,
      question: d.question,
      answer: d.answer,
      answeredAt: d.answeredAt,
      answeredBy: d.answeredBy,
    })),
  };
}

function canonicalUnit(u: ImplementationUnit): ImplementationUnit {
  return {
    id: u.id,
    title: u.title,
    goal: u.goal,
    dependsOn: [...u.dependsOn],
    read: u.read.map((r) =>
      r.kind === 'page'
        ? { kind: 'page', path: r.path, sections: [...r.sections] }
        : { kind: 'entity', type: r.type, slugs: [...r.slugs] },
    ),
    portions: u.portions.map((p) => ({ id: p.id, scope: p.scope, status: p.status })),
    status: u.status,
    round: u.round,
    baseSha: u.baseSha,
    findings: u.findings.map((x) => ({ from: x.from, file: x.file, line: x.line, text: x.text })),
    deviations: u.deviations.map((d) => ({ projectId: d.projectId, kind: d.kind, patchPath: d.patchPath })),
  };
}

function canonicalAt(at: ImplementationPosition): ImplementationPosition {
  return at.unit === undefined ? { wave: at.wave } : { wave: at.wave, unit: at.unit };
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
  if (!Number.isInteger(maxRounds) || (maxRounds as number) < MAX_ROUNDS_MIN || (maxRounds as number) > MAX_ROUNDS_MAX) {
    throw new ImplementationFileError('settings.maxRounds', `expected an integer from ${MAX_ROUNDS_MIN} to ${MAX_ROUNDS_MAX}`);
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

/**
 * 2.1.109 — `settings.checks`: absent (a file from before 2.1.109) is `[]`;
 * present, it holds the rule of `implementation.checks` (M65 `8chskqxk`).
 */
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

// ── the two layers ────────────────────────────────────────────────────────────

/**
 * The file reduced to its DURABLE layer (M65 `qrtk4std`): what a resume on
 * another machine starts from. Committed units stay as they were committed;
 * every other unit is back to `pending`, from scratch — round `0`, no base
 * sha, no findings, no deviations, every portion `pending`. A `waiting` of a
 * reason other than `gate` is dropped. The skeleton, `settings`, `decisions`
 * and `done` are untouched. Pure: the argument is not modified.
 */
export function durableLayer(file: ImplementationFile): ImplementationFile {
  const copy = canonical(file);
  for (const w of copy.waves) {
    w.units = w.units.map((u) =>
      u.status === 'committed'
        ? u
        : {
            ...u,
            status: 'pending',
            round: 0,
            baseSha: null,
            findings: [],
            deviations: [],
            portions: u.portions.map((p) => ({ ...p, status: 'pending' })),
          },
    );
  }
  if (copy.waiting && copy.waiting.reason !== 'gate') copy.waiting = null;
  return copy;
}

/** `true` when the file carries nothing but durable-layer state ({@link durableLayer} leaves it unchanged). */
export function isDurableLayer(file: ImplementationFile): boolean {
  return serializeImplementationFile(durableLayer(file)) === serializeImplementationFile(file);
}

/** The first unit, in plan order, that is not `committed` — where a resume starts; `null` when every unit is. */
export function firstUncommittedUnit(file: ImplementationFile): { wave: string; unit: string } | null {
  for (const w of file.waves) {
    for (const u of w.units) if (u.status !== 'committed') return { wave: w.id, unit: u.id };
  }
  return null;
}
