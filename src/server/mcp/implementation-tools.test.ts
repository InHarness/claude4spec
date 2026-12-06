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
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  buildImplementationToolsServer,
  IMPLEMENTATION_TOOLS,
  IMPLEMENTATION_TOOLS_BY_ROLE,
  IMPLEMENTATION_TOOLS_SERVER,
  implementationToolsForRole,
  implementationSources,
  type ImplementationBriefInput,
  type ImplementationSpecSources,
} from './implementation-tools.js';
import type { RootRegistry } from '../roots/registry.js';
import type { SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { PATCH_TOOL_RECORDS } from '../../../tests/helpers/patch-tool-records.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeWriteError, CodeWriter } from '../implementations/code-write.js';
import { unitDiff } from '../implementations/unit-diff.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW, BRIEF_INPUT_KIND } from '../implementations/workflow.js';
import {
  newWorkflowRunFile,
  readWorkflowRunFile,
  serializeWorkflowRunFile,
  workflowRunAbsPath,
  workflowRunRelPath,
  writeWorkflowRunFile,
  type WorkflowRunsRoot,
} from '../workflows/run-file.js';
import { commitScopePaths, scopeSnapshot } from '../workflows/posture.js';
import { NO_CHANGES, PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import type { WorkflowStartContext } from '../workflows/declaration.js';
import {
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  WORKFLOW_RUNS_KIND,
  workflowStepsInOrder,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepPin,
  type WorkflowStepStatus,
} from '../../shared/workflow-runs.js';

const READ_HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: true, openWorldHint: null };

/** mcp-tool `implementation-tools-*` the server keeps at 2.1.115, verbatim from the records (2.1.106 where the record changed). */
const RECORDS: Record<string, WriteToolRecord> = {
  'implementation-tools-get-brief': {
    server: 'implementation-tools',
    name: 'get_brief',
    // 2.1.121 — the brief of this project's briefs.
    description: "Read the brief this implementation turns into a plan, from this project's briefs. Takes no arguments.",
    params: [],
    hints: READ_HINTS,
  },
  'implementation-tools-get-dependencies': {
    server: 'implementation-tools',
    name: 'get_dependencies',
    // 2.1.106 — the record names the commit SHA of a committed unit.
    description:
      'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.',
    params: [],
    hints: READ_HINTS,
  },
  // 2.1.106 — the builder's code changes (M65 `qcaf58bk`), verbatim from the records.
  'implementation-tools-write-code-file': {
    server: 'implementation-tools',
    name: 'write_code_file',
    description:
      "Create or overwrite one text file of this project's code. `path` is relative to the code root; an absolute path inside the root works too. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.",
    params: [
      { name: 'path', type: 'string', required: true, description: 'File path relative to the code root, or an absolute path inside it.' },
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
      "Change part of one text file of this project's code by literal find-and-replace edits, applied all or none. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.",
    params: [
      { name: 'path', type: 'string', required: true, description: 'File path relative to the code root, or an absolute path inside it. The file must exist.' },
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
      "Move or rename one file of this project's code, text or binary. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, so check imports near the moved file yourself. Nothing is committed.",
    params: [
      { name: 'from', type: 'string', required: true, description: 'Current file path relative to the code root, or an absolute path inside it.' },
      { name: 'to', type: 'string', required: true, description: 'New file path relative to the code root, or an absolute path inside it.' },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  'implementation-tools-delete-code-file': {
    server: 'implementation-tools',
    name: 'delete_code_file',
    description:
      "Delete one file of this project's code, text or binary. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed. Nothing is committed.",
    params: [
      { name: 'path', type: 'string', required: true, description: 'File path relative to the code root, or an absolute path inside it.' },
    ],
    hints: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  // 2.1.121 (M21 `mb8v7ra9`) — the rendering of `mark_brief_implemented`.
  'implementation-tools-mark-brief-implemented': {
    server: 'implementation-tools',
    name: 'mark_brief_implemented',
    description:
      'Mark the brief of this codebase as implemented once the whole brief is realised; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place — a brief realised in part stays pending, and your step report says why.',
    params: [
      { name: 'path', type: 'string', required: true, description: "Path of the brief within this codebase's briefs root, as the run was started with." },
    ],
    hints: { readOnlyHint: null, destructiveHint: null, idempotentHint: null, openWorldHint: null },
  },
  // 2.1.121 (M23 `m23mcp01`) — the builder's deviation, filed to a declared spec project.
  'implementation-tools-create-patch': PATCH_TOOL_RECORDS['implementation-tools-create-patch']!,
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
const BRIEF: ImplementationBriefInput = { projectId: 'code', path: 'v1-to-v2.md' };
/** The run's id: the brief's file name without `.md`. */
const RUN_ID = 'v1-to-v2';
/** The directory of the `workflow-runs` root, relative to the project directory. */
const RUNS_DIR = '.claude4spec/workflow-runs';

/** A unit of the plan as the engine keeps it: a step with the fields `goal`, `dependsOn`, `read` and one part. */
function unit(id: string, title: string, goal: string, dependsOn: string[], status: WorkflowStepStatus, baseSha: string | null): WorkflowStep {
  return {
    id,
    title,
    fields: { goal, dependsOn, read: [] },
    parts: [{ id: 'p1', status: status === 'committed' ? 'done' : 'pending', fields: { scope: 'all' } }],
    status,
    round: status === 'pending' ? 0 : 1,
    baseSha: status === 'pending' ? null : baseSha,
    result: null,
    findings: [],
  };
}

/** A run of `brief-implementation`: wave w1 (u1 committed), wave w2 (u2 writing; u3 pending, depending on u1 and u2). */
function runFile(baseSha: string): WorkflowRunFile {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: BRIEF_IMPLEMENTATION_WORKFLOW.workflow.name,
    input: BRIEF_INPUT,
    createdBy: 'user',
    baseSha,
    settings: {},
  });
  file.steps = [
    { id: 'w1', title: 'Data', fields: {}, steps: [unit('u1', 'Store', 'The store exists.', [], 'committed', baseSha)] },
    {
      id: 'w2',
      title: 'Tools',
      fields: {},
      steps: [
        unit('u2', 'Tools', 'The tools read the store.', ['u1'], 'writing', baseSha),
        unit('u3', 'Later', 'Comes later.', ['u1', 'u2'], 'pending', null),
      ],
    },
  ];
  return file;
}

/** A fake read of the project's briefs. */
function fakeSources(): ImplementationSpecSources & { briefReads: ImplementationBriefInput[] } {
  const briefReads: ImplementationBriefInput[] = [];
  return {
    briefReads,
    readBrief: async (ref) => {
      briefReads.push(ref);
      return { body: '# Brief v1 → v2\n\nBuild the tools.\n', origin: { spec: 'app-spec', from: 'v1', to: 'v2' } };
    },
  };
}

/** The roles without a unit: the planner and the auditor (the whole assessment). */
const UNITLESS = new Set(['planner', 'auditor']);
const ALL_ROLES = ['planner', 'builder', 'verifier', 'reviewer', 'auditor'] as const;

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

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
}

const declared = (server: { tools: readonly { name: string }[] }, name: string) =>
  server.tools.find((t) => t.name === name) as Parameters<typeof expectToolMatchesToolRecord>[0];

const fileText = (w: World) => fs.readFileSync(workflowRunAbsPath(w.runs, RUN_ID), 'utf8');

/** Sets the status of step `stepId` in the world's run file, as the loop would. */
function setStepStatus(w: World, stepId: string, status: WorkflowStepStatus): void {
  const file = readWorkflowRunFile(w.runs, RUN_ID)!;
  workflowStepsInOrder(file.steps).find((s) => s.id === stepId)!.status = status;
  writeWorkflowRunFile(w.runs, file);
}

/** An engine-style commit of step `stepId` of run `runId` (its two trailers); returns its SHA. */
function commitStepOf(w: World, runId: string, stepId: string, file = `src/${runId}-${stepId}.ts`): string {
  fs.writeFileSync(path.join(w.root, file), `export const step = '${stepId}';\n`);
  git(w.root, 'add', '--', file);
  git(w.root, 'commit', '-q', '-m', `Step ${stepId}\n\n${TRAILER_WORKFLOW_RUN}: ${runId}\n${TRAILER_STEP}: ${stepId}`);
  return git(w.root, 'rev-parse', 'HEAD').trim();
}

// ── the server ────────────────────────────────────────────────────────────────

describe('implementation-tools — the server mounted per the step pin\'s role (M65 1zgve19j, 2.1.115)', () => {
  it('each role mounts its own tools on the server `implementation-tools`; the names are the records\'', async () => {
    expect(IMPLEMENTATION_TOOLS_SERVER).toBe('implementation-tools');
    const w = world();
    const all = new Set<string>();
    for (const role of ALL_ROLES) {
      const { client, server } = await connect(w, { role, ...(UNITLESS.has(role) ? {} : { stepId: 'u2' }) });
      expect(server.tools.map((t) => t.name)).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
      IMPLEMENTATION_TOOLS_BY_ROLE[role].forEach((n) => all.add(n));
    }
    expect([...all].sort()).toEqual(Object.values(RECORDS).map((r) => r.name).sort());
    expect([...all].sort()).toEqual([...IMPLEMENTATION_TOOLS].sort());
    // The planner and the auditor read the brief; the writing role changes code and files patches;
    // the verifier and the reviewer get no role-specific tool.
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.planner).toEqual(['get_brief']);
    for (const role of ['builder', 'verifier', 'reviewer'] as const) expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).not.toContain('get_brief');
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file', 'create_patch']) {
      expect(IMPLEMENTATION_TOOLS_BY_ROLE.builder).toContain(name);
      for (const role of ['planner', 'verifier', 'reviewer', 'auditor'] as const) expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).not.toContain(name);
    }
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.verifier).toEqual(['get_dependencies']);
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.reviewer).toEqual(['get_dependencies']);
    // 2.1.121 (M65 `1zgve19j`): the auditor alone rules on the whole and sets the brief's flag.
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.auditor).toEqual(['get_brief', 'mark_brief_implemented']);
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).not.toContain('mark_brief_implemented');
    }
    // A role this workflow does not have mounts nothing.
    expect(implementationToolsForRole('executor')).toEqual([]);
  });

  it('2.1.115: the loop\'s own tools are the engine\'s — get_my_unit, get_implementation_overview, get_unit_diff, submit_result and validate_plan are on no role of this server', async () => {
    const removed = ['get_my_unit', 'get_implementation_overview', 'get_unit_diff', 'submit_result', 'validate_plan'];
    for (const name of removed) expect(IMPLEMENTATION_TOOLS as readonly string[]).not.toContain(name);
    const w = world();
    for (const role of ALL_ROLES) {
      const { client } = await connect(w, { role, ...(UNITLESS.has(role) ? {} : { stepId: 'u2' }) });
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of removed) expect(names, `${role}: ${name}`).not.toContain(name);
    }
  });

  it('[section:u8q0d4zj] the step pin names the run by `<id>.json` in the `workflow-runs` root: another path, or a run that does not exist, is WORKFLOW_RUN_NOT_FOUND; a step the run does not have PIN_INVALID', async () => {
    const w = world();
    for (const runPath of ['src/a.ts', '.claude4spec/workflow-runs/v1-to-v2.json', 'nope.json']) {
      const { client } = await connect(w, { runPath, role: 'builder', stepId: 'u2' });
      const r = await call(client, 'get_dependencies');
      expect(r.isError, runPath).toBe(true);
      expect(r.body.code, runPath).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
    const { client: stray } = await connect(w, { role: 'builder', stepId: 'nope' });
    expect((await call(stray, 'get_dependencies')).body.code).toBe('PIN_INVALID');
  });

  it('[section:u8q0d4zj] the run file is read from the root the registry resolves by kind, wherever its directory lies — never from a literal path', async () => {
    const w = world(fakeSources(), 'records/runs');
    expect(fs.existsSync(path.join(w.root, '.claude4spec'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'records', 'runs', `${RUN_ID}.json`))).toBe(true);

    const { client } = await connect(w, { role: 'reviewer', stepId: 'u2' });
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

describe('implementation-tools — mark_brief_implemented (2.1.121, M21 `mb8v7ra9`)', () => {
  it('[entity:implementation-tools-mark-brief-implemented] [ac:ac-podwatek-roli-auditor-przebiegu-brief] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-podwatek-roli-planner-builder-verifie] the record\'s name, description and `path` param; sets `implemented: true` in this project\'s briefs and answers without echoing the brief; auditor only; no briefs → BRIEF_NOT_FOUND', async () => {
    const w = world();
    const calls: unknown[] = [];
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf({ role: 'auditor' }),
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

    // The auditor's catalog: `mark_brief_implemented` and `get_brief`.
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['get_brief', 'mark_brief_implemented']);

    // Without the project's briefs the tool refuses.
    const { client: bare } = await connect(w, { role: 'auditor' });
    const refused = await call(bare, 'mark_brief_implemented', { path: 'v1-to-v2.md' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('BRIEF_NOT_FOUND');

    // Not mounted for the other roles.
    for (const pin of [
      { role: 'planner' },
      { role: 'builder', stepId: 'u2', partId: 'p1' },
      { role: 'verifier', stepId: 'u2' },
      { role: 'reviewer', stepId: 'u2' },
    ] as TestPin[]) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name)).not.toContain('mark_brief_implemented');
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
      pin: pinOf({ role: 'builder', stepId: 'u2', partId: 'p1' }),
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

    // Not mounted for the other roles.
    for (const pin of [{ role: 'planner' }, { role: 'verifier', stepId: 'u2' }, { role: 'reviewer', stepId: 'u2' }, { role: 'auditor' }] as TestPin[]) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name)).not.toContain('create_patch');
    }
  });

  it('[ac:ac-patch-utworzony-narzedziem-create-pat] the production source writes through M64\'s gate into the spec project: an undeclared project is SPEC_PROJECT_NOT_DECLARED', async () => {
    const w = world();
    const none: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readSpecProjects: () => [],
      workspaceProjects: () => [],
      states: () => new Map(),
      readyName: () => null,
      capabilitiesOfCopy: () => null,
      withReleasedSource: async () => ({ state: null }) as never,
    };
    const server = buildImplementationToolsServer({
      threadId: 't1',
      pin: pinOf({ role: 'builder', stepId: 'u2', partId: 'p1' }),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: implementationSources({ briefs: { getBrief: async () => Promise.reject(new Error('unused')) }, specProjects: none }),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(st);
    await client.connect(ct);
    const refused = await call(client, 'create_patch', { specProject: 'app-spec', release: '2.1.120', desc: 'x', body: 'b' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');
  });
});

describe('implementation-tools — the reads (mcp-tool records)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('[entity:implementation-tools-get-brief] get_brief: the record\'s name, description, no params, readOnly + idempotent hints — the brief of the pinned run\'s `input` in this project\'s briefs, returned as its body with its optional `origin`; planner and auditor only', async () => {
    const { client, server } = await connect(w, { role: 'planner' });
    expectToolMatchesToolRecord(declared(server, 'get_brief'), RECORDS['implementation-tools-get-brief']!);

    const r = await call(client, 'get_brief');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ body: '# Brief v1 → v2\n\nBuild the tools.\n', origin: { spec: 'app-spec', from: 'v1', to: 'v2' } });
    expect(w.sources.briefReads).toEqual([BRIEF]);

    // 2.1.121 (spec-operation `get-brief`): the production source reads this project's briefs —
    // no spec project is asked; a brief from a conversation has no origin.
    const asked: string[] = [];
    const own = buildImplementationToolsServer({
      threadId: 't9',
      pin: pinOf({ role: 'auditor' }),
      codeRoot: w.root,
      projectDir: w.root,
      roots: w.roots,
      projectId: 'code',
      sources: implementationSources({
        briefs: {
          getBrief: async (p: string) => {
            asked.push(p);
            return { path: p, frontmatter: { type: 'brief', generated_at: '2026-12-01T00:00:00.000Z' }, body: '# Own brief\n', content: '', hash: 'h' };
          },
        },
      }),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const c2 = new Client({ name: 'test-client', version: '0.0.0' });
    await own.server.connect(st);
    await c2.connect(ct);
    expect((await call(c2, 'get_brief')).body).toEqual({ body: '# Own brief\n', origin: null });
    expect(asked).toEqual(['v1-to-v2.md']);

    // Not mounted for a role with a unit.
    for (const pin of [
      { role: 'builder', stepId: 'u2', partId: 'p1' },
      { role: 'verifier', stepId: 'u2' },
      { role: 'reviewer', stepId: 'u2' },
    ] as TestPin[]) {
      const { client: other } = await connect(w, pin);
      expect((await other.listTools()).tools.map((t) => t.name)).not.toContain('get_brief');
    }
  });

  it('[entity:implementation-tools-get-dependencies] get_dependencies: the record\'s name, description, no params, readOnly + idempotent hints — `units[]` of the pinned step\'s `dependsOn` with id, title, goal, status and `commit` (the SHA of a committed unit, found by the engine\'s trailers; null otherwise); a pin without a step PIN_MISSING', async () => {
    const { client, server } = await connect(w, { role: 'verifier', stepId: 'u3' });
    expectToolMatchesToolRecord(declared(server, 'get_dependencies'), RECORDS['implementation-tools-get-dependencies']!);
    const u1Commit = commitStepOf(w, RUN_ID, 'u1');

    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      units: [
        { id: 'u1', title: 'Store', goal: 'The store exists.', status: 'committed', commit: u1Commit },
        { id: 'u2', title: 'Tools', goal: 'The tools read the store.', status: 'writing', commit: null },
      ],
    });

    const { client: first } = await connect(w, { role: 'builder', stepId: 'u1', partId: 'p1' });
    expect((await call(first, 'get_dependencies')).body).toEqual({ units: [] });

    const { client: noUnit } = await connect(w, { role: 'builder' });
    const refused = await call(noUnit, 'get_dependencies');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('PIN_MISSING');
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

const builder = (w: World) => connect(w, { role: 'builder', stepId: 'u2', partId: 'p1' });

describe('implementation-tools — the builder\'s code changes (mcp-tool records, 2.1.106)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('[entity:implementation-tools-write-code-file] write_code_file: the record\'s name, description, `path` + `content` required and `expectedHash` optional, hints readOnly false / destructive / idempotent / closed world — `{ path, status, hash, totalLines, changedRanges }`: created with its directories, replaced with the hash get_code_file gave, line endings, BOM and final newline of the file kept; nothing committed, the index untouched; builder only', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'write_code_file'), RECORDS['implementation-tools-write-code-file']!);
    const before = gitState(w);

    // Created, with the missing directories; `./` and backslashes are normalized.
    const created = await call(client, 'write_code_file', { path: '.\\src\\deep\\new.ts', content: 'export const n = 1;\nexport const m = 2;\n' });
    expect(created.isError).toBe(false);
    expect(Object.keys(created.body).sort()).toEqual(['changedRanges', 'hash', 'path', 'status', 'totalLines']);
    expect(created.body).toEqual({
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

    // Mounted for the builder alone.
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      const { client: other } = await connect(w, { role, ...(role === 'planner' ? {} : { stepId: 'u2' }) });
      expect((await other.listTools()).tools.map((t) => t.name), role).not.toContain('write_code_file');
    }
  });

  it('[entity:implementation-tools-move-code-file] move_code_file: the record\'s name, description, `from` + `to` required, hints readOnly false / destructive / not idempotent / closed world — `{ from, to, status: moved, hash, references }` with the target directories created, binary files moved too, a missing source CODE_PATH_NOT_FOUND with the nearest paths, a case-only rename of the same file allowed; nothing committed, the index untouched', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'move_code_file'), RECORDS['implementation-tools-move-code-file']!);
    const before = gitState(w);
    const goneBytes = bytesOf(w, 'src/gone.ts');

    const moved = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/deep/gone.ts' });
    expect(moved.isError).toBe(false);
    expect(Object.keys(moved.body).sort()).toEqual(['from', 'hash', 'references', 'status', 'to']);
    expect(moved.body).toMatchObject({ from: 'src/gone.ts', to: 'src/lib/deep/gone.ts', status: 'moved', hash: sha(goneBytes) });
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

  it('[entity:implementation-tools-delete-code-file] delete_code_file: the record\'s name, description, `path` required, hints readOnly false / destructive / idempotent / closed world — `{ path, status: deleted, references }` (`references` as `{ files[{ path, lines }], total, truncated }`), binary files deleted too; nothing committed, the index untouched', async () => {
    const { client, server } = await builder(w);
    expectToolMatchesToolRecord(declared(server, 'delete_code_file'), RECORDS['implementation-tools-delete-code-file']!);
    fs.writeFileSync(path.join(w.root, 'src', 'index.ts'), "// re-exports\nexport * from 'src/gone';\n");
    const before = gitState(w);

    const deleted = await call(client, 'delete_code_file', { path: 'src/gone.ts' });
    expect(deleted.isError).toBe(false);
    expect(deleted.body).toEqual({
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
    expect(r.body).toEqual({ path: 'src/a.ts', status: 'unchanged', hash: sha(was), totalLines: 1, changedRanges: [] });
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
      expect(r.body.scope.exclusions, p).toEqual(['.git/**', '**/.git/**', '**/.claude4spec/**', '**/node_modules/**']);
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
    const writer = new CodeWriter({ codeRoot: dir });
    // The racing writer: the target appears between the check and the move (while the target directory is made).
    const mkdir = fs.promises.mkdir.bind(fs.promises);
    vi.spyOn(fs.promises, 'mkdir').mockImplementation((async (p: fs.PathLike, opts?: fs.MakeDirectoryOptions) => {
      const out = await mkdir(p, { ...opts, recursive: true });
      if (path.resolve(String(p)) === path.dirname(target)) fs.writeFileSync(target, 'theirs\n');
      return out;
    }) as typeof fs.promises.mkdir);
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

  it('[entity:implementation-tools-smart-replace] smart_replace: the record\'s name, description, `path` + `textEdits` required, `match` (smart | literal, default smart) and `expectedHash` optional, hints readOnly false / destructive / not idempotent / closed world — `{ path, status, hash, totalLines, replacements, edits }` with `matchedBy`, the line ranges and, on a tolerant level, `matchedText`; nothing committed, the index untouched; builder only', async () => {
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
    expect(Object.keys(r.body).sort()).toEqual(['edits', 'hash', 'path', 'replacements', 'status', 'totalLines']);
    expect(r.body).toEqual({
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
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      const { client: other } = await connect(w, { role, ...(role === 'planner' ? {} : { stepId: 'u2' }) });
      expect((await other.listTools()).tools.map((t) => t.name), role).not.toContain('smart_replace');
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

describe('implementation-tools — the role posture (2.1.106, M65 1zgve19j, iwlvtnj7)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  const builderPin: TestPin = { role: 'builder', stepId: 'u2', partId: 'p1' };

  /**
   * The engine's registration of the builder's sub-thread, as the loop makes it
   * before the thread exists: the declaration `brief-implementation`, its
   * writing role and the snapshot of the commit scope (the run file left out).
   */
  async function registerBuilder(store: PendingWorkflowResults): Promise<string> {
    const decl = BRIEF_IMPLEMENTATION_WORKFLOW;
    const role = decl.roles.find((r) => r.name === 'builder')!;
    const ctx = { projectId: 'code', projectDir: w.root, roots: w.roots, repoRoot: w.root, input: BRIEF_INPUT } as unknown as WorkflowStartContext;
    const scope = commitScopePaths(decl, ctx, RUN_ID);
    const takeSnapshot = () => scopeSnapshot(scope, w.root);
    const pin = pinOf(builderPin);
    const key = workflowPinKey(w.root, pin);
    store.register(key, { decl, role, ctx, pin, snapshot: await takeSnapshot(), takeSnapshot });
    return key;
  }

  it('[ac:ac-watek-roli-planner-verifier-albo-revi] the thread of a planner, verifier or reviewer has no write_code_file in its catalog, and a call of it finds no tool', async () => {
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      const { client } = await connect(w, { role, ...(role === 'planner' ? {} : { stepId: 'u2' }) });
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names, role).not.toContain('write_code_file');
      const res = await client.callTool({ name: 'write_code_file', arguments: { path: 'src/x.ts', content: 'x\n' } }).catch((err: unknown) => ({ isError: true, err }));
      expect((res as { isError?: boolean }).isError, role).toBe(true);
      expect(fs.existsSync(path.join(w.root, 'src', 'x.ts')), role).toBe(false);
    }
    // The builder's catalog has it.
    const { client: builder } = await connect(w, builderPin);
    expect((await builder.listTools()).tools.map((t) => t.name)).toContain('write_code_file');
  });

  it('[ac:ac-get-dependencies-zwraca-sha-commitu-k] get_dependencies returns the commit SHA of every committed unit it depends on, found by the engine\'s pair of trailers (`C4s-Workflow-Run` + `C4s-Step`) — not the commit of the same unit id of another run, nor the engine\'s own commits', async () => {
    const u1 = commitStepOf(w, RUN_ID, 'u1');
    // Another run's commit of a unit with the same id, made later.
    const foreign = commitStepOf(w, 'v0-to-v1', 'u1', 'src/foreign-u1.ts');
    setStepStatus(w, 'u2', 'committed');
    const u2 = commitStepOf(w, RUN_ID, 'u2');
    // The engine's own commits of the run carry no unit id.
    const close = commitStepOf(w, RUN_ID, 'close', 'src/close.ts');

    const { client } = await connect(w, { role: 'builder', stepId: 'u3', partId: 'p1' });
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

  it('[ac:ac-submit-result-buildera-bez-zmian-drze] submit_result of a builder with `status: finished` and no change of the commit scope in the role thread refuses NO_CHANGES — a change of the run file alone does not count (the engine\'s submit_result, M66)', async () => {
    const store = new PendingWorkflowResults();
    const key = await registerBuilder(store);
    // The loop's own file moving is not the builder's change.
    setStepStatus(w, 'u3', 'writing');

    await expect(submitWorkflowResult('thread-b', key, { status: 'finished', deviations: [] }, {}, store)).rejects.toMatchObject({
      code: NO_CHANGES,
      hint: expect.stringContaining('confirmNoChanges: true'),
    });
    expect(store.has('thread-b')).toBe(false);

    // `stopped-early` is not refused; a change made in the thread lifts the refusal.
    await expect(submitWorkflowResult('thread-c', key, { status: 'stopped-early' }, {}, store)).resolves.toEqual({ accepted: true });
    const { client } = await connect(w, builderPin, 'thread-b');
    expect((await call(client, 'write_code_file', { path: 'src/made.ts', content: 'export const made = 1;\n' })).isError).toBe(false);
    await expect(submitWorkflowResult('thread-b', key, { status: 'finished', deviations: [] }, {}, store)).resolves.toEqual({ accepted: true });
    expect(store.take('thread-b')).toMatchObject({ role: 'builder' });
  });

  it('[ac:ac-submit-result-buildera-bez-zmian-drze-2] submit_result of a builder with no change of the commit scope in the role thread and `confirmNoChanges: true` is accepted (the engine\'s submit_result, M66)', async () => {
    const store = new PendingWorkflowResults();
    const key = await registerBuilder(store);
    await expect(submitWorkflowResult('thread-b', key, { status: 'finished', deviations: [] }, {}, store)).rejects.toMatchObject({ code: NO_CHANGES });
    await expect(
      submitWorkflowResult('thread-b', key, { status: 'finished', deviations: [] }, { confirmNoChanges: true }, store),
    ).resolves.toEqual({ accepted: true });
    expect(store.take('thread-b')).toMatchObject({ role: 'builder' });
  });
});
