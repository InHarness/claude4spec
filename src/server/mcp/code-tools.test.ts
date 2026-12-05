import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildCodeToolsServer, codeToolsMountCondition, codeToolsOperations, CODE_TOOLS_SERVER } from './code-tools.js';
import { CATALOG } from '../operations/catalog.js';
import { CodeRootReader } from '../code-root/code-root-reader.js';
import { GitService } from '../services/git.js';
import { RootRegistry } from '../roots/registry.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { bindRegistryReactions, mountRegistryRoots } from '../workspace/root-registry-runtime.js';
import { registerCoreReactions, type CoreReactionContext } from '../workspace/core-reactions.js';
import { SERVER_MOUNT_CONDITIONS, turnServerNames } from '../services/turn-mcp-servers.js';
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

const HINTS = { readOnlyHint: true, destructiveHint: null, idempotentHint: null, openWorldHint: null };

/** mcp-tool `code-tools-*`, verbatim (params with their record defaults). */
const RECORDS: Record<string, WriteToolRecord & { defaults: Record<string, unknown> }> = {
  'code-tools-list-code-tree': {
    server: 'code-tools',
    name: 'list_code_tree',
    description:
      "List the entries of one directory of this project's code, read-only. Paths are relative to the project directory; excluded paths (`.git`, `node_modules`, `.claude4spec`, everything matched by `.gitignore`) never appear. Use it to orient yourself before reading files. Returns entries sorted by path ascending, paginated with `total` and `hasMore`.",
    params: [
      { name: 'path', type: 'string', required: false, description: 'Directory relative to the project directory; empty string means the top level.' },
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
      "Read one text file of this project's code, by path, optionally as it is on another git ref. Use `ref` to read a different branch, tag or commit WITHOUT switching anything. A file larger than the response budget is read in a line window: pass `startLine`/`endLine` and continue from `endLine + 1`. Binary files are refused. Returns the text with line numbers bounds and `totalLines`.",
    params: [
      { name: 'path', type: 'string', required: true, description: 'File path relative to the project directory.' },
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
      "Search the text files of this project's code with a regular expression, matched per line, case-sensitive. Narrow the scan with `pathPrefix`. Use it to find where a symbol, string or route is defined or used. Returns matching lines sorted by path, then line, paginated with `total` and `hasMore`.",
    params: [
      { name: 'pattern', type: 'string', required: true, description: 'JavaScript regular expression body, matched against each line.' },
      { name: 'pathPrefix', type: 'string', required: false, description: 'Only files whose path starts with this prefix are scanned.' },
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
      "List commits of this project's repository, newest first, optionally limited to a ref range and to one path. Use it to find when and why a file changed. Returns commit summaries and `hasMore`; read one commit in full with `get_code_commit`.",
    params: [
      { name: 'range', type: 'string', required: false, description: 'A ref or a git range such as `main..feature`; omitted means the history of HEAD.' },
      { name: 'path', type: 'string', required: false, description: 'Only commits touching this path, relative to the project directory.' },
      { name: 'limit', type: 'number', required: false, description: 'Maximum number of commits to return.' },
    ],
    hints: HINTS,
    defaults: { limit: 50 },
  },
  'code-tools-get-code-commit': {
    server: 'code-tools',
    name: 'get_code_commit',
    description:
      "Read one commit of this project's repository by SHA: its message, parents, changed files and the text diff, cut to the response budget. Use it after `list_code_commits` or `get_code_blame` pointed you at a commit.",
    params: [{ name: 'sha', type: 'string', required: true, description: 'Full or abbreviated commit SHA.' }],
    hints: HINTS,
    defaults: {},
  },
  'code-tools-get-code-diff': {
    server: 'code-tools',
    name: 'get_code_diff',
    description:
      "Show the text diff between two git refs of this project's repository, optionally limited to one path, cut to the response budget. Use it to compare branches or releases of the code without switching anything.",
    params: [
      { name: 'from', type: 'string', required: true, description: 'Base ref: branch, tag or commit SHA.' },
      { name: 'to', type: 'string', required: true, description: 'Compared ref: branch, tag or commit SHA.' },
      { name: 'path', type: 'string', required: false, description: 'Only changes under this path, relative to the project directory.' },
    ],
    hints: HINTS,
    defaults: {},
  },
  'code-tools-get-code-blame': {
    server: 'code-tools',
    name: 'get_code_blame',
    description:
      'Show which commit last changed each line of a range of one file, on a given ref. Use it to find the commit behind a specific piece of code, then read that commit with `get_code_commit`.',
    params: [
      { name: 'path', type: 'string', required: true, description: 'File path relative to the project directory.' },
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

const USER_ROOTS: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }];

/** A project directory with code, the `code-root` capability, optionally a repository with a `feature` branch. */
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
  const registry = new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root']) });
  const root = registry.system('sources')!;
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

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
}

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

  it('[section:hi30kf0r] the registration exists only with the `code-root` capability: its owner\'s mount condition, kept in SERVER_MOUNT_CONDITIONS; no pool value (`pula`) is given it', () => {
    expect(SERVER_MOUNT_CONDITIONS[CODE_TOOLS_SERVER]).toBe(codeToolsMountCondition);
    expect(codeToolsMountCondition({ capabilities: new Set(['pages', 'code-root']) })).toBe(true);
    expect(codeToolsMountCondition({ capabilities: new Set(['pages']) })).toBe(false);
    // A row taking the whole pool does not name it, so no turn of it mounts the server.
    for (const row of Object.values(CONTEXT_TYPE_REGISTRY)) {
      if (row.servers.includes(CODE_TOOLS_SERVER)) continue;
      expect(turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root']) }).has(CODE_TOOLS_SERVER), row.value).toBe(false);
    }
  });

  it('[section:dntcorie] without the `code-root` capability the registry has no root of kind `sources` — nothing for code-tools to read', () => {
    expect(new RootRegistry(USER_ROOTS).list().some((r) => r.kind === 'sources')).toBe(false);
    expect(new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root']) }).system('sources')?.dir).toBe('.');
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
    const registry = new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root']) });
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd], hasPages: true });
    const reader = new CodeRootReader({ cwd, root: registry.system('sources')!, git: gitService, maxFileBytes: 1_000 });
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
    const registry = new RootRegistry(USER_ROOTS, { capabilities: new Set(['code-root']) });
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')], () => false, null, null, { sourceRootDirs: [cwd], hasPages: true });
    const asked: Array<[string, string]> = [];
    const withHash = (hash: string | null) =>
      new CodeRootReader({
        cwd,
        root: registry.system('sources')!,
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
    expect(all.body.hits).toEqual([
      { path: 'Makefile', line: 2, text: '\techo main' },
      { path: 'src/main.ts', line: 1, text: 'export const main = 1;' },
      { path: 'src/main.ts', line: 2, text: 'console.log(main);' },
    ]);
    expect(all.body).toMatchObject({ total: 3, hasMore: false, truncated: false });
    expect((await call(client, 'search_code', { pattern: 'MAIN' })).body.total).toBe(0);
    // node_modules (`module.exports`), out/ (`bundle`) and the binary file are not scanned.
    expect((await call(client, 'search_code', { pattern: 'module\\.exports|bundle|PNG' })).body.total).toBe(0);
    const page = await call(client, 'search_code', { pattern: 'main', limit: 1, offset: 1 });
    expect(page.body).toMatchObject({ hits: [{ path: 'src/main.ts', line: 1 }], total: 3, hasMore: true });
    expect((await call(client, 'search_code', { pattern: 'main', pathPrefix: 'src/' })).body.total).toBe(2);
    expect((await call(client, 'search_code', { pattern: 'util', pathPrefix: 'src/ut' })).body.hits.map((h: { path: string }) => h.path)).toEqual([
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
      return (res.body.hits as Array<{ path: string }>).map((h) => h.path);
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

  it('[entity:search-code] a run that spends its time budget refuses SEARCH_BUDGET_EXCEEDED with a hint to narrow the prefix', async () => {
    const { cwd, root } = project();
    const reader = new CodeRootReader({ cwd, root, git: {} as never, searchTimeBudgetMs: -1 });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'search_code', { pattern: 'main' });
    expect(isError).toBe(true);
    expect(body.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(body.hint).toMatch(/pathPrefix/);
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
      files: [{ path: 'src/main.ts', status: 'M' }],
      truncated: false,
    });
    expect(body.diff).toContain('+export const main = 42; // feature');
    const init = await call(client, 'get_code_commit', { sha: 'main' });
    const files = init.body.files.map((f: { path: string }) => f.path);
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
    const reader = new CodeRootReader({ cwd, root, git: gitService, budgetChars: 4_000 });
    const commit = await reader.getCommit({ sha: 'HEAD' });
    expect(commit.truncated).toBe(true);
    expect(commit.diff.length).toBeLessThan(4_000);
    const diff = await reader.getDiff({ from: 'HEAD~1', to: 'HEAD' });
    expect(diff.truncated).toBe(true);
    expect(diff.files).toEqual([{ path: 'src/big.ts', status: 'A' }]);
  });

  it('[entity:code-tools-get-code-diff] [entity:get-code-diff] the diff between two refs, the file list whole, optionally one path, nothing switched; unknown ref → GIT_REF_NOT_FOUND; an excluded path → CODE_PATH_EXCLUDED', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_diff', { from: 'main', to: 'feature' });
    expect(isError).toBe(false);
    expect(body).toMatchObject({ from: 'main', to: 'feature', files: [{ path: 'src/main.ts', status: 'M' }], truncated: false });
    expect(body.diff).toContain('-export const main = 1;');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', path: 'src/util.ts' })).body.files).toEqual([]);
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'nope' })).body.code).toBe('GIT_REF_NOT_FOUND');
    expect((await call(client, 'get_code_diff', { from: 'main', to: 'feature', path: 'out/bundle.js' })).body.code).toBe('CODE_PATH_EXCLUDED');
    expect(git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('[entity:code-tools-get-code-blame] [entity:get-code-blame] per line of the range, ascending, the commit that last changed it; ref defaults to HEAD; outside → CODE_PATH_NOT_FOUND, excluded → CODE_PATH_EXCLUDED, binary → CODE_FILE_BINARY, unknown ref → GIT_REF_NOT_FOUND', async () => {
    const { reader, cwd } = project({ repo: true });
    const { client } = await connect(reader);
    const { isError, body } = await call(client, 'get_code_blame', { path: 'src/main.ts', ref: 'feature', startLine: 1, endLine: 2 });
    expect(isError).toBe(false);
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
    const blame = await reader.getBlame({ path: 'src/big.ts', startLine: 1, endLine: 300 });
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
    await w.flush('sources', '.gitignore', 'change');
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
    await w.flush('sources', '.gitignore', 'change');
    await settle();
    expect(await tree()).toContain('out/bundle.js');
    expect(await tree()).not.toContain('app.log');
    // Removing `.gitignore` re-computes it too.
    fs.rmSync(path.join(cwd, '.gitignore'));
    await w.flush('sources', '.gitignore', 'unlink');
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
    // The row the turn assembles from names this server.
    expect(CONTEXT_TYPE_REGISTRY.code_reader.servers).toContain(CODE_TOOLS_SERVER);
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

// --- 2.1.95: the reads of the declared spec projects (M64 ygpbjnpf) ----------------

/** mcp-tool `code-tools-*` of M64, verbatim; every hint empty but `readOnlyHint`. */
const SPEC_PROJECT_RECORDS: Record<string, WriteToolRecord> = {
  'code-tools-list-spec-project-briefs': {
    server: 'code-tools',
    name: 'list_spec_project_briefs',
    description:
      "List the briefs of the specification projects this code project declares, with the state of each. Start here: called without `specProject` it returns one group per declared spec project, in the order of the project's configuration — that is how you learn which spec projects exist and which of them you may read now. Start with `implemented: false` to see what is still to be implemented. A group of a spec project that is not confirmed on this machine, not in the workspace or not ready carries only `id`, `status` and `confirmed` — no name and no briefs; say so in your answer instead of guessing its content. Pass `specProject` to narrow to one spec project and page its briefs with `limit` / `offset`. Read a brief with `get_spec_project_brief` and its release delta with `spec_project_release_diff`.",
    params: [
      { name: 'specProject', type: 'string', required: false, description: '`id` of one spec project declared by this code project. Omit to get every declared spec project. An id outside the declared list is SPEC_PROJECT_NOT_DECLARED, with the declared ids in the hint.' },
      { name: 'implemented', type: 'boolean', required: false, description: 'Narrow to implemented (true) or pending (false) briefs. Omit for all.' },
      { name: 'limit', type: 'integer', required: false, description: 'Window size over the briefs of ONE spec project. Works only together with `specProject`; without it the call is refused with VALIDATION.' },
      { name: 'offset', type: 'integer', required: false, description: 'Window offset over the briefs of ONE spec project. Works only together with `specProject`; without it the call is refused with VALIDATION.' },
    ],
    hints: HINTS,
  },
  'code-tools-get-spec-project-brief': {
    server: 'code-tools',
    name: 'get_spec_project_brief',
    description:
      'Read one brief of a declared spec project confirmed on this machine — content, frontmatter and hash, exactly as written. Take `path` from `list_spec_project_briefs`. For a long brief, or when a response comes back truncated, read it in windows with `range`; a window starting past the end of the file is INVALID_ARGUMENT stating the file size. A brief whose `to_release` is set is self-contained. Its delta window is `from_release`, `to_release` and `roots` from the frontmatter — pass them to `spec_project_release_diff`. References and embeds in the content point into the spec project and are not expanded here; for anything beyond the brief and its delta, name the spec project and send the question there.',
    params: [
      { name: 'specProject', type: 'string', required: true, description: '`id` of the declared spec project the brief belongs to, as `list_spec_project_briefs` returns it.' },
      { name: 'path', type: 'string', required: true, description: "Path of the brief relative to the spec project's briefs root, as `list_spec_project_briefs` returns it, e.g. `0-2-12-to-0-2-13.md`." },
      { name: 'range', type: 'object', required: false, description: 'Line window { start, end }, 1-based and inclusive. Use it to read a long brief in parts or to fetch the rest after a truncated response. A start past the end of the file is refused with the file size.' },
    ],
    hints: HINTS,
  },
  'code-tools-spec-project-release-diff': {
    server: 'code-tools',
    name: 'spec_project_release_diff',
    description:
      'Compute the release delta of a declared spec project confirmed on this machine — between two of its releases, or between a release and its live state. Use it to see what a brief asks of the code, taking the window from the brief\'s frontmatter. `from_release` → `fromReleaseName`; `from_release: null` (the project\'s first brief) → `fromReleaseName: null`: the delta from the beginning, every entry `op: \'create\'`. `to_release` → `toReleaseName`; `to_release: null` → `toReleaseName: "current"`: the delta then shows the live state, not the state at the time of the brief, later releases included — say that in your answer. Pass the brief\'s `roots` only when non-empty; a missing field or `[]` means the whole release, so omit the parameter. RELEASE_NOT_FOUND means the brief\'s window names a release that was deleted or renamed — say so in your answer. INVALID_ROOTS_FILTER with the brief\'s `roots` means a renamed root: you may retry without `roots` and say the delta covers the whole release. Heavy mode carries full `before`/`after` entity snapshots and changed section text; light mode (`summaryOnly: true`) returns the complete delta map with sizes. Probe light first and follow `truncationHint` when a response comes back truncated. Embeds are not expanded. Read-only.',
    params: [
      { name: 'specProject', type: 'string', required: true, description: '`id` of the declared spec project whose releases are compared.' },
      { name: 'fromReleaseName', type: 'string | null', required: true, description: 'Earlier release name of the spec project. `null` names the empty state (initial delta, every entry op:create). `"current"` is not legal here.' },
      { name: 'toReleaseName', type: 'string', required: true, description: 'Later release name of the spec project, or `"current"` for its live, not-yet-released state.' },
      { name: 'include', type: 'enum(pages, entities)[]', required: false, description: "Dimensions. Default ['pages','entities']. Empty array is refused." },
      { name: 'entityTypes', type: 'string[]', required: false, description: "Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused." },
      { name: 'slugs', type: 'string[]', required: false, description: 'Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused.' },
      { name: 'summaryOnly', type: 'boolean', required: false, description: 'Light delta map: identifiers, op, and per page the changed-section count and size; complete, ignores windows.' },
      { name: 'roots', type: 'string[]', required: false, description: "Page root ids to narrow the pages dimension. Pass the brief's `roots` only when non-empty; an empty array or an unknown root is INVALID_ROOTS_FILTER. Not together with `paths`." },
      { name: 'paths', type: 'string[]', required: false, description: 'Full page keys `<rootId>/<relPath>`. Exactly one element enables the section window and, in light mode, the section map. Not together with `roots`.' },
      { name: 'limit', type: 'number', required: false, description: 'Window size over entities and pages, independently. Default 5.' },
      { name: 'offset', type: 'number', required: false, description: 'Window offset over entities and pages, independently. Default 0; in light mode the resume cursor of the map.' },
      { name: 'sectionOffset', type: 'number', required: false, description: 'Start of the section window in the ONE page named by `paths`. Default 0.' },
      { name: 'sectionLimit', type: 'number', required: false, description: 'Size of the section window; `1` reads the page section by section.' },
    ],
    hints: HINTS,
  },
  // 2.1.118 (M64 `ygpbjnpf`) — the fourth agent read, verbatim from its record.
  'code-tools-spec-project-release-show': {
    server: 'code-tools',
    name: 'spec_project_release_show',
    description:
      "Read the state of a declared spec project's pages and entities — at one of its releases, or in its current state when `releaseName` is omitted. Use it to check that the pages, sections and entities a brief points at exist, and how large they are, without reading their content: pass `projection: \"presence\"` with `paths` (full page keys `<rootId>/<relPath>`) and/or `slugs` (bare slugs of the ONE type in `entityTypes`). For a brief whose `to_release` is set, pass that release as `releaseName`; for a brief with `to_release: null`, omit `releaseName` — the answer is then the project's files on disk as its editor shows them, uncommitted edits included. An item absent from the state is a row `exists: false`, not an error. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected` at a release, and `exists: false` in the current state. INDEX_STALE (only without `releaseName`) means the project's index is catching up: retry. RELEASE_NOT_FOUND means the release was deleted or renamed — say so in your answer. Without `projection` the rows are identification only. Follow `truncationHint` when a response comes back truncated. Read-only.",
    params: [
      { name: "specProject", type: "string", required: true, description: "`id` of the declared spec project whose state is read." },
      { name: "releaseName", type: "string", required: false, description: "Release name of the spec project. Omit to read its current state — the files on disk, uncommitted edits included. The literals `current` / `initial` / `null` name states, not releases → RELEASE_NOT_FOUND." },
      { name: "include", type: "enum(pages, entities)[]", required: false, description: "Dimensions. Default ['pages','entities']. Empty array is refused." },
      { name: "entityTypes", type: "string[]", required: false, description: "Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused." },
      { name: "slugs", type: "string[]", required: false, description: "Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused. A slug absent from the state yields a row `exists: false` with `projection: \"presence\"`." },
      { name: "paths", type: "string[]", required: false, description: "Full page keys `<rootId>/<relPath>`, one page file each. Requires 'pages' in `include`. Empty array, an element without a root prefix or a root that is not a page root is refused. A key absent from the state yields a row `exists: false` with `projection: \"presence\"`." },
      { name: "projection", type: "enum(presence)", required: false, description: "`\"presence\"` returns presence rows: per page `{ rootId, path, exists, size, sections[] }` with each section `{ anchor, heading, level, size }`, per entity `{ type, slug, exists, size, rejected? }`. No page content and no entity payload. `size` is the UTF-8 byte length of the item's own content. Omitted: identification rows." },
      { name: "limit", type: "number", required: false, description: "Window size over entities and pages, independently. Default 5." },
      { name: "offset", type: "number", required: false, description: "Window offset over entities and pages, independently. Default 0." },
    ],
    hints: HINTS,
  },
};

/** The spec-project sources of a code project with nothing declared — enough to list the tools. */
const NO_SPEC_PROJECTS: SpecProjectReadsDeps = {
  currentProjectId: 'p1',
  readSpecProjects: () => [],
  workspaceProjects: () => [],
  states: () => new Map(),
  readyName: () => null,
  capabilitiesOfCopy: () => null,
  confirmedSpecProjects: () => [],
  currentPath: () => null,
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

describe('code-tools — the reads of the declared spec projects (M64 ygpbjnpf, 2.1.95; the fourth since 2.1.118)', () => {
  it('[entity:code-tools-list-spec-project-briefs] [entity:code-tools-get-spec-project-brief] [entity:code-tools-spec-project-release-diff] with M64 the server `code-tools` registers the three tools beside the eight code-root reads', async () => {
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
    for (const name of ['list_code_tree', 'get_code_diff', 'list_spec_project_briefs', 'get_spec_project_brief', 'spec_project_release_diff']) {
      expect(built.map((b) => b.tool), name).toContain(name);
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
 * the server, over one declared, confirmed, ready spec project whose context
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
    briefs: {} as SpecProjectReadSource['briefs'],
    release: {
      releaseService: { resolveReleaseId: (name: string) => name, readReleaseState: async () => STATE } as unknown as ReleaseService,
      roots: () => [{ id: 'pages' }],
    },
    current: {
      discovery: {} as SpecProjectReadSource['current']['discovery'],
      pageSections: async () => [],
      entityTypes: () => [],
      entityFileSize: async () => null,
    },
  } satisfies SpecProjectReadSource;
  const ONE_READY: SpecProjectReadsDeps = {
    ...NO_SPEC_PROJECTS,
    readSpecProjects: () => ['spec-a'],
    workspaceProjects: () => [{ id: 'spec-a' }],
    states: () => new Map([['spec-a', 'ready' as const]]),
    readyName: () => 'Spec A',
    capabilitiesOfCopy: () => new Set(['briefs']) as never,
    confirmedSpecProjects: () => [{ id: 'spec-a', path: 'specs/spec-a' }],
    currentPath: () => 'specs/spec-a',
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
    expect(listed?.inputSchema.required).toEqual(['specProject']);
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
});
