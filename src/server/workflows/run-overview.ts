/**
 * 2.1.134 — M66 (Workflow Runs): the overview of a workflow run, the function
 * of operation `get_run_overview` (spec-operation `get-run-overview`, M66
 * `vk0kul02`), shared by the `get_run_overview` tool (`workflow-tools`,
 * mcp-tool `workflow-tools-get-run-overview`) and any other channel of the
 * operation; its answer is the dto `workflow-run-overview-response`.
 *
 *  - The header: every top-level field of the run file but `nodes`,
 *    `settings`, the draft's `description` and the working layer's tree
 *    snapshots (`treeSnapshot`, `instanceSnapshot`), plus the run's `state`
 *    derived at the read and — at a state other than `running` — its `report`.
 *    With `scope` the header is only `id`, `state` and `cursor`.
 *  - `nodes`: a LIST in execution order (the order `nodes` recorded them in),
 *    not the file's map of paths. Every row carries `path`, `status`, the
 *    counters (`attempt`, `round`, `repeats`) and `size` — the characters of
 *    the instance's own serialized content (`result`, `findings`, a
 *    container's frozen `items`), without its children. A container's `items`
 *    come back only when a prefix of `scope` is exactly its path.
 *  - `stat`: the rows alone, without content.
 *  - `scope`: one instance path prefix or a list of them (M66 `metjxutm`); an
 *    instance is in scope of a prefix it equals or continues at `/` or `[`.
 *    A prefix no instance matches refuses `SCOPE_NOT_FOUND`; an empty list or
 *    one longer than `MAX_ANCHORS_PER_CALL` refuses `INVALID_ARGUMENT`.
 *  - The budget (M39, `m66-requires-m39`): the whole answer, header and rows,
 *    is held to `budgetChars` (`DEFAULT_BUDGET_CHARS` by default). Without
 *    `stat` every row in scope comes back; content is taken in execution
 *    order while it fits, and the first instance whose content does not fit
 *    and every one after it come back as rows marked `truncated: true`. The
 *    header without `scope`, and the first instance in `scope`, come back
 *    whole even over the budget — an answer over the budget ONLY through that
 *    guarantee is not truncated. With `stat` a prefix of the rows comes back.
 *    A truncated answer carries a `truncationHint` in the channel's form: the
 *    paths of the truncated instances packed by `size` into one call's budget
 *    as the next `scope`, or — with `stat` — the container of the first
 *    omitted row as the next `scope`.
 */
import type {
  WorkflowFinding,
  WorkflowNodeInstanceState,
  WorkflowRunFile,
  WorkflowRunOverviewInstance,
  WorkflowRunOverviewResponse,
  WorkflowRunReportView,
  WorkflowRunState,
} from '../../shared/workflow-runs.js';
import { DEFAULT_BUDGET_CHARS, MAX_ANCHORS_PER_CALL } from '../discovery/budget.js';
import { DomainError } from '../services/tags.js';
import { inRunScope, SCOPE_NOT_FOUND } from './run-diff.js';

export { inRunScope, SCOPE_NOT_FOUND };

/** The refusal of a malformed `scope` list (empty, or longer than `MAX_ANCHORS_PER_CALL`). */
export const INVALID_ARGUMENT = 'INVALID_ARGUMENT';

/** The channel the overview is rendered for; it shapes the retry hint of a truncated answer. */
export type RunOverviewChannel = 'internal' | 'rest' | 'cli';

export interface RunOverviewOptions {
  /** One instance path prefix or a list of them; absent — the whole run. */
  scope?: string | readonly string[];
  /** Only the instance rows, without their content. */
  stat?: boolean;
  /** The response budget in characters (the discovery core's by default). */
  budgetChars?: number;
  /** The channel of the call (`internal` by default). */
  channel?: RunOverviewChannel;
  /** The run's state, derived by the caller at the read (M66 `wkck84tf`). */
  state: WorkflowRunState;
  /** The run's report, carried at a state other than `running` and only without `scope`. */
  report?: WorkflowRunReportView;
  /**
   * 2.1.193 (mcp-tool `dispatch-tools-get-run-overview`): the arguments that
   * address the run in the `internal` read-on call (`project`, `runId`) — the
   * tool of `dispatch-tools` addresses the run explicitly, the one of
   * `workflow-tools` by the thread's pin (none).
   */
  addressArgs?: Readonly<Record<string, string>>;
}

/** Top-level fields of the run file that never enter the overview. */
const HEADER_EXCLUDED = new Set<string>(['nodes', 'settings', 'description', 'treeSnapshot', 'instanceSnapshot']);

/** A prefix as given, without surrounding blanks and a trailing `/` (the rule of `get_run_diff`). */
function normalPrefix(prefix: string): string {
  return prefix.trim().replace(/\/+$/, '');
}

/**
 * The prefixes of `scope`, validated against the run: `null` without a
 * scope. An empty list or one over `MAX_ANCHORS_PER_CALL` refuses
 * `INVALID_ARGUMENT`; a prefix that matches no instance `SCOPE_NOT_FOUND`.
 */
export function overviewScope(file: Pick<WorkflowRunFile, 'id' | 'nodes'>, scope: string | readonly string[] | undefined): string[] | null {
  if (scope === undefined) return null;
  const given = typeof scope === 'string' ? [scope] : [...scope];
  if (given.length === 0 || given.length > MAX_ANCHORS_PER_CALL) {
    throw new DomainError(
      INVALID_ARGUMENT,
      `scope must hold 1..${MAX_ANCHORS_PER_CALL} instance path prefixes, got ${given.length}`,
      `pass at most ${MAX_ANCHORS_PER_CALL} prefixes per call and split a longer list across calls, or omit \`scope\` for the whole run`,
    );
  }
  const paths = Object.keys(file.nodes);
  const prefixes: string[] = [];
  for (const raw of given) {
    const prefix = typeof raw === 'string' ? normalPrefix(raw) : '';
    if (prefix === '' || !paths.some((p) => inRunScope(p, prefix))) {
      throw new DomainError(
        SCOPE_NOT_FOUND,
        `no node instance of the run '${file.id}' lies in scope '${String(raw)}'`,
        'pass an instance path from your prompt or from get_run_overview with `stat: true`, or omit `scope`',
      );
    }
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
}

/** The instance's own content: its result, a `checks` instance's findings, a container's frozen list. */
function contentOf(state: WorkflowNodeInstanceState): { result?: Record<string, unknown> | null; findings?: WorkflowFinding[]; items?: unknown[] } {
  return {
    ...(state.result !== undefined ? { result: state.result } : {}),
    ...(state.findings !== undefined ? { findings: state.findings } : {}),
    ...(state.items !== undefined ? { items: state.items } : {}),
  };
}

/** Characters of the instance's own serialized content; `0` for an instance without any. */
export function instanceContentSize(state: WorkflowNodeInstanceState): number {
  const content = contentOf(state);
  return Object.keys(content).length === 0 ? 0 : JSON.stringify(content).length;
}

/** The row of one instance: path, status, counters and `size`, without content. */
function rowOf(path: string, state: WorkflowNodeInstanceState): WorkflowRunOverviewInstance {
  return {
    path,
    status: state.status,
    ...(state.attempt !== undefined ? { attempt: state.attempt } : {}),
    ...(state.round !== undefined ? { round: state.round } : {}),
    ...(state.repeats !== undefined ? { repeats: state.repeats } : {}),
    size: instanceContentSize(state),
  };
}

/** The header of the overview (see the module comment). */
function headerOf(file: WorkflowRunFile, opts: RunOverviewOptions, scoped: boolean): Record<string, unknown> {
  if (scoped) return { id: file.id, state: opts.state, cursor: file.cursor };
  const header: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(file)) {
    if (HEADER_EXCLUDED.has(key)) continue;
    header[key] = value;
  }
  header.state = opts.state;
  if (opts.state !== 'running' && opts.report !== undefined) header.report = opts.report;
  return header;
}

/** Serialized length of a value, the unit of the budget. */
function charsOf(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

/** What `,"truncated":true` adds to a row. */
const TRUNCATED_MARK_CHARS = charsOf({ truncated: true }) - 1;

/**
 * The scope the hint of a cut `stat` read proposes: the container of the first
 * omitted row (`waves[0]/units` for `waves[0]/units[1]/review`). When that is
 * the scope just read — the next call would be the same — the row's iteration
 * (`waves[0]/units[1]`), then the row itself. A top-level row has no
 * container: the hint names the distinct top-level roots of the omitted rows.
 */
function statHintScope(omitted: readonly string[], current: readonly string[] | null): string[] {
  const first = omitted[0]!;
  const same = (candidate: string): boolean => current !== null && current.length === 1 && current[0] === candidate;
  const lastIndex = first.lastIndexOf('[');
  if (lastIndex <= 0) {
    const roots: string[] = [];
    for (const path of omitted) {
      const root = path.split('/')[0]!.replace(/\[.*$/, '');
      if (!roots.includes(root)) roots.push(root);
      if (roots.length === MAX_ANCHORS_PER_CALL) break;
    }
    return roots;
  }
  const container = first.slice(0, lastIndex);
  if (!same(container)) return [container];
  const close = first.indexOf(']', lastIndex);
  const iteration = close === -1 ? first : first.slice(0, close + 1);
  if (!same(iteration) && iteration !== first) return [iteration];
  return [first];
}

/**
 * The truncated paths packed, in execution order, into one call's budget: a
 * prefix costs the rows and content of every instance of the run in its scope.
 * The first path always goes (its content is guaranteed in that call), at
 * most `MAX_ANCHORS_PER_CALL` go.
 */
function packByBudget(file: WorkflowRunFile, truncated: readonly string[], room: number): { packed: string[]; covered: number } {
  const costOf = (prefix: string): number => {
    let cost = 0;
    for (const [path, state] of Object.entries(file.nodes)) {
      if (!inRunScope(path, prefix)) continue;
      cost += charsOf(rowOf(path, state)) + 1 + instanceContentSize(state);
    }
    return cost;
  };
  const packed: string[] = [];
  let covered = 0;
  let spent = 0;
  for (const path of truncated) {
    if (packed.some((p) => inRunScope(path, p))) {
      covered++;
      continue;
    }
    if (packed.length === MAX_ANCHORS_PER_CALL) break;
    const cost = costOf(path) + charsOf(path) + 1;
    if (packed.length > 0 && spent + cost > room) break;
    packed.push(path);
    covered++;
    spent += cost;
  }
  return { packed, covered };
}

/** The call that reads on, in the form of the channel. */
function readOnCall(
  channel: RunOverviewChannel,
  runId: string,
  scope: readonly string[],
  stat: boolean,
  addressArgs: Readonly<Record<string, string>> = {},
): string {
  switch (channel) {
    case 'rest': {
      // The read on keeps `view=operation` (endpoint `get-api-workflow-runs-id`).
      const query = ['view=operation', ...(stat ? ['stat=true'] : []), ...scope.map((s) => `scope=${encodeURIComponent(s)}`)].join('&');
      return `\`GET /api/workflow-runs/${encodeURIComponent(runId)}?${query}\``;
    }
    case 'cli':
      return `\`c4s run-overview ${runId}${stat ? ' --stat' : ''}${scope.map((s) => ` --scope '${s}'`).join('')}\``;
    default:
      return `\`get_run_overview(${JSON.stringify({ ...addressArgs, ...(stat ? { stat: true } : {}), scope: [...scope] })})\``;
  }
}

/** The overview of run `file` (see the module comment). Reads nothing and writes nothing. */
export function runOverview(file: WorkflowRunFile, opts: RunOverviewOptions): WorkflowRunOverviewResponse {
  const prefixes = overviewScope(file, opts.scope);
  const stat = opts.stat === true;
  const budget = opts.budgetChars ?? DEFAULT_BUDGET_CHARS;
  const channel = opts.channel ?? 'internal';
  const header = headerOf(file, opts, prefixes !== null);

  const rows: WorkflowRunOverviewInstance[] = [];
  const contents: Array<Record<string, unknown>> = [];
  for (const [path, state] of Object.entries(file.nodes)) {
    if (prefixes !== null && !prefixes.some((p) => inRunScope(path, p))) continue;
    rows.push(rowOf(path, state));
    const { items, ...content } = contentOf(state);
    // A container's frozen list only when the scope is exactly the container's path.
    contents.push(items !== undefined && prefixes !== null && prefixes.includes(path) ? { ...content, items } : content);
  }
  // The answer without any content: the header, every row, `truncated`.
  let spent = charsOf({ ...header, nodes: rows, truncated: false });

  if (stat) {
    // `spent` already holds every row: drop rows from the end while over the budget, keeping at least one.
    let kept = rows.length;
    while (kept > 1 && spent > budget) {
      kept--;
      spent -= charsOf(rows[kept]) + 1;
    }
    if (kept === rows.length) return { ...header, nodes: rows, truncated: false } as WorkflowRunOverviewResponse;
    const omitted = rows.slice(kept).map((r) => r.path);
    const next = statHintScope(omitted, prefixes);
    const truncationHint =
      `${omitted.length} of ${rows.length} instance rows were left out, from \`${omitted[0]}\` on in execution order. ` +
      `Read them on with ${readOnCall(channel, file.id, next, true, opts.addressArgs)}.`;
    return { ...header, nodes: rows.slice(0, kept), truncated: true, truncationHint } as WorkflowRunOverviewResponse;
  }

  const nodes: WorkflowRunOverviewInstance[] = [];
  const truncatedPaths: string[] = [];
  let cut = false;
  rows.forEach((row, i) => {
    const content = contents[i]!;
    if (Object.keys(content).length === 0) {
      nodes.push(row);
      return;
    }
    const full = { ...row, ...content };
    const cost = charsOf(full) - charsOf(row);
    // The first instance in `scope` comes back whole whatever it costs.
    const guaranteed = i === 0 && prefixes !== null;
    if (!guaranteed && (cut || spent + cost > budget)) {
      cut = true;
      nodes.push({ ...row, truncated: true });
      truncatedPaths.push(row.path);
      spent += TRUNCATED_MARK_CHARS;
      return;
    }
    nodes.push(full);
    spent += cost;
  });
  if (truncatedPaths.length === 0) return { ...header, nodes, truncated: false } as WorkflowRunOverviewResponse;

  const room = budget - charsOf({ id: file.id, state: opts.state, cursor: file.cursor, nodes: [], truncated: false });
  const { packed: next, covered } = packByBudget(file, truncatedPaths, room);
  const rest = truncatedPaths.length - covered;
  const truncationHint =
    `The content of ${truncatedPaths.length} instance(s) was left out over the response budget; their rows carry \`truncated: true\`. ` +
    `Read them on with ${readOnCall(channel, file.id, next, false, opts.addressArgs)}` +
    (rest > 0 ? `, then the remaining ${rest} truncated instance(s) the same way, by their paths in execution order.` : '.');
  return { ...header, nodes, truncated: true, truncationHint } as WorkflowRunOverviewResponse;
}
