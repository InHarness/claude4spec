import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildCodeToolsServer, codeToolsOperations, CODE_TOOLS_SERVER } from './code-tools.js';
import { CATALOG } from '../operations/catalog.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { CodeRoots } from '../code-root/code-roots.js';
import { MAX_PATTERN_CHARS } from '../discovery/budget.js';
import { GitService } from '../services/git.js';
import { RootRegistry } from '../roots/registry.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { bindRegistryReactions, mountRegistryRoots } from '../workspace/root-registry-runtime.js';
import { registerCoreReactions, type CoreReactionContext } from '../workspace/core-reactions.js';
import { turnOperationPresent } from '../services/turn-mcp-servers.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
import type { SpecProjectReadSource, SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import type { ReleaseService } from '../services/release.js';
import type { ReleaseStateRead } from '../services/release-read.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';
import type { PageNode, Root, WsEvent } from '../../shared/types.js';

/**
 * 2.1.89 (M62 `m62l3ops`, `hi30kf0r`) — the `code-tools` server: the eight
 * mcp-tool records verbatim, the logic of each tool over a real project
 * directory (with and without a git repository), and the M62 criteria on the
 * code root's boundary and its tree.
 */

/**
 * 2.2.20 (M02 `l13model0`): a registry holds a `code` kind's root only with its
 * subject, so the rigs pass a Codebase Capability Model (type + `inEveryType`),
 * not a bare set.
 */
const CODEBASE_MODEL = capabilityModelOf(['sources', 'briefs', 'commands']);

const HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null };

/** mcp-tool `code-tools-*`, verbatim (params with their record defaults). */
const RECORDS: Record<string, WriteToolRecord & { defaults: Record<string, unknown> }> = {
  'code-tools-list-code-tree': {
    server: 'code-tools',
    name: 'list_code_tree',
    description:
      "List the entries of one directory in one code root of this project, read-only. The code roots and their directories are listed in `<project_roots>`. Paths are relative to the code root; excluded paths (`.git`, `node_modules`, `.claude4spec`, everything matched by the root's `.gitignore`) never appear. Use it to orient yourself before reading files. Returns entries sorted by path ascending, paginated with `total` and `hasMore`.",
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      { name: 'path', type: 'string', required: false, description: 'Directory relative to the code root; empty string means the top level of the root.' },
      { name: 'limit', type: 'number', required: false, description: 'Maximum number of entries to return.' },
      { name: 'offset', type: 'number', required: false, description: 'Number of entries to skip.' },
    ],
    hints: HINTS,
    defaults: { path: '', limit: 200, offset: 0 },
  },
  'code-tools-get-code-file': {
    server: 'code-tools',
    name: 'get_code_file',
    description:
      "Read one text file in one code root of this project, by root and path, optionally as it is on another git ref. The code roots and their directories are listed in `<project_roots>`. Use `ref` to read a different branch, tag or commit WITHOUT switching anything. A file larger than the response budget is read in a line window: pass `startLine`/`endLine` and continue from `endLine + 1`. Binary files are refused. Returns the text with line numbers bounds and `totalLines`.",
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      { name: 'path', type: 'string', required: true, description: 'File path relative to the code root.' },
      { name: 'ref', type: 'string', required: false, description: 'Branch, tag or commit SHA to read the file from; omitted means the working tree.' },
      { name: 'startLine', type: 'number', required: false, description: 'First line of the window, 1-based.' },
      { name: 'endLine', type: 'number', required: false, description: 'Last line of the window, inclusive; omitted means as far as the budget allows.' },
    ],
    hints: HINTS,
    defaults: { startLine: 1 },
  },
  'code-tools-search-code': {
    server: 'code-tools',
    name: 'search_code',
    description:
      "Search the text files of this project's code roots with a regular expression, matched per line, case-sensitive. Pass `rootId` to search one code root (ids are in `<project_roots>`); omit it to search all of them. Narrow the scan with `pathPrefix`, which needs `rootId`. Use it to find where a symbol, string or route is defined or used. Returns matching lines grouped by code root, sorted by path, then line, paginated with `total` and `hasMore`.",
    params: [
      { name: 'pattern', type: 'string', required: true, description: 'JavaScript regular expression body, matched against each line.' },
      { name: 'rootId', type: 'string', required: false, description: 'Identifier of the code root to search; omitted means every code root.' },
      { name: 'pathPrefix', type: 'string', required: false, description: 'Only files whose path, relative to the code root `rootId`, starts with this prefix are scanned. Requires `rootId`.' },
      { name: 'limit', type: 'number', required: false, description: 'Maximum number of matching lines to return.' },
      { name: 'offset', type: 'number', required: false, description: 'Number of matching lines to skip.' },
    ],
    hints: HINTS,
    defaults: { limit: 100, offset: 0 },
  },
  'code-tools-list-code-refs': {
    server: 'code-tools',
    name: 'list_code_refs',
    description:
      "List the git refs of this project's repository: the current HEAD, local branches, remote branches and tags. Use it before reading another branch with a `ref` parameter. Reading a ref never switches the working tree.",
    params: [],
    hints: HINTS,
    defaults: {},
  },
  'code-tools-list-code-commits': {
    server: 'code-tools',
    name: 'list_code_commits',
    description:
      "List commits of this project's repository, newest first, optionally limited to a ref range and to one path in one code root. The repository is one for all code roots. Use it to find when and why a file changed. Returns commit summaries and `hasMore`; read one commit in full with `get_code_commit`.",
    params: [
      { name: 'range', type: 'string', required: false, description: 'A ref or a git range such as `main..feature`; omitted means the history of HEAD.' },
      { name: 'rootId', type: 'string', required: false, description: 'Only commits touching this code root (an id from `<project_roots>`); omitted means the whole repository.' },
      { name: 'path', type: 'string', required: false, description: 'Only commits touching this path, relative to the code root `rootId`. Requires `rootId`.' },
      { name: 'limit', type: 'number', required: false, description: 'Maximum number of commits to return.' },
    ],
    hints: HINTS,
    defaults: { limit: 50 },
  },
  'code-tools-get-code-commit': {
    server: 'code-tools',
    name: 'get_code_commit',
    description:
      "Read one commit of this project's repository by SHA: its message, parents, changed files grouped by code root and the text diff of those files, cut to the response budget. Files outside every code root are only counted. Use it after `list_code_commits` or `get_code_blame` pointed you at a commit.",
    params: [{ name: 'sha', type: 'string', required: true, description: 'Full or abbreviated commit SHA.' }],
    hints: HINTS,
    defaults: {},
  },
  'code-tools-get-code-diff': {
    server: 'code-tools',
    name: 'get_code_diff',
    description:
      "Show the text diff between two git refs of this project's repository, or between a ref and the working tree of the code roots, optionally limited to one code root or one path in it, cut to the response budget. Changed files come grouped by code root; files outside every code root are only counted. Use it to compare branches or releases of the code, or `from: \"HEAD\"` without `to` to see uncommitted changes, without switching anything.",
    params: [
      { name: 'from', type: 'string', required: true, description: 'Base ref: branch, tag or commit SHA.' },
      {
        name: 'to',
        type: 'string',
        required: false,
        description: 'Compared ref; omit to compare against the working tree of the code roots, untracked files included except those the root excludes.',
      },
      { name: 'rootId', type: 'string', required: false, description: 'Only changes in this code root (an id from `<project_roots>`); omitted means every code root.' },
      { name: 'path', type: 'string', required: false, description: 'Only changes under this path, relative to the code root `rootId`. Requires `rootId`.' },
    ],
    hints: HINTS,
    defaults: {},
  },
  'code-tools-get-code-blame': {
    server: 'code-tools',
    name: 'get_code_blame',
    description:
      'Show which commit last changed each line of a range of one file in one code root, on a given ref. The code roots and their directories are listed in `<project_roots>`. Use it to find the commit behind a specific piece of code, then read that commit with `get_code_commit`.',
    params: [
      { name: 'rootId', type: 'string', required: true, description: 'Identifier of the code root, one of the ids in `<project_roots>`.' },
      { name: 'path', type: 'string', required: true, description: 'File path relative to the code root.' },
      { name: 'ref', type: 'string', required: false, description: 'Branch, tag or commit SHA to blame at.' },
      { name: 'startLine', type: 'number', required: true, description: 'First line of the range, 1-based.' },
      { name: 'endLine', type: 'number', required: true, description: 'Last line of the range, inclusive.' },
    ],
    hints: HINTS,
    defaults: { ref: 'HEAD' },
  },
};

// --- fixture ------------------------------------------------------------------

const tmpDirs: string[] = [];
const runtimes: FileWatchRuntime[] = [];

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix = 'c4s-code-tools-'): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(d);
  return d;
}

function write(cwd: string, rel: string, text = 'x\n'): void {
  const abs = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Ada',
  GIT_AUTHOR_EMAIL: 'ada@example.com',
  GIT_COMMITTER_NAME: 'Ada',
  GIT_COMMITTER_EMAIL: 'ada@example.com',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

/** 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`. */
const CODE_ROOT: Root = { id: 'code', name: 'Code', dir: '.', kind: 'sources' };
const CODE_SOURCE = 'sources:code';
const PAGES_ONLY: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];
const USER_ROOTS: Root[] = [...PAGES_ONLY, CODE_ROOT];

/** A project directory with code, the subject `sources`, optionally a repository with a `feature` branch. */
function project(opts: { repo?: boolean; budgetChars?: number } = {}) {
  const cwd = tmp();
  write(cwd, 'pages/doc.md', '# Doc\n');
  write(cwd, 'src/main.ts', 'export const main = 1;\nconsole.log(main);\n');
  write(cwd, 'src/util.ts', 'export function util() {\n  return 2;\n}\n');
  write(cwd, '.github/workflows/ci.yml', 'name: ci\n');
  write(cwd, '.gitignore', 'out/\n*.log\n');
  write(cwd, 'out/bundle.js', 'bundle\n');
  write(cwd, 'app.log', 'log\n');
  write(cwd, 'node_modules/pkg/index.js', 'module.exports = 1;\n');
  write(cwd, 'Makefile', 'all:\n\techo main\n');
  fs.writeFileSync(path.join(cwd, 'logo.txt'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  if (opts.repo) {
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'init');
    git(cwd, 'checkout', '-q', '-b', 'feature');
    write(cwd, 'src/main.ts', 'export const main = 42; // feature\nconsole.log(main);\n');
    git(cwd, 'commit', '-q', '-am', 'feature change');
    git(cwd, 'tag', 'v1');
    git(cwd, 'checkout', '-q', 'main');
  }
  const registry = new RootRegistry(USER_ROOTS, { capabilities: CODEBASE_MODEL });
  const root = registry.byKind('sources')[0]!;
  const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, {
    sourceRootDirs: [cwd],
    hasPages: true,
  });
  const reader = new CodeRootReader({ cwd, root, git: gitService, budgetChars: opts.budgetChars });
  return { cwd, registry, root, reader };
}

async function connect(reader: CodeRootReader) {
  const server = buildCodeToolsServer({ reader, projectId: 'p1', specProjects: NO_SPEC_PROJECTS });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

/** 2.1.169 (M62 `bo0doz5l`): the file operations addressed by `(rootId, path)`. */
const ROOTED = new Set(['list_code_tree', 'get_code_file', 'get_code_blame']);
/** 2.1.169 (M62 `56jbdmmg`): an optional `rootId`, required by the path argument named here. */
const ROOTED_PATH: Record<string, string> = { search_code: 'pathPrefix', list_code_commits: 'path', get_code_diff: 'path' };

/**
 * One tool call; a rooted tool without `rootId` in `args` — or an optionally
 * rooted one given its path argument — reads the fixture's code root.
 */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const needsRoot = ROOTED.has(name) || (ROOTED_PATH[name] !== undefined && ROOTED_PATH[name]! in args);
  const withRoot = needsRoot && !('rootId' in args) ? { rootId: CODE_ROOT.id, ...args } : args;
  const res = await client.callTool({ name, arguments: withRoot });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
}

/** 2.1.169: the hits of a grouped `search_code` answer, flat, in order. */
const hitsOf = (body: Record<string, any>): Array<{ path: string; line: number; text: string }> =>
  (body.roots as Array<{ hits: Array<{ path: string; line: number; text: string }> }>).flatMap((g) => g.hits);

/** sha256 (hex) of a file's raw bytes. */
const sha256Of = (abs: string): string => createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

const entryPaths = (body: Record<string, any>): string[] => (body.entries as Array<{ path: string }>).map((e) => e.path);

/** Every path of a facade tree, depth first. */
function treePaths(nodes: PageNode[]): string[] {
  return nodes.flatMap((n) => [n.path, ...(n.children ? treePaths(n.children) : [])]);
}

const NOOP = { onChange: () => {}, onUnlink: () => {} };
function coreCtx(events: WsEvent[]): CoreReactionContext {
  return {
    ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
    frontmatterIndexer: NOOP,
    anchorInjectionFor: () => NOOP,
    sectionIndexer: NOOP,
    todosIndexer: NOOP,
    linkIndexer: NOOP,
    versionCapture: NOOP,
    entityIndexer: NOOP,
    releaseIndexer: NOOP,
    sidebarReducer: NOOP,
  };
}
registerCoreReactions();

/** The registry mounted the way the project context mounts it; the `sources` facade's tree. */
async function mountSources(cwd: string, registry: RootRegistry) {
  const runtime = new FileWatchRuntime({ fsEvents: false });
  runtimes.push(runtime);
  const w = runtime.scoped(`context:code-tools#${tmpDirs.length}`);
  const mounted = await mountRegistryRoots({ cwd, registry, userRoots: USER_ROOTS, w });
  const events: WsEvent[] = [];
  bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(w, coreCtx(events)), mounted.namespaceByRootId);
  const facade = mounted.rootRuntimes.find((r) => r.kind === 'sources')!;
  return { w, tree: async () => treePaths(await facade.pages.listTree()) };
}

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
};

// --- the records ----------------------------------------------------------------

describe('code-tools — the server and its eight tools (M62 m62l3ops)', () => {
  it('[entity:code-tools-list-code-tree] [entity:code-tools-get-code-file] [entity:code-tools-search-code] [entity:code-tools-list-code-refs] [entity:code-tools-list-code-commits] [entity:code-tools-get-code-commit] [entity:code-tools-get-code-diff] [entity:code-tools-get-code-blame] the server `code-tools` registers the eight tools', async () => {
    const { reader } = project();
    const { client, server } = await connect(reader);
    expect(CODE_TOOLS_SERVER).toBe('code-tools');
    // The records carry no order between them; the declaration order is the
    // `<tooling>` line's (`szablon-tooling-code-tools`, M62 `fquip4c8`).
    // 2.1.95: the server also carries the three M64 reads (below), so the eight are among its tools.
    const names = Object.values(RECORDS).map((r) => r.name);
    expect(server.tools.map((t) => t.name)).toEqual(expect.arrayContaining(names));
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining(names));
  });

  for (const [slug, record] of Object.entries(RECORDS)) {
    it(`[entity:${slug}] ${record.name}: the record's name, description verbatim, parameters (type, required, description, defaults) and readOnlyHint alone`, async () => {
      const { reader } = project();
      const { client, server } = await connect(reader);
      expectToolMatchesToolRecord(
        server.tools.find((t) => t.name === record.name),
        record,
      );
      const listed = (await client.listTools()).tools.find((t) => t.name === record.name)!;
      expect(listed.annotations).toEqual({ readOnlyHint: true });
      const props = (listed.inputSchema.properties ?? {}) as Record<string, { default?: unknown }>;
      for (const [param, value] of Object.entries(record.defaults)) expect(props[param]?.default, param).toEqual(value);
      expect([...(listed.inputSchema.required ?? [])].sort()).toEqual(
        record.params.filter((p) => p.required).map((p) => p.name).sort(),
      );
    });
  }

  it('[section:hi30kf0r] 2.2.20: the server has no mount condition and no subject gate of its own — its tools are in a turn whose cell `sources:read` passes, and not where that cell does not pass', () => {
    const row = CONTEXT_TYPE_REGISTRY.code_reader;
    expect(row.cells.self).toContain('sources:read');
    expect(turnOperationPresent(row, { parentThreadId: null, capabilities: new Set(['sources']) }, 'get_code_file')).toBe(true);
    expect(turnOperationPresent(row, { parentThreadId: null, capabilities: new Set(['pages']) }, 'get_code_file')).toBe(false);
  });

  it('[section:dntcorie] [section:hi30kf0r] 2.2.20: without a `roots[]` entry of kind `sources` the registry has no code root — no root ⇒ no code-tools server, whatever the subjects; with the entry, the root sits at the entry\'s dir', () => {
    expect(new RootRegistry(PAGES_ONLY).list().some((r) => r.kind === 'sources')).toBe(false);
    expect(new RootRegistry(PAGES_ONLY, { capabilities: CODEBASE_MODEL }).byKind('sources')).toEqual([]);
    const withEntry = new RootRegistry([...PAGES_ONLY, { ...CODE_ROOT, dir: 'api' }], { capabilities: CODEBASE_MODEL });
    expect(withEntry.byKind('sources').map((r) => [r.id, r.dir])).toEqual([['code', 'api']]);
  });
});

// --- logic ---------------------------------------------------------------------

describe('code-tools — logic of each tool', () => {
  it('[entity:code-tools-list-code-tree] [entity:list-code-tree] one level, by path ascending, files with size, paged with total/hasMore; outside → CODE_PATH_NOT_FOUND, excluded → CODE_PATH_EXCLUDED, a bad limit → INVALID_ARGUMENT', async () => {
    const { reader, cwd } = project();
    const { client } = await connect(reader);
    const top = await call(client, 'list_code_tree');
    expect(top.isError).toBe(false);
    expect(top.body.path).toBe('');
    const paths = entryPaths(top.body);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toEqual(['.github', '.gitignore', 'Makefile', 'logo.txt', 'pages', 'src']);
    expect(top.body.total).toBe(6);
    expect(top.body.hasMore).toBe(false);
    const src = await call(client, 'list_code_tree', { path: 'src' });
    expect(src.body.entries).toEqual([
      { path: 'src/main.ts', kind: 'file', size: fs.statSync(path.join(cwd, 'src/main.ts')).size },
      { path: 'src/util.ts', kind: 'file', size: fs.statSync(path.join(cwd, 'src/util.ts')).size },
    ]);
    expect((top.body.entries as Array<{ path: string; kind: string; size?: number }>).find((e) => e.path === 'src')).toEqual({ path: 'src', kind: 'dir' });
    const page = await call(client, 'list_code_tree', { limit: 2, offset: 1 });
    expect(entryPaths(page.body)).toEqual(['.gitignore', 'Makefile']);
    expect(page.body.total).toBe(6);
    expect(page.body.hasMore).toBe(true);
    expect((await call(client, 'list_code_tree', { path: '../' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'list_code_tree', { path: 'missing' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'list_code_tree', { path: 'node_modules' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'list_code_tree', { limit: 0 })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:list-code-tree] a list over the response budget is cut and hasMore is true', async () => {
    const { reader, cwd } = project({ budgetChars: 900 });
    for (let i = 0; i < 40; i += 1) write(cwd, `many/file-${String(i).padStart(2, '0')}.ts`);
    const result = await reader.listTree({ path: 'many' });
    expect(result.total).toBe(40);
    expect(result.entries.length).toBeGreaterThan(0);
    expect(result.entries.length).toBeLessThan(40);
    expect(result.hasMore).toBe(true);
  });

  it('[entity:code-tools-get-code-file] [entity:get-code-file] the whole text with startLine/endLine/totalLines, ref null and the file\'s sha256 `hash`; a line window; a binary file (by content) → CODE_FILE_BINARY; a file without extension is text', async () => {
    const { reader, cwd } = project();
    const { client } = await connect(reader);
    const whole = await call(client, 'get_code_file', { path: 'src/util.ts' });
    expect(whole.body).toEqual({
      rootId: 'code',
      path: 'src/util.ts',
      ref: null,
      content: 'export function util() {\n  return 2;\n}',
      startLine: 1,
      endLine: 3,
      totalLines: 3,
      truncated: false,
      hash: sha256Of(path.join(cwd, 'src/util.ts')),
    });
    const win = await call(client, 'get_code_file', { path: 'src/util.ts', startLine: 2, endLine: 2 });
    expect(win.body).toMatchObject({ content: '  return 2;', startLine: 2, endLine: 2, totalLines: 3, truncated: false });
    expect((await call(client, 'get_code_file', { path: 'Makefile' })).body.content).toBe('all:\n\techo main');
    expect((await call(client, 'get_code_file', { path: 'logo.txt' })).body.code).toBe('CODE_FILE_BINARY');
    expect((await call(client, 'get_code_file', { path: 'src/util.ts', startLine: 9 })).body.code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'get_code_file', { path: 'src' })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[ac:ac-get-code-file-zwraca-ten-sam-hash-prz] [entity:code-tools-get-code-file] [entity:get-code-file] get_code_file returns the same `hash` for a line window and for the whole file — sha256 of the raw bytes of the whole file (BOM and CRLF included), also for a window cut by the budget; with `ref`, of the version at that ref', async () => {
    const { reader, cwd } = project({ repo: true, budgetChars: 2_000 });
    // BOM + CRLF line endings: the hash is of the raw bytes, not of the text the window shows.
    const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('alpha\r\nbeta\r\ngamma\r\n', 'utf8')]);
    fs.writeFileSync(path.join(cwd, 'src/crlf.ts'), raw);
    const expected = createHash('sha256').update(raw).digest('hex');
    const { client } = await connect(reader);
    const whole = await call(client, 'get_code_file', { path: 'src/crlf.ts' });
    expect(whole.isError).toBe(false);
    expect(whole.body.hash).toBe(expected);
    const win = await call(client, 'get_code_file', { path: 'src/crlf.ts', startLine: 2, endLine: 2 });
    expect(win.body.startLine).toBe(2);
    expect(win.body.endLine).toBe(2);
    expect(win.body.hash).toBe(whole.body.hash);

    // A file longer than the budget: every window (the first, the next) carries the hash of the whole file.
    const long = Array.from({ length: 500 }, (_, i) => `const line${i} = ${i};`).join('\n') + '\n';
    write(cwd, 'src/long.ts', long);
    const longHash = sha256Of(path.join(cwd, 'src/long.ts'));
    const first = await call(client, 'get_code_file', { path: 'src/long.ts' });
    expect(first.body.truncated).toBe(true);
    expect(first.body.hash).toBe(longHash);
    const next = await call(client, 'get_code_file', { path: 'src/long.ts', startLine: first.body.endLine + 1 });
    expect(next.body.hash).toBe(longHash);

    // With `ref`: the hash of the version at that ref, the same for a window and the whole file.
    const featureBytes = Buffer.from('export const main = 42; // feature\nconsole.log(main);\n', 'utf8');
    const featureHash = createHash('sha256').update(featureBytes).digest('hex');
    const atRef = await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'feature' });
    expect(atRef.body.hash).toBe(featureHash);
    expect((await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'feature', startLine: 2, endLine: 2 })).body.hash).toBe(featureHash);
    expect((await call(client, 'get_code_file', { path: 'src/main.ts' })).body.hash).not.toBe(featureHash);
  });

  it('[ac:ac-get-code-file-zwraca-ten-sam-hash-prz] a blob at a ref larger than the read cap still hashes the whole blob, the same in every window', async () => {
    const cwd = tmp();
    const big = Array.from({ length: 2_000 }, (_, i) => `row ${i}`).join('\n') + '\n';
    write(cwd, 'pages/doc.md', '# Doc\n');
    write(cwd, 'src/big.ts', big);
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'big');
    const registry = new RootRegistry(USER_ROOTS, { capabilities: CODEBASE_MODEL });
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd], hasPages: true });
    const reader = new CodeRootReader({ cwd, root: registry.byKind('sources')[0]!, git: gitService, maxFileBytes: 1_000 });
    const expected = createHash('sha256').update(big, 'utf8').digest('hex');
    const fromDisk = await reader.getFile({ path: 'src/big.ts' });
    expect(fromDisk.truncated).toBe(true);
    expect(fromDisk.hash).toBe(expected);
    const atRef = await reader.getFile({ path: 'src/big.ts', ref: 'main' });
    expect(atRef.truncated).toBe(true);
    expect(atRef.hash).toBe(expected);
    expect((await reader.getFile({ path: 'src/big.ts', ref: 'main', startLine: 3, endLine: 4 })).hash).toBe(expected);
  });

  it('the whole-blob hash at a ref goes through the injected history primitive `hashFileAtRef`, and its failure is GIT_UNAVAILABLE (rev-0001)', async () => {
    const cwd = tmp();
    write(cwd, 'pages/doc.md', '# Doc\n');
    write(cwd, 'src/big.ts', 'x'.repeat(5_000) + '\n');
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'big');
    const registry = new RootRegistry(USER_ROOTS, { capabilities: CODEBASE_MODEL });
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd], hasPages: true });
    const asked: Array<[string, string]> = [];
    const withHash = (hash: string | null) =>
      new CodeRootReader({
        cwd,
        root: registry.byKind('sources')[0]!,
        git: Object.assign(Object.create(gitService) as GitService, {
          hashFileAtRef: async (ref: string, relPath: string) => {
            asked.push([ref, relPath]);
            return hash;
          },
        }),
        maxFileBytes: 1_000,
      });
    expect((await withHash('f'.repeat(64)).getFile({ path: 'src/big.ts', ref: 'main' })).hash).toBe('f'.repeat(64));
    expect(asked).toEqual([['main', 'src/big.ts']]);
    await expect(withHash(null).getFile({ path: 'src/big.ts', ref: 'main' })).rejects.toMatchObject({ code: 'GIT_UNAVAILABLE' });
  });

  it('[ac-get-code-file-dla-pliku-dluzszego-niz] a file longer than the limit returns a line window with truncated: true and the totalLines of the whole file, ending on a full line', async () => {
    const { reader, cwd } = project({ budgetChars: 2_000 });
    const lines = Array.from({ length: 500 }, (_, i) => `const line${i} = ${i};`);
    write(cwd, 'src/long.ts', lines.join('\n') + '\n');
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_file', { path: 'src/long.ts' });
    expect(isError).toBe(false);
    expect(body.truncated).toBe(true);
    expect(body.totalLines).toBe(500);
    expect(body.startLine).toBe(1);
    expect(body.endLine).toBeLessThan(500);
    // The window ends on a full line: exactly lines startLine..endLine, none cut.
    expect(body.content).toBe(lines.slice(0, body.endLine).join('\n'));
    // Continuing from endLine + 1 reads the next window.
    const next = await call(client, 'get_code_file', { path: 'src/long.ts', startLine: body.endLine + 1 });
    expect(next.body.startLine).toBe(body.endLine + 1);
    expect(next.body.content.split('\n')[0]).toBe(lines[body.endLine]);
    expect(next.body.totalLines).toBe(500);
  });

  it('[ac-get-code-file-dla-sciezki-wykluczonej] get_code_file for an excluded path refuses CODE_PATH_EXCLUDED (node_modules, .git, nested .claude4spec, a .gitignore match)', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'packages/app/.claude4spec/config.json', '{}\n');
    const { client } = await connect(reader);
    for (const p of ['node_modules/pkg/index.js', '.git/HEAD', 'packages/app/.claude4spec/config.json', 'out/bundle.js', 'app.log']) {
      const { isError, body } = await call(client, 'get_code_file', { path: p });
      expect(isError, p).toBe(true);
      expect(body.code, p).toBe('CODE_PATH_EXCLUDED');
    }
    // Also with a ref: the exclusion is the root's, not the working tree's.
    expect((await call(client, 'get_code_file', { path: 'node_modules/pkg/index.js', ref: 'main' })).body.code).toBe('CODE_PATH_EXCLUDED');
  });

  it('[ac-get-code-file-dla-sciezki-wewnatrz-gi] get_code_file for a path inside `.git` in a subdirectory refuses CODE_PATH_EXCLUDED', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'vendor/lib/.git/config', '[core]\n');
    write(cwd, 'vendor/lib/.git/hooks/pre-commit', '#!/bin/sh\nexit 0\n');
    write(cwd, 'vendor/lib/index.ts', 'export const lib = 1;\n');
    const { client } = await connect(reader);
    for (const p of ['vendor/lib/.git/config', 'vendor/lib/.git/hooks/pre-commit', './vendor/lib/.git/config']) {
      const { isError, body } = await call(client, 'get_code_file', { path: p });
      expect(isError, p).toBe(true);
      expect(body.code, p).toBe('CODE_PATH_EXCLUDED');
    }
    // The rest of the nested tree is code; the tree does not show the nested `.git`.
    expect((await call(client, 'get_code_file', { path: 'vendor/lib/index.ts' })).body.totalLines).toBe(1);
    const tree = await call(client, 'list_code_tree', { path: 'vendor/lib' });
    expect(entryPaths(tree.body)).toEqual(['vendor/lib/index.ts']);
  });

  it('[ac-get-code-file-dla-symlinku-prowadzace] get_code_file for a symlink leading outside the root refuses CODE_PATH_NOT_FOUND', async () => {
    const { reader, cwd } = project();
    const outside = tmp('c4s-outside-');
    write(outside, 'secret.txt', 'secret\n');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(cwd, 'src/leak.ts'));
    fs.symlinkSync(outside, path.join(cwd, 'src/leakdir'));
    const { client } = await connect(reader);
    const file = await call(client, 'get_code_file', { path: 'src/leak.ts' });
    expect(file.isError).toBe(true);
    expect(file.body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'get_code_file', { path: 'src/leakdir/secret.txt' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    // The tree treats it as non-existent too; a link inside the root is followed.
    fs.symlinkSync(path.join(cwd, 'src/util.ts'), path.join(cwd, 'src/alias.ts'));
    const tree = await call(client, 'list_code_tree', { path: 'src' });
    expect(entryPaths(tree.body)).toEqual(['src/alias.ts', 'src/main.ts', 'src/util.ts']);
    expect((await call(client, 'get_code_file', { path: 'src/alias.ts' })).body.totalLines).toBe(3);
  });

  it('[ac-get-code-file-ze-sciezka-zawierajaca] get_code_file with a path containing `..` that leaves the root refuses CODE_PATH_NOT_FOUND', async () => {
    const { reader, cwd } = project();
    write(path.dirname(cwd), `${path.basename(cwd)}-sibling.txt`, 'outside\n');
    tmpDirs.push(path.join(path.dirname(cwd), `${path.basename(cwd)}-sibling.txt`));
    const { client } = await connect(reader);
    for (const p of [`../${path.basename(cwd)}-sibling.txt`, 'src/../../etc/passwd', '..', path.join(cwd, 'src/main.ts')]) {
      const { isError, body } = await call(client, 'get_code_file', { path: p });
      expect(isError, p).toBe(true);
      expect(body.code, p).toBe('CODE_PATH_NOT_FOUND');
    }
    // A `..` that stays inside the root is just a path.
    expect((await call(client, 'get_code_file', { path: 'src/../src/util.ts' })).body.path).toBe('src/util.ts');
  });

  it('[ac-get-code-file-z-nieznanym-ref-odmawia] get_code_file with an unknown ref refuses GIT_REF_NOT_FOUND', async () => {
    const { reader } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'no-such-branch' });
    expect(isError).toBe(true);
    expect(body.code).toBe('GIT_REF_NOT_FOUND');
  });

  it('[ac-get-code-file-z-ref-innej-galezi-zwra] get_code_file with the ref of another branch returns the file content of that ref', async () => {
    const { reader } = project({ repo: true });
    const { client } = await connect(reader);
    const feature = await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'feature' });
    expect(feature.isError).toBe(false);
    expect(feature.body.ref).toBe('feature');
    expect(feature.body.content).toBe('export const main = 42; // feature\nconsole.log(main);');
    // The working tree (on main) still has its own content.
    expect((await call(client, 'get_code_file', { path: 'src/main.ts' })).body.content).toBe('export const main = 1;\nconsole.log(main);');
    // A tag and a SHA are refs too.
    expect((await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'v1' })).body.content).toContain('42');
  });

  it('[ac-get-code-file-z-ref-nie-zmienia-drzew] get_code_file with a ref does not change the working tree (HEAD, the branch, the index and the files stay as they were)', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'src/util.ts', 'export function util() {\n  return 3; // local edit\n}\n');
    const snapshot = () => ({
      head: git(cwd, 'rev-parse', 'HEAD'),
      branch: git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'),
      status: git(cwd, 'status', '--porcelain'),
      index: fs.readFileSync(path.join(cwd, '.git/index')).toString('base64'),
      main: fs.readFileSync(path.join(cwd, 'src/main.ts'), 'utf8'),
      util: fs.readFileSync(path.join(cwd, 'src/util.ts'), 'utf8'),
    });
    const before = snapshot();
    const { client } = await connect(reader);
    const read = await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'feature' });
    expect(read.body.content).toContain('42');
    expect(snapshot()).toEqual(before);
    expect(before.branch).toBe('main');
  });

  it('[ac-w-katalogu-kodu-bez-repozytorium-git-2] in a code directory without a git repository get_code_file without ref returns the file content', async () => {
    const { reader } = project({ repo: false });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_file', { path: 'src/main.ts' });
    expect(isError).toBe(false);
    expect(body.content).toBe('export const main = 1;\nconsole.log(main);');
    expect(body.ref).toBeNull();
    // Only a read from a ref needs the repository.
    expect((await call(client, 'get_code_file', { path: 'src/main.ts', ref: 'main' })).body.code).toBe('GIT_UNAVAILABLE');
  });

  it('[ac-w-katalogu-kodu-bez-repozytorium-git] in a code directory without a git repository list_code_commits refuses GIT_UNAVAILABLE, and the file operations go on working', async () => {
    const { reader } = project({ repo: false });
    const { client } = await connect(reader);
    const commits = await call(client, 'list_code_commits');
    expect(commits.isError).toBe(true);
    expect(commits.body.code).toBe('GIT_UNAVAILABLE');
    for (const [name, args] of [
      ['list_code_refs', {}],
      ['get_code_commit', { sha: 'HEAD' }],
      ['get_code_diff', { from: 'main', to: 'feature' }],
      ['get_code_blame', { path: 'src/main.ts', startLine: 1, endLine: 1 }],
    ] as const) {
      expect((await call(client, name, args)).body.code, name).toBe('GIT_UNAVAILABLE');
    }
    expect((await call(client, 'list_code_tree')).isError).toBe(false);
    expect((await call(client, 'search_code', { pattern: 'main' })).isError).toBe(false);
  });

  it('[entity:code-tools-search-code] [entity:search-code] per-line regex, case-sensitive, sorted by path then line, paged with total/hasMore; excluded paths and binary files are not scanned; a bad pattern → INVALID_ARGUMENT; pathPrefix narrows the scan', async () => {
    const { reader } = project();
    const { client } = await connect(reader);
    const all = await call(client, 'search_code', { pattern: 'main' });
    expect(all.body.roots.map((g: { rootId: string }) => g.rootId)).toEqual([CODE_ROOT.id]);
    expect(hitsOf(all.body)).toEqual([
      { path: 'Makefile', line: 2, text: '\techo main' },
      { path: 'src/main.ts', line: 1, text: 'export const main = 1;' },
      { path: 'src/main.ts', line: 2, text: 'console.log(main);' },
    ]);
    expect(all.body).toMatchObject({ total: 3, hasMore: false, truncated: false });
    expect((await call(client, 'search_code', { pattern: 'MAIN' })).body.total).toBe(0);
    // node_modules (`module.exports`), out/ (`bundle`) and the binary file are not scanned.
    expect((await call(client, 'search_code', { pattern: 'module\\.exports|bundle|PNG' })).body.total).toBe(0);
    const page = await call(client, 'search_code', { pattern: 'main', limit: 1, offset: 1 });
    expect(page.body).toMatchObject({ roots: [{ rootId: CODE_ROOT.id, hits: [{ path: 'src/main.ts', line: 1 }] }], total: 3, hasMore: true });
    expect((await call(client, 'search_code', { pattern: 'main', pathPrefix: 'src/' })).body.total).toBe(2);
    expect(hitsOf((await call(client, 'search_code', { pattern: 'util', pathPrefix: 'src/ut' })).body).map((h) => h.path)).toEqual([
      'src/util.ts',
    ]);
    expect((await call(client, 'search_code', { pattern: '(' })).body.code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'search_code', { pattern: 'x', pathPrefix: 'node_modules' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'search_code', { pattern: 'x', pathPrefix: '../x' })).body.code).toBe('CODE_PATH_NOT_FOUND');
  });

  it('[entity:search-code] [entity:code-tools-search-code] a symlinked directory given as pathPrefix (`self -> .`, `s -> src`) is scanned under its resolved path: `.git` and anchored `.gitignore` lines still exclude, hits keep the addressed path (rev-0001)', async () => {
    const { reader, cwd } = project({ repo: true });
    fs.appendFileSync(path.join(cwd, '.gitignore'), 'src/secret/\n');
    write(cwd, 'src/secret/k.txt', 'TOKEN secret\n');
    write(cwd, 'src/ok.ts', 'TOKEN ok\n');
    fs.appendFileSync(path.join(cwd, '.git/config'), '# TOKEN in git\n');
    fs.symlinkSync('.', path.join(cwd, 'self'));
    fs.symlinkSync('src', path.join(cwd, 's'));
    const { client } = await connect(reader);
    const hitPaths = async (pathPrefix?: string) => {
      const res = await call(client, 'search_code', { pattern: 'TOKEN', ...(pathPrefix === undefined ? {} : { pathPrefix }) });
      expect(res.isError, String(pathPrefix)).toBe(false);
      return hitsOf(res.body).map((h) => h.path);
    };
    expect(await hitPaths()).toEqual(['src/ok.ts']);
    expect(await hitPaths('self')).toEqual(['self/src/ok.ts']);
    expect(await hitPaths('self/')).toEqual(['self/src/ok.ts']);
    expect(await hitPaths('s')).toEqual(['s/ok.ts']);
    expect(await hitPaths('s/')).toEqual(['s/ok.ts']);
    expect(await hitPaths('s/sec')).toEqual([]);
    expect(await hitPaths('self/.gi')).toEqual([]);
    // A prefix whose resolved path is excluded refuses, as get_code_file does.
    for (const p of ['self/.git', 's/secret', 'self/src/secret', 'self/node_modules']) {
      expect((await call(client, 'search_code', { pattern: 'TOKEN', pathPrefix: p })).body.code, p).toBe('CODE_PATH_EXCLUDED');
      expect((await call(client, 'get_code_file', { path: `${p}/x` })).body.code, p).toMatch(/^CODE_PATH_(EXCLUDED|NOT_FOUND)$/);
    }
    expect((await call(client, 'get_code_file', { path: 'self/.git/config' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'get_code_file', { path: 's/secret/k.txt' })).body.code).toBe('CODE_PATH_EXCLUDED');
  });

  it('[entity:list-code-tree] [entity:get-code-file] [entity:search-code] [entity:list-code-commits] [entity:get-code-commit] [entity:get-code-diff] [entity:get-code-blame] the root boundary holds the same in every operation: a symlink or `..` never reaches outside the root or into an excluded path', async () => {
    const { reader, cwd } = project({ repo: true });
    const outside = tmp('c4s-outside-');
    write(outside, 'secret.txt', 'TOKEN outside\n');
    fs.appendFileSync(path.join(cwd, '.gitignore'), 'src/secret/\n');
    write(cwd, 'src/secret/k.txt', 'TOKEN secret\n');
    fs.appendFileSync(path.join(cwd, '.git/config'), '# TOKEN in git\n');
    fs.symlinkSync('.', path.join(cwd, 'self'));
    fs.symlinkSync('src', path.join(cwd, 's'));
    fs.symlinkSync(outside, path.join(cwd, 'out-link'));
    // The links are committed too, so the history reads see them in the tree.
    git(cwd, 'add', 'self', 's', 'out-link', '.gitignore');
    git(cwd, 'commit', '-q', '-m', 'links');
    const { client } = await connect(reader);
    const leaks = (body: Record<string, any>) => JSON.stringify(body).includes('TOKEN');

    // list_code_tree: a link to the root lists the root's namespace under the link's name; no excluded entry, no way out.
    const viaSelf = await call(client, 'list_code_tree', { path: 'self' });
    expect(entryPaths(viaSelf.body)).not.toContain('self/.git');
    expect(entryPaths(viaSelf.body)).not.toContain('self/node_modules');
    expect(entryPaths(viaSelf.body)).toContain('self/src');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 's' })).body)).not.toContain('s/secret');
    expect(entryPaths((await call(client, 'list_code_tree', {})).body)).not.toContain('out-link');
    for (const p of ['self/.git', 's/secret', 'self/src/secret']) {
      expect((await call(client, 'list_code_tree', { path: p })).body.code, p).toBe('CODE_PATH_EXCLUDED');
    }
    for (const p of ['out-link', 's/../..', 'self/../x', '../x']) {
      expect((await call(client, 'list_code_tree', { path: p })).body.code, p).toBe('CODE_PATH_NOT_FOUND');
    }

    // get_code_file, working tree and at a ref: no excluded or outside content.
    for (const args of [
      { path: 'self/.git/config' },
      { path: 's/secret/k.txt' },
      { path: 'out-link/secret.txt' },
      { path: 's/../../x' },
      { path: 'self/.git/config', ref: 'main' },
      { path: 's/secret/k.txt', ref: 'main' },
      { path: 'out-link/secret.txt', ref: 'main' },
    ]) {
      const res = await call(client, 'get_code_file', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(leaks(res.body), JSON.stringify(args)).toBe(false);
    }

    // search_code: no prefix, a link prefix, a link outside, `..`.
    expect((await call(client, 'search_code', { pattern: 'TOKEN' })).body.total).toBe(0);
    for (const p of ['self', 's', 'self/src']) {
      expect((await call(client, 'search_code', { pattern: 'TOKEN', pathPrefix: p })).body.total, p).toBe(0);
    }
    // A link outside the root falls back to its parent and is not followed: a search with no hit, not an error.
    const viaOut = await call(client, 'search_code', { pattern: 'TOKEN', pathPrefix: 'out-link' });
    expect(viaOut.isError).toBe(false);
    expect(viaOut.body.total).toBe(0);
    expect((await call(client, 'search_code', { pattern: 'TOKEN', pathPrefix: 's/../../x' })).body.code).toBe('CODE_PATH_NOT_FOUND');

    // History reads go through git, which does not follow links in a tree: a path through a link reads nothing from its target.
    for (const p of ['s/secret/k.txt', 'self/.git/config', 'out-link/secret.txt']) {
      const blame = await call(client, 'get_code_blame', { path: p, startLine: 1, endLine: 1 });
      expect(blame.isError, p).toBe(true);
      expect(leaks(blame.body), p).toBe(false);
      const diff = await call(client, 'get_code_diff', { from: 'feature', to: 'main', path: p });
      expect(leaks(diff.body), p).toBe(false);
      const commits = await call(client, 'list_code_commits', { path: p });
      expect(leaks(commits.body), p).toBe(false);
    }
    expect((await call(client, 'get_code_blame', { path: 's/../../x', startLine: 1, endLine: 1 })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'get_code_diff', { from: 'feature', to: 'main', path: '../x' })).body.code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'list_code_commits', { path: 's/../../x' })).body.code).toBe('INVALID_ARGUMENT');
    // The commit that added the links carries their targets, never what they point at.
    const head = git(cwd, 'rev-parse', 'HEAD').trim();
    expect(leaks((await call(client, 'get_code_commit', { sha: head })).body)).toBe(false);
    expect(leaks((await call(client, 'get_code_diff', { from: 'feature', to: 'main' })).body)).toBe(false);
  });

  it('[entity:search-code] a run whose pattern budget is spent refuses SEARCH_BUDGET_EXCEEDED naming only the scope valves', async () => {
    const { cwd, root } = project();
    const reader = new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: -1 });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'search_code', { pattern: 'main' });
    expect(isError).toBe(true);
    expect(body.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(body.error ?? body.message).toMatch(/pattern/);
    expect(body.hint).toMatch(/`rootId`/);
    expect(body.hint).toMatch(/`pathPrefix`/);
    for (const other of ['limit', 'offset', 'timeout', 'budget']) expect(body.hint).not.toMatch(new RegExp(other));
  });

  it('[entity:code-tools-search-code] [ac:ac-wzorzec-search-code-dluzszy-niz-max-p] a pattern over MAX_PATTERN_CHARS refuses INVALID_ARGUMENT quoting the limit; exactly MAX_PATTERN_CHARS is accepted', async () => {
    const { reader } = project();
    const { client } = await connect(reader);
    const tooLong = await call(client, 'search_code', { pattern: 'a'.repeat(MAX_PATTERN_CHARS + 1) });
    expect(tooLong.isError).toBe(true);
    expect(tooLong.body.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(tooLong.body)).toContain(String(MAX_PATTERN_CHARS));
    expect(JSON.stringify(tooLong.body)).toContain(String(MAX_PATTERN_CHARS + 1));
    // The ceiling is checked before compiling: an over-long INVALID pattern still names the limit.
    const longInvalid = await call(client, 'search_code', { pattern: `(${'a'.repeat(MAX_PATTERN_CHARS)}` });
    expect(longInvalid.body.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(longInvalid.body)).toContain(String(MAX_PATTERN_CHARS));
    const atLimit = await call(client, 'search_code', { pattern: 'a'.repeat(MAX_PATTERN_CHARS) });
    expect(atLimit.isError).toBe(false);
    expect(atLimit.body.total).toBe(0);
    // An invalid pattern under the ceiling stays INVALID_ARGUMENT.
    expect((await call(client, 'search_code', { pattern: '(' })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:search-code] a run whose enumeration and reads are slow but whose matching is cheap does not refuse — only pattern execution is charged', async () => {
    const { cwd, root } = project();
    for (let i = 0; i < 20; i += 1) write(cwd, `src/many/f${String(i).padStart(2, '0')}.ts`, `export const main${i} = ${i};\n`);
    // A fake clock: every directory listing and every file open "takes" ten
    // seconds, matching takes no fake time at all.
    let fakeNow = 0;
    const clock = () => fakeNow;
    const readdir = fs.promises.readdir.bind(fs.promises);
    const open = fs.promises.open.bind(fs.promises);
    const readdirSpy = vi.spyOn(fs.promises, 'readdir').mockImplementation(((...a: Parameters<typeof readdir>) => {
      fakeNow += 10_000;
      return readdir(...a);
    }) as never);
    const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(((...a: Parameters<typeof open>) => {
      fakeNow += 10_000;
      return open(...a);
    }) as never);
    try {
      const reader = new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: 100, searchClock: clock });
      const { client } = await connect(reader);
      const res = await call(client, 'search_code', { pattern: 'main' });
      expect(res.isError, JSON.stringify(res.body)).toBe(false);
      expect(res.body.total).toBeGreaterThanOrEqual(22);
      expect(fakeNow).toBeGreaterThan(100);
    } finally {
      readdirSpy.mockRestore();
      openSpy.mockRestore();
    }
  });

  it('[entity:search-code] [entity:code-tools-search-code] [ac:ac-przebieg-wyszukiwania-ktory-wyczerpie] the pattern budget is charged by matching alone; a narrower pathPrefix completes', async () => {
    const { cwd, root } = project();
    // Each match "takes" 30 fake ms (two clock reads 30 ms apart); the budget
    // is 100 ms, so the run refuses once matching alone has spent it.
    for (let i = 0; i < 10; i += 1) write(cwd, `src/many/f${i}.ts`, 'export const x = 1;\n');
    let reads = 0;
    const clock = () => {
      reads += 1;
      return Math.floor(reads / 2) * 30;
    };
    const reader = new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: 100, searchClock: clock });
    const { client } = await connect(reader);
    const wide = await call(client, 'search_code', { pattern: 'x' });
    expect(wide.isError).toBe(true);
    expect(wide.body.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(wide.body.code).not.toBe('INVALID_ARGUMENT');
    expect(wide.body.hint).toMatch(/`pathPrefix`/);
    // The same pattern over a narrower prefix completes.
    reads = 0;
    const narrow = await call(client, 'search_code', { pattern: 'x', pathPrefix: 'src/many/f1.ts' });
    expect(narrow.isError, JSON.stringify(narrow.body)).toBe(false);
    expect(narrow.body.total).toBe(1);
  });

  it('[entity:search-code] the pattern budget is shared across the roots of one run', async () => {
    const cwd = tmp('c4s-code-roots-budget-');
    write(cwd, 'pages/doc.md', '# Doc\n');
    for (const dir of ['api', 'web']) {
      for (let i = 0; i < 3; i += 1) write(cwd, `${dir}/src/f${i}.ts`, 'export const x = 1;\n');
    }
    // Each match "takes" 30 fake ms (two clock reads 30 ms apart); the budget
    // is 100 ms. One root alone spends 90 ms over its three files and
    // completes; both roots in one run spend past 100 ms and refuse — only
    // if the one budget is carried from the first root into the second.
    let reads = 0;
    const clock = () => {
      reads += 1;
      return Math.floor(reads / 2) * 30;
    };
    const roots: Root[] = [
      ...PAGES_ONLY,
      { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
      { id: 'web', name: 'Web', dir: 'web', kind: 'sources' },
    ];
    const registry = new RootRegistry(roots, { capabilities: CODEBASE_MODEL });
    const readers = registry
      .byKind('sources')
      .map((root) => new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: 100, searchClock: clock }));
    const { client } = await connectRoots(new CodeRoots(readers));
    for (const rootId of ['api', 'web']) {
      reads = 0;
      const alone = await call(client, 'search_code', { pattern: 'x', rootId });
      expect(alone.isError, `${rootId}: ${JSON.stringify(alone.body)}`).toBe(false);
      expect(alone.body.total, rootId).toBe(3);
    }
    reads = 0;
    const both = await call(client, 'search_code', { pattern: 'x' });
    expect(both.body.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(both.body.hint).toMatch(/`rootId`/);
  });

  it('[entity:code-tools-list-code-refs] [entity:list-code-refs] HEAD, local branches, tags, names ascending — and nothing is switched', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'list_code_refs');
    expect(isError).toBe(false);
    expect(body).toEqual({
      head: { branch: 'main', sha: git(cwd, 'rev-parse', 'HEAD') },
      localBranches: ['feature', 'main'],
      remoteBranches: [],
      tags: ['v1'],
    });
    expect(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('[entity:code-tools-list-code-commits] [entity:list-code-commits] newest first with hasMore; a range, a path, the limit; an unknown ref → GIT_REF_NOT_FOUND; an excluded path → CODE_PATH_EXCLUDED', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const feature = await call(client, 'list_code_commits', { range: 'feature' });
    expect(feature.body.commits.map((c: { subject: string }) => c.subject)).toEqual(['feature change', 'init']);
    expect(feature.body.commits[0]).toEqual({
      sha: git(cwd, 'rev-parse', 'feature'),
      authorName: 'Ada',
      authoredAt: expect.any(String),
      subject: 'feature change',
    });
    expect(feature.body.hasMore).toBe(false);
    expect((await call(client, 'list_code_commits', { range: 'feature', limit: 1 })).body).toMatchObject({ hasMore: true });
    expect((await call(client, 'list_code_commits', { range: 'main..feature' })).body.commits).toHaveLength(1);
    expect((await call(client, 'list_code_commits', { range: 'feature', path: 'src/util.ts' })).body.commits.map((c: { subject: string }) => c.subject)).toEqual(['init']);
    expect((await call(client, 'list_code_commits')).body.commits).toHaveLength(1);
    expect((await call(client, 'list_code_commits', { range: 'nope' })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect((await call(client, 'list_code_commits', { path: 'node_modules/pkg/index.js' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'list_code_commits', { limit: 0 })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:code-tools-get-code-commit] [entity:get-code-commit] message, parents, files by path ascending, the diff with truncated; an unknown SHA → GIT_REF_NOT_FOUND', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const sha = git(cwd, 'rev-parse', 'feature');
    const { isError, body } = await call(client, 'get_code_commit', { sha: sha.slice(0, 8) });
    expect(isError).toBe(false);
    expect(body).toMatchObject({
      sha,
      authorName: 'Ada',
      subject: 'feature change',
      body: '',
      parents: [git(cwd, 'rev-parse', 'main')],
      roots: [{ rootId: CODE_ROOT.id, files: [{ path: 'src/main.ts', status: 'M' }] }],
      omittedOutsideRoots: 0,
      truncated: false,
    });
    expect(body.diff).toContain('+export const main = 42; // feature');
    const init = await call(client, 'get_code_commit', { sha: 'main' });
    const files = init.body.roots[0].files.map((f: { path: string }) => f.path);
    expect(files).toEqual([...files].sort());
    expect((await call(client, 'get_code_commit', { sha: 'deadbeef' })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect((await call(client, 'get_code_commit', { sha: ' ' })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:get-code-commit] [entity:get-code-diff] a diff over the response budget is cut with truncated: true', async () => {
    const { cwd, root } = project({ repo: true });
    write(cwd, 'src/big.ts', Array.from({ length: 2_000 }, (_, i) => `export const v${i} = ${i};`).join('\n'));
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'big');
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd] });
    const roots = new CodeRoots([new CodeRootReader({ cwd, root, git: gitService, budgetChars: 4_000 })]);
    const commit = await roots.getCommit({ sha: 'HEAD' });
    expect(commit.truncated).toBe(true);
    expect(commit.diff.length).toBeLessThan(4_000);
    // Cut on a line boundary, with the marker.
    expect(commit.diff.endsWith('\n…')).toBe(true);
    const diff = await roots.getDiff({ from: 'HEAD~1', to: 'HEAD' });
    expect(diff.truncated).toBe(true);
    expect(diff.roots).toEqual([{ rootId: CODE_ROOT.id, files: [{ path: 'src/big.ts', status: 'A' }] }]);
  });

  it('[entity:code-tools-get-code-diff] [entity:get-code-diff] the diff between two refs, the file list whole, optionally one path, nothing switched; unknown ref → GIT_REF_NOT_FOUND; an excluded path → CODE_PATH_EXCLUDED', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'main', to: 'feature' });
    expect(isError).toBe(false);
    expect(body).toMatchObject({
      from: 'main',
      to: 'feature',
      roots: [{ rootId: CODE_ROOT.id, files: [{ path: 'src/main.ts', status: 'M' }] }],
      omittedOutsideRoots: 0,
      truncated: false,
    });
    expect(body.diff).toContain('-export const main = 1;');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', path: 'src/util.ts' })).body.roots).toEqual([]);
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'nope' })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', path: 'out/bundle.js' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  // --- 2.2.38 (M62): `to` omitted — `from` against the working tree of the code roots ---

  it('[ac:ac-deklaracja-narzedzia-get-code-diff-ma] the declaration of get_code_diff has the parameter `to` optional', async () => {
    const { reader } = project();
    const { client } = await connect(reader);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'get_code_diff')!;
    expect(Object.keys(listed.inputSchema.properties ?? {})).toContain('to');
    expect(listed.inputSchema.required ?? []).toContain('from');
    expect(listed.inputSchema.required ?? []).not.toContain('to');
  });

  it('[ac:ac-get-code-diff-bez-to-przy-zmienionym] get_code_diff without `to`, with a changed, uncommitted tracked file of the code root, lists that file and answers `to: null`', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'src/main.ts', 'export const main = 7; // uncommitted\nconsole.log(main);\n');
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'HEAD' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body).toMatchObject({
      from: 'HEAD',
      to: null,
      roots: [{ rootId: CODE_ROOT.id, files: [{ path: 'src/main.ts', status: 'M' }] }],
      omittedOutsideRoots: 0,
      truncated: false,
    });
    expect(body.diff).toContain('+export const main = 7; // uncommitted');
    // An empty `to` means absent, as everywhere in the code reader.
    expect((await call(client, 'get_code_diff', { from: 'HEAD', to: '' })).body).toMatchObject({ to: null, roots: body.roots });
    // Committed and uncommitted work against an older ref.
    write(cwd, 'src/util.ts', 'export function util() {\n  return 3;\n}\n');
    git(cwd, 'commit', '-q', '-m', 'util', '--', 'src/util.ts');
    const fromOlder = await call(client, 'get_code_diff', { from: 'HEAD~1' });
    expect(fromOlder.body.roots).toEqual([
      { rootId: CODE_ROOT.id, files: [{ path: 'src/main.ts', status: 'M' }, { path: 'src/util.ts', status: 'M' }] },
    ]);
    // Nothing switched, the uncommitted change still uncommitted.
    expect(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(cwd, 'status', '--porcelain')).toContain('src/main.ts');
  });

  it('[ac:ac-get-code-diff-bez-to-wymienia-nowy-pl] get_code_diff without `to` lists a new untracked file of the code root with status `A`, its content in the diff', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'src/fresh.ts', 'export const fresh = 1;\n');
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'HEAD' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body).toMatchObject({ to: null, roots: [{ rootId: CODE_ROOT.id, files: [{ path: 'src/fresh.ts', status: 'A' }] }] });
    expect(body.diff).toContain('+export const fresh = 1;');
    // Still untracked: the index is untouched.
    expect(git(cwd, 'status', '--porcelain')).toContain('?? src/fresh.ts');
    // With `rootId` + `path` the scope narrows to that file.
    const scoped = await call(client, 'get_code_diff', { from: 'HEAD', path: 'src/fresh.ts' });
    expect(scoped.body.roots).toEqual([{ rootId: CODE_ROOT.id, files: [{ path: 'src/fresh.ts', status: 'A' }] }]);
  });

  it('[ac:ac-get-code-diff-bez-to-nie-wymienia-pli] get_code_diff without `to` does not list an untracked file matching the `.gitignore` of the code root, nor any file the root excludes, tracked or untracked', async () => {
    const { reader, cwd } = project({ repo: true });
    write(cwd, 'out/new.js', 'IGNORED bundle\n');
    write(cwd, 'debug.log', 'IGNORED log\n');
    // The root's own exclusions, which no `.gitignore` names.
    write(cwd, '.claude4spec/state.json', '{"EXCLUDED": true}\n');
    write(cwd, 'node_modules/fresh/index.js', 'EXCLUDED untracked\n');
    write(cwd, 'node_modules/pkg/index.js', 'EXCLUDED tracked\n');
    write(cwd, 'src/kept.ts', 'export const kept = 1;\n');
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'HEAD' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body.roots).toEqual([{ rootId: CODE_ROOT.id, files: [{ path: 'src/kept.ts', status: 'A' }] }]);
    expect(body.omittedOutsideRoots).toBe(0);
    expect(body.diff).toContain('+export const kept = 1;');
    expect(body.diff).not.toMatch(/IGNORED|EXCLUDED/);
    // A ref-to-ref diff is unchanged by the filter.
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature' })).body.roots).toEqual([
      { rootId: CODE_ROOT.id, files: [{ path: 'src/main.ts', status: 'M' }] },
    ]);
  });

  it('[ac:ac-get-code-diff-bez-to-nie-wymienia-pli] with several code roots, an untracked file matching one root\'s `.gitignore` is not listed, while the same path in a root without that pattern is', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    write(cwd, 'api/dist/new.js', 'IGNORED api\n');
    write(cwd, 'web/dist/new.js', 'export const webDist = 1;\n');
    write(cwd, 'web/node_modules/fresh/index.js', 'EXCLUDED web\n');
    write(cwd, 'NOTES.md', 'outside\n');
    const { client } = await connectRoots(codeRoots);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'HEAD' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body).toMatchObject({
      to: null,
      roots: [{ rootId: 'web', files: [{ path: 'dist/new.js', status: 'A' }] }],
      omittedOutsideRoots: 1,
    });
    expect(body.diff).toContain('+export const webDist = 1;');
    expect(body.diff).not.toMatch(/IGNORED|EXCLUDED|NOTES\.md/);
  });

  it('[ac:ac-get-code-diff-z-from-head-bez-to-przy] get_code_diff with `from: "HEAD"` and no `to`, on a working tree without changes in the code roots, answers an empty file list and `to: null`', async () => {
    const { reader } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'HEAD' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body).toEqual({ from: 'HEAD', to: null, roots: [], omittedOutsideRoots: 0, diff: '', truncated: false });
  });

  it('[ac:ac-w-projekcie-bez-repozytorium-git-get] in a project without a git repository get_code_diff without `to` refuses GIT_UNAVAILABLE', async () => {
    const { reader } = project({ repo: false });
    const { client } = await connect(reader);
    for (const args of [{ from: 'HEAD' }, { from: 'HEAD', to: '' }, { from: 'HEAD', path: 'src/main.ts' }]) {
      const res = await call(client, 'get_code_diff', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('GIT_UNAVAILABLE');
    }
    // `from` stays required.
    expect((await call(client, 'get_code_diff', { from: ' ' })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:code-tools-get-code-blame] [entity:get-code-blame] per line of the range, ascending, the commit that last changed it; ref defaults to HEAD; outside → CODE_PATH_NOT_FOUND, excluded → CODE_PATH_EXCLUDED, binary → CODE_FILE_BINARY, unknown ref → GIT_REF_NOT_FOUND', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_blame', { path: 'src/main.ts', ref: 'feature', startLine: 1, endLine: 2 });
    expect(isError).toBe(false);
    expect(body.rootId).toBe(CODE_ROOT.id);
    expect(body.path).toBe('src/main.ts');
    expect(body.ref).toBe('feature');
    expect(body.lines.map((l: { line: number; sha: string; text: string }) => [l.line, l.sha, l.text])).toEqual([
      [1, git(cwd, 'rev-parse', 'feature'), 'export const main = 42; // feature'],
      [2, git(cwd, 'rev-parse', 'main'), 'console.log(main);'],
    ]);
    expect(body.lines[0]).toMatchObject({ authorName: 'Ada', authoredAt: expect.any(String) });
    const head = await call(client, 'get_code_blame', { path: 'src/main.ts', startLine: 1, endLine: 1 });
    expect(head.body.ref).toBe('HEAD');
    expect(head.body.lines[0].sha).toBe(git(cwd, 'rev-parse', 'main'));
    expect((await call(client, 'get_code_blame', { path: '../x', startLine: 1, endLine: 1 })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'get_code_blame', { path: 'node_modules/pkg/index.js', startLine: 1, endLine: 1 })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'get_code_blame', { path: 'logo.txt', startLine: 1, endLine: 1 })).body.code).toBe('CODE_FILE_BINARY');
    expect((await call(client, 'get_code_blame', { path: 'src/main.ts', ref: 'nope', startLine: 1, endLine: 1 })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect((await call(client, 'get_code_blame', { path: 'src/main.ts', startLine: 2, endLine: 1 })).body.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:get-code-blame] a range wider than the response budget is cut from its end, with the marker', async () => {
    const { cwd, root } = project({ repo: true });
    write(cwd, 'src/big.ts', Array.from({ length: 300 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'big');
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd] });
    const reader = new CodeRootReader({ cwd, root, git: gitService, budgetChars: 3_000 });
    const blame = await new CodeRoots([reader]).getBlame({ rootId: CODE_ROOT.id, path: 'src/big.ts', startLine: 1, endLine: 300 });
    expect(blame.truncated).toBe(true);
    expect(blame.lines[0]!.line).toBe(1);
    expect(blame.lines.length).toBeLessThan(300);
    expect(blame.lines.map((l) => l.line)).toEqual(blame.lines.map((_, i) => i + 1));
  });
});

// --- the tree of the code root ---------------------------------------------------

describe('the tree of the code root (M62 l13 criteria)', () => {
  it('[ac-drzewo-korzenia-kodu-nie-pokazuje-kat] the code root\'s tree does not show the `node_modules` directory — neither the sidebar tree nor list_code_tree, at any depth', async () => {
    const { reader, cwd, registry } = project();
    write(cwd, 'packages/app/node_modules/dep/index.js');
    write(cwd, 'packages/app/index.ts');
    const { tree } = await mountSources(cwd, registry);
    const paths = await tree();
    expect(paths.filter((p) => p.split('/').includes('node_modules'))).toEqual([]);
    expect(paths).toContain('packages/app/index.ts');
    const { client } = await connect(reader);
    expect(entryPaths((await call(client, 'list_code_tree')).body)).not.toContain('node_modules');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'packages/app' })).body)).toEqual(['packages/app/index.ts']);
  });

  it('[ac-drzewo-korzenia-kodu-nie-pokazuje-sci] the code root\'s tree does not show paths matching `.gitignore`', async () => {
    const { reader, cwd, registry } = project();
    write(cwd, 'src/debug.log', 'log\n');
    const { tree } = await mountSources(cwd, registry);
    const paths = await tree();
    for (const ignored of ['out', 'out/bundle.js', 'app.log', 'src/debug.log']) expect(paths, ignored).not.toContain(ignored);
    expect(paths).toContain('src/main.ts');
    const { client } = await connect(reader);
    expect(entryPaths((await call(client, 'list_code_tree')).body)).not.toContain('out');
    expect(entryPaths((await call(client, 'list_code_tree')).body)).not.toContain('app.log');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'src' })).body)).toEqual(['src/main.ts', 'src/util.ts']);
  });

  it('[ac-drzewo-korzenia-kodu-pokazuje-katalog] the code root\'s tree shows the `.github` directory (the dot rule does not apply to the code root)', async () => {
    const { reader, cwd, registry } = project();
    const { tree } = await mountSources(cwd, registry);
    const paths = await tree();
    expect(paths).toContain('.github');
    expect(paths).toContain('.github/workflows/ci.yml');
    const { client } = await connect(reader);
    const top = await call(client, 'list_code_tree');
    expect(top.body.entries).toContainEqual({ path: '.github', kind: 'dir' });
    expect(entryPaths((await call(client, 'list_code_tree', { path: '.github/workflows' })).body)).toEqual(['.github/workflows/ci.yml']);
  });

  it('[ac-katalog-claude4spec-lezacy-w-podkatal] a `.claude4spec` directory lying in a subdirectory of the code does not appear in the code root\'s tree', async () => {
    const { reader, cwd, registry } = project();
    write(cwd, 'packages/app/.claude4spec/config.json', '{}\n');
    write(cwd, 'packages/app/src/index.ts');
    write(cwd, '.claude4spec/plans/p.md', '# P\n');
    const { tree } = await mountSources(cwd, registry);
    const paths = await tree();
    expect(paths.filter((p) => p.split('/').includes('.claude4spec'))).toEqual([]);
    expect(paths).toContain('packages/app/src/index.ts');
    const { client } = await connect(reader);
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'packages/app' })).body)).toEqual(['packages/app/src']);
    expect(entryPaths((await call(client, 'list_code_tree')).body)).not.toContain('.claude4spec');
    expect((await call(client, 'list_code_tree', { path: 'packages/app/.claude4spec' })).body.code).toBe('CODE_PATH_EXCLUDED');
  });

  it('[ac-po-dopisaniu-wzorca-do-gitignore-pasu] after a pattern is appended to `.gitignore`, the matching files disappear from the code root\'s tree', async () => {
    const { reader, cwd, registry } = project();
    write(cwd, 'tmp/scratch.ts', 'scratch\n');
    const { w, tree } = await mountSources(cwd, registry);
    const { client } = await connect(reader);
    expect(await tree()).toContain('tmp/scratch.ts');
    expect(entryPaths((await call(client, 'list_code_tree')).body)).toContain('tmp');

    fs.appendFileSync(path.join(cwd, '.gitignore'), 'tmp/\n');
    await w.flush(CODE_SOURCE, '.gitignore', 'change');
    await settle();
    const after = await tree();
    expect(after).not.toContain('tmp');
    expect(after).not.toContain('tmp/scratch.ts');
    expect(after).toContain('src/main.ts');
    expect(entryPaths((await call(client, 'list_code_tree')).body)).not.toContain('tmp');
    expect((await call(client, 'get_code_file', { path: 'tmp/scratch.ts' })).body.code).toBe('CODE_PATH_EXCLUDED');
  });

  it('[ac-zmiana-pliku-gitignore-korzenia-ktore] a change of the `.gitignore` of a root whose exclusions list it re-computes that root\'s tree; a removed pattern brings its files back', async () => {
    const { cwd, registry } = project();
    const { w, tree } = await mountSources(cwd, registry);
    expect(await tree()).not.toContain('out/bundle.js');
    // The pattern goes away → the change re-computes the tree and the file is back.
    fs.writeFileSync(path.join(cwd, '.gitignore'), '*.log\n');
    await w.flush(CODE_SOURCE, '.gitignore', 'change');
    await settle();
    expect(await tree()).toContain('out/bundle.js');
    expect(await tree()).not.toContain('app.log');
    // Removing `.gitignore` re-computes it too.
    fs.rmSync(path.join(cwd, '.gitignore'));
    await w.flush(CODE_SOURCE, '.gitignore', 'unlink');
    await settle();
    expect(await tree()).toContain('app.log');
  });
});

/**
 * 2.1.89 (unit code-reader-context, `m28-edge`) — a `code_reader` turn reads the
 * working tree through one `code-tools` server per query; nothing is cached across
 * calls, so a branch the human switches to mid-turn is what the next read sees.
 */
describe('code-tools — branch switched during a code_reader turn', () => {
  it('[ac:ac-gdy-czlowiek-przelaczy-galaz-w-trakci] after the human switches branch mid-turn, the next reads of the turn return the target branch tree', async () => {
    const { cwd, reader } = project({ repo: true });
    // The row the turn assembles from passes the cell of this server's reads.
    expect(CONTEXT_TYPE_REGISTRY.code_reader.cells.self).toContain('sources:read');
    const { client } = await connect(reader);
    expect((await call(client, 'get_code_file', { path: 'src/main.ts' })).body.content).toContain('main = 1;');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'src' })).body)).not.toContain('src/feature-only.ts');

    // The human switches branch while the turn is still running (same server, same client).
    git(cwd, 'checkout', '-q', 'feature');
    write(cwd, 'src/feature-only.ts', 'export const f = 1;\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'feature file');
    git(cwd, 'checkout', '-q', 'main');
    git(cwd, 'checkout', '-q', 'feature');

    expect((await call(client, 'get_code_file', { path: 'src/main.ts' })).body.content).toContain('main = 42;');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'src' })).body)).toContain('src/feature-only.ts');
    expect((await call(client, 'search_code', { pattern: 'main = 42' })).body.total).toBe(1);
  });
});

describe('code-tools — review fixes (code-root rev-0002…rev-0006)', () => {
  it('list_code_tree under a symlinked directory checks the reported path against the exclusions, as get_code_file does (rev-0006)', async () => {
    const { reader, cwd } = project();
    write(cwd, 'src/ok.ts', 'ok\n');
    fs.appendFileSync(path.join(cwd, '.gitignore'), 's/ok.ts\n');
    fs.symlinkSync('src', path.join(cwd, 's'));
    const { client } = await connect(reader);
    const viaLink = entryPaths((await call(client, 'list_code_tree', { path: 's' })).body);
    expect(viaLink).toContain('s/main.ts');
    expect(viaLink).not.toContain('s/ok.ts');
    expect((await call(client, 'get_code_file', { path: 's/ok.ts' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect(entryPaths((await call(client, 'list_code_tree', { path: 'src' })).body)).toContain('src/ok.ts');
  });

  it('search_code stops a catastrophically backtracking pattern at the time budget (rev-0002)', async () => {
    const { cwd, root } = project();
    write(cwd, 'src/evil.txt', `${'a'.repeat(40)}b\n`);
    const reader = new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: 300 });
    const { client } = await connect(reader);
    const started = Date.now();
    const { isError, body } = await call(client, 'search_code', { pattern: '^(a+)+$', pathPrefix: 'src' });
    expect(isError).toBe(true);
    expect(body.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(Date.now() - started).toBeLessThan(5_000);
    // An ordinary pattern still matches under the same budget.
    expect((await call(client, 'search_code', { pattern: 'main', pathPrefix: 'src' })).body.total).toBe(2);
    // The same hostile pattern completes over a narrower prefix that leaves the evil file out.
    const narrow = await call(client, 'search_code', { pattern: '^(a+)+$', pathPrefix: 'src/main.ts' });
    expect(narrow.isError, JSON.stringify(narrow.body)).toBe(false);
    expect(narrow.body.total).toBe(0);
  });

  it('get_code_file and search_code read a working-tree file only up to the cap; the window is marked truncated (rev-0003)', async () => {
    const { cwd, root } = project();
    write(cwd, 'src/big.txt', `${'line\n'.repeat(100)}NEEDLE\n`);
    const reader = new CodeRootReader({ cwd, root, git: {} as never, maxFileBytes: 50 });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_file', { path: 'src/big.txt' });
    expect(isError).toBe(false);
    expect(body.totalLines).toBe(10);
    expect(body.truncated).toBe(true);
    expect((await call(client, 'search_code', { pattern: 'NEEDLE' })).body.total).toBe(0);
  });

  it('get_code_file at a ref answers CODE_FILE_BINARY for bytes that are not UTF-8, like the working tree, and marks a cut file truncated (rev-0004)', async () => {
    const { cwd, root, reader } = project({ repo: true });
    fs.writeFileSync(path.join(cwd, 'src/latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    write(cwd, 'src/long.txt', 'x\n'.repeat(40));
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'latin1');
    const { client } = await connect(reader);
    expect((await call(client, 'get_code_file', { path: 'src/latin1.txt' })).body.code).toBe('CODE_FILE_BINARY');
    expect((await call(client, 'get_code_file', { path: 'src/latin1.txt', ref: 'main' })).body.code).toBe('CODE_FILE_BINARY');
    expect((await call(client, 'get_code_blame', { path: 'src/latin1.txt', startLine: 1, endLine: 1 })).body.code).toBe('CODE_FILE_BINARY');
    const capped = new CodeRootReader({ cwd, root, git: (reader as unknown as { opts: { git: GitService } }).opts.git, maxFileBytes: 10 });
    const { client: c2 } = await connect(capped);
    const cut = await call(c2, 'get_code_file', { path: 'src/long.txt', ref: 'main' });
    expect(cut.isError).toBe(false);
    expect(cut.body.totalLines).toBe(5);
    expect(cut.body.truncated).toBe(true);
  });
});

// --- 2.1.169: several code roots, the file addressed by (rootId, path) -------------

/** Two code roots over `api/` and `web/`, each with its own `.gitignore` and `node_modules`; optionally a repository with a `feature` branch. */
function multiRootProject(opts: { repo?: boolean } = {}) {
  const cwd = tmp('c4s-code-roots-');
  write(cwd, 'pages/doc.md', '# Doc\n');
  for (const dir of ['api', 'web']) {
    write(cwd, `${dir}/src/main.ts`, `export const ${dir} = 1;\n`);
    write(cwd, `${dir}/.github/workflows/ci.yml`, 'name: ci\n');
    write(cwd, `${dir}/node_modules/pkg/index.js`, 'module.exports = 1;\n');
    write(cwd, `${dir}/packages/app/.claude4spec/config.json`, '{}\n');
  }
  // Each root's `.gitignore` holds for that root only.
  write(cwd, 'api/.gitignore', 'dist/\n');
  write(cwd, 'api/dist/out.js', 'out\n');
  write(cwd, 'web/dist/out.js', 'out\n');
  if (opts.repo) {
    git(cwd, 'init', '-q', '-b', 'main');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'init');
    git(cwd, 'checkout', '-q', '-b', 'feature');
    write(cwd, 'web/src/main.ts', 'export const web = 2; // feature\n');
    git(cwd, 'commit', '-q', '-am', 'feature change');
    git(cwd, 'checkout', '-q', 'main');
  }
  const roots: Root[] = [
    ...PAGES_ONLY,
    { id: 'api', name: 'API', dir: 'api', kind: 'sources' },
    { id: 'web', name: 'Web', dir: 'web', kind: 'sources' },
  ];
  const registry = new RootRegistry(roots, { capabilities: CODEBASE_MODEL });
  const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, {
    sourceRootDirs: [path.join(cwd, 'api'), path.join(cwd, 'web')],
    hasPages: true,
  });
  const readers = registry.byKind('sources').map((root) => new CodeRootReader({ cwd, root, git: gitService }));
  return { cwd, codeRoots: new CodeRoots(readers) };
}

async function connectRoots(codeRoots: CodeRoots) {
  const server = buildCodeToolsServer({ reader: codeRoots.all()[0]!, roots: codeRoots, projectId: 'p1', specProjects: NO_SPEC_PROJECTS });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client };
}

describe('code-tools — get_code_file and list_code_tree addressed by (rootId, path) (2.1.169, M62 bo0doz5l)', () => {
  it('[ac:ac-get-code-file-wywolane-bez-rootid-odm] get_code_file (and list_code_tree) called without `rootId` refuses as a bad argument', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    for (const [name, args] of [
      ['get_code_file', { path: 'src/main.ts' }],
      ['list_code_tree', { path: 'src' }],
    ] as const) {
      // The wire schema refuses the call: an error result or a rejected call, never content.
      const outcome = await client.callTool({ name, arguments: args }).then(
        (res) => ({ refused: res.isError === true, text: (res.content as Array<{ text?: string }>)[0]?.text ?? '' }),
        (err: unknown) => ({ refused: true, text: String(err) }),
      );
      expect(outcome.refused, name).toBe(true);
      expect(outcome.text, name).not.toContain('export const');
    }
    // The operation's own refusal, past the wire schema: INVALID_ARGUMENT.
    for (const rootId of [undefined, '', '  ']) {
      let code: string | undefined;
      try {
        codeRoots.resolve(rootId);
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      expect(code, String(rootId)).toBe('INVALID_ARGUMENT');
    }
  });

  it('[ac:ac-get-code-file-z-rootid-korzenia-stron] get_code_file with the `rootId` of a pages root (or an unknown one) refuses ROOT_NOT_FOUND; so does list_code_tree', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    for (const rootId of ['pages', 'nope']) {
      const file = await call(client, 'get_code_file', { rootId, path: 'doc.md' });
      expect(file.isError, rootId).toBe(true);
      expect(file.body.code, rootId).toBe('ROOT_NOT_FOUND');
      expect(file.body.hint, rootId).toContain("'api'");
      expect((await call(client, 'list_code_tree', { rootId })).body.code, rootId).toBe('ROOT_NOT_FOUND');
    }
  });

  it('[entity:get-code-file] [entity:list-code-tree] each root is read from its own directory: paths relative to the root, and the answer names the root', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    const api = await call(client, 'get_code_file', { rootId: 'api', path: 'src/main.ts' });
    expect(api.body).toMatchObject({ rootId: 'api', path: 'src/main.ts', content: 'export const api = 1;' });
    const web = await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts' });
    expect(web.body).toMatchObject({ rootId: 'web', path: 'src/main.ts', content: 'export const web = 1;' });
    const tree = await call(client, 'list_code_tree', { rootId: 'web', path: 'src' });
    expect(tree.body).toMatchObject({ rootId: 'web', path: 'src', total: 1 });
    expect(entryPaths(tree.body)).toEqual(['src/main.ts']);
  });

  it('[ac:ac-drzewo-korzenia-kodu-nie-pokazuje-kat] [ac:ac-drzewo-korzenia-kodu-pokazuje-katalog] [ac:ac-katalog-claude4spec-lezacy-w-podkatal] the tree of every code root leaves out `node_modules` and a nested `.claude4spec`, and shows `.github`', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    for (const rootId of ['api', 'web']) {
      const top = entryPaths((await call(client, 'list_code_tree', { rootId })).body);
      expect(top, rootId).toContain('.github');
      expect(top, rootId).not.toContain('node_modules');
      expect(entryPaths((await call(client, 'list_code_tree', { rootId, path: 'packages/app' })).body), rootId).toEqual([]);
      expect((await call(client, 'list_code_tree', { rootId, path: 'node_modules' })).body.code, rootId).toBe('CODE_PATH_EXCLUDED');
    }
  });

  it('[ac:ac-drzewo-korzenia-kodu-nie-pokazuje-sci] [ac:ac-po-dopisaniu-wzorca-do-gitignore-pasu] the tree of a code root leaves out what the `.gitignore` of THAT root matches; a pattern added later applies to the next call', async () => {
    const { cwd, codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    // `api/.gitignore` names `dist/`: gone from api, still in web (whose root has no `.gitignore`).
    expect(entryPaths((await call(client, 'list_code_tree', { rootId: 'api' })).body)).not.toContain('dist');
    expect(entryPaths((await call(client, 'list_code_tree', { rootId: 'web' })).body)).toContain('dist');
    expect((await call(client, 'get_code_file', { rootId: 'api', path: 'dist/out.js' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'dist/out.js' })).isError).toBe(false);
    // A pattern appended to web's `.gitignore` takes its files out of web's tree.
    write(cwd, 'web/.gitignore', 'dist/\n');
    expect(entryPaths((await call(client, 'list_code_tree', { rootId: 'web' })).body)).not.toContain('dist');
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'dist/out.js' })).body.code).toBe('CODE_PATH_EXCLUDED');
  });

  it('[ac:ac-get-code-file-dla-symlinku-prowadzace] get_code_file for a symlink in root `rootId` leading into the directory of a sibling code root refuses CODE_PATH_NOT_FOUND; the tree does not show it', async () => {
    const { cwd, codeRoots } = multiRootProject();
    fs.symlinkSync(path.join(cwd, 'web/src/main.ts'), path.join(cwd, 'api/src/web-main.ts'));
    fs.symlinkSync(path.join(cwd, 'web'), path.join(cwd, 'api/web-link'));
    const { client } = await connectRoots(codeRoots);
    expect((await call(client, 'get_code_file', { rootId: 'api', path: 'src/web-main.ts' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'get_code_file', { rootId: 'api', path: 'web-link/src/main.ts' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect((await call(client, 'list_code_tree', { rootId: 'api', path: 'web-link' })).body.code).toBe('CODE_PATH_NOT_FOUND');
    expect(entryPaths((await call(client, 'list_code_tree', { rootId: 'api', path: 'src' })).body)).toEqual(['src/main.ts']);
    expect(entryPaths((await call(client, 'list_code_tree', { rootId: 'api' })).body)).not.toContain('web-link');
  });

  it('[ac:ac-get-code-file-ze-sciezka-zawierajaca] get_code_file with a `..` path leaving root `rootId` refuses CODE_PATH_NOT_FOUND, also when it lands in a sibling code root', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    for (const p of ['../web/src/main.ts', 'src/../../web/src/main.ts', '../pages/doc.md']) {
      const res = await call(client, 'get_code_file', { rootId: 'api', path: p });
      expect(res.isError, p).toBe(true);
      expect(res.body.code, p).toBe('CODE_PATH_NOT_FOUND');
    }
    expect((await call(client, 'list_code_tree', { rootId: 'api', path: '../web' })).body.code).toBe('CODE_PATH_NOT_FOUND');
  });

  it('[ac:ac-get-code-file-dla-sciezki-wewnatrz-gi] [ac:ac-get-code-file-dla-sciezki-wykluczonej] the exclusions are per root: `.git` in a subdirectory of root `rootId`, `node_modules`, a nested `.claude4spec` refuse CODE_PATH_EXCLUDED', async () => {
    const { cwd, codeRoots } = multiRootProject();
    write(cwd, 'web/vendor/lib/.git/config', '[core]\n');
    const { client } = await connectRoots(codeRoots);
    for (const p of ['vendor/lib/.git/config', 'node_modules/pkg/index.js', 'packages/app/.claude4spec/config.json']) {
      expect((await call(client, 'get_code_file', { rootId: 'web', path: p })).body.code, p).toBe('CODE_PATH_EXCLUDED');
    }
  });

  it('[ac:ac-get-code-file-z-ref-innej-galezi-zwra] [ac:ac-get-code-file-z-ref-nie-zmienia-drzew] [ac:ac-get-code-file-z-nieznanym-ref-odmawia] with `ref`, the file of root `rootId` is read at the repository path of that root\'s directory, without touching the working tree; an unknown ref refuses GIT_REF_NOT_FOUND', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    const before = { head: git(cwd, 'rev-parse', 'HEAD'), status: git(cwd, 'status', '--porcelain') };
    const { client } = await connectRoots(codeRoots);
    const atRef = await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts', ref: 'feature' });
    expect(atRef.body).toMatchObject({ rootId: 'web', path: 'src/main.ts', ref: 'feature', content: 'export const web = 2; // feature' });
    expect((await call(client, 'get_code_file', { rootId: 'api', path: 'src/main.ts', ref: 'feature' })).body.content).toBe('export const api = 1;');
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts' })).body.content).toBe('export const web = 1;');
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts', ref: 'no-such-branch' })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect({ head: git(cwd, 'rev-parse', 'HEAD'), status: git(cwd, 'status', '--porcelain') }).toEqual(before);
  });

  it('[ac:ac-w-katalogu-kodu-bez-repozytorium-git-2] without a repository get_code_file of root `rootId` without `ref` returns the file; with `ref` it is GIT_UNAVAILABLE', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts' })).body.content).toBe('export const web = 1;');
    expect((await call(client, 'get_code_file', { rootId: 'web', path: 'src/main.ts', ref: 'main' })).body.code).toBe('GIT_UNAVAILABLE');
  });
});

describe('code-tools — search and the history reads across code roots (2.1.169, M62 56jbdmmg)', () => {
  it('[ac:ac-search-code-bez-rootid-w-projekcie-z] search_code without `rootId` in a project with code roots `api` and `web` returns the hits of both roots in two `roots` groups, paths relative to the root', async () => {
    const { codeRoots } = multiRootProject();
    const { client } = await connectRoots(codeRoots);
    const { isError, body } = await call(client, 'search_code', { pattern: 'export const' });
    expect(isError).toBe(false);
    expect(body).toEqual({
      roots: [
        { rootId: 'api', hits: [{ path: 'src/main.ts', line: 1, text: 'export const api = 1;' }] },
        { rootId: 'web', hits: [{ path: 'src/main.ts', line: 1, text: 'export const web = 1;' }] },
      ],
      total: 2,
      hasMore: false,
      truncated: false,
    });
    // One window over the groups: the second hit alone, in its own group.
    expect((await call(client, 'search_code', { pattern: 'export const', limit: 1, offset: 1 })).body).toMatchObject({
      roots: [{ rootId: 'web', hits: [{ path: 'src/main.ts' }] }],
      total: 2,
      hasMore: false,
    });
    // With `rootId`, one root; `pathPrefix` relative to it.
    expect((await call(client, 'search_code', { pattern: 'export const', rootId: 'web', pathPrefix: 'src/' })).body.roots).toEqual([
      { rootId: 'web', hits: [{ path: 'src/main.ts', line: 1, text: 'export const web = 1;' }] },
    ]);
    // A root without a hit in the window has no group.
    expect((await call(client, 'search_code', { pattern: 'api' })).body.roots.map((g: { rootId: string }) => g.rootId)).toEqual(['api']);
    // Each root's own exclusions: `api/.gitignore` hides api's `dist`, web's `dist` is searched.
    expect((await call(client, 'search_code', { pattern: '^out$' })).body.roots.map((g: { rootId: string }) => g.rootId)).toEqual(['web']);
    // `pathPrefix` without `rootId` (called directly: the helper would add a root).
    const noRoot = await client.callTool({ name: 'search_code', arguments: { pattern: 'x', pathPrefix: 'src' } });
    expect(JSON.parse((noRoot.content as Array<{ text: string }>)[0]!.text).code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'search_code', { pattern: 'x', rootId: 'pages' })).body.code).toBe('ROOT_NOT_FOUND');
  });

  it('[ac:ac-get-code-commit-dla-commita-zmieniaja] get_code_commit for a commit changing files in roots `api` and `web` returns two `roots` groups with paths relative to the root', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    write(cwd, 'web/src/b.ts', 'export const b = 1;\n');
    write(cwd, 'web/src/a.ts', 'export const a = 1;\n');
    write(cwd, 'api/src/main.ts', 'export const api = 3;\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'both roots');
    const { client } = await connectRoots(codeRoots);
    const { isError, body } = await call(client, 'get_code_commit', { sha: 'HEAD' });
    expect(isError).toBe(false);
    expect(body).toMatchObject({
      subject: 'both roots',
      roots: [
        { rootId: 'api', files: [{ path: 'src/main.ts', status: 'M' }] },
        { rootId: 'web', files: [{ path: 'src/a.ts', status: 'A' }, { path: 'src/b.ts', status: 'A' }] },
      ],
      omittedOutsideRoots: 0,
      truncated: false,
    });
    expect(body.diff).toContain('+export const api = 3;');
    expect(body.diff).toContain('+export const a = 1;');
  });

  it('[ac:ac-get-code-commit-dla-commita-zmieniaja-2] get_code_commit for a commit changing a file outside the directories of every code root does not list it in `roots` and counts it in `omittedOutsideRoots`', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    write(cwd, 'README.md', 'OUTSIDE readme\n');
    write(cwd, 'pages/doc.md', '# Doc OUTSIDE\n');
    write(cwd, 'api/src/main.ts', 'export const api = 3;\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'outside too');
    const { client } = await connectRoots(codeRoots);
    const { body } = await call(client, 'get_code_commit', { sha: 'HEAD' });
    expect(body.roots).toEqual([{ rootId: 'api', files: [{ path: 'src/main.ts', status: 'M' }] }]);
    expect(body.omittedOutsideRoots).toBe(2);
    // The diff carries the files of the roots alone.
    expect(body.diff).toContain('+export const api = 3;');
    expect(body.diff).not.toContain('OUTSIDE');
    expect(body.diff).not.toContain('README.md');
    // A commit touching only files outside the roots: no group, only the count.
    write(cwd, 'README.md', 'OUTSIDE again\n');
    git(cwd, 'commit', '-q', '-am', 'readme');
    expect((await call(client, 'get_code_commit', { sha: 'HEAD' })).body).toMatchObject({ roots: [], omittedOutsideRoots: 1, diff: '' });
  });

  it('[entity:get-code-diff] [entity:code-tools-get-code-diff] get_code_diff: without `rootId` every root, grouped; with `rootId` that root; with `rootId` + `path` that path; `path` without `rootId` → INVALID_ARGUMENT; a root outside the code roots → ROOT_NOT_FOUND', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    git(cwd, 'checkout', '-q', 'feature');
    write(cwd, 'api/src/main.ts', 'export const api = 9;\n');
    write(cwd, 'NOTES.md', 'outside\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'api and notes');
    git(cwd, 'checkout', '-q', 'main');
    const { client } = await connectRoots(codeRoots);
    const all = await call(client, 'get_code_diff', { from: 'main', to: 'feature' });
    expect(all.body).toMatchObject({
      roots: [
        { rootId: 'api', files: [{ path: 'src/main.ts', status: 'M' }] },
        { rootId: 'web', files: [{ path: 'src/main.ts', status: 'M' }] },
      ],
      omittedOutsideRoots: 1,
    });
    expect(all.body.diff).not.toContain('NOTES.md');
    const web = await call(client, 'get_code_diff', { from: 'main', to: 'feature', rootId: 'web' });
    expect(web.body).toMatchObject({ roots: [{ rootId: 'web', files: [{ path: 'src/main.ts', status: 'M' }] }], omittedOutsideRoots: 0 });
    expect(web.body.diff).not.toContain('api = 9');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', rootId: 'api', path: 'src/other.ts' })).body.roots).toEqual([]);
    const noRoot = await client.callTool({ name: 'get_code_diff', arguments: { from: 'main', to: 'feature', path: 'src/main.ts' } });
    expect(JSON.parse((noRoot.content as Array<{ text: string }>)[0]!.text).code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', rootId: 'pages' })).body.code).toBe('ROOT_NOT_FOUND');
  });

  it('[entity:list-code-commits] [entity:code-tools-list-code-commits] list_code_commits: without `rootId` the whole repository, with `rootId` the commits touching that root, with a path in it those touching the path; `path` without `rootId` → INVALID_ARGUMENT', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    write(cwd, 'NOTES.md', 'outside\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'notes');
    const { client } = await connectRoots(codeRoots);
    const subjects = async (args: Record<string, unknown>) =>
      (await call(client, 'list_code_commits', args)).body.commits.map((c: { subject: string }) => c.subject);
    expect(await subjects({})).toEqual(['notes', 'init']);
    expect(await subjects({ rootId: 'api' })).toEqual(['init']);
    expect(await subjects({ range: 'feature', rootId: 'web' })).toEqual(['feature change', 'init']);
    expect(await subjects({ range: 'feature', rootId: 'api' })).toEqual(['init']);
    expect(await subjects({ range: 'feature', rootId: 'web', path: 'src/main.ts' })).toEqual(['feature change', 'init']);
    const noRoot = await client.callTool({ name: 'list_code_commits', arguments: { path: 'src/main.ts' } });
    expect(JSON.parse((noRoot.content as Array<{ text: string }>)[0]!.text).code).toBe('INVALID_ARGUMENT');
    expect((await call(client, 'list_code_commits', { rootId: 'nope' })).body.code).toBe('ROOT_NOT_FOUND');
  });

  it('[entity:get-code-blame] [entity:code-tools-get-code-blame] get_code_blame reads the file of root `rootId` at the repository path of that root\'s directory; a root outside the code roots → ROOT_NOT_FOUND', async () => {
    const { cwd, codeRoots } = multiRootProject({ repo: true });
    const { client } = await connectRoots(codeRoots);
    const { isError, body } = await call(client, 'get_code_blame', { rootId: 'web', path: 'src/main.ts', ref: 'feature', startLine: 1, endLine: 1 });
    expect(isError).toBe(false);
    expect(body).toMatchObject({ rootId: 'web', path: 'src/main.ts', ref: 'feature' });
    expect(body.lines[0]).toMatchObject({ line: 1, sha: git(cwd, 'rev-parse', 'feature'), text: 'export const web = 2; // feature' });
    expect((await call(client, 'get_code_blame', { rootId: 'pages', path: 'doc.md', startLine: 1, endLine: 1 })).body.code).toBe('ROOT_NOT_FOUND');
    expect((await call(client, 'get_code_blame', { rootId: 'api', path: '../web/src/main.ts', startLine: 1, endLine: 1 })).body.code).toBe('CODE_PATH_NOT_FOUND');
  });
});

// --- 2.1.95: the reads of the declared spec projects (M64 ygpbjnpf) ----------------

/** mcp-tool `code-tools-*` of M64, verbatim; every hint empty but `readOnlyHint`. */
const SPEC_PROJECT_RECORDS: Record<string, WriteToolRecord> = {
  // 2.1.121 (M64 `ygpbjnpf`) — the scope read, verbatim from its record.
  'code-tools-get-spec-project-scope': {
    server: 'code-tools',
    name: 'get_spec_project_scope',
    description:
      "List the releases (newest first) and page roots of a declared spec project. Use it before `spec_project_release_diff` and `spec_project_release_show` to learn the release names you may pass there. With both `from` and `to`, each root carries `changedPages` — the number of pages changed in that window — and the answer carries `changedEntities` once. It never suggests a starting release and never tells how far an implementation has got. SPEC_PROJECT_UNAVAILABLE carries the project's status (`no-releases` included: the spec project has no release yet or has no pages). Follow `truncationHint` when a response comes back truncated. Read-only.",
    params: [
      // 2.2.8 (M64 `ygpbjnpf`): the target parameter needs release access, nothing is declared.
      { name: 'specProject', type: 'string', required: true, description: 'id of the spec project; this code project needs release access to it' },
      { name: 'from', type: 'string | null', required: false, description: 'Earlier release name of the window; `null` names the empty state. Pass together with `to` or not at all. `"current"` is refused with VALIDATION.' },
      { name: 'to', type: 'string', required: false, description: 'Later release name of the window. Pass together with `from` or not at all. `"current"` is refused with VALIDATION.' },
      { name: 'limit', type: 'number', required: false, description: "Window size over releases, as in the spec project's release list." },
      { name: 'offset', type: 'number', required: false, description: 'Window offset over releases.' },
    ],
    hints: HINTS,
  },
  'code-tools-spec-project-release-diff': {
    server: 'code-tools',
    name: 'spec_project_release_diff',
    description:
      "Compute the release delta of a declared spec project — between two of its releases, or from the empty state to a release. Release names come from `get_spec_project_scope`. `fromReleaseName: null` names the empty state: the delta from the beginning, every entry `op: 'create'`. Pass `roots` to narrow the pages dimension to some page roots; omit it for the whole release. RELEASE_NOT_FOUND means a release was deleted or renamed — say so in your answer. INVALID_ROOTS_FILTER means a root was renamed or is unknown: you may retry without `roots` and say the delta covers the whole release. Heavy mode carries changed section text and, for an entity with `op: 'update'`, `hunks` `{ path, content }` — its changed lines with context, `path` locating the first change; `create` carries `after`, `delete` `before`. `entityView: 'full'` gives the full `before`/`after` of an `update` instead; narrow to that entity with `entityTypes` + `slugs` first. Light mode (`summaryOnly: true`) returns the complete delta map with sizes. Probe light first and follow `truncationHint` when a response comes back truncated. Embeds are not expanded. Read-only.",
    params: [
      { name: 'specProject', type: 'string', required: true, description: 'id of the spec project; this code project needs release access to it' },
      { name: 'fromReleaseName', type: 'string | null', required: true, description: 'Earlier release name of the spec project. `null` names the empty state (initial delta, every entry op:create). `"current"` is not legal here.' },
      { name: 'toReleaseName', type: 'string', required: true, description: 'Later release name of the spec project. `"current"` is refused with VALIDATION.' },
      { name: 'include', type: 'enum(pages, entities)[]', required: false, description: "Dimensions. Default ['pages','entities']. Empty array is refused." },
      { name: 'entityTypes', type: 'string[]', required: false, description: "Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused." },
      { name: 'slugs', type: 'string[]', required: false, description: 'Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused.' },
      { name: 'summaryOnly', type: 'boolean', required: false, description: 'Light delta map: identifiers, op, and per page the changed-section count and size; complete, ignores windows and `entityView`.' },
      { name: 'roots', type: 'string[]', required: false, description: 'Page root ids to narrow the pages dimension. Omit for the whole release; an empty array or an unknown root is INVALID_ROOTS_FILTER. Not together with `paths`.' },
      { name: 'paths', type: 'string[]', required: false, description: 'Full page keys `<rootId>/<relPath>`. Exactly one element enables the section window and, in light mode, the section map. Not together with `roots`.' },
      { name: 'limit', type: 'number', required: false, description: 'Window size over entities and pages, independently. Default 5.' },
      { name: 'offset', type: 'number', required: false, description: 'Window offset over entities and pages, independently. Default 0; in light mode the resume cursor of the map.' },
      { name: 'sectionOffset', type: 'number', required: false, description: 'Start of the section window in the ONE page named by `paths`. Default 0.' },
      { name: 'sectionLimit', type: 'number', required: false, description: 'Size of the section window; `1` reads the page section by section.' },
      { name: 'entityView', type: 'enum(changes, full)', required: false, description: "How an entity with `op: 'update'` is carried. Default `'changes'`: `hunks` (changed lines with `path` and context), no `before`/`after`. `'full'`: the full `before` and `after`, no `hunks`. Does not affect `create`/`delete`. Any other value → VALIDATION, also with `summaryOnly: true`." },
    ],
    hints: HINTS,
  },
  // 2.1.118 (M64 `ygpbjnpf`) — the state read, verbatim from its record (2.1.121: the release is required).
  'code-tools-spec-project-release-show': {
    server: 'code-tools',
    name: 'spec_project_release_show',
    description:
      "Read the state of a declared spec project's pages and entities at one of its releases. Release names come from `get_spec_project_scope`. Use it to check that pages, sections and entities exist at a release, and how large they are, without reading their content: pass `projection: \"presence\"` with `paths` (full page keys `<rootId>/<relPath>`) and/or `slugs` (bare slugs of the ONE type in `entityTypes`). An item absent from the release is a row `exists: false`, not an error. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected`. RELEASE_NOT_FOUND means the release was deleted or renamed — say so in your answer. Without `projection` the rows are identification only. Follow `truncationHint` when a response comes back truncated. Read-only.",
    params: [
      { name: "specProject", type: "string", required: true, description: "id of the spec project; this code project needs release access to it" },
      { name: "releaseName", type: "string", required: true, description: "Release name of the spec project. The literals `current` / `initial` / `null` name states, not releases → RELEASE_NOT_FOUND." },
      { name: "include", type: "enum(pages, entities)[]", required: false, description: "Dimensions. Default ['pages','entities']. Empty array is refused." },
      { name: "entityTypes", type: "string[]", required: false, description: "Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused." },
      { name: "slugs", type: "string[]", required: false, description: "Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused. A slug absent from the release yields a row `exists: false` with `projection: \"presence\"`." },
      { name: "paths", type: "string[]", required: false, description: "Full page keys `<rootId>/<relPath>`, one page file each. Requires 'pages' in `include`. Empty array, an element without a root prefix or a root that is not a page root is refused. A key absent from the release yields a row `exists: false` with `projection: \"presence\"`." },
      { name: "projection", type: "enum(presence)", required: false, description: "`\"presence\"` returns presence rows: per page `{ rootId, path, exists, size, sections[] }` with each section `{ anchor, heading, level, size }`, per entity `{ type, slug, exists, size, rejected? }`. No page content and no entity payload. `size` is the UTF-8 byte length of the item's own content. Omitted: identification rows." },
      { name: "limit", type: "number", required: false, description: "Window size over entities and pages, independently. Default 5." },
      { name: "offset", type: "number", required: false, description: "Window offset over entities and pages, independently. Default 0." },
    ],
    hints: HINTS,
  },
};

/** The spec-project sources of a code project with no access entry — enough to list the tools. */
const NO_SPEC_PROJECTS: SpecProjectReadsDeps = {
  currentProjectId: 'p1',
  readAccess: () => ({}),
  workspaceProjects: () => [],
  states: () => new Map(),
  readyName: () => null,
  capabilitiesOfCopy: () => null,
  withReleasedSource: async () => ({ state: null }),
};

async function connectWithSpecProjects(reader: CodeRootReader) {
  const server = buildCodeToolsServer({ reader, projectId: 'p1', specProjects: NO_SPEC_PROJECTS });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe('code-tools — the reads of the declared spec projects (M64 ygpbjnpf, 2.1.95; 2.1.121: scope, diff, show)', () => {
  it('[entity:code-tools-get-spec-project-scope] [entity:code-tools-spec-project-release-diff] [entity:code-tools-spec-project-release-show] with M64 the server `code-tools` registers the three tools beside the eight code-root reads', async () => {
    const { reader } = project();
    const { client, server } = await connectWithSpecProjects(reader);
    const names = [...Object.values(RECORDS), ...Object.values(SPEC_PROJECT_RECORDS)].map((r) => r.name).sort();
    expect(server.tools.map((t) => t.name).sort()).toEqual(names);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(names);
  });

  it('[section:hi30kf0r] the host builds the server from every catalog record whose `internal` rendering is a `code-tools-…` tool — the code-root reads and the M64 reads — no longer from the code-root records alone', () => {
    const { reader } = project();
    const built = codeToolsOperations();
    // Exactly the catalog rows rendered on `code-tools` in `internal`, in catalog order.
    const fromCatalog = CATALOG.list().flatMap((op) =>
      (op.renderings?.internal ?? []).filter((r) => r.startsWith('code-tools.')).map((r) => ({ op: op.name, tool: r.slice('code-tools.'.length) })),
    );
    expect(built.map((b) => ({ op: b.operation.name, tool: b.tool }))).toEqual(fromCatalog);
    // The records' mcp-tool slugs (`code-tools-<tool>`) are exactly these tools.
    const slugs = [...Object.keys(RECORDS), ...Object.keys(SPEC_PROJECT_RECORDS)].sort();
    expect(built.map((b) => `code-tools-${b.tool.replace(/_/g, '-')}`).sort()).toEqual(slugs);
    // Both owners stand on the server: M62's eight reads and M64's three.
    for (const name of ['list_code_tree', 'get_code_diff', 'get_spec_project_scope', 'spec_project_release_diff', 'spec_project_release_show']) {
      expect(built.map((b) => b.tool), name).toContain(name);
    }
    // 2.1.121: the brief reads are gone.
    for (const name of ['list_spec_project_briefs', 'get_spec_project_brief']) {
      expect(built.map((b) => b.tool), name).not.toContain(name);
    }
    // The server's tools are the catalog's renderings, in that order, each with its record's input schema.
    const server = buildCodeToolsServer({ reader, projectId: 'p1', specProjects: NO_SPEC_PROJECTS });
    expect(server.tools.map((t) => t.name)).toEqual(built.map((b) => b.tool));
  });

  for (const [slug, record] of Object.entries(SPEC_PROJECT_RECORDS)) {
    it(`[entity:${slug}] ${record.name}: the record's name, description verbatim, parameters (type, required, description) and readOnlyHint alone`, async () => {
      const { reader } = project();
      const { client, server } = await connectWithSpecProjects(reader);
      expectToolMatchesToolRecord(
        server.tools.find((t) => t.name === record.name),
        record,
      );
      const listed = (await client.listTools()).tools.find((t) => t.name === record.name)!;
      expect(listed.annotations).toEqual({ readOnlyHint: true });
      expect([...(listed.inputSchema.required ?? [])].sort()).toEqual(
        record.params.filter((p) => p.required).map((p) => p.name).sort(),
      );
    });
  }
});

/**
 * 2.1.118 (M64 `ygpbjnpf`) — `spec_project_release_show` called once through
 * the server, over one declared, ready spec project whose context
 * answers `release_show` from a release-service double: the returns shape of
 * the record (`{ release, total, entities?, pages? }`, presence rows).
 */
describe('code-tools — spec_project_release_show (M64 ygpbjnpf, 2.1.118)', () => {
  const STATE: ReleaseStateRead = {
    release: { id: 12, name: '0.2.33', description: 'Kontrakty wire jako encje', createdBy: 'user', createdAt: '2026-08-19T09:14:02.000Z' },
    entities: [],
    pages: [{ rootId: 'pages', path: 'modules/m03-items.md', size: 5120, sections: [{ anchor: 'ab12cd34', heading: 'Domain', level: 2, size: 1840 }] }],
  };
  const source = {
    release: {
      releaseService: { resolveReleaseId: (name: string) => name, readReleaseState: async () => STATE } as unknown as ReleaseService,
      roots: () => [{ id: 'pages' }],
    },
  } satisfies SpecProjectReadSource;
  const ONE_READY: SpecProjectReadsDeps = {
    ...NO_SPEC_PROJECTS,
    // 2.2.8: releases:read alone (not connected) reads.
    readAccess: () => ({ 'spec-a': { allow: ['releases:read'] } }),
    workspaceProjects: () => [{ id: 'spec-a' }],
    states: () => new Map([['spec-a', 'ready' as const]]),
    readyName: () => 'Spec A',
    // 2.1.121: `ready` is a project with `pages` and at least one release.
    readyReleaseCount: () => 1,
    capabilitiesOfCopy: () => new Set(['pages']) as never,
    withReleasedSource: async <T,>(_id: string, call: (s: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) => ({
      state: 'ready' as const,
      value: await call(source, new AbortController().signal),
    }),
  };

  it('[entity:code-tools-spec-project-release-show] the tool is listed as its record declares it, and one call answers the record\'s returns shape', async () => {
    const { reader } = project();
    const server = buildCodeToolsServer({ reader, projectId: 'p1', specProjects: ONE_READY });
    const record = SPEC_PROJECT_RECORDS['code-tools-spec-project-release-show']!;
    expectToolMatchesToolRecord(server.tools.find((t) => t.name === 'spec_project_release_show'), record);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'spec_project_release_show');
    expect(listed?.annotations).toEqual({ readOnlyHint: true });
    expect([...(listed?.inputSchema.required ?? [])].sort()).toEqual(['releaseName', 'specProject']);
    const res = await client.callTool({
      name: 'spec_project_release_show',
      arguments: { specProject: 'spec-a', releaseName: '0.2.33', include: ['pages'], paths: ['pages/modules/m03-items.md'], projection: 'presence' },
    });
    expect(res.isError ?? false).toBe(false);
    const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['pages', 'release', 'total']);
    expect(body.release).toEqual({
      id: 12,
      name: '0.2.33',
      description: 'Kontrakty wire jako encje',
      created_by: 'user',
      created_at: '2026-08-19T09:14:02.000Z',
      accepted_shadow: null,
    });
    expect(body.total).toEqual({ pages: 1 });
    expect(body.pages).toEqual([
      { rootId: 'pages', path: 'modules/m03-items.md', exists: true, size: 5120, sections: [{ anchor: 'ab12cd34', heading: 'Domain', level: 2, size: 1840 }] },
    ]);
    await client.close();
  });

  it('[criterion:7.3-07] [section:3wkpfj2n] a call toward a project without releases:read ends with ACCESS_DENIED and its details', async () => {
    const { reader } = project();
    const server = buildCodeToolsServer({ reader, projectId: 'p1', specProjects: { ...ONE_READY, readAccess: () => ({}) } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    const res = await client.callTool({ name: 'spec_project_release_show', arguments: { specProject: 'spec-a', releaseName: '0.2.33' } });
    expect(res.isError).toBe(true);
    const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, any>;
    expect(body.code).toBe('ACCESS_DENIED');
    expect(body.details).toMatchObject({ level: 2, cell: 'releases:read', target: 'spec-a' });
    await client.close();
  });
});
