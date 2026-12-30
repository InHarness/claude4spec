import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { buildPatchToolsServer, PATCH_THREAD_TOOL_NAMES } from './patch-tools.js';
import { PatchService } from '../services/patch.js';
import { ChatService } from '../services/chat.js';
import { MarkdownFileStore } from '../services/pages.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { PagesFrontmatterIndexer } from '../services/pages-frontmatter-indexer.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { artifactSource, boundWriter } from '../fs/sources.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { CATALOG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/chat-context.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { createPatch } from '../services/patch-write.js';
import { expectPatchOperationRecord, PATCH_TOOL_RECORDS } from '../../../tests/helpers/patch-tool-records.js';
import { expectToolMatchesToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { DEFAULT_BUDGET_CHARS, MAX_ANCHORS_PER_CALL } from '../discovery/budget.js';

/**
 * 2.1.4 (M23) — `patch-tools`, the patch thread's own server: `get_patch` and
 * `mark_patch_applied`, addressed by the thread's `patch_path` alone (2.1.193:
 * M23 declares thread isolation, so neither tool takes `path`). Real PatchService over a temp dir, so the no-op assertion is about
 * the file, the version row and the broadcast — not about a mock.
 */

const patchFile = (applied: boolean, body: string) =>
  ['---', 'type: patch', 'brief: b.md', 'patch_kind: drift', `applied: ${applied}`, '---', '', body, ''].join('\n');

describe('patch-tools (thread-bound)', () => {
  let cwd: string;
  let db: Database.Database;
  let client: Client;
  let service: PatchService;
  let broadcast: ReturnType<typeof vi.fn>;
  let versions: FileVersionService;
  let patchesSerializer: FileSerializer;

  async function connect(patchPath = 'p.md') {
    const { server } = buildPatchToolsServer({ threadId: 't-1', patchPath, patchService: service });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-patch-tools-'));
    db = createTestDb();
    const patchesPages = new MarkdownFileStore({ cwd, dir: 'patches', rootId: systemRootId('patches'), kind: 'patches' });
    await patchesPages.ensureRoot();
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtime.mountSource({ source: artifactSource('patch'), dir: patchesPages.root, scope: 'context:test' });
    const watch = runtime.scoped('context:test');
    patchesSerializer = new FileSerializer(patchesPages);
    versions = new FileVersionService(db, patchesSerializer);
    broadcast = vi.fn();
    const ws: WsEmitter = { broadcast };
    service = new PatchService({
      patchesPages,
      patchesWatcher: boundWriter(watch, artifactSource('patch')),
      patchesSerializer,
      pageVersions: versions,
      chatService: new ChatService(db),
      frontmatterIndexer: new PagesFrontmatterIndexer(
        new Map([[systemRootId('patches'), patchesPages]]),
        ws,
        new Map([[systemRootId('patches'), 'patches:changed']]),
      ),
    } as ConstructorParameters<typeof PatchService>[0]);
    await fs.writeFile(path.join(patchesPages.root, 'p.md'), patchFile(false, '# Patch\n\nline A\nline B'), 'utf-8');
    await fs.writeFile(path.join(patchesPages.root, 'done.md'), patchFile(true, '# Done'), 'utf-8');
    await connect();
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>) {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    const parsed = JSON.parse(text) as Record<string, any>;
    return { isError: res.isError === true, body: (parsed.data ?? parsed) as Record<string, any>, raw: parsed };
  }

  const versionCount = (p: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM file_version WHERE path = ?`).get(p) as { n: number }).n;

  /** Gives a patch on disk its first history row (`create`, as the disk watcher records it). */
  const versionPatch = (p: string) =>
    versions.recordVersion(p, 'create', 'filesystem', undefined, patchesSerializer, systemRootId('patches'));

  it('mounts exactly get_patch, mark_patch_applied and mark_patch_rejected; get_patch is readOnly', async () => {
    const { tools } = await client.listTools();
    expect([...PATCH_THREAD_TOOL_NAMES]).toEqual(['get_patch', 'mark_patch_applied', 'mark_patch_rejected']);
    expect(tools.map((t) => t.name)).toEqual([...PATCH_THREAD_TOOL_NAMES]);
    expect(tools.find((t) => t.name === 'get_patch')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'mark_patch_applied')?.annotations?.readOnlyHint).toBeUndefined();
    expect(tools.find((t) => t.name === 'mark_patch_rejected')?.annotations?.readOnlyHint).toBeUndefined();
  });

  it('[ac:ac-zadna-operacja-patcha-w-kanale-intern] [section:m23mcp01] internal rendering: M23 declares thread isolation, so neither tool has `path` and no call reaches a patch other than the pinned one', async () => {
    const { tools } = await client.listTools();
    for (const name of PATCH_THREAD_TOOL_NAMES) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
      expect(schema.properties ?? {}, name).not.toHaveProperty('path');
      expect(schema.properties ?? {}, name).not.toHaveProperty('project');
    }
    // A smuggled `path` is not honoured: the read and the flag stay on the thread's patch.
    await fs.writeFile(path.join(cwd, 'patches', 'other.md'), patchFile(false, '# Other'), 'utf-8');
    expect((await call('get_patch', { path: 'other.md' })).body.path).toBe('p.md');
    const marked = await call('mark_patch_applied', { applied: true, path: 'other.md' });
    expect(marked.body).toEqual({ path: 'p.md', state: 'applied' });
    expect((await service.getPatch('other.md')).frontmatter.applied).toBe(false);
    expect((await service.getPatch('p.md')).frontmatter.applied).toBe(true);
    await fs.writeFile(path.join(cwd, 'patches', 'p2.md'), patchFile(false, '# P2'), 'utf-8');
    await connect('p2.md');
    const rejected = await call('mark_patch_rejected', { reason: 'contradicts M10', path: 'other.md' });
    expect(rejected.body).toEqual({ path: 'p2.md', changed: true });
    expect((await service.getPatch('other.md')).frontmatter.state).toBe('pending');
  });

  it('every patch operation with internal = direct has a tool here, and the counts match — except `create_patch` (2.1.121), rendered on the run role\'s `implementation-tools`', () => {
    registerCoreOperations();
    const internalDirect = CATALOG.list()
      .filter((op) => op.name.endsWith('_patch') || op.name.includes('_patch_'))
      .filter((op) => op.channels.internal.kind === 'direct')
      .filter((op) => !(op.renderings?.internal ?? []).every((r) => r.startsWith('implementation-tools.')))
      .map((op) => op.name)
      .sort();
    expect(internalDirect).toEqual([...PATCH_THREAD_TOOL_NAMES].sort());
    expect(CATALOG.require('create_patch').renderings?.internal).toEqual(['implementation-tools.create_patch']);
  });

  /**
   * 2.1.88 — the criterion is about operations and entities only: every patch
   * operation whose `internal` cell is `direct` has an `mcp-tool` entity on
   * `patch-tools`. The count against the tools a patch thread mounts is its own
   * criterion (`ac-liczba-encji-mcp-tool-serwera-patch-t`, agent-turn.test.ts).
   *
   * ASSUMPTION:dev-brief-patch-threads-set-operations — `list_patches` is
   * `internal: direct` on `transagent-tools`: an operation of the patch SET,
   * outside "operations of a patch" (the `_patch` name filter leaves it out).
   */
  it('[ac:ac-kazda-operacja-patcha-z-wartoscia-dir] every patch operation with `direct` in `internal` has an mcp-tool entity with server patch-tools', async () => {
    registerCoreOperations();
    const PATCH_TOOL_ENTITIES = ['patch-tools-get-patch', 'patch-tools-mark-patch-applied', 'patch-tools-mark-patch-rejected'];
    const internalDirect = CATALOG.list()
      .filter((op) => op.name.endsWith('_patch') || op.name.includes('_patch_'))
      .filter((op) => op.channels.internal.kind === 'direct')
      // `create_patch` (2.1.121) is rendered on the run role's `implementation-tools`, not here.
      .filter((op) => !(op.renderings?.internal ?? []).every((r) => r.startsWith('implementation-tools.')))
      .map((op) => op.name)
      .sort();
    expect(internalDirect).toEqual(['get_patch', 'mark_patch_applied', 'mark_patch_rejected']);
    for (const slug of PATCH_TOOL_ENTITIES) expect(PATCH_TOOL_RECORDS[slug]?.server, slug).toBe('patch-tools');
    // One entity per operation — slug `patch-tools-<tool name>` — and the tool is on patch-tools.
    expect(PATCH_TOOL_ENTITIES.map((slug) => slug.replace(/^patch-tools-/, '').replace(/-/g, '_')).sort()).toEqual(internalDirect);
    const onServer = (await client.listTools()).tools.map((t) => t.name);
    for (const op of internalDirect) expect(onServer, op).toContain(op);
    // 2.2.8: no row names the server; `chat` and `pages_reader` cut its tools by `except`.
    for (const ct of ['chat', 'pages_reader'] as const) {
      expect(CONTEXT_TYPE_REGISTRY[ct].cells.except.map((e) => e.operation), ct).toContain('get_patch');
    }
    expect(CONTEXT_TYPE_REGISTRY.patch.cells.except).toEqual([]);
  });

  it('[ac:ac-get-patch-wolane-bez-path-zwraca-patc] get_patch in a patch thread returns the patch pinned to it: path, frontmatter, content, hash', async () => {
    const res = await call('get_patch', {});
    expect(res.isError).toBe(false);
    expect(res.body.path).toBe('p.md');
    // 2.2.10 — the header's frontmatter is parsed from the whole file; 2.2.47 —
    // with the RESOLVED `state` (brief §1.2: `applied: false`, no `state` → pending).
    expect(res.body.frontmatter).toEqual({ type: 'patch', patch_kind: 'drift', brief: 'b.md', state: 'pending' });
    expect(res.body).not.toHaveProperty('content');
    expect(res.body).not.toHaveProperty('body');
    expect(res.body.windows[0].content).toContain('line B');
    expect(res.body.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('get_patch with range returns the line window, no sectionIndexed gate', async () => {
    const all = (await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).split('\n');
    const lineB = all.indexOf('line B') + 1;
    const res = await call('get_patch', { range: { start: lineB, end: lineB } });
    expect(res.isError).toBe(false);
    expect(res.body.windows[0].content.trim()).toBe('line B');
  });

  it('[entity:get-patch] PatchService.getPatch without `full` answers the artifact read contract: the header first (path, hash, frontmatter with patch_kind/applied/brief, lines, chars), one view, `truncated` always present, no `content`/`body`; a stale `hash` is CONTENT_CHANGED carrying the current hash; `{ full: true }` keeps the writer\'s shape', async () => {
    const read = await service.getPatch('p.md');
    expect(Object.keys(read).slice(0, 5)).toEqual(['path', 'hash', 'frontmatter', 'lines', 'chars']);
    expect(read.frontmatter).toMatchObject({ patch_kind: 'drift', applied: false, brief: 'b.md' });
    expect(read).not.toHaveProperty('content');
    expect(read).not.toHaveProperty('body');
    expect(read.truncated).toBe(false);
    expect(read.windows?.[0]?.content).toContain('line B');

    // `stat` is the outline view — one view only.
    const outline = await service.getPatch('p.md', { stat: true });
    expect(outline.outline).toBeDefined();
    expect(outline).not.toHaveProperty('windows');

    // The version guard: the hash of the whole file.
    const full = await service.getPatch('p.md', { full: true });
    expect(full.hash).toBe(read.hash);
    expect(full.content).toContain('line B');
    expect(await service.getPatch('p.md', { hash: read.hash })).toMatchObject({ hash: read.hash });
    await fs.writeFile(path.join(cwd, 'patches', 'p.md'), patchFile(false, '# Patch\n\nline A\nline C'), 'utf-8');
    const err = await service.getPatch('p.md', { hash: read.hash }).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe('CONTENT_CHANGED');
    const current = (await service.getPatch('p.md', { full: true })).hash;
    expect((err as Error).message).toContain(current);
  });

  it('[ac:ac-get-patch-z-range-poza-koncem-pliku-w] get_patch with range past the end is INVALID_ARGUMENT stating the file size', async () => {
    const res = await call('get_patch', { range: { start: 999, end: 1000 } });
    expect(res.isError).toBe(true);
    expect(res.raw.error?.code ?? res.raw.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(res.raw)).toMatch(/\d+ lines?/);
  });

  it('[ac:ac-patch-przekraczajacy-budzet-wolany-be] get_patch over the budget without range comes back truncated with a range hint', async () => {
    const big = Array.from({ length: 20000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
    await fs.writeFile(path.join(cwd, 'patches', 'big.md'), patchFile(false, big), 'utf-8');
    await connect('big.md');
    const res = await call('get_patch', {});
    expect(res.isError).toBe(false);
    expect(res.body.truncated).toBe(true);
    expect(res.body.truncationHint).toMatch(/range/);
  });

  it('a thread whose pinned patch file is gone gets PATCH_NOT_FOUND from every tool', async () => {
    await connect('nope.md');
    for (const tool of ['get_patch', 'mark_patch_applied', 'mark_patch_rejected']) {
      const res = await call(tool, tool === 'mark_patch_rejected' ? { reason: 'contradicts M10' } : { applied: true });
      expect(res.isError, tool).toBe(true);
      expect(res.raw.error?.code ?? res.raw.code, tool).toBe('PATCH_NOT_FOUND');
    }
  });

  it('mark_patch_applied sets state: applied (and applied: true) on the thread\'s patch and notifies; on a patch with no history row yet the write records its `create`', async () => {
    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ path: 'p.md', state: 'applied' });
    const onDisk = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    expect(onDisk).toMatch(/applied: true/);
    expect(onDisk).toMatch(/state: applied/);
    expect(onDisk).toContain('line B');
    expect(versionCount('p.md')).toBe(1);
    expect(broadcast).toHaveBeenCalledWith({ kind: 'patches:changed', path: 'p.md' });
  });

  /**
   * 2.1.18 (M23 `m23pctx1`, `m23edg01`) — a patch thread that finds its patch
   * already folded in says so and FLAGS it. The behaviour has two halves the
   * app owns: the rules served to every `patch` thread order the flag on that
   * outcome, and the thread's own `mark_patch_applied` call (no `path` — the
   * thread's patch) leaves the patch at `state: applied`.
   */
  it('[ac:ac-watek-patch-ktory-stwierdza-ze-patch] after a patch-thread turn that finds the patch already applied, the patch has state: applied', async () => {
    const rules = CONTEXT_TYPE_REGISTRY.patch.interactionRules ?? '';
    expect(rules).toMatch(/already folded into the specification[^\n]*do NOT force a write/);
    expect(rules).toMatch(/ALREADY folded in, you also mark: call mark_patch_applied, which puts it in state applied/);
    expect(rules).not.toMatch(/the flag|applied: true/);

    expect((await service.getPatch('p.md')).frontmatter.applied).toBe(false);
    // The turn's closing call, as the rules direct it: the thread's own patch.
    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    expect((await service.getPatch('p.md')).frontmatter.applied).toBe(true);
    const fm = (await call('get_patch', {})).body.frontmatter;
    expect(fm.state).toBe('applied');
    expect(fm).not.toHaveProperty('applied');
  });

  /**
   * 2.1.74 (M23 `m23pctx1`, M43 `rp99fpc1`) — marking the patch applied is not a
   * human's decision: the patch thread's agent sets it after folding the patch
   * in, whatever opened the thread (the UI button, a terminal turn command, the
   * bubble dispatcher); only reverting it stays the user's, in the UI.
   */
  it('[section:m23pctx1] the patch thread sets applied itself, as a declaration of its own work and not a human decision, whatever opened the thread', async () => {
    const rules = CONTEXT_TYPE_REGISTRY.patch.interactionRules ?? '';
    expect(rules).toMatch(/call mark_patch_applied as your LAST step/);
    expect(rules).toMatch(/Marking is NOT a human's decision: it declares the outcome of this thread's own work/);
    expect(rules).toMatch(/opened from the UI button, by a turn command in a terminal, or by the bubble dispatcher/);
    // The rules leave only the revert to the user.
    expect(rules).toMatch(/reverting it is the user's, in the UI/);
    // Out of the human-decision catalog, so nothing marks the call as one an agent waits on a human for.
    registerCoreOperations();
    expect(CATALOG.require('mark_patch_applied').tags ?? []).not.toContain('decyzja-czlowieka');

    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    expect((await service.getPatch('p.md')).frontmatter.applied).toBe(true);
  });

  it('[ac:ac-mark-patch-applied-z-applied-false-je] mark_patch_applied with applied: false is refused, pointing at the UI', async () => {
    const res = await call('mark_patch_applied', { applied: false });
    expect(res.isError).toBe(true);
    expect(res.raw.error?.code ?? res.raw.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(res.raw)).toMatch(/UI/);
  });

  it('marking an already-applied patch is a no-op: no write, no version, no notification', async () => {
    const before = await fs.readFile(path.join(cwd, 'patches', 'done.md'), 'utf-8');
    await connect('done.md');
    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ path: 'done.md', state: 'applied' });
    expect(await fs.readFile(path.join(cwd, 'patches', 'done.md'), 'utf-8')).toBe(before);
    expect(versionCount('done.md')).toBe(0);
    expect(broadcast).not.toHaveBeenCalled();
  });

  /**
   * 2.1.102 — the `patch-tools-mark-patch-applied` record: name, description,
   * params and hints unchanged; its `logic` no longer routes the write through
   * version capture — the write touches only the frontmatter (no version row on
   * a patch with a history), is idempotent and refuses `false`. Result: the path
   * and the value set, no content.
   */
  it('[entity:patch-tools-mark-patch-applied] patch-tools · mark_patch_applied: the record\'s name, description, `applied` (required) and no `path`, no hints — `{ path, state }` without content, frontmatter only and no version row, a repeat a no-op, `false` refused', async () => {
    const record = PATCH_TOOL_RECORDS['patch-tools-mark-patch-applied'];
    expect(record).toBeDefined();
    const declared = buildPatchToolsServer({ threadId: 't-1', patchPath: 'p.md', patchService: service }).tools;
    expectToolMatchesToolRecord(declared.find((t) => t.name === 'mark_patch_applied'), record!);

    await versionPatch('p.md');
    const bodyBefore = (await service.getPatch('p.md', { full: true })).body;
    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    // The path and the state after the call — no content of the patch.
    expect(res.body).toEqual({ path: 'p.md', state: 'applied' });
    expect(JSON.stringify(res.raw)).not.toContain('line A');
    // Only the frontmatter is written; the history does not grow.
    const after = await service.getPatch('p.md', { full: true });
    expect(after.frontmatter.applied).toBe(true);
    expect(after.body).toBe(bodyBefore);
    expect(versionCount('p.md')).toBe(1);
    // Idempotent: no write, no event.
    const settled = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    const events = broadcast.mock.calls.length;
    expect((await call('mark_patch_applied', { applied: true })).isError).toBe(false);
    expect(await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).toBe(settled);
    expect(broadcast.mock.calls.length).toBe(events);
    // `false` from the agent channel is refused, pointing at the UI.
    const unmark = await call('mark_patch_applied', { applied: false });
    expect(unmark.isError).toBe(true);
    expect(JSON.stringify(unmark.raw)).toMatch(/UI/);
  });

  /**
   * 2.1.102 (M23 `m23mcp01`, M36 `m10appl1`) — the flag lives in the header,
   * and the `patches` version axis is content-only: flipping `applied` on a
   * patch that already has a history adds no row to it, whatever the channel
   * (whichever patch the thread is pinned to). The body stays byte for byte.
   */
  it('[ac:ac-mark-patch-applied-nie-doklada-wpisu] mark_patch_applied adds no entry to the patch\'s version history', async () => {
    const first = await versionPatch('p.md');
    expect(versionCount('p.md')).toBe(1);
    const rowsBefore = versions.listVersions('p.md', systemRootId('patches'));
    const bodyBefore = (await service.getPatch('p.md', { full: true })).body;

    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ path: 'p.md', state: 'applied' });
    const after = await service.getPatch('p.md', { full: true });
    // The flag did flip and the client was notified …
    expect(after.frontmatter.applied).toBe(true);
    expect(after.body).toBe(bodyBefore);
    expect(broadcast).toHaveBeenCalledWith({ kind: 'patches:changed', path: 'p.md' });
    // … and the history is exactly what it was: one row, the seeding `create`.
    expect(versionCount('p.md')).toBe(1);
    const rowsAfter = versions.listVersions('p.md', systemRootId('patches'));
    expect(rowsAfter).toEqual(rowsBefore);
    expect(rowsAfter.map((r) => r.version)).toEqual([first.version]);
    expect(rowsAfter.map((r) => r.op)).toEqual(['create']);

    // Same from a thread pinned to a second versioned patch.
    await fs.writeFile(path.join(cwd, 'patches', 'q.md'), patchFile(false, '# Q\n\nbody'), 'utf-8');
    await versionPatch('q.md');
    await connect('q.md');
    expect((await call('mark_patch_applied', { applied: true })).isError).toBe(false);
    expect((await service.getPatch('q.md')).frontmatter.applied).toBe(true);
    expect(versionCount('q.md')).toBe(1);
  });

  it('a patch past the response budget keeps its whole body when marked applied', async () => {
    const big = Array.from({ length: 20000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
    await fs.writeFile(path.join(cwd, 'patches', 'big.md'), patchFile(false, big), 'utf-8');
    await connect('big.md');
    await call('mark_patch_applied', { applied: true });
    const onDisk = await fs.readFile(path.join(cwd, 'patches', 'big.md'), 'utf-8');
    expect(onDisk).toContain('line 19999 ');
  });

  // ── mcp-tool `patch-tools-get-patch` (2.2.10) — the artifact read contract ──

  const sha256 = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');
  const codeOf = (res: { raw: Record<string, any> }) => res.raw.error?.code ?? res.raw.code;

  /** A patch with one `##` heading per finding. */
  const findingsPatch = (findings: number, bodyLines: number) =>
    patchFile(
      false,
      [
        '# Patch',
        '',
        ...Array.from({ length: findings }, (_, f) => [
          `## Finding ${f + 1}`,
          '',
          ...Array.from({ length: bodyLines }, (_, i) => `finding ${f + 1} line ${i} ${'x'.repeat(20)}`),
          '',
        ]).flat(),
      ].join('\n'),
    );

  type OutlineEntry = { heading: string; range: { start: number; end: number }; children?: OutlineEntry[] };
  const flatten = (entries: OutlineEntry[]): OutlineEntry[] => entries.flatMap((e) => [e, ...flatten(e.children ?? [])]);

  /** The windows of the FIRST call a content `truncationHint` proposes, as `range` arguments. */
  function hintRange(hint: string): { start: number; end: number; offset?: number } | Array<{ start: number; end: number; offset?: number }> {
    const first = hint.split('read on with ')[1]!.split(', then with ')[0]!;
    const windows = [...first.matchAll(/\{ start: (\d+), end: (\d+)(?:, offset: (\d+))? \}/g)].map((m) => ({
      start: Number(m[1]),
      end: Number(m[2]),
      ...(m[3] !== undefined ? { offset: Number(m[3]) } : {}),
    }));
    expect(windows.length, hint).toBeGreaterThan(0);
    return first.startsWith('range: [') ? windows : windows[0]!;
  }

  it('[entity:patch-tools-get-patch] patch-tools · get_patch matches its record: name, description verbatim (outline "one entry per finding", no expectedHash sentence, no budget sentence), the seven contract parameters with the record\'s descriptions, no `path`, readOnlyHint', async () => {
    const record = PATCH_TOOL_RECORDS['patch-tools-get-patch'];
    expect(record).toBeDefined();
    const declared = buildPatchToolsServer({ threadId: 't-1', patchPath: 'p.md', patchService: service }).tools;
    expectToolMatchesToolRecord(declared.find((t) => t.name === 'get_patch'), record!);
    const tool = (await client.listTools()).tools.find((t) => t.name === 'get_patch')!;
    expect(tool.description).toContain('one entry per finding');
    expect(tool.description).not.toContain('expectedHash');
    expect(Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}).sort()).toEqual(
      ['hash', 'limit', 'offset', 'query', 'range', 'regex', 'stat'],
    );
  });

  it('[entity:patch-tools-get-patch] the artifact read contract through the tool: a short patch whole, a finding read by its outline range, a list of windows, `stat`, `regex` hits with `section.range`, a stale `hash` CONTENT_CHANGED, a window past the end refused with the file size, a long patch cut with outline and a hint ready to retry', async () => {
    await fs.writeFile(path.join(cwd, 'patches', 'f.md'), findingsPatch(3, 3), 'utf-8');
    await connect('f.md');
    const bytes = await fs.readFile(path.join(cwd, 'patches', 'f.md'), 'utf-8');
    const lines = bytes.split('\n');
    const hash = sha256(bytes);

    // A short patch: the header and the whole file in one window, no outline.
    const short = await call('get_patch', {});
    expect(short.isError).toBe(false);
    expect(Object.keys(short.body).slice(0, 5)).toEqual(['path', 'hash', 'frontmatter', 'lines', 'chars']);
    expect(short.body.hash).toBe(hash);
    expect(short.body.truncated).toBe(false);
    expect(short.body).not.toHaveProperty('outline');
    expect(short.body).not.toHaveProperty('content');
    expect(short.body).not.toHaveProperty('body');
    expect(short.body.windows).toHaveLength(1);

    // `stat`: the outline alone, one entry per finding with its line range.
    const stat = await call('get_patch', { stat: true });
    expect(stat.isError).toBe(false);
    expect(stat.body).not.toHaveProperty('windows');
    const entries = flatten(stat.body.outline as OutlineEntry[]);
    const findings = entries.filter((e) => /^Finding \d$/.test(e.heading));
    expect(findings.map((e) => e.heading)).toEqual(['Finding 1', 'Finding 2', 'Finding 3']);

    // A finding read by the range its outline entry carries.
    const second = findings[1]!;
    const one = await call('get_patch', { range: second.range, hash });
    expect(one.isError).toBe(false);
    expect(one.body.windows[0].content).toContain('finding 2 line 0');
    expect(one.body.windows[0].content).not.toContain('finding 1 line');
    expect(one.body.windows[0].content).not.toContain('finding 3 line');

    // A list of windows: each returned with its range, in line order.
    const f1 = lines.indexOf('## Finding 1') + 1;
    const f3 = lines.indexOf('## Finding 3') + 1;
    const list = await call('get_patch', { range: [{ start: f3, end: f3 + 2 }, { start: f1, end: f1 + 2 }] });
    expect(list.isError).toBe(false);
    expect(list.body.windows).toEqual([
      { range: { start: f1, end: f1 + 2 }, content: lines.slice(f1 - 1, f1 + 2).join('\n') },
      { range: { start: f3, end: f3 + 2 }, content: lines.slice(f3 - 1, f3 + 2).join('\n') },
    ]);

    // `regex`: hits, each with the `section` range to read next.
    const hits = await call('get_patch', { regex: 'FINDING 3 LINE\\s+1' });
    expect(hits.isError).toBe(false);
    expect(hits.body).not.toHaveProperty('windows');
    expect(hits.body.hits).toHaveLength(1);
    const hit = hits.body.hits[0];
    expect(hit.line).toBe(lines.findIndex((l) => l.startsWith('finding 3 line 1 ')) + 1);
    expect(hit.section.range.start).toBeLessThanOrEqual(hit.line);
    expect(hit.section.range.end).toBeGreaterThanOrEqual(hit.line);
    const section = await call('get_patch', { range: hit.section.range });
    expect(section.body.windows[0].content).toContain('finding 3 line 1');

    // A stale `hash`: CONTENT_CHANGED carrying the current hash.
    const stale = await call('get_patch', { stat: true, hash: 'f'.repeat(64) });
    expect(stale.isError).toBe(true);
    expect(codeOf(stale)).toBe('CONTENT_CHANGED');
    expect(JSON.stringify(stale.raw)).toContain(hash);

    // A window past the end of the file: INVALID_ARGUMENT stating the file size.
    const past = await call('get_patch', { range: { start: lines.length + 3, end: lines.length + 9 } });
    expect(past.isError).toBe(true);
    expect(codeOf(past)).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(past.raw)).toContain(String(lines.length));

    // The contract's other refusals: INVALID_ARGUMENT, not a transport error.
    const many = Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, () => ({ start: 1, end: 1 }));
    for (const args of [{ stat: true, regex: 'finding' }, { range: [] }, { range: many }, { range: { start: 5, end: 2 } }]) {
      const refused = await call('get_patch', args);
      expect(refused.isError, JSON.stringify(args).slice(0, 80)).toBe(true);
      expect(codeOf(refused), JSON.stringify(args).slice(0, 80)).toBe('INVALID_ARGUMENT');
    }

    // A long patch: cut, with the outline and a hint whose arguments read on.
    await fs.writeFile(path.join(cwd, 'patches', 'long.md'), findingsPatch(40, 400), 'utf-8');
    await connect('long.md');
    const whole = await fs.readFile(path.join(cwd, 'patches', 'long.md'), 'utf-8');
    const cut = await call('get_patch', {});
    expect(cut.isError).toBe(false);
    expect(cut.body.truncated).toBe(true);
    expect(flatten(cut.body.outline as OutlineEntry[]).filter((e) => /^Finding \d+$/.test(e.heading))).toHaveLength(40);
    expect(JSON.stringify(cut.body).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
    const firstEnd = cut.body.windows[0].range.start + (cut.body.windows[0].content as string).split('\n').length - 1;
    const next = hintRange(cut.body.truncationHint as string);
    const retry = await call('get_patch', { range: next, hash: cut.body.hash });
    expect(retry.isError).toBe(false);
    const resumed = (Array.isArray(next) ? next : [next])[0]!;
    expect(resumed.start).toBe(firstEnd + 1);
    expect(retry.body.windows[0].content.split('\n')[0]).toBe(whole.split('\n')[firstEnd]);
  });

  // ── spec-operation records (2.1.26) ──────────────────────────────────────
  //
  // The M23 operations as their `spec-operation` records declare them at 2.1.26:
  // name, scope, mediation, the four channel cells (an `n/a` / `via` carrying the
  // record's `powody` verbatim), effects, idempotence, content input, exactly the
  // record's `kodyBledow`, and `renderings` exactly its `narzedzia`. `list-patches`
  // is asserted beside its REST rendering (routes/artifacts.test.ts).

  const notAPatch = async (rel: string) =>
    fs.writeFile(path.join(cwd, 'patches', rel), ['---', 'type: plan', 'title: Not a patch', '---', '', '# Plan', ''].join('\n'), 'utf-8');

  it('[entity:create-patch] create_patch as its record declares it (2.1.121): project, direct, internal direct rendered by implementation-tools · create_patch, cli/rest direct, mcp n/a with the record\'s reason, file+db+ui-notify, not idempotent, literal content, codes RELEASE_NOT_FOUND, SPEC_PROJECT_UNAVAILABLE, VALIDATION, PATCH_WRITE_FAILED, ACCESS_DENIED (2.2.8: no SPEC_PROJECT_NOT_DECLARED) — the name `{release-slug}-{slugify(desc)}-{marker}.md` from the server, two filings of one drift two files with different names, an unknown release RELEASE_NOT_FOUND with no file, a missing release / empty desc / no body / unknown kind VALIDATION', async () => {
    const op = expectPatchOperationRecord({
      nazwa: 'create_patch',
      channels: {
        internal: { kind: 'direct' },
        cli: { kind: 'direct' },
        mcp: { kind: 'na', reason: 'zgłoszenie odchylenia ma producentów w kanałach `cli` i `internal`; klient kanału `mcp` nie implementuje briefu' },
        rest: { kind: 'direct' },
      },
      efekty: ['file', 'db', 'ui-notify'],
      idempotencja: false,
      opisTresci: 'literal',
      kodyBledow: ['RELEASE_NOT_FOUND', 'SPEC_PROJECT_UNAVAILABLE', 'VALIDATION', 'PATCH_WRITE_FAILED', 'ACCESS_DENIED'],
      narzedzia: { internal: ['implementation-tools-create-patch'] },
    });
    // The intent, not a finished file: release, desc, kind, body (+ reporter).
    expect(Object.keys(op.inputSchema).sort()).toEqual(['body', 'createdBy', 'desc', 'patchKind', 'release']);
    // No patch-thread tool files a patch.
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('create_patch');

    const patchesDirAbs = path.join(cwd, 'patches');
    const deps = { patchesDirAbs, releaseExists: (name: string) => name === '2.1.120' };
    const input = { release: '2.1.120', desc: 'Missing path', body: 'what drifted' };

    const first = await createPatch(deps, input, 'rest');
    expect(first.path).toMatch(/^2-1-120-missing-path-\d{8}t\d{6}z-[a-z0-9]{4}\.md$/);
    const second = await createPatch(deps, input, 'rest');
    expect(second.path).not.toBe(first.path);
    expect((await fs.readdir(patchesDirAbs)).filter((f) => f.startsWith('2-1-120-missing-path'))).toHaveLength(2);
    const written = await fs.readFile(path.join(patchesDirAbs, first.path), 'utf-8');
    expect(written).toMatch(/type: patch/);
    expect(written).toMatch(/release: 2\.1\.120/);
    expect(written).not.toMatch(/^brief:/m);
    // 2.2.47 (M23 `m23fmt01`) — a new patch is `state: pending`, `applied: false` its derived predecessor.
    expect(written).toMatch(/^state: pending\napplied: false$/m);

    const before = (await fs.readdir(patchesDirAbs)).length;
    await expect(createPatch(deps, { ...input, release: '9.9.9' }, 'rest')).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
    expect((await fs.readdir(patchesDirAbs)).length).toBe(before);
    await expect(createPatch(deps, { ...input, release: undefined }, 'rest')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createPatch(deps, { ...input, desc: '  ' }, 'rest')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createPatch(deps, { ...input, body: undefined }, 'rest')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createPatch(deps, { ...input, patchKind: 'typo' }, 'rest')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('[entity:get-patch] get_patch as its record declares it: project, direct, internal direct, cli/mcp n/a and rest direct with the record\'s reasons, no effects, idempotent, `path` + window `range`, codes PATCH_NOT_FOUND, INVALID_ARGUMENT, PATCH_INVALID_FRONTMATTER, rendered by patch-tools · get_patch (internal) — content, frontmatter and hash; an unknown path PATCH_NOT_FOUND, a window past the end INVALID_ARGUMENT, a non-patch file PATCH_INVALID_FRONTMATTER, content over the response budget truncated: true with a truncationHint pointing at the line window', async () => {
    const op = expectPatchOperationRecord({
      nazwa: 'get_patch',
      channels: {
        internal: { kind: 'direct' },
        cli: { kind: 'na', reason: 'żadna komenda `c4s` nie renderuje jeszcze odczytu patcha' },
        mcp: { kind: 'na', reason: 'odczyt patcha istnieje dla wątku, który ten patch stosuje; kanał `mcp` nie ma wątku zakotwiczonego w patchu' },
        rest: { kind: 'direct' },
      },
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED', 'PATCH_INVALID_FRONTMATTER'],
      narzedzia: { internal: ['patch-tools-get-patch'] },
    });
    // 2.2.10 — the record's order of codes: CONTENT_CHANGED third.
    expect(op.errorCodes).toEqual(['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED', 'PATCH_INVALID_FRONTMATTER']);
    expect(op.summary).toBe(
      'Returns the caller the header of one patch and, per the artifact read contract, its content, outline or hits.',
    );
    // `path` + the seven parameters of the artifact read contract.
    expect(Object.keys(op.inputSchema).sort()).toEqual(['hash', 'limit', 'offset', 'path', 'query', 'range', 'regex', 'stat']);

    const read = await call('get_patch', {});
    expect(read.isError).toBe(false);
    expect(read.body).not.toHaveProperty('content');
    expect(read.body.windows[0].content).toContain('line B');
    expect(read.body.path).toBe('p.md');
    expect(read.body.frontmatter).toMatchObject({ patch_kind: 'drift', brief: 'b.md' });
    expect(read.body.hash).toMatch(/^[0-9a-f]{64}$/);
    // Idempotent: a second read answers the same.
    expect((await call('get_patch', {})).body).toEqual(read.body);

    const past = await call('get_patch', { range: { start: 999, end: 1000 } });
    expect(past.isError).toBe(true);
    expect(past.raw.error?.code ?? past.raw.code).toBe('INVALID_ARGUMENT');
    await connect('nope.md');
    const unknown = await call('get_patch', {});
    expect(unknown.isError).toBe(true);
    expect(unknown.raw.error?.code ?? unknown.raw.code).toBe('PATCH_NOT_FOUND');
    await notAPatch('plan-like.md');
    await connect('plan-like.md');
    const invalid = await call('get_patch', {});
    expect(invalid.isError).toBe(true);
    expect(invalid.raw.error?.code ?? invalid.raw.code).toBe('PATCH_INVALID_FRONTMATTER');

    // 2.1.48 — content over the response budget comes back cut, flagged
    // `truncated: true`, with a `truncationHint` pointing at the line window.
    const big = Array.from({ length: 20000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n') + '\nLAST LINE';
    await fs.writeFile(path.join(cwd, 'patches', 'big-record.md'), patchFile(false, big), 'utf-8');
    await connect('big-record.md');
    const cut = await call('get_patch', {});
    expect(cut.isError).toBe(false);
    expect(cut.body.truncated).toBe(true);
    expect(cut.body.truncationHint).toMatch(/range: \{ start: \d+, end: \d+ \}/);
    expect(cut.body.windows[0].content).not.toContain('LAST LINE');
  });

  it('[entity:mark-patch-applied] mark_patch_applied as its record declares it: project, direct, internal direct, cli/mcp n/a and rest direct with the record\'s reasons, file+ui-notify (2.1.102: no db), idempotent, no content, addressed by `path`, codes PATCH_NOT_FOUND, INVALID_ARGUMENT, PATCH_INVALID_FRONTMATTER, rendered by patch-tools · mark_patch_applied (internal) — frontmatter only, no version added to a versioned patch, a repeat a no-op, an unknown path PATCH_NOT_FOUND, `false` INVALID_ARGUMENT, a non-patch file PATCH_INVALID_FRONTMATTER', async () => {
    const op = expectPatchOperationRecord({
      nazwa: 'mark_patch_applied',
      channels: {
        internal: { kind: 'direct' },
        cli: { kind: 'na', reason: 'jedyny realny wołający kończy wdrożenie patcha w wątku, nie w terminalu' },
        mcp: { kind: 'na', reason: 'deklarację wdrożenia składa wątek, który patch stosuje; kanał `mcp` nie ma wątku zakotwiczonego w patchu' },
        rest: { kind: 'direct' },
      },
      // 2.1.102 — the record's `efekty` are `[plik, ui-notify]`: no version row, no `db`.
      efekty: ['file', 'ui-notify'],
      idempotencja: true,
      opisTresci: 'n/a',
      kodyBledow: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE'],
      narzedzia: { internal: ['patch-tools-mark-patch-applied'] },
    });
    expect(Object.keys(op.inputSchema).sort()).toEqual(['applied', 'path']);

    // Frontmatter only (file + ui-notify): on a patch with a history the flip adds no version row.
    await versionPatch('p.md');
    expect(versionCount('p.md')).toBe(1);
    const bodyBefore = (await service.getPatch('p.md', { full: true })).body;
    expect((await call('mark_patch_applied', { applied: true })).isError).toBe(false);
    const after = await service.getPatch('p.md', { full: true });
    expect(after.frontmatter.applied).toBe(true);
    expect(after.body).toBe(bodyBefore);
    expect(versionCount('p.md')).toBe(1);
    expect(broadcast).toHaveBeenCalledWith({ kind: 'patches:changed', path: 'p.md' });
    const events = broadcast.mock.calls.length;
    // A repeat on the same value: no write, no version, no event.
    const settled = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    expect((await call('mark_patch_applied', { applied: true })).isError).toBe(false);
    expect(await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).toBe(settled);
    expect(versionCount('p.md')).toBe(1);
    expect(broadcast.mock.calls.length).toBe(events);

    const unmark = await call('mark_patch_applied', { applied: false });
    expect(unmark.isError).toBe(true);
    expect(unmark.raw.error?.code ?? unmark.raw.code).toBe('INVALID_ARGUMENT');
    await connect('nope.md');
    const unknown = await call('mark_patch_applied', { applied: true });
    expect(unknown.isError).toBe(true);
    expect(unknown.raw.error?.code ?? unknown.raw.code).toBe('PATCH_NOT_FOUND');
    await notAPatch('plan-like.md');
    await connect('plan-like.md');
    const invalid = await call('mark_patch_applied', { applied: true });
    expect(invalid.isError).toBe(true);
    expect(invalid.raw.error?.code ?? invalid.raw.code).toBe('PATCH_INVALID_FRONTMATTER');
  });

  // ── 2.2.47 — mark_patch_rejected (M23 `z0xgexf6`) ──────────────────────────────

  const readHeader = async (rel: string) => (await service.getPatch(rel, { full: true })).frontmatter as Record<string, unknown>;

  it('[ac:ac-mark-patch-rejected-na-patchu-w-stani] [ac:ac-mark-patch-rejected-zapisuje-podany-p] P-MR1: mark_patch_rejected on a pending patch sets state: rejected and stores the reason in rejected_reason; answers { path, changed: true } without echoing the reason or content', async () => {
    await versionPatch('p.md');
    const bodyBefore = (await service.getPatch('p.md', { full: true })).body;
    const res = await call('mark_patch_rejected', { reason: '  contradicts M10 section 3  ' });
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ path: 'p.md', changed: true });
    expect(JSON.stringify(res.raw)).not.toContain('contradicts M10');
    expect(JSON.stringify(res.raw)).not.toContain('line A');
    const header = await readHeader('p.md');
    expect(header.state).toBe('rejected');
    expect(header.rejected_reason).toBe('contradicts M10 section 3');
    expect(header.applied).toBe(false);
    const onDisk = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    expect(onDisk).toMatch(/^state: rejected$/m);
    expect(onDisk).toMatch(/^rejected_reason: contradicts M10 section 3$/m);
    // Frontmatter only: the body stays, no version row is added, the client is notified.
    expect((await service.getPatch('p.md', { full: true })).body).toBe(bodyBefore);
    expect(versionCount('p.md')).toBe(1);
    expect(broadcast).toHaveBeenCalledWith({ kind: 'patches:changed', path: 'p.md' });
    // get_patch now carries the resolved state and the reason.
    expect((await call('get_patch', {})).body.frontmatter).toMatchObject({ state: 'rejected', rejected_reason: 'contradicts M10 section 3' });
  });

  it('[ac:ac-mark-patch-rejected-z-powodem-pustym] P-MR2: mark_patch_rejected with a reason empty after trim is INVALID_ARGUMENT and writes nothing', async () => {
    const before = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    for (const reason of ['', '   ', '\n\t ']) {
      const res = await call('mark_patch_rejected', { reason });
      expect(res.isError, JSON.stringify(reason)).toBe(true);
      expect(codeOf(res), JSON.stringify(reason)).toBe('INVALID_ARGUMENT');
    }
    expect(await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).toBe(before);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('[ac:ac-mark-patch-rejected-na-patchu-w-stani-2] P-MR3: mark_patch_rejected on an applied patch is PATCH_TRANSITION_DENIED, pointing at the UI, and writes nothing', async () => {
    await connect('done.md');
    const before = await fs.readFile(path.join(cwd, 'patches', 'done.md'), 'utf-8');
    const res = await call('mark_patch_rejected', { reason: 'contradicts M10' });
    expect(res.isError).toBe(true);
    expect(codeOf(res)).toBe('PATCH_TRANSITION_DENIED');
    expect(JSON.stringify(res.raw)).toMatch(/UI/);
    expect(await fs.readFile(path.join(cwd, 'patches', 'done.md'), 'utf-8')).toBe(before);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('[ac:ac-powtorne-mark-patch-rejected-na-patch] [ac:ac-powtorne-mark-patch-rejected-na-patch-2] P-MR4: a repeat on a rejected patch returns changed: false with the existing rejected_reason and writes nothing', async () => {
    expect((await call('mark_patch_rejected', { reason: 'contradicts M10' })).body).toEqual({ path: 'p.md', changed: true });
    const settled = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    const events = broadcast.mock.calls.length;
    const again = await call('mark_patch_rejected', { reason: 'another reason' });
    expect(again.isError).toBe(false);
    expect(again.body).toEqual({ path: 'p.md', changed: false, rejected_reason: 'contradicts M10' });
    expect(JSON.stringify(again.raw)).not.toContain('another reason');
    expect(await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).toBe(settled);
    expect(broadcast.mock.calls.length).toBe(events);
    expect((await readHeader('p.md')).rejected_reason).toBe('contradicts M10');
  });

  it('[entity:patch-tools-get-patch] get_patch frontmatter carries the resolved state and no longer lists applied — pending, applied and rejected', async () => {
    const pending = (await call('get_patch', {})).body.frontmatter;
    expect(pending.state).toBe('pending');
    expect(pending).not.toHaveProperty('applied');
    expect(pending).not.toHaveProperty('rejected_reason');

    await connect('done.md');
    const applied = (await call('get_patch', {})).body.frontmatter;
    expect(applied.state).toBe('applied');
    expect(applied).not.toHaveProperty('applied');
    expect(applied).not.toHaveProperty('rejected_reason');

    await connect('p.md');
    expect((await call('mark_patch_rejected', { reason: 'contradicts M10' })).isError).toBe(false);
    const rejected = (await call('get_patch', {})).body.frontmatter;
    expect(rejected.state).toBe('rejected');
    expect(rejected.rejected_reason).toBe('contradicts M10');
    expect(rejected).not.toHaveProperty('applied');
  });

  it('[ac:ac-mark-patch-applied-na-patchu-w-stanie] P-MA1: mark_patch_applied on a rejected patch is PATCH_TRANSITION_DENIED and writes nothing', async () => {
    expect((await call('mark_patch_rejected', { reason: 'contradicts M10' })).isError).toBe(false);
    const settled = await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8');
    const res = await call('mark_patch_applied', { applied: true });
    expect(res.isError).toBe(true);
    expect(codeOf(res)).toBe('PATCH_TRANSITION_DENIED');
    expect(JSON.stringify(res.raw)).toMatch(/UI/);
    expect(await fs.readFile(path.join(cwd, 'patches', 'p.md'), 'utf-8')).toBe(settled);
    expect((await readHeader('p.md')).state).toBe('rejected');
  });

  it('[ac:ac-opis-narzedzia-mark-patch-rejected-ka] [entity:patch-tools-mark-patch-rejected] P-MR6: the tool matches its record — name, description verbatim (call it as the LAST step when the patch contradicts the specification), `reason` required, no `path`, no hints', async () => {
    const record = PATCH_TOOL_RECORDS['patch-tools-mark-patch-rejected'];
    expect(record).toBeDefined();
    const declared = buildPatchToolsServer({ threadId: 't-1', patchPath: 'p.md', patchService: service }).tools;
    expectToolMatchesToolRecord(declared.find((t) => t.name === 'mark_patch_rejected'), record!);
    const tool = (await client.listTools()).tools.find((t) => t.name === 'mark_patch_rejected')!;
    expect(tool.description).toContain('Call it as the LAST step when the patch contradicts the specification and will not be folded in');
    const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
    expect(Object.keys(schema.properties ?? {})).toEqual(['reason']);
    expect(schema.required).toEqual(['reason']);
  });

  it('[entity:patch-tools-mark-patch-applied] the mark_patch_applied description replaces the flag sentence with the pending-only, applied-is-final text', async () => {
    const tool = (await client.listTools()).tools.find((t) => t.name === 'mark_patch_applied')!;
    expect(tool.description).toContain('It works only on a pending patch; a rejected patch is refused — do not apply it. For the agent, the applied state is final: changing it back is a user action in the UI.');
    expect(tool.description).not.toContain('Reverting the flag');
  });

  it('[ac:ac-rekord-mark-patch-rejected-nie-nosi-t] [entity:mark-patch-rejected] P-MR5: mark_patch_rejected as its record declares it — project, direct, internal direct rendered by patch-tools · mark_patch_rejected, rest direct, cli/mcp n/a with the record\'s reasons, file+ui-notify, idempotent, its five codes — and NOT tagged decyzja-czlowieka', async () => {
    const op = expectPatchOperationRecord({
      nazwa: 'mark_patch_rejected',
      channels: {
        internal: { kind: 'direct' },
        cli: { kind: 'na', reason: 'jedyny realny wołający stwierdza sprzeczność patcha w wątku, nie w terminalu' },
        mcp: { kind: 'na', reason: 'odrzucenie składa wątek, który patch ocenia; kanał `mcp` nie ma wątku zakotwiczonego w patchu' },
        rest: { kind: 'direct' },
      },
      efekty: ['file', 'ui-notify'],
      idempotencja: true,
      opisTresci: 'n/a',
      kodyBledow: ['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE'],
      narzedzia: { internal: ['patch-tools-mark-patch-rejected'] },
    });
    expect(op.scope).toBe('project');
    expect(Object.keys(op.inputSchema).sort()).toEqual(['path', 'reason']);
    expect(op.tags ?? []).not.toContain('decyzja-czlowieka');
  });

  it('[ac:ac-m23-nie-wnosi-komendy-cli-mark-patch] P-CLI1: M23 adds no c4s command mark-patch-rejected — the catalog row\'s cli cell is n/a and the bin names no such command', async () => {
    registerCoreOperations();
    expect(CATALOG.require('mark_patch_rejected').channels.cli.kind).toBe('na');
    const binDir = new URL('../../bin/', import.meta.url);
    const bin = await fs.readFile(new URL('c4s.ts', binDir), 'utf-8');
    expect(bin).not.toMatch(/mark-patch-rejected/);
    const commands = await fs.readdir(new URL('c4s/commands/', binDir));
    expect(commands.filter((f) => f.startsWith('mark-patch-rejected'))).toEqual([]);
  });
});
