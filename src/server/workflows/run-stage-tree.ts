/**
 * 2.2.30 — M66 (Workflow Runs): build the stage tree (M66 `r3tnjzdv`), the
 * engine's third internal operation, without a channel and without a record in
 * the operation catalogue. Its caller is the Remote Run read in M55.
 *
 * One build takes two inputs:
 *  - an overview projection supplied from outside — a body of dto
 *    `workflow-run-overview-response` without `scope`, as left by the mirror
 *    of `c4s run-workflow` — as raw content, with the run state given by the
 *    caller (not derived from a loop lock);
 *  - a run file of a root, with its usual computed state (M66 `wkck84tf`).
 *
 * The projection is untrusted: content over {@link STAGE_TREE_MAX_CONTENT_BYTES},
 * an envelope whose `$schemaVersion` is outside the run file reader's accepted
 * set {@link WORKFLOW_RUN_SCHEMA_VERSIONS} (2.2.47: `3`, `4`),
 * or a shape that does not match the overview projection refuses the build —
 * a `{ ok: false, reason }` without an error code; the caller decides what a
 * refusal means. `id`, `workflowProject` and `releaseSha` are NOT checked
 * against any registry here: only the caller has one.
 *
 * Rows come in execution order:
 *  - the status passes verbatim, unknown values too; a `running` instance is
 *    `running` only at the run state `running`, `interrupted` at any other;
 *  - label and data come from the Presentation of the node type in the
 *    description read at `releaseSha` (`resolveResumedRunDescription`); when
 *    the description cannot be read or the type is unknown the label is the
 *    node id and there is no data;
 *  - a projection carries no commit SHAs from trailers, so a `commit` node
 *    built from it has no `sha`;
 *  - an instance with `truncated: true` gets only its path and status,
 *    `omitted: true`, no Presentation data (its label is the node id).
 *
 * The loop and the computed-state rules of local runs are unchanged.
 */
import {
  WORKFLOW_RUN_SCHEMA_VERSIONS,
  isSupportedWorkflowRunSchemaVersion,
  type WorkflowRunFile,
  type WorkflowRunState,
  type WorkflowStageRow,
} from '../../shared/workflow-runs.js';
import { workflowNodePresentation, type WorkflowNodePresentationEntry } from '../../shared/workflow-node-presentation.js';
import type { WorkflowDescription, WorkflowDescriptionNode } from './description.js';
import { isIterationPath, nodeAt, nodeIdOf } from './graph-walk.js';
import { resolveResumedRunDescription } from './run-description.js';
import { workflowRunState } from './run-state.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';

/**
 * The largest projection content the build accepts, in UTF-8 bytes.
 * Equal to the runner-side mirror read limit, 1048576 B, as M66 `r3tnjzdv`
 * states it outright since 2.2.33 (`c4s-runner` M07 #62hzw1k0).
 */
export const STAGE_TREE_MAX_CONTENT_BYTES = 1024 * 1024;

/** The status a `running` instance shows at a run state other than `running`. */
export const STAGE_STATUS_INTERRUPTED = 'interrupted';

/** One instance of the build's input, read from a projection row or a run file entry. */
interface StageInstance {
  path: string;
  status: string;
  truncated: boolean;
  /** The instance's own data: `result`, `findings`, `items`, counters. */
  result?: Record<string, unknown> | null;
  findings?: unknown[];
  items?: unknown[];
  round?: number;
  repeats?: number;
  attempt?: number;
}

/** The input of the build. */
export type StageTreeInput =
  | {
      kind: 'projection';
      /** The raw content of the projection (untrusted). */
      content: string;
      /** The run state given by the caller. */
      state: WorkflowRunState;
    }
  | {
      kind: 'file';
      file: WorkflowRunFile;
      /** The repository whose loop lock decides `running`; the usual computed state (M66 `wkck84tf`). */
      repoRoot: string;
      /** The state already computed by the caller; when given, `repoRoot` is not read. */
      state?: WorkflowRunState;
      /** Instance path → SHA of its commit, found by the trailers; feeds a `commit` node's `sha`. */
      commitShas?: ReadonlyMap<string, string>;
    };

export type StageTreeResult = { ok: true; state: WorkflowRunState; rows: WorkflowStageRow[] } | { ok: false; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const optional = (o: Record<string, unknown>, key: string, test: (v: unknown) => boolean): boolean => o[key] === undefined || test(o[key]);
const isCount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);

/** The reason a projection row does not match the overview shape, or `null`. */
function rowShapeProblem(row: unknown, i: number): string | null {
  if (!isObject(row)) return `nodes[${i}] is not an object`;
  if (typeof row.path !== 'string' || row.path === '') return `nodes[${i}].path is not a non-empty string`;
  if (typeof row.status !== 'string') return `nodes[${i}].status is not a string`;
  if (!isCount(row.size)) return `nodes[${i}].size is not a number`;
  if (!optional(row, 'truncated', (v) => typeof v === 'boolean')) return `nodes[${i}].truncated is not a boolean`;
  for (const key of ['attempt', 'round', 'repeats']) if (!optional(row, key, isCount)) return `nodes[${i}].${key} is not a number`;
  if (!optional(row, 'result', (v) => v === null || isObject(v))) return `nodes[${i}].result is not an object`;
  if (!optional(row, 'findings', Array.isArray)) return `nodes[${i}].findings is not an array`;
  if (!optional(row, 'items', Array.isArray)) return `nodes[${i}].items is not an array`;
  return null;
}

/** The reason the envelope does not match the overview projection without `scope`, or `null`. */
function projectionShapeProblem(body: Record<string, unknown>): string | null {
  if (typeof body.id !== 'string') return 'id is not a string';
  // `cursor` is required; `null` is kept as the run file's own cursor of a run with no current node.
  if (body.cursor !== null && typeof body.cursor !== 'string') return 'cursor is not a string or null';
  if (typeof body.state !== 'string') return 'state is not a string';
  if (typeof body.truncated !== 'boolean') return 'truncated is not a boolean';
  if (!optional(body, 'workflowProject', (v) => typeof v === 'string')) return 'workflowProject is not a string';
  if (!optional(body, 'release', (v) => typeof v === 'string')) return 'release is not a string';
  if (!optional(body, 'releaseSha', (v) => typeof v === 'string')) return 'releaseSha is not a string';
  if (!Array.isArray(body.nodes)) return 'nodes is not an array';
  for (let i = 0; i < body.nodes.length; i++) {
    const problem = rowShapeProblem(body.nodes[i], i);
    if (problem) return problem;
  }
  return null;
}

/**
 * The projection read and validated: size, envelope version, shape. A refusal
 * names why, without an error code.
 */
export function parseOverviewProjection(
  content: string,
): { ok: true; body: Record<string, unknown> & { nodes: Record<string, unknown>[] } } | { ok: false; reason: string } {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > STAGE_TREE_MAX_CONTENT_BYTES) {
    return { ok: false, reason: `the projection has ${bytes} bytes, over the limit of ${STAGE_TREE_MAX_CONTENT_BYTES}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, reason: 'the projection is not JSON' };
  }
  if (!isObject(parsed)) return { ok: false, reason: 'the projection is not an object' };
  // 2.2.47 (M66 `r3tnjzdv`): the same accepted set as the run file reader (`vhzwphy5`).
  if (!isSupportedWorkflowRunSchemaVersion(parsed.$schemaVersion)) {
    return {
      ok: false,
      reason: `the projection has $schemaVersion ${JSON.stringify(parsed.$schemaVersion)}; only ${WORKFLOW_RUN_SCHEMA_VERSIONS.join(', ')} are read`,
    };
  }
  const problem = projectionShapeProblem(parsed);
  if (problem) return { ok: false, reason: `the projection does not match the overview shape: ${problem}` };
  return { ok: true, body: parsed as Record<string, unknown> & { nodes: Record<string, unknown>[] } };
}

/** The description read at `releaseSha` (or a draft run's copy); `null` when it cannot be read. */
async function readDescription(
  source: WorkflowDescriptionSource | undefined,
  run: { workflowProject?: unknown; release?: unknown; releaseSha?: unknown; draft?: unknown; description?: unknown },
): Promise<WorkflowDescription | null> {
  if (typeof run.workflowProject !== 'string') return null;
  try {
    const outcome = await resolveResumedRunDescription(source, {
      workflowProject: run.workflowProject,
      ...(typeof run.release === 'string' ? { release: run.release } : {}),
      ...(typeof run.releaseSha === 'string' ? { releaseSha: run.releaseSha } : {}),
      ...(run.draft === true ? { draft: true as const } : {}),
      ...(isObject(run.description) ? { description: run.description } : {}),
    });
    return outcome.ok ? outcome.value.description : null;
  } catch {
    return null;
  }
}

/** The node id of an instance path — the last segment, without an iteration index. */
function nodeIdOfPath(path: string): string {
  return nodeIdOf(path).replace(/\[\d+\]$/, '');
}

/** The description node of an instance path, or `null` when the description does not hold it. */
function describedNode(desc: WorkflowDescription | null, path: string): WorkflowDescriptionNode | null {
  if (!desc) return null;
  try {
    // An iteration path (`stages[1]`) stands for its container's node (`stages`).
    return nodeAt(desc, isIterationPath(path) ? path.replace(/\[\d+\]$/, '') : path);
  } catch {
    return null;
  }
}

/** The instance data the Presentation names; a field of `result` wins over the instance's own (as the paths read it). */
function presentationData(
  pres: WorkflowNodePresentationEntry,
  instance: StageInstance,
  extra: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const own: Record<string, unknown> = {};
  for (const key of ['findings', 'items', 'round', 'repeats', 'attempt'] as const) {
    if (instance[key] !== undefined) own[key] = instance[key];
  }
  const merged: Record<string, unknown> = { ...own, ...(isObject(instance.result) ? instance.result : {}), ...extra };
  const data: Record<string, unknown> = {};
  for (const key of pres.instanceData) if (merged[key] !== undefined) data[key] = merged[key];
  return Object.keys(data).length > 0 ? data : undefined;
}

/** `true` when another instance continues `path` with an iteration (`path[0]…`). */
function hasIterations(path: string, all: readonly StageInstance[]): boolean {
  return all.some((other) => other.path.startsWith(`${path}[`));
}

function buildRows(
  instances: readonly StageInstance[],
  state: WorkflowRunState,
  desc: WorkflowDescription | null,
  fromProjection: boolean,
  commitShas: ReadonlyMap<string, string> | undefined,
): WorkflowStageRow[] {
  return instances.map((instance) => {
    const status = instance.status === 'running' && state !== 'running' ? STAGE_STATUS_INTERRUPTED : instance.status;
    const node = describedNode(desc, instance.path);
    const pres = node ? workflowNodePresentation(node.type) : undefined;
    const container = pres ? pres.kind === 'container' : hasIterations(instance.path, instances);
    const label = node && pres ? pres.label(node as unknown as Record<string, unknown>) : nodeIdOfPath(instance.path);
    // A truncated instance carries only its path and status: no Presentation at all, the node id as its label.
    if (instance.truncated) return { path: instance.path, status, label: nodeIdOfPath(instance.path), container, omitted: true };
    let data: Record<string, unknown> | undefined;
    if (node && pres) {
      const sha = !fromProjection && node.type === 'commit' ? commitShas?.get(instance.path) : undefined;
      data = presentationData(pres, instance, sha !== undefined ? { sha } : {});
      // A projection carries no commit SHAs from the trailers: a `commit` node built from it has no `sha`.
      if (fromProjection && node.type === 'commit' && data) {
        delete data.sha;
        if (Object.keys(data).length === 0) data = undefined;
      }
    }
    return { path: instance.path, status, label, ...(data !== undefined ? { data } : {}), container, omitted: false };
  });
}

/** The instances of a validated projection, in its order (the execution order). */
function projectionInstances(nodes: readonly Record<string, unknown>[]): StageInstance[] {
  return nodes.map((row) => ({
    path: row.path as string,
    status: row.status as string,
    truncated: row.truncated === true,
    ...(row.result !== undefined ? { result: row.result as Record<string, unknown> | null } : {}),
    ...(row.findings !== undefined ? { findings: row.findings as unknown[] } : {}),
    ...(row.items !== undefined ? { items: row.items as unknown[] } : {}),
    ...(row.round !== undefined ? { round: row.round as number } : {}),
    ...(row.repeats !== undefined ? { repeats: row.repeats as number } : {}),
    ...(row.attempt !== undefined ? { attempt: row.attempt as number } : {}),
  }));
}

/** The instances of a run file, in the order `nodes` recorded them (the execution order). */
function fileInstances(file: WorkflowRunFile): StageInstance[] {
  const out: StageInstance[] = [];
  for (const [path, state] of Object.entries(file.nodes ?? {})) {
    if (!isObject(state)) continue;
    out.push({
      path,
      status: String(state.status),
      truncated: false,
      ...(state.result !== undefined ? { result: state.result } : {}),
      ...(state.findings !== undefined ? { findings: state.findings } : {}),
      ...(state.items !== undefined ? { items: state.items } : {}),
      ...(state.round !== undefined ? { round: state.round } : {}),
      ...(state.repeats !== undefined ? { repeats: state.repeats } : {}),
      ...(state.attempt !== undefined ? { attempt: state.attempt } : {}),
    });
  }
  return out;
}

/**
 * Builds the stage tree of a run (see the module comment). `source` reads the
 * description of the run's Workflow project at `releaseSha`; without it the
 * description is unreadable and every label is the node id.
 */
export async function buildStageTree(input: StageTreeInput, source: WorkflowDescriptionSource | undefined): Promise<StageTreeResult> {
  if (input.kind === 'projection') {
    const parsed = parseOverviewProjection(input.content);
    if (!parsed.ok) return parsed;
    const desc = await readDescription(source, { workflowProject: parsed.body.workflowProject, release: parsed.body.release, releaseSha: parsed.body.releaseSha });
    return { ok: true, state: input.state, rows: buildRows(projectionInstances(parsed.body.nodes), input.state, desc, true, undefined) };
  }
  const state = input.state ?? workflowRunState(input.file, input.repoRoot);
  const desc = await readDescription(source, input.file);
  return { ok: true, state, rows: buildRows(fileInstances(input.file), state, desc, false, input.commitShas) };
}
