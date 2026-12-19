/**
 * 2.1.113 — `workflow-tools` — M66's in-process MCP server: the tools of a
 * workflow sub-thread (M66 `vk0kul02`, `4wjznbrz`, `8icfbtzp`; mcp-tools
 * `workflow-tools-get-my-step`, `workflow-tools-validate-result`,
 * `workflow-tools-submit-result`, `workflow-tools-get-run-input`,
 * `workflow-tools-get-run-overview`, `workflow-tools-get-run-diff`).
 *
 * 2.1.129: the thread is pinned (`chat_thread.workflow_step_pin`, M66
 * `666gobpq`) to one instance of a node with a sub-thread (its type's trait
 * `opensSubthread`), `{ runPath, node, path }`, and the tools know the pin:
 * none takes a run path, a node or an instance of its own. Every node
 * sub-thread mounts all six tools
 * ({@link WORKFLOW_TOOLS}); the description does not narrow the set.
 *
 * Mounting (M66 `8icfbtzp`, the only home of the condition): the server is
 * mounted in every thread with `workflow_step_pin`, in every value of the
 * registry, as part of the workflow sub-thread's base set — the pin is the only
 * condition ({@link workflowToolsMountCondition}); the row's cells neither
 * add it nor take it away (2.1.176; 2.2.8 M44 `7q3ny9bb`).
 *
 * The engine's tools never leave the run (M66 `8icfbtzp`): every tool of this
 * server, a future one included, reads or writes only the run its node works
 * in, never the project content. The only write an engine tool gives a node's
 * agent is its own instance's result in the run file (`submit_result`, cell
 * `workflow-runs:write`), never a write of project content beyond its row.
 * The run's input, read from the start commit (`get_run_input`), belongs to
 * the run, not to the project's current content. The guarantee stands here,
 * at the server's owner, and binds every new tool before it joins the set.
 *
 * Every tool has an operation record (M43 `p3th8bt4`, no exception for the
 * engine): each is the `internal` rendering of its catalog row —
 * `get_my_step`, `validate_result`, `get_run_input`, `get_run_overview` and
 * `get_run_diff` of class `read`, `submit_result` of class `write` (record
 * `submit-result`). But the pin mounts them, outside the cells (M44
 * `7q3ny9bb`): the record's cell does not decide presence, so a value whose
 * row has no cell of workflow runs gets the whole set too.
 *
 * All six tools read the run file from the working tree, from the root of the
 * `workflow-runs` kind resolved from the registry BY KIND (M66 `0funew1v`);
 * none writes it — the loop is its only writer, through the content-write
 * primitive (M66 `vhzwphy5`, M42 `544jcpq5`): every write is an atomic swap,
 * so a tool never reads a half-written file, and the loop drains its queued
 * writes before a turn begins, so the turn reads the file as the loop left
 * it. `submit_result` hands the
 * result to the loop in the server's memory (`../workflows/role-results.ts`,
 * M66 L10 `stke4n4t`), validated only by the pinned node's JSON Schema with
 * the base `status`.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import { rootDirAbs, type RootRegistry } from '../roots/registry.js';
import { SYSTEM_ROOT_KINDS, systemRootDir, type SystemRootKind } from '../../shared/root-kinds.js';
import type {
  WorkflowRunFile,
  WorkflowRunInput,
  WorkflowRunReportView,
  WorkflowRunState,
  WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import {
  describedNodes,
  parseInstancePath,
  resolvePath,
  type WorkflowDescription,
  type WorkflowDescriptionNode,
} from '../workflows/description.js';
import { nodeContainer, WORKFLOW_NODE_TYPES } from '../workflows/node-types.js';
import {
  PENDING_WORKFLOW_RESULTS,
  submitWorkflowResult,
  validateWorkflowResultDraft,
  type PendingWorkflowResults,
  type WorkflowAgentThread,
} from '../workflows/role-results.js';
import { readWorkflowRunFile, workflowRunIdOfPath, workflowRunsRoot, type WorkflowRunsRoot } from '../workflows/run-file.js';
import { commitScopePaths } from '../workflows/posture.js';
import { runDiff } from '../workflows/run-diff.js';
import { overviewScope, runOverview } from '../workflows/run-overview.js';
import { workflowRunState } from '../workflows/run-state.js';
import { workflowRunReportOf } from '../workflows/loop.js';
import {
  GET_RUN_DIFF_INPUT_SCHEMA,
  GET_RUN_INPUT_INPUT_SCHEMA,
  GET_RUN_OVERVIEW_INPUT_SCHEMA,
  SUBMIT_RESULT_INPUT_SCHEMA,
  VALIDATE_RESULT_INPUT_SCHEMA,
} from '../workflows/operation-schema.js';
import { readArtifact, type ArtifactReadArgs, type ArtifactReadHeader, type ArtifactReadResult } from '../services/artifact-read.js';
import { ARTIFACT_KIND_OF_ROOT_KIND, type ArtifactKind, type ArtifactRootKind } from '../services/chat-artifacts.js';

export { SCOPE_NOT_FOUND } from '../workflows/run-diff.js';
export { INVALID_ARGUMENT } from '../workflows/run-overview.js';

export const WORKFLOW_TOOLS_SERVER = 'workflow-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

export const GET_MY_STEP_DESCRIPTION =
  'Read the node instance this thread runs: its instance path, the node id, the element of every `forEach` you are inside (under its `as` name), the current loop round and the latest accepted result of this instance, if any. Call it when you need to re-read your assignment.';
export const VALIDATE_RESULT_DESCRIPTION =
  "Check a draft of your node's result before you submit it, against the same schema submit_result uses. Returns every problem at once; an empty list means submit_result will accept it. Calling it never finishes your node.";
export const SUBMIT_RESULT_DESCRIPTION =
  "Hand your node's result to the workflow engine. This is the only way your work is recorded. The result must match the JSON Schema given in your first message plus `status: finished|stopped-early`; on error you get every problem at once — fix the result and call again in the same turn. Use `stopped-early` only when you could not fit the work into this turn: the engine then repeats your node in a fresh thread. If you cannot do what you were asked, ask your question instead of submitting.";
export const GET_RUN_OVERVIEW_DESCRIPTION =
  "Read the run your node belongs to. Start with `stat: true`: every node instance in execution order with its `path`, `status` and `size` (characters of its own content), without results. Then read what you need with `scope` — one instance path or a list of them, for example `waves[0]/units[2]`. Without parameters you get the run header and all instances, with content filled in execution order until the response budget is spent; instances past the budget come back without content, marked `truncated: true`, and `truncationHint` gives the ready `scope` list to read them next. A container's frozen `items` list comes back only when `scope` is exactly the container's path.";
/** The `scope` parameter's text, verbatim from the record — declared with the operation's input schema. */
export { GET_RUN_OVERVIEW_SCOPE_DESCRIPTION } from '../workflows/operation-schema.js';
export const GET_RUN_INPUT_DESCRIPTION =
  "Read the input artifact of the workflow run this thread belongs to (the plan, brief or other artifact the run was started on), as it stood when the run started. Use it instead of looking the artifact up by path. Work in this order: call it with no parameters first — a short artifact comes back whole. When the response is truncated it also carries `outline` (headings with line ranges and sizes): read only the sections you need by passing their ranges in `range`, several windows in one call. Use `stat: true` for the outline alone, and `regex` (or `query`) to find where something is — every hit carries the `section` range to read next. On truncation, call again with the arguments `truncationHint` gives. The content is the version from the run's start, so its `hash` never changes during the run.";
export const GET_RUN_DIFF_DESCRIPTION =
  'Read the changes the workflow run made, without the run file itself. Pass `scope` with the instance path your prompt gives you (for example `waves[0]/units[2]`) to see only what that part of the run changed; omit it to see everything the run changed since its base commit. Pass `stat: true` first to get only the list of files with line counts. A diff over the response budget ends on a whole file with `truncated: true` and `nextPath`; call again with `fromPath` set to it to read the rest.';

/** The records' hints: the reads and `validate_result` are read-only and idempotent; `submit_result` is not idempotent. */
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;
const SUBMIT_HINTS = { idempotentHint: false } as const;

/** Every tool of the server, in the order of the `<tooling>` line (`szablon-tooling-workflow-tools`). */
export const WORKFLOW_TOOLS = ['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff'] as const;
export type WorkflowToolName = (typeof WORKFLOW_TOOLS)[number];

// ── refusals ──────────────────────────────────────────────────────────────────

/**
 * ASSUMPTION:workflow-tools-refusals — a pin whose `runPath` names no run
 * file is `WORKFLOW_RUN_NOT_FOUND` (the engine's code for an unknown run), and
 * a result outside a loop's instance (no loop holds the thread, e.g. after a
 * restart) `NOT_FOUND`.
 */
export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';
/** `get_run_input` of an artifact absent from the run's start commit (`baseSha`) — the record's refusal. */
export const INPUT_NOT_FOUND = 'INPUT_NOT_FOUND';

// ── the server ────────────────────────────────────────────────────────────────

/** The part of a description `get_my_step` reads: the inputs and the nodes (for the `as` of every `forEach`). */
export type WorkflowToolsDescription = Pick<WorkflowDescription, 'inputs' | 'nodes'> & Partial<Pick<WorkflowDescription, 'outputs'>>;

export interface WorkflowToolsContext {
  /** The sub-thread — the key of its pending result. */
  threadId: string;
  /** The thread's pin `{ runPath, node, path }`, from `chat_thread.workflow_step_pin`. */
  pin: WorkflowStepPin;
  projectId: string | null;
  /** Absolute project directory — the base of the registry's root directories. */
  projectDir: string;
  /** The project's root registry: the runs root is the one of the `workflow-runs` kind. */
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  /** Where the loop registered the thread and where `submit_result` hands the result; the process's store by default. */
  results?: PendingWorkflowResults;
  /**
   * The description the run executes, read from the run file (the marker of
   * `releaseSha` in the context of `workflowProject`, or a draft run's copy);
   * `null` when it cannot be read. Without the port only a draft run's copy is read.
   */
  describe?: (file: WorkflowRunFile) => Promise<WorkflowToolsDescription | null> | WorkflowToolsDescription | null;
  /** The absolute directory of another project of the workspace, for an input artifact outside the run's project. */
  projectDirOf?: (projectId: string) => string | null;
  /** `get_run_diff`'s response budget in characters (default: the discovery core's). */
  diffBudgetChars?: number;
  /** `get_run_overview`'s response budget in characters (default: the discovery core's). */
  overviewBudgetChars?: number;
}

function runsRootOf(ctx: WorkflowToolsContext): WorkflowRunsRoot {
  const root = workflowRunsRoot(ctx.projectDir, ctx.roots);
  if (!root) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, 'this project has no root of workflow runs');
  return root;
}

function readPinnedRun(ctx: WorkflowToolsContext): WorkflowRunFile {
  const id = workflowRunIdOfPath(ctx.pin.runPath);
  if (id === null) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the pin's runPath '${ctx.pin.runPath}' is not a workflow run file`);
  const file = readWorkflowRunFile(runsRootOf(ctx), id);
  if (!file) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the workflow run '${ctx.pin.runPath}' does not exist`);
  return file;
}

/** The sub-thread the loop registered for this pin; `undefined` when no loop's instance holds it. */
function registered(ctx: WorkflowToolsContext): { key: string; thread: WorkflowAgentThread } | undefined {
  return (ctx.results ?? PENDING_WORKFLOW_RESULTS).findByPin(ctx.pin, ctx.projectDir);
}

/** The description of the pinned run: the port's read, else a draft run's copy; `null` when neither gives one. */
async function descriptionOf(ctx: WorkflowToolsContext, file: WorkflowRunFile): Promise<WorkflowToolsDescription | null> {
  // The port that resolves the run's workflow description — not the entity engine's
  // `describe`, which a transport may not call (discovery-core L9 guard).
  const readDescription = ctx.describe;
  const described = readDescription ? await readDescription(file) : null;
  if (described) return described;
  const copy = file.draft ? (file.description as Partial<WorkflowToolsDescription> | undefined) : undefined;
  return copy && copy.nodes && typeof copy.nodes === 'object' ? { inputs: copy.inputs ?? {}, nodes: copy.nodes } : null;
}

/**
 * `get_my_step`'s answer for instance `at` of `file` (mcp-tool
 * `workflow-tools-get-my-step`): its path and node, the element of every
 * enclosing `forEach` under its `as` name (outermost first), `$index` and
 * `$isLast` of the nearest `forEach` (`null` outside one), `loop` —
 * `{ round }` of the nearest `loop`, `null` outside one — and `result`, the
 * instance's latest accepted result or `null`. Without a description the
 * elements are keyed by the id of their `forEach` node.
 */
/**
 * `get_my_step` read through the description (M66 `t7abl151`): for every
 * iteration on the instance's path, the container's entry gives what it shows
 * — the element under each body root field's name (`as`), and its
 * `stepFields` (`$index`, `$isLast` of a `forEach`, `loop` of a `loop`) read
 * at the step, the nearest iteration last; a field of no container on the
 * path is `null`.
 */
function describedStepView(
  file: WorkflowRunFile,
  at: string,
  nodeId: string,
  description: WorkflowToolsDescription,
  result: unknown,
): Record<string, unknown> {
  const byId = new Map<string, WorkflowDescriptionNode>();
  for (const d of describedNodes(description)) if (!byId.has(d.id)) byId.set(d.id, d.node);
  const pathCtx = { description, file, at };
  const resolve = (p: string): unknown => {
    const v = resolvePath(p, pathCtx);
    return v === undefined ? null : v;
  };
  const items: Record<string, unknown> = {};
  const step: Record<string, unknown> = {};
  for (const entry of WORKFLOW_NODE_TYPES.values()) for (const key of Object.keys(entry.container?.stepFields ?? {})) step[key] = null;
  for (const seg of parseInstancePath(at)) {
    if (seg.index === null) continue;
    const node = byId.get(seg.id);
    const container = nodeContainer(node);
    if (!node || !container) continue;
    for (const field of container.bodyRootFields) {
      const name = (node as unknown as Record<string, unknown>)[field];
      if (typeof name === 'string') items[name] = resolve(name);
    }
    for (const [key, view] of Object.entries(container.stepFields)) step[key] = view(resolve);
  }
  return { path: at, node: nodeId, items, ...step, result };
}

export function myStepView(
  file: WorkflowRunFile,
  pin: Pick<WorkflowStepPin, 'node' | 'path'>,
  description: WorkflowToolsDescription | null,
): Record<string, unknown> {
  const at = pin.path;
  const result = file.nodes[at]?.result;
  if (description) return describedStepView(file, at, pin.node, description, result ?? null);
  const items: Record<string, unknown> = {};
  let nearestForEach: { index: number; containerPath: string } | null = null;
  let nearestLoop: { index: number } | null = null;
  const prefix: string[] = [];
  for (const seg of parseInstancePath(at)) {
    if (seg.index === null) {
      prefix.push(seg.id);
      continue;
    }
    const containerPath = [...prefix, seg.id].join('/');
    const frozen = file.nodes[containerPath]?.items;
    // Without a description: a container with a frozen list is read as a `forEach`, one without it as a `loop`.
    if (Array.isArray(frozen)) {
      const element = frozen[seg.index];
      items[seg.id] = element === undefined ? null : element;
      nearestForEach = { index: seg.index, containerPath };
    } else {
      nearestLoop = { index: seg.index };
    }
    prefix.push(`${seg.id}[${seg.index}]`);
  }
  let $index: number | null = null;
  let $isLast: boolean | null = null;
  if (nearestForEach) {
    $index = nearestForEach.index;
    $isLast = nearestForEach.index === (file.nodes[nearestForEach.containerPath]?.items?.length ?? 0) - 1;
  }
  return {
    path: at,
    node: pin.node,
    items,
    $index,
    $isLast,
    loop: nearestLoop ? { round: nearestLoop.index } : null,
    result: result ?? null,
  };
}

/**
 * The state and, at a state other than `running` and without `scope`, the
 * report of the pinned run for `get_run_overview`: the state from the commit
 * repository of the loop holding the thread; without a loop holding it the
 * run cannot be `running`, and its report reads the project's repository.
 */
async function overviewStateOf(
  ctx: WorkflowToolsContext,
  file: WorkflowRunFile,
  scoped: boolean,
): Promise<{ state: WorkflowRunState; report?: WorkflowRunReportView }> {
  const reg = registered(ctx);
  const repoRoot = reg ? repoRootOfKey(reg.key) : ctx.projectDir;
  const state: WorkflowRunState = reg ? workflowRunState(file, repoRoot) : file.done ? 'done' : file.waiting ? 'waiting' : 'interrupted';
  if (state === 'running' || scoped) return { state };
  try {
    const report = await workflowRunReportOf((await descriptionOf(ctx, file)) ?? null, file, state, repoRoot);
    return {
      state,
      report: {
        outcome: report.outcome,
        summary: report.summary,
        commits: report.commits,
        decisions: report.decisions,
        conflicts: report.conflicts,
        ...(report.endReason ? { endReason: report.endReason } : {}),
      },
    };
  } catch (err) {
    return {
      state,
      report: {
        outcome: 'failed',
        summary: `The report of workflow run ${file.id} could not be composed (${err instanceof Error ? err.message : String(err)}).`,
        commits: [],
        decisions: [],
        conflicts: [],
      },
    };
  }
}

const execFileP = promisify(execFile);

/** Git in `cwd`, read only; `null` on a non-zero exit. */
async function gitRead(cwd: string, args: string[]): Promise<string | null> {
  const { GIT_INDEX_FILE: _inherited, ...env } = process.env;
  try {
    const { stdout } = await execFileP('git', args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch {
    return null;
  }
}

/** The nearest existing directory at or above `abs` (git runs there). */
function existingDir(abs: string): string | null {
  let cur = path.resolve(abs);
  for (;;) {
    try {
      if (fs.statSync(cur).isDirectory()) return cur;
    } catch {
      /* not there — go up */
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/** The absolute file of the run's input artifact: the root of its kind in its project, plus its path; `null` when unknown. */
function inputFileAbs(ctx: WorkflowToolsContext, input: WorkflowRunInput): string | null {
  if (ctx.projectId === null || input.projectId === ctx.projectId) {
    const root = ctx.roots.byKind(input.kind as never)[0];
    if (root) return path.join(rootDirAbs(ctx.projectDir, root), input.path);
  }
  const dir = input.projectId === ctx.projectId ? ctx.projectDir : (ctx.projectDirOf?.(input.projectId) ?? null);
  if (dir === null || !SYSTEM_ROOT_KINDS.includes(input.kind as SystemRootKind)) return null;
  return path.join(dir, systemRootDir(input.kind as SystemRootKind), input.path);
}

/** `get_run_input`'s answer: the contract's header with the kind's fields `kind`, `projectId`, `baseSha`, then one view and `truncated`. */
export type RunInputRead = ArtifactReadHeader & WorkflowRunInput & { baseSha: string } & Omit<ArtifactReadResult, 'header'>;

/**
 * The input's name in the contract's refusals and hints: the artifact kind of
 * an artifact root kind (`brief`, `plan`, …), else the neutral `input
 * artifact` (an input of a system root, e.g. `workflows`). It names the
 * artifact only; the operation the refusals cite is `get_run_input`.
 */
function contractNameOf(kind: string): ArtifactKind | 'input artifact' {
  return (ARTIFACT_KIND_OF_ROOT_KIND as Record<string, ArtifactKind | undefined>)[kind as ArtifactRootKind] ?? 'input artifact';
}

/** The contract's seven parameters, as given. */
function runInputReadArgs(args: Record<string, unknown>): ArtifactReadArgs {
  const read: ArtifactReadArgs = {};
  if (args.range !== undefined) read.range = args.range as ArtifactReadArgs['range'];
  if (typeof args.stat === 'boolean') read.stat = args.stat;
  if (typeof args.query === 'string') read.query = args.query;
  if (typeof args.regex === 'string') read.regex = args.regex;
  if (typeof args.limit === 'number') read.limit = args.limit;
  if (typeof args.offset === 'number') read.offset = args.offset;
  if (typeof args.hash === 'string') read.hash = args.hash;
  return read;
}

/**
 * `get_run_input`'s read (mcp-tool `workflow-tools-get-run-input`): the
 * input artifact's text, front matter included, as the commit `baseSha` of
 * the run holds it — also when the artifact lies in another project than the
 * run. An artifact absent at `baseSha` refuses `INPUT_NOT_FOUND`.
 *
 * 2.2.10 (M36 `0htz88vj`): the text is read under the artifact read contract
 * (`readArtifact`, channel `tool`) — range, views, budget, hint and the
 * refusals `INVALID_ARGUMENT` / `CONTENT_CHANGED` are the contract's; the tool
 * adds no code and no cut of its own. The header carries the kind's fields
 * `kind`, `projectId` and `baseSha`; `hash` is computed from the text at
 * `baseSha`, so it never changes during the run (M36 `7ssg1zgg`).
 */
export async function readRunInput(
  ctx: WorkflowToolsContext,
  file: WorkflowRunFile,
  args: Record<string, unknown> = {},
): Promise<RunInputRead> {
  const input = { kind: file.input.kind, projectId: file.input.projectId, path: file.input.path };
  const notFound = () =>
    new DomainError(INPUT_NOT_FOUND, `the input artifact '${input.path}' of project '${input.projectId}' is not in the run's start commit ${file.baseSha}`);
  const abs = inputFileAbs(ctx, input);
  if (abs === null || !file.baseSha) throw notFound();
  const cwd = existingDir(path.dirname(abs));
  if (cwd === null) throw notFound();
  const top = (await gitRead(cwd, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) throw notFound();
  let real: string;
  try {
    real = path.join(fs.realpathSync(cwd), path.relative(cwd, abs));
  } catch {
    real = abs;
  }
  const rel = path.relative(fs.realpathSync(top), real).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw notFound();
  const content = await gitRead(top, ['show', `${file.baseSha}:${rel}`]);
  if (content === null) throw notFound();
  const { header, ...view } = readArtifact(content, runInputReadArgs(args), {
    kind: contractNameOf(input.kind),
    path: input.path,
    operation: 'get_run_input',
    channel: 'tool',
  });
  return { ...header, kind: input.kind, projectId: input.projectId, baseSha: file.baseSha, ...view };
}

/** The commit repository of a registered sub-thread: the first part of its key (`workflowPinKey`). */
function repoRootOfKey(key: string): string {
  return key.split('\0')[0]!;
}

export function buildWorkflowToolsServer(ctx: WorkflowToolsContext): CapturedMcpServer {
  const results = ctx.results ?? PENDING_WORKFLOW_RESULTS;
  const ok = (data: unknown, operation: string) => toolSuccess(data, { operation, channel: 'internal', project: ctx.projectId });
  const guarded = (operation: string, run: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>) => {
      try {
        return ok(await run(args), operation);
      } catch (err) {
        return toolFailure(err);
      }
    };
  const noLoop = () =>
    new DomainError('NOT_FOUND', 'no workflow node instance waits for a result of this thread', 'the instance is over — end your turn');

  const all: Record<WorkflowToolName, ReturnType<typeof mcpTool>> = {
    /**
     * mcp-tool `workflow-tools-get-my-step` — the `internal` channel of the
     * catalog operation `get_my_step` (spec-operation `get-my-step`, class
     * `read`, M66 `vk0kul02`). It reads the run file from the working tree at
     * the pin's `runPath` and answers the pinned instance `path` with the
     * elements of the frozen `forEach` lists around it; it writes nothing.
     * No parameters: the pin is the address (rule `explicit-addressing`
     * excluded), and without a pin the tool is not mounted (M66 `8icfbtzp`).
     */
    get_my_step: mcpTool(
      'get_my_step',
      GET_MY_STEP_DESCRIPTION,
      {},
      guarded('get_my_step', async () => {
        const file = readPinnedRun(ctx);
        return myStepView(file, ctx.pin, await descriptionOf(ctx, file));
      }),
      READ_HINTS,
    ),
    validate_result: mcpTool(
      'validate_result',
      VALIDATE_RESULT_DESCRIPTION,
      VALIDATE_RESULT_INPUT_SCHEMA,
      guarded('validate_result', (args) => {
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        return { problems: validateWorkflowResultDraft(reg.key, args.result, results) };
      }),
      READ_HINTS,
    ),
    /**
     * mcp-tool `workflow-tools-submit-result` — the `internal` channel of the
     * catalog operation `submit_result` (spec-operation `submit-result`, class
     * `write`, cell `workflow-runs:write`, effect `file`, M66 `vk0kul02`). It
     * hands the valid result to the loop in the server's memory; the loop
     * writes it into the run file after the turn. A second valid result in the
     * same turn is refused with `RESULT_ALREADY_SUBMITTED` and the first stays;
     * a result against the schema is `{ accepted: false, problems }`. The pin
     * is the address (rule `explicit-addressing` excluded).
     */
    submit_result: mcpTool(
      'submit_result',
      SUBMIT_RESULT_DESCRIPTION,
      SUBMIT_RESULT_INPUT_SCHEMA,
      guarded('submit_result', (args) => {
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        const answer = submitWorkflowResult(ctx.threadId, reg.key, args.result, results);
        return answer.accepted ? { accepted: true } : { accepted: false, problems: answer.problems };
      }),
      SUBMIT_HINTS,
    ),
    get_run_input: mcpTool(
      'get_run_input',
      GET_RUN_INPUT_DESCRIPTION,
      GET_RUN_INPUT_INPUT_SCHEMA,
      guarded('get_run_input', async (args) => readRunInput(ctx, readPinnedRun(ctx), args)),
      READ_HINTS,
    ),
    get_run_overview: mcpTool(
      'get_run_overview',
      GET_RUN_OVERVIEW_DESCRIPTION,
      GET_RUN_OVERVIEW_INPUT_SCHEMA,
      guarded('get_run_overview', async (args) => {
        const file = readPinnedRun(ctx);
        const scope = typeof args.scope === 'string' || Array.isArray(args.scope) ? (args.scope as string | string[]) : undefined;
        // The refusals of `scope` come before the state and the report are read.
        overviewScope(file, scope);
        const { state, report } = await overviewStateOf(ctx, file, scope !== undefined);
        return runOverview(file, {
          ...(scope !== undefined ? { scope } : {}),
          stat: args.stat === true,
          channel: 'internal',
          state,
          ...(report !== undefined ? { report } : {}),
          ...(ctx.overviewBudgetChars !== undefined ? { budgetChars: ctx.overviewBudgetChars } : {}),
        });
      }),
      READ_HINTS,
    ),
    get_run_diff: mcpTool(
      'get_run_diff',
      GET_RUN_DIFF_DESCRIPTION,
      GET_RUN_DIFF_INPUT_SCHEMA,
      guarded('get_run_diff', async (args) => {
        const file = readPinnedRun(ctx);
        // The commit repository comes from the loop holding the thread.
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        const repoRoot = repoRootOfKey(reg.key);
        const scope = commitScopePaths(null, { projectDir: ctx.projectDir, roots: ctx.roots, repoRoot }, file.id);
        // The runs root's directory is left out wherever it lies (the run file is never in the diff).
        return runDiff({
          repoRoot,
          runsRoot: runsRootOf(ctx),
          file,
          include: scope.paths,
          ...(typeof args.scope === 'string' ? { scope: args.scope } : {}),
          // get-run-diff: the run's current instance is its `cursor` (the instance running, or where a stopped run stands).
          currentPath: file.cursor ?? ctx.pin.path,
          stat: args.stat === true,
          ...(typeof args.fromPath === 'string' ? { fromPath: args.fromPath } : {}),
          ...(ctx.diffBudgetChars !== undefined ? { budgetChars: ctx.diffBudgetChars } : {}),
        });
      }),
      READ_HINTS,
    ),
  };

  // M66 `8icfbtzp`: every node sub-thread gets the same six tools — the description does not narrow them.
  const tools = WORKFLOW_TOOLS.map((name) => all[name]);
  return createMcpServer({ name: WORKFLOW_TOOLS_SERVER, tools });
}

/**
 * M66 (`8icfbtzp`) — the owner's mount condition, held here alone: the server
 * is mounted only in a thread with `workflow_step_pin`. Absent flag = no pin.
 */
export function workflowToolsMountCondition(turn: { workflowStep?: boolean }): boolean {
  return turn.workflowStep === true;
}

/** What a project context hands the turn of a workflow sub-thread: a fresh server per query. */
export interface WorkflowToolsFactory {
  build(input: { threadId: string; pin: WorkflowStepPin }): CapturedMcpServer;
}
