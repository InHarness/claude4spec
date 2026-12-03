/**
 * 2.1.103 — M65 (Brief Implementation): the `implementation-tools` server
 * (M65 L3 `g6kq8zug`, `1zgve19j`; L10 `iyzsanl9` — the pending role result):
 * the seven mcp-tool records verbatim, the mount per pinned role, and each
 * tool's logic over a real git repository holding an implementation file.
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
  IMPLEMENTATION_TOOLS_BY_ROLE,
  IMPLEMENTATION_TOOLS_SERVER,
  implementationIdFromPath,
  specProjectSources,
  type ImplementationSpecSources,
} from './implementation-tools.js';
import { PendingRoleResults } from '../implementations/role-results.js';
import { PACKET_KB, type PlanReadResolver } from '../implementations/plan-validator.js';
import {
  implementationAbsPath,
  implementationRelPath,
  implementationsRoot,
  readImplementationFile,
  type ImplementationsRoot,
} from '../implementations/implementations-root.js';
import { RootRegistry } from '../roots/registry.js';
import {
  SpecProjectReadError,
  specProjectReleaseDiff,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import { DomainError } from '../services/tags.js';
import type { ImplementationBriefRef, ImplementationFile, ImplementationPin } from '../../shared/implementations.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeWriteError, CodeWriter } from '../implementations/code-write.js';
import { roleThreadKey } from '../implementations/role-results.js';
import { treeFingerprint } from '../implementations/code-git.js';

// The production source's release-delta read, real by default; a test queues one answer at a time.
vi.mock('../code-spec-projects/spec-project-reads.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../code-spec-projects/spec-project-reads.js')>();
  return { ...actual, specProjectReleaseDiff: vi.fn(actual.specProjectReleaseDiff) };
});

const READ_HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: true, openWorldHint: null };

/**
 * 2.1.115: the module no longer writes implementation files (the workflow
 * `brief-implementation` keeps the engine's run file); the tests lay the
 * fixture file down themselves.
 */
function serializeImplementationFile(file: ImplementationFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

function writeImplementationFile(root: ImplementationsRoot, file: ImplementationFile): string {
  const abs = implementationAbsPath(root, file.id);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, serializeImplementationFile(file), 'utf8');
  return abs;
}

/** mcp-tool `implementation-tools-*`, verbatim from the records at 2.1.103 (2.1.106 where the record changed). */
const RECORDS: Record<string, WriteToolRecord> = {
  'implementation-tools-get-brief': {
    server: 'implementation-tools',
    name: 'get_brief',
    description:
      'Read the brief this implementation turns into a plan, from the specification project that owns it. Takes no arguments.',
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
  'implementation-tools-get-implementation-overview': {
    server: 'implementation-tools',
    name: 'get_implementation_overview',
    description:
      'Show all waves and units of this implementation with their status, to see where your work sits. Takes no arguments.',
    params: [],
    hints: READ_HINTS,
  },
  'implementation-tools-get-my-unit': {
    server: 'implementation-tools',
    name: 'get_my_unit',
    description:
      'Read the unit this thread is pinned to: its goal, the spec pages and entities to read, the current round, the scope of your portion when you have one, and the open findings of this round. Takes no arguments: the pin decides the unit.',
    params: [],
    hints: READ_HINTS,
  },
  'implementation-tools-get-unit-diff': {
    server: 'implementation-tools',
    name: 'get_unit_diff',
    // 2.1.106 — renames, `stat` and the continuation of a truncated diff.
    description:
      'Read the changes your unit made to the code since it started (its base commit), tracked and new untracked files alike, without the implementation file itself. Each file has a `status`; a moved file shows as `renamed` with its old path in `from`, also when it is not tracked yet. Pass `stat: true` to get only the list of files with added and removed line counts — cheap, and a good first call before reading the full diff. A diff over the response budget ends on a whole file with `truncated: true` and `nextPath`; call again with `fromPath` set to it to read the rest.',
    params: [
      { name: 'path', type: 'string', required: false, description: 'Limit the diff to one file path relative to the repository root.' },
      { name: 'stat', type: 'boolean', required: false, description: 'Return only `files[]` with line counts, without the diff text.' },
      {
        name: 'fromPath',
        type: 'string',
        required: false,
        description: 'Continue a truncated diff from this file — the `nextPath` of the previous answer.',
      },
    ],
    hints: READ_HINTS,
  },
  'implementation-tools-submit-result': {
    server: 'implementation-tools',
    name: 'submit_result',
    // 2.1.106 — the builder's refusal for no changes and `confirmNoChanges`.
    description:
      "Hand your role's result to the implementation loop. This is the only way your work is recorded. The result is validated against your role's schema; on error, fix it and call again in the same turn. A builder reporting `finished` without having changed any file in this thread is refused: make the changes you meant to make and submit again, or — if your unit really needs no change — submit the same result with `confirmNoChanges: true`.",
    params: [
      {
        name: 'result',
        type: 'object',
        required: true,
        description:
          'planner: { waves }. builder: { status: finished|stopped-early, deviations: [{ kind: drift|missing|incorrect|clarification, description }] }. verifier: { verdict: covered|gaps, findings: [{ file, line, text }] }. reviewer: { verdict: approve|changes, findings: [{ file, line, text }] }.',
      },
      {
        name: 'confirmNoChanges',
        type: 'boolean',
        required: false,
        description: 'Builder only. Set to true after a refusal for no changes, when your unit really needs no change to the code.',
      },
    ],
    hints: { readOnlyHint: null, destructiveHint: null, idempotentHint: false, openWorldHint: null },
  },
  'implementation-tools-validate-plan': {
    server: 'implementation-tools',
    name: 'validate_plan',
    description:
      'Check a draft of waves and units against the implementation plan schema before you submit it. Returns every problem at once; an empty list means submit_result will accept it.',
    params: [
      {
        name: 'waves',
        type: 'object[]',
        required: true,
        description:
          'Draft waves: each with id, title and units; each unit with id, title, goal, dependsOn, read and portions (id, scope).',
      },
    ],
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
};

// ── a code repository with an implementation file ────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The loose objects of the repository's object store, sorted. */
function looseObjects(root: string): string[] {
  const dir = path.join(root, '.git', 'objects');
  return fs
    .readdirSync(dir)
    .filter((d) => /^[0-9a-f]{2}$/.test(d))
    .flatMap((d) => fs.readdirSync(path.join(dir, d)).map((f) => d + f))
    .sort();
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

const BRIEF: ImplementationBriefRef = { projectId: 'app-spec', path: 'v1-to-v2.md', fromRelease: 'v1', toRelease: 'v2' };

function implementation(baseSha: string): ImplementationFile {
  return {
    $schemaVersion: 1,
    id: 'v1-to-v2',
    brief: BRIEF,
    createdAt: '2026-11-25T10:00:00Z',
    createdBy: 'user',
    baseSha,
    settings: { gates: 'none', review: true, maxRounds: 3 },
    done: false,
    waves: [
      {
        id: 'w1',
        title: 'Data',
        units: [
          {
            id: 'u1',
            title: 'Store',
            goal: 'The store exists.',
            dependsOn: [],
            read: [{ kind: 'page', path: 'pages/modules/m1.md', sections: ['#aaa'] }],
            portions: [{ id: 'p1', scope: 'all', status: 'done' }],
            status: 'committed',
            round: 1,
            baseSha,
            findings: [],
            deviations: [],
          },
        ],
      },
      {
        id: 'w2',
        title: 'Tools',
        units: [
          {
            id: 'u2',
            title: 'Tools',
            goal: 'The tools read the store.',
            dependsOn: ['u1'],
            read: [
              { kind: 'page', path: 'pages/modules/m1.md', sections: ['#bbb'] },
              { kind: 'entity', type: 'ac', slugs: ['ac-1'] },
            ],
            portions: [
              { id: 'p1', scope: 'L1 part', status: 'done' },
              { id: 'p2', scope: 'L3 part', status: 'pending' },
            ],
            status: 'building',
            round: 1,
            baseSha,
            findings: [{ from: 'verifier', file: 'src/a.ts', line: 3, text: 'missing export' }],
            deviations: [],
          },
          {
            id: 'u3',
            title: 'Later',
            goal: 'Comes later.',
            dependsOn: ['u1', 'u2'],
            read: [],
            portions: [{ id: 'p1', scope: 'all', status: 'pending' }],
            status: 'pending',
            round: 0,
            baseSha: null,
            findings: [],
            deviations: [],
          },
        ],
      },
    ],
    waiting: null,
    decisions: [],
  };
}

/** A fake specification project: page `pages/modules/m1.md` (sections aaa, bbb) and entity `ac/ac-1`. */
function fakeSources(opts: { sectionSize?: number } = {}): ImplementationSpecSources & { briefReads: ImplementationBriefRef[] } {
  const briefReads: ImplementationBriefRef[] = [];
  const resolver: PlanReadResolver = {
    page: async (key) =>
      key === 'pages/modules/m1.md'
        ? { sections: [{ anchor: 'aaa', size: opts.sectionSize ?? 100 }, { anchor: 'bbb', size: 200 }] }
        : null,
    entities: async (type, slugs) => new Map(type === 'ac' ? slugs.filter((s) => s === 'ac-1').map((s) => [s, 50] as const) : []),
  };
  return {
    briefReads,
    readBrief: async (ref) => {
      briefReads.push(ref);
      return { body: '# Brief v1 → v2\n\nBuild the tools.\n' };
    },
    planReads: () => resolver,
  };
}

/**
 * 2.1.107 — the `implementations` root of a `code-write` project at
 * `projectDir`, resolved from the registry by kind (M65 `on2dufms`).
 */
function implOf(projectDir: string): ImplementationsRoot {
  const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
    capabilities: new Set(['code-root', 'code-write']),
  });
  return implementationsRoot(projectDir, registry)!;
}

interface World {
  root: string;
  /** The `implementations` root the tools read the file from. */
  impl: ImplementationsRoot;
  head: string;
  file: ImplementationFile;
  results: PendingRoleResults;
  sources: ReturnType<typeof fakeSources>;
}

function world(sources = fakeSources(), impl?: (root: string) => ImplementationsRoot): World {
  const { root, head } = repo();
  const file = implementation(head);
  const implementations = impl ? impl(root) : implOf(root);
  writeImplementationFile(implementations, file);
  return { root, impl: implementations, head, file, results: new PendingRoleResults(), sources };
}

async function connect(
  w: World,
  pin: Partial<ImplementationPin> & { role: ImplementationPin['role'] },
  threadId = 't1',
  extra: { diffBudgetChars?: number } = {},
) {
  const server = buildImplementationToolsServer({
    threadId,
    pin: { implementationPath: implementationRelPath('v1-to-v2'), ...pin },
    codeRoot: w.root,
    implementations: w.impl,
    projectId: 'code',
    sources: w.sources,
    results: w.results,
    ...extra,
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

const fileText = (w: World) => fs.readFileSync(implementationAbsPath(w.impl, 'v1-to-v2'), 'utf8');

/** A loop-style commit of unit `unitId` of implementation `id` (its two trailers); returns its SHA. */
function commitUnitOf(w: World, id: string, unitId: string, file = `src/${id}-${unitId}.ts`): string {
  fs.writeFileSync(path.join(w.root, file), `export const unit = '${unitId}';\n`);
  git(w.root, 'add', '--', file);
  git(w.root, 'commit', '-q', '-m', `Unit ${unitId}\n\nC4s-Implementation: ${id}\nC4s-Unit: ${unitId}`);
  return git(w.root, 'rev-parse', 'HEAD').trim();
}

/** A valid plan draft over the fake project. */
function draft(): Array<Record<string, unknown>> {
  return [
    {
      id: 'w1',
      title: 'First',
      units: [
        {
          id: 'u1',
          title: 'One',
          goal: 'Goal one.',
          dependsOn: [],
          read: [{ kind: 'page', path: 'pages/modules/m1.md', sections: ['#aaa'] }],
          portions: [{ id: 'p1', scope: 'all' }],
        },
      ],
    },
    {
      id: 'w2',
      title: 'Second',
      units: [
        {
          id: 'u2',
          title: 'Two',
          goal: 'Goal two.',
          dependsOn: ['u1'],
          read: [{ kind: 'entity', type: 'ac', slugs: ['ac-1'] }],
          portions: [{ id: 'p1', scope: 'all' }],
        },
      ],
    },
  ];
}

// ── the server ────────────────────────────────────────────────────────────────

describe('implementation-tools — the server mounted per pinned role (M65 g6kq8zug)', () => {
  it('each role mounts its own tools on the server `implementation-tools`; the names are the records\'', async () => {
    expect(IMPLEMENTATION_TOOLS_SERVER).toBe('implementation-tools');
    const w = world();
    const all = new Set<string>();
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      const { client, server } = await connect(w, { role, ...(role === 'planner' ? {} : { unitId: 'u2' }) });
      expect(server.tools.map((t) => t.name)).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
      IMPLEMENTATION_TOOLS_BY_ROLE[role].forEach((n) => all.add(n));
    }
    expect([...all].sort()).toEqual(Object.values(RECORDS).map((r) => r.name).sort());
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.planner).toContain('get_brief');
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.builder).not.toContain('get_brief');
    // 2.1.106 (M65 `1zgve19j`): the unit diff is the builder's, the verifier's and the reviewer's; the planner has no unit.
    for (const role of ['builder', 'verifier', 'reviewer'] as const) expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).toContain('get_unit_diff');
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.planner).not.toContain('get_unit_diff');
    for (const role of ['builder', 'verifier', 'reviewer'] as const) expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).not.toContain('get_brief');
    // 2.1.106 — the code changes are the builder's alone.
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']) {
      expect(IMPLEMENTATION_TOOLS_BY_ROLE.builder).toContain(name);
      for (const role of ['planner', 'verifier', 'reviewer'] as const) expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).not.toContain(name);
    }
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).toContain('submit_result');
    }
  });

  it('[section:u8q0d4zj] the pin path is `<id>.json` relative to the implementations root, or the tools refuse PIN_INVALID', async () => {
    expect(implementationIdFromPath('v1-to-v2.json')).toBe('v1-to-v2');
    expect(implementationIdFromPath('./v1-to-v2.json')).toBe('v1-to-v2');
    expect(implementationIdFromPath(implementationRelPath('v1-to-v2'))).toBe('v1-to-v2');
    // A path carrying a directory names no file of the root — the old code-root-relative form included.
    expect(implementationIdFromPath('.claude4spec/implementations/v1-to-v2.json')).toBeNull();
    expect(implementationIdFromPath('elsewhere/v1-to-v2.json')).toBeNull();
    expect(implementationIdFromPath('../x.json')).toBeNull();
    expect(implementationIdFromPath('..json')).toBeNull();
    expect(implementationIdFromPath('v1-to-v2.md')).toBeNull();
    const w = world();
    for (const implementationPath of ['src/a.ts', '.claude4spec/implementations/v1-to-v2.json']) {
      const { client } = await connect(w, { role: 'planner', implementationPath });
      const r = await call(client, 'get_implementation_overview');
      expect(r.isError, implementationPath).toBe(true);
      expect(r.body.code, implementationPath).toBe('PIN_INVALID');
    }
  });

  it('[section:on2dufms] the file is read from the root the registry resolves by kind, wherever its directory lies — never from the code root by a literal; get_unit_diff leaves that directory out', async () => {
    // A root whose directory is not `<code root>/.claude4spec/implementations` and whose id is not the kind's name.
    const w = world(fakeSources(), (root) => ({ rootId: 'impl-elsewhere', dir: path.join(root, 'records', 'impl') }));
    expect(fs.existsSync(path.join(w.root, '.claude4spec'))).toBe(false);
    expect(fs.existsSync(path.join(w.root, 'records', 'impl', 'v1-to-v2.json'))).toBe(true);

    const { client } = await connect(w, { role: 'reviewer', unitId: 'u2' });
    const overview = await call(client, 'get_implementation_overview');
    expect(overview.isError).toBe(false);
    expect(overview.body.waves.map((x: { id: string }) => x.id)).toEqual(['w1', 'w2']);
    expect((await call(client, 'get_my_unit')).body.id).toBe('u2');

    // The root's directory is out of the unit's diff; the same path under `.claude4spec/` is an ordinary file of the unit.
    fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'export const a = 5;\n');
    fs.mkdirSync(path.join(w.root, '.claude4spec', 'implementations'), { recursive: true });
    fs.writeFileSync(path.join(w.root, '.claude4spec', 'implementations', 'stray.json'), '{}\n');
    const diff = await call(client, 'get_unit_diff', { stat: true });
    expect(diff.isError).toBe(false);
    const paths = diff.body.files.map((f: { path: string }) => f.path).sort();
    expect(paths).toEqual(['.claude4spec/implementations/stray.json', 'src/a.ts']);
    expect(paths.some((p: string) => p.startsWith('records/impl'))).toBe(false);

    // Nothing at the old place answers the pin: the file lives only in the resolved root.
    fs.rmSync(path.join(w.root, 'records', 'impl', 'v1-to-v2.json'));
    fs.writeFileSync(path.join(w.root, '.claude4spec', 'implementations', 'v1-to-v2.json'), serializeImplementationFile(w.file));
    expect((await call(client, 'get_implementation_overview')).body.code).toBe('IMPLEMENTATION_NOT_FOUND');
  });
});

describe('implementation-tools — the seven tools (mcp-tool records, 2.1.103)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('[entity:implementation-tools-get-brief] get_brief: the record\'s name, description, no params, readOnly + idempotent hints — the brief of `brief.projectId` + `brief.path` of the pinned file, returned as its body with `fromRelease` / `toRelease`; planner only; without the consent the read is refused like the code project\'s own read', async () => {
    const { client, server } = await connect(w, { role: 'planner' });
    expectToolMatchesToolRecord(declared(server, 'get_brief'), RECORDS['implementation-tools-get-brief']!);

    const r = await call(client, 'get_brief');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ body: '# Brief v1 → v2\n\nBuild the tools.\n', fromRelease: 'v1', toRelease: 'v2' });
    expect(w.sources.briefReads).toEqual([BRIEF]);

    // The production source goes through M64's read of a declared, confirmed spec project:
    // a code project that declares none refuses with the read's own code.
    const none: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readSpecProjects: () => [],
      workspaceProjects: () => [],
      states: () => new Map(),
      readyName: () => null,
      capabilitiesOfCopy: () => null,
      confirmedSpecProjects: () => [],
      currentPath: () => null,
      withReleasedSource: async () => ({ state: null }) as never,
    };
    const gated = buildImplementationToolsServer({
      threadId: 't9',
      pin: { implementationPath: implementationRelPath('v1-to-v2'), role: 'planner' },
      codeRoot: w.root,
      implementations: w.impl,
      projectId: 'code',
      sources: specProjectSources(none),
      results: w.results,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const c2 = new Client({ name: 'test-client', version: '0.0.0' });
    await gated.server.connect(st);
    await c2.connect(ct);
    const refused = await call(c2, 'get_brief');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');

    // Not mounted for a role with a unit.
    const { client: builder } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });
    expect((await builder.listTools()).tools.map((t) => t.name)).not.toContain('get_brief');
  });

  it('[entity:implementation-tools-get-dependencies] get_dependencies: the record\'s name, description, no params, readOnly + idempotent hints — `units[]` of the pinned unit\'s `dependsOn` with id, title, goal, status and `commit` (the SHA of a committed unit, null otherwise); a pin without a unit PIN_MISSING', async () => {
    const { client, server } = await connect(w, { role: 'verifier', unitId: 'u3' });
    expectToolMatchesToolRecord(declared(server, 'get_dependencies'), RECORDS['implementation-tools-get-dependencies']!);
    const u1Commit = commitUnitOf(w, 'v1-to-v2', 'u1');

    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      units: [
        { id: 'u1', title: 'Store', goal: 'The store exists.', status: 'committed', commit: u1Commit },
        { id: 'u2', title: 'Tools', goal: 'The tools read the store.', status: 'building', commit: null },
      ],
    });

    const { client: first } = await connect(w, { role: 'builder', unitId: 'u1' });
    expect((await call(first, 'get_dependencies')).body).toEqual({ units: [] });

    const { client: noUnit } = await connect(w, { role: 'builder' });
    const refused = await call(noUnit, 'get_dependencies');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('PIN_MISSING');
  });

  it('[entity:implementation-tools-get-implementation-overview] get_implementation_overview: the record\'s name, description, no params, readOnly + idempotent hints — `waves[]` (id, title, units[] of id, title, status) and `waiting` (reason, question) or null, read from the file at every call', async () => {
    const { client, server } = await connect(w, { role: 'planner' });
    expectToolMatchesToolRecord(
      declared(server, 'get_implementation_overview'),
      RECORDS['implementation-tools-get-implementation-overview']!,
    );

    const r = await call(client, 'get_implementation_overview');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      waves: [
        { id: 'w1', title: 'Data', units: [{ id: 'u1', title: 'Store', status: 'committed' }] },
        {
          id: 'w2',
          title: 'Tools',
          units: [
            { id: 'u2', title: 'Tools', status: 'building' },
            { id: 'u3', title: 'Later', status: 'pending' },
          ],
        },
      ],
      waiting: null,
    });

    writeImplementationFile(w.impl, {
      ...w.file,
      waiting: { at: { wave: 'w2', unit: 'u2' }, since: '2026-11-25T11:00:00Z', reason: 'max-rounds', question: 'Go on?' },
    });
    expect((await call(client, 'get_implementation_overview')).body.waiting).toEqual({ reason: 'max-rounds', question: 'Go on?' });

    fs.rmSync(implementationAbsPath(w.impl, 'v1-to-v2'));
    expect((await call(client, 'get_implementation_overview')).body.code).toBe('IMPLEMENTATION_NOT_FOUND');
  });

  it('[entity:implementation-tools-get-my-unit] get_my_unit: the record\'s name, description, no params, readOnly + idempotent hints — the pinned unit\'s id, title, goal, read, round, the builder\'s portion in round 1 (id, scope) or null, findings (from, file, line, text); a pin without a unit (planner) PIN_MISSING', async () => {
    const { client, server } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });
    expectToolMatchesToolRecord(declared(server, 'get_my_unit'), RECORDS['implementation-tools-get-my-unit']!);

    const r = await call(client, 'get_my_unit');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      id: 'u2',
      title: 'Tools',
      goal: 'The tools read the store.',
      read: [
        { kind: 'page', path: 'pages/modules/m1.md', sections: ['#bbb'] },
        { kind: 'entity', type: 'ac', slugs: ['ac-1'] },
      ],
      round: 1,
      portion: { id: 'p2', scope: 'L3 part' },
      findings: [{ from: 'verifier', file: 'src/a.ts', line: 3, text: 'missing export' }],
    });

    // The verifier has no portion; a builder in a round of fixes neither.
    const { client: verifier } = await connect(w, { role: 'verifier', unitId: 'u2' });
    expect((await call(verifier, 'get_my_unit')).body.portion).toBeNull();
    const file = readImplementationFile(w.impl, 'v1-to-v2')!;
    file.waves[1]!.units[0]!.round = 2;
    writeImplementationFile(w.impl, file);
    expect((await call(client, 'get_my_unit')).body.portion).toBeNull();

    const { client: planner } = await connect(w, { role: 'builder' });
    const refused = await call(planner, 'get_my_unit');
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('PIN_MISSING');

    const { client: stray } = await connect(w, { role: 'builder', unitId: 'nope' });
    expect((await call(stray, 'get_my_unit')).body.code).toBe('PIN_INVALID');
  });

  it('[entity:implementation-tools-get-unit-diff] get_unit_diff: the record\'s name, description, optional `path`, readOnly + idempotent hints — the working tree against the unit\'s baseSha: tracked changes, deletions and untracked non-ignored files, without .claude4spec/implementations/; `files[]` with added|modified|deleted; `path` narrows it; the index and the tree are left as they were', async () => {
    const { client, server } = await connect(w, { role: 'reviewer', unitId: 'u2' });
    expectToolMatchesToolRecord(declared(server, 'get_unit_diff'), RECORDS['implementation-tools-get-unit-diff']!);

    fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'export const a = 2;\n');
    fs.rmSync(path.join(w.root, 'src', 'gone.ts'));
    fs.writeFileSync(path.join(w.root, 'src', 'new.ts'), 'export const fresh = true;\n');
    fs.mkdirSync(path.join(w.root, 'dist'));
    fs.writeFileSync(path.join(w.root, 'dist', 'out.js'), 'ignored\n');
    const statusBefore = git(w.root, 'status', '--porcelain');
    const objectsBefore = looseObjects(w.root);

    const r = await call(client, 'get_unit_diff');
    expect(r.isError).toBe(false);
    expect(Object.keys(r.body).sort()).toEqual(['diff', 'files']);
    expect([...r.body.files].sort((a: any, b: any) => a.path.localeCompare(b.path))).toEqual([
      { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 },
      { path: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 1 },
      { path: 'src/new.ts', status: 'added', additions: 1, deletions: 0 },
    ]);
    expect(r.body.diff).toContain('+export const a = 2;');
    expect(r.body.diff).toContain('+export const fresh = true;');
    expect(r.body.diff).not.toContain('.claude4spec/implementations');
    expect(r.body.diff).not.toContain('dist/out.js');

    const one = await call(client, 'get_unit_diff', { path: 'src/new.ts' });
    expect(one.body.files).toEqual([{ path: 'src/new.ts', status: 'added', additions: 1, deletions: 0 }]);
    expect(one.body.diff).not.toContain('src/a.ts');
    expect((await call(client, 'get_unit_diff', { path: '../outside' })).body.code).toBe('INVALID_ARGUMENT');

    // Nothing was staged or written — no blob of the changed or new files lands in the object store.
    expect(git(w.root, 'status', '--porcelain')).toBe(statusBefore);
    expect(git(w.root, 'diff', '--cached', '--name-only')).toBe('');
    expect(looseObjects(w.root)).toEqual(objectsBefore);
    expect(() => git(w.root, 'cat-file', '-e', git(w.root, 'hash-object', 'src/new.ts').trim())).toThrow();

    // A file committed after baseSha is the unit's too (added); the ignored file stays out.
    fs.writeFileSync(path.join(w.root, 'src', 'later.ts'), 'export const later = 1;\n');
    git(w.root, 'add', 'src/later.ts');
    git(w.root, 'commit', '-q', '-m', 'after base');
    const after = await call(client, 'get_unit_diff');
    expect(after.body.files).toContainEqual({ path: 'src/later.ts', status: 'added', additions: 1, deletions: 0 });
    expect(after.body.files).toContainEqual({ path: 'src/new.ts', status: 'added', additions: 1, deletions: 0 });
    expect(after.body.diff).toContain('+export const later = 1;');
    expect(after.body.files.map((f: { path: string }) => f.path)).not.toContain('dist/out.js');

    // A unit that has not entered `building` has no base commit.
    const { client: later } = await connect(w, { role: 'verifier', unitId: 'u3' });
    expect((await call(later, 'get_unit_diff')).body.code).toBe('UNIT_NOT_STARTED');
  });

  it('[entity:implementation-tools-submit-result] submit_result: the record\'s name, description, required object `result`, idempotentHint false — validated against the pinned role\'s schema (`problems[]` with path and message), `accepted: true` hands the result to the loop under the thread id without writing the file, a second valid result in the same turn RESULT_ALREADY_SUBMITTED', async () => {
    const { client, server } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' }, 'thread-b');
    expectToolMatchesToolRecord(declared(server, 'submit_result'), RECORDS['implementation-tools-submit-result']!);
    const before = fileText(w);

    const bad = await call(client, 'submit_result', { result: { status: 'done', deviations: [{ kind: 'oops' }] } });
    expect(bad.isError).toBe(false);
    expect(bad.body.accepted).toBe(false);
    expect(bad.body.problems.map((p: any) => p.path).sort()).toEqual([
      'result.deviations[0].description',
      'result.deviations[0].kind',
      'result.status',
    ]);
    for (const p of bad.body.problems) expect(typeof p.message).toBe('string');
    expect(w.results.has('thread-b')).toBe(false);

    const good = await call(client, 'submit_result', {
      result: { status: 'finished', deviations: [{ kind: 'drift', description: 'The spec names a field the code calls differently.' }] },
    });
    expect(good.body).toEqual({ accepted: true });
    expect(w.results.has('thread-b')).toBe(true);

    const again = await call(client, 'submit_result', { result: { status: 'stopped-early' } });
    expect(again.isError).toBe(true);
    expect(again.body.code).toBe('RESULT_ALREADY_SUBMITTED');

    expect(w.results.take('thread-b')).toEqual({
      role: 'builder',
      status: 'finished',
      deviations: [{ kind: 'drift', description: 'The spec names a field the code calls differently.' }],
    });
    expect(w.results.take('thread-b')).toBeUndefined(); // released once taken
    expect(fileText(w)).toBe(before);
    expect(fileText(w)).toBe(serializeImplementationFile(w.file));

    // The other roles' schemas.
    const { client: verifier } = await connect(w, { role: 'verifier', unitId: 'u2' }, 'thread-v');
    expect((await call(verifier, 'submit_result', { result: { verdict: 'approve' } })).body.problems[0].path).toBe('result.verdict');
    expect((await call(verifier, 'submit_result', { result: { verdict: 'gaps', findings: [{ file: 'src/a.ts', line: -1, text: 'x' }] } })).body.problems).toEqual([
      { path: 'result.findings[0].line', message: 'expected a non-negative integer' },
    ]);
    expect((await call(verifier, 'submit_result', { result: { verdict: 'gaps', findings: [{ file: 'src/a.ts', line: 4, text: 'no test' }] } })).body).toEqual({ accepted: true });
    expect(w.results.take('thread-v')).toEqual({ role: 'verifier', verdict: 'gaps', findings: [{ file: 'src/a.ts', line: 4, text: 'no test' }] });

    const { client: reviewer } = await connect(w, { role: 'reviewer', unitId: 'u2' }, 'thread-r');
    expect((await call(reviewer, 'submit_result', { result: { verdict: 'covered' } })).body.accepted).toBe(false);
    expect((await call(reviewer, 'submit_result', { result: { verdict: 'approve', findings: [] } })).body).toEqual({ accepted: true });

    // The planner's result is checked by the plan validator.
    const { client: planner } = await connect(w, { role: 'planner' }, 'thread-p');
    const badPlan = await call(planner, 'submit_result', { result: { waves: [{ id: 'w1', title: 'x', units: [] }] } });
    expect(badPlan.body.problems).toEqual([{ path: 'result.waves[0].units', message: 'a wave needs at least one unit' }]);
    expect((await call(planner, 'submit_result', { result: { waves: draft() } })).body).toEqual({ accepted: true });
    expect(w.results.take('thread-p')).toMatchObject({ role: 'planner', waves: [{ id: 'w1' }, { id: 'w2' }] });
  });

  it('[entity:implementation-tools-validate-plan] validate_plan: the record\'s name, description, required `waves` (object[]), readOnly + idempotent hints — every problem at once (`path` + `message`): schema, duplicate wave/unit/portion ids, dependsOn forward, unknown or cyclic, missing pages, sections and entities of `read`, a unit without portions, a portion over packetKB; an empty list for a valid draft', async () => {
    const { client, server } = await connect(w, { role: 'planner' });
    expectToolMatchesToolRecord(declared(server, 'validate_plan'), RECORDS['implementation-tools-validate-plan']!);

    expect((await call(client, 'validate_plan', { waves: draft() })).body).toEqual({ problems: [] });

    const broken = [
      {
        id: 'w1',
        title: 'First',
        units: [
          { id: 'u1', title: 'One', goal: 'g', dependsOn: ['u2'], read: [], portions: [{ id: 'p1', scope: 's' }, { id: 'p1', scope: 's' }] },
          { id: 'u1', title: 'Dup', goal: 'g', dependsOn: [], read: [], portions: [{ id: 'p1', scope: 's' }] },
        ],
      },
      {
        id: 'w1',
        title: 'Second',
        units: [
          {
            id: 'u2',
            title: 'Two',
            goal: 'g',
            dependsOn: ['u1', 'ghost'],
            read: [
              { kind: 'page', path: 'pages/none.md', sections: [] },
              { kind: 'page', path: 'pages/modules/m1.md', sections: ['#zzz'] },
              { kind: 'entity', type: 'ac', slugs: ['ac-1', 'ac-404'] },
            ],
            portions: [],
          },
          { id: 'u3', title: '', goal: 'g', dependsOn: [], read: [], portions: [{ id: 'p1', scope: 's' }], status: 'pending' },
        ],
      },
    ];
    const r = await call(client, 'validate_plan', { waves: broken });
    expect(r.isError).toBe(false);
    const byPath = Object.fromEntries((r.body.problems as Array<{ path: string; message: string }>).map((p) => [p.path, p.message]));
    expect(byPath['waves[0].units[0].dependsOn[0]']).toMatch(/not in an earlier wave/);
    expect(byPath['waves[0].units[0].portions[1].id']).toMatch(/duplicate portion id 'p1'/);
    expect(byPath['waves[0].units[1].id']).toMatch(/duplicate unit id 'u1'/);
    expect(byPath['waves[1].id']).toMatch(/duplicate wave id 'w1'/);
    expect(byPath['waves[1].units[0].dependsOn[1]']).toMatch(/unknown unit 'ghost'/);
    expect(byPath['waves[1].units[0].read[0].path']).toMatch(/does not exist/);
    expect(byPath['waves[1].units[0].read[1].sections[0]']).toMatch(/no section '#zzz'/);
    expect(byPath['waves[1].units[0].read[2].slugs[1]']).toMatch(/ac\/ac-404/);
    expect(byPath['waves[1].units[0].read[2].slugs[0]']).toBeUndefined();
    expect(byPath['waves[1].units[0].portions']).toMatch(/at least one portion/);
    expect(byPath['waves[1].units[1].title']).toBe('expected a non-empty string');
    expect(byPath['waves[1].units[1].status']).toBe("unknown field 'status'");
    expect(byPath['waves[0].units[0].dependsOn']).toMatch(/dependency cycle: u1 → u2 → u1/);

    // The packetKB threshold: one portion carrying a reading over it, then the same split in two.
    const bigWorld = world(fakeSources({ sectionSize: PACKET_KB * 1024 + 1 }));
    const { client: big } = await connect(bigWorld, { role: 'planner' });
    const over = await call(big, 'validate_plan', { waves: draft() });
    expect(over.body.problems).toHaveLength(1);
    expect(over.body.problems[0].path).toBe('waves[0].units[0].portions');
    expect(over.body.problems[0].message).toMatch(/packetKB/);
    const split = draft();
    ((split[0]!.units as any[])[0]).portions = [{ id: 'p1', scope: 'first half' }, { id: 'p2', scope: 'second half' }];
    expect((await call(big, 'validate_plan', { waves: split })).body).toEqual({ problems: [] });
  });

  it('[entity:implementation-tools-validate-plan] validate_plan over the production source: only a key outside the project\'s page roots or a refused entity type reads as missing; a refusal of the brief\'s release (or of the spec project) is the tool\'s error, not every read reported missing', async () => {
    const releaseDiff = vi.mocked(specProjectReleaseDiff);
    const deps = {} as SpecProjectReadsDeps;
    const reads = specProjectSources(deps).planReads(BRIEF);
    const releaseNotFound = () => new DomainError('RELEASE_NOT_FOUND', "release 'v2' not found");

    // Page: an unknown root is no page of the project; the release's refusal propagates.
    releaseDiff.mockRejectedValueOnce(new DomainError('INVALID_PATHS_FILTER', "paths: 'nope/x.md': 'nope' is not a page root"));
    await expect(reads.page('nope/x.md')).resolves.toBeNull();
    releaseDiff.mockRejectedValueOnce(releaseNotFound());
    await expect(reads.page('pages/modules/m1.md')).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
    releaseDiff.mockRejectedValueOnce(new DomainError('VALIDATION', '`toReleaseName` must be a release name or "current"'));
    await expect(reads.page('pages/modules/m1.md')).rejects.toMatchObject({ code: 'VALIDATION' });
    releaseDiff.mockRejectedValueOnce(new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', 'unavailable', undefined));
    await expect(reads.page('pages/modules/m1.md')).rejects.toBeInstanceOf(SpecProjectReadError);

    // Entities: a refused type has none of its slugs; any other refusal — in any chunk — propagates.
    releaseDiff.mockRejectedValueOnce(new DomainError('INVALID_ENTITY_TYPES_FILTER', 'refused'));
    await expect(reads.entities('ghost', ['a'])).resolves.toEqual(new Map());
    const slugs = Array.from({ length: 60 }, (_, i) => `ac-${i}`);
    releaseDiff
      .mockResolvedValueOnce({ entities: [{ slug: 'ac-0', op: 'create', after: { title: 'x' } }] } as never)
      .mockRejectedValueOnce(releaseNotFound());
    await expect(reads.entities('ac', slugs)).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
    expect(releaseDiff.mock.calls.at(-1)![1]).toMatchObject({ slugs: slugs.slice(50), toReleaseName: 'v2' });

    // Through the tool: the planner sees the refusal, not a list of "does not exist" problems.
    const prod = world({ ...fakeSources(), planReads: (ref) => specProjectSources(deps).planReads(ref) });
    const { client } = await connect(prod, { role: 'planner' });
    releaseDiff.mockRejectedValueOnce(releaseNotFound());
    const refused = await call(client, 'validate_plan', { waves: draft() });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('RELEASE_NOT_FOUND');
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

const builder = (w: World) => connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });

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
      const { client: other } = await connect(w, { role, ...(role === 'planner' ? {} : { unitId: 'u2' }) });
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

  it('[ac:ac-write-code-file-ze-sciezka-w-claude4s] write_code_file with a path in `.claude4spec/` refuses CODE_PATH_EXCLUDED — the implementation file too, even with its hash', async () => {
    const { client } = await builder(w);
    const before = fileText(w);
    const impl = await call(client, 'write_code_file', {
      // The file as the code root sees it (the root's directory lies under `.claude4spec/` here).
      path: path.relative(w.root, implementationAbsPath(w.impl, 'v1-to-v2')).split(path.sep).join('/'),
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
      const { client: other } = await connect(w, { role, ...(role === 'planner' ? {} : { unitId: 'u2' }) });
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

  /** The loop's snapshot from before the role thread, as `oneThread` takes it. */
  async function snapshotBefore(pin: ImplementationPin): Promise<void> {
    w.results.setSnapshot(roleThreadKey(w.root, pin), await treeFingerprint(w.root, { withoutImplementations: w.impl }));
  }

  const builderPin: ImplementationPin = { implementationPath: implementationRelPath('v1-to-v2'), role: 'builder', unitId: 'u2', portionId: 'p2' };

  it('[ac:ac-watek-roli-planner-verifier-albo-revi] the thread of a planner, verifier or reviewer has no write_code_file in its catalog, and a call of it finds no tool', async () => {
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      const { client } = await connect(w, { role, ...(role === 'planner' ? {} : { unitId: 'u2' }) });
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names, role).not.toContain('write_code_file');
      const res = await client.callTool({ name: 'write_code_file', arguments: { path: 'src/x.ts', content: 'x\n' } }).catch((err: unknown) => ({ isError: true, err }));
      expect((res as { isError?: boolean }).isError, role).toBe(true);
      expect(fs.existsSync(path.join(w.root, 'src', 'x.ts')), role).toBe(false);
    }
    // The builder's catalog has it.
    const { client: builder } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });
    expect((await builder.listTools()).tools.map((t) => t.name)).toContain('write_code_file');
  });

  it('[ac:ac-get-dependencies-zwraca-sha-commitu-k] get_dependencies returns the commit SHA of every committed unit it depends on, found by the pair of trailers — not the commit of the same unit id of another implementation', async () => {
    const u1 = commitUnitOf(w, 'v1-to-v2', 'u1');
    // Another implementation's commit of a unit with the same id, made later.
    const foreign = commitUnitOf(w, 'v0-to-v1', 'u1', 'src/foreign-u1.ts');
    const file = readImplementationFile(w.impl, 'v1-to-v2')!;
    file.waves[1]!.units[0]!.status = 'committed';
    writeImplementationFile(w.impl, file);
    const u2 = commitUnitOf(w, 'v1-to-v2', 'u2');

    const { client } = await connect(w, { role: 'builder', unitId: 'u3', portionId: 'p1' });
    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body.units.map((u: { id: string; status: string; commit: string | null }) => [u.id, u.status, u.commit])).toEqual([
      ['u1', 'committed', u1],
      ['u2', 'committed', u2],
    ]);
    expect(JSON.stringify(r.body)).not.toContain(foreign);
    for (const sha of [u1, u2]) expect(sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('[ac:ac-get-unit-diff-wolane-w-watku-roli-bui] get_unit_diff called in a builder role thread returns the unit diff', async () => {
    const { client } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('get_unit_diff');
    fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'export const a = 3;\n');
    const r = await call(client, 'get_unit_diff');
    expect(r.isError).toBe(false);
    expect(r.body.files).toEqual([{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 }]);
    expect(r.body.diff).toContain('-export const a = 1;');
    expect(r.body.diff).toContain('+export const a = 3;');
  });

  it('[ac:ac-get-unit-diff-z-stat-true-zwraca-file] get_unit_diff with `stat: true` returns `files[]` with line counts and no diff text', async () => {
    const { client } = await connect(w, { role: 'verifier', unitId: 'u2' });
    fs.writeFileSync(path.join(w.root, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    fs.writeFileSync(path.join(w.root, 'src', 'new.ts'), 'one\ntwo\nthree\n');
    const r = await call(client, 'get_unit_diff', { stat: true });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      files: [
        { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'src/new.ts', status: 'added', additions: 3, deletions: 0 },
      ],
    });
    expect(r.body).not.toHaveProperty('diff');
  });

  it('[ac:ac-get-unit-diff-po-move-code-file-pokaz] get_unit_diff after move_code_file shows the file with status `renamed` and its old path in `from`, though the new path is not tracked yet', async () => {
    const { client } = await connect(w, { role: 'builder', unitId: 'u2', portionId: 'p2' });
    const moved = await call(client, 'move_code_file', { from: 'src/gone.ts', to: 'src/lib/kept.ts' });
    expect(moved.isError).toBe(false);
    // The new path is untracked: git itself lists it as `??`.
    expect(git(w.root, 'status', '--porcelain', '--untracked-files=all')).toContain('?? src/lib/kept.ts');
    const r = await call(client, 'get_unit_diff');
    expect(r.isError).toBe(false);
    expect(r.body.files).toEqual([{ path: 'src/lib/kept.ts', status: 'renamed', from: 'src/gone.ts', additions: 0, deletions: 0 }]);
    expect(r.body.diff).toContain('rename from src/gone.ts');
    expect(r.body.diff).toContain('rename to src/lib/kept.ts');
    // `path` finds it by either name.
    expect((await call(client, 'get_unit_diff', { path: 'src/gone.ts' })).body.files).toEqual(r.body.files);
  });

  it('[ac:ac-get-unit-diff-ponad-budzet-zwraca-tru] get_unit_diff over the budget returns `truncated` with `nextPath`, ending on a whole file; `fromPath` continues from it to the rest', async () => {
    for (const n of ['b1', 'b2', 'b3']) fs.writeFileSync(path.join(w.root, 'src', `${n}.ts`), `${`export const ${n} = '${'x'.repeat(200)}';\n`.repeat(3)}`);
    const { client } = await connect(w, { role: 'reviewer', unitId: 'u2' }, 't1', { diffBudgetChars: 1800 });
    const first = await call(client, 'get_unit_diff');
    expect(first.isError).toBe(false);
    expect(first.body.truncated).toBe(true);
    expect(first.body.files.length).toBeGreaterThan(0);
    expect(first.body.files.length).toBeLessThan(3);
    const shown: string[] = first.body.files.map((f: { path: string }) => f.path);
    // Whole files only: every listed file's diff is in full, the next one's not at all.
    for (const p of shown) expect(first.body.diff).toContain(`+++ b/${p}`);
    expect(first.body.nextPath).toBe(['src/b1.ts', 'src/b2.ts', 'src/b3.ts'][shown.length]);
    expect(first.body.diff).not.toContain(`b/${first.body.nextPath}`);

    const seen = [...shown];
    let next: string | undefined = first.body.nextPath;
    for (let guard = 0; next && guard < 5; guard++) {
      const more = await call(client, 'get_unit_diff', { fromPath: next });
      expect(more.isError).toBe(false);
      expect(more.body.files[0].path).toBe(next);
      seen.push(...more.body.files.map((f: { path: string }) => f.path));
      next = more.body.truncated ? more.body.nextPath : undefined;
    }
    expect(seen).toEqual(['src/b1.ts', 'src/b2.ts', 'src/b3.ts']);
  });

  it('[ac:ac-submit-result-buildera-bez-zmian-drze] submit_result of a builder with `status: finished` and no change of the tree in the role thread refuses NO_CHANGES — a change of the implementation file alone does not count', async () => {
    await snapshotBefore(builderPin);
    const { client } = await connect(w, builderPin, 'thread-b');
    // The loop's own file moving is not the builder's change.
    const file = readImplementationFile(w.impl, 'v1-to-v2')!;
    file.waves[1]!.units[0]!.portions[1]!.status = 'pending';
    file.decisions.push({ at: { wave: 'w2', unit: 'u2' }, reason: 'gate', question: 'q', answer: 'a', answeredAt: '2026-11-25T11:00:00Z', answeredBy: 'user' });
    writeImplementationFile(w.impl, file);

    const r = await call(client, 'submit_result', { result: { status: 'finished', deviations: [] } });
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('NO_CHANGES');
    expect(r.body.hint).toContain('confirmNoChanges: true');
    expect(w.results.has('thread-b')).toBe(false);

    // `stopped-early` is not refused; a change made in the thread lifts the refusal.
    const { client: other } = await connect(w, builderPin, 'thread-c');
    expect((await call(other, 'submit_result', { result: { status: 'stopped-early' } })).body).toEqual({ accepted: true });
    expect((await call(client, 'write_code_file', { path: 'src/made.ts', content: 'export const made = 1;\n' })).isError).toBe(false);
    expect((await call(client, 'submit_result', { result: { status: 'finished', deviations: [] } })).body).toEqual({ accepted: true });
    expect(w.results.take('thread-b')).toEqual({ role: 'builder', status: 'finished', deviations: [] });
  });

  it('[ac:ac-submit-result-buildera-bez-zmian-drze-2] submit_result of a builder with no change of the tree in the role thread and `confirmNoChanges: true` is accepted', async () => {
    await snapshotBefore(builderPin);
    const { client } = await connect(w, builderPin, 'thread-b');
    expect((await call(client, 'submit_result', { result: { status: 'finished', deviations: [] } })).body.code).toBe('NO_CHANGES');
    const r = await call(client, 'submit_result', { result: { status: 'finished', deviations: [] }, confirmNoChanges: true });
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({ accepted: true });
    expect(w.results.take('thread-b')).toEqual({ role: 'builder', status: 'finished', deviations: [] });
  });
});
