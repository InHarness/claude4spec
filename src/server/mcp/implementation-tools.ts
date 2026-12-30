/**
 * `implementation-tools` — M65's in-process MCP server: the tools of a
 * `brief_implementation` sub-thread of the workflow `brief-implementation`
 * (M65 L3 `g6kq8zug`, `1zgve19j`, L15 `pj3hrslu`).
 *
 * 2.1.115 (M65 `u8q0d4zj` "Bez własnego przypięcia"): the module has no pin of
 * its own. A role runs as a sub-thread of a workflow run, pinned by the engine
 * (`chat_thread.workflow_step_pin`, M66 `666gobpq`) to
 * `{ runPath, node, path }` (2.1.129: the pin of a node instance); the tools know that pin, so none takes
 * a path or an id. The loop's own tools — reading the step, the overview, the
 * run diff, validating and submitting the result — are the engine's
 * (`workflow-tools`, M66 `8icfbtzp`); this server keeps only what the engine
 * has not.
 *
 * 2.1.122 (M65 `1zgve19j` "Cały zestaw `implementation-tools`"): the server
 * mounts its WHOLE set ({@link IMPLEMENTATION_TOOLS}) in every
 * `brief_implementation` thread, with no distinction between the nodes — the
 * code changes (`write_code_file`, `smart_replace`, `move_code_file`,
 * `delete_code_file`), the command tools (`list_commands`, `run_command`, over
 * the run's command set from the run file's `settings`; an interrupted turn
 * kills the running command's process tree — `implementations/run-commands.ts`;
 * 2.2.47: `get_command_output`, the thread's retained output of `run_command`
 * read through the M39 text-read core — `implementations/command-output.ts`),
 * `create_patch`, `mark_brief_implemented` and `get_dependencies`. Which node calls what is said only by the description's
 * prompts (a soft gate). The reading nodes (planner, verifier, reviewer,
 * auditor) run in `code_reader`, with no such server at all
 * (`implementations/workflow.ts`); the brief's flag is the node `finalize`'s.
 * The mount by the pin's role and
 * `get_brief` are gone: the input brief is read by the engine's
 * `workflow-tools · get_run_input`. `get_dependencies` takes its unit from
 * the segment `units[<i>]` of the pin's node instance path and finds a
 * committed unit's commit by `C4s-Step` = the unit's instance path or a path
 * inside it. 2.1.129: the unit is the element `<i>` of the frozen `items` of
 * the `…/units` `forEach` instance in the run file's `nodes`; the pin has no
 * `stepId` any more, so there is no fallback to it.
 * Removed at 2.1.115 (read from the release delta 2.1.114 → 2.1.115):
 * `get_my_unit`, `get_implementation_overview`, `get_unit_diff`,
 * `submit_result` (with its `NO_CHANGES` refusal and the nudges) and
 * `validate_plan`.
 *
 * 2.1.134 (M65 `g6kq8zug`, `pj3hrslu`): the module is in the FIRST posture of
 * L3 — the core of the four code write operations (`write_code_file`,
 * `smart_replace`, `move_code_file`, `delete_code_file`, class `write`, their
 * wire schemas shared with the catalog rows through
 * `implementations/code-write-schema.ts`). The value's profile gate admits the
 * classes `read`, `write` and `brief`: the code-write tools pass it with the
 * class `write` of their records, `create_patch` and `mark_brief_implemented`
 * with `brief`; 2.2.10 (M43 `p3th8bt4`, M44 `3f5ej79s`): the command tools
 * and `get_dependencies` pass it by their rows too (2.2.8: cells
 * `commands:read`, `commands:dispatch`, `sources:read`, per their
 * `spec-operation` records) — a host tool without a record has no cell and
 * the gate does not admit it. The run file is read from the working tree, from
 * the root of the `workflow-runs` kind resolved from the registry BY KIND;
 * nothing here writes it — the engine is its only writer.
 *
 * The builder's code changes run in the host process on the code root
 * ({@link CodeWriter}, M65 `qcaf58bk`–`y0vekwau`), past the `sources` root's
 * facade (the one exception to its `zapis = nie`, M62 `dntcorie`, 2.1.122: granted
 * to the thread type `brief_implementation`, not to a role). They never
 * touch `.claude4spec/`, commit nothing and leave the git index alone.
 */
import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import type { RootRegistry } from '../roots/registry.js';
import { type WorkflowNodeInstanceStatus, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import {
  readWorkflowRunFile,
  workflowRunIdOfPath,
  workflowRunsRoot,
  WorkflowRunFileError,
  WorkflowRunIdError,
} from '../workflows/run-file.js';
import { runCommits } from '../workflows/run-git.js';
import { specProjectWrite, SpecProjectReadError, type SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import { PATCH_KINDS } from '../../core/briefs/types.js';
import { CodeWriteError, CodeWriters, type CodeWriteRoot } from '../implementations/code-write.js';
import * as CODE_WRITE from '../implementations/code-write-schema.js';
import type { ByteRecordMount } from '../workspace/root-registry-runtime.js';
import { RunCommandError, runCommandSet, runGrantedCommand } from '../implementations/run-commands.js';
import type { RetainedOutputStore } from '../project-commands/output-store.js';
import type { ParamValues } from '../project-commands/substitution.js';
import { CommandOutputError, readCommandOutput, type GetCommandOutputArgs } from '../implementations/command-output.js';
import { GET_COMMAND_OUTPUT_DESCRIPTION, GET_COMMAND_OUTPUT_INPUT_SCHEMA } from '../implementations/command-output-schema.js';

export { GET_COMMAND_OUTPUT_DESCRIPTION } from '../implementations/command-output-schema.js';

export const IMPLEMENTATION_TOOLS_SERVER = 'implementation-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

export const GET_DEPENDENCIES_DESCRIPTION =
  'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.';

// 2.1.106 (M65 `qcaf58bk`) — the builder's code changes.
// 2.1.169 (M65 `ws0n3s0l`): every code write addresses its file by `(rootId, path)`.
export const WRITE_CODE_FILE_DESCRIPTION =
  "Create or overwrite one text file in one code root of this project, by root and path. The code roots and their directories are listed in `<project_roots>`. `path` is relative to that root; an absolute path inside the root's directory works too, and one outside it is refused. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file for the same root and path, or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.";
// 2.1.106 (M65 `eyds5h71`) — the builder's find-and-replace edit.
export const SMART_REPLACE_DESCRIPTION =
  "Change part of one text file in one code root of this project by literal find-and-replace edits, applied all or none. The code roots and their directories are listed in `<project_roots>`. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.";
export const MOVE_CODE_FILE_DESCRIPTION =
  "Move or rename one file, text or binary, within one code root of this project. The code roots and their directories are listed in `<project_roots>`; `from` and `to` are both in the root given by `rootId`, so a file cannot be moved to another code root — an absolute `to` outside the root's directory is refused. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files of the same root that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, and other code roots are not searched, so check imports near the moved file yourself. Nothing is committed.";
// 2.1.121 (M21 `mb8v7ra9`, mcp-tool `implementation-tools-mark-brief-implemented`).
// 2.1.169: a brief whose remainder went to a follow-up brief is marked too.
export const MARK_BRIEF_IMPLEMENTED_DESCRIPTION =
  'Mark the brief of this codebase as implemented; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place, or that the remainder went to a follow-up brief — a brief whose remainder went to a follow-up brief may be marked, and your step report names that follow-up brief.';
// 2.1.121 (M23 `m23mcp01`, mcp-tool `implementation-tools-create-patch`) — a deviation, filed to a declared spec project;
// 2.1.122: from any `brief_implementation` thread (which node files, its prompt says).
// 2.1.149 (M23 `uzh5na5j`): a patch says the release is wrong; unfinished or out-of-scope work is never a patch.
export const CREATE_PATCH_DESCRIPTION =
  'File a patch when the release of a declared spec project you implemented against is wrong: silent on something the code needs, assuming an API or behaviour that does not exist, contradicting the code or itself, ambiguous, or infeasible. Never file work you did not finish or that was out of your scope — that is not a patch. One patch per call; it lands in the spec project for its author to apply. Name the spec project and the release you read, describe what is wrong in one line, and put the details in the body.';
// 2.1.122 (M65 `1zgve19j`, mcp-tool `implementation-tools-list-commands`, M68) — the run's command set.
// 2.2.47 (M68 `3jem3087`): each command lists the parameters it accepts.
export const LIST_COMMANDS_DESCRIPTION =
  'List the project commands you may run, each with its id, kind (`check`, `setup` or `other`), the exact command line it runs, its time limit in seconds and the parameters it accepts. The `run` text is what the command does; a `{{name}}` word in it is where the value of parameter `name` goes. Each parameter says what value to give, whether it is required, its default, whether it takes a list and the pattern a value must match. Run one with `run_command`. Takes no arguments.';
// 2.1.122 (M65 `1zgve19j`, mcp-tool `implementation-tools-run-command`, M68) — one command of the set.
// 2.2.47 (M68 `3jem3087`, `0gigzc06`, `ek6cb95o`, `nr8w64oi`): values in `args`, the turn deadline, retained output.
export const RUN_COMMAND_DESCRIPTION =
  'Run one project command by its id in the project directory and get its exit code and output. A command may declare parameters (see `list_commands`): pass their values by name in `args`, and the command runs exactly as registered with each value inserted as one quoted shell word. A required parameter without a default must get a value; an undeclared parameter or a value its pattern rejects is refused before the command starts. The result carries `run`: the exact command line that ran, after values were inserted and before shell expansion. `output` is a short excerpt; when it was cut, read the rest with `get_command_output`, using the call `truncationHint` gives. Parameter values are echoed in the result and kept in the thread transcript: never pass a secret as a value; a secret reaches the command through the environment. The time limit is the command\'s `timeoutSeconds`, shortened to the time left in your turn minus a safety margin. A command still running at the limit is killed and returns `timedOut: true` with `exitCode: null` and `timeoutCause`: `command` means the command needs more time than its own limit; `deadline` means your turn is running out of time, so running it again in this turn will not help. When too little of your turn is left, the command does not start: the result has `timeoutCause: "deadline"`, `durationMs: 0` and empty output. Exit code 127 means the shell did not find the command\'s program, or the shell itself could not start.';
/** 2.2.47 (mcp-tool `implementation-tools-run-command`): the description of the `args` input, verbatim. */
export const RUN_COMMAND_ARGS_DESCRIPTION =
  "Values of the command's declared parameters, by parameter name: a string, or a list of strings for a parameter marked `multiple` (an empty list means no value). Omit a parameter to use its default or to leave an optional one out.";
/** 2.2.47: the `args` input of `run_command` — an object of string | string[], optional. */
export const RUN_COMMAND_ARGS_SCHEMA = z
  .record(z.string(), z.union([z.string(), z.array(z.string())]))
  .optional()
  .describe(RUN_COMMAND_ARGS_DESCRIPTION);
export const DELETE_CODE_FILE_DESCRIPTION =
  "Delete one file, text or binary, in one code root of this project. The code roots and their directories are listed in `<project_roots>`. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files of the same root that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed, and other code roots are not searched. Nothing is committed.";

/** The records' hints: the reads are read-only and idempotent. */
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;
/** The write records' hints: not read-only, destructive, closed world; `move_code_file` alone is not idempotent. */
const WRITE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
const MOVE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
/** `smart_replace`'s record: not read-only, destructive, not idempotent (a repeat misses its `find`), closed world. */
const EDIT_HINTS = MOVE_HINTS;

/**
 * Every tool of the server, in the order of the `<tooling>` line
 * (`szablon-tooling-implementation-tools`, 2.1.122: a constant list). Each
 * `brief_implementation` thread mounts all of them (M65 `1zgve19j`).
 */
export const IMPLEMENTATION_TOOLS = [
  'get_dependencies',
  'write_code_file',
  'smart_replace',
  'move_code_file',
  'delete_code_file',
  'list_commands',
  'run_command',
  'get_command_output',
  'create_patch',
  'mark_brief_implemented',
] as const;
export type ImplementationToolName = (typeof IMPLEMENTATION_TOOLS)[number];

// ── refusals ──────────────────────────────────────────────────────────────────

/**
 * 2.2.8 (spec-operation `get-dependencies`, brief §4.3) — the record names no
 * refusal code (`n/d`) and the catalog row declares none: the operation takes
 * no parameter, so no code is reachable by one (M43 `2pqs0xky`). What follows
 * are the tool's answers to a broken thread state, not operation codes: a pin
 * without a unit (e.g. `finalize`) is `PIN_MISSING` until the context-type
 * rows exclude the operation there by `except`; a pin naming a unit the run
 * file does not have is `PIN_INVALID`, and a pin naming no run file
 * `WORKFLOW_RUN_NOT_FOUND`.
 */
export const PIN_MISSING = 'PIN_MISSING';
export const PIN_INVALID = 'PIN_INVALID';
export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';

// ── what the server writes outside the code root ──────────────────────────────

/**
 * What the tools write outside the code root. 2.1.122: no brief read — the
 * input brief is read by the engine's `get_run_input` (M65 `1zgve19j`).
 */
export interface ImplementationSpecSources {
  /**
   * 2.1.121 (M23 `m23mcp01`) — `create_patch` in a spec project, through M64's
   * gate — 2.2.8: `patches:write` toward `specProject` first (`ACCESS_DENIED`),
   * then the readiness (`SPEC_PROJECT_UNAVAILABLE`), then the release
   * (`RELEASE_NOT_FOUND`); the patch lands in that project's `patches` root,
   * never in the code project.
   * Absent: the tool refuses with `SPEC_PROJECT_UNAVAILABLE`.
   */
  createPatch?(input: {
    specProject: string;
    release: string;
    desc: string;
    patchKind: string;
    body: string;
    createdBy: string;
  }): Promise<{ path: string }>;
}

/**
 * `createdBy` of a patch filed from a `brief_implementation` thread: the
 * identity of the calling channel — 2.1.122 (M23 `m23fmt01`,
 * `patch-frontmatter-contract`): the context agent of the workflow run's node,
 * named by the node of the thread's pin (any node may file, the set is mounted
 * whole), e.g. `brief-implementation-builder`.
 */
export function createPatchCreatedBy(node: string): string {
  return `brief-implementation-${node}`;
}

/**
 * 2.1.121 (M65 `g6kq8zug`): a deviation patch goes to a declared
 * specification project through M64's gate (`m65-requires-m23`,
 * `m65-requires-m64`). Without the M64 reads `create_patch` refuses with
 * `SPEC_PROJECT_UNAVAILABLE`. 2.1.122: the brief read is gone (`get_brief`
 * removed; the engine's `get_run_input` reads the input brief).
 */
export function implementationSources(deps: { specProjects?: SpecProjectReadsDeps }): ImplementationSpecSources {
  const specProjects = deps.specProjects;
  const sources: ImplementationSpecSources = {};
  if (specProjects) {
    sources.createPatch = ({ specProject, ...input }) => specProjectWrite(specProjects, specProject, (w) => w.createPatch(input));
  }
  return sources;
}

// ── the server ────────────────────────────────────────────────────────────────

export interface ImplementationToolsContext {
  /** The role sub-thread. */
  threadId: string;
  /** The sub-thread's step pin, from `chat_thread.workflow_step_pin`. */
  pin: WorkflowStepPin;
  /** The code root of the Codebase project — where git runs and the builder's code changes land. */
  codeRoot: string;
  /**
   * M65 `gxaj90pk`, `tu6rcgy4`: the byte record store of the `sources` root,
   * bound to the project context's registrar — the primitive the code writes
   * go through. Absent: a store over the code root without observation
   * ({@link CodeWriter}).
   */
  codeStore?: ByteRecordMount;
  /**
   * 2.1.169 (M65 `ws0n3s0l`, `gxaj90pk`): every registry root of kind
   * `sources`, in registry order, each with its absolute directory and byte
   * record store — the code writes resolve their `rootId` among them. Absent:
   * the single root `sources` over {@link codeRoot} and {@link codeStore}.
   */
  codeRoots?: readonly CodeWriteRoot[];
  /** Absolute project directory — the base of the registry's root directories. */
  projectDir: string;
  /** The project's root registry: the run file is read from the root of the `workflow-runs` kind. */
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  projectId: string | null;
  sources: ImplementationSpecSources;
  /**
   * 2.1.121 (M21 `mb8v7ra9`) — the briefs of this Codebase project, where
   * `mark_brief_implemented` sets the flag. Absent: the tool refuses with
   * `BRIEF_NOT_FOUND`.
   */
  briefs?: { updateFrontmatter(opts: { path: string; patch: { implemented?: boolean }; changedBy: 'agent' }): Promise<unknown> };
  /**
   * 2.1.122 (`ac-przerwanie-tury-roli-w-trakcie-komend`) — the abort of the
   * thread's turn, when the caller has one: aborting it kills the process tree
   * of a running `run_command`, like the abort of the call itself (the closed
   * transport of an interrupted turn).
   */
  signal?: AbortSignal;
  /**
   * 2.2.47 (M68 → M05, M05 `yeplbpzz`): the time the thread's turn has left,
   * in ms — `turnRemainingMs` over the active-turn registry; `null` when no
   * turn deadline is known. `run_command` passes `now + remaining` to the
   * executor as its deadline; absent or `null`: no deadline. Tests fake it.
   */
  turnRemainingMs?: () => number | null;
  /** 2.2.47: the retained output store of `run_command`; tests pass their own. Default the process's store. */
  commandOutputStore?: RetainedOutputStore;
}

/**
 * The abort of a `run_command` call: the call's own (MCP `extra.signal`) or the turn's, whichever
 * comes first. `dispose` takes the listeners off both signals once the command is over, so a long
 * turn with many calls does not pile them up on the turn's signal.
 */
function callSignal(extra: unknown, turn: AbortSignal | undefined): { signal: AbortSignal | undefined; dispose: () => void } {
  const own = (extra as { signal?: unknown } | undefined)?.signal;
  const signals = [own instanceof AbortSignal ? own : undefined, turn].filter((s): s is AbortSignal => s !== undefined);
  if (signals.length <= 1) return { signal: signals[0], dispose: () => {} };
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const dispose = () => {
    for (const s of signals) s.removeEventListener('abort', onAbort);
  };
  if (signals.some((s) => s.aborted)) controller.abort();
  else for (const s of signals) s.addEventListener('abort', onAbort, { once: true });
  return { signal: controller.signal, dispose };
}

function readPinnedRun(ctx: ImplementationToolsContext): WorkflowRunFile {
  const id = workflowRunIdOfPath(ctx.pin.runPath);
  if (id === null) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the step pin's runPath '${ctx.pin.runPath}' is not a workflow run file`);
  const root = workflowRunsRoot(ctx.projectDir, ctx.roots);
  if (!root) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, 'this project has no root of workflow runs');
  const file = readWorkflowRunFile(root, id);
  if (!file) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the workflow run '${ctx.pin.runPath}' does not exist`);
  return file;
}

// ── the unit of the pin's node instance (2.1.129, mcp-tool `implementation-tools-get-dependencies`) ──

/** The `forEach` over the units in the description `brief-implementation`. */
const UNITS_CONTAINER = 'units';
const INDEXED_SEGMENT_RE = /^([^/[\]]+)\[(\d+)\]$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A unit of the run: its instance path (the iteration `…/units[<i>]`, e.g. `waves[0]/units[2]`)
 * and its element of the frozen list `items` of the `…/units` `forEach` instance in `nodes`.
 */
interface UnitPlace {
  path: string;
  item: Record<string, unknown>;
}

/** The node id of an instance path — its last segment (`units` of `waves[0]/units`). */
const nodeIdOfPath = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

/**
 * Every unit the run has frozen so far: the elements of the `items` of each `…/units` `forEach`
 * instance in `nodes`, in execution order (a wave not entered yet has no instance, so no units).
 */
function unitPlaces(file: WorkflowRunFile): UnitPlace[] {
  const out: UnitPlace[] = [];
  for (const [p, state] of Object.entries(file.nodes)) {
    if (nodeIdOfPath(p) !== UNITS_CONTAINER || !Array.isArray(state.items)) continue;
    state.items.forEach((item, i) => {
      if (isRecord(item)) out.push({ path: `${p}[${i}]`, item });
    });
  }
  return out;
}

/**
 * The segments of the unit's instance path inside `instancePath`: everything up to and including
 * its segment `units[<i>]`; `null` when the path has no such segment (an instance outside a unit).
 */
export function unitInstanceSegments(instancePath: string): string[] | null {
  const segments = instancePath.split('/');
  const at = segments.findIndex((s) => INDEXED_SEGMENT_RE.exec(s)?.[1] === UNITS_CONTAINER);
  return at < 0 ? null : segments.slice(0, at + 1);
}

/**
 * The pinned unit: the segment `units[<i>]` of the pin's instance path resolved in the frozen
 * `items` of its `…/units` `forEach` instance in `nodes`. A path without that segment (`finalize`)
 * is `PIN_MISSING`; a segment the run file has no element for is `PIN_INVALID`.
 */
function pinnedUnit(ctx: ImplementationToolsContext, file: WorkflowRunFile): UnitPlace {
  const segments = unitInstanceSegments(ctx.pin.path);
  if (!segments) {
    throw new DomainError(PIN_MISSING, `this sub-thread is pinned without a unit (node ${ctx.pin.node})`, 'this node has no unit, so it has no dependencies to list');
  }
  const unitPath = segments.join('/');
  const m = INDEXED_SEGMENT_RE.exec(segments[segments.length - 1]!)!;
  const container = [...segments.slice(0, -1), m[1]!].join('/');
  const item = file.nodes[container]?.items?.[Number(m[2])];
  if (!isRecord(item)) throw new DomainError(PIN_INVALID, `the pinned unit '${unitPath}' is not in the workflow run`);
  return { path: unitPath, item };
}

/**
 * The status of a unit without a commit, from its instances in `nodes`: `running` while one of
 * them runs, `done` when all of them ended (a unit whose commit found no change), `pending` before
 * the first.
 */
function unitStatus(file: WorkflowRunFile, unitPath: string): WorkflowNodeInstanceStatus {
  const prefix = `${unitPath}/`;
  const states = Object.entries(file.nodes)
    .filter(([p]) => p.startsWith(prefix))
    .map(([, s]) => s.status);
  if (states.length === 0) return 'pending';
  return states.some((s) => s !== 'done') ? 'running' : 'done';
}

const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function buildImplementationToolsServer(ctx: ImplementationToolsContext): CapturedMcpServer {
  const ok = (data: unknown, operation: string) => toolSuccess(data, { operation, channel: 'internal', project: ctx.projectId });
  const guarded = (operation: string, run: (args: Record<string, unknown>, extra?: unknown) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>, extra?: unknown) => {
      try {
        return ok(await run(args, extra), operation);
      } catch (err) {
        if (err instanceof SpecProjectReadError) return toolError(err.code, err.message, err.hint, err.extra);
        if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunIdError) return toolError(err.code, err.message);
        if (err instanceof CodeWriteError) return toolError(err.code, err.message, err.hint, err.data);
        if (err instanceof RunCommandError) return toolError(err.code, err.message, err.hint, err.data);
        if (err instanceof CommandOutputError) return toolError(err.code, err.message, err.hint, err.data);
        return toolFailure(err);
      }
    };

  // 2.1.169 (M65 `ws0n3s0l`): one writer per code root; each call names its root by `rootId`.
  const writers = new CodeWriters(
    ctx.codeRoots ?? [{ rootId: 'sources', dir: ctx.codeRoot, ...(ctx.codeStore ? { store: ctx.codeStore } : {}) }],
  );
  const all: Record<ImplementationToolName, ReturnType<typeof mcpTool>> = {
    get_dependencies: mcpTool(
      'get_dependencies',
      GET_DEPENDENCIES_DESCRIPTION,
      {},
      guarded('get_dependencies', async () => {
        const file = readPinnedRun(ctx);
        // The unit is the segment `units[<i>]` of the pin's instance path, resolved in the frozen
        // `items` of its `…/units` instance; its fields and `dependsOn` are that element's.
        const place = pinnedUnit(ctx, file);
        const byId = new Map<string, UnitPlace>();
        for (const p of unitPlaces(file)) {
          const id = asString(p.item.id);
          if (id !== null && !byId.has(id)) byId.set(id, p);
        }
        const dependsOn = Array.isArray(place.item.dependsOn) ? place.item.dependsOn.filter((d): d is string => typeof d === 'string') : [];
        const deps = dependsOn.map((id) => byId.get(id)).filter((p): p is UnitPlace => p !== undefined);
        // Status `committed` and the SHA come from git history, not from the run file: a unit's
        // commit is found by the pair of trailers `C4s-Workflow-Run: <run id>` + `C4s-Step: <unit
        // instance path>` or the path of a node inside the unit (its `commit` node, e.g.
        // `waves[0]/units[1]/unitCommit`); unit ids repeat across runs. A unit without such a commit
        // has the status of its instances in `nodes`.
        const commits = deps.length > 0 ? await runCommits(ctx.codeRoot, file.id) : [];
        const commitOf = (p: UnitPlace): string | null => {
          // Newest first: the first commit of a unit is its latest one.
          const c = commits.find((c) => c.step !== null && (c.step === p.path || c.step.startsWith(`${p.path}/`)));
          return c?.sha ?? null;
        };
        const units = deps.map((p) => {
          const commit = commitOf(p);
          return {
            id: asString(p.item.id),
            title: asString(p.item.title),
            goal: asString(p.item.goal),
            status: commit !== null ? 'committed' : unitStatus(file, p.path),
            commit,
          };
        });
        return { units };
      }),
      READ_HINTS,
    ),
    write_code_file: mcpTool(
      'write_code_file',
      WRITE_CODE_FILE_DESCRIPTION,
      CODE_WRITE.WRITE_CODE_FILE_INPUT_SCHEMA,
      guarded('write_code_file', (args) =>
        writers.resolve(args.rootId).writeFile({ path: args.path, content: args.content, expectedHash: args.expectedHash }),
      ),
      WRITE_HINTS,
    ),
    smart_replace: mcpTool(
      'smart_replace',
      SMART_REPLACE_DESCRIPTION,
      CODE_WRITE.SMART_REPLACE_INPUT_SCHEMA,
      guarded('smart_replace', (args) =>
        writers.resolve(args.rootId).smartReplace({ path: args.path, textEdits: args.textEdits, match: args.match, expectedHash: args.expectedHash }),
      ),
      EDIT_HINTS,
    ),
    move_code_file: mcpTool(
      'move_code_file',
      MOVE_CODE_FILE_DESCRIPTION,
      CODE_WRITE.MOVE_CODE_FILE_INPUT_SCHEMA,
      guarded('move_code_file', (args) => writers.resolve(args.rootId).moveFile({ from: args.from, to: args.to })),
      MOVE_HINTS,
    ),
    delete_code_file: mcpTool(
      'delete_code_file',
      DELETE_CODE_FILE_DESCRIPTION,
      CODE_WRITE.DELETE_CODE_FILE_INPUT_SCHEMA,
      guarded('delete_code_file', (args) => writers.resolve(args.rootId).deleteFile({ path: args.path })),
      WRITE_HINTS,
    ),
    // 2.1.122 (mcp-tool `implementation-tools-list-commands`): the set granted by the mount — the
    // run's command set from the `settings` of its run file (M65 `1zgve19j`, M66 `vhzwphy5`); the
    // project's configuration file is not read.
    list_commands: mcpTool(
      'list_commands',
      LIST_COMMANDS_DESCRIPTION,
      {},
      // 2.2.47: every item carries `params` (`[]` for a command without params).
      guarded('list_commands', () => ({ commands: runCommandSet(readPinnedRun(ctx).settings) })),
      READ_HINTS,
    ),
    // 2.1.122 (mcp-tool `implementation-tools-run-command`): one command of the granted set by its
    // id, through the project command executor in the project directory; the abort of the call (an
    // interrupted turn) kills the command's process tree.
    run_command: mcpTool(
      'run_command',
      RUN_COMMAND_DESCRIPTION,
      {
        id: z.string().describe('Id of a command returned by `list_commands`.'),
        args: RUN_COMMAND_ARGS_SCHEMA,
      },
      guarded('run_command', async (args, extra) => {
        const commands = runCommandSet(readPinnedRun(ctx).settings);
        // 2.2.47 (M68 → M05): the turn deadline of the thread; none known → no deadline.
        const remaining = ctx.turnRemainingMs?.() ?? null;
        const deadline = remaining === null ? undefined : Date.now() + remaining;
        const values = isRecord(args.args) ? (args.args as ParamValues) : undefined;
        const { signal, dispose } = callSignal(extra, ctx.signal);
        try {
          return await runGrantedCommand(commands, typeof args.id === 'string' ? args.id : '', {
            cwd: ctx.projectDir,
            threadId: ctx.threadId,
            ...(values ? { args: values } : {}),
            ...(deadline !== undefined ? { deadline } : {}),
            ...(signal ? { signal } : {}),
            ...(ctx.commandOutputStore ? { store: ctx.commandOutputStore } : {}),
          });
        } finally {
          dispose();
        }
      }),
      { readOnlyHint: false },
    ),
    // 2.2.47 (mcp-tool `implementation-tools-get-command-output`, M68 `nr8w64oi`, coupling M68 → M39):
    // the retained output of a `run_command` of THIS thread, read through the windowed text-read
    // core; an id this thread does not keep — another thread's included — is COMMAND_OUTPUT_NOT_AVAILABLE.
    get_command_output: mcpTool(
      'get_command_output',
      GET_COMMAND_OUTPUT_DESCRIPTION,
      GET_COMMAND_OUTPUT_INPUT_SCHEMA,
      guarded('get_command_output', (args) =>
        readCommandOutput(
          ctx.threadId,
          { ...(args as Omit<GetCommandOutputArgs, 'executionId'>), executionId: typeof args.executionId === 'string' ? args.executionId : '' },
          ctx.commandOutputStore ? { store: ctx.commandOutputStore } : {},
        ),
      ),
      READ_HINTS,
    ),
    // 2.1.121 (mcp-tool `implementation-tools-create-patch`, M23 `m23mcp01`): files
    // a deviation as a patch in the named spec project, pinned to the named
    // release (`create_patch` of that project: `RELEASE_NOT_FOUND`,
    // `VALIDATION`, `PATCH_WRITE_FAILED`). 2.2.8 (M77 `n9aokqj2`): the call
    // evaluates `patches:write` toward `specProject` first (`ACCESS_DENIED`).
    // Answers `{ path }` only.
    create_patch: mcpTool(
      'create_patch',
      CREATE_PATCH_DESCRIPTION,
      {
        specProject: z.string().describe('id of the spec project; this code project needs patch access to it'),
        release: z.string().describe('Name of the release of that spec project you read while implementing.'),
        desc: z.string().describe('One-line description of the deviation; it also shapes the file name.'),
        patchKind: z
          .enum(PATCH_KINDS)
          .default('drift')
          .describe(
            'How the release is wrong: drift (the spec says X, the code does Y and Y should stay), missing (the spec is silent on a detail you had to decide), incorrect (the spec states something untrue about existing code), clarification (the spec is ambiguous; you chose one reading).',
          ),
        body: z.string().describe('Markdown body of the patch: what the spec says, what the code does and why.'),
      },
      guarded('create_patch', async (args) => {
        const specProject = typeof args.specProject === 'string' ? args.specProject : '';
        if (!ctx.sources.createPatch) {
          throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${specProject}' takes no patches from here`, undefined);
        }
        const { path } = await ctx.sources.createPatch({
          specProject,
          release: typeof args.release === 'string' ? args.release : '',
          desc: typeof args.desc === 'string' ? args.desc : '',
          patchKind: typeof args.patchKind === 'string' ? args.patchKind : 'drift',
          body: typeof args.body === 'string' ? args.body : '',
          createdBy: createPatchCreatedBy(ctx.pin.node),
        });
        return { path };
      }),
      { readOnlyHint: false, idempotentHint: false },
    ),
    // 2.1.121 (mcp-tool `implementation-tools-mark-brief-implemented`): sets
    // `implemented: true` in a brief of this Codebase project; a repeat is a
    // no-op (`BriefService.updateFrontmatter`). The answer echoes no brief.
    mark_brief_implemented: mcpTool(
      'mark_brief_implemented',
      MARK_BRIEF_IMPLEMENTED_DESCRIPTION,
      {
        path: z.string().describe("Path of the brief within this codebase's briefs root, as the run was started with."),
      },
      guarded('mark_brief_implemented', async (args) => {
        const briefPath = typeof args.path === 'string' ? args.path : '';
        if (!ctx.briefs) throw new DomainError('BRIEF_NOT_FOUND', `brief '${briefPath}' not found: this project has no briefs`);
        await ctx.briefs.updateFrontmatter({ path: briefPath, patch: { implemented: true }, changedBy: 'agent' });
        return { path: briefPath, implemented: true };
      }),
    ),
  };

  // 2.1.122 (M65 `1zgve19j`): the whole set in every `brief_implementation` thread, whatever its node.
  const tools = IMPLEMENTATION_TOOLS.map((name) => all[name]);
  return createMcpServer({ name: IMPLEMENTATION_TOOLS_SERVER, tools });
}

/** What a project context hands the turn of a role sub-thread: a fresh server per query, from its step pin. */
export interface ImplementationToolsFactory {
  /** `signal`: the abort of the thread's turn (`agent-turn.ts`) — it kills a running `run_command`'s process tree. */
  build(input: { threadId: string; pin: WorkflowStepPin; signal?: AbortSignal }): CapturedMcpServer;
}
