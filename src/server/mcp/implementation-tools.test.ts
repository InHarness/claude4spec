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
  readImplementationFile,
  serializeImplementationFile,
  writeImplementationFile,
} from '../implementations/implementation-file.js';
import {
  SpecProjectReadError,
  specProjectReleaseDiff,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import { DomainError } from '../services/tags.js';
import type { ImplementationBriefRef, ImplementationFile, ImplementationPin } from '../../shared/implementations.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';

// The production source's release-delta read, real by default; a test queues one answer at a time.
vi.mock('../code-spec-projects/spec-project-reads.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../code-spec-projects/spec-project-reads.js')>();
  return { ...actual, specProjectReleaseDiff: vi.fn(actual.specProjectReleaseDiff) };
});

const READ_HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: true, openWorldHint: null };

/** mcp-tool `implementation-tools-*`, verbatim from the records at 2.1.103. */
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
    description:
      'List the units your unit depends on, with their title, goal and status, so you can build on what they delivered. Takes no arguments.',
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
    description:
      'Read the changes your unit made to the code since it started (its base commit), tracked and new untracked files alike, without the implementation file itself.',
    params: [
      { name: 'path', type: 'string', required: false, description: 'Limit the diff to one file path relative to the repository root.' },
    ],
    hints: READ_HINTS,
  },
  'implementation-tools-submit-result': {
    server: 'implementation-tools',
    name: 'submit_result',
    description:
      "Hand your role's result to the implementation loop. This is the only way your work is recorded. The result is validated against your role's schema; on error, fix it and call again in the same turn.",
    params: [
      {
        name: 'result',
        type: 'object',
        required: true,
        description:
          'planner: { waves }. builder: { status: finished|stopped-early, deviations: [{ kind: drift|missing|incorrect|clarification, description }] }. verifier: { verdict: covered|gaps, findings: [{ file, line, text }] }. reviewer: { verdict: approve|changes, findings: [{ file, line, text }] }.',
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

interface World {
  root: string;
  head: string;
  file: ImplementationFile;
  results: PendingRoleResults;
  sources: ReturnType<typeof fakeSources>;
}

function world(sources = fakeSources()): World {
  const { root, head } = repo();
  const file = implementation(head);
  writeImplementationFile(root, file);
  return { root, head, file, results: new PendingRoleResults(), sources };
}

async function connect(w: World, pin: Partial<ImplementationPin> & { role: ImplementationPin['role'] }, threadId = 't1') {
  const server = buildImplementationToolsServer({
    threadId,
    pin: { implementationPath: implementationRelPath('v1-to-v2'), ...pin },
    codeRoot: w.root,
    projectId: 'code',
    sources: w.sources,
    results: w.results,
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

const fileText = (w: World) => fs.readFileSync(implementationAbsPath(w.root, 'v1-to-v2'), 'utf8');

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
  it('each role mounts its own tools on the server `implementation-tools`; the seven names are the records\'', async () => {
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
    expect(IMPLEMENTATION_TOOLS_BY_ROLE.builder).not.toContain('get_unit_diff');
    for (const role of ['planner', 'builder', 'verifier', 'reviewer'] as const) {
      expect(IMPLEMENTATION_TOOLS_BY_ROLE[role]).toContain('submit_result');
    }
  });

  it('the pin path is an implementation file path, or the tools refuse PIN_INVALID', async () => {
    expect(implementationIdFromPath('.claude4spec/implementations/v1-to-v2.json')).toBe('v1-to-v2');
    expect(implementationIdFromPath('elsewhere/v1-to-v2.json')).toBeNull();
    expect(implementationIdFromPath('.claude4spec/implementations/../x.json')).toBeNull();
    const w = world();
    const { client } = await connect(w, { role: 'planner', implementationPath: 'src/a.ts' });
    const r = await call(client, 'get_implementation_overview');
    expect(r.isError).toBe(true);
    expect(r.body.code).toBe('PIN_INVALID');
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

  it('[entity:implementation-tools-get-dependencies] get_dependencies: the record\'s name, description, no params, readOnly + idempotent hints — `units[]` of the pinned unit\'s `dependsOn` with id, title, goal, status and no SHA; a pin without a unit PIN_MISSING', async () => {
    const { client, server } = await connect(w, { role: 'verifier', unitId: 'u3' });
    expectToolMatchesToolRecord(declared(server, 'get_dependencies'), RECORDS['implementation-tools-get-dependencies']!);

    const r = await call(client, 'get_dependencies');
    expect(r.isError).toBe(false);
    expect(r.body).toEqual({
      units: [
        { id: 'u1', title: 'Store', goal: 'The store exists.', status: 'committed' },
        { id: 'u2', title: 'Tools', goal: 'The tools read the store.', status: 'building' },
      ],
    });
    expect(JSON.stringify(r.body)).not.toContain(w.head);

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

    writeImplementationFile(w.root, {
      ...w.file,
      waiting: { at: { wave: 'w2', unit: 'u2' }, since: '2026-11-25T11:00:00Z', reason: 'max-rounds', question: 'Go on?' },
    });
    expect((await call(client, 'get_implementation_overview')).body.waiting).toEqual({ reason: 'max-rounds', question: 'Go on?' });

    fs.rmSync(implementationAbsPath(w.root, 'v1-to-v2'));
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
    const file = readImplementationFile(w.root, 'v1-to-v2')!;
    file.waves[1]!.units[0]!.round = 2;
    writeImplementationFile(w.root, file);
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
      { path: 'src/a.ts', status: 'modified' },
      { path: 'src/gone.ts', status: 'deleted' },
      { path: 'src/new.ts', status: 'added' },
    ]);
    expect(r.body.diff).toContain('+export const a = 2;');
    expect(r.body.diff).toContain('+export const fresh = true;');
    expect(r.body.diff).not.toContain('.claude4spec/implementations');
    expect(r.body.diff).not.toContain('dist/out.js');

    const one = await call(client, 'get_unit_diff', { path: 'src/new.ts' });
    expect(one.body.files).toEqual([{ path: 'src/new.ts', status: 'added' }]);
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
    expect(after.body.files).toContainEqual({ path: 'src/later.ts', status: 'added' });
    expect(after.body.files).toContainEqual({ path: 'src/new.ts', status: 'added' });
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
