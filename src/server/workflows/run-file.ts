/**
 * 2.1.113 — M66 (Workflow Runs) — the run file `<id>.json` (code-snippet
 * `plik-przebiegu-workflow`, M66 `vhzwphy5`, `1pt9rpzs`): its place, its id
 * rule, its parser, its canonical serializer and its durable layer.
 *
 * Its place is the single root of the `workflow-runs` kind, resolved from the
 * root registry BY KIND ({@link workflowRunsRoot}) — never from a directory
 * literal or the root's id (M66 `0funew1v`, no-hardcode assert).
 *
 * The loop is the file's only writer (`zapis: nie`): it writes it here,
 * outside every facade. The file never carries a thread id or a commit SHA
 * beside `baseSha` (M66 `h1ln6guh`): the parser drops any key outside the
 * shape, and the serializer writes only the shape.
 *
 * Two layers (M66 `1pt9rpzs`):
 *  - DURABLE — the file as it entered the last run commit: the skeleton,
 *    statuses `pending` and `committed`, `decisions`, `waiting` of every
 *    reason (2.1.116: each `waiting` is committed, M66 `g7e2ozoz`), `done`
 *    ({@link durableLayer});
 *  - WORKING — the same file in the tree between commits: rounds, findings
 *    and statuses in progress, and (2.1.121, M66 `vhzwphy5`) `treeSnapshot`,
 *    the snapshot of the tree before the turn that ends with a commit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import {
  WORKFLOW_PART_STATUSES,
  WORKFLOW_RUNS_KIND,
  WORKFLOW_RUN_SCHEMA_VERSION,
  WORKFLOW_STEP_STATUSES,
  isWorkflowGroup,
  workflowStepsInOrder,
  type WorkflowDecision,
  type WorkflowFinding,
  type WorkflowGroup,
  type WorkflowPart,
  type WorkflowPosition,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepNode,
  type WorkflowWaiting,
} from '../../shared/workflow-runs.js';

/** The refusal of a file that does not have the run file's shape. */
export const WORKFLOW_RUN_FILE_INVALID = 'WORKFLOW_RUN_FILE_INVALID';

export class WorkflowRunFileError extends Error {
  readonly code = WORKFLOW_RUN_FILE_INVALID;
  /** The dotted path of the offending field (`steps[0].steps[1].status`). */
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${WORKFLOW_RUN_FILE_INVALID}: ${field} — ${message}`);
    this.name = 'WorkflowRunFileError';
    this.field = field;
  }
}

/** 2.1.129 (M66 `vhzwphy5`): the refusal of a run file whose `$schemaVersion` is not the current one. */
export const WORKFLOW_RUN_UNSUPPORTED = 'WORKFLOW_RUN_UNSUPPORTED';

/**
 * 2.1.129: a run file of another `$schemaVersion` than
 * {@link WORKFLOW_RUN_SCHEMA_VERSION} — neither resumed nor read (the start,
 * the resume and the read answer `422 WORKFLOW_RUN_UNSUPPORTED`).
 */
export class WorkflowRunUnsupportedError extends Error {
  readonly code = WORKFLOW_RUN_UNSUPPORTED;
  constructor(readonly version: unknown) {
    super(
      `${WORKFLOW_RUN_UNSUPPORTED}: the run file has $schemaVersion ${JSON.stringify(version)}; only version ${WORKFLOW_RUN_SCHEMA_VERSION} is supported`,
    );
    this.name = 'WorkflowRunUnsupportedError';
  }
}

// ── place and id ──────────────────────────────────────────────────────────────

/** The root of the `workflow-runs` kind as the engine consumes it: its registry id and its absolute directory. */
export interface WorkflowRunsRoot {
  readonly rootId: string;
  readonly dir: string;
}

/**
 * The {@link WorkflowRunsRoot} of a project: the registry's single root of the
 * `workflow-runs` kind, its `dir` resolved against the project directory;
 * `null` when the registry holds none.
 */
export function workflowRunsRoot(projectDir: string, roots: Pick<RootRegistry, 'byKind'>): WorkflowRunsRoot | null {
  const root = roots.byKind(WORKFLOW_RUNS_KIND)[0];
  return root ? { rootId: root.id, dir: rootDirAbs(projectDir, root) } : null;
}

/** The refusal of a run id that is not a plain file name. */
export const WORKFLOW_RUN_ID_INVALID = 'WORKFLOW_RUN_ID_INVALID';

export class WorkflowRunIdError extends Error {
  readonly code = WORKFLOW_RUN_ID_INVALID;
  constructor(readonly id: string) {
    super(`${WORKFLOW_RUN_ID_INVALID}: ${JSON.stringify(id)} is not a valid workflow run id`);
    this.name = 'WorkflowRunIdError';
  }
}

const RUN_ID_RE = /^[A-Za-z0-9._-]+$/;

/** `true` when `id` is one path segment of letters, digits, `.`, `_`, `-` that stays in the runs root. */
export function isValidWorkflowRunId(id: string): boolean {
  return typeof id === 'string' && RUN_ID_RE.test(id) && !id.includes('..');
}

/** `<id>.json` — the `path` of the `(rootId, path)` key and the pin's `runPath`. Throws on a bad id. */
export function workflowRunRelPath(id: string): string {
  if (!isValidWorkflowRunId(id)) throw new WorkflowRunIdError(id);
  return `${id}.json`;
}

/** The run id of a `runPath` (`<id>.json`); `null` when it is not one. */
export function workflowRunIdOfPath(runPath: string): string | null {
  if (!runPath.endsWith('.json')) return null;
  const id = runPath.slice(0, -'.json'.length);
  return isValidWorkflowRunId(id) ? id : null;
}

/** The absolute path of run `<id>` in the runs root — the one path builder every read and write uses. */
export function workflowRunAbsPath(root: WorkflowRunsRoot, id: string): string {
  return path.join(root.dir, workflowRunRelPath(id));
}

/** The ids of the run files in the root, sorted; `[]` when the directory is absent. */
export function listWorkflowRunIds(root: WorkflowRunsRoot): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(root.dir);
  } catch {
    return [];
  }
  return names
    .map(workflowRunIdOfPath)
    .filter((id): id is string => id !== null)
    .sort();
}

/** Reads and parses run `<id>`; `null` when the file does not exist. Throws {@link WorkflowRunFileError} on a bad shape. */
export function readWorkflowRunFile(root: WorkflowRunsRoot, id: string): WorkflowRunFile | null {
  let text: string;
  try {
    text = fs.readFileSync(workflowRunAbsPath(root, id), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return parseWorkflowRunFile(text);
}

/** Writes the file in its canonical form, atomically (tmp + rename); returns the absolute path. The loop's write only. */
export function writeWorkflowRunFile(root: WorkflowRunsRoot, file: WorkflowRunFile): string {
  const abs = workflowRunAbsPath(root, file.id);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp`;
  fs.writeFileSync(tmp, serializeWorkflowRunFile(file), 'utf8');
  fs.renameSync(tmp, abs);
  return abs;
}

// ── serializer ────────────────────────────────────────────────────────────────

/** The canonical text: the snippet's key order, two-space JSON, a trailing newline. */
export function serializeWorkflowRunFile(file: WorkflowRunFile): string {
  return `${JSON.stringify(toJson(file), null, 2)}\n`;
}

function toJson(f: WorkflowRunFile): Record<string, unknown> {
  return {
    $schemaVersion: f.$schemaVersion,
    id: f.id,
    workflowProject: f.workflowProject,
    // 2.1.129 (M66 `vhzwphy5`): the release whose marker holds the description, or a draft's copy.
    ...(f.draft
      ? { draft: true, description: f.description ?? {} }
      : { ...(f.release !== undefined ? { release: f.release } : {}), ...(f.releaseSha !== undefined ? { releaseSha: f.releaseSha } : {}) }),
    workflow: f.workflow,
    input: { kind: f.input.kind, projectId: f.input.projectId, path: f.input.path },
    createdAt: f.createdAt,
    createdBy: f.createdBy,
    baseSha: f.baseSha,
    settings: { ...f.settings },
    done: f.done,
    reviewRound: f.reviewRound,
    // 2.1.121 (M66 `vhzwphy5`): the working layer's snapshot; absent from the durable layer.
    ...(f.treeSnapshot ? { treeSnapshot: { ...f.treeSnapshot } } : {}),
    // 2.1.121 (M65 `1wchm3xq`): the whole assessment's result that led on; absent without one.
    ...(f.wholeResult ? { wholeResult: { ...f.wholeResult } } : {}),
    // 2.1.122 (M66 `st109le9`): the reason the run ended with; absent without one.
    ...(f.endReason ? { endReason: f.endReason } : {}),
    steps: f.steps.map(nodeJson),
    waiting: f.waiting
      ? { at: atJson(f.waiting.at), since: f.waiting.since, reason: f.waiting.reason, question: f.waiting.question }
      : null,
    decisions: f.decisions.map((d) => ({
      at: atJson(d.at),
      ...(d.reason !== undefined ? { reason: d.reason } : {}),
      question: d.question,
      answer: d.answer,
      answeredAt: d.answeredAt,
      answeredBy: d.answeredBy,
    })),
  };
}

function nodeJson(n: WorkflowStepNode): Record<string, unknown> {
  if (isWorkflowGroup(n)) {
    return { id: n.id, ...(n.title !== undefined ? { title: n.title } : {}), ...n.fields, steps: n.steps.map(stepJson) };
  }
  return stepJson(n);
}

function stepJson(s: WorkflowStep): Record<string, unknown> {
  return {
    id: s.id,
    ...(s.title !== undefined ? { title: s.title } : {}),
    ...s.fields,
    ...(s.parts ? { parts: s.parts.map((p) => ({ id: p.id, ...p.fields, status: p.status })) } : {}),
    status: s.status,
    round: s.round,
    baseSha: s.baseSha,
    result: s.result,
    findings: s.findings.map((x) => ({ from: x.from, text: x.text })),
    // 2.1.122 (M65 `zz8f1kjj`): a step committed through the port `empty`; absent otherwise.
    ...(s.committedEmpty ? { committedEmpty: true } : {}),
  };
}

function atJson(at: WorkflowPosition): WorkflowPosition {
  return at.part === undefined ? { step: at.step } : { step: at.step, part: at.part };
}

// ── parser ────────────────────────────────────────────────────────────────────

/** Parses the file's text. Throws {@link WorkflowRunFileError} naming the first offending field. */
export function parseWorkflowRunFile(text: string): WorkflowRunFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new WorkflowRunFileError('$', `not JSON: ${(err as Error).message}`);
  }
  return toWorkflowRunFile(raw);
}

/** Envelope keys of a step and keys a run file never carries; everything else of a step is the workflow's own field. */
const STEP_ENVELOPE = new Set(['id', 'title', 'parts', 'status', 'round', 'baseSha', 'result', 'findings', 'committedEmpty', 'steps']);
/** Keys that would carry a thread id — never read into the file (M66 `h1ln6guh`). */
const FORBIDDEN_KEYS = new Set(['threadId', 'threadIds', 'thread', 'threads']);

/** Validates an already-parsed value as a run file. */
export function toWorkflowRunFile(raw: unknown): WorkflowRunFile {
  const r = obj(raw, '$');
  if (r.$schemaVersion !== WORKFLOW_RUN_SCHEMA_VERSION) throw new WorkflowRunUnsupportedError(r.$schemaVersion);
  // 2.1.129 (M66 `vhzwphy5`): `release` and `releaseSha`, or `draft` and `description`.
  const draft = r.draft === undefined || r.draft === null || r.draft === false ? false : bool(r.draft, 'draft');
  let source: Pick<WorkflowRunFile, 'release' | 'releaseSha' | 'draft' | 'description'>;
  if (draft) {
    source = { draft: true, description: { ...obj(r.description, 'description') } };
  } else {
    source = { release: str(r.release, 'release'), releaseSha: str(r.releaseSha, 'releaseSha') };
  }
  const input = obj(r.input, 'input');
  const reviewRound = r.reviewRound === undefined ? 0 : r.reviewRound;
  if (!Number.isInteger(reviewRound) || (reviewRound as number) < 0) {
    throw new WorkflowRunFileError('reviewRound', 'expected a non-negative integer');
  }
  const steps = arr(r.steps, 'steps').map((n, i) => node(n, `steps[${i}]`));
  const ids = new Set<string>();
  for (const s of workflowStepsInOrder(steps)) {
    if (ids.has(s.id)) throw new WorkflowRunFileError('steps', `the step id ${JSON.stringify(s.id)} is not unique`);
    ids.add(s.id);
  }
  return {
    $schemaVersion: WORKFLOW_RUN_SCHEMA_VERSION,
    id: str(r.id, 'id'),
    workflowProject: str(r.workflowProject, 'workflowProject'),
    ...source,
    workflow: str(r.workflow, 'workflow'),
    input: { kind: str(input.kind, 'input.kind'), projectId: str(input.projectId, 'input.projectId'), path: str(input.path, 'input.path') },
    createdAt: str(r.createdAt, 'createdAt'),
    createdBy: str(r.createdBy, 'createdBy'),
    baseSha: str(r.baseSha, 'baseSha'),
    settings: r.settings === undefined ? {} : { ...obj(r.settings, 'settings') },
    done: bool(r.done, 'done'),
    reviewRound: reviewRound as number,
    ...(r.treeSnapshot === undefined || r.treeSnapshot === null ? {} : { treeSnapshot: treeSnapshot(r.treeSnapshot, 'treeSnapshot') }),
    ...(r.wholeResult === undefined || r.wholeResult === null ? {} : { wholeResult: { ...obj(r.wholeResult, 'wholeResult') } }),
    ...(r.endReason === undefined || r.endReason === null ? {} : { endReason: str(r.endReason, 'endReason') }),
    steps,
    waiting: r.waiting === null || r.waiting === undefined ? null : waiting(r.waiting, 'waiting'),
    decisions: (r.decisions === undefined ? [] : arr(r.decisions, 'decisions')).map((d, i) => decision(d, `decisions[${i}]`)),
  };
}

function ownFields(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (!STEP_ENVELOPE.has(k) && !FORBIDDEN_KEYS.has(k)) out[k] = v;
  return out;
}

function node(raw: unknown, at: string): WorkflowStepNode {
  const o = obj(raw, at);
  if (Array.isArray(o.steps) && o.status === undefined) {
    const group: WorkflowGroup = {
      id: str(o.id, `${at}.id`),
      ...(o.title !== undefined ? { title: str(o.title, `${at}.title`) } : {}),
      fields: ownFields(o),
      steps: (o.steps as unknown[]).map((s, i) => step(s, `${at}.steps[${i}]`)),
    };
    return group;
  }
  return step(o, at);
}

function step(raw: unknown, at: string): WorkflowStep {
  const s = obj(raw, at);
  const round = s.round === undefined ? 0 : s.round;
  if (!Number.isInteger(round) || (round as number) < 0) throw new WorkflowRunFileError(`${at}.round`, 'expected a non-negative integer');
  // 2.1.115 (M66 `vhzwphy5`): at the level `część` a step carries `parts[]`; each part has
  // an `id` unique in its step — the `partId` of its sub-thread's `workflow_step_pin`.
  const parts = s.parts !== undefined ? arr(s.parts, `${at}.parts`).map((p, i) => part(p, `${at}.parts[${i}]`)) : undefined;
  if (parts) {
    const partIds = new Set<string>();
    parts.forEach((p, i) => {
      if (partIds.has(p.id)) throw new WorkflowRunFileError(`${at}.parts[${i}].id`, `the part id ${JSON.stringify(p.id)} is not unique in its step`);
      partIds.add(p.id);
    });
  }
  return {
    id: str(s.id, `${at}.id`),
    ...(s.title !== undefined ? { title: str(s.title, `${at}.title`) } : {}),
    fields: ownFields(s),
    ...(parts ? { parts } : {}),
    status: oneOf(s.status, WORKFLOW_STEP_STATUSES, `${at}.status`),
    round: round as number,
    baseSha: s.baseSha === null || s.baseSha === undefined ? null : str(s.baseSha, `${at}.baseSha`),
    result: s.result === null || s.result === undefined ? null : { ...obj(s.result, `${at}.result`) },
    findings: (s.findings === undefined ? [] : arr(s.findings, `${at}.findings`)).map((f, i) => finding(f, `${at}.findings[${i}]`)),
    ...(s.committedEmpty === undefined || s.committedEmpty === null || s.committedEmpty === false
      ? {}
      : { committedEmpty: bool(s.committedEmpty, `${at}.committedEmpty`) }),
  };
}

function part(raw: unknown, at: string): WorkflowPart {
  const p = obj(raw, at);
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (k !== 'id' && k !== 'status' && !FORBIDDEN_KEYS.has(k)) fields[k] = v;
  const id = str(p.id, `${at}.id`);
  if (id.trim() === '') throw new WorkflowRunFileError(`${at}.id`, 'expected a non-empty string');
  return { id, status: oneOf(p.status, WORKFLOW_PART_STATUSES, `${at}.status`), fields };
}

function finding(raw: unknown, at: string): WorkflowFinding {
  const f = obj(raw, at);
  return { from: str(f.from, `${at}.from`), text: str(f.text, `${at}.text`) };
}

function position(raw: unknown, at: string): WorkflowPosition {
  const p = obj(raw, at);
  const out: WorkflowPosition = { step: str(p.step, `${at}.step`) };
  if (p.part !== undefined && p.part !== null) out.part = str(p.part, `${at}.part`);
  return out;
}

function waiting(raw: unknown, at: string): WorkflowWaiting {
  const w = obj(raw, at);
  return {
    at: position(w.at, `${at}.at`),
    since: str(w.since, `${at}.since`),
    reason: str(w.reason, `${at}.reason`),
    question: str(w.question, `${at}.question`),
  };
}

function decision(raw: unknown, at: string): WorkflowDecision {
  const d = obj(raw, at);
  return {
    at: position(d.at, `${at}.at`),
    ...(d.reason !== undefined && d.reason !== null ? { reason: str(d.reason, `${at}.reason`) } : {}),
    question: str(d.question, `${at}.question`),
    answer: str(d.answer, `${at}.answer`),
    answeredAt: str(d.answeredAt, `${at}.answeredAt`),
    answeredBy: str(d.answeredBy, `${at}.answeredBy`),
  };
}

function treeSnapshot(raw: unknown, at: string): Record<string, string> {
  const o = obj(raw, at);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) out[k] = str(v, `${at}[${JSON.stringify(k)}]`);
  return out;
}

function obj(v: unknown, at: string): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new WorkflowRunFileError(at, 'expected an object');
  return v as Record<string, unknown>;
}
function arr(v: unknown, at: string): unknown[] {
  if (!Array.isArray(v)) throw new WorkflowRunFileError(at, 'expected an array');
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== 'string') throw new WorkflowRunFileError(at, 'expected a string');
  return v;
}
function bool(v: unknown, at: string): boolean {
  if (typeof v !== 'boolean') throw new WorkflowRunFileError(at, 'expected a boolean');
  return v;
}
function oneOf<T extends string>(v: unknown, values: readonly T[], at: string): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
    throw new WorkflowRunFileError(at, `expected one of ${values.join(' | ')}, got ${JSON.stringify(v)}`);
  }
  return v as T;
}

// ── a new file ────────────────────────────────────────────────────────────────

/**
 * The file of a NEW run, before the planning role: empty skeleton, no
 * `waiting`, no decisions, `done: false`, `reviewRound: 0`, `settings` the
 * values copied at start (M66 `vhzwphy5`).
 */
export function newWorkflowRunFile(args: {
  id: string;
  /** 2.1.129: the Workflow project; the declaration's name when not given. */
  workflowProject?: string;
  /** 2.1.129: the release whose marker holds the description, or a draft's copy of it. */
  source?: { release: string; releaseSha: string } | { draft: true; description: Record<string, unknown> };
  workflow: string;
  input: WorkflowRunFile['input'];
  createdBy: string;
  baseSha: string;
  settings: Record<string, unknown>;
  now?: Date;
}): WorkflowRunFile {
  workflowRunRelPath(args.id);
  return {
    $schemaVersion: WORKFLOW_RUN_SCHEMA_VERSION,
    id: args.id,
    workflowProject: args.workflowProject ?? args.workflow,
    ...(args.source && 'draft' in args.source
      ? { draft: true as const, description: { ...args.source.description } }
      : { release: args.source?.release ?? '', releaseSha: args.source?.releaseSha ?? '' }),
    workflow: args.workflow,
    input: { ...args.input },
    createdAt: (args.now ?? new Date()).toISOString(),
    createdBy: args.createdBy,
    baseSha: args.baseSha,
    settings: { ...args.settings },
    done: false,
    reviewRound: 0,
    steps: [],
    waiting: null,
    decisions: [],
  };
}

// ── the two layers ────────────────────────────────────────────────────────────

/**
 * The file reduced to its DURABLE layer (M66 `1pt9rpzs`): committed steps stay
 * as they were; every other step is back to `pending`, from scratch — round 0,
 * no base sha, no result, no findings, every part `pending`. 2.1.116: the
 * `waiting` of every reason stays (the commit `waiting`, M66 `g7e2ozoz`);
 * `reviewRound` is a round, so it is back to 0, and `treeSnapshot` goes
 * (2.1.121). The skeleton, `settings`,
 * `decisions` and `done` are untouched. With `committedSteps` given, a step
 * `committed` in the file whose commit is not among them (its commit failed)
 * is back to `pending` too — unless it is `committedEmpty` (2.1.122): such a step has
 * no commit of its own by design. Pure.
 */
export function durableLayer(file: WorkflowRunFile, committedSteps?: ReadonlySet<string>): WorkflowRunFile {
  const copy = parseWorkflowRunFile(serializeWorkflowRunFile(file));
  const reset = (s: WorkflowStep): WorkflowStep =>
    s.status === 'committed' && (!committedSteps || s.committedEmpty === true || committedSteps.has(s.id))
      ? s
      : {
          ...s,
          status: 'pending',
          round: 0,
          baseSha: null,
          result: null,
          findings: [],
          ...(s.parts ? { parts: s.parts.map((p) => ({ ...p, status: 'pending' as const })) } : {}),
        };
  copy.steps = copy.steps.map((n) => (isWorkflowGroup(n) ? { ...n, steps: n.steps.map(reset) } : reset(n)));
  copy.reviewRound = 0;
  // 2.1.121 (M66 `vhzwphy5`): the tree snapshot is working layer only.
  delete copy.treeSnapshot;
  return copy;
}

/** The first step, in plan order, that is not `committed` — where a resume starts; `null` when every step is. */
export function firstUncommittedStep(file: WorkflowRunFile): WorkflowStep | null {
  return workflowStepsInOrder(file.steps).find((s) => s.status !== 'committed') ?? null;
}
