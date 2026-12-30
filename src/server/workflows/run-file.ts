/**
 * 2.1.113 — M66 (Workflow Runs) — the run file `<id>.json` (code-snippet
 * `plik-przebiegu-workflow`, M66 `vhzwphy5`, `1pt9rpzs`): its place, its id
 * rule, its parser, its canonical serializer and its durable layer.
 *
 * Its place is the single root of the `workflow-runs` kind, resolved from the
 * root registry BY KIND ({@link workflowRunsRoot}) — never from a directory
 * literal or the root's id (M66 `0funew1v`, no-hardcode assert).
 *
 * The loop is the file's only writer (`zapis: nie`): no generic content
 * operation writes it, and the loop writes it outside every facade, through
 * the content-write primitive (M42 `544jcpq5`) — the record store of the
 * `workflow-runs` root, built in the project context with the json format
 * ({@link workflowRunFileAdapter}). Its commit point is the atomic swap, its
 * temp file is hidden and gives no event, and its change reaches the
 * interface as `file:changed` with the origin `server` (2.1.134, M66
 * `vhzwphy5`, `0funew1v`, `0xhb15qq`; {@link persistWorkflowRunFile}).
 * Fixtures without a project context write through
 * {@link writeWorkflowRunFile}, the variant without the store. The file never carries a thread id or a commit SHA
 * beside `baseSha` and the description's marker (M66 `h1ln6guh`, `anmj4ion`):
 * the parser drops any key outside the shape, and the serializer writes only
 * the shape.
 *
 * 2.1.129 (M66 `vhzwphy5`): the file holds the state of the graph — `cursor`,
 * the path of the instance that runs or waits, and `nodes`, instance path →
 * its state. `waiting.at` and `decisions[].at` are instance paths. A file of
 * version 3 that still carries `steps` or lacks `nodes` is a run of the step
 * model: refused as {@link WorkflowRunUnsupportedError}, like any other
 * `$schemaVersion`.
 *
 * Two layers (M66 `1pt9rpzs`):
 *  - DURABLE — the file as it entered the last run commit: the instances done
 *    with their results, the frozen lists, `decisions`, `waiting` of every
 *    reason, `done` ({@link durableLayer});
 *  - WORKING — the same file in the tree between commits: the instances in
 *    progress, their results and the snapshots `treeSnapshot` (the run's
 *    last commit) and `instanceSnapshot` (before the current instance with a sub-thread).
 * A resume from the durable layer repeats from its start the iteration of the
 * container the cursor stood in ({@link restartCursorIteration}).
 */
import fs from 'node:fs';
import path from 'node:path';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import { jsonAdapter, type RecordFormatAdapter } from '../fs/record-adapters.js';
import type { RecordStore } from '../fs/record-store.js';
import { workflowRunFileFields, type WorkflowRunFileFieldValue } from './node-types.js';
import {
  WORKFLOW_NODE_INSTANCE_STATUSES,
  WORKFLOW_RUNS_KIND,
  WORKFLOW_RUN_SCHEMA_VERSIONS,
  isSupportedWorkflowRunSchemaVersion,
  workflowRunSchemaVersionFor,
  type WorkflowDecision,
  type WorkflowFinding,
  type WorkflowInstancePath,
  type WorkflowNodeInstanceState,
  type WorkflowRunFile,
  type WorkflowWaiting,
} from '../../shared/workflow-runs.js';

/** The refusal of a file that does not have the run file's shape. */
export const WORKFLOW_RUN_FILE_INVALID = 'WORKFLOW_RUN_FILE_INVALID';

export class WorkflowRunFileError extends Error {
  readonly code = WORKFLOW_RUN_FILE_INVALID;
  /** The dotted path of the offending field (`nodes["stages[0]/executor"].status`). */
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${WORKFLOW_RUN_FILE_INVALID}: ${field} — ${message}`);
    this.name = 'WorkflowRunFileError';
    this.field = field;
  }
}

/** 2.1.129 (M66 `vhzwphy5`): the refusal of a run file the engine does not resume nor read. */
export const WORKFLOW_RUN_UNSUPPORTED = 'WORKFLOW_RUN_UNSUPPORTED';

/**
 * 2.1.129: a run file of a `$schemaVersion` outside
 * {@link WORKFLOW_RUN_SCHEMA_VERSIONS} (2.2.47: `3`, `4`), or of such a version but in the step
 * model's shape (`steps`, no `nodes`) — neither resumed nor read (the start,
 * the resume and the read answer `422 WORKFLOW_RUN_UNSUPPORTED`; the list
 * leaves it out).
 */
export class WorkflowRunUnsupportedError extends Error {
  readonly code = WORKFLOW_RUN_UNSUPPORTED;
  constructor(
    readonly version: unknown,
    readonly reason?: string,
  ) {
    super(
      reason === undefined
        ? `${WORKFLOW_RUN_UNSUPPORTED}: the run file has $schemaVersion ${JSON.stringify(version)}; only versions ${WORKFLOW_RUN_SCHEMA_VERSIONS.join(', ')} are supported`
        : `${WORKFLOW_RUN_UNSUPPORTED}: the run file of $schemaVersion ${JSON.stringify(version)} ${reason}`,
    );
    this.name = 'WorkflowRunUnsupportedError';
  }
}

// ── place and id ──────────────────────────────────────────────────────────────

/**
 * 2.1.134 (M42 `544jcpq5`): the record store of a `workflow-runs` root — the
 * content-write primitive over the root's directory and source, bound to the
 * project context's registrar.
 */
export type WorkflowRunFileStore = RecordStore<WorkflowRunFile>;

/**
 * The record store of a `workflow-runs` root by its id, resolved ON EVERY
 * WRITE from the project's current, live context — never kept for a run's
 * lifetime: a run outlives the context it started in, and a store bound to a
 * disposed context's registrar would turn every later write into an external
 * change. `undefined` when no live context holds one.
 */
export type WorkflowRunFileStoreResolver = (rootId: string) => WorkflowRunFileStore | undefined;

/**
 * The root of the `workflow-runs` kind as the engine consumes it: its registry
 * id, its absolute directory and, in a project context, how its record store
 * is found at the moment of a write (absent in fixtures — the file is then
 * written without the primitive).
 */
export interface WorkflowRunsRoot {
  readonly rootId: string;
  readonly dir: string;
  /** The root's record store as the live context holds it NOW; called per write. */
  readonly storeOf?: () => WorkflowRunFileStore | undefined;
}

/**
 * The {@link WorkflowRunsRoot} of a project: the registry's single root of the
 * `workflow-runs` kind, its `dir` resolved against the project directory, and,
 * with `storeFor`, the resolver of its record store; `null` when the registry
 * holds none.
 */
export function workflowRunsRoot(
  projectDir: string,
  roots: Pick<RootRegistry, 'byKind'>,
  storeFor?: WorkflowRunFileStoreResolver,
): WorkflowRunsRoot | null {
  const root = roots.byKind(WORKFLOW_RUNS_KIND)[0];
  if (!root) return null;
  const rootId = root.id;
  return { rootId, dir: rootDirAbs(projectDir, root), ...(storeFor ? { storeOf: () => storeFor(rootId) } : {}) };
}

/**
 * 2.1.134 (M42 `544jcpq5`): the format adapter of the run file's record store —
 * the json format, with {@link jsonAdapter}'s hash and decoding, and the run
 * file's own canonical serializer, so the file keeps the key order of the
 * snippet `plik-przebiegu-workflow` instead of a sorted one.
 */
export const workflowRunFileAdapter: RecordFormatAdapter<WorkflowRunFile> = {
  format: 'json',
  serialize: (file) => serializeWorkflowRunFile(file),
  deserialize: (text) => parseWorkflowRunFile(text),
  hash: (text) => jsonAdapter.hash(text),
  decode: (onDisk) => jsonAdapter.decode(onDisk),
};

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

/**
 * Reads and parses run `<id>`; `null` when the file does not exist. Throws
 * {@link WorkflowRunFileError} on a bad shape and
 * {@link WorkflowRunUnsupportedError} on a file the engine does not read.
 */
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

/**
 * The variant WITHOUT the record store, for fixtures and tests that have no
 * project context: writes the file in its canonical form, atomically — a
 * hidden temp file `.<id>.json.tmp` and a rename, so no visible temp file is
 * ever left beside the run file — and returns the absolute path. It runs no
 * reaction chain: the change reaches the interface, if at all, as an external
 * one. The loop writes through {@link persistWorkflowRunFile}.
 */
export function writeWorkflowRunFile(root: WorkflowRunsRoot, file: WorkflowRunFile): string {
  const abs = workflowRunAbsPath(root, file.id);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.tmp`);
  try {
    fs.writeFileSync(tmp, serializeWorkflowRunFile(file), 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  return abs;
}

/**
 * 2.1.134 (M66 `vhzwphy5`, M42 `544jcpq5`): the loop's write of the run file —
 * through the root's record store, taken from the project's live context at
 * this write ({@link WorkflowRunsRoot.storeOf}), so the swap is atomic with
 * one commit point and the change reaches the interface as `file:changed`
 * with the origin `server`; resolves once the reaction chain has settled. A
 * root without a store (fixtures, or no live context at this moment) is
 * written by {@link writeWorkflowRunFile}.
 * Returns the absolute path.
 */
export async function persistWorkflowRunFile(root: WorkflowRunsRoot, file: WorkflowRunFile): Promise<string> {
  // The store of the live context at this write; one over another directory
  // (the root moved in the new context) is not this run's — written without it.
  const store = root.storeOf?.();
  if (!store || path.resolve(store.dir) !== path.resolve(root.dir)) return writeWorkflowRunFile(root, file);
  const rel = workflowRunRelPath(file.id);
  await store.write(rel, file, { origin: 'server' });
  return workflowRunAbsPath(root, file.id);
}

// ── instance paths ────────────────────────────────────────────────────────────

/** One segment of an instance path: a node id, optionally with the index of a container's iteration (`stages[1]`). */
const PATH_SEGMENT_RE = /^[^/[\]\s]+(\[\d+\])?$/;

/** `true` when `p` is an instance path: node ids joined by `/`, an iteration's index in brackets. */
export function isWorkflowInstancePath(p: unknown): p is WorkflowInstancePath {
  return typeof p === 'string' && p.length > 0 && p.split('/').every((s) => PATH_SEGMENT_RE.test(s));
}

/**
 * The path of the container iteration an instance path stands in — the
 * longest prefix that ends with an iteration index (`stages[1]` of
 * `stages[1]/executor`); `null` when the instance stands in the top-level
 * graph, outside every container.
 */
export function containerIterationOf(p: WorkflowInstancePath): WorkflowInstancePath | null {
  const segments = p.split('/');
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i]!.endsWith(']')) return segments.slice(0, i + 1).join('/');
  }
  return null;
}

/** `true` when instance `p` is `prefix` itself or lies inside it. */
function isWithin(p: WorkflowInstancePath, prefix: WorkflowInstancePath): boolean {
  return p === prefix || p.startsWith(`${prefix}/`);
}

// ── serializer ────────────────────────────────────────────────────────────────

/** The canonical text: the snippet's key order, two-space JSON, a trailing newline. */
export function serializeWorkflowRunFile(file: WorkflowRunFile): string {
  return `${JSON.stringify(toJson(file), null, 2)}\n`;
}

function toJson(f: WorkflowRunFile): Record<string, unknown> {
  const nodes: Record<string, unknown> = {};
  for (const [p, n] of Object.entries(f.nodes)) nodes[p] = instanceJson(n);
  return {
    // 2.2.47 (M66 `vhzwphy5`, coupling M66 → M26): every write stamps the version derived from the
    // content — `4` iff the frozen command set carries `params`, otherwise `3`.
    $schemaVersion: workflowRunSchemaVersionFor(f.settings),
    id: f.id,
    workflowProject: f.workflowProject,
    // 2.1.129 (M66 `vhzwphy5`): the release whose marker holds the description, or a draft's copy.
    ...(f.draft
      ? { draft: true, description: f.description ?? {} }
      : { ...(f.release !== undefined ? { release: f.release } : {}), ...(f.releaseSha !== undefined ? { releaseSha: f.releaseSha } : {}) }),
    input: { kind: f.input.kind, projectId: f.input.projectId, path: f.input.path },
    createdAt: f.createdAt,
    createdBy: f.createdBy,
    baseSha: f.baseSha,
    settings: { ...f.settings },
    cursor: f.cursor,
    nodes,
    // 2.1.121 (M66 `vhzwphy5`): the working layer's snapshot; absent from the durable layer.
    ...(f.treeSnapshot ? { treeSnapshot: { ...f.treeSnapshot } } : {}),
    // 2.1.129 (M66 `vhzwphy5`, `surkms5e`): the snapshot before the current instance whose type opens a sub-thread; working layer only.
    ...(f.instanceSnapshot ? { instanceSnapshot: { at: f.instanceSnapshot.at, files: { ...f.instanceSnapshot.files } } } : {}),
    waiting: f.waiting ? { at: f.waiting.at, since: f.waiting.since, reason: f.waiting.reason, question: f.waiting.question } : null,
    decisions: f.decisions.map((d) => ({
      at: d.at,
      ...(d.reason !== undefined ? { reason: d.reason } : {}),
      question: d.question,
      answer: d.answer,
      answeredAt: d.answeredAt,
      answeredBy: d.answeredBy,
    })),
    endReason: f.endReason ?? null,
    done: f.done,
    // 2.2.8 (M66 `vhzwphy5`): the moment of the closing, only beside `done: true`.
    ...(f.finishedAt !== undefined ? { finishedAt: f.finishedAt } : {}),
  };
}

/**
 * 2.1.142 (M66 `vhzwphy5`): an instance carries `status` and `result`, and
 * the fields the card field „Plik przebiegu” of a type declares — read from
 * the registry of node types ({@link workflowRunFileFields}), never listed here.
 */
function instanceJson(n: WorkflowNodeInstanceState): Record<string, unknown> {
  const out: Record<string, unknown> = {
    status: n.status,
    ...(n.result !== undefined ? { result: n.result === null ? null : { ...n.result } } : {}),
  };
  const fields = n as unknown as Record<string, unknown>;
  for (const f of workflowRunFileFields()) {
    const v = fields[f.name];
    if (v !== undefined) out[f.name] = fieldJson(f.value, v);
  }
  return out;
}

function fieldJson(value: WorkflowRunFileFieldValue, v: unknown): unknown {
  if (value === 'list') return [...(v as unknown[])];
  if (value === 'findings') return (v as WorkflowFinding[]).map(findingJson);
  return v;
}

function findingJson(x: WorkflowFinding): Record<string, unknown> {
  return {
    from: x.from,
    ...(x.id !== undefined ? { id: x.id } : {}),
    ...(x.exit !== undefined ? { exit: x.exit } : {}),
    text: x.text,
  };
}

// ── parser ────────────────────────────────────────────────────────────────────

/**
 * Parses the file's text. Throws {@link WorkflowRunUnsupportedError} on a file
 * the engine does not read and {@link WorkflowRunFileError} naming the first
 * offending field.
 */
export function parseWorkflowRunFile(text: string): WorkflowRunFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new WorkflowRunFileError('$', `not JSON: ${(err as Error).message}`);
  }
  return toWorkflowRunFile(raw);
}

/** Validates an already-parsed value as a run file. */
export function toWorkflowRunFile(raw: unknown): WorkflowRunFile {
  const r = obj(raw, '$');
  // 2.2.47 (M66 `vhzwphy5`): the reader accepts `3` and `4`.
  if (!isSupportedWorkflowRunSchemaVersion(r.$schemaVersion)) throw new WorkflowRunUnsupportedError(r.$schemaVersion);
  const version = r.$schemaVersion;
  // 2.1.129 (M66 `vhzwphy5`): a version-3 file of the step model is not this shape.
  if (r.steps !== undefined) throw new WorkflowRunUnsupportedError(r.$schemaVersion, 'carries `steps` (the step model); the engine reads only the graph state `cursor` + `nodes`');
  if (r.nodes === undefined || r.nodes === null) {
    throw new WorkflowRunUnsupportedError(r.$schemaVersion, 'has no `nodes`; the engine reads only the graph state `cursor` + `nodes`');
  }
  // 2.1.129 (M66 `vhzwphy5`): `release` and `releaseSha`, or `draft` and `description`.
  const draft = r.draft === undefined || r.draft === null || r.draft === false ? false : bool(r.draft, 'draft');
  let source: Pick<WorkflowRunFile, 'release' | 'releaseSha' | 'draft' | 'description'>;
  if (draft) {
    source = { draft: true, description: { ...obj(r.description, 'description') } };
  } else {
    source = { release: str(r.release, 'release'), releaseSha: str(r.releaseSha, 'releaseSha') };
  }
  const input = obj(r.input, 'input');
  const nodes: Record<WorkflowInstancePath, WorkflowNodeInstanceState> = {};
  for (const [p, n] of Object.entries(obj(r.nodes, 'nodes'))) {
    const at = `nodes[${JSON.stringify(p)}]`;
    if (!isWorkflowInstancePath(p)) throw new WorkflowRunFileError(at, 'the key is not an instance path');
    nodes[p] = instance(n, at);
  }
  return {
    $schemaVersion: version,
    id: str(r.id, 'id'),
    workflowProject: str(r.workflowProject, 'workflowProject'),
    ...source,
    input: { kind: str(input.kind, 'input.kind'), projectId: str(input.projectId, 'input.projectId'), path: str(input.path, 'input.path') },
    createdAt: str(r.createdAt, 'createdAt'),
    createdBy: str(r.createdBy, 'createdBy'),
    baseSha: str(r.baseSha, 'baseSha'),
    settings: r.settings === undefined ? {} : { ...obj(r.settings, 'settings') },
    cursor: r.cursor === undefined || r.cursor === null ? null : instancePath(r.cursor, 'cursor'),
    nodes,
    ...(r.treeSnapshot === undefined || r.treeSnapshot === null ? {} : { treeSnapshot: treeSnapshot(r.treeSnapshot, 'treeSnapshot') }),
    ...(r.instanceSnapshot === undefined || r.instanceSnapshot === null ? {} : { instanceSnapshot: instanceSnapshot(r.instanceSnapshot, 'instanceSnapshot') }),
    ...(r.endReason === undefined || r.endReason === null ? {} : { endReason: str(r.endReason, 'endReason') }),
    waiting: r.waiting === null || r.waiting === undefined ? null : waiting(r.waiting, 'waiting'),
    decisions: (r.decisions === undefined ? [] : arr(r.decisions, 'decisions')).map((d, i) => decision(d, `decisions[${i}]`)),
    done: bool(r.done, 'done'),
    // 2.2.8 (M66 `vhzwphy5`): optional; absent means an unknown end, not a read error.
    ...(r.finishedAt === undefined || r.finishedAt === null ? {} : { finishedAt: str(r.finishedAt, 'finishedAt') }),
  };
}

/** The state of one instance; keys outside the shape (a thread id among them) are dropped. */
function instance(raw: unknown, at: string): WorkflowNodeInstanceState {
  const n = obj(raw, at);
  const out: Record<string, unknown> = {
    status: oneOf(n.status, WORKFLOW_NODE_INSTANCE_STATUSES, `${at}.status`),
    ...(n.result === undefined ? {} : { result: n.result === null ? null : { ...obj(n.result, `${at}.result`) } }),
  };
  // The fields the registry's types declare (card field „Plik przebiegu”).
  for (const f of workflowRunFileFields()) {
    if (n[f.name] !== undefined) out[f.name] = fieldValue(f.value, n[f.name], `${at}.${f.name}`);
  }
  return out as unknown as WorkflowNodeInstanceState;
}

function fieldValue(value: WorkflowRunFileFieldValue, raw: unknown, at: string): unknown {
  if (value === 'list') return [...arr(raw, at)];
  if (value === 'findings') return arr(raw, at).map((f, i) => finding(f, `${at}[${i}]`));
  return count(raw, at);
}

function finding(raw: unknown, at: string): WorkflowFinding {
  const f = obj(raw, at);
  const out: WorkflowFinding = { from: str(f.from, `${at}.from`), text: str(f.text, `${at}.text`) };
  if (f.id !== undefined && f.id !== null) out.id = str(f.id, `${at}.id`);
  if (f.exit !== undefined && f.exit !== null) {
    if (typeof f.exit !== 'number' || !Number.isInteger(f.exit)) throw new WorkflowRunFileError(`${at}.exit`, 'expected an integer');
    out.exit = f.exit;
  }
  return out;
}

function instancePath(v: unknown, at: string): WorkflowInstancePath {
  if (!isWorkflowInstancePath(v)) throw new WorkflowRunFileError(at, `expected an instance path, got ${JSON.stringify(v)}`);
  return v;
}

function waiting(raw: unknown, at: string): WorkflowWaiting {
  const w = obj(raw, at);
  return {
    at: instancePath(w.at, `${at}.at`),
    since: str(w.since, `${at}.since`),
    reason: str(w.reason, `${at}.reason`),
    question: str(w.question, `${at}.question`),
  };
}

function decision(raw: unknown, at: string): WorkflowDecision {
  const d = obj(raw, at);
  return {
    at: instancePath(d.at, `${at}.at`),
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

function instanceSnapshot(raw: unknown, at: string): { at: WorkflowInstancePath; files: Record<string, string> } {
  const o = obj(raw, at);
  return { at: instancePath(o.at, `${at}.at`), files: treeSnapshot(o.files, `${at}.files`) };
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
function count(v: unknown, at: string): number {
  if (!Number.isInteger(v) || (v as number) < 0) throw new WorkflowRunFileError(at, 'expected a non-negative integer');
  return v as number;
}
function oneOf<T extends string>(v: unknown, values: readonly T[], at: string): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
    throw new WorkflowRunFileError(at, `expected one of ${values.join(' | ')}, got ${JSON.stringify(v)}`);
  }
  return v as T;
}

// ── a new file ────────────────────────────────────────────────────────────────

/**
 * The file of a NEW run, before its first node: `cursor: null`, `nodes: {}`,
 * no `waiting`, no decisions, `done: false`, `settings` the values copied at
 * start (M66 `vhzwphy5`).
 */
export function newWorkflowRunFile(args: {
  id: string;
  /** 2.1.129: the Workflow project whose description the run executes. */
  workflowProject: string;
  /** 2.1.129: the release whose marker holds the description, or a draft's copy of it. */
  source?: { release: string; releaseSha: string } | { draft: true; description: Record<string, unknown> };
  input: WorkflowRunFile['input'];
  createdBy: string;
  baseSha: string;
  settings: Record<string, unknown>;
  now?: Date;
}): WorkflowRunFile {
  workflowRunRelPath(args.id);
  return {
    // 2.2.47 (M66 `vhzwphy5`): `4` iff the frozen command set carries `params`.
    $schemaVersion: workflowRunSchemaVersionFor(args.settings),
    id: args.id,
    workflowProject: args.workflowProject,
    ...(args.source && 'draft' in args.source
      ? { draft: true as const, description: { ...args.source.description } }
      : { release: args.source?.release ?? '', releaseSha: args.source?.releaseSha ?? '' }),
    input: { ...args.input },
    createdAt: (args.now ?? new Date()).toISOString(),
    createdBy: args.createdBy,
    baseSha: args.baseSha,
    settings: { ...args.settings },
    cursor: null,
    nodes: {},
    waiting: null,
    decisions: [],
    done: false,
  };
}

// ── the two layers ────────────────────────────────────────────────────────────

/**
 * The file reduced to its DURABLE layer (M66 `1pt9rpzs`): every `done`
 * instance stays as it is, with its result; an instance not `done` keeps only
 * its frozen list (`items`), the rest of it — and every instance in progress
 * without one — goes. `cursor`, `waiting` of every reason, `decisions`,
 * `endReason` and `done` are untouched; `treeSnapshot` and `instanceSnapshot` go. Pure.
 */
export function durableLayer(file: WorkflowRunFile): WorkflowRunFile {
  const copy = parseWorkflowRunFile(serializeWorkflowRunFile(file));
  const nodes: Record<WorkflowInstancePath, WorkflowNodeInstanceState> = {};
  const durable = workflowRunFileFields().filter((f) => f.durable);
  for (const [p, n] of Object.entries(copy.nodes)) {
    if (n.status === 'done') {
      nodes[p] = n;
      continue;
    }
    // The fields a type declares durable (a `forEach`'s frozen `items`) survive on an instance in progress.
    const kept: Record<string, unknown> = {};
    const fields = n as unknown as Record<string, unknown>;
    for (const f of durable) if (fields[f.name] !== undefined) kept[f.name] = fields[f.name];
    if (Object.keys(kept).length > 0) nodes[p] = { status: n.status, ...kept } as WorkflowNodeInstanceState;
  }
  copy.nodes = nodes;
  // 2.1.121 (M66 `vhzwphy5`): the tree snapshot is working layer only.
  delete copy.treeSnapshot;
  delete copy.instanceSnapshot;
  return copy;
}

/**
 * Where a resume from the durable layer starts (M66 `1pt9rpzs`): it repeats
 * from its start the iteration of the container the cursor stood in. Every
 * instance of that iteration ({@link containerIterationOf}), `done` ones too,
 * is dropped and the cursor is set to the iteration's path (`stages[1]`), from
 * which the loop enters the iteration's first node again. With the cursor in
 * the top-level graph the cursor's own instance is dropped unless it is
 * `done`, and the cursor stays. A file without a cursor is returned as is.
 * The containers holding the iteration keep their state (a `forEach` its
 * frozen list). An iteration whose container has no instance in `nodes` (a
 * `loop` in progress has no durable state, so {@link durableLayer} drops it
 * with its `round`) cannot be restarted on its own: the restart moves out to
 * the iteration holding that container (`stages[1]` for a cursor at
 * `stages[1]/review[2]/auditor`), and in the top-level graph to the container
 * itself, dropping everything under it. `waiting` and `decisions` are
 * untouched: the answer's effect follows M66 `2cfcivj6`. Pure.
 */
export function restartCursorIteration(file: WorkflowRunFile): WorkflowRunFile {
  const copy = parseWorkflowRunFile(serializeWorkflowRunFile(file));
  // The instance the snapshot was taken for is dropped or repeated from the start of its iteration.
  delete copy.instanceSnapshot;
  const cursor = copy.cursor;
  if (cursor === null) return copy;
  let iteration = containerIterationOf(cursor);
  while (iteration !== null) {
    const container = iteration.replace(/\[\d+\]$/, '');
    if (copy.nodes[container] !== undefined) break;
    const outer = containerIterationOf(container);
    if (outer === null) {
      // The container stands in the top-level graph and has no state: it starts again from scratch.
      for (const p of Object.keys(copy.nodes)) {
        if (isWithin(p, container) || p.startsWith(`${container}[`)) delete copy.nodes[p];
      }
      copy.cursor = container;
      return copy;
    }
    iteration = outer;
  }
  if (iteration === null) {
    if (copy.nodes[cursor] && copy.nodes[cursor]!.status !== 'done') delete copy.nodes[cursor];
    return copy;
  }
  for (const p of Object.keys(copy.nodes)) if (isWithin(p, iteration)) delete copy.nodes[p];
  copy.cursor = iteration;
  return copy;
}
