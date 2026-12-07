/**
 * `implementation-tools` — M65's in-process MCP server: the tools of a
 * `brief_implementation` sub-thread of the workflow `brief-implementation`
 * (M65 L3 `g6kq8zug`, `1zgve19j`, L15 `pj3hrslu`).
 *
 * 2.1.115 (M65 `u8q0d4zj` "Bez własnego przypięcia"): the module has no pin of
 * its own. A role runs as a sub-thread of a workflow run, pinned by the engine
 * (`chat_thread.workflow_step_pin`, M66 `666gobpq`) to
 * `{ runPath, role, stepId?, partId? }`; the tools know that pin, so none takes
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
 * kills the running command's process tree — `implementations/run-commands.ts`),
 * `create_patch`, `mark_brief_implemented` and `get_dependencies`. Which node calls what is said only by the description's
 * prompts (a soft gate). The reading nodes (planner, verifier, reviewer,
 * auditor) run in `code_reader`, with no such server at all
 * (`implementations/workflow.ts`); the brief's flag is the node `finalize`'s.
 * The mount by the pin's role and
 * `get_brief` are gone: the input brief is read by the engine's
 * `workflow-tools · get_run_input`. `get_dependencies` takes its unit from
 * the segment `units[<i>]` of the pin's node instance path and finds a
 * committed unit's commit by `C4s-Step` = the unit's instance path (the
 * engine's pin without a path: the pin's `stepId` and the unit id).
 * Removed at 2.1.115 (read from the release delta 2.1.114 → 2.1.115):
 * `get_my_unit`, `get_implementation_overview`, `get_unit_diff`,
 * `submit_result` (with its `NO_CHANGES` refusal and the nudges) and
 * `validate_plan`.
 *
 * The module is in the SECOND posture of L3: it owns no catalog operation.
 * 2.1.121 (M65 `g6kq8zug`, `pj3hrslu`): the value's profile gate admits the
 * classes `read` and `brief` — `create_patch` and `mark_brief_implemented`
 * have operation records; the
 * code-write tools pass the gate as tools without a record (M44 `3f5ej79s`). The run file is read from the working tree, from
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
import {
  STEP_BASE,
  STEP_CLOSE,
  STEP_PLAN,
  STEP_START,
  STEP_WAITING,
  STEP_WHOLE,
  isWorkflowGroup,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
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
import { CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { CodeWriteError, CodeWriter } from '../implementations/code-write.js';
import { RunCommandError, runCommandSet, runGrantedCommand } from '../implementations/run-commands.js';

export const IMPLEMENTATION_TOOLS_SERVER = 'implementation-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

export const GET_DEPENDENCIES_DESCRIPTION =
  'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.';

// 2.1.106 (M65 `qcaf58bk`) — the builder's code changes.
export const WRITE_CODE_FILE_DESCRIPTION =
  "Create or overwrite one text file of this project's code. `path` is relative to the code root; an absolute path inside the root works too. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.";
// 2.1.106 (M65 `eyds5h71`) — the builder's find-and-replace edit.
export const SMART_REPLACE_DESCRIPTION =
  "Change part of one text file of this project's code by literal find-and-replace edits, applied all or none. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.";
export const MOVE_CODE_FILE_DESCRIPTION =
  "Move or rename one file of this project's code, text or binary. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, so check imports near the moved file yourself. Nothing is committed.";
// 2.1.121 (M21 `mb8v7ra9`, mcp-tool `implementation-tools-mark-brief-implemented`).
export const MARK_BRIEF_IMPLEMENTED_DESCRIPTION =
  'Mark the brief of this codebase as implemented once the whole brief is realised; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place — a brief realised in part stays pending, and your step report says why.';
// 2.1.121 (M23 `m23mcp01`, mcp-tool `implementation-tools-create-patch`) — a deviation, filed to a declared spec project;
// 2.1.122: from any `brief_implementation` thread (which node files, its prompt says).
export const CREATE_PATCH_DESCRIPTION =
  'File a deviation you found while implementing against a release of a declared spec project: the code had to differ from what that release specifies, or the release is missing, wrong or unclear about something. One patch per call; it lands in the spec project for its author to apply. Name the spec project and the release you read, describe the deviation in one line, and put the details in the body.';
// 2.1.122 (M65 `1zgve19j`, mcp-tool `implementation-tools-list-commands`, M68) — the run's command set.
export const LIST_COMMANDS_DESCRIPTION =
  'List the project commands you may run, each with its id, kind (`check`, `setup` or `other`), the exact command line it runs and its time limit in seconds. The `run` text is what the command does. Run one with `run_command`. Takes no arguments.';
// 2.1.122 (M65 `1zgve19j`, mcp-tool `implementation-tools-run-command`, M68) — one command of the set.
export const RUN_COMMAND_DESCRIPTION =
  'Run one project command by its id, exactly as registered, in the project directory, and get its exit code and output. The command takes no extra arguments: a narrower run is a separate registered command. Output longer than the limit keeps its head and tail. A command still running at its time limit is killed and returns `timedOut: true`. Exit code 127 means the shell did not find the command\'s program.';
export const DELETE_CODE_FILE_DESCRIPTION =
  "Delete one file of this project's code, text or binary. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed. Nothing is committed.";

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
  'create_patch',
  'mark_brief_implemented',
] as const;
export type ImplementationToolName = (typeof IMPLEMENTATION_TOOLS)[number];

// ── refusals ──────────────────────────────────────────────────────────────────

/** The thread's pin names no unit (e.g. `finalize`) and the tool needs one. */
export const PIN_MISSING = 'PIN_MISSING';
/**
 * ASSUMPTION:implementation-tools-refusals — the record of `get_dependencies`
 * names no refusal; a step pin naming a step the run file does not have is
 * `PIN_INVALID`, and a pin naming no run file `WORKFLOW_RUN_NOT_FOUND` (the
 * engine's code for an unknown run).
 */
export const PIN_INVALID = 'PIN_INVALID';
export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';

// ── what the server writes outside the code root ──────────────────────────────

/**
 * What the tools write outside the code root. 2.1.122: no brief read — the
 * input brief is read by the engine's `get_run_input` (M65 `1zgve19j`).
 */
export interface ImplementationSpecSources {
  /**
   * 2.1.121 (M23 `m23mcp01`) — `create_patch` in a declared spec project, through
   * M64's gate (`SPEC_PROJECT_NOT_DECLARED`, `SPEC_PROJECT_UNAVAILABLE`); the
   * patch lands in that project's `patches` root, never in the code project.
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
  /** `run_command`'s fixed limit in seconds; tests pass a small one. Default `RUN_COMMAND_TOOL_LIMIT_SECONDS`. */
  commandToolLimitSeconds?: number;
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

// ── the unit of the pin's node instance (2.1.122, mcp-tool `implementation-tools-get-dependencies`) ──

/** The container of the units in the description `brief-implementation` and the one around it (its waves). */
const UNITS_CONTAINER = 'units';
const WAVES_CONTAINER = 'waves';
const INDEXED_SEGMENT_RE = /^([^/[\]]+)\[(\d+)\]$/;

/** A unit's place in the run: the unit, its wave index (`null` without the level `grupa`) and its index in the wave. */
interface UnitPlace {
  step: WorkflowStep;
  wave: number | null;
  index: number;
}

/** Every unit of the run file with its place, in plan order. */
function unitPlaces(file: WorkflowRunFile): UnitPlace[] {
  const out: UnitPlace[] = [];
  file.steps.forEach((node, w) => {
    if (isWorkflowGroup(node)) node.steps.forEach((step, i) => out.push({ step, wave: w, index: i }));
    else out.push({ step: node, wave: null, index: out.filter((p) => p.wave === null).length });
  });
  return out;
}

/**
 * The node instance path of the pin (M66 `666gobpq`, e.g. `waves[0]/units[2]/portions[1]/builder`),
 * when the pin carries one. The engine of this codebase pins `{ runPath, role, stepId?, partId? }`
 * without it; then the unit is the pin's `stepId`.
 */
function pinInstancePath(pin: WorkflowStepPin): string | null {
  const p = (pin as WorkflowStepPin & { path?: unknown }).path;
  return typeof p === 'string' && p.length > 0 ? p : null;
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
 * The instance path of the unit at `place`, shaped like `template` (the pinned unit's segments): the
 * same containers, with the unit's own wave and unit indices. Without a template the containers of
 * the description `brief-implementation`: `waves[<w>]/units[<i>]`.
 */
export function unitInstancePath(place: { wave: number | null; index: number }, template: readonly string[] | null): string {
  if (!template) return place.wave === null ? `${UNITS_CONTAINER}[${place.index}]` : `${WAVES_CONTAINER}[${place.wave}]/${UNITS_CONTAINER}[${place.index}]`;
  const out = [...template];
  const last = out.length - 1;
  out[last] = `${UNITS_CONTAINER}[${place.index}]`;
  if (place.wave !== null) {
    for (let i = last - 1; i >= 0; i--) {
      const m = INDEXED_SEGMENT_RE.exec(out[i]!);
      if (m) {
        out[i] = `${m[1]}[${place.wave}]`;
        break;
      }
    }
  }
  return out.join('/');
}

/** The pinned unit and the segments of its instance path (`null` when the pin carries no instance path). */
function pinnedUnit(ctx: ImplementationToolsContext, file: WorkflowRunFile): { place: UnitPlace; template: string[] | null } {
  const places = unitPlaces(file);
  const instancePath = pinInstancePath(ctx.pin);
  const noUnit = () =>
    new DomainError(PIN_MISSING, `this sub-thread is pinned without a unit (node ${ctx.pin.role})`, 'this node has no unit, so it has no dependencies to list');
  if (instancePath !== null) {
    // The unit is the segment `units[<i>]` of the instance path; the indexed segment before it is its wave.
    const template = unitInstanceSegments(instancePath);
    if (!template) throw noUnit();
    const index = Number(INDEXED_SEGMENT_RE.exec(template[template.length - 1]!)![2]);
    const waveSegment = [...template.slice(0, -1)].reverse().find((s) => INDEXED_SEGMENT_RE.test(s));
    const wave = waveSegment === undefined ? null : Number(INDEXED_SEGMENT_RE.exec(waveSegment)![2]);
    const place = places.find((p) => p.index === index && p.wave === wave);
    if (!place) throw new DomainError(PIN_INVALID, `the pinned unit '${template.join('/')}' is not in the workflow run`);
    return { place, template };
  }
  const stepId = ctx.pin.stepId;
  if (stepId === undefined) throw noUnit();
  const place = places.find((p) => p.step.id === stepId);
  if (!place) throw new DomainError(PIN_INVALID, `the pinned unit '${stepId}' is not in the workflow run`);
  return { place, template: null };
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
        return toolFailure(err);
      }
    };

  const writer = new CodeWriter({ codeRoot: ctx.codeRoot });
  const all: Record<ImplementationToolName, ReturnType<typeof mcpTool>> = {
    get_dependencies: mcpTool(
      'get_dependencies',
      GET_DEPENDENCIES_DESCRIPTION,
      {},
      guarded('get_dependencies', async () => {
        const file = readPinnedRun(ctx);
        // The unit is the segment `units[<i>]` of the pin's instance path; its fields and
        // `dependsOn` are the list frozen in the run file.
        const { place, template } = pinnedUnit(ctx, file);
        const byId = new Map(unitPlaces(file).map((p) => [p.step.id, p] as const));
        const dependsOn = Array.isArray(place.step.fields.dependsOn)
          ? place.step.fields.dependsOn.filter((d): d is string => typeof d === 'string')
          : [];
        const deps = dependsOn.map((id) => byId.get(id)).filter((p): p is UnitPlace => p !== undefined);
        // Status `committed` and the SHA come from git history, not from the run file: a unit's
        // commit is found by the pair of trailers `C4s-Workflow-Run: <run id>` + `C4s-Step: <unit
        // instance path>` (unit ids repeat across runs). A commit of the engine before instance
        // paths carries the unit id instead. A unit without such a commit keeps its run-file status.
        const shas = new Map<string, string>();
        if (deps.length > 0) {
          for (const c of await runCommits(ctx.codeRoot, file.id)) {
            if (c.step === null || c.step === STEP_START || c.step === STEP_BASE || c.step === STEP_PLAN || c.step === STEP_WAITING || c.step === STEP_WHOLE || c.step === STEP_CLOSE) continue;
            // Newest first: the first commit of a step is its step commit.
            if (!shas.has(c.step)) shas.set(c.step, c.sha);
          }
        }
        const commitOf = (p: UnitPlace): string | null =>
          shas.get(unitInstancePath(p, template)) ?? shas.get(p.step.id) ?? null;
        const units = deps.map((p) => {
          const commit = commitOf(p);
          return {
            id: p.step.id,
            title: p.step.title ?? null,
            goal: asString(p.step.fields.goal),
            status: commit !== null ? 'committed' : p.step.status,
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
      {
        path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
        content: z.string().describe('The full new text of the file.'),
        expectedHash: z
          .string()
          .optional()
          .describe(
            "The file's `hash` as you last read or wrote it. Required to overwrite an existing file; omit it only when creating a new one.",
          ),
      },
      guarded('write_code_file', (args) =>
        writer.writeFile({ path: args.path, content: args.content, expectedHash: args.expectedHash }),
      ),
      WRITE_HINTS,
    ),
    smart_replace: mcpTool(
      'smart_replace',
      SMART_REPLACE_DESCRIPTION,
      {
        path: z
          .string()
          .describe('File path relative to the code root, or an absolute path inside it. The file must exist.'),
        textEdits: z
          .array(
            z.object({
              find: z.string(),
              replaceWith: z.string(),
              expectedMatches: z.union([z.number().int().min(1), z.literal('all')]).optional(),
            }),
          )
          .describe(
            'Edits as `{ find, replaceWith, expectedMatches? }`. `find` is text copied from the file; `replaceWith` replaces every hit; `expectedMatches` is a number or "all" and defaults to 1. Edits must not overlap.',
          ),
        match: z
          .enum(['smart', 'literal'])
          .default('smart')
          .describe('"smart" tries exact, then trailing-whitespace, then indentation matching; "literal" allows exact matching only.'),
        expectedHash: z
          .string()
          .optional()
          .describe("The file's `hash` as you last read or wrote it. Optional: `find` already checks the content."),
      },
      guarded('smart_replace', (args) =>
        writer.smartReplace({ path: args.path, textEdits: args.textEdits, match: args.match, expectedHash: args.expectedHash }),
      ),
      EDIT_HINTS,
    ),
    move_code_file: mcpTool(
      'move_code_file',
      MOVE_CODE_FILE_DESCRIPTION,
      {
        from: z.string().describe('Current file path relative to the code root, or an absolute path inside it.'),
        to: z.string().describe('New file path relative to the code root, or an absolute path inside it.'),
      },
      guarded('move_code_file', (args) => writer.moveFile({ from: args.from, to: args.to })),
      MOVE_HINTS,
    ),
    delete_code_file: mcpTool(
      'delete_code_file',
      DELETE_CODE_FILE_DESCRIPTION,
      {
        path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
      },
      guarded('delete_code_file', (args) => writer.deleteFile({ path: args.path })),
      WRITE_HINTS,
    ),
    // 2.1.122 (mcp-tool `implementation-tools-list-commands`): the set granted by the mount — the
    // run's command set from the `settings` of its run file (M65 `1zgve19j`, M66 `vhzwphy5`); the
    // project's configuration file is not read.
    list_commands: mcpTool(
      'list_commands',
      LIST_COMMANDS_DESCRIPTION,
      {},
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
      },
      guarded('run_command', async (args, extra) => {
        const commands = runCommandSet(readPinnedRun(ctx).settings);
        const { signal, dispose } = callSignal(extra, ctx.signal);
        try {
          return await runGrantedCommand(commands, typeof args.id === 'string' ? args.id : '', {
            cwd: ctx.projectDir,
            ...(signal ? { signal } : {}),
            ...(ctx.commandToolLimitSeconds !== undefined ? { toolLimitSeconds: ctx.commandToolLimitSeconds } : {}),
          });
        } finally {
          dispose();
        }
      }),
      { readOnlyHint: false },
    ),
    // 2.1.121 (mcp-tool `implementation-tools-create-patch`, M23 `m23mcp01`): files
    // a deviation as a patch in the named declared spec project, pinned to the
    // named release (`create_patch` of that project: `RELEASE_NOT_FOUND`,
    // `VALIDATION`, `PATCH_WRITE_FAILED`). Answers `{ path }` only.
    create_patch: mcpTool(
      'create_patch',
      CREATE_PATCH_DESCRIPTION,
      {
        specProject: z.string().describe('The `id` of a spec project declared by this codebase.'),
        release: z.string().describe('Name of the release of that spec project you read while implementing.'),
        desc: z.string().describe('One-line description of the deviation; it also shapes the file name.'),
        patchKind: z
          .enum(PATCH_KINDS)
          .default('drift')
          .describe(
            'Kind of deviation: drift (code differs from the spec), missing (spec lacks it), incorrect (spec is wrong), clarification (spec is ambiguous).',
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
          createdBy: createPatchCreatedBy(ctx.pin.role),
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

/**
 * 2.1.103 (M65 `pj3hrslu`, completes `implementation-data`) — the owner's mount
 * condition: the server exists only with the capability `code-write`, like the
 * value whose row names it. Absent capability set (rigs) = mounted. The turn
 * builds it only on a workflow sub-thread of the `brief_implementation` value
 * (`agent-turn.ts`); a thread of any other value, `code_reader` included,
 * never has it — that is where the reading nodes run (see the header).
 */
export function implementationToolsMountCondition(turn: { capabilities?: ReadonlySet<string> }): boolean {
  return turn.capabilities === undefined || turn.capabilities.has(CODE_WRITE_CAPABILITY_NAME);
}

/** What a project context hands the turn of a role sub-thread: a fresh server per query, from its step pin. */
export interface ImplementationToolsFactory {
  /** `signal`: the abort of the thread's turn (`agent-turn.ts`) — it kills a running `run_command`'s process tree. */
  build(input: { threadId: string; pin: WorkflowStepPin; signal?: AbortSignal }): CapturedMcpServer;
}
