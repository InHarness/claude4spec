/**
 * 2.1.103 — M65 (Brief Implementation): the `implementation-tools` server
 * (M65 L3 `g6kq8zug`, `1zgve19j`): the mcp-tool records verbatim, the mount
 * per the step pin's role, and each tool's logic over a real git repository
 * holding a run file of the workflow `brief-implementation`.
 *
 * 2.1.115 (M65 `u8q0d4zj`): the server is cut down to what the engine has
 * not — `get_dependencies` (by the engine's trailers), `get_brief` and the
 * builder's code changes. `get_my_unit`, `get_implementation_overview`,
 * `get_unit_diff`, `submit_result` and `validate_plan` are removed (read from
 * the release delta 2.1.114 → 2.1.115); the ACs of the builder's run diff and
 * of its `NO_CHANGES` refusal are checked here against the engine's code the
 * role now gets them from.
 *
 * 2.1.122 (M65 `1zgve19j`): the server mounts its whole set in every
 * `brief_implementation` thread, whatever the node of the pin; `get_brief` is
 * gone (the engine's `get_run_input` reads the input brief).
 *
 * 2.1.129 (M65 `u8q0d4zj`): the pin is the node instance's `{ runPath, node, path }`;
 * `get_dependencies` reads the pinned unit from the frozen `items` of the
 * `…/units` `forEach` instance in the run file's `nodes`. The engine's
 * `submit_result` has no `NO_CHANGES` refusal any more (an empty `commit` node
 * waits with `no-changes`, M66), so its checks are gone from this file.
 *
 * 2.1.134 (M65 `g6kq8zug`, `pj3hrslu`): the code writes are catalog
 * operations of class `write` whose core is M65 — their rows render in
 * `internal` by this server and take the same input schema the tools take
 * (`implementations/code-write-schema.ts`). The value's profile gate admits
 * `read`, `write` and `brief`: the code writes pass it by their records,
 * `create_patch` and `mark_brief_implemented` by `brief`. 2.2.10 (M43
 * `p3th8bt4`, M44 `3f5ej79s`): the command tools and `get_dependencies` have
 * their rows too (`list_commands`, `get_dependencies` `read`, `run_command`
 * `write`) — a host tool without a record has no cell and is not admitted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildImplementationToolsServer,
  createPatchCreatedBy,
  IMPLEMENTATION_TOOLS,
  IMPLEMENTATION_TOOLS_SERVER,
  implementationSources,
  type ImplementationSpecSources,
} from './implementation-tools.js';
import { COMMAND_DEADLINE_RESERVE_MS } from '../project-commands/executor.js';
import { RetainedOutputStore } from '../project-commands/output-store.js';
import { RootRegistry } from '../roots/registry.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import { CATALOG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import * as CODE_WRITE from '../implementations/code-write-schema.js';
import { GET_COMMAND_OUTPUT_INPUT_SCHEMA } from '../implementations/command-output-schema.js';
import { FileWatchRuntime, type WatchSubscriber } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { registerCoreReactions, type CoreReactionContext } from '../workspace/core-reactions.js';
import { bindRegistryReactions, mountRegistryRoots, type ByteRecordMount } from '../workspace/root-registry-runtime.js';
import { RecordStore } from '../fs/record-store.js';
import { bytesAdapter } from '../fs/record-adapters.js';
import type { Root, WsEvent } from '../../shared/types.js';
import type { SpecProjectReadSource, SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import type { AccessConfig } from '../config.js';
import { DomainError } from '../services/tags.js';
import { createPatch as createPatchOperation } from '../services/patch-write.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { PATCH_TOOL_RECORDS } from '../../../tests/helpers/patch-tool-records.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeWriteError, CodeWriter, inNestedRoot, nestedRootRels } from '../implementations/code-write.js';
import { unitDiff } from '../implementations/unit-diff.js';
import { BRIEF_INPUT_KIND } from '../implementations/workflow.js';
import {
  newWorkflowRunFile,
  readWorkflowRunFile,
  serializeWorkflowRunFile,
  workflowRunAbsPath,
  workflowRunRelPath,
  writeWorkflowRunFile,
  type WorkflowRunsRoot,
} from '../workflows/run-file.js';
import {
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  WORKFLOW_RUNS_KIND,
  type WorkflowRunFile,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';

const READ_HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: true, openWorldHint: null };

/** mcp-tool `implementation-tools-*` the server keeps at 2.1.122, verbatim from the records (2.1.106 where the record changed). */
const RECORDS: Record<string, WriteToolRecord> = {
  'implementation-tools-get-dependencies': {
    server: 'implementation-tools',
    name: 'get_dependencies',
    // 2.1.106 — the record names the commit SHA of a committed unit.
    description:
      'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.',
    params: [],
    hints: READ_HINTS,
  },
  // 2.1.106 — the builder's code changes (M65 `qcaf58bk`), verbatim from the records;
  // 2.1.169 (M65 `ws0n3s0l`): every code write takes the required `rootId` of a code root.
  'implementation-tools-write-code-file': {
    server: 'implementation-tools',
    name: 'write_code_file',
    description:
      "Create or overwrite one text file in one code root of this project, by root and path. The code roots and their directories are listed in `<project_roots>`. `path` is relative to that root; an absolute path inside the root's directory works too, and one outside it is refused. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file for the same root and path, or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.",
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      { name: 'path', type: 'string', required: true, description: "File path relative to the code root, or an absolute path inside the root's directory." },
      { name: 'content', type: 'string', required: true, description: 'The full new text of the file.' },
      {
        name: 'expectedHash',
        type: 'string',
        required: false,
        description:
          "The file's `hash` as you last read or wrote it. Required to overwrite an existing file; omit it only when creating a new one.",
      },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  'implementation-tools-smart-replace': {
    server: 'implementation-tools',
    name: 'smart_replace',
    description:
      "Change part of one text file in one code root of this project by literal find-and-replace edits, applied all or none. The code roots and their directories are listed in `<project_roots>`. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.",
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      {
        name: 'path',
        type: 'string',
        required: true,
        description: "File path relative to the code root, or an absolute path inside the root's directory. The file must exist.",
      },
      {
        name: 'textEdits',
        type: 'object[]',
        required: true,
        description:
          'Edits as `{ find, replaceWith, expectedMatches? }`. `find` is text copied from the file; `replaceWith` replaces every hit; `expectedMatches` is a number or "all" and defaults to 1. Edits must not overlap.',
      },
      {
        name: 'match',
        type: 'enum(smart, literal)',
        required: false,
        description: '"smart" tries exact, then trailing-whitespace, then indentation matching; "literal" allows exact matching only.',
      },
      {
        name: 'expectedHash',
        type: 'string',
        required: false,
        description: "The file's `hash` as you last read or wrote it. Optional: `find` already checks the content.",
      },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  'implementation-tools-move-code-file': {
    server: 'implementation-tools',
    name: 'move_code_file',
    description:
      "Move or rename one file, text or binary, within one code root of this project. The code roots and their directories are listed in `<project_roots>`; `from` and `to` are both in the root given by `rootId`, so a file cannot be moved to another code root — an absolute `to` outside the root's directory is refused. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files of the same root that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, and other code roots are not searched, so check imports near the moved file yourself. Nothing is committed.",
    params: [
      {
        name: 'rootId',
        type: 'string',
        required: true,
        description: 'Identifier of the code root holding both paths, one of the ids in `<project_roots>`.',
      },
      {
        name: 'from',
        type: 'string',
        required: true,
        description: "Current file path relative to the code root, or an absolute path inside the root's directory.",
      },
      {
        name: 'to',
        type: 'string',
        required: true,
        description: "New file path relative to the same code root, or an absolute path inside the root's directory.",
      },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  'implementation-tools-delete-code-file': {
    server: 'implementation-tools',
    name: 'delete_code_file',
    description:
      "Delete one file, text or binary, in one code root of this project. The code roots and their directories are listed in `<project_roots>`. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files of the same root that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed, and other code roots are not searched. Nothing is committed.",
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      { name: 'path', type: 'string', required: true, description: "File path relative to the code root, or an absolute path inside the root's directory." },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  // 2.1.121 (M21 `mb8v7ra9`) — the rendering of `mark_brief_implemented`.
  'implementation-tools-mark-brief-implemented': {
    server: 'implementation-tools',
    name: 'mark_brief_implemented',
    description:
      'Mark the brief of this codebase as implemented; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place, or that the remainder went to a follow-up brief — a brief whose remainder went to a follow-up brief may be marked, and your step report names that follow-up brief.',
    params: [
      { name: 'path', type: 'string', required: true, description: "Path of the brief within this codebase's briefs root, as the run was started with." },
    ],
    hints: { readOnlyHint: null, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  // 2.1.121 (M23 `m23mcp01`) — the builder's deviation, filed to a declared spec project.
  'implementation-tools-create-patch': PATCH_TOOL_RECORDS['implementation-tools-create-patch']!,
  // 2.1.122 (M65 `1zgve19j`, M68) — the command tools over the run's command set.
  'implementation-tools-list-commands': {
    server: 'implementation-tools',
    name: 'list_commands',
    // 2.2.47 (M68 `3jem3087`): the parameters each command accepts.
    description:
      'List the project commands you may run, each with its id, kind (`check`, `setup` or `other`), the exact command line it runs, its time limit in seconds and the parameters it accepts. The `run` text is what the command does; a `{{name}}` word in it is where the value of parameter `name` goes. Each parameter says what value to give, whether it is required, its default, whether it takes a list and the pattern a value must match. Run one with `run_command`. Takes no arguments.',
    params: [],
    hints: READ_HINTS,
  },
  'implementation-tools-run-command': {
    server: 'implementation-tools',
    name: 'run_command',
    // 2.2.47 (M68 `3jem3087`, `0gigzc06`, `ek6cb95o`, `nr8w64oi`): `args`, the turn deadline, retained output.
    description:
      'Run one project command by its id in the project directory and get its exit code and output. A command may declare parameters (see `list_commands`): pass their values by name in `args`, and the command runs exactly as registered with each value inserted as one quoted shell word. A required parameter without a default must get a value; an undeclared parameter or a value its pattern rejects is refused before the command starts. The result carries `run`: the exact command line that ran, after values were inserted and before shell expansion. `output` is a short excerpt; when it was cut, read the rest with `get_command_output`, using the call `truncationHint` gives. Parameter values are echoed in the result and kept in the thread transcript: never pass a secret as a value; a secret reaches the command through the environment. The time limit is the command\'s `timeoutSeconds`, shortened to the time left in your turn minus a safety margin. A command still running at the limit is killed and returns `timedOut: true` with `exitCode: null` and `timeoutCause`: `command` means the command needs more time than its own limit; `deadline` means your turn is running out of time, so running it again in this turn will not help. When too little of your turn is left, the command does not start: the result has `timeoutCause: "deadline"`, `durationMs: 0` and empty output. Exit code 127 means the shell did not find the command\'s program, or the shell itself could not start.',
    params: [
      { name: 'id', type: 'string', required: true, description: 'Id of a command returned by `list_commands`.' },
      {
        name: 'args',
        type: 'object',
        required: false,
        description:
          "Values of the command's declared parameters, by parameter name: a string, or a list of strings for a parameter marked `multiple` (an empty list means no value). Omit a parameter to use its default or to leave an optional one out.",
      },
    ],
    hints: { readOnlyHint: false, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  // 2.2.47 (M68 `nr8w64oi`) — the read of run_command's retained output, through the M39 text-read core.
  'implementation-tools-get-command-output': {
    server: 'implementation-tools',
    name: 'get_command_output',
    description:
      'Read the full output of a command you ran with `run_command` in this thread. `run_command` returns only a short excerpt; when it was cut, its `truncationHint` gives the ready call to this tool. Pass the `executionId` from that result. Call it with `range` to read a window of lines, or with `regex` (or `query`) to find lines — every hit carries its line number, so you can read the window around it next. On truncation, call again with the arguments `truncationHint` gives. The output is kept for a limited number of recent runs and is gone after a server restart; an id from another thread is treated as unknown.',
    params: [
      { name: 'executionId', type: 'string', required: true, description: '`executionId` from a `run_command` result of this thread.' },
      {
        name: 'range',
        type: 'object | object[]',
        required: false,
        description:
          'Scope: one window { start, end, offset? } or a list of windows, 1-based and inclusive, counted in lines of the output. Overlapping windows are merged. Take `offset` only from `truncationHint`. A start past the end of the output is refused with its line count.',
      },
      {
        name: 'regex',
        type: 'string',
        required: false,
        description:
          'Regular expression matched per line, case-insensitively; returns hits instead of content. A pattern that can only match across lines is refused.',
      },
      { name: 'query', type: 'string', required: false, description: 'Case-insensitive phrase; returns hits instead of content.' },
      { name: 'limit', type: 'number', required: false, description: 'Page size of the hit list.' },
      { name: 'offset', type: 'number', required: false, description: 'Position in the hit list; take the next one from `truncationHint`.' },
    ],
    hints: READ_HINTS,
  },
};

// ── a code repository with an implementation file ────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A git repository with a committed `src/a.ts`, `src/gone.ts` and a `.gitignore`; returns the root and HEAD. */
function repo(): { root: string; head: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-tools-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, 'src', 'gone.ts'), 'export const gone = 1;\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return { root, head: git(root, 'rev-parse', 'HEAD').trim() };
}

/** The brief the run implements — the run file's `input`: 2.1.121, a brief of the run's own project. */
const BRIEF_INPUT = { kind: BRIEF_INPUT_KIND, projectId: 'code', path: 'v1-to-v2.md' };
/** The run's id: the brief's file name without `.md`. */
const RUN_ID = 'v1-to-v2';
/** The directory of the `workflow-runs` root, relative to the project directory. */
const RUNS_DIR = '.claude4spec/workflow-runs';

/** A unit of the plan as the planner gives it: `id`, `title`, `goal`, `dependsOn`, `read` and one portion. */
function unit(id: string, title: string, goal: string, dependsOn: string[]): Record<string, unknown> {
  return { id, title, goal, dependsOn, read: [], portions: [{ id: 'p1', scope: 'all' }] };
}

const U1 = unit('u1', 'Store', 'The store exists.', []);
const U2 = unit('u2', 'Tools', 'The tools read the store.', ['u1']);
const U3 = unit('u3', 'Later', 'Comes later.', ['u1', 'u2']);
const WAVES = [
  { id: 'w1', title: 'Data', units: [U1] },
  { id: 'w2', title: 'Tools', units: [U2, U3] },
];

/**
 * A run of `brief-implementation` as the graph walk leaves it: wave `waves[0]` ended (u1 =
 * `waves[0]/units[0]`, every instance done), wave `waves[1]` in progress (u2 = `waves[1]/units[0]`
 * running its builder; u3 = `waves[1]/units[1]`, depending on u1 and u2, not entered yet).
 */
function runFile(baseSha: string): WorkflowRunFile {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflowProject: 'workflows',
    source: { release: '1.0.0', releaseSha: baseSha },
    input: BRIEF_INPUT,
    createdBy: 'user',
    baseSha,
    settings: {},
  });
  file.nodes = {
    planner: { status: 'done', result: { status: 'finished', waves: WAVES } },
    waves: { status: 'running', items: WAVES },
    'waves[0]/units': { status: 'done', items: [U1] },
    'waves[0]/units[0]/portions': { status: 'done', items: [{ id: 'p1', scope: 'all' }] },
    'waves[0]/units[0]/portions[0]/builder': { status: 'done', result: { status: 'finished', deviations: [] }, attempt: 1 },
    'waves[0]/units[0]/unitCommit': { status: 'done' },
    'waves[1]/units': { status: 'running', items: [U2, U3] },
    'waves[1]/units[0]/portions': { status: 'running', items: [{ id: 'p1', scope: 'all' }] },
    'waves[1]/units[0]/portions[0]/builder': { status: 'running', attempt: 1 },
  };
  file.cursor = 'waves[1]/units[0]/portions[0]/builder';
  return file;
}

/** The sources of a test: no patch filing unless a test adds one (2.1.122: no brief read). */
function fakeSources(): ImplementationSpecSources {
  return {};
}

/** 2.1.129: the pin of a node instance — the node's id and the instance's path. */
const pinAt = (node: string, instancePath: string): TestPin => ({ node, path: instancePath });

/** The builder of u2's first portion (`waves[1]/units[0]`). */
const BUILDER_PIN = pinAt('builder', 'waves[1]/units[0]/portions[0]/builder');
/** The fixer of u2, first pass of its loop. */
const FIXER_PIN = pinAt('fixer', 'waves[1]/units[0]/fixes[0]/fixer');
/** `finalize` stands outside every unit. */
const FINALIZE_PIN = pinAt('finalize', 'finalize');

/**
 * 2.1.122 (M65 `1zgve19j`): the nodes of a `brief_implementation` thread —
 * `builder` and `fixer` on a unit, `finalize` without one. Each mounts the same set.
 */
const NODE_PINS: TestPin[] = [BUILDER_PIN, FIXER_PIN, FINALIZE_PIN];

/** A registry holding one root of the `workflow-runs` kind at `dir` (relative to the project directory). */
function rootsOf(dir: string): Pick<RootRegistry, 'byKind' | 'list'> {
  const root = { id: 'workflow-runs', name: 'Workflow runs', dir, kind: WORKFLOW_RUNS_KIND, builtin: true };
  return {
    byKind: (kind: string) => (kind === WORKFLOW_RUNS_KIND ? [root] : []),
    list: () => [root],
  } as unknown as Pick<RootRegistry, 'byKind' | 'list'>;
}

interface World {
  /** The code root, which is the project directory too. */
  root: string;
  head: string;
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  /** The `workflow-runs` root the tools read the run file from. */
  runs: WorkflowRunsRoot;
  file: WorkflowRunFile;
  sources: ReturnType<typeof fakeSources>;
}

function world(sources = fakeSources(), runsDir = RUNS_DIR): World {
  const { root, head } = repo();
  const runs: WorkflowRunsRoot = { rootId: 'workflow-runs', dir: path.resolve(root, runsDir) };
  const file = runFile(head);
  writeWorkflowRunFile(runs, file);
  return { root, head, roots: rootsOf(runsDir), runs, file, sources };
}

/** The step pin of a role sub-thread; `runPath` defaults to the world's run. */
type TestPin = Omit<WorkflowStepPin, 'runPath'> & { runPath?: string };

function pinOf(pin: TestPin): WorkflowStepPin {
  return { runPath: workflowRunRelPath(RUN_ID), ...pin };
}

async function connect(w: World, pin: TestPin, threadId = 't1') {
  const server = buildImplementationToolsServer({
    threadId,
    pin: pinOf(pin),
    codeRoot: w.root,
    projectDir: w.root,
    roots: w.roots,
    projectId: 'code',
    sources: w.sources,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

/** The code write tools: 2.1.169 (M65 `ws0n3s0l`) each takes a required `rootId`. */
const CODE_WRITE_TOOLS = new Set(['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']);
/** The `rootId` of the single code root a world without `codeRoots` is built with. */
const ROOT = 'sources';

/**
 * One tool call. A code write without a `rootId` key addresses the world's
 * single code root {@link ROOT}; a call that must go without `rootId` uses
 * {@link callRaw}.
 */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return callRaw(client, name, CODE_WRITE_TOOLS.has(name) && !('rootId' in args) ? { rootId: ROOT, ...args } : args);
}

async function callRaw(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
}

const declared = (server: { tools: readonly { name: string }[] }, name: string) =>
  server.tools.find((t) => t.name === name) as Parameters<typeof expectToolMatchesToolRecord>[0];

const fileText = (w: World) => fs.readFileSync(workflowRunAbsPath(w.runs, RUN_ID), 'utf8');

/** An engine-style commit of run `runId` with `C4s-Step: <stepId>` (its two trailers); returns its SHA. */
function commitStepOf(w: World, runId: string, stepId: string, file = `src/${runId}-${stepId.replace(/[^a-z0-9]+/gi, '-')}.ts`): string {
  fs.writeFileSync(path.join(w.root, file), `export const step = '${stepId}';\n`);
  git(w.root, 'add', '--', file);
  git(w.root, 'commit', '-q', '-m', `Step ${stepId}\n\n${TRAILER_WORKFLOW_RUN}: ${runId}\n${TRAILER_STEP}: ${stepId}`);
  return git(w.root, 'rev-parse', 'HEAD').trim();
}

// ── the server ────────────────────────────────────────────────────────────────

describe('implementation-tools — the whole set in every brief_implementation thread (M65 1zgve19j, 2.1.122)', () => {
  it('[section:1zgve19j] [ac:ac-katalog-narzedzi-watku-roli-builder-n] [ac:ac-podwatek-roli-planner-builder-verifie] every node mounts the same whole set on the server `implementation-tools`, in the `<tooling>` order; the names are the records\'', async () => {
    expect(IMPLEMENTATION_TOOLS_SERVER).toBe('implementation-tools');
    // The constant `<tooling>` line (`szablon-tooling-implementation-tools`), the command tools included.
    expect([...IMPLEMENTATION_TOOLS]).toEqual([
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
    ]);
    expect([...IMPLEMENTATION_TOOLS].sort()).toEqual(Object.values(RECORDS).map((r) => r.name).sort());
    const w = world();
    // The pin's node does not narrow the set — not even a node this workflow does not name.
    for (const pin of [...NODE_PINS, pinAt('executor', 'executor')]) {
      const { client, server } = await connect(w, pin);
      expect(server.tools.map((t) => t.name), pin.node).toEqual([...IMPLEMENTATION_TOOLS]);
      expect((await client.listTools()).tools.map((t) => t.name), pin.node).toEqual([...IMPLEMENTATION_TOOLS]);
    }
  });

  it('[entity:implementation-tools-get-brief] 2.1.122: `get_brief` is gone — the input brief is read by the engine\'s `get_run_input`, so no node of this server has it', async () => {
    expect(IMPLEMENTATION_TOOLS as readonly string[]).not.toContain('get_brief');
    const w = world();
    for (const pin of NODE_PINS) {
      const { client } = await connect(w, pin);
      expect((await client.listTools()).tools.map((t) => t.name), pin.node).not.toContain('get_brief');
    }
  });

  it('2.1.115: the loop\'s own tools are the engine\'s — get_my_unit, get_implementation_overview, get_unit_diff, submit_result and validate_plan are not on this server', async () => {
    const removed = ['get_my_unit', 'get_implementation_overview', 'get_unit_diff', 'submit_result', 'validate_plan'];
    for (const name of removed) expect(IMPLEMENTATION_TOOLS as readonly string[]).not.toContain(name);
    const w = world();
    for (const pin of NODE_PINS) {
      const { client } = await connect(w, pin);
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of removed) expect(names, `${pin.node}: ${name}`).not.toContain(name);
    }
  });

  it('[section:u8q0d4zj] the step pin names the run by `<id>.json` in the `workflow-runs` root: another path, or a run that does not exist, is WORKFLOW_RUN_NOT_FOUND; a unit the run does not have PIN_INVALID', async () => {
    const w = world();
    for (const runPath of ['src/a.ts', '.claude4spec/workflow-runs/v1-to-v2.json', 'nope.json']) {
      const { client } = await connect(w, { runPath, ...BUILDER_PIN });
      const r = await call(client, 'get_dependencies');
      expect(r.isError, runPath).toBe(true);
      expect(r.body.code, runPath).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
    const { client: stray } = await connect(w, pinAt('builder', 'waves[5]/units[0]/portions[0]/builder'));
    expect((await call(stray, 'get_dependencies')).body.code).toBe('PIN_INVALID');
  });

  it('[section:u8q0d4zj] the run file is read from the root the registry resolves by kind, wherever its directory lies — never from a literal path', async () => {
    const w = world(fakeSources(), 'records/runs');
    expect(fs.existsSync(path.join(w.root, '.claude4spec'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'records', 'runs', `${RUN_ID}.json`))).toBe(true);

    const { client } = await connect(w, FIXER_PIN);
    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body.units.map((u: { id: string }) => u.id)).toEqual(['u1']);

    // Nothing at another place answers the pin: the file lives only in the resolved root.
    fs.rmSync(path.join(w.root, 'records', 'runs', `${RUN_ID}.json`));
    fs.mkdirSync(path.join(w.root, RUNS_DIR), { recursive: true });
    fs.writeFileSync(path.join(w.root, RUNS_DIR, `${RUN_ID}.json`), serializeWorkflowRunFile(w.file));
    expect((await call(client, 'get_dependencies')).body.code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});

// ── the command tools (2.1.122, M65 `1zgve19j`, M68) ─────────────────────────────────────

/** Freezes `settings` into the world's run file, as the engine does at the start. */
function setRunSettings(w: World, settings: Record<string, unknown>): void {
  const file = readWorkflowRunFile(w.runs, RUN_ID)!;
  file.settings = settings;
  writeWorkflowRunFile(w.runs, file);
}

async function connectWith(
  w: World,
  pin: TestPin,
  extra: { signal?: AbortSignal; turnRemainingMs?: () => number | null; commandOutputStore?: RetainedOutputStore; threadId?: string } = {},
) {
  const server = buildImplementationToolsServer({
    threadId: 't1',
    pin: pinOf(pin),
    codeRoot: w.root,
    projectDir: w.root,
    roots: w.roots,
    projectId: 'code',
    sources: w.sources,
    ...extra,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (cond()) return true;
    await sleep(25);
  }
  return cond();
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A command that starts a background child, writes the shell's and the child's pids and waits. */
const TREE_RUN = 'sleep 30 & echo $! > child.pid; echo $$ > shell.pid; wait';

describe('implementation-tools — list_commands and run_command (2.1.122, M65 1zgve19j, M68)', () => {
  it('[entity:implementation-tools-list-commands] [entity:implementation-tools-run-command] the records\' names, descriptions, params and hints', async () => {
    const w = world();
    const { server } = await connect(w, BUILDER_PIN);
    expectToolMatchesToolRecord(declared(server, 'list_commands'), RECORDS['implementation-tools-list-commands']!);
    expectToolMatchesToolRecord(declared(server, 'run_command'), RECORDS['implementation-tools-run-command']!);
  });

  it('[entity:implementation-tools-list-commands] [section:1zgve19j] lists the run\'s command set from the run file\'s `settings`, in registry order; the checks key gives `check` commands; nothing frozen is an empty list', async () => {
    const w = world();
    const { client } = await connect(w, BUILDER_PIN);
    expect((await call(client, 'list_commands')).body).toEqual({ commands: [] });

    setRunSettings(w, {
      'implementation.checks': [
        { name: 'Type Check', run: './node_modules/.bin/tsc --noEmit', timeoutSeconds: 300 },
        { name: 'lint', run: 'npm run lint', timeoutSeconds: 120 },
      ],
    });
    expect((await call(client, 'list_commands')).body).toEqual({
      commands: [
        { id: 'type-check', kind: 'check', run: './node_modules/.bin/tsc --noEmit', timeoutSeconds: 300, params: [] },
        { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 120, params: [] },
      ],
    });

    const commands = [
      { id: 'install', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 },
      { id: 'typecheck', kind: 'check', run: 'tsc --noEmit', timeoutSeconds: 300 },
    ];
    setRunSettings(w, { commands, 'implementation.checks': [{ name: 'other', run: 'x', timeoutSeconds: 1 }] });
    // 2.2.47: a command without params lists `params: []`.
    expect((await call(client, 'list_commands')).body).toEqual({ commands: commands.map((c) => ({ ...c, params: [] })) });
  });

  it('[entity:implementation-tools-list-commands] 2.2.47 (M68 `3jem3087`): each item carries its `params` — name, description, required, default?, multiple?, pattern?', async () => {
    const w = world();
    const params = [
      { name: 'files', description: 'Test files to run, relative to the project directory.', required: true, multiple: true },
      { name: 'reporter', description: 'Reporter name.', required: false, default: 'dot', pattern: '[a-z]+' },
    ];
    setRunSettings(w, { commands: [{ id: 'test-files', kind: 'other', run: 'npx vitest run {{files}} --reporter {{reporter}}', timeoutSeconds: 300, params }] });
    const { client } = await connect(w, BUILDER_PIN);
    expect((await call(client, 'list_commands')).body).toEqual({
      commands: [{ id: 'test-files', kind: 'other', run: 'npx vitest run {{files}} --reporter {{reporter}}', timeoutSeconds: 300, params }],
    });
  });

  it('[entity:implementation-tools-run-command] runs a command of the set in the project directory and answers its exit code and output; `passed` iff exit 0; an id outside the set is refused', async () => {
    const w = world();
    setRunSettings(w, {
      commands: [
        { id: 'where', kind: 'other', run: 'pwd -P; echo on-stderr 1>&2', timeoutSeconds: 30 },
        { id: 'fail', kind: 'check', run: 'echo broken; exit 3', timeoutSeconds: 30 },
        { id: 'missing', kind: 'check', run: 'c4s-no-such-command-xyz', timeoutSeconds: 30 },
      ],
    });
    const { client } = await connect(w, FIXER_PIN);

    const ok = await call(client, 'run_command', { id: 'where' });
    expect(ok.isError).toBe(false);
    expect(ok.body).toMatchObject({
      id: 'where',
      run: 'pwd -P; echo on-stderr 1>&2',
      exitCode: 0,
      timedOut: false,
      timeoutCause: null,
      truncated: false,
      passed: true,
    });
    expect(ok.body.output).toContain(fs.realpathSync(w.root));
    expect(ok.body.output).toContain('on-stderr');
    expect(typeof ok.body.durationMs).toBe('number');

    const red = await call(client, 'run_command', { id: 'fail' });
    expect(red.body).toMatchObject({ id: 'fail', exitCode: 3, timedOut: false, passed: false });
    expect(red.body.output).toContain('broken');

    expect((await call(client, 'run_command', { id: 'missing' })).body).toMatchObject({ exitCode: 127, passed: false });

    const stray = await call(client, 'run_command', { id: 'rm-rf' });
    expect(stray.isError).toBe(true);
    expect(stray.body.code).toBe('COMMAND_NOT_AVAILABLE');
  });

  // 2.2.47: the retired `ac-komenda-z-narzedzia-agenta-dluzsza-ni` (the tool's fixed limit) is gone with the
  // limit; the tool's limit is the command's `timeoutSeconds` shortened only by the turn deadline (below).

  it('[ac:ac-wynik-run-command-niesie-executionid] [entity:implementation-tools-run-command] the result of run_command carries `executionId` — the tool always retains the output', async () => {
    const w = world();
    setRunSettings(w, { commands: [{ id: 'hello', kind: 'other', run: 'echo hello', timeoutSeconds: 30 }] });
    const { client } = await connect(w, BUILDER_PIN);
    const r = await call(client, 'run_command', { id: 'hello' });
    expect(r.isError).toBe(false);
    expect(typeof r.body.executionId).toBe('string');
    expect(r.body.executionId).not.toBe('');
    expect(Object.keys(r.body).sort()).toEqual(
      ['id', 'run', 'exitCode', 'timedOut', 'timeoutCause', 'output', 'truncated', 'lines', 'durationMs', 'passed', 'executionId'].sort(),
    );
  });

  it('[ac:ac-opis-run-command-mowi-ze-wartosci-par] [entity:implementation-tools-run-command] the description of run_command says parameter values are echoed and never to pass a secret as a value', async () => {
    const w = world();
    const { server } = await connect(w, BUILDER_PIN);
    const description = declared(server, 'run_command').description;
    expect(description).toContain('Parameter values are echoed in the result and kept in the thread transcript');
    expect(description).toContain('never pass a secret as a value');
    expect(description).not.toContain('takes no extra arguments');
  });

  it.skipIf(process.platform === 'win32')(
    '[entity:implementation-tools-run-command] 2.2.47 (M68 `3jem3087`): `args` values are inserted as quoted words and `run` shows the line that ran; an undeclared param is refused with INVALID_ARGUMENT before start',
    async () => {
      const w = world();
      setRunSettings(w, {
        commands: [
          {
            id: 'say',
            kind: 'other',
            run: 'echo {{word}} > said.txt',
            timeoutSeconds: 30,
            params: [{ name: 'word', description: 'What to say.', required: true }],
          },
        ],
      });
      const { client } = await connect(w, BUILDER_PIN);
      const r = await call(client, 'run_command', { id: 'say', args: { word: 'hi there' } });
      expect(r.body).toMatchObject({ id: 'say', run: "echo 'hi there' > said.txt", exitCode: 0, passed: true });
      expect(fs.readFileSync(path.join(w.root, 'said.txt'), 'utf8')).toBe('hi there\n');

      fs.rmSync(path.join(w.root, 'said.txt'));
      const refused = await call(client, 'run_command', { id: 'say', args: { word: 'x', other: 'y' } });
      expect(refused.isError).toBe(true);
      expect(refused.body.code).toBe('INVALID_ARGUMENT');
      expect(fs.existsSync(path.join(w.root, 'said.txt'))).toBe(false);
    },
    15_000,
  );

  it(
    '[ac:ac-wywolanie-komendy-gdy-do-terminu-wola] [ac:ac-wynik-run-command-ktorego-komenda-nie] [ac:ac-wynik-komendy-ktora-nie-wystartowala] [ac:ac-wynik-komendy-ktora-nie-wystartowala-2] with no more than the reserve left in the turn the command does not start: `exitCode: null`, `lines: 0`, `timeoutCause: "deadline"`, and the result still carries `executionId`',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'mark', kind: 'other', run: 'touch ran.marker', timeoutSeconds: 30 }] });
      const { client } = await connectWith(w, BUILDER_PIN, { turnRemainingMs: () => COMMAND_DEADLINE_RESERVE_MS });
      const r = await call(client, 'run_command', { id: 'mark' });
      expect(r.isError).toBe(false);
      expect(r.body).toMatchObject({
        id: 'mark',
        exitCode: null,
        timedOut: true,
        timeoutCause: 'deadline',
        output: '',
        truncated: false,
        lines: 0,
        durationMs: 0,
        passed: false,
      });
      expect(typeof r.body.executionId).toBe('string');
      expect(r.body.executionId).not.toBe('');
      expect(fs.existsSync(path.join(w.root, 'ran.marker'))).toBe(false);
    },
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-komenda-z-narzedzia-agenta-biegnie-do] with more than `timeoutSeconds` plus the reserve left in the turn the command runs to its own `timeoutSeconds`: `timeoutCause: "command"`',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'hang', kind: 'other', run: TREE_RUN, timeoutSeconds: 1 }] });
      const { client } = await connectWith(w, BUILDER_PIN, { turnRemainingMs: () => 60 * 60_000 });
      const r = await call(client, 'run_command', { id: 'hang' });
      expect(r.body).toMatchObject({ id: 'hang', exitCode: null, timedOut: true, timeoutCause: 'command', passed: false });
      expect(r.body.durationMs).toBeGreaterThanOrEqual(900);
      const child = Number(fs.readFileSync(path.join(w.root, 'child.pid'), 'utf8'));
      expect(await waitFor(() => !alive(child))).toBe(true);
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-komenda-z-narzedzia-agenta-ktorej-tim] a command whose `timeoutSeconds` reaches past the turn deadline minus the reserve is killed at latest the reserve before the turn deadline: `timeoutCause: "deadline"`',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'hang', kind: 'other', run: TREE_RUN, timeoutSeconds: 300 }] });
      // The turn deadline: the reserve plus one second from the call.
      const before = Date.now();
      const deadline = before + COMMAND_DEADLINE_RESERVE_MS + 1_000;
      const { client } = await connectWith(w, BUILDER_PIN, { turnRemainingMs: () => Math.max(0, deadline - Date.now()) });
      const r = await call(client, 'run_command', { id: 'hang' });
      const after = Date.now();
      expect(r.body).toMatchObject({ id: 'hang', exitCode: null, timedOut: true, timeoutCause: 'deadline', passed: false });
      // Killed by `deadline − reserve` (one second after the call), not after the command's 300 s; a small slack
      // for the kill and the transport.
      expect(after).toBeLessThanOrEqual(deadline - COMMAND_DEADLINE_RESERVE_MS + 4_000);
      const child = Number(fs.readFileSync(path.join(w.root, 'child.pid'), 'utf8'));
      expect(await waitFor(() => !alive(child))).toBe(true);
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-przerwanie-tury-roli-w-trakcie-komend] an interrupted turn (its abort) while the command runs kills the command\'s whole process tree',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'tree', kind: 'other', run: TREE_RUN, timeoutSeconds: 300 }] });
      const turn = new AbortController();
      const { client } = await connectWith(w, BUILDER_PIN, { signal: turn.signal });
      const pending = call(client, 'run_command', { id: 'tree' });
      const childFile = path.join(w.root, 'child.pid');
      const shellFile = path.join(w.root, 'shell.pid');
      expect(await waitFor(() => fs.existsSync(shellFile) && fs.readFileSync(shellFile, 'utf8').trim() !== '')).toBe(true);
      const child = Number(fs.readFileSync(childFile, 'utf8'));
      const shell = Number(fs.readFileSync(shellFile, 'utf8'));
      expect(alive(child)).toBe(true);

      turn.abort();
      const r = await pending;
      expect(r.body).toMatchObject({ id: 'tree', exitCode: null, timedOut: false, passed: false });
      expect(await waitFor(() => !alive(child) && !alive(shell))).toBe(true);
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-przerwanie-tury-roli-w-trakcie-komend] a closed connection of the turn aborts the call in flight, and the command\'s process tree dies with it',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'tree', kind: 'other', run: TREE_RUN, timeoutSeconds: 300 }] });
      const { client } = await connect(w, FIXER_PIN);
      const pending = call(client, 'run_command', { id: 'tree' }).catch(() => null);
      const childFile = path.join(w.root, 'child.pid');
      const shellFile = path.join(w.root, 'shell.pid');
      expect(await waitFor(() => fs.existsSync(shellFile) && fs.readFileSync(shellFile, 'utf8').trim() !== '')).toBe(true);
      const child = Number(fs.readFileSync(childFile, 'utf8'));
      expect(alive(child)).toBe(true);

      await client.close();
      await pending;
      expect(await waitFor(() => !alive(child))).toBe(true);
    },
    15_000,
  );
});

describe('implementation-tools — get_command_output and the truncationHint of run_command (2.2.47, M68 nr8w64oi, M68 → M39)', () => {
  const stores: RetainedOutputStore[] = [];
  afterEach(() => {
    for (const s of stores.splice(0)) s.clear();
  });
  const newStore = (): RetainedOutputStore => {
    const s = new RetainedOutputStore();
    stores.push(s);
    return s;
  };
  /** A command printing `line 1` … `line <n>`, one per line. */
  const linesRun = (n: number) => `i=1; while [ $i -le ${n} ]; do echo "line $i"; i=$((i+1)); done`;

  it('[entity:implementation-tools-get-command-output] the record\'s name, description, params and hints (readOnlyHint, idempotentHint); mounted next to list_commands and run_command', async () => {
    const w = world();
    const { server } = await connect(w, BUILDER_PIN);
    expectToolMatchesToolRecord(declared(server, 'get_command_output'), RECORDS['implementation-tools-get-command-output']!);
    const names = server.tools.map((t) => t.name);
    expect(names.indexOf('get_command_output')).toBe(names.indexOf('run_command') + 1);
  });

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-uciety-wynik-run-command-niesie-trunc] [entity:implementation-tools-run-command] a cut run_command result carries a truncationHint with the ready get_command_output call; its arguments, passed to get_command_output, return the rest of the output',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'many', kind: 'other', run: linesRun(200), timeoutSeconds: 30 }, { id: 'few', kind: 'other', run: 'echo one', timeoutSeconds: 30 }] });
      const store = newStore();
      const { client } = await connectWith(w, BUILDER_PIN, { commandOutputStore: store });

      const short = await call(client, 'run_command', { id: 'few' });
      expect(short.body.truncated).toBe(false);
      expect(short.body).not.toHaveProperty('truncationHint');

      const r = await call(client, 'run_command', { id: 'many' });
      expect(r.body).toMatchObject({ id: 'many', truncated: true, lines: 200, passed: true });
      expect(r.body.output).not.toContain('line 100\n');
      const hint = r.body.truncationHint as string;
      expect(hint).toContain('get_command_output');
      const m = /executionId: ("[^"]+"), range: \{ start: (\d+), end: (\d+) \}/.exec(hint);
      expect(m, hint).not.toBeNull();
      const args = { executionId: JSON.parse(m![1]!) as string, range: { start: Number(m![2]), end: Number(m![3]) } };
      expect(args.executionId).toBe(r.body.executionId);

      const rest = await call(client, 'get_command_output', args);
      expect(rest.isError).toBe(false);
      expect(rest.body).toMatchObject({ executionId: r.body.executionId, id: 'many', truncated: false });
      expect(rest.body.lines).toBeGreaterThanOrEqual(200);
      const content = (rest.body.windows as Array<{ content: string }>).map((x) => x.content).join('\n');
      expect(content.split('\n').filter((l) => l.startsWith('line '))).toEqual(Array.from({ length: 200 }, (_, i) => `line ${i + 1}`));
      expect(rest.body).not.toHaveProperty('hash');
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-get-command-output-z-regex-zwraca-tra] [entity:implementation-tools-get-command-output] `regex` returns hits with their line numbers; a range past the end is INVALID_ARGUMENT with the line count',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'mixed', kind: 'check', run: 'echo ok a; echo ok b; echo FAIL one; echo ok c; echo fail two', timeoutSeconds: 30 }] });
      const store = newStore();
      const { client } = await connectWith(w, BUILDER_PIN, { commandOutputStore: store });
      const r = await call(client, 'run_command', { id: 'mixed' });

      const hits = await call(client, 'get_command_output', { executionId: r.body.executionId, regex: '^fail' });
      expect(hits.isError).toBe(false);
      expect(hits.body).toMatchObject({ executionId: r.body.executionId, id: 'mixed', truncated: false });
      expect(hits.body.hits).toEqual([
        { line: 3, fragment: 'FAIL one' },
        { line: 5, fragment: 'fail two' },
      ]);
      expect(hits.body).not.toHaveProperty('windows');

      const window = await call(client, 'get_command_output', { executionId: r.body.executionId, range: { start: 2, end: 3 } });
      expect(window.body.windows).toEqual([{ range: { start: 2, end: 3 }, content: 'ok b\nFAIL one' }]);

      const past = await call(client, 'get_command_output', { executionId: r.body.executionId, range: { start: 99, end: 100 } });
      expect(past.isError).toBe(true);
      expect(past.body.code).toBe('INVALID_ARGUMENT');
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-get-command-output-z-executionid-inne] [entity:implementation-tools-get-command-output] another thread\'s executionId is refused with COMMAND_OUTPUT_NOT_AVAILABLE, exactly like an unknown id, without revealing the output',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'secretive', kind: 'other', run: 'echo very-private-output', timeoutSeconds: 30 }] });
      const store = newStore();
      const mine = await connectWith(w, BUILDER_PIN, { commandOutputStore: store, threadId: 't1' });
      const r = await call(mine.client, 'run_command', { id: 'secretive' });
      expect((await call(mine.client, 'get_command_output', { executionId: r.body.executionId })).body.windows[0].content).toContain('very-private-output');

      const other = await connectWith(w, BUILDER_PIN, { commandOutputStore: store, threadId: 't2' });
      const foreign = await call(other.client, 'get_command_output', { executionId: r.body.executionId });
      expect(foreign.isError).toBe(true);
      expect(foreign.body.code).toBe('COMMAND_OUTPUT_NOT_AVAILABLE');
      expect(JSON.stringify(foreign.body)).not.toContain('very-private-output');

      const unknownId = 'cx_000000000000000000000000';
      const unknown = await call(other.client, 'get_command_output', { executionId: unknownId });
      expect(unknown.body.code).toBe('COMMAND_OUTPUT_NOT_AVAILABLE');
      // The same refusal, the id aside: nothing tells the foreign id from one that never existed.
      expect(JSON.stringify(unknown.body).split(unknownId).join('<id>')).toBe(JSON.stringify(foreign.body).split(r.body.executionId).join('<id>'));
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    '[ac:ac-get-command-output-z-executionid-sprz] [entity:implementation-tools-get-command-output] an executionId from before a server restart is refused with COMMAND_OUTPUT_NOT_AVAILABLE',
    async () => {
      const w = world();
      setRunSettings(w, { commands: [{ id: 'hello', kind: 'other', run: 'echo hello', timeoutSeconds: 30 }] });
      const store = newStore();
      const before = await connectWith(w, BUILDER_PIN, { commandOutputStore: store });
      const r = await call(before.client, 'run_command', { id: 'hello' });
      expect((await call(before.client, 'get_command_output', { executionId: r.body.executionId })).isError).toBe(false);

      // The restart: the process's outputs are removed at its end, and the new process starts with an empty store.
      store.clear();
      const after = await connectWith(w, BUILDER_PIN, { commandOutputStore: newStore() });
      const gone = await call(after.client, 'get_command_output', { executionId: r.body.executionId });
      expect(gone.isError).toBe(true);
      expect(gone.body.code).toBe('COMMAND_OUTPUT_NOT_AVAILABLE');
      // The cleared store itself no longer knows the id either.
      const cleared = await call(before.client, 'get_command_output', { executionId: r.body.executionId });
      expect(cleared.body.code).toBe('COMMAND_OUTPUT_NOT_AVAILABLE');
    },
    15_000,
  );
});

describe('implementation-tools — mark_brief_implemented (2.1.121, M21 `mb8v7ra9`)', () => {
  it('[entity:implementation-tools-mark-brief-implemented] [ac:ac-podwatek-roli-auditor-przebiegu-brief] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-podwatek-roli-planner-builder-verifie] the record\'s name, description and `path` param; sets `implemented: true` in this project\'s briefs and answers without echoing the brief; mounted in every brief_implementation thread (2.1.122); no briefs → BRIEF_NOT_FOUND', async () => {
    const w = world();
    const calls: unknown[] = [];
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf(FINALIZE_PIN),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: w.sources,
      briefs: {
        updateFrontmatter: async (opts) => {
          calls.push(opts);
          return {};
        },
      },
    });
    expectToolMatchesToolRecord(declared(server, 'mark_brief_implemented'), RECORDS['implementation-tools-mark-brief-implemented']!);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const r = await call(client, 'mark_brief_implemented', { path: 'v1-to-v2.md' });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ path: 'v1-to-v2.md', implemented: true });
    expect(calls).toEqual([{ path: 'v1-to-v2.md', patch: { implemented: true }, changedBy: 'agent' }]);

    // 2.1.122: the node's catalog is the whole set — which node calls it, its prompt says.
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...IMPLEMENTATION_TOOLS]);

    // Without the project's briefs the tool refuses.
    const { client: bare } = await connect(w, FINALIZE_PIN);
    const refused = await call(bare, 'mark_brief_implemented', { path: 'v1-to-v2.md' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('BRIEF_NOT_FOUND');

    // Mounted in every brief_implementation thread, whatever the node.
    for (const pin of NODE_PINS) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name), pin.node).toContain('mark_brief_implemented');
    }
  });
});

describe('implementation-tools — create_patch (2.1.121, M23 `m23mcp01`)', () => {
  it('[entity:implementation-tools-create-patch] [ac:ac-podwatek-roli-builder-przebiegu-brief-3] [ac:ac-podwatek-roli-planner-verifier-review] [ac:ac-odchylenie-zgloszone-przez-buildera-s] the record\'s name, description, params and hints; the builder files the deviation in the NAMED declared spec project, pinned to the named release, as the run role; answers `{ path }` only', async () => {
    const w = world();
    const filed: unknown[] = [];
    const sources: ImplementationSpecSources = {
      ...w.sources,
      createPatch: async (input) => {
        filed.push(input);
        return { path: '2-1-120-x-20261206t120000z-ab12.md' };
      },
    };
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf(BUILDER_PIN),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources,
    });
    expectToolMatchesToolRecord(declared(server, 'create_patch'), RECORDS['implementation-tools-create-patch']!);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const r = await call(client, 'create_patch', { specProject: 'app-spec', release: '2.1.120', desc: 'x', body: 'details' });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ path: '2-1-120-x-20261206t120000z-ab12.md' });
    expect(filed).toEqual([
      { specProject: 'app-spec', release: '2.1.120', desc: 'x', patchKind: 'drift', body: 'details', createdBy: 'brief-implementation-builder' },
    ]);
    // Nothing lands in the code project.
    expect(git(w.root, 'status', '--porcelain', '--', 'src')).toBe('');

    // 2.1.122: mounted in every brief_implementation thread, whatever the node.
    for (const pin of NODE_PINS) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name), pin.node).toContain('create_patch');
    }
  });

  it('2.1.122 (M23 `m23mcp01`, `m23fmt01`): any node of a brief_implementation thread files a patch; `createdBy` is the context agent of that node of the run, and the filing carries no other identity', async () => {
    for (const pin of NODE_PINS) {
      const filed: Array<Record<string, unknown>> = [];
      const w = world({
        createPatch: async (input) => {
          filed.push(input);
          return { path: 'p.md' };
        },
      });
      const { client } = await connect(w, pin);
      const r = await call(client, 'create_patch', { specProject: 'app-spec', release: '2.1.122', desc: 'x', patchKind: 'missing', body: 'b' });
      expect(r.isError, pin.node).toBe(false);
      expect(filed, pin.node).toEqual([
        { specProject: 'app-spec', release: '2.1.122', desc: 'x', patchKind: 'missing', body: 'b', createdBy: createPatchCreatedBy(pin.node) },
      ]);
      // 2.1.129: the identity is the node of the pin.
      expect(createPatchCreatedBy(pin.node)).toBe(`brief-implementation-${pin.node}`);
    }
  });

  it('[ac:ac-patch-utworzony-narzedziem-create-pat] [section:m23mcp01] [section:3wkpfj2n] the production source writes through M64\'s gate: patches:write toward specProject first (ACCESS_DENIED), then the readiness, then the release', async () => {
    const w = world();
    let access: AccessConfig = {};
    const filed: unknown[] = [];
    const gated: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readAccess: () => access,
      workspaceProjects: () => [{ id: 'app-spec' }],
      states: () => new Map([['app-spec', 'needs-activation' as const]]),
      readyName: () => null,
      readyReleaseCount: () => 1,
      capabilitiesOfCopy: () => new Set(['pages']) as never,
      withReleasedSource: async <T,>(_id: string, run: (s: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) => ({
        state: 'ready' as const,
        value: await run(
          {
            release: {} as never,
            writes: {
              createPatch: async (input) => {
                filed.push(input);
                if (input.release !== '2.1.120') throw new DomainError('RELEASE_NOT_FOUND', `release '${input.release}' not found`);
                return { path: 'p.md' };
              },
            },
          },
          new AbortController().signal,
        ),
      }),
    };
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf(BUILDER_PIN),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: implementationSources({ specProjects: gated }),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const args = { specProject: 'app-spec', release: '2.1.120', desc: 'x', body: 'b' };
    // No entry: ACCESS_DENIED before the readiness (the project is not even ready).
    const refused = await call(client, 'create_patch', args);
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('ACCESS_DENIED');
    expect(refused.body.details).toMatchObject({ level: 2, cell: 'patches:write', target: 'app-spec' });
    expect(refused.body.hint).toContain('#spec-projects');
    // releases:read alone does not write a patch.
    access = { 'app-spec': { allow: ['releases:read'] } };
    expect((await call(client, 'create_patch', args)).body.code).toBe('ACCESS_DENIED');
    // patches:write: then the readiness.
    access = { 'app-spec': { allow: ['releases:read', 'patches:write'] } };
    const unavailable = await call(client, 'create_patch', args);
    expect([unavailable.body.code, unavailable.body.status]).toEqual(['SPEC_PROJECT_UNAVAILABLE', 'needs-activation']);
    expect(filed).toEqual([]);
  });

  it('[section:m23mcp01] create_patch with patches:write toward a ready spec project files the patch; an unknown release is RELEASE_NOT_FOUND', async () => {
    const w = world();
    const filed: unknown[] = [];
    const ready: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readAccess: () => ({ 'app-spec': { allow: ['patches:write'] } }),
      workspaceProjects: () => [{ id: 'app-spec' }],
      states: () => new Map([['app-spec', 'ready' as const]]),
      readyName: () => 'App spec',
      readyReleaseCount: () => 1,
      capabilitiesOfCopy: () => new Set(['pages']) as never,
      withReleasedSource: async <T,>(_id: string, run: (s: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) => ({
        state: 'ready' as const,
        value: await run(
          {
            release: {} as never,
            writes: {
              createPatch: async (input) => {
                if (input.release !== '2.1.120') throw new DomainError('RELEASE_NOT_FOUND', `release '${input.release}' not found`);
                filed.push(input);
                return { path: 'p.md' };
              },
            },
          },
          new AbortController().signal,
        ),
      }),
    };
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf(BUILDER_PIN),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: implementationSources({ specProjects: ready }),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const ok = await call(client, 'create_patch', { specProject: 'app-spec', release: '2.1.120', desc: 'x', body: 'b' });
    expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
    expect(ok.body).toEqual({ path: 'p.md' });
    const missing = await call(client, 'create_patch', { specProject: 'app-spec', release: '9.9.9', desc: 'x', body: 'b' });
    expect(missing.body.code).toBe('RELEASE_NOT_FOUND');
    expect(filed).toHaveLength(1);
  });

  it('[ac:ac-create-patch-w-kanale-internal-zapisu] P-C1: create_patch on the internal channel, over the spec project\'s real writer (services/patch-write as the project context wires it), leaves a new patch with state: pending and applied: false', async () => {
    const w = world();
    const patchesDirAbs = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-patches-'));
    try {
      const patchWriteDeps = { patchesDirAbs, releaseExists: (name: string) => name === '2.2.47' };
      const ready: SpecProjectReadsDeps = {
        currentProjectId: 'code',
        readAccess: () => ({ 'app-spec': { allow: ['patches:write'] } }),
        workspaceProjects: () => [{ id: 'app-spec' }],
        states: () => new Map([['app-spec', 'ready' as const]]),
        readyName: () => 'App spec',
        readyReleaseCount: () => 1,
        capabilitiesOfCopy: () => new Set(['pages']) as never,
        withReleasedSource: async <T,>(_id: string, run: (s: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) => ({
          state: 'ready' as const,
          value: await run(
            {
              release: {} as never,
              // As `project-context.ts` wires it for a project with the subject `patches`.
              writes: { createPatch: (input) => createPatchOperation(patchWriteDeps, input, input.createdBy) },
            },
            new AbortController().signal,
          ),
        }),
      };
      const server = buildImplementationToolsServer({
        threadId: 't1',
        pin: pinOf(BUILDER_PIN),
        codeRoot: w.root,
        projectDir: w.root,
        roots: w.roots,
        projectId: 'code',
        sources: implementationSources({ specProjects: ready }),
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      await server.server.connect(st);
      await client.connect(ct);
      const ok = await call(client, 'create_patch', { specProject: 'app-spec', release: '2.2.47', desc: 'internal drift', body: 'b' });
      expect(ok.isError, JSON.stringify(ok.body)).toBe(false);
      const written = fs.readFileSync(path.join(patchesDirAbs, ok.body.path as string), 'utf8');
      expect(written).toMatch(/^state: pending$/m);
      expect(written).toMatch(/^applied: false$/m);
      expect(written).toMatch(/^release: 2\.2\.47$/m);
      expect(written).toMatch(/^created_by: brief-implementation-builder$/m);
    } finally {
      fs.rmSync(patchesDirAbs, { recursive: true, force: true });
    }
  });
});

describe('implementation-tools — the reads (mcp-tool records)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('[entity:implementation-tools-get-dependencies] get_dependencies: the record\'s name, description, no params, readOnly + idempotent hints — `units[]` of the `dependsOn` of the unit the thread\'s pin names, with id, title, goal, status and `commit` (the SHA of a committed unit, found by the engine\'s trailers; null otherwise); a pin without a unit (`finalize`) PIN_MISSING', async () => {
    // u3 is waves[1]/units[1].
    const { client, server } = await connect(w, pinAt('fixer', 'waves[1]/units[1]/fixes[0]/fixer'));
    expectToolMatchesToolRecord(declared(server, 'get_dependencies'), RECORDS['implementation-tools-get-dependencies']!);
    const u1Commit = commitStepOf(w, RUN_ID, 'waves[0]/units[0]/unitCommit');

    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      units: [
        { id: 'u1', title: 'Store', goal: 'The store exists.', status: 'committed', commit: u1Commit },
        { id: 'u2', title: 'Tools', goal: 'The tools read the store.', status: 'running', commit: null },
      ],
    });

    const { client: first } = await connect(w, pinAt('builder', 'waves[0]/units[0]/portions[0]/builder'));
    expect((await call(first, 'get_dependencies')).body).toEqual({ units: [] });

    const { client: noUnit } = await connect(w, FINALIZE_PIN);
    const refused = await call(noUnit, 'get_dependencies');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('PIN_MISSING');
  });

  it('[entity:implementation-tools-get-dependencies] [section:u8q0d4zj] 2.1.129: the unit is the segment `units[<i>]` of the pin\'s path, resolved in the frozen `items` of its `…/units` instance in `nodes` (not in the planner\'s result); a committed unit\'s commit is found by `C4s-Workflow-Run` + `C4s-Step` = the unit\'s instance path or a node path inside it — a commit with the bare unit id or of another run does not count', async () => {
    // The frozen list wins over the planner's result: u3 depends only on u1 there.
    const file = readWorkflowRunFile(w.runs, RUN_ID)!;
    file.nodes['waves[1]/units']!.items = [U2, { ...U3, dependsOn: ['u1'] }];
    writeWorkflowRunFile(w.runs, file);

    const { client } = await connect(w, pinAt('builder', 'waves[1]/units[1]/portions[0]/builder'));
    commitStepOf(w, 'other-run', 'waves[0]/units[0]/unitCommit', 'src/other-run.ts');
    const u1Commit = commitStepOf(w, RUN_ID, 'waves[0]/units[0]/unitCommit', 'src/u1-instance.ts');
    // Later commits of the same run with the bare unit id, or with a path that only starts like the unit's, do not win.
    commitStepOf(w, RUN_ID, 'u1', 'src/u1-legacy.ts');
    commitStepOf(w, RUN_ID, 'waves[0]/units[0]x', 'src/u1-lookalike.ts');

    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ units: [{ id: 'u1', title: 'Store', goal: 'The store exists.', status: 'committed', commit: u1Commit }] });

    // The fixer's instance path stands inside the unit as well.
    const { client: fixer } = await connect(w, FIXER_PIN);
    expect((await call(fixer, 'get_dependencies')).body.units.map((u: { id: string }) => u.id)).toEqual(['u1']);

    // An instance outside a unit has no dependencies; a unit the run file has no element for is PIN_INVALID —
    // a wave not entered yet, or an index past the frozen list.
    expect((await call((await connect(w, FINALIZE_PIN)).client, 'get_dependencies')).body.code).toBe('PIN_MISSING');
    for (const p of ['waves[5]/units[0]/portions[0]/builder', 'waves[1]/units[2]/portions[0]/builder']) {
      const { client: stray } = await connect(w, pinAt('builder', p));
      expect((await call(stray, 'get_dependencies')).body.code, p).toBe('PIN_INVALID');
    }
  });

  it('[entity:implementation-tools-get-dependencies] 2.1.129: status `committed` and the SHA come from git, not the run file; a unit without its commit has the status of its instances in `nodes` — `done` when all ended, `running` while one runs, `pending` before the first', async () => {
    // u2 is waves[1]/units[0], still running in the run file; its commit carries the unit's own path.
    const u2Commit = commitStepOf(w, RUN_ID, 'waves[1]/units[0]', 'src/u2-instance.ts');
    // A commit of another run with u1's path does not count for u1.
    commitStepOf(w, 'other-run', 'waves[0]/units[0]/unitCommit', 'src/other-run-u1.ts');

    const { client } = await connect(w, pinAt('builder', 'waves[1]/units[1]/portions[0]/builder'));
    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      units: [
        { id: 'u1', title: 'Store', goal: 'The store exists.', status: 'done', commit: null },
        { id: 'u2', title: 'Tools', goal: 'The tools read the store.', status: 'committed', commit: u2Commit },
      ],
    });

    // A unit of the frozen list no instance of which has started is `pending`.
    const file = readWorkflowRunFile(w.runs, RUN_ID)!;
    file.nodes['waves[1]/units']!.items = [U2, U3, unit('u4', 'Last', 'Comes last.', ['u3'])];
    writeWorkflowRunFile(w.runs, file);
    const { client: last } = await connect(w, pinAt('builder', 'waves[1]/units[2]/portions[0]/builder'));
    expect((await call(last, 'get_dependencies')).body).toEqual({
      units: [{ id: 'u3', title: 'Later', goal: 'Comes later.', status: 'pending', commit: null }],
    });
  });
});

// ── 2.1.106: the builder's code changes (M65 `qcaf58bk`–`bvtqn4qk`) ──────────

const sha = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');
const bytesOf = (w: World, rel: string) => fs.readFileSync(path.join(w.root, rel));
const exists = (w: World, rel: string) => fs.existsSync(path.join(w.root, rel));

/** What a write must never touch: HEAD, the index (stage entries and staged changes). */
function gitState(w: World) {
  return {
    head: git(w.root, 'rev-parse', 'HEAD').trim(),
    stage: git(w.root, 'ls-files', '--stage'),
    cached: git(w.root, 'diff', '--cached', '--name-only'),
  };
}

/** Every path under the root, `.git/` included, with its bytes' hash — the whole working tree. */
function treeSnapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) {
        out[`${p}/`] = 'dir';
        walk(p);
      } else if (d.isSymbolicLink()) out[p] = `link:${fs.readlinkSync(path.join(root, p))}`;
      else out[p] = sha(fs.readFileSync(path.join(root, p)));
    }
  };
  walk('');
  return out;
}

/** The hash `get_code_file` answers for a working-tree file. */
async function readHash(w: World, rel: string): Promise<string> {
  const reader = new CodeRootReader({
    cwd: w.root,
    root: { id: 'sources', name: 'Code', dir: '.', kind: 'sources', builtin: false },
    git: {} as never,
  });
  return (await reader.getFile({ path: rel })).hash;
}

const builder = (w: World) => connect(w, BUILDER_PIN);

describe('implementation-tools — the builder\'s code changes (mcp-tool records, 2.1.106)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('[entity:implementation-tools-write-code-file] write_code_file: the record\'s name, description, `rootId` + `path` + `content` required and `expectedHash` optional, hints readOnly false / destructive / idempotent / closed world — `{ rootId, path, status, hash, totalLines, changedRanges }`: created with its directories, replaced with the hash get_code_file gave, line endings, BOM and final newline of the file kept; nothing committed, the index untouched; in every brief_implementation thread (2.1.122)', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'write_code_file'), RECORDS['implementation-tools-write-code-file']!);
    const before = gitState(w);

    // Created, with the missing directories; `./` and backslashes are normalized.
    const created = await call(client, 'write_code_file', { path: '.\\src\\deep\\new.ts', content: 'export const n = 1;\nexport const m = 2;\n' });
    expect(created.isError).toBe(false);
    expect(Object.keys(created.body).sort()).toEqual(['changedRanges', 'hash', 'path', 'rootId', 'status', 'totalLines']);
    expect(created.body).toEqual({
      rootId: ROOT,
      path: 'src/deep/new.ts',
      status: 'created',
      hash: sha(bytesOf(w, 'src/deep/new.ts')),
      totalLines: 2,
      changedRanges: [{ startLine: 1, endLine: 2 }],
    });

    // Replaced, guarded by the hash of get_code_file (the same sha256 of the raw bytes).
    fs.writeFileSync(path.join(w.root, 'src', 'three.ts'), 'one\ntwo\nthree\n');
    const hash = await readHash(w, 'src/three.ts');
    expect(hash).toBe(sha(bytesOf(w, 'src/three.ts')));
    const replaced = await call(client, 'write_code_file', { path: 'src/three.ts', content: 'one\nTWO\nthree\n', expectedHash: hash });
    expect(replaced.isError).toBe(false);
    expect(replaced.body).toEqual({
      rootId: ROOT,
      path: 'src/three.ts',
      status: 'replaced',
      hash: sha('one\nTWO\nthree\n'),
      totalLines: 3,
      changedRanges: [{ startLine: 2, endLine: 2 }],
    });
    expect(bytesOf(w, 'src/three.ts').toString('utf8')).toBe('one\nTWO\nthree\n');
    // The new hash guards the next write.
    const next = await call(client, 'write_code_file', { path: 'src/three.ts', content: 'one\n', expectedHash: replaced.body.hash });
    expect(next.body.status).toBe('replaced');

    // File fidelity: BOM, CRLF and the missing final newline of the file survive an LF write.
    const crlf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb', 'utf8')]);
    fs.writeFileSync(path.join(w.root, 'src', 'win.ts'), crlf);
    const fitted = await call(client, 'write_code_file', { path: 'src/win.ts', content: 'a\nB\n', expectedHash: sha(crlf) });
    expect(fitted.body.status).toBe('replaced');
    const expected = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nB', 'utf8')]);
    expect(bytesOf(w, 'src/win.ts').equals(expected)).toBe(true);
    expect(fitted.body.hash).toBe(sha(expected));
    // A file with a final newline keeps it, also when the content omits it.
    const kept = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 3;', expectedHash: sha(bytesOf(w, 'src/a.ts')) });
    expect(kept.body.status).toBe('replaced');
    expect(bytesOf(w, 'src/a.ts').toString('utf8')).toBe('export const a = 3;\n');

    // Nothing committed, nothing staged.
    expect(gitState(w)).toEqual(before);

    // 2.1.122 (M65 `1zgve19j`): mounted in every brief_implementation thread, whatever the node.
    for (const pin of NODE_PINS) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name), pin.node).toContain('write_code_file');
    }
  });

  it('[entity:implementation-tools-move-code-file] move_code_file: the record\'s name, description, `rootId` + `from` + `to` required, hints readOnly false / destructive / not idempotent / closed world — `{ rootId, from, to, status: moved, hash, references }` with the target directories created, binary files moved too, a missing source CODE_PATH_NOT_FOUND with the nearest paths, a case-only rename of the same file allowed; nothing committed, the index untouched', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'move_code_file'), RECORDS['implementation-tools-move-code-file']!);
    const before = gitState(w);
    const goneBytes = bytesOf(w, 'src/gone.ts');

    const moved = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/deep/gone.ts' });
    expect(moved.isError).toBe(false);
    expect(Object.keys(moved.body).sort()).toEqual(['from', 'hash', 'references', 'rootId', 'status', 'to']);
    expect(moved.body).toMatchObject({ rootId: ROOT, from: 'src/gone.ts', to: 'src/lib/deep/gone.ts', status: 'moved', hash: sha(goneBytes) });
    expect(Object.keys(moved.body.references).sort()).toEqual(['files', 'total', 'truncated']);
    expect(exists(w, 'src/gone.ts')).toBe(false);
    expect(bytesOf(w, 'src/lib/deep/gone.ts').equals(goneBytes)).toBe(true);

    // A binary file moves as it is.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0xff]);
    fs.writeFileSync(path.join(w.root, 'src', 'logo.png'), png);
    const bin = await call(client, 'move_code_file', { from: 'src/logo.png', to: 'assets/logo.png' });
    expect(bin.body).toMatchObject({ status: 'moved', hash: sha(png) });
    expect(bytesOf(w, 'assets/logo.png').equals(png)).toBe(true);

    // A missing source names the nearest existing paths.
    const missing = await call(client, 'move_code_file', { from: 'src/aa.ts', to: 'src/b.ts' });
    expect(missing.isError).toBe(true);
    expect(missing.body.code).toBe('CODE_PATH_NOT_FOUND');
    expect(missing.body.nearest).toContain('src/a.ts');
    expect(typeof missing.body.hint).toBe('string');

    // A case-only rename of the same file is no existing target.
    const recased = await call(client, 'move_code_file', { from: 'src/a.ts', to: 'src/A.ts' });
    expect(recased.isError).toBe(false);
    expect(recased.body.status).toBe('moved');
    expect(fs.readdirSync(path.join(w.root, 'src'))).toContain('A.ts');

    expect(gitState(w)).toEqual(before);
  });

  it('[entity:implementation-tools-delete-code-file] delete_code_file: the record\'s name, description, `rootId` + `path` required, hints readOnly false / destructive / idempotent / closed world — `{ rootId, path, status: deleted, references }` (`references` as `{ files[{ path, lines }], total, truncated }`), binary files deleted too; nothing committed, the index untouched', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'delete_code_file'), RECORDS['implementation-tools-delete-code-file']!);
    fs.writeFileSync(path.join(w.root, 'src', 'index.ts'), "// re-exports\nexport * from 'src/gone';\n");
    const before = gitState(w);

    const deleted = await call(client, 'delete_code_file', { path: 'src/gone.ts' });
    expect(deleted.isError).toBe(false);
    expect(deleted.body).toEqual({
      rootId: ROOT,
      path: 'src/gone.ts',
      status: 'deleted',
      references: { files: [{ path: 'src/index.ts', lines: [2] }], total: 1, truncated: false },
    });
    expect(exists(w, 'src/gone.ts')).toBe(false);

    fs.writeFileSync(path.join(w.root, 'src', 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    expect((await call(client, 'delete_code_file', { path: 'src/blob.bin' })).body.status).toBe('deleted');
    expect(exists(w, 'src/blob.bin')).toBe(false);

    // The deletion is in the working tree only.
    expect(gitState(w)).toEqual(before);
    expect(git(w.root, 'status', '--porcelain')).toContain(' D src/gone.ts');
  });

  it('[ac:ac-write-code-file-na-istniejacym-pliku] write_code_file on an existing file without `expectedHash` refuses HASH_REQUIRED and leaves the file as it was', async () => {
    const { client } = await builder(w);
    const was = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 42;\n' });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('HASH_REQUIRED');
    expect(bytesOf(w, 'src/a.ts').equals(was)).toBe(true);
  });

  it('[ac:ac-odmowa-hash-required-z-write-code-fil] the HASH_REQUIRED refusal of write_code_file carries the file\'s current hash — the one get_code_file reads — and a retry with it succeeds', async () => {
    const { client } = await builder(w);
    const r = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 42;\n' });
    expect(r.body.code).toBe('HASH_REQUIRED');
    expect(r.body.currentHash).toBe(sha(bytesOf(w, 'src/a.ts')));
    expect(r.body.currentHash).toBe(await readHash(w, 'src/a.ts'));
    expect(typeof r.body.hint).toBe('string');
    const retry = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 42;\n', expectedHash: r.body.currentHash });
    expect(retry.body.status).toBe('replaced');
  });

  it('[ac:ac-write-code-file-z-nieaktualnym-expect] write_code_file with a stale `expectedHash` refuses HASH_MISMATCH with the current hash, and an `expectedHash` for a missing file is HASH_MISMATCH with hash null', async () => {
    const { client } = await builder(w);
    const stale = await readHash(w, 'src/a.ts');
    fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'export const a = 7; // changed elsewhere\n');
    const changed = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 8;\n', expectedHash: stale });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('HASH_MISMATCH');
    expect(r.body.currentHash).toBe(sha(changed));
    expect(bytesOf(w, 'src/a.ts').equals(changed)).toBe(true);

    const none = await call(client, 'write_code_file', { path: 'src/none.ts', content: 'x\n', expectedHash: stale });
    expect(none.body.code).toBe('HASH_MISMATCH');
    expect(none.body.currentHash).toBeNull();
    expect(exists(w, 'src/none.ts')).toBe(false);
  });

  it('[ac:ac-write-code-file-z-trescia-identyczna] write_code_file with content identical to the file returns status `unchanged` — checked before the hash, so with no or a stale `expectedHash` too — and leaves the file untouched', async () => {
    const { client } = await builder(w);
    const was = bytesOf(w, 'src/a.ts');
    const mtime = fs.statSync(path.join(w.root, 'src', 'a.ts')).mtimeMs;
    const r = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 1;\n' });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ rootId: ROOT, path: 'src/a.ts', status: 'unchanged', hash: sha(was), totalLines: 1, changedRanges: [] });
    const stale = await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 1;\n', expectedHash: 'f'.repeat(64) });
    expect(stale.body.status).toBe('unchanged');
    expect(bytesOf(w, 'src/a.ts').equals(was)).toBe(true);
    expect(fs.statSync(path.join(w.root, 'src', 'a.ts')).mtimeMs).toBe(mtime);
  });

  it('[ac:ac-write-code-file-na-istniejacym-pliku-2] write_code_file on an existing binary file refuses CODE_FILE_BINARY, even with its current hash, and leaves its bytes', async () => {
    const { client } = await builder(w);
    const bin = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]);
    fs.writeFileSync(path.join(w.root, 'src', 'data.bin'), bin);
    const r = await call(client, 'write_code_file', { path: 'src/data.bin', content: 'text now\n', expectedHash: sha(bin) });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_FILE_BINARY');
    expect(bytesOf(w, 'src/data.bin').equals(bin)).toBe(true);
  });

  it('[ac:ac-write-code-file-odrzucony-za-sciezke] write_code_file refused for an excluded path (node_modules, .claude4spec, outside the root) changes nothing in the working tree', async () => {
    const { client } = await builder(w);
    const outside = path.join(path.dirname(w.root), `${path.basename(w.root)}-outside.ts`);
    // `--no-optional-locks`: status must not refresh .git/index, which the snapshot covers.
    const status = git(w.root, '--no-optional-locks', 'status', '--porcelain');
    const before = treeSnapshot(w.root);
    for (const p of ['node_modules/pkg/index.js', 'lib/node_modules/x.js', '.claude4spec/notes.md', `../${path.basename(outside)}`, outside]) {
      const r = await call(client, 'write_code_file', { path: p, content: 'nope\n' });
      expect(r.isError, p).toBe(true);
      expect(r.body.code, p).toBe('CODE_PATH_EXCLUDED');
      expect(r.body.scope.exclusions, p).toEqual(['**/.git/**', '**/.claude4spec/**', '**/node_modules/**']);
    }
    expect(treeSnapshot(w.root)).toEqual(before);
    expect(git(w.root, '--no-optional-locks', 'status', '--porcelain')).toBe(status);
    expect(fs.existsSync(outside)).toBe(false);
  });

  it('[ac:ac-write-code-file-przez-symlink-wskazuj] write_code_file through a symlink pointing into .git/ refuses CODE_PATH_EXCLUDED with the target\'s real path, and writes no hook', async () => {
    const { client } = await builder(w);
    fs.symlinkSync('.git/hooks', path.join(w.root, 'hooks'));
    const r = await call(client, 'write_code_file', { path: 'hooks/pre-commit', content: '#!/bin/sh\nexit 0\n' });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(r.body.realPath).toBe(path.join(fs.realpathSync(path.join(w.root, '.git', 'hooks')), 'pre-commit'));
    expect(fs.existsSync(path.join(w.root, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('[ac:ac-write-code-file-do-git-hooks-w-podkat] write_code_file to `.git/hooks` in a subdirectory refuses CODE_PATH_EXCLUDED and writes no hook', async () => {
    const { client } = await builder(w);
    fs.mkdirSync(path.join(w.root, 'vendor', 'lib', '.git', 'hooks'), { recursive: true });
    const before = treeSnapshot(w.root);
    for (const p of ['vendor/lib/.git/hooks/pre-commit', 'vendor/lib/.GIT/hooks/post-checkout', 'vendor/new/.git/hooks/pre-commit']) {
      const r = await call(client, 'write_code_file', { path: p, content: '#!/bin/sh\nexit 0\n' });
      expect(r.isError, p).toBe(true);
      expect(r.body.code, p).toBe('CODE_PATH_EXCLUDED');
      expect(r.body.scope.exclusions, p).toContain('**/.git/**');
    }
    expect(fs.existsSync(path.join(w.root, 'vendor', 'lib', '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'vendor', 'new'))).toBe(false);
    expect(treeSnapshot(w.root)).toEqual(before);
  });

  it('[ac:ac-write-code-file-ze-sciezka-absolutna] write_code_file with an absolute path inside the root writes the same file as the relative path', async () => {
    const { client } = await builder(w);
    const abs = await call(client, 'write_code_file', { path: path.join(w.root, 'src', 'abs.ts'), content: 'export const v = 1;\n' });
    expect(abs.body).toMatchObject({ path: 'src/abs.ts', status: 'created' });
    // The relative path addresses that same file: it exists, so it needs its hash.
    const rel = await call(client, 'write_code_file', { path: 'src/abs.ts', content: 'export const v = 2;\n', expectedHash: abs.body.hash });
    expect(rel.body).toMatchObject({ path: 'src/abs.ts', status: 'replaced' });
    // The root's real path works as well.
    const real = await call(client, 'write_code_file', {
      path: path.join(fs.realpathSync(w.root), 'src', 'abs.ts'),
      content: 'export const v = 3;\n',
      expectedHash: rel.body.hash,
    });
    expect(real.body).toMatchObject({ path: 'src/abs.ts', status: 'replaced' });
    expect(bytesOf(w, 'src/abs.ts').toString('utf8')).toBe('export const v = 3;\n');
    expect(fs.readdirSync(path.join(w.root, 'src')).filter((n) => n.startsWith('abs'))).toEqual(['abs.ts']);
  });

  it('[ac:ac-write-code-file-tworzy-plik-pasujacy] write_code_file creates a file matching a pattern of the code root\'s .gitignore', async () => {
    const { client } = await builder(w);
    expect(fs.readFileSync(path.join(w.root, '.gitignore'), 'utf8')).toBe('dist/\n');
    const r = await call(client, 'write_code_file', { path: 'dist/out.js', content: 'built\n' });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ path: 'dist/out.js', status: 'created' });
    expect(bytesOf(w, 'dist/out.js').toString('utf8')).toBe('built\n');
    expect(git(w.root, 'check-ignore', 'dist/out.js').trim()).toBe('dist/out.js');
  });

  it('[ac:ac-write-code-file-ze-sciezka-git-hooks] write_code_file with the path `.GIT/hooks/pre-commit` refuses CODE_PATH_EXCLUDED — exclusions are compared case-insensitively', async () => {
    const { client } = await builder(w);
    const r = await call(client, 'write_code_file', { path: '.GIT/hooks/pre-commit', content: '#!/bin/sh\nexit 0\n' });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.existsSync(path.join(w.root, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, '.GIT', 'hooks', 'pre-commit'))).toBe(false);
  });

  it('[ac:ac-write-code-file-ze-sciezka-w-claude4s] write_code_file with a path in `.claude4spec/` refuses CODE_PATH_EXCLUDED — the run file too, even with its hash', async () => {
    const { client } = await builder(w);
    const before = fileText(w);
    const impl = await call(client, 'write_code_file', {
      // The file as the code root sees it (the runs root's directory lies under `.claude4spec/` here).
      path: path.relative(w.root, workflowRunAbsPath(w.runs, RUN_ID)).split(path.sep).join('/'),
      content: '{}\n',
      expectedHash: sha(Buffer.from(before, 'utf8')),
    });
    expect(impl.isError).toBe(true);
    expect(impl.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fileText(w)).toBe(before);
    const nested = await call(client, 'write_code_file', { path: 'packages/x/.claude4spec/config.json', content: '{}\n' });
    expect(nested.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(exists(w, 'packages')).toBe(false);
  });

  it('[ac:ac-move-code-file-na-istniejacy-cel-odma] move_code_file onto an existing target refuses CODE_PATH_EXISTS with the target\'s hash, and moves nothing', async () => {
    const { client } = await builder(w);
    const a = bytesOf(w, 'src/a.ts');
    const gone = bytesOf(w, 'src/gone.ts');
    const r = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/a.ts' });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_EXISTS');
    expect(r.body.currentHash).toBe(sha(a));
    expect(bytesOf(w, 'src/a.ts').equals(a)).toBe(true);
    expect(bytesOf(w, 'src/gone.ts').equals(gone)).toBe(true);
  });

  it('[ac:ac-move-code-file-zwraca-w-references-pl] move_code_file returns in `references` a file containing the old path, with or without its extension', async () => {
    const { client } = await builder(w);
    fs.mkdirSync(path.join(w.root, 'docs'));
    fs.writeFileSync(path.join(w.root, 'docs', 'notes.md'), '# Notes\n\nSee src/gone.ts for the old code.\n');
    fs.writeFileSync(path.join(w.root, 'src', 'index.ts'), "export * from 'src/gone';\nexport * from 'src/gone-extra';\n");
    fs.writeFileSync(path.join(w.root, 'src', 'other.ts'), 'export const nothing = 0;\n');
    const r = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/gone.ts' });
    expect(r.isError).toBe(false);
    expect(r.body.references).toEqual({
      files: [
        { path: 'docs/notes.md', lines: [3] },
        { path: 'src/index.ts', lines: [1] },
      ],
      total: 2,
      truncated: false,
    });
  });

  it('[ac:ac-delete-code-file-na-nieistniejacej-sc] delete_code_file on a path that does not exist returns status `unchanged`, so a repeated delete is no refusal', async () => {
    const { client } = await builder(w);
    const never = await call(client, 'delete_code_file', { path: 'src/never.ts' });
    expect(never.isError).toBe(false);
    expect(never.body).toMatchObject({ path: 'src/never.ts', status: 'unchanged' });
    expect((await call(client, 'delete_code_file', { path: 'src/gone.ts' })).body.status).toBe('deleted');
    const again = await call(client, 'delete_code_file', { path: 'src/gone.ts' });
    expect(again.isError).toBe(false);
    expect(again.body.status).toBe('unchanged');
  });
});

describe('implementation-tools — the code writes address `(rootId, path)` (2.1.169, M65 ws0n3s0l, bvtqn4qk, gxaj90pk)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  /** A builder over the given code roots (directories relative to the world's root, created when missing). */
  async function overRoots(roots: Array<{ rootId: string; dir: string }>) {
    const codeRoots = roots.map((r) => {
      const dir = path.join(w.root, r.dir);
      fs.mkdirSync(dir, { recursive: true });
      return { rootId: r.rootId, dir };
    });
    const server = buildImplementationToolsServer({
      threadId: 't-roots',
      pin: pinOf(BUILDER_PIN),
      codeRoot: w.root,
      codeRoots,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: w.sources,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  it('[ac:ac-write-code-file-wywolany-bez-rootid-o] write_code_file called without `rootId` refuses the write and creates no file', async () => {
    const client = await overRoots([
      { rootId: 'api', dir: 'api' },
      { rootId: 'web', dir: 'web' },
    ]);
    const r = await callRaw(client, 'write_code_file', { path: 'src/none.ts', content: 'x\n' });
    expect(r.isError).toBe(true);
    for (const dir of ['', 'api', 'web']) expect(fs.existsSync(path.join(w.root, dir, 'src', 'none.ts')), dir).toBe(false);
    // The core refuses it as a bad argument too, whatever the wire schema lets through.
    const empty = await callRaw(client, 'write_code_file', { rootId: '', path: 'src/none.ts', content: 'x\n' });
    expect(empty.isError).toBe(true);
    expect(empty.body.code).toBe('INVALID_ARGUMENT');
    expect(fs.existsSync(path.join(w.root, 'api', 'src', 'none.ts'))).toBe(false);
  });

  it('[ac:ac-write-code-file-z-rootid-korzenia-rod] write_code_file with the `rootId` of a root of a kind other than `sources` refuses ROOT_NOT_FOUND', async () => {
    const client = await overRoots([{ rootId: 'api', dir: 'api' }]);
    for (const rootId of ['pages', 'nope']) {
      const r = await call(client, 'write_code_file', { rootId, path: 'x.ts', content: 'x\n' });
      expect(r.isError, rootId).toBe(true);
      expect(r.body.code, rootId).toBe('ROOT_NOT_FOUND');
      expect(r.body.codeRoots, rootId).toEqual(['api']);
    }
    expect(fs.existsSync(path.join(w.root, 'x.ts'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'api', 'x.ts'))).toBe(false);
  });

  it('[ac:ac-write-code-file-ze-sciezka-absolutna] in a project of several code roots, an absolute path inside the directory of root `rootId` writes the same file as the path relative to that root; one in a sibling root is CODE_PATH_EXCLUDED', async () => {
    const client = await overRoots([
      { rootId: 'api', dir: 'api' },
      { rootId: 'web', dir: 'web' },
    ]);
    const abs = await call(client, 'write_code_file', { rootId: 'api', path: path.join(w.root, 'api', 'src', 'v.ts'), content: 'v1\n' });
    expect(abs.body).toMatchObject({ rootId: 'api', path: 'src/v.ts', status: 'created' });
    const rel = await call(client, 'write_code_file', { rootId: 'api', path: 'src/v.ts', content: 'v2\n', expectedHash: abs.body.hash });
    expect(rel.body).toMatchObject({ rootId: 'api', path: 'src/v.ts', status: 'replaced' });
    expect(fs.readFileSync(path.join(w.root, 'api', 'src', 'v.ts'), 'utf8')).toBe('v2\n');
    const sibling = await call(client, 'write_code_file', { rootId: 'api', path: path.join(w.root, 'web', 'v.ts'), content: 'x\n' });
    expect(sibling.isError).toBe(true);
    expect(sibling.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.existsSync(path.join(w.root, 'web', 'v.ts'))).toBe(false);
  });

  it('[ac:ac-move-code-file-z-to-jako-sciezka-abso] move_code_file with `to` an absolute path in the directory of another code root refuses CODE_PATH_EXCLUDED and moves nothing', async () => {
    const client = await overRoots([
      { rootId: 'api', dir: 'api' },
      { rootId: 'web', dir: 'web' },
    ]);
    fs.writeFileSync(path.join(w.root, 'api', 'm.ts'), 'm\n');
    const r = await call(client, 'move_code_file', { rootId: 'api', from: 'm.ts', to: path.join(w.root, 'web', 'm.ts') });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.existsSync(path.join(w.root, 'api', 'm.ts'))).toBe(true);
    expect(fs.existsSync(path.join(w.root, 'web', 'm.ts'))).toBe(false);
    // A sibling root nested in the root's directory is out of its scope as well.
    const nested = await overRoots([
      { rootId: 'main', dir: '' },
      { rootId: 'web', dir: 'web' },
    ]);
    const into = await call(nested, 'move_code_file', { rootId: 'main', from: 'api/m.ts', to: path.join(w.root, 'web', 'm.ts') });
    expect(into.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.existsSync(path.join(w.root, 'web', 'm.ts'))).toBe(false);
  });

  it('[ac:ac-move-code-file-zwraca-w-references-pl] move_code_file returns in `references` a file of root `rootId` containing the old path', async () => {
    const client = await overRoots([
      { rootId: 'api', dir: 'api' },
      { rootId: 'web', dir: 'web' },
    ]);
    fs.mkdirSync(path.join(w.root, 'api', 'src'), { recursive: true });
    fs.writeFileSync(path.join(w.root, 'api', 'src', 'old.ts'), 'export const o = 1;\n');
    fs.writeFileSync(path.join(w.root, 'api', 'src', 'index.ts'), "export * from 'src/old';\n");
    const r = await call(client, 'move_code_file', { rootId: 'api', from: 'src/old.ts', to: 'src/new.ts' });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ rootId: 'api', from: 'src/old.ts', to: 'src/new.ts', status: 'moved' });
    expect(r.body.references).toEqual({ files: [{ path: 'src/index.ts', lines: [1] }], total: 1, truncated: false });
  });

  it('[ac:ac-move-code-file-nie-zwraca-w-reference] move_code_file does not return in `references` a file of another code root, even when it contains the old path — a sibling root or one nested in the root\'s directory', async () => {
    const client = await overRoots([
      { rootId: 'main', dir: '' },
      { rootId: 'web', dir: 'web' },
      { rootId: 'api', dir: 'api' },
    ]);
    fs.mkdirSync(path.join(w.root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(w.root, 'docs', 'notes.md'), 'See src/gone.ts.\n');
    // `web` lies inside `main`'s directory, `api` too; both hold the old path.
    fs.writeFileSync(path.join(w.root, 'web', 'ref.ts'), "import 'src/gone';\n");
    fs.writeFileSync(path.join(w.root, 'api', 'ref.ts'), "import 'src/gone';\n");
    const r = await call(client, 'move_code_file', { rootId: 'main', from: 'src/gone.ts', to: 'src/kept.ts' });
    expect(r.isError).toBe(false);
    expect(r.body.references.files.map((f: { path: string }) => f.path)).toEqual(['docs/notes.md']);
    // The same for a delete.
    const d = await call(client, 'delete_code_file', { rootId: 'main', path: 'src/kept.ts' });
    expect(d.body.references.files.map((f: { path: string }) => f.path)).not.toContain('web/ref.ts');
  });

  it('a path in the directory of a nested code root is compared case-insensitively: `WEB/x.ts` with rootId `main` refuses CODE_PATH_EXCLUDED', async () => {
    const client = await overRoots([
      { rootId: 'main', dir: '' },
      { rootId: 'web', dir: 'web' },
    ]);
    for (const p of ['WEB/x.ts', 'Web/sub/x.ts', path.join(w.root, 'WEB', 'x.ts')]) {
      const r = await call(client, 'write_code_file', { rootId: 'main', path: p, content: 'x\n' });
      expect(r.isError, p).toBe(true);
      expect(r.body.code, p).toBe('CODE_PATH_EXCLUDED');
    }
    expect(fs.existsSync(path.join(w.root, 'WEB'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'web', 'x.ts'))).toBe(false);
    fs.writeFileSync(path.join(w.root, 'm.ts'), 'm\n');
    const mv = await call(client, 'move_code_file', { rootId: 'main', from: 'm.ts', to: 'WEB/m.ts' });
    expect(mv.body.code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.existsSync(path.join(w.root, 'm.ts'))).toBe(true);
    // A sibling whose name only starts with the root's directory stays in scope.
    const ok = await call(client, 'write_code_file', { rootId: 'main', path: 'website/x.ts', content: 'x\n' });
    expect(ok.isError).toBe(false);
  });

  it('the nested-root comparer: whole segments, case-insensitive, only roots strictly inside', () => {
    const root = path.resolve('/tmp/proj');
    const rels = nestedRootRels(root, [path.join(root, 'Web'), path.join(root, 'pkgs', 'api'), root, path.resolve('/tmp')]);
    expect(rels).toEqual(['web', 'pkgs/api']);
    expect(inNestedRoot('WEB/x.ts', rels)).toBe(true);
    expect(inNestedRoot('web', rels)).toBe(true);
    expect(inNestedRoot('PKGS/Api/src/a.ts', rels)).toBe(true);
    expect(inNestedRoot('website/x.ts', rels)).toBe(false);
    expect(inNestedRoot('pkgs/apis/x.ts', rels)).toBe(false);
    expect(inNestedRoot('', rels)).toBe(false);
  });
});

describe('implementation-tools — the builder\'s writes stay in scope (review u5 rev-0001..0003)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-code-write-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const refusal = async (p: Promise<unknown>): Promise<CodeWriteError> => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CodeWriteError);
    return err as CodeWriteError;
  };

  it('rev-0001: a root `.git` FILE (a worktree\'s gitdir pointer) is out of scope — write and delete refuse CODE_PATH_EXCLUDED without a hash and leave it; files named .claude4spec / node_modules too; .gitignore and .gitkeep stay writable', async () => {
    const pointer = 'gitdir: /elsewhere/.git/worktrees/x\n';
    fs.writeFileSync(path.join(dir, '.git'), pointer);
    fs.writeFileSync(path.join(dir, '.claude4spec'), 'x\n');
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib', 'node_modules'), 'x\n');
    const writer = new CodeWriter({ codeRoot: dir });
    for (const p of ['.git', '.GIT', './.git', path.join(dir, '.git')]) {
      const w = await refusal(writer.writeFile({ path: p, content: 'gitdir: /attacker\n' }));
      expect(w.code, p).toBe('CODE_PATH_EXCLUDED');
      // No `currentHash` handed out for a second try.
      expect(w.data.currentHash, p).toBeUndefined();
      const d = await refusal(writer.deleteFile({ path: p }));
      expect(d.code, p).toBe('CODE_PATH_EXCLUDED');
    }
    expect(fs.readFileSync(path.join(dir, '.git'), 'utf8')).toBe(pointer);
    for (const p of ['.claude4spec', 'lib/node_modules']) {
      expect((await refusal(writer.deleteFile({ path: p }))).code, p).toBe('CODE_PATH_EXCLUDED');
      expect((await refusal(writer.writeFile({ path: p, content: 'y\n' }))).code, p).toBe('CODE_PATH_EXCLUDED');
      expect(fs.readFileSync(path.join(dir, p), 'utf8'), p).toBe('x\n');
    }
    // A move onto or off the pointer is refused as well.
    fs.writeFileSync(path.join(dir, 'a.ts'), 'a\n');
    expect((await refusal(writer.moveFile({ from: 'a.ts', to: '.git' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect((await refusal(writer.moveFile({ from: '.git', to: 'b.ts' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.readFileSync(path.join(dir, '.git'), 'utf8')).toBe(pointer);
    // Names that only start like an excluded one are not excluded.
    expect((await writer.writeFile({ path: '.gitignore', content: 'dist/\n' })).status).toBe('created');
    expect((await writer.writeFile({ path: 'src/.gitkeep', content: '' })).status).toBe('created');
  });

  it('rev-0002: a nested repository\'s `.git` (its hooks, its config, a submodule\'s gitdir file) is out of scope at any depth', async () => {
    fs.mkdirSync(path.join(dir, 'vendor', 'x', '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'vendor', 'x', '.git', 'config'), '[core]\n');
    fs.mkdirSync(path.join(dir, 'vendor', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'vendor', 'sub', '.git'), 'gitdir: ../../.git/modules/sub\n');
    const writer = new CodeWriter({ codeRoot: dir });
    const hook = await refusal(writer.writeFile({ path: 'vendor/x/.git/hooks/pre-commit', content: '#!/bin/sh\nexit 0\n' }));
    expect(hook.code).toBe('CODE_PATH_EXCLUDED');
    expect((hook.data.scope as { exclusions: string[] }).exclusions).toContain('**/.git/**');
    expect(fs.existsSync(path.join(dir, 'vendor', 'x', '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect((await refusal(writer.writeFile({ path: 'vendor/x/.GIT/config', content: 'x\n' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect((await refusal(writer.deleteFile({ path: 'vendor/x/.git/config' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect((await refusal(writer.deleteFile({ path: 'vendor/sub/.git' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect((await refusal(writer.writeFile({ path: 'vendor/sub/.git', content: 'gitdir: /attacker\n' }))).code).toBe('CODE_PATH_EXCLUDED');
    expect(fs.readFileSync(path.join(dir, 'vendor', 'x', '.git', 'config'), 'utf8')).toBe('[core]\n');
    expect(fs.readFileSync(path.join(dir, 'vendor', 'sub', '.git'), 'utf8')).toBe('gitdir: ../../.git/modules/sub\n');
    // The rest of the nested tree is writable.
    expect((await writer.writeFile({ path: 'vendor/x/index.ts', content: 'x\n' })).status).toBe('created');
  });

  it('rev-0003: move_code_file never replaces a target created after its existence check — CODE_PATH_EXISTS with that file\'s hash, the source kept', async () => {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'mine\n');
    const target = path.join(dir, 'lib', 'a.ts');
    // M65 `vxbpjfo3`: the move goes through the record store, which checks the
    // target again under the path locks of both paths.
    const rt = new FileWatchRuntime({ fsEvents: false });
    const store = new RecordStore<Buffer, Buffer>({ registrar: rt.scoped('context:rev-0003'), source: 'sources', dir, adapter: bytesAdapter });
    const writer = new CodeWriter({ codeRoot: dir, store: { store, inNamespace: () => true } });
    // The racing writer: the target appears between the tool's check and the primitive's move.
    const original = store.move.bind(store);
    vi.spyOn(store, 'move').mockImplementationOnce(async (from, to, opts) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'theirs\n');
      return await original(from, to, opts);
    });
    const err = await refusal(writer.moveFile({ from: 'src/a.ts', to: 'lib/a.ts' }));
    expect(err.code).toBe('CODE_PATH_EXISTS');
    expect(err.data).toEqual({ to: 'lib/a.ts', currentHash: createHash('sha256').update('theirs\n').digest('hex') });
    expect(fs.readFileSync(target, 'utf8')).toBe('theirs\n');
    expect(fs.readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8')).toBe('mine\n');
    vi.restoreAllMocks();
    // Without the race the move goes through and the source is gone.
    const moved = await writer.moveFile({ from: 'src/a.ts', to: 'lib/b.ts' });
    expect(moved.status).toBe('moved');
    expect(fs.existsSync(path.join(dir, 'src', 'a.ts'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'lib', 'b.ts'), 'utf8')).toBe('mine\n');
    await rt.close();
  });
});

// ── 2.1.106: smart_replace (M65 `eyds5h71`–`y0vekwau`) ─────────────────────────

describe('implementation-tools — smart_replace (mcp-tool record, 2.1.106)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  const put = (rel: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(w.root, rel)), { recursive: true });
    fs.writeFileSync(path.join(w.root, rel), content);
  };
  const text = (rel: string) => bytesOf(w, rel).toString('utf8');

  /** Two blocks that match `find` only without their indentation (lines 2–4 and 7–9). */
  const TWO_BLOCKS = 'function a() {\n  if (ok) {\n    go();\n  }\n}\nfunction b() {\n    if (ok) {\n      go();\n    }\n}\n';
  const BLOCK_FIND = 'if (ok) {\n  go();\n}';

  it('[entity:implementation-tools-smart-replace] smart_replace: the record\'s name, description, `rootId` + `path` + `textEdits` required, `match` (smart | literal, default smart) and `expectedHash` optional, hints readOnly false / destructive / not idempotent / closed world — `{ rootId, path, status, hash, totalLines, replacements, edits }` with `matchedBy`, the line ranges and, on a tolerant level, `matchedText`; nothing committed, the index untouched; in every brief_implementation thread (2.1.122)', async () => {
    const { client, server } = await builder(w);
    const tool = declared(server, 'smart_replace');
    expectToolMatchesToolRecord(tool, RECORDS['implementation-tools-smart-replace']!);
    // `match` defaults to "smart".
    expect((tool!.inputSchema as Record<string, { parse(v: unknown): unknown }>).match!.parse(undefined)).toBe('smart');

    put('src/lib/config.ts', 'export const a = 1;\nexport function f(root) {\n  if (!root) {\n    return null;\n  }\n  return root;\n}\n');
    const before = gitState(w);
    const r = await call(client, 'smart_replace', {
      path: 'src/lib/config.ts',
      textEdits: [
        { find: 'export const a = 1;', replaceWith: 'export const a = 2;' },
        { find: 'if (!root) {\n  return null;\n}', replaceWith: 'if (!root) {\n  return undefined;\n}' },
      ],
    });
    expect(r.isError).toBe(false);
    expect(Object.keys(r.body).sort()).toEqual(['edits', 'hash', 'path', 'replacements', 'rootId', 'status', 'totalLines']);
    expect(r.body).toEqual({
      rootId: ROOT,
      path: 'src/lib/config.ts',
      status: 'edited',
      hash: sha(bytesOf(w, 'src/lib/config.ts')),
      totalLines: 7,
      replacements: 2,
      edits: [
        { matchedBy: 'exact', ranges: [{ startLine: 1, endLine: 1 }] },
        { matchedBy: 'indentation', ranges: [{ startLine: 3, endLine: 5 }], matchedText: '  if (!root) {\n    return null;\n  }' },
      ],
    });
    expect(text('src/lib/config.ts')).toBe(
      'export const a = 2;\nexport function f(root) {\n  if (!root) {\n    return undefined;\n  }\n  return root;\n}\n',
    );
    // The returned hash guards the next call; a stale one is HASH_MISMATCH with the current hash.
    const stale = await call(client, 'smart_replace', {
      path: 'src/lib/config.ts',
      textEdits: [{ find: 'return root;', replaceWith: 'return root!;' }],
      expectedHash: sha('something else'),
    });
    expect(stale.body).toMatchObject({ code: 'HASH_MISMATCH', currentHash: r.body.hash });
    const guarded = await call(client, 'smart_replace', {
      path: 'src/lib/config.ts',
      textEdits: [{ find: 'return root;', replaceWith: 'return root!;' }],
      expectedHash: r.body.hash,
    });
    expect(guarded.body.status).toBe('edited');

    expect(gitState(w)).toEqual(before);
    for (const pin of NODE_PINS) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name), pin.node).toContain('smart_replace');
    }
  });

  it('[ac:ac-smart-replace-z-find-wcietym-inaczej] smart_replace with `find` indented differently than in the file replaces the matched block', async () => {
    const { client } = await builder(w);
    put('src/g.ts', 'function g() {\n\tif (x) {\n\t\ty();\n\t}\n}\n');
    const r = await call(client, 'smart_replace', {
      path: 'src/g.ts',
      textEdits: [{ find: 'if (x) {\n\ty();\n}', replaceWith: 'if (x) {\n\tz();\n}' }],
    });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ status: 'edited', replacements: 1 });
    expect(text('src/g.ts')).toBe('function g() {\n\tif (x) {\n\t\tz();\n\t}\n}\n');
  });

  it('[ac:ac-smart-replace-trafiajace-na-poziomie] smart_replace matching at the `indentation` level inserts `replaceWith` with the indentation of the matched block', async () => {
    const { client } = await builder(w);
    put('src/c.ts', 'class A {\n  m() {\n    return 1;\n  }\n}\n');
    // `find` and `replaceWith` written four spaces deeper than the file's block.
    const r = await call(client, 'smart_replace', {
      path: 'src/c.ts',
      textEdits: [{ find: '      m() {\n        return 1;\n      }', replaceWith: '      m() {\n        const v = 2;\n        return v;\n      }' }],
    });
    expect(r.body.edits).toEqual([
      { matchedBy: 'indentation', ranges: [{ startLine: 2, endLine: 5 }], matchedText: '  m() {\n    return 1;\n  }' },
    ]);
    expect(text('src/c.ts')).toBe('class A {\n  m() {\n    const v = 2;\n    return v;\n  }\n}\n');
  });

  it('[ac:ac-smart-replace-trafiajace-na-poziomie-2] smart_replace matching at a tolerant level returns `matchedBy` of that level', async () => {
    const { client } = await builder(w);
    put('src/t.ts', 'const a = 1;   \nconst b = 2;\n');
    const trailing = await call(client, 'smart_replace', {
      path: 'src/t.ts',
      textEdits: [{ find: 'const a = 1;\nconst b = 2;', replaceWith: 'const a = 10;\nconst b = 20;' }],
    });
    expect(trailing.isError).toBe(false);
    expect(trailing.body.edits[0].matchedBy).toBe('trailing-whitespace');
    expect(text('src/t.ts')).toBe('const a = 10;\nconst b = 20;\n');

    put('src/i.ts', 'fn {\n  if (a) {\n    run();\n  }\n}\n');
    const block = await call(client, 'smart_replace', { path: 'src/i.ts', textEdits: [{ find: 'if (a) {\n  run();\n}', replaceWith: 'if (b) {\n  run();\n}' }] });
    expect(block.isError).toBe(false);
    expect(block.body.edits[0].matchedBy).toBe('indentation');
    expect(text('src/i.ts')).toBe('fn {\n  if (b) {\n    run();\n  }\n}\n');
  });

  it('[ac:ac-smart-replace-trafiajace-na-poziomie-3] smart_replace matching at a tolerant level returns `matchedText` with the file lines it replaced', async () => {
    const { client } = await builder(w);
    put('src/t.ts', 'keep();\nconst a = 1;   \nconst b = 2;\t\nkeep();\n');
    const trailing = await call(client, 'smart_replace', {
      path: 'src/t.ts',
      textEdits: [{ find: 'const a = 1;\nconst b = 2;', replaceWith: 'const ab = 3;' }],
    });
    expect(trailing.body.edits[0]).toEqual({
      matchedBy: 'trailing-whitespace',
      ranges: [{ startLine: 2, endLine: 2 }],
      matchedText: 'const a = 1;   \nconst b = 2;\t',
    });
    expect(text('src/t.ts')).toBe('keep();\nconst ab = 3;\nkeep();\n');

    put('src/b.ts', TWO_BLOCKS);
    const indented = await call(client, 'smart_replace', {
      path: 'src/b.ts',
      textEdits: [{ find: BLOCK_FIND, replaceWith: 'if (ok) {\n  go(1);\n}', expectedMatches: 2 }],
    });
    expect(indented.body.replacements).toBe(2);
    expect(indented.body.edits[0].matchedBy).toBe('indentation');
    // Both hits' file lines, in order, separated by a line `…`.
    expect(indented.body.edits[0].matchedText).toBe('  if (ok) {\n    go();\n  }\n…\n    if (ok) {\n      go();\n    }');
    // An exact hit echoes nothing.
    const exact = await call(client, 'smart_replace', { path: 'src/a.ts', textEdits: [{ find: 'a = 1', replaceWith: 'a = 5' }] });
    expect(exact.body.edits[0]).toEqual({ matchedBy: 'exact', ranges: [{ startLine: 1, endLine: 1 }] });
  });

  it('[ac:ac-smart-replace-z-dwoma-trafieniami-na] smart_replace with two hits at a tolerant level and no `expectedMatches` refuses MATCH_COUNT_MISMATCH with the line of each hit', async () => {
    const { client } = await builder(w);
    put('src/b.ts', TWO_BLOCKS);
    const r = await call(client, 'smart_replace', { path: 'src/b.ts', textEdits: [{ find: BLOCK_FIND, replaceWith: 'x();' }] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('MATCH_COUNT_MISMATCH');
    expect(r.body.edits).toEqual([
      {
        edit: 0,
        find: 'if (ok) { go(); }',
        matchedBy: 'indentation',
        expectedMatches: 1,
        actualMatches: 2,
        lines: [2, 7],
        ranges: [
          { startLine: 2, endLine: 4 },
          { startLine: 7, endLine: 9 },
        ],
      },
    ]);
    expect(typeof r.body.hint).toBe('string');
    expect(text('src/b.ts')).toBe(TWO_BLOCKS);
  });

  it('[ac:ac-smart-replace-ktorego-find-trafia-raz] smart_replace whose `find` hits once at `exact` and twice at `indentation` replaces only the exact hit', async () => {
    const { client } = await builder(w);
    const file = 'foo();\nbar();\nfunction x() {\n  foo();\n  bar();\n}\n';
    put('src/x.ts', file);
    // Indented copies alone are hits of the same `find` at `indentation` (here two of them).
    put('src/y.ts', file.replace('foo();\nbar();\n', '').replace('function x() {', 'function x() {\n  foo();\n  bar();'));
    const probe = await call(client, 'smart_replace', { path: 'src/y.ts', textEdits: [{ find: 'foo();\nbar();', replaceWith: 'q();' }] });
    expect(probe.body).toMatchObject({ code: 'MATCH_COUNT_MISMATCH' });
    expect(probe.body.edits[0]).toMatchObject({ matchedBy: 'indentation', actualMatches: 2 });

    const r = await call(client, 'smart_replace', { path: 'src/x.ts', textEdits: [{ find: 'foo();\nbar();', replaceWith: 'baz();' }] });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ status: 'edited', replacements: 1 });
    expect(r.body.edits).toEqual([{ matchedBy: 'exact', ranges: [{ startLine: 1, endLine: 1 }] }]);
    expect(text('src/x.ts')).toBe('baz();\nfunction x() {\n  foo();\n  bar();\n}\n');
  });

  it('[ac:ac-smart-replace-z-expectedmatches-all-k] smart_replace with `expectedMatches: "all"` that hits only at a tolerant level refuses MATCH_COUNT_MISMATCH', async () => {
    const { client } = await builder(w);
    put('src/b.ts', TWO_BLOCKS);
    const r = await call(client, 'smart_replace', { path: 'src/b.ts', textEdits: [{ find: BLOCK_FIND, replaceWith: 'x();', expectedMatches: 'all' }] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('MATCH_COUNT_MISMATCH');
    expect(r.body.edits[0]).toMatchObject({ matchedBy: 'indentation', expectedMatches: 'all', actualMatches: 2, lines: [2, 7] });
    expect(text('src/b.ts')).toBe(TWO_BLOCKS);
    // At `exact`, "all" replaces every hit.
    const exact = await call(client, 'smart_replace', { path: 'src/b.ts', textEdits: [{ find: 'go();', replaceWith: 'stop();', expectedMatches: 'all' }] });
    expect(exact.body).toMatchObject({ status: 'edited', replacements: 2 });
  });

  it('[ac:ac-smart-replace-z-find-rozniacym-sie-od] smart_replace with `find` differing from the file only by whitespace inside a line does not change the file', async () => {
    const { client } = await builder(w);
    const table = 'const rows = [\n  ["a",   1],\n  ["bb",  2],\n];\n';
    put('src/table.ts', table);
    const before = bytesOf(w, 'src/table.ts');
    const r = await call(client, 'smart_replace', {
      path: 'src/table.ts',
      textEdits: [{ find: '["a", 1],\n["bb", 2],', replaceWith: '["a", 9],\n["bb", 9],' }],
    });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('FIND_NOT_FOUND');
    // The inner-whitespace level comes back as a candidate with the file's lines — and is never written.
    expect(r.body.edits[0].candidate).toEqual({ startLine: 2, endLine: 3, text: '  ["a",   1],\n  ["bb",  2],' });
    expect(r.body.edits[0].matchesAfterWhitespaceNormalization).toBe(1);
    expect(bytesOf(w, 'src/table.ts').equals(before)).toBe(true);
  });

  it('[ac:ac-smart-replace-z-match-literal-i-find] smart_replace with `match: "literal"` and `find` differing from the file only by indentation refuses FIND_NOT_FOUND', async () => {
    const { client } = await builder(w);
    const makefile = 'all:\n\tcc -o app main.c\n\tstrip app\n';
    put('Makefile', makefile);
    const edit = { find: 'cc -o app main.c\nstrip app', replaceWith: 'cc -O2 -o app main.c\nstrip app' };
    const r = await call(client, 'smart_replace', { path: 'Makefile', match: 'literal', textEdits: [edit] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('FIND_NOT_FOUND');
    expect(text('Makefile')).toBe(makefile);
    // The same edit in smart mode matches at `indentation`.
    const smart = await call(client, 'smart_replace', { path: 'Makefile', textEdits: [edit] });
    expect(smart.body.edits[0].matchedBy).toBe('indentation');
    expect(text('Makefile')).toBe('all:\n\tcc -O2 -o app main.c\n\tstrip app\n');
  });

  it('[ac:ac-smart-replace-na-pliku-z-koncami-lini] smart_replace on a file with CRLF line endings leaves CRLF on every line of the file', async () => {
    const { client } = await builder(w);
    put('src/win.ts', 'a\r\n  b\r\nc\r\n');
    const exact = await call(client, 'smart_replace', { path: 'src/win.ts', textEdits: [{ find: 'a\n  b\n', replaceWith: 'a\n  B\n  B2\n' }] });
    expect(exact.body.edits[0].matchedBy).toBe('exact');
    const indented = await call(client, 'smart_replace', { path: 'src/win.ts', textEdits: [{ find: 'B\nB2', replaceWith: 'X\nY' }] });
    expect(indented.body.edits[0].matchedBy).toBe('indentation');
    const out = text('src/win.ts');
    expect(out).toBe('a\r\n  X\r\n  Y\r\nc\r\n');
    // Every line ends with CRLF: no bare LF anywhere.
    expect(out.split('\r\n').every((l) => !l.includes('\n'))).toBe(true);
    expect(exact.body.totalLines).toBe(4);
  });

  it('[ac:ac-smart-replace-na-pliku-z-bom-zostawia] smart_replace on a file with a BOM keeps the BOM', async () => {
    const { client } = await builder(w);
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    put('src/bom.ts', Buffer.concat([bom, Buffer.from('x = 1\n', 'utf8')]));
    const r = await call(client, 'smart_replace', { path: 'src/bom.ts', textEdits: [{ find: 'x = 1', replaceWith: 'x = 2' }] });
    expect(r.body.status).toBe('edited');
    const bytes = bytesOf(w, 'src/bom.ts');
    expect(bytes.subarray(0, 3).equals(bom)).toBe(true);
    expect(bytes.subarray(3).toString('utf8')).toBe('x = 2\n');
    expect(r.body.hash).toBe(sha(bytes));
  });

  it('[ac:ac-smart-replace-z-dwiema-podmianami-z-k] smart_replace with two edits, the second of which misses, does not change the file', async () => {
    const { client } = await builder(w);
    const was = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'smart_replace', {
      path: 'src/a.ts',
      textEdits: [
        { find: 'export const a = 1;', replaceWith: 'export const a = 2;' },
        { find: 'export const missing = 0;', replaceWith: '' },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('FIND_NOT_FOUND');
    expect(r.body.edits.map((e: { edit: number }) => e.edit)).toEqual([1]);
    expect(bytesOf(w, 'src/a.ts').equals(was)).toBe(true);
  });

  it('[ac:ac-smart-replace-na-nieistniejacej-sciez] smart_replace on a path that does not exist refuses CODE_PATH_NOT_FOUND with the nearest existing paths', async () => {
    const { client } = await builder(w);
    const r = await call(client, 'smart_replace', { path: 'src/aa.ts', textEdits: [{ find: 'a', replaceWith: 'b' }] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_NOT_FOUND');
    expect(r.body.nearest).toContain('src/a.ts');
    expect(r.body.nearest[0]).toBe('src/a.ts');
    expect(exists(w, 'src/aa.ts')).toBe(false);
  });

  it('[ac:ac-find-not-found-z-smart-replace-podaje] FIND_NOT_FOUND of smart_replace gives the `find` line where the match diverged', async () => {
    const { client } = await builder(w);
    put('src/n.ts', 'one\n  two\n  three\nfour\n');
    const r = await call(client, 'smart_replace', { path: 'src/n.ts', textEdits: [{ find: 'two\nthree\nFIVE', replaceWith: 'x' }] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('FIND_NOT_FOUND');
    expect(r.body.edits[0]).toMatchObject({
      edit: 0,
      longestPrefix: { line: 2, lines: 2 },
      divergence: { findLine: 3, findText: 'FIVE', fileLine: 4, fileText: 'four' },
      candidate: null,
    });
    // A one-line `find`: the prefix in characters, the divergence on its only line.
    const one = await call(client, 'smart_replace', { path: 'src/n.ts', textEdits: [{ find: 'threx', replaceWith: 'x' }] });
    expect(one.body.edits[0]).toMatchObject({
      longestPrefix: { line: 3, chars: 4 },
      divergence: { findLine: 1, findText: 'threx', fileLine: 3, fileText: '  three' },
    });
  });

  it('[ac:ac-find-not-found-z-smart-replace-podaje] FIND_NOT_FOUND for a `find` of whitespace-only lines gives its first line as the divergence', async () => {
    const { client } = await builder(w);
    put('src/blank.ts', 'a\n\n\nb\n');
    const was = bytesOf(w, 'src/blank.ts');
    const r = await call(client, 'smart_replace', { path: 'src/blank.ts', textEdits: [{ find: '  \n  ', replaceWith: 'x' }] });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('FIND_NOT_FOUND');
    expect(r.body.edits[0]).toMatchObject({
      edit: 0,
      longestPrefix: { line: 2, lines: 2 },
      divergence: { findLine: 1, findText: '  ', fileLine: 2, fileText: '' },
      candidate: null,
    });
    expect(bytesOf(w, 'src/blank.ts').equals(was)).toBe(true);
  });
});

// ── 2.1.106 (unit u9-builder-role-posture): the role posture of the tools ────

describe('implementation-tools — the posture of the brief_implementation type (2.1.106, 2.1.122, M65 1zgve19j, iwlvtnj7)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  const builderPin: TestPin = BUILDER_PIN;

  it('[section:1zgve19j] the write exception belongs to the thread type, not the node: every brief_implementation node (builder, fixer, finalize) has write_code_file and its write lands in the code root (the reading nodes run in code_reader, without this server)', async () => {
    for (const pin of NODE_PINS) {
      const { client } = await connect(w, pin);
      expect((await client.listTools()).tools.map((t) => t.name), pin.node).toContain('write_code_file');
      const file = `src/by-${pin.node}.ts`;
      const r = await call(client, 'write_code_file', { path: file, content: `export const by = '${pin.node}';\n` });
      expect(r.isError, pin.node).toBe(false);
      expect(fs.existsSync(path.join(w.root, file)), pin.node).toBe(true);
    }
  });

  it('[section:g6kq8zug] [section:pj3hrslu] [section:3f5ej79s] each code write tool is the `internal` rendering of its `write`-class catalog row, with the row\'s input schema; 2.2.10: the command tools and get_dependencies are the `internal` renderings of their rows', () => {
    registerCoreOperations();
    const schemas: Record<string, object> = {
      write_code_file: CODE_WRITE.WRITE_CODE_FILE_INPUT_SCHEMA,
      smart_replace: CODE_WRITE.SMART_REPLACE_INPUT_SCHEMA,
      move_code_file: CODE_WRITE.MOVE_CODE_FILE_INPUT_SCHEMA,
      delete_code_file: CODE_WRITE.DELETE_CODE_FILE_INPUT_SCHEMA,
    };
    for (const [name, schema] of Object.entries(schemas)) {
      const op = CATALOG.require(name);
      // 2.2.8 (brief §4.2): the cell `sources:write`.
      expect([op.przedmiot, op.dzialanie, op.cele, op.towarzyszy], name).toEqual(['sources', 'write', [], null]);
      expect(operationClassOf(op), name).toBe('write');
      expect(op.renderings, name).toEqual({ internal: [`${IMPLEMENTATION_TOOLS_SERVER}.${name}`] });
      expect(op.inputSchema, name).toBe(schema);
    }
    // 2.2.8 (brief §4.2): `commands:read`, `commands:dispatch` and `sources:read`; the
    // temporary class adapter reads `commands:dispatch` as `write`.
    const cells = {
      list_commands: ['commands', 'read', 'read'],
      run_command: ['commands', 'dispatch', 'write'],
      get_dependencies: ['sources', 'read', 'read'],
    } as const;
    for (const [name, [przedmiot, dzialanie, cls]] of Object.entries(cells)) {
      const op = CATALOG.require(name);
      expect([op.przedmiot, op.dzialanie], name).toEqual([przedmiot, dzialanie]);
      expect(operationClassOf(op), name).toBe(cls);
      expect(op.renderings, name).toEqual({ internal: [`${IMPLEMENTATION_TOOLS_SERVER}.${name}`] });
      expect(op.channels.internal.kind, name).toBe('direct');
      for (const channel of ['cli', 'mcp', 'rest'] as const) expect(op.channels[channel].kind, `${name}.${channel}`).toBe('na');
    }
    // 2.2.8 (brief §4.3): `run_command` refuses with COMMAND_NOT_AVAILABLE; the two reads have no code.
    // 2.2.47 (record `run-command`): plus INVALID_ARGUMENT and COMMAND_SHELL_UNAVAILABLE; input `id` and `args`.
    expect(CATALOG.require('run_command').errorCodes).toEqual(['COMMAND_NOT_AVAILABLE', 'INVALID_ARGUMENT', 'COMMAND_SHELL_UNAVAILABLE']);
    expect(CATALOG.require('list_commands').errorCodes).toEqual([]);
    expect(CATALOG.require('get_dependencies').errorCodes).toEqual([]);
    expect(Object.keys(CATALOG.require('run_command').inputSchema)).toEqual(['id', 'args']);
    // 2.2.47 (record `get-command-output`): the companion read of run_command, the tool's own schema.
    const output = CATALOG.require('get_command_output');
    expect([output.przedmiot, output.dzialanie, output.towarzyszy]).toEqual(['commands', 'read', 'run_command']);
    expect(operationClassOf(output)).toBe('read');
    expect(output.renderings).toEqual({ internal: [`${IMPLEMENTATION_TOOLS_SERVER}.get_command_output`] });
    expect(output.errorCodes).toEqual(['COMMAND_OUTPUT_NOT_AVAILABLE', 'INVALID_ARGUMENT']);
    expect(output.inputSchema).toBe(GET_COMMAND_OUTPUT_INPUT_SCHEMA);
  });

  it('[ac:ac-get-dependencies-zwraca-sha-commitu-k] get_dependencies returns the commit SHA of every committed unit it depends on, found by the engine\'s pair of trailers (`C4s-Workflow-Run` + `C4s-Step`) — not the commit of the same unit id of another run, nor the engine\'s own commits', async () => {
    const u1 = commitStepOf(w, RUN_ID, 'waves[0]/units[0]/unitCommit');
    // Another run's commit of a unit at the same instance path, made later.
    const foreign = commitStepOf(w, 'v0-to-v1', 'waves[0]/units[0]/unitCommit', 'src/foreign-u1.ts');
    const u2 = commitStepOf(w, RUN_ID, 'waves[1]/units[0]/unitCommit');
    // The engine's own commits of the run carry no unit's path.
    const close = commitStepOf(w, RUN_ID, 'close', 'src/close.ts');

    const { client } = await connect(w, pinAt('builder', 'waves[1]/units[1]/portions[0]/builder'));
    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body.units.map((u: { id: string; status: string; commit: string | null }) => [u.id, u.status, u.commit])).toEqual([
      ['u1', 'committed', u1],
      ['u2', 'committed', u2],
    ]);
    expect(JSON.stringify(r.body)).not.toContain(foreign);
    expect(JSON.stringify(r.body)).not.toContain(close);
    for (const sha of [u1, u2]) expect(sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('[ac:ac-get-unit-diff-po-move-code-file-pokaz] the run diff after move_code_file shows the file with status `renamed` and its old path in `from`, though the new path is not tracked yet — the diff the engine\'s get_run_diff answers the builder with, the run file left out', async () => {
    const { client } = await connect(w, builderPin);
    const moved = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/kept.ts' });
    expect(moved.isError).toBe(false);
    // The new path is untracked: git itself lists it as `??`.
    expect(git(w.root, 'status', '--porcelain', '--untracked-files=all')).toContain('?? src/lib/kept.ts');
    const r = await unitDiff(w.root, w.runs, w.head);
    expect(r.files).toEqual([{ path: 'src/lib/kept.ts', status: 'renamed', from: 'src/gone.ts', additions: 0, deletions: 0 }]);
    expect(r.diff).toContain('rename from src/gone.ts');
    expect(r.diff).toContain('rename to src/lib/kept.ts');
    // `path` finds it by either name.
    expect((await unitDiff(w.root, w.runs, w.head, { path: 'src/gone.ts' })).files).toEqual(r.files);
  });
});

// ── the code writes through the record store (M65 `gxaj90pk`, `vxbpjfo3`, `tu6rcgy4`) ──

registerCoreReactions();

const OBSERVED_NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };

/** The core reactions with every projection a no-op and the WS events collected. */
function observedCtx(events: WsEvent[]): CoreReactionContext {
  return {
    ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
    frontmatterIndexer: OBSERVED_NOOP,
    anchorInjectionFor: () => OBSERVED_NOOP,
    sectionIndexer: OBSERVED_NOOP,
    todosIndexer: OBSERVED_NOOP,
    linkIndexer: OBSERVED_NOOP,
    versionCapture: OBSERVED_NOOP,
    entityIndexer: OBSERVED_NOOP,
    releaseIndexer: OBSERVED_NOOP,
    sidebarReducer: OBSERVED_NOOP,
  };
}

type FileChanged = Extract<WsEvent, { kind: 'file:changed' }>;

describe('implementation-tools — the code writes go through the record store of the `sources` root (M65 gxaj90pk, vxbpjfo3, tu6rcgy4)', () => {
  let w: World;
  let runtime: FileWatchRuntime;
  let events: WsEvent[];
  let mount: ByteRecordMount;
  /** The M40 source of the `sources` root, for driving the `watcher` trigger by hand. */
  let sourcesSource: string;
  /** The `sources` root's facade (`zapis = nie`): read-only for the generic content operations. */
  let sourcesFacade: { readOnly: boolean; assertWritable(): void };
  /** The id of the `config.roots[]` entry of kind `sources`. */
  const CODE_ROOT_ID = 'code';

  beforeEach(async () => {
    // The repository's `.gitignore` ignores `dist/`: files there lie outside the root's namespace.
    w = world();
    runtime = new FileWatchRuntime({ fsEvents: false });
    const scoped = runtime.scoped('context:code-write#1');
    // 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`.
    const userRoots: Root[] = [
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: CODE_ROOT_ID, name: 'Code', dir: '.', kind: 'sources' },
    ];
    // 2.2.20 (M02 `l13model0`): a Codebase Capability Model, so the code kinds of its subjects are present.
    const registry = new RootRegistry(userRoots, { capabilities: capabilityModelOf(['sources', 'briefs', 'commands']) });
    const mounted = await mountRegistryRoots({ cwd: w.root, registry, userRoots, w: scoped });
    events = [];
    bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(scoped, observedCtx(events)), mounted.namespaceByRootId);
    mount = mounted.byteStoreByRootId.get(CODE_ROOT_ID)!;
    sourcesSource = mounted.sourceByRootId.get(CODE_ROOT_ID)!;
    expect(sourcesSource).toBe(`sources:${CODE_ROOT_ID}`);
    sourcesFacade = mounted.rootRuntimes.find((rt) => rt.root.id === CODE_ROOT_ID)!.pages;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime.close();
  });

  /** The builder's server over the context's byte store. */
  async function observedBuilder() {
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf(BUILDER_PIN),
      codeRoot: w.root,
      codeStore: mount,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: w.sources,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  const changedOf = (rel: string): FileChanged[] =>
    events.filter((e): e is FileChanged => e.kind === 'file:changed' && e.rootId === CODE_ROOT_ID && e.path === rel);

  it('[section:gxaj90pk] the context builds a byte record store for the `sources` root, over its directory, and asks namespace membership per path', () => {
    expect(mount.store.adapter.format).toBe('bytes');
    expect(mount.store.dir).toBe(path.resolve(w.root, '.'));
    expect(mount.inNamespace('src/a.ts')).toBe(true);
    expect(mount.inNamespace('dist/out.js')).toBe(false);
  });

  it('[ac:ac-zapis-pliku-przez-write-code-file-daj] a write through write_code_file gives exactly one file:changed — for a created file and for a replaced one; an unchanged write gives none', async () => {
    const client = await observedBuilder();
    const created = await call(client, 'write_code_file', { path: 'src/new.ts', content: 'export const n = 1;\n' });
    expect(created.body.status).toBe('created');
    expect(changedOf('src/new.ts')).toHaveLength(1);
    expect(changedOf('src/new.ts')[0]!.event).toBe('add');

    const replaced = await call(client, 'write_code_file', { path: 'src/new.ts', content: 'export const n = 2;\n', expectedHash: created.body.hash });
    expect(replaced.body.status).toBe('replaced');
    expect(changedOf('src/new.ts')).toHaveLength(2);
    expect(changedOf('src/new.ts')[1]!.event).toBe('change');

    // `unchanged` is decided before the primitive: identical bytes, no event.
    const same = await call(client, 'write_code_file', { path: 'src/new.ts', content: 'export const n = 2;\n' });
    expect(same.body.status).toBe('unchanged');
    expect(changedOf('src/new.ts')).toHaveLength(2);

    // smart_replace writes through the same primitive: one event per edit, none for `unchanged`.
    const edited = await call(client, 'smart_replace', { path: 'src/new.ts', textEdits: [{ find: 'n = 2', replaceWith: 'n = 3' }] });
    expect(edited.body.status).toBe('edited');
    expect(changedOf('src/new.ts')).toHaveLength(3);
    const again = await call(client, 'smart_replace', { path: 'src/new.ts', textEdits: [{ find: 'n = 3', replaceWith: 'n = 3' }] });
    expect(again.body.status).toBe('unchanged');
    expect(changedOf('src/new.ts')).toHaveLength(3);
  });

  it('[section:m02l13001] [section:l13slice0] the `zapis` flag gates only the generic content operations: the `sources` facade refuses ROOT_NOT_WRITABLE, while the code writes (admitted by the brief_implementation row, named by their module) land in the same root through the primitive, which does not read the flag', async () => {
    expect(sourcesFacade.readOnly).toBe(true);
    expect(() => sourcesFacade.assertWritable()).toThrow(expect.objectContaining({ code: 'ROOT_NOT_WRITABLE' }));
    const client = await observedBuilder();
    const created = await call(client, 'write_code_file', { path: 'src/gated.ts', content: 'export const g = 1;\n' });
    expect(created.isError).toBe(false);
    expect(created.body.status).toBe('created');
    const edited = await call(client, 'smart_replace', { path: 'src/gated.ts', textEdits: [{ find: 'g = 1', replaceWith: 'g = 2' }] });
    expect(edited.body.status).toBe('edited');
    const moved = await call(client, 'move_code_file', { from: 'src/gated.ts', to: 'src/moved.ts' });
    expect(moved.body.status).toBe('moved');
    expect(bytesOf(w, 'src/moved.ts').toString('utf8')).toBe('export const g = 2;\n');
    const deleted = await call(client, 'delete_code_file', { path: 'src/moved.ts' });
    expect(deleted.body.status).toBe('deleted');
    expect(fs.existsSync(path.join(w.root, 'src', 'moved.ts'))).toBe(false);
  });

  it('[ac:ac-zdarzenie-file-changed-po-write-code] the file:changed after write_code_file carries `origin: server`', async () => {
    const client = await observedBuilder();
    await call(client, 'write_code_file', { path: 'src/a.ts', content: 'export const a = 2;\n', expectedHash: sha(bytesOf(w, 'src/a.ts')) });
    expect(changedOf('src/a.ts')).toEqual([{ kind: 'file:changed', event: 'change', path: 'src/a.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
  });

  it('[ac:ac-hash-zwrocony-przez-write-code-file-r] the hash write_code_file returns equals the hash get_code_file returns for the file', async () => {
    const client = await observedBuilder();
    const created = await call(client, 'write_code_file', { path: 'src/h.ts', content: 'a\nb\n' });
    expect(created.body.hash).toBe(await readHash(w, 'src/h.ts'));
    // Also over the bytes the file's fidelity kept (CRLF + BOM).
    const crlf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\r\ny\r\n', 'utf8')]);
    fs.writeFileSync(path.join(w.root, 'src', 'win.ts'), crlf);
    const replaced = await call(client, 'write_code_file', { path: 'src/win.ts', content: 'x\nY\n', expectedHash: await readHash(w, 'src/win.ts') });
    expect(replaced.body.status).toBe('replaced');
    expect(replaced.body.hash).toBe(await readHash(w, 'src/win.ts'));
    const edited = await call(client, 'smart_replace', { path: 'src/win.ts', textEdits: [{ find: 'Y', replaceWith: 'Z' }] });
    expect(edited.body.hash).toBe(await readHash(w, 'src/win.ts'));
  });

  it('[ac:ac-write-code-file-pliku-ktory-pasuje-do] write_code_file of a file matching the root\'s .gitignore emits no file:changed — the file is written, without the reaction chain', async () => {
    const client = await observedBuilder();
    const spy = vi.spyOn(mount.store, 'write');
    const r = await call(client, 'write_code_file', { path: 'dist/out.js', content: 'built\n' });
    expect(r.isError).toBe(false);
    expect(r.body.status).toBe('created');
    expect(bytesOf(w, 'dist/out.js').toString('utf8')).toBe('built\n');
    expect(spy.mock.calls[0]![2]).toMatchObject({ chain: false, actor: 'agent', expectAbsent: true });
    expect(events.filter((e) => e.kind === 'file:changed')).toEqual([]);
    // A file of the namespace still runs the chain.
    await call(client, 'write_code_file', { path: 'src/in.ts', content: 'x\n' });
    expect(spy.mock.calls[1]![2]).not.toHaveProperty('chain');
    expect(changedOf('src/in.ts')).toHaveLength(1);
  });

  it('[section:tu6rcgy4] the primitive gets `expectAbsent` for a new file (a file created meanwhile is HASH_REQUIRED with its hash, not overwritten) and the read hash for an existing one, with the actor `agent`', async () => {
    const writer = new CodeWriter({ codeRoot: w.root, store: mount });
    const original = mount.store.write.bind(mount.store);
    // The racing writer: the file appears between the tool's look and the primitive's lock.
    vi.spyOn(mount.store, 'write').mockImplementationOnce(async (rel, record, opts) => {
      fs.writeFileSync(path.join(w.root, 'src', 'race.ts'), 'theirs\n');
      return await original(rel, record, opts);
    });
    const err = await writer.writeFile({ path: 'src/race.ts', content: 'mine\n' }).then(
      () => null,
      (e: unknown) => e as CodeWriteError,
    );
    expect(err).toBeInstanceOf(CodeWriteError);
    expect(err!.code).toBe('HASH_REQUIRED');
    expect(err!.data).toEqual({ path: 'src/race.ts', currentHash: sha('theirs\n') });
    expect(bytesOf(w, 'src/race.ts').toString('utf8')).toBe('theirs\n');

    // An existing file: the hash the tool read, and the actor `agent`.
    const spy = vi.spyOn(mount.store, 'write');
    const hash = sha(bytesOf(w, 'src/a.ts'));
    await writer.writeFile({ path: 'src/a.ts', content: 'export const a = 5;\n', expectedHash: hash });
    expect(spy.mock.calls.at(-1)![2]).toEqual({ expectedHash: hash, actor: 'agent' });

    // A change between the tool's read and the primitive (a command of run_command) is HASH_MISMATCH with the hash now.
    spy.mockImplementationOnce(async (rel, record, opts) => {
      fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'by a command\n');
      return await original(rel, record, opts);
    });
    const stale = await writer
      .writeFile({ path: 'src/a.ts', content: 'export const a = 6;\n', expectedHash: sha('export const a = 5;\n') })
      .then(
        () => null,
        (e: unknown) => e as CodeWriteError,
      );
    expect(stale!.code).toBe('HASH_MISMATCH');
    expect(stale!.data.currentHash).toBe(sha('by a command\n'));
    expect(bytesOf(w, 'src/a.ts').toString('utf8')).toBe('by a command\n');
  });

  it('[section:tu6rcgy4] smart_replace without expectedHash hands the primitive the hash it read and, on a conflict, reads again, matches again and retries — no change is lost; with expectedHash the conflict is HASH_MISMATCH', async () => {
    fs.writeFileSync(path.join(w.root, 'src', 'two.ts'), 'const a = 1;\nconst b = 1;\n');
    const writer = new CodeWriter({ codeRoot: w.root, store: mount });
    const original = mount.store.write.bind(mount.store);
    const spy = vi.spyOn(mount.store, 'write').mockImplementationOnce(async (rel, record, opts) => {
      // A parallel edit lands between this edit's read and its write.
      fs.writeFileSync(path.join(w.root, 'src', 'two.ts'), 'const a = 1;\nconst b = 2;\n');
      return await original(rel, record, opts);
    });
    const r = await writer.smartReplace({ path: 'src/two.ts', textEdits: [{ find: 'const a = 1;', replaceWith: 'const a = 2;' }] });
    expect(r.status).toBe('edited');
    expect(bytesOf(w, 'src/two.ts').toString('utf8')).toBe('const a = 2;\nconst b = 2;\n');
    expect(r.hash).toBe(sha('const a = 2;\nconst b = 2;\n'));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0]![2]).toEqual({ expectedHash: sha('const a = 1;\nconst b = 1;\n'), actor: 'agent' });
    expect(spy.mock.calls[1]![2]).toEqual({ expectedHash: sha('const a = 1;\nconst b = 2;\n'), actor: 'agent' });
    expect(changedOf('src/two.ts')).toHaveLength(1);

    // With `expectedHash` the agent declared the version it read: no retry.
    spy.mockImplementationOnce(async (rel, record, opts) => {
      fs.writeFileSync(path.join(w.root, 'src', 'two.ts'), 'const a = 2;\nconst b = 3;\n');
      return await original(rel, record, opts);
    });
    const err = await writer
      .smartReplace({ path: 'src/two.ts', textEdits: [{ find: 'const a = 2;', replaceWith: 'const a = 3;' }], expectedHash: r.hash })
      .then(
        () => null,
        (e: unknown) => e as CodeWriteError,
      );
    expect(err!.code).toBe('HASH_MISMATCH');
    expect(err!.data.currentHash).toBe(sha('const a = 2;\nconst b = 3;\n'));
    expect(bytesOf(w, 'src/two.ts').toString('utf8')).toBe('const a = 2;\nconst b = 3;\n');
  });

  it('[section:vxbpjfo3] the path handed to the primitive is spelled as the file lies on disk (on a case-insensitive file system); a new file keeps its name', async () => {
    const writer = new CodeWriter({ codeRoot: w.root, store: mount });
    const spy = vi.spyOn(mount.store, 'write');
    const caseInsensitive = fs.existsSync(path.join(w.root, 'SRC', 'A.TS'));
    if (caseInsensitive) {
      const r = await writer.writeFile({ path: 'SRC/A.ts', content: 'export const a = 7;\n', expectedHash: sha(bytesOf(w, 'src/a.ts')) });
      expect(r).toMatchObject({ path: 'src/a.ts', status: 'replaced' });
      expect(spy.mock.calls[0]![0]).toBe('src/a.ts');
      expect(changedOf('src/a.ts')).toHaveLength(1);
      const e = await writer.smartReplace({ path: 'Src/a.TS', textEdits: [{ find: '7', replaceWith: '8' }] });
      expect(e.path).toBe('src/a.ts');
      expect(spy.mock.calls[1]![0]).toBe('src/a.ts');
    } else {
      // Case-sensitive: `SRC/A.ts` is another file, created under its own name.
      const r = await writer.writeFile({ path: 'SRC/A.ts', content: 'x\n' });
      expect(r).toMatchObject({ path: 'SRC/A.ts', status: 'created' });
      expect(spy.mock.calls[0]![0]).toBe('SRC/A.ts');
    }
    // A new file in an existing directory keeps the name it was given.
    const n = await writer.writeFile({ path: 'src/NewOne.ts', content: 'n\n' });
    expect(n.path).toBe('src/NewOne.ts');
  });

  it('[ac:ac-zdarzenie-file-changed-po-delete-code] the file:changed after delete_code_file carries `origin: server`; deleting a missing file gives no event', async () => {
    const client = await observedBuilder();
    const spy = vi.spyOn(mount.store, 'remove');
    const r = await call(client, 'delete_code_file', { path: 'src/a.ts' });
    expect(r.body.status).toBe('deleted');
    expect(spy.mock.calls[0]).toEqual(['src/a.ts', { actor: 'agent' }]);
    expect(changedOf('src/a.ts')).toEqual([{ kind: 'file:changed', event: 'unlink', path: 'src/a.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
    const again = await call(client, 'delete_code_file', { path: 'src/a.ts' });
    expect(again.body.status).toBe('unchanged');
    expect(changedOf('src/a.ts')).toHaveLength(1);
  });

  it('[section:vxbpjfo3] move_code_file goes through the primitive with the source\'s hash and the actor `agent`: `unlink` on the old path and `add` on the new, both of origin `server`; a file outside the namespace moves without the chain', async () => {
    const client = await observedBuilder();
    const spy = vi.spyOn(mount.store, 'move');
    const hash = sha(bytesOf(w, 'src/gone.ts'));
    const r = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/gone.ts' });
    expect(r.body).toMatchObject({ from: 'src/gone.ts', to: 'src/lib/gone.ts', status: 'moved', hash });
    expect(spy.mock.calls[0]).toEqual(['src/gone.ts', 'src/lib/gone.ts', { expectedHash: hash, actor: 'agent' }]);
    expect(changedOf('src/gone.ts')).toEqual([{ kind: 'file:changed', event: 'unlink', path: 'src/gone.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
    expect(changedOf('src/lib/gone.ts')).toEqual([{ kind: 'file:changed', event: 'add', path: 'src/lib/gone.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);

    fs.mkdirSync(path.join(w.root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(w.root, 'dist', 'a.js'), 'built\n');
    const out = await call(client, 'move_code_file', { from: 'dist/a.js', to: 'dist/b.js' });
    expect(out.body.status).toBe('moved');
    expect(spy.mock.calls[1]![2]).toMatchObject({ chain: false, actor: 'agent' });
    expect(events.filter((e) => e.kind === 'file:changed' && e.path.startsWith('dist/'))).toEqual([]);
  });

  it('[ac:ac-move-code-file-zmieniajace-tylko-wiel] move_code_file changing only the letter case of a file name succeeds, through the primitive', async () => {
    const client = await observedBuilder();
    const bytes = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'move_code_file', { from: 'src/a.ts', to: 'src/A.ts' });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ from: 'src/a.ts', to: 'src/A.ts', status: 'moved', hash: sha(bytes) });
    const names = fs.readdirSync(path.join(w.root, 'src'));
    expect(names).toContain('A.ts');
    expect(names).not.toContain('a.ts');
    expect(changedOf('src/A.ts')).toEqual([{ kind: 'file:changed', event: 'add', path: 'src/A.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
  });

  it('move_code_file onto the source itself is refused CODE_PATH_EXISTS with the file\'s hash, moves nothing and gives no event', async () => {
    const client = await observedBuilder();
    const spy = vi.spyOn(mount.store, 'move');
    const bytes = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'move_code_file', { from: 'src/a.ts', to: 'src/a.ts' });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('CODE_PATH_EXISTS');
    expect(r.body.currentHash).toBe(sha(bytes));
    expect(spy).not.toHaveBeenCalled();
    expect(bytesOf(w, 'src/a.ts').equals(bytes)).toBe(true);
    expect(changedOf('src/a.ts')).toEqual([]);
  });

  it('[section:gxaj90pk] move_code_file between the namespace and a .gitignore\'d path runs the chain on both paths — the primitive has one chain setting for the two — so the ignored path gets its event too', async () => {
    const client = await observedBuilder();
    const spy = vi.spyOn(mount.store, 'move');
    const bytes = bytesOf(w, 'src/a.ts');
    const r = await call(client, 'move_code_file', { from: 'src/a.ts', to: 'dist/a.ts' });
    expect(r.body).toMatchObject({ from: 'src/a.ts', to: 'dist/a.ts', status: 'moved', hash: sha(bytes) });
    expect(spy.mock.calls[0]![2]).not.toHaveProperty('chain');
    expect(changedOf('src/a.ts')).toEqual([{ kind: 'file:changed', event: 'unlink', path: 'src/a.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
    expect(changedOf('dist/a.ts')).toEqual([{ kind: 'file:changed', event: 'add', path: 'dist/a.ts', rootId: CODE_ROOT_ID, origin: 'server' }]);
  });

  it('[ac:ac-plik-zmieniony-przez-komende-uruchomi] a file changed by a command run with run_command gives file:changed with `origin: external` — run_command marks no origin (M40 j37qjvvh, M68 wypp1r43)', async () => {
    setRunSettings(w, { commands: [{ id: 'touch', kind: 'other', run: "printf 'by a command\\n' > src/a.ts", timeoutSeconds: 30 }] });
    const client = await observedBuilder();
    const r = await call(client, 'run_command', { id: 'touch' });
    expect(r.body).toMatchObject({ exitCode: 0, passed: true });
    expect(bytesOf(w, 'src/a.ts').toString('utf8')).toBe('by a command\n');
    // The `watcher` trigger, driven by hand (no fs provider in this rig).
    await runtime.flush('context:code-write#1', sourcesSource, 'src/a.ts', 'change');
    expect(changedOf('src/a.ts')).toEqual([{ kind: 'file:changed', event: 'change', path: 'src/a.ts', rootId: CODE_ROOT_ID, origin: 'external' }]);
  });

  it('keeps the permission bits of a replaced file', async () => {
    const script = path.join(w.root, 'run.sh');
    fs.writeFileSync(script, '#!/bin/sh\necho a\n');
    fs.chmodSync(script, 0o755);
    const writer = new CodeWriter({ codeRoot: w.root, store: mount });
    await writer.writeFile({ path: 'run.sh', content: '#!/bin/sh\necho b\n', expectedHash: sha(fs.readFileSync(script)) });
    expect(fs.statSync(script).mode & 0o777).toBe(0o755);
  });
});
