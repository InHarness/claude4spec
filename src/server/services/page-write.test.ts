import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { PagesService } from './pages.js';
import { SectionsService } from './sections.js';
import { SectionIndexerService } from './section-indexer.js';
import {
  createPage,
  deletePage,
  movePage,
  updatePage,
  updateSections,
  type AnchorDuplicateError,
  type PageWriteTarget,
} from './page-write.js';
import { DomainError } from './tags.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import express from 'express';
import request from 'supertest';
import { pagesRouter } from '../routes/pages.js';

/**
 * 0.2.15 — `expectedHash` is REQUIRED, including on the create-through-update
 * path. A page that does not exist has nothing to be stale against, so the
 * guard accepts any value there; this constant makes those call sites read as
 * "deliberately arbitrary" rather than as a hash someone computed.
 */
const NO_PRIOR_STATE = 'a'.repeat(64);
import type { SelfWriteMarker, WriteActor } from '../fs/sources.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { FileWatchRuntime, type WatchScope, type WatchSubscriber } from '../fs/watcher.js';
import { RecordStore } from '../fs/record-store.js';
import { PROJECTION_IDS, ProjectionStatusRegistry } from './projection-status.js';
import { PagesLinkIndexerService } from './pages-link-indexer.js';
import { markdownAdapter, type MarkdownRecord } from '../fs/record-adapters.js';

/** One scope for the whole rig — the primitive keys its re-entrancy check on it. */
const RIG_SCOPE: WatchScope = 'context:page-write-rig';

/**
 * 0.2.77 — every rig in this file now mounts a REAL M42 primitive.
 *
 * They used to run without one, exercising the `markOrigin` → write → `flush`
 * fallback this release deleted: spec content has exactly one writer, so a rig
 * with no record store would be testing a path production no longer has.
 * `fsEvents: false` — nothing in this file is about the fs provider.
 */
const rigRuntimes: FileWatchRuntime[] = [];

/** The runtime backing a rig's `PagesService` — for probing the chain it drives. */
const runtimeByPages = new WeakMap<PagesService, FileWatchRuntime>();
function runtimeFor(pages: PagesService): FileWatchRuntime {
  const r = runtimeByPages.get(pages);
  if (!r) throw new Error('this PagesService was not built by rigPages()');
  return r;
}

async function rigPages(dir: string, rootId = 'pages'): Promise<PagesService> {
  const pages = new PagesService(dir, rootId, rootId);
  await pages.ensureRoot();
  const runtime = new FileWatchRuntime({ fsEvents: false });
  rigRuntimes.push(runtime);
  const source = `pages:${rootId}`;
  runtime.mountSource({ source, dir: pages.root, scope: RIG_SCOPE });
  pages.records = new RecordStore<MarkdownRecord>({
    registrar: runtime.scoped(RIG_SCOPE),
    source,
    dir: pages.root,
    adapter: markdownAdapter,
  });
  runtimeByPages.set(pages, runtime);
  return pages;
}

afterEach(async () => {
  for (const r of rigRuntimes.splice(0)) await r.close();
});
import { createDiscoveryCore, findReferencesAll } from '../discovery/index.js';
import type { DiscoveryCore } from '../discovery/types.js';
import { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';

/**
 * 0.2.13 item 28 — the page write path as ONE primitive, shared by REST and by
 * `page-tools`.
 *
 * What is asserted here is mostly not "the bytes changed" — `PagesService`
 * already did that before this file existed. It is the part that used to live
 * inside three Express handlers and would have been silently absent from the
 * second channel: the write token, the actor, and the conflict guard.
 */

const host = {
  listEntities: () => [],
  listAvailable: () => [],
  getEntity: () => null,
  getAvailable: () => null,
  isActive: () => false,
  entityExists: () => false,
  getEntityService: () => null,
} as unknown as ProjectPluginHost;

/** Records what the write token was told, which is the half a built-in Write skips. */
function recordingWriter(): SelfWriteMarker & { calls: Array<{ op: string; relPath: string; actor?: WriteActor }> } {
  const calls: Array<{ op: string; relPath: string; actor?: WriteActor }> = [];
  return {
    calls,
    markOrigin: (relPath, actor) => calls.push({ op: 'markOrigin', relPath, actor }),
    flush: async (relPath, event) => {
      calls.push({ op: `flush:${event ?? 'change'}`, relPath });
    },
    suppress: (relPath) => calls.push({ op: 'suppress', relPath }),
  };
}

describe('the page write primitive', () => {
  let cwd: string;
  let pages: PagesService;
  let target: PageWriteTarget & { writer: ReturnType<typeof recordingWriter> };

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-page-write-'));
    pages = await rigPages(cwd);
    target = { pages, writer: recordingWriter() };
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('labels the write with the ACTOR the channel supplies, then drives its reactions', async () => {
    /**
     * `WriteActor` has been `'user' | 'agent'` since M40 and only `'user'` was
     * ever passed, because REST was the only writer. This is the assertion that
     * makes the second value real.
     *
     * 0.2.77 — asserted through the PRIMITIVE rather than through a
     * `markOrigin` call. The label used to travel as a hint parked beside the
     * path for a later event to pick up; it now travels as an ARGUMENT of the
     * in-band chain, which is why the subscriber can read it synchronously and
     * why the write is read-after-write consistent without a separate `flush`.
     */
    const seen: Array<{ relPath: string; actor: string | undefined }> = [];
    runtimeFor(pages).scoped(RIG_SCOPE).subscribe(
      'pages:pages',
      {
        onChange: (_scope, _source, relPath) => {
          seen.push({ relPath, actor: runtimeFor(pages).peekActor(RIG_SCOPE, 'pages:pages', relPath) });
        },
      },
      { id: 'actor-probe', phase: 'capture' },
    );
    await createPage(target, { path: 'a.md', content: '# A' }, 'agent');
    expect(seen).toEqual([{ relPath: 'a.md', actor: 'agent' }]);
  });

  it('answers with the hash of what LANDED, not of what was sent', async () => {
    // `write` serializes frontmatter through gray-matter, so the bytes on disk
    // are not the bytes handed in. A caller hashing its own input would fail its
    // very next `expectedHash`, which is the sort of bug that only shows up
    // under concurrency.
    const written = await updatePage(
      target,
      { path: 'fm.md', body: '# Hi', frontmatter: { order: 2 }, expectedHash: NO_PRIOR_STATE },
      'user',
    );
    const onDisk = await fs.readFile(path.join(pages.root, 'fm.md'), 'utf-8');
    expect(onDisk).toContain('order: 2');
    const { createHash } = await import('node:crypto');
    expect(written.hash).toBe(createHash('sha256').update(onDisk, 'utf-8').digest('hex'));
    // …and that hash is accepted as `expectedHash` on the next write.
    await expect(
      updatePage(target, { path: 'fm.md', body: '# Hi again', expectedHash: written.hash }, 'user'),
    ).resolves.toBeTruthy();
  });

  /**
   * The trap this pins: "content is optional" reads as "omit it and get an empty
   * page", and it does not. The route generates a template, so the page a caller
   * gets back is not zero bytes and its hash is the template's hash — a caller
   * that assumed `''` fails its own next `expectedHash`.
   *
   * Only the frontmatter `title` is contractual. Nothing asserts a body, an H1 or
   * a placeholder section, because the specification deliberately does not say.
   */
  it('create_page with no content generates the default template, not an empty page', async () => {
    await createPage(target, { path: 'templated.md', title: 'A Real Title' }, 'user');
    const onDisk = await fs.readFile(path.join(pages.root, 'templated.md'), 'utf-8');
    expect(onDisk).not.toBe('');
    expect(onDisk).toContain('title: A Real Title');
  });

  it('create_page falls back to the basename when no title is given', async () => {
    await createPage(target, { path: 'nested/m16-onboarding.md' }, 'agent');
    const onDisk = await fs.readFile(path.join(pages.root, 'nested/m16-onboarding.md'), 'utf-8');
    expect(onDisk).toContain('title: m16-onboarding');
  });

  it('create_page WITH content writes exactly that content — no template merged in', async () => {
    // The escape hatch the template documents: to get an empty page, pass one.
    await createPage(target, { path: 'verbatim.md', content: '' }, 'user');
    const onDisk = await fs.readFile(path.join(pages.root, 'verbatim.md'), 'utf-8');
    expect(onDisk).toBe('');
  });

  it('create_page answers with the page identity, its version, anchors and the file as it SETTLED (2.1.26)', async () => {
    const res = await createPage(target, { path: 'made.md', content: '# A\n\nlots of text\n' }, 'agent');
    expect(Object.keys(res).sort()).toEqual(['anchors', 'content', 'hash', 'path', 'rootId', 'version']);
    expect(res.rootId).toBe('pages');
    expect(res.path).toBe('made.md');
    // `content` is the bytes on disk, not an echo of the request: `hash` is its sha256.
    const onDisk = await fs.readFile(path.join(pages.root, 'made.md'), 'utf-8');
    const { createHash } = await import('node:crypto');
    expect(res.content).toBe(onDisk);
    expect(res.hash).toBe(createHash('sha256').update(onDisk, 'utf-8').digest('hex'));
  });

  it('update_page answers with the delta only — never the page, not even the settled one', async () => {
    const res = await updatePage(
      target,
      { path: 'u.md', body: '# A\n\nSECRET CONTENT\n', frontmatter: { order: 1 }, expectedHash: NO_PRIOR_STATE },
      'user',
    );
    expect(Object.keys(res).sort()).toEqual(['changedAnchors', 'hash', 'version']);
    // `path` is gone too: the caller named it in the request a moment ago.
    expect(res).not.toHaveProperty('path');
    expect(res).not.toHaveProperty('frontmatter');
    // No `content` either: a caller that needs the settled bytes re-reads the page.
    expect(res).not.toHaveProperty('content');
    const onDisk = await fs.readFile(path.join(pages.root, 'u.md'), 'utf-8');
    expect(onDisk).toContain('SECRET CONTENT');
  });

  it('a duplicated hand-authored anchor is counted once, the way the index counts it', async () => {
    /**
     * Anchors written by hand are unpoliced, so the same value can appear twice.
     * `buildSections` settles it as "first occurrence owns it"; if this side
     * disagreed, the reported delta would name a section the index does not own
     * and the splice never touches — `liveRangeOf` takes the first match.
     */
    const dup = [
      '<!-- anchor: dupe1234 -->',
      '# One',
      'first',
      '',
      '<!-- anchor: dupe1234 -->',
      '# Two',
      'second',
      '',
    ].join('\n');
    const res = await createPage(target, { path: 'dup-anchor.md', content: dup }, 'user');
    expect(res.anchors).toEqual(['dupe1234']);
  });

  it('reports version 0 rather than failing when there is no capture to read', async () => {
    // The hand-rolled rigs have no db, and in production a capture failure is
    // warned and swallowed. A write must not fail because its bookkeeping did.
    const res = await updatePage(target, { path: 'v.md', body: 'x', expectedHash: NO_PRIOR_STATE }, 'user');
    expect(res.version).toBe(0);
  });

  it('refuses PAGE_CONFLICT when the file moved under the caller, and hands back the current hash', async () => {
    const first = await updatePage(target, { path: 'c.md', body: 'one', expectedHash: NO_PRIOR_STATE }, 'user');
    await fs.writeFile(path.join(pages.root, 'c.md'), 'someone else', 'utf-8');
    const err = await updatePage(target, { path: 'c.md', body: 'two', expectedHash: first.hash }, 'user').catch(
      (e) => e,
    );
    expect(err.code).toBe('PAGE_CONFLICT');
    // The remedy travels with the refusal: re-read, re-apply, pass this back.
    expect(err.currentHash).toHaveLength(64);
    /**
     * 0.2.78 — and the CONTENT travels with it too.
     *
     * The hash alone says the caller's copy is stale; it cannot say how, so the
     * only move left was a second round trip for bytes the server was holding
     * while it refused. The envelope has forwarded `currentContent` since briefs
     * needed it — this is the page path finally filling it in.
     */
    expect(err.currentContent).toBe('someone else');
    expect(await fs.readFile(path.join(pages.root, 'c.md'), 'utf-8')).toBe('someone else');
  });

  it('[ac:ac-crud-stron-dziala-przez-ui-i-wbudowane-n] the hash get_page returns is the one update_page accepts', async () => {
    /**
     * The guard is only real if the read side can produce its input, and it
     * could not: `GetPageResult` was `{rootId, path, content}` with no hash, so
     * an agent — the caller item 28 funnels ALL page writes through — had no way
     * to obtain one and every agent write was last-write-wins over whatever a
     * human had just saved in the editor.
     *
     * Asserted end-to-end through the real core rather than by comparing two
     * digest calls, because the failure would be a hash of the WRONG bytes
     * (the body without frontmatter, or a truncated window) — which a
     * same-function comparison cannot see.
     */
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-hash-rt-'));
    const db = createTestDb();
    try {
      const pagesSvc = await rigPages(dir);
      await pagesSvc.ensureRoot();
      const t = { pages: pagesSvc, writer: null };
      await updatePage(t, { path: 'h.md', body: '# Hello', frontmatter: { order: 1 }, expectedHash: NO_PRIOR_STATE }, 'user');

      const core = createDiscoveryCore({
        reader: new RawEntityReader(db, host),
        db,
        host,
        serialization: new SerializationEngine(host),
        roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        projectDir: dir,
        packageVersion: 'test',
      });
      const read = await core.getPage({ rootId: 'pages', path: 'h.md' });
      expect(read.hash).toHaveLength(64);

      // Accepted — so the round-trip an agent must perform actually closes.
      await expect(
        updatePage(t, { path: 'h.md', body: '# Hello again', expectedHash: read.hash }, 'agent'),
      ).resolves.toBeTruthy();
      // …and the SAME hash is now stale, which is the other half of the contract.
      const err = await updatePage(t, { path: 'h.md', body: 'x', expectedHash: read.hash }, 'agent').catch(
        (e) => e,
      );
      expect(err.code).toBe('PAGE_CONFLICT');
    } finally {
      db.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('an ABSENT page is not a conflict — update_page doubles as create', async () => {
    // The editor saves a brand-new page through this path with a hash it got
    // from nowhere; there is no earlier state for it to be stale against.
    // The write is ACCEPTED — asserted on the hash rather than on a path, which
    // the answer no longer carries: a write reports what changed, not the page.
    const written = await updatePage(
      target,
      { path: 'new.md', body: 'x', expectedHash: 'a'.repeat(64) },
      'user',
    );
    expect(written.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await pages.exists('new.md')).toBe(true);
  });

  it('create_page refuses an existing page instead of overwriting it', async () => {
    await createPage(target, { path: 'dup.md', content: 'original' }, 'user');
    const err = await createPage(target, { path: 'dup.md', content: 'clobber' }, 'user').catch((e) => e);
    expect(err.code).toBe('PAGE_EXISTS');
    expect(err.hint).toContain('update_page');
    expect(await fs.readFile(path.join(pages.root, 'dup.md'), 'utf-8')).toBe('original');
  });

  it('a delete flushes an `unlink`, and does NOT suppress', async () => {
    /**
     * A suppress token issued on a delete has no event of its own to be consumed
     * by if the file is re-created immediately — it would swallow the re-create
     * and leave no version row at all. The tombstone is authored by `capture`
     * off the flush instead.
     */
    await createPage(target, { path: 'gone.md', content: 'x' }, 'user');
    const events: string[] = [];
    runtimeFor(pages).scoped(RIG_SCOPE).subscribe(
      'pages:pages',
      {
        onChange: (_s, _src, relPath) => void events.push(`change:${relPath}`),
        onUnlink: (_s, _src, relPath) => void events.push(`unlink:${relPath}`),
      },
      { id: 'unlink-probe', phase: 'capture' },
    );
    expect(await deletePage(target, { path: 'gone.md' }, 'agent')).toEqual({ ok: true, deleted: true });
    // The chain ran for an `unlink`, in-band — which is what lets `capture`
    // author the tombstone before this call returns.
    expect(events).toEqual(['unlink:gone.md']);
    expect(await pages.exists('gone.md')).toBe(false);
  });

  it('deleting an ALREADY-DELETED page succeeds — the catalog calls this operation idempotent', async () => {
    /**
     * Without the existence check this reached `fs.unlink`, threw a raw ENOENT
     * and came back 500 INTERNAL — a server-fault status for the one case where
     * retrying can never help, and the case a client hits precisely BY
     * retrying after a timeout. `idempotent: true` in the catalog row has to be
     * a fact about the code, not a hope.
     */
    await createPage(target, { path: 'twice.md', content: 'x' }, 'user');
    await deletePage(target, { path: 'twice.md' }, 'user');
    target.writer.calls.length = 0;

    expect(await deletePage(target, { path: 'twice.md' }, 'user')).toEqual({ ok: true, deleted: false });
    // …and it does not label a write that never happened: a `markOrigin` with no
    // write behind it leaves the watcher expecting an event that never arrives.
    expect(target.writer.calls).toEqual([]);
  });

  it('0.2.106 — `expectedHash` is optional on delete, and honoured when passed', async () => {
    await createPage(target, { path: 'guarded.md', content: 'v1' }, 'user');

    // A stale hash refuses with the write's own conflict, and the page stays.
    await expect(
      deletePage(target, { path: 'guarded.md', expectedHash: 'not-the-hash' }, 'user'),
    ).rejects.toMatchObject({ code: 'PAGE_CONFLICT' });
    expect(await pages.exists('guarded.md')).toBe(true);

    // The current hash — or none at all — deletes.
    const current = await pages.read('guarded.md');
    expect(await deletePage(target, { path: 'guarded.md', expectedHash: current.hash }, 'user')).toEqual({
      ok: true,
      deleted: true,
    });
    await createPage(target, { path: 'unguarded.md', content: 'v1' }, 'user');
    expect(await deletePage(target, { path: 'unguarded.md' }, 'user')).toEqual({ ok: true, deleted: true });
  });
});

describe('update_sections over a real section index', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let sections: SectionsService;
  let indexer: SectionIndexerService | undefined;
  let injection: WatchSubscriber | undefined;
  let target: PageWriteTarget;
  let core: DiscoveryCore;

  beforeEach(async () => {
    indexer = undefined;
    // Reset with the indexer, not just alongside it: the subscriber closes over
    // the PagesService of the temp dir that made it, so a leftover one writes
    // its anchors into the PREVIOUS test's (already deleted) directory and this
    // test's file silently never gets any.
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-section-write-'));
    db = createTestDb();
    pages = await rigPages(cwd);
    sections = new SectionsService(db);
    projectionStatus = new ProjectionStatusRegistry();
    target = { pages, writer: null };
    core = createDiscoveryCore({
      reader: new RawEntityReader(db, host),
      db,
      host,
      serialization: new SerializationEngine(host),
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      projectDir: cwd,
      packageVersion: 'test',
    });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  /** 0.2.77 — the rig's projection registry, so the write gate can be exercised. */
  let projectionStatus: ProjectionStatusRegistry;
  const deps = () => ({
    sections,
    resolveRoot: (id: string) => (id === 'pages' ? target : undefined),
    projectionStatus,
  });

  /**
   * 0.2.15 — `update_sections` takes a batch and a mandatory page hash. Most of
   * the cases below are about the SPLICE, not about the guard or the batching,
   * so this reads the current hash for them; the cases that are about the guard
   * pass their own value explicitly.
   */
  async function hashOfPage(relPath = 'doc.md'): Promise<string> {
    const { createHash } = await import('node:crypto');
    const raw = await fs.readFile(path.join(pages.root, relPath), 'utf-8');
    return createHash('sha256').update(raw, 'utf-8').digest('hex');
  }

  /** One `replace` edit, the shape the singular `update_section` used to take. */
  async function replaceOne(
    anchor: string,
    content: string,
    relPath = 'doc.md',
  ): Promise<Awaited<ReturnType<typeof updateSections>>> {
    return updateSections(
      deps(),
      { expectedHash: await hashOfPage(relPath), edits: [{ anchor, action: 'replace', content }] },
      'agent',
    );
  }

  async function index(relPath: string, content: string): Promise<void> {
    await pages.write(relPath, { body: content });
    indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    await indexer.indexPage('pages', relPath);
    await injection!.onChange('context:test', 'pages:pages', relPath, 'external');
    // Re-index so the row's line numbers describe the file WITH its injected
    // anchor comments — which is the state every later call sees.
    await indexer.indexPage('pages', relPath);
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no indexed section titled ${heading}`);
    return row.anchor;
  }

  const page = ['# Top', '', '## Alpha', '', 'ALPHA BODY', '', '## Beta', '', 'BETA BODY', ''].join('\n');

  it('replaces one section body and leaves its siblings byte-identical', async () => {
    await index('doc.md', page);
    await replaceOne(anchorOf('Alpha'), 'REWRITTEN\n');
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('REWRITTEN');
    expect(body).not.toContain('ALPHA BODY');
    expect(body).toContain('BETA BODY');
  });

  it('an edit on an ancestor next to a delete of a descendant is not a duplicate anchor', async () => {
    await index('doc.md', page);
    const beta = anchorOf('Beta');
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Top'), action: 'edit', textEdits: [{ find: 'ALPHA BODY', replaceWith: 'ALPHA2' }] },
          { anchor: beta, action: 'delete' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('ALPHA2');
    expect(body).not.toContain('BETA BODY');
    expect(res.results.map((r) => r.droppedAnchors)).toEqual([[], [beta]]);
  });

  it('anchors swallowed by a fence a replace leaves open are reported on that replace row', async () => {
    await index('doc.md', page);
    const [alpha, beta] = [anchorOf('Alpha'), anchorOf('Beta')];
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: beta, action: 'rename', heading: 'Beta renamed' },
          { anchor: anchorOf('Top'), action: 'replace', content: '```\nopen' },
        ],
      },
      'agent',
    );
    expect(res.results.map((r) => r.droppedAnchors)).toEqual([[], [alpha, beta]]);
  });

  it('answers with what changed, and never with the section or the page', async () => {
    /**
     * The whole point of the echo-free rule, at its sharpest: an agent that
     * rewrote one paragraph used to get the entire page back — text it had in
     * context a moment earlier, returned at its own expense.
     */
    await index('doc.md', page);
    const anchor = anchorOf('Alpha');
    const res = await replaceOne(anchor, 'REWRITTEN\n');

    expect(Object.keys(res).sort()).toEqual(['hash', 'path', 'results', 'version']);
    expect(res).not.toHaveProperty('body');
    expect(res).not.toHaveProperty('frontmatter');
    // `path` IS here, and is the one addressing fact the caller did not state:
    // it named anchors, not a page. `rootId` is not — an anchor carries its own.
    expect(res.path).toBe('doc.md');
    expect(res).not.toHaveProperty('rootId');
    expect(Object.keys(res.results[0]!).sort()).toEqual([
      'action',
      'addedAnchors',
      'affectedAnchors',
      'anchor',
      'droppedAnchors',
    ]);
    expect(JSON.stringify(res)).not.toContain('REWRITTEN');
    expect(JSON.stringify(res)).not.toContain('BETA BODY');
  });

  it('reports the siblings an edit disturbed, without repeating the edited anchor', async () => {
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    // Editing Alpha's body leaves Beta's own text untouched, so nothing else
    // moved: an anchor list is a delta, not "every anchor on the page".
    const quiet = await replaceOne(alpha, 'REWRITTEN\n');
    expect(quiet.results[0]!.affectedAnchors).toEqual([]);
    expect(quiet.results[0]!.anchor).toBe(alpha);
    expect(quiet.results[0]!.action).toBe('replace');

    // 2.1.7 — a replace writes the OWN body, so a nested section survives it
    // untouched and is not reported as moved.
    // Distinct heading text: `anchorOf` looks a section up by heading across the
    // whole index, so reusing "Alpha" here would address the OTHER page's.
    await index('nested.md', ['# Root', '', '## Outer', '', 'A', '', '### Inner', '', 'I', ''].join('\n'));
    const outer = anchorOf('Outer');
    const inner = anchorOf('Inner');
    const shrunk = await replaceOne(outer, 'JUST A\n', 'nested.md');
    expect(shrunk.results[0]!.affectedAnchors).not.toContain(inner);
    expect(shrunk.results[0]!.affectedAnchors).not.toContain(outer);
    expect(shrunk.results[0]!.droppedAnchors).toEqual([]);
  });

  it('keeps the heading AND the anchor comment, so the same section is addressable twice', async () => {
    /**
     * The heading is the section's identity — `headingSlug`, `headingPath` and
     * anchor-rename propagation all hang off it — and the anchor comment is what
     * `<section_ref/>` points at. If either were inside the replaced range, a
     * single edit would silently re-key the section and orphan every reference
     * to it. So the second call below is the real assertion: it can only work if
     * the first one preserved both.
     */
    await index('doc.md', page);
    const anchor = anchorOf('Alpha');
    await replaceOne(anchor, 'ONE');
    const afterFirst = (await pages.read('doc.md')).body;
    expect(afterFirst).toContain('## Alpha');
    expect(afterFirst).toContain(`<!-- anchor: ${anchor} -->`);

    await replaceOne(anchor, 'TWO');
    const afterSecond = (await pages.read('doc.md')).body;
    expect(afterSecond).toContain('TWO');
    expect(afterSecond).not.toContain('ONE');
    expect(afterSecond).toContain('## Alpha');
  });

  it('round-trips the section body verbatim — writing back what was read is a no-op', async () => {
    /**
     * The strongest form of "these two operations agree about what a section
     * is": take the body the READ side produced and hand it straight back to
     * the write side. The page must come out byte-identical.
     *
     * It only holds because both use `sectionLines.slice(1)` — heading
     * excluded, surrounding blank lines included. Any off-by-one in the splice
     * range shows up here as a duplicated or swallowed line, which is exactly
     * how the first draft of this splice was caught.
     */
    await index('doc.md', page);
    const anchor = anchorOf('Alpha');
    const read = (await core.getSections({ anchors: [anchor] })).results[0] as { body?: string };
    expect(read.body).toContain('ALPHA BODY');
    // The read side excludes the heading — the property the write side mirrors.
    expect(read.body).not.toContain('## Alpha');

    const before = (await pages.read('doc.md')).body;
    await replaceOne(anchor, read.body!);
    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('an unknown anchor is SECTION_NOT_FOUND, with the call that would have worked', async () => {
    await index('doc.md', page);
    const err = await replaceOne('deadbeef', 'x').catch((e) => e);
    expect(err.code).toBe('SECTION_NOT_FOUND');
    expect(err.hint).toContain('get_page_outline');
  });

  it('honours expectedHash against the PAGE, because a section has no version of its own', async () => {
    await index('doc.md', page);
    const err = await updateSections(
      deps(),
      { expectedHash: 'b'.repeat(64), edits: [{ anchor: anchorOf('Alpha'), action: 'replace', content: 'x' }] },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('PAGE_CONFLICT');
    expect((await pages.read('doc.md')).body).toContain('ALPHA BODY');
  });

  it('conflicts between DISJOINT anchors of one page — there is no fast path', async () => {
    /**
     * 0.2.46. A page's sections are a third kind of collection: the keys
     * (`anchor`) are immutable, the coordinates are derived, and — unlike a
     * keyed collection — writes to disjoint keys do NOT proceed in parallel.
     * They cannot: `update_sections` is a read-modify-write of the WHOLE page
     * with the same primitive as `update_page`, and `expectedHash` is per file.
     *
     * So this is not a limitation to optimize away later. Anyone tempted to add
     * a "disjoint keys, so write straight through" path has to delete this test
     * first, which is the point of writing it down.
     */
    await index('doc.md', page);
    const shared = await hashOfPage();

    // Both callers read the page at the same moment and address DIFFERENT
    // sections. The first write invalidates the hash for the second.
    const first = await updateSections(
      deps(),
      { expectedHash: shared, edits: [{ anchor: anchorOf('Alpha'), action: 'replace', content: 'ALPHA REWRITTEN' }] },
      'agent',
    );
    expect(first).toBeTruthy();

    const err = await updateSections(
      deps(),
      { expectedHash: shared, edits: [{ anchor: anchorOf('Beta'), action: 'replace', content: 'BETA REWRITTEN' }] },
      'agent',
    ).catch((e) => e);

    expect(err.code).toBe('PAGE_CONFLICT');
    // The loser changed nothing — its edit is not partially applied.
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('ALPHA REWRITTEN');
    expect(body).not.toContain('BETA REWRITTEN');
  });

  it('edits the right section when the INDEX is behind the file', async () => {
    /**
     * The corruption case, and the reason the range is recomputed from the bytes
     * rather than trusted from the row.
     *
     * `section_index` is watcher-maintained, so it always trails the file by
     * however long a reaction takes; a `git checkout`, a hand edit or an
     * in-flight editor save moves every boundary below it. Two lines are
     * prepended here WITHOUT re-indexing, which shifts both sections down by two
     * while leaving the stale range comfortably in bounds — so a bounds check
     * passes and the splice lands two lines high, eating the tail of what
     * precedes it and the heading of what follows.
     *
     * `expectedHash` would catch this too — it is mandatory as of 0.2.15 — but
     * the guard and the recomputation answer different questions: the guard
     * refuses a stale CALLER, this handles a stale INDEX under a caller whose
     * hash is perfectly current. The hash passed below is deliberately the live
     * one, so the guard cannot be what saves the splice.
     */
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    const before = db.prepare('SELECT line_start, line_end FROM section_index WHERE anchor = ?').get(alpha) as {
      line_start: number;
      line_end: number;
    };

    const shifted = ['PREAMBLE', '', (await pages.read('doc.md')).body].join('\n');
    await pages.write('doc.md', { body: shifted });
    // The row still describes the pre-shift file — that is the whole premise.
    const after = db.prepare('SELECT line_start, line_end FROM section_index WHERE anchor = ?').get(alpha) as {
      line_start: number;
      line_end: number;
    };
    expect(after).toEqual(before);

    await replaceOne(alpha, 'REWRITTEN');

    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('REWRITTEN');
    expect(body).not.toContain('ALPHA BODY');
    // Everything the stale range would have swallowed is still there.
    expect(body).toContain('PREAMBLE');
    expect(body).toContain('# Top');
    expect(body).toContain('## Alpha');
    expect(body).toContain('## Beta');
    expect(body).toContain('BETA BODY');
  });

  it('refuses INDEX_STALE when the anchor is gone from the file entirely', async () => {
    // The other direction of staleness: the row survives, its anchor does not.
    // Nothing in the file identifies the section any more, so there is no
    // defensible place to splice.
    //
    // 0.2.78 — INDEX_STALE, not PAGE_CONFLICT. Both are 409 and the retry advice
    // is "refresh and retry" either way, but they disagree about WHAT is stale:
    // here the caller's hash is fine and the INDEX is behind, so re-reading the
    // page — the whole of the PAGE_CONFLICT recovery — changes nothing and the
    // caller loops. The code is the only thing that separates them.
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    await pages.write('doc.md', { body: '# Top\n\nrewritten by hand, anchors dropped\n' });
    const err = await replaceOne(alpha, 'x').catch((e) => e);
    expect(err.code).toBe('INDEX_STALE');
    expect((await pages.read('doc.md')).body).toContain('rewritten by hand');
  });

  it('a section indexed on a DELETED page is SECTION_NOT_FOUND, not a 500', async () => {
    /**
     * `assertUnchanged` reads an unreadable file as "no conflict" — correct for
     * `update_page`, which doubles as create — and this operation then read the
     * page unconditionally. A caller that passed `expectedHash`, i.e. did
     * everything right, sailed past the guard into a raw ENOENT, which is not a
     * `DomainError` and so rendered as 500 INTERNAL: the server reporting its own
     * fault for a request that can never succeed, to a client whose 5xx branch
     * says retry.
     */
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    const hash = await (async () => {
      const { createHash } = await import('node:crypto');
      return createHash('sha256')
        .update(await fs.readFile(path.join(cwd, 'pages', 'doc.md'), 'utf-8'), 'utf-8')
        .digest('hex');
    })();
    await fs.rm(path.join(cwd, 'pages', 'doc.md'));

    // Both a stale hash and the live one: the refusal is about the FILE being
    // gone, so the guard's verdict must not change it either way.
    for (const expectedHash of ['b'.repeat(64), hash]) {
      const err = await updateSections(
        deps(),
        { expectedHash, edits: [{ anchor: alpha, action: 'replace', content: 'x' }] },
        'agent',
      ).catch((e) => e);
      expect(err.code).toBe('SECTION_NOT_FOUND');
      expect(err.hint).toContain('get_page_outline');
    }
  });
});

/**
 * 0.2.15 — the properties that only exist because the operation became plural.
 */
/**
 * 0.2.77 — the WRITE half of the fail-closed rule.
 *
 * `update_sections` addresses lines by anchor, and the anchor→line mapping comes
 * from exactly the projection that gets marked. Applying an edit against
 * coordinates known not to match the file does not produce a stale view — it
 * overwrites the wrong lines.
 */
describe('update_sections under a stale section index', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let sections: SectionsService;
  let indexer: SectionIndexerService | undefined;
  let injection: WatchSubscriber | undefined;
  let target: PageWriteTarget;
  let projectionStatus: ProjectionStatusRegistry;

  beforeEach(async () => {
    indexer = undefined;
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-stale-write-'));
    db = createTestDb();
    pages = await rigPages(cwd);
    sections = new SectionsService(db);
    projectionStatus = new ProjectionStatusRegistry();
    target = { pages, writer: null };
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const deps = () => ({
    sections,
    resolveRoot: (id: string) => (id === 'pages' ? target : undefined),
    projectionStatus,
  });

  async function index(relPath: string, content: string): Promise<void> {
    await pages.write(relPath, { body: content });
    indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    await indexer.indexPage('pages', relPath);
    await injection!.onChange('context:test', 'pages:pages', relPath, 'external');
    await indexer.indexPage('pages', relPath);
  }

  async function hashOfPage(relPath: string): Promise<string> {
    const { createHash } = await import('node:crypto');
    const raw = await fs.readFile(path.join(pages.root, relPath), 'utf-8');
    return createHash('sha256').update(raw, 'utf-8').digest('hex');
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no anchor for '${heading}'`);
    return row.anchor;
  }

  it('[ac:ac-paczka-update-sections-adresujaca-str] refuses the WHOLE batch with INDEX_STALE, and no edit reaches the file', async () => {
    await index('doc.md', '# Doc\n\n## One\n\nfirst\n\n## Two\n\nsecond\n');
    const before = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');
    const hash = await hashOfPage('doc.md');
    projectionStatus.markStale(PROJECTION_IDS.sections, 'pages:doc.md');

    const err = await updateSections(
      deps(),
      {
        expectedHash: hash,
        edits: [
          { anchor: anchorOf('One'), action: 'replace', content: 'rewritten\n' },
          { anchor: anchorOf('Two'), action: 'replace', content: 'rewritten\n' },
        ],
      },
      'agent',
    ).catch((e) => e as { code?: string });

    expect(err.code).toBe('INDEX_STALE');
    /**
     * "In its entirety" is the load-bearing word, and this is the assertion for
     * it: the batch is transactional because every edit rewrites the same file,
     * so a refusal that had already applied the first edit would be the exact
     * corruption the code exists to prevent. Byte-for-byte equality is the only
     * check that says so.
     */
    expect(await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8')).toBe(before);
  });

  it('answers a GLOBAL marking with INDEX_STALE, not with SECTION_NOT_FOUND from the emptied index', async () => {
    await index('doc.md', '# Doc\n\n## One\n\nfirst\n');
    const anchor = anchorOf('One');
    // What a failed boot rebuild leaves behind: the marking is global and the
    // index is empty or half-built, so the anchor lookup MISSES rather than
    // failing loudly.
    db.prepare('DELETE FROM section_index').run();
    projectionStatus.markStale(PROJECTION_IDS.sections);

    const err = await updateSections(
      deps(),
      { edits: [{ anchor, action: 'replace', content: 'rewritten\n' }] },
      'agent',
    ).catch((e) => e as { code?: string });

    // Without the global check ahead of the lookup this is `SECTION_NOT_FOUND`,
    // whose hint sends the caller to `get_page_outline` — which then refuses
    // with `INDEX_STALE` anyway. Two errors to learn one fact, and the first of
    // them says the section does not exist, which is false.
    expect(err.code).toBe('INDEX_STALE');
  });

  it('[ac:ac-oznaczenie-nieswiezosci-indeksu-sekcj] leaves section writes to OTHER pages of the same root working', async () => {
    await index('marked.md', '# Marked\n\n## A\n\naaa\n');
    await index('other.md', '# Other\n\n## B\n\nbbb\n');
    projectionStatus.markStale(PROJECTION_IDS.sections, 'pages:marked.md');

    await expect(
      updateSections(
        deps(),
        { expectedHash: await hashOfPage('marked.md'), edits: [{ anchor: anchorOf('A'), action: 'replace', content: 'nope\n' }] },
        'agent',
      ),
    ).rejects.toMatchObject({ code: 'INDEX_STALE' });

    // The marking is an ARTIFACT-level fact. One page that failed to recompute
    // must not take every other page of the root down with it.
    const ok = await updateSections(
      deps(),
      { expectedHash: await hashOfPage('other.md'), edits: [{ anchor: anchorOf('B'), action: 'replace', content: 'rewritten\n' }] },
      'agent',
    );
    expect(ok.results).toHaveLength(1);
    expect(await fs.readFile(path.join(pages.root, 'other.md'), 'utf-8')).toContain('rewritten');
  });

  it('[ac:ac-odczyt-nastepujacy-po-zapisie-wykonan] a read after an app write sees that write — there is no window', async () => {
    await index('ryw.md', '# RYW\n\n## Sec\n\nbefore\n');
    const anchor = anchorOf('Sec');
    // Subscribe the indexer the way a real project does — as the `projection`
    // phase of the chain — so the write itself brings the index up to date.
    runtimeFor(pages)
      .scoped(RIG_SCOPE)
      .subscribe('pages:pages', indexer!, { id: 'm06-section-indexer', phase: 'projection' });

    await updateSections(
      deps(),
      { expectedHash: await hashOfPage('ryw.md'), edits: [{ anchor, action: 'replace', content: 'after\n' }] },
      'agent',
    );

    /**
     * No `flush`, no timer, no await on a debounce, and — the point — no manual
     * re-index either. The section indexer is subscribed as this rig's
     * `projection` phase, the write ran its chain SYNCHRONOUSLY, and the call
     * only answered once the chain had settled. So by the time `updateSections`
     * returned, the index already described the new bytes. That is exactly the
     * window the criterion says does not exist.
     */
    const row = db.prepare('SELECT body FROM section_index WHERE anchor = ?').get(anchor) as { body: string };
    expect(row.body).toContain('after');
    expect(row.body).not.toContain('before');
    expect(await fs.readFile(path.join(pages.root, 'ryw.md'), 'utf-8')).toContain('after');
  });
});

describe('update_sections — the batch contract', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let sections: SectionsService;
  let indexer: SectionIndexerService | undefined;
  let injection: WatchSubscriber | undefined;
  let target: PageWriteTarget;

  beforeEach(async () => {
    indexer = undefined;
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-section-batch-'));
    db = createTestDb();
    pages = await rigPages(cwd);
    sections = new SectionsService(db);
    target = { pages, writer: null };
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const deps = () => ({ sections, resolveRoot: (id: string) => (id === 'pages' ? target : undefined) });

  async function index(relPath: string, content: string): Promise<void> {
    await pages.write(relPath, { body: content });
    indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    await indexer.indexPage('pages', relPath);
    await injection!.onChange('context:test', 'pages:pages', relPath, 'external');
    await indexer.indexPage('pages', relPath);
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no indexed section titled ${heading}`);
    return row.anchor;
  }

  async function hashOfPage(relPath: string): Promise<string> {
    const { createHash } = await import('node:crypto');
    const raw = await fs.readFile(path.join(pages.root, relPath), 'utf-8');
    return createHash('sha256').update(raw, 'utf-8').digest('hex');
  }

  const page = ['# Top', '', '## Alpha', '', 'ALPHA BODY', '', '## Beta', '', 'BETA BODY', ''].join('\n');

  it('applies several edits to one page under ONE hash', async () => {
    /**
     * The reason the operation is plural at all. Done as two singular calls,
     * the caller's hash is stale after the first — so it either re-read between
     * every edit or skipped the guard. One hash covering the set removes the
     * choice.
     */
    await index('doc.md', page);
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: anchorOf('Alpha'), action: 'replace', content: 'NEW ALPHA\n' },
          { anchor: anchorOf('Beta'), action: 'replace', content: 'NEW BETA\n' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('NEW ALPHA');
    expect(body).toContain('NEW BETA');
    expect(body).not.toContain('ALPHA BODY');
    expect(body).not.toContain('BETA BODY');
    expect(res.results.map((r) => r.anchor)).toEqual([anchorOf('Alpha'), anchorOf('Beta')]);
  });

  it('applies bottom-up, so an edit that changes the line count never shifts a later one', async () => {
    /**
     * The failure this prevents is silent, not loud: applying top-down, the
     * first splice moves every section below it and the second lands on
     * coordinates the first invalidated — eating a heading, or a neighbour's
     * body. The edits are listed TOP-DOWN here on purpose; the order they are
     * applied in is not the order they arrive in.
     */
    await index('doc.md', page);
    await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          // Grows by several lines — under top-down application this is what
          // would push Beta's range out from under the second edit.
          { anchor: anchorOf('Alpha'), action: 'replace', content: 'L1\nL2\nL3\nL4\nL5\n' },
          { anchor: anchorOf('Beta'), action: 'replace', content: 'BETA REWRITTEN\n' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('## Alpha');
    expect(body).toContain('## Beta');
    expect(body).toContain('L5');
    expect(body).toContain('BETA REWRITTEN');
    expect(body).not.toContain('BETA BODY');
  });

  it('refuses INVALID_ARGUMENT when the anchors are not all on one page, and writes nothing', async () => {
    await index('doc.md', page);
    await index('other.md', ['# Other', '', '## Gamma', '', 'GAMMA BODY', ''].join('\n'));
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: anchorOf('Alpha'), action: 'replace', content: 'x' },
          { anchor: anchorOf('Gamma'), action: 'replace', content: 'y' },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    // The message names BOTH pages: one hash cannot guard two files, and a bare
    // code leaves the caller guessing which anchor was the stray one.
    expect(err.message).toContain('doc.md');
    expect(err.message).toContain('other.md');
    expect((await pages.read('doc.md')).body).toContain('ALPHA BODY');
    expect((await pages.read('other.md')).body).toContain('GAMMA BODY');
  });

  it('2.1.7 — refuses INVALID_ARGUMENT on two elements of the SAME action on one anchor', async () => {
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: alpha, action: 'append', content: 'first' },
          { anchor: alpha, action: 'append', content: 'second' },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain(alpha);
    expect(err.hint).toMatch(/concatenate the two `content`/);
    expect((await pages.read('doc.md')).body).toContain('ALPHA BODY');
  });

  it('2.1.7 — rename + replace on one anchor rewrites a whole section in ONE batch, one row per element', async () => {
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: alpha, action: 'replace', content: 'NEW ALPHA\n' },
          { anchor: alpha, action: 'rename', heading: 'Alpha, renamed' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain(`<!-- anchor: ${alpha} -->\n## Alpha, renamed\nNEW ALPHA`);
    expect(body).not.toContain('ALPHA BODY');
    expect(res.results.map((r) => [r.anchor, r.action])).toEqual([
      [alpha, 'replace'],
      [alpha, 'rename'],
    ]);
    expect('previousHeading' in res.results[0]!).toBe(false);
    expect(res.results[1]!.previousHeading).toBe('Alpha');
  });

  it('is transactional — one bad edit in the set leaves the page untouched', async () => {
    /**
     * The single exception to M13's partial-success rule, and the reason for it:
     * the edits all rewrite the same file, so a "successful" subset is a page in
     * a state nobody asked for, described by a `hash` that would come back as if
     * it were what the caller wanted.
     */
    await index('doc.md', page);
    const before = (await pages.read('doc.md')).body;
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: anchorOf('Alpha'), action: 'replace', content: 'WOULD HAVE LANDED' },
          { anchor: 'deadbeef', action: 'replace', content: 'never' },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('SECTION_NOT_FOUND');
    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('refuses INVALID_ARGUMENT when expectedHash is absent, which is not the same as a mismatch', async () => {
    await index('doc.md', page);
    const err = await updateSections(
      deps(),
      { expectedHash: '', edits: [{ anchor: anchorOf('Alpha'), action: 'replace', content: 'x' }] },
      'agent',
    ).catch((e) => e);
    // Not PAGE_CONFLICT: retrying this exact call can never work, so the caller
    // needs "go read first", not "here is the current hash".
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect((await pages.read('doc.md')).body).toContain('ALPHA BODY');
  });

  it('[entity:update-sections] the guard is REQUIRED, even for a one-element batch: absent → INVALID_ARGUMENT, mismatched → PAGE_CONFLICT carrying the current hash; neither writes', async () => {
    await index('doc.md', page);
    const before = (await pages.read('doc.md')).body;
    const one = [{ anchor: anchorOf('Alpha'), action: 'replace' as const, content: 'x' }];

    const missing = await updateSections(deps(), { edits: one } as never, 'agent').catch((e) => e);
    expect(missing.code).toBe('INVALID_ARGUMENT');
    expect(missing.message).toMatch(/expectedHash/);

    const current = await hashOfPage('doc.md');
    const stale = await updateSections(deps(), { expectedHash: 'f'.repeat(64), edits: one }, 'agent').catch((e) => e);
    expect(stale.code).toBe('PAGE_CONFLICT');
    expect(stale.currentHash).toBe(current);

    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('append adds to the section body; delete removes the heading and its anchor', async () => {
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    const beta = anchorOf('Beta');
    await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: alpha, action: 'append', content: 'APPENDED\n' },
          // `delete` carries no content — the one action for which it is absent.
          { anchor: beta, action: 'delete' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('ALPHA BODY');
    expect(body).toContain('APPENDED');
    // A section whose heading survived would not have been deleted, so the
    // heading AND the anchor comment go with the body.
    expect(body).not.toContain('## Beta');
    expect(body).not.toContain('BETA BODY');
    expect(body).not.toContain(`<!-- anchor: ${beta} -->`);
  });

  it('refuses VALIDATION when a content-bearing action carries none', async () => {
    await index('doc.md', page);
    const err = await updateSections(
      deps(),
      { expectedHash: await hashOfPage('doc.md'), edits: [{ anchor: anchorOf('Alpha'), action: 'replace' }] },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('VALIDATION');
  });

  /**
   * A section's range CONTAINS its subsections, so the batch's ranges are not
   * disjoint and bottom-up ordering alone does not make them safe. These are the
   * two shapes that corrupted the page when every range was measured up front.
   */
  describe('a batch touching a parent AND its child', () => {
    const nested = [
      '# Top',
      '',
      '## Outer',
      '',
      'OUTER BODY',
      '',
      '### Inner',
      '',
      'INNER BODY',
      '',
      '## Next',
      '',
      'NEXT BODY',
      '',
    ].join('\n');

    it('does not eat the following sibling when the child shrinks before the parent is deleted', async () => {
      await index('doc.md', nested);
      const next = anchorOf('Next');
      await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: anchorOf('Outer'), action: 'delete' },
          ],
        },
        'agent',
      );
      const body = (await pages.read('doc.md')).body;
      // The whole point: `## Next` was never addressed and must survive intact,
      // anchor comment included — every `<section_ref/>` to it hangs off that.
      expect(body).toContain('## Next');
      expect(body).toContain('NEXT BODY');
      expect(body).toContain(`<!-- anchor: ${next} -->`);
      expect(body).not.toContain('## Outer');
      expect(body).not.toContain('OUTER BODY');
    });

    it('2.1.7 — a replace on the parent and on the child both land: each writes its own body', async () => {
      await index('doc.md', nested);
      await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: anchorOf('Inner'), action: 'replace', content: 'L1\nL2\nL3\nL4\n' },
            { anchor: anchorOf('Outer'), action: 'replace', content: 'REPLACED\n' },
          ],
        },
        'agent',
      );
      const body = (await pages.read('doc.md')).body;
      expect(body).toContain('REPLACED');
      expect(body).not.toContain('OUTER BODY');
      expect(body).toContain('### Inner\nL1\nL2\nL3\nL4');
      expect(body).not.toContain('INNER BODY');
      expect(body).toContain('## Next');
      expect(body).toContain('NEXT BODY');
    });

    it('append lands in the section’s OWN body, insert_after past its subtree', async () => {
      await index('doc.md', nested);
      await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [{ anchor: anchorOf('Outer'), action: 'append', content: 'OWN TAIL' }],
        },
        'agent',
      );
      let lines = (await pages.read('doc.md')).body.split('\n');
      // Before its first subsection — an append that landed under the last
      // `###` child would be an edit to a section the caller did not address.
      expect(lines.indexOf('OWN TAIL')).toBeLessThan(lines.findIndex((l) => l.startsWith('### Inner')));

      await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [{ anchor: anchorOf('Outer'), action: 'insert_after', content: 'AFTER SUBTREE' }],
        },
        'agent',
      );
      lines = (await pages.read('doc.md')).body.split('\n');
      expect(lines.indexOf('AFTER SUBTREE')).toBeGreaterThan(lines.indexOf('INNER BODY'));
      expect(lines.indexOf('AFTER SUBTREE')).toBeLessThan(lines.findIndex((l) => l.startsWith('## Next')));
    });
  });

  it('a stale anchor 409s INDEX_STALE WITH the current hash, so the documented retry has one', async () => {
    /**
     * A 409 carrying `''` is worse than no hash at all: a client following the
     * documented recovery retries with it and gets `INVALID_ARGUMENT`, turning a
     * recoverable conflict into a dead end.
     *
     * 0.2.78 — the code is `INDEX_STALE` (the index is behind the file, the
     * caller's hash is current), but the hash still rides along for exactly the
     * reason above: a client that does not branch on the code must still find a
     * usable value where the envelope promises one.
     */
    await index('doc.md', page);
    const alpha = anchorOf('Alpha');
    // The index keeps the row; the file loses the anchor — which is exactly the
    // "index behind the file" state the refusal is named after.
    const current = (await pages.read('doc.md')).body.replace(`<!-- anchor: ${alpha} -->\n`, '');
    await pages.write('doc.md', { body: current });
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [{ anchor: alpha, action: 'replace', content: 'x' }],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INDEX_STALE');
    expect(err.currentHash).toBe(await hashOfPage('doc.md'));
  });
});

/**
 * 0.2.17 — the anchor-loss guard.
 *
 * The bug it closes is not a crash, which is why it went unnoticed: a `replace`
 * on a parent section takes the anchor comments of every subsection with it,
 * because a section's range IS its subtree. The write succeeded, the anchors
 * left `section_index`, and everything citing one — a `<section_ref/>` tag, a
 * `page.md#anchor` link — pointed at nothing. `check_consistency` would say so
 * later; nothing said so at the moment the identity was destroyed.
 *
 * So this suite runs the guard against a REAL discovery core over real pages,
 * not against a stub referent lookup. The one thing worth proving is that the
 * guard sees the same citations `find_references` sees — a hand-rolled fake
 * would be asserting that this file and that one agree about a data shape,
 * which is not the property at issue.
 */
describe('update_sections — the anchor-loss guard', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let sections: SectionsService;
  let indexer: SectionIndexerService | undefined;
  let injection: WatchSubscriber | undefined;
  let target: PageWriteTarget;
  let core: DiscoveryCore;

  beforeEach(async () => {
    /**
     * `<section_ref/>` is an EXTENSION reference type, registered PROCESS-level
     * by `project-context.ts` in production. Unregistered, the tag parser does
     * not see the tag at all — so a rig that skipped this would find no
     * referents and every case below would pass by proving nothing.
     *
     * Per TEST, not once per module: `tests/setup.ts` clears the registry in a
     * global `afterEach`, so a module-scope registration survives exactly one
     * test and then silently stops working. Registered here rather than by
     * importing `project-context`, which would drag a whole project boot into a
     * unit suite.
     */
    indexer = undefined;
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-anchor-loss-'));
    db = createTestDb();
    pages = await rigPages(cwd);
    sections = new SectionsService(db);
    target = { pages, writer: null };
    core = createDiscoveryCore({
      reader: new RawEntityReader(db, host),
      db,
      host,
      serialization: new SerializationEngine(host),
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      projectDir: cwd,
      packageVersion: 'test',
    });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const deps = () => ({
    sections,
    resolveRoot: (id: string) => (id === 'pages' ? target : undefined),
    findSectionReferents: async (anchor: string) =>
      (await findReferencesAll(core, { target: 'section' as const, anchor })).map((hit) => ({
        page: hit.pagePath,
        ...(hit.anchor !== undefined ? { anchor: hit.anchor } : {}),
      })),
  });

  async function hashOfPage(relPath = 'doc.md'): Promise<string> {
    const { createHash } = await import('node:crypto');
    const raw = await fs.readFile(path.join(pages.root, relPath), 'utf-8');
    return createHash('sha256').update(raw, 'utf-8').digest('hex');
  }

  async function index(relPath: string, content: string): Promise<void> {
    await pages.write(relPath, { body: content });
    indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    await indexer.indexPage('pages', relPath);
    await injection!.onChange('context:test', 'pages:pages', relPath, 'external');
    await indexer.indexPage('pages', relPath);
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no indexed section titled ${heading}`);
    return row.anchor;
  }

  /**
   * A parent carrying two children, which is the shape the whole guard is about:
   * `delete` on `Parent` spans `Child one` and `Child two` (2.1.7: `replace`
   * writes the own body only and spans neither).
   */
  const nested = [
    '# Doc',
    '',
    '## Parent',
    '',
    'PARENT BODY',
    '',
    '### Child one',
    '',
    'CHILD ONE BODY',
    '',
    '### Child two',
    '',
    'CHILD TWO BODY',
    '',
    '## Sibling',
    '',
    'SIBLING BODY',
    '',
  ].join('\n');

  /** A second page citing `anchor` with a `<section_ref/>`. */
  async function citeWithTag(anchor: string, relPath = 'cites.md'): Promise<void> {
    await index(relPath, ['# Cites', '', `<section_ref anchor="${anchor}"/>`, ''].join('\n'));
  }

  const deleteParent = (dropAnchors?: string[]) =>
    hashOfPage('doc.md').then((expectedHash) =>
      updateSections(
        deps(),
        {
          expectedHash,
          edits: [{ anchor: anchorOf('Parent'), action: 'delete' }],
          ...(dropAnchors ? { dropAnchors } : {}),
        },
        'agent',
      ),
    );

  const replaceParent = (content: string, dropAnchors?: string[]) =>
    hashOfPage('doc.md').then((expectedHash) =>
      updateSections(
        deps(),
        {
          expectedHash,
          edits: [{ anchor: anchorOf('Parent'), action: 'replace', content }],
          ...(dropAnchors ? { dropAnchors } : {}),
        },
        'agent',
      ),
    );

  /**
   * 0.2.56, the headline of the release: an over-budget page is EDITABLE without
   * ever being fetched whole.
   *
   * The chain is `get_page_outline` -> `get_sections` -> `update_sections`, and the
   * link that used to be missing is the guard's value: `expectedHash` was only
   * obtainable from `get_page`, so the one page too big to return in full was also
   * the one page you had to return in full before you could touch it. The envelope's
   * `hash` closes it — this test arms the write from the OUTLINE and nothing else.
   *
   * `get_page` is stubbed to throw rather than merely left uncalled: an assertion
   * that a call did not happen passes just as well when the code path quietly
   * changed underneath it.
   */
  it('[ac:ac-redakcja-strony-przekraczajacej-budze] [ac:ac-get-page-outline-niesie-hash-strony-w] edits an over-budget page armed only by the get_page_outline hash — no get_page anywhere in the chain', async () => {
    // Over the response budget: Sibling's body alone is larger than any answer
    // may be, so the page could not come back whole from get_page.
    await index('doc.md', nested.replace('SIBLING BODY', `SIBLING BODY\n${'s'.repeat(DEFAULT_BUDGET_CHARS + 1000)}`));
    expect((await pages.read('doc.md')).body.length).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
    const noWholePageReads = {
      ...core,
      getPage: () => {
        throw new Error('get_page must not be needed to edit a page');
      },
    } as unknown as DiscoveryCore;

    const outline = await noWholePageReads.getPageOutline({ rootId: 'pages', path: 'doc.md' });
    const flat = (nodes: typeof outline.sections): typeof outline.sections =>
      nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
    const parent = flat(outline.sections).find((i) => i.heading === 'Parent')!;
    // The outline issues the sizes the choice of anchors is made from.
    expect(parent.size).toBeGreaterThan(0);
    const read = await noWholePageReads.getSections({ anchors: [parent.anchor] });
    expect(read.results[0]).toMatchObject({ anchor: parent.anchor });
    expect((read.results[0] as { body?: string }).body).toContain('PARENT BODY');

    const res = await updateSections(
      deps(),
      {
        expectedHash: outline.hash,
        edits: [{ anchor: parent.anchor, action: 'replace', content: 'REWRITTEN PREAMBLE\n' }],
      },
      'agent',
    );

    expect((await pages.read('doc.md')).body).toContain('REWRITTEN PREAMBLE');
    // 2.1.7 — the own body only: both children survive with their anchors.
    expect(res.results[0]!.droppedAnchors).toEqual([]);
    expect((await pages.read('doc.md')).body).toContain('CHILD ONE BODY');
    // And the write hands the NEXT hash straight back, so a second edit needs no
    // read between them either — the third channel of the same value.
    expect(res.hash).toBe(await hashOfPage('doc.md'));
  });

  it('refuses the batch with ANCHOR_LOSS when a delete drops a CITED subsection anchor', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);

    const err = await deleteParent().catch((e) => e);
    expect(err.code).toBe('ANCHOR_LOSS');
    // Not a bare list of ids: an anchor is an opaque token, so the refusal has
    // to say WHAT it was and WHO cites it or the caller cannot act on it.
    expect(err.details).toEqual([
      {
        anchor: childOne,
        headingText: 'Child one',
        referencedBy: [expect.objectContaining({ page: 'cites.md' })],
      },
    ]);
  });

  it('leaves the page byte-identical when it refuses — the guard runs before the write', async () => {
    await index('doc.md', nested);
    await citeWithTag(anchorOf('Child one'));
    const before = (await pages.read('doc.md')).body;

    await deleteParent().catch(() => {});

    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('lets the same call through once dropAnchors covers the cited anchors', async () => {
    await index('doc.md', nested);
    const [childOne, childTwo] = [anchorOf('Child one'), anchorOf('Child two')];
    await citeWithTag(childOne);

    const res = await deleteParent([childOne, childTwo]);

    expect(res.results[0]!.droppedAnchors.sort()).toEqual([anchorOf('Parent'), childOne, childTwo].sort());
    expect((await pages.read('doc.md')).body).not.toContain('CHILD ONE BODY');
    // The sibling was never in the parent's range and must survive untouched.
    expect((await pages.read('doc.md')).body).toContain('SIBLING BODY');
  });

  it('passes a drop of UNCITED anchors without any declaration, reporting them instead', async () => {
    await index('doc.md', nested);
    const [parent, childOne, childTwo] = [anchorOf('Parent'), anchorOf('Child one'), anchorOf('Child two')];

    const res = await deleteParent();

    expect(res.results[0]!.droppedAnchors.sort()).toEqual([parent, childOne, childTwo].sort());
  });

  it('reports droppedAnchors on SUCCESS, which is what replaces a dry-run mode', async () => {
    await index('doc.md', nested);

    const res = await deleteParent();

    // Present, populated, and on the success envelope — not only in a refusal.
    expect(res.results[0]).toHaveProperty('droppedAnchors');
    expect(res.results[0]!.droppedAnchors).toHaveLength(3);
    expect(res.hash).toBeTruthy();
  });

  it('does not count an anchor the new content REPRODUCES, even under a different heading', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);

    /**
     * The definition goes through the INDEX, not through a text diff. The anchor
     * comment is carried over into the new content under a renamed heading at a
     * different depth — the identity survives, so nothing was lost, so the
     * guard has nothing to say. Which heading it now belongs to is the adjacency
     * rule's question and deliberately not this one's.
     */
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: childOne, action: 'delete' },
          {
            anchor: anchorOf('Child two'),
            action: 'insert_after',
            content: ['', `<!-- anchor: ${childOne} -->`, '#### Renamed and moved', '', 'NEW BODY', ''].join('\n'),
          },
        ],
      },
      'agent',
    );

    expect(res.results[0]!.droppedAnchors).not.toContain(childOne);
    expect(sections.getByAnchor(childOne)).toBeTruthy();
  });

  it('rejects a dropAnchors entry that no addressed section contains (INVALID_ARGUMENT)', async () => {
    await index('doc.md', nested);
    const sibling = anchorOf('Sibling');

    // In the page, but not in the batch's range — so it is not the caller's to
    // declare here, and swallowing it would let a typo stand in for the anchor
    // that actually needed declaring.
    const err = await replaceParent('JUST THE PREAMBLE\n', [sibling]).catch((e) => e);

    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain(sibling);
  });

  it('2.1.7 — a replace on a parent can drop nothing, so naming a subsection in dropAnchors is INVALID_ARGUMENT', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');

    const err = await replaceParent('JUST THE PREAMBLE\n', [childOne]).catch((e) => e);

    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain(childOne);
    // And without the declaration it passes, the subsections intact.
    const res = await replaceParent('JUST THE PREAMBLE\n');
    expect(res.results[0]!.droppedAnchors).toEqual([]);
    expect((await pages.read('doc.md')).body).toContain(`<!-- anchor: ${childOne} -->`);
  });

  it('refuses a delete whose own anchor is cited, and names it', async () => {
    await index('doc.md', nested);
    const childTwo = anchorOf('Child two');
    await citeWithTag(childTwo);

    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [{ anchor: childTwo, action: 'delete' }],
      },
      'agent',
    ).catch((e) => e);

    // `delete` takes its own heading and anchor comment, so unlike `replace` the
    // addressed anchor is itself in scope.
    expect(err.code).toBe('ANCHOR_LOSS');
    expect(err.details[0].anchor).toBe(childTwo);
  });

  it('lets a leaf delete through when nothing cites it, and reports its own anchor as dropped', async () => {
    await index('doc.md', nested);
    const childTwo = anchorOf('Child two');

    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [{ anchor: childTwo, action: 'delete' }],
      },
      'agent',
    );

    expect(res.results[0]!.droppedAnchors).toEqual([childTwo]);
    expect((await pages.read('doc.md')).body).not.toContain('Child two');
  });

  it('reports nothing dropped for append and insert_after, which never span a subtree', async () => {
    await index('doc.md', nested);

    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [
          { anchor: anchorOf('Parent'), action: 'append', content: 'MORE PREAMBLE\n' },
          { anchor: anchorOf('Sibling'), action: 'insert_after', content: '## Added\n\nADDED BODY\n' },
        ],
      },
      'agent',
    );

    expect(res.results.map((r) => r.droppedAnchors)).toEqual([[], []]);
    expect((await pages.read('doc.md')).body).toContain('CHILD ONE BODY');
  });

  describe('2.0.0 — append on the shared section parser', () => {
    const appendTo = async (heading: string, content: string, dropAnchors?: string[]) =>
      updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [{ anchor: anchorOf(heading), action: 'append', content }],
          ...(dropAnchors ? { dropAnchors } : {}),
        },
        'agent',
      );

    it('refuses a heading at or above the section level, before touching the file', async () => {
      await index('doc.md', nested);
      const before = await hashOfPage('doc.md');
      const err = await appendTo('Parent', 'text\n\n## Sibling-level\n').catch((e) => e);
      expect(err.code).toBe('INVALID_ARGUMENT');
      const higher = await appendTo('Child one', '## Higher\n').catch((e) => e);
      expect(higher.code).toBe('INVALID_ARGUMENT');
      expect(await hashOfPage('doc.md')).toBe(before);
    });

    it('a deeper heading becomes the first child; a heading-shaped line in a code block is code', async () => {
      await index('doc.md', nested);
      await appendTo('Parent', '### First\n\n```md\n## not a heading\n```\n');
      const lines = (await pages.read('doc.md')).body.split('\n');
      expect(lines.indexOf('### First')).toBeLessThan(lines.indexOf('### Child one'));
      expect(lines.indexOf('## not a heading')).toBeGreaterThan(-1);
    });

    it('append can never drop an anchor, so naming one in dropAnchors beside it is a stranger', async () => {
      await index('doc.md', nested);
      const err = await appendTo('Parent', 'MORE\n', [anchorOf('Child one')]).catch((e) => e);
      expect(err.code).toBe('INVALID_ARGUMENT');
    });
  });

  describe('2.0.0 — code blocks and the anchor guard', () => {
    it('content opening a never-closed fence swallows cited sections → ANCHOR_LOSS unless declared', async () => {
      await index('doc.md', nested);
      const sibling = anchorOf('Sibling');
      await citeWithTag(sibling);
      const ed = async (dropAnchors?: string[]) =>
        updateSections(
          deps(),
          {
            expectedHash: await hashOfPage('doc.md'),
            edits: [{ anchor: anchorOf('Child two'), action: 'replace', content: 'x\n```\nopen' }],
            ...(dropAnchors ? { dropAnchors } : {}),
          },
          'agent',
        );
      const err = await ed().catch((e) => e);
      expect(err.code).toBe('ANCHOR_LOSS');
      expect(err.details.map((d: { anchor: string }) => d.anchor)).toContain(sibling);
      await expect(ed([sibling])).resolves.toBeTruthy();
    });

    it('an anchor-shaped line inside a code block is not an anchor — a taken value in a fence is no duplicate', async () => {
      await index('doc.md', nested);
      const taken = anchorOf('Sibling');
      await expect(
        updateSections(
          deps(),
          {
            expectedHash: await hashOfPage('doc.md'),
            edits: [{ anchor: anchorOf('Child one'), action: 'replace', content: `\`\`\`md\n<!-- anchor: ${taken} -->\n## Example\n\`\`\`\n` }],
          },
          'agent',
        ),
      ).resolves.toBeTruthy();
    });
  });

  it('also sees a `page.md#anchor` link as a citation, not only a section_ref tag', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    /**
     * A markdown link, not the `@doc.md#anchor` shorthand: `parseLinks`'s `at`
     * syntax stops at the path and carries no anchor, so the shorthand resolves
     * to a PAGE reference and this guard never sees it. The two link syntaxes are
     * not interchangeable here, whatever they mean to a reader.
     */
    await index('links.md', ['# Links', '', `see [child one](doc.md#${childOne}) for details`, ''].join('\n'));

    const err = await deleteParent().catch((e) => e);

    expect(err.code).toBe('ANCHOR_LOSS');
    expect(err.details[0].referencedBy[0].page).toBe('links.md');
  });

  it('leaves content_hash and the indexed boundaries of an untouched section alone', async () => {
    await index('doc.md', nested);
    const sibling = anchorOf('Sibling');
    const beforeRow = sections.getByAnchor(sibling)!;

    await replaceParent('JUST THE PREAMBLE\n');
    await indexer!.indexPage('pages', 'doc.md');

    const afterRow = sections.getByAnchor(sibling)!;
    // The guard is not an index unit: it reads the index and refuses, it never
    // rewrites a row. `Sibling` moved UP the file, so its lines legitimately
    // shift — its identity and its content digest must not.
    expect(afterRow.contentHash).toBe(beforeRow.contentHash);
    expect(afterRow.headingText).toBe(beforeRow.headingText);
    expect(afterRow.lineEnd - afterRow.lineStart).toBe(beforeRow.lineEnd - beforeRow.lineStart);
  });

  it('reports the drop but cannot refuse when no referent lookup is wired', async () => {
    /**
     * The degraded mode, and it is degraded honestly. A rig with no discovery
     * core cannot answer "is this cited", and answering "no" on its behalf would
     * be a guard that lies — so it reports the loss and lets the write through
     * rather than inventing a verdict.
     */
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);

    const res = await updateSections(
      { sections, resolveRoot: (id: string) => (id === 'pages' ? target : undefined) },
      {
        expectedHash: await hashOfPage('doc.md'),
        edits: [{ anchor: anchorOf('Parent'), action: 'delete' }],
      },
      'agent',
    );

    expect(res.results[0]!.droppedAnchors).toContain(childOne);
  });

  /**
   * 0.2.75 — the mirror of `droppedAnchors`, and the guard that mirror made
   * possible.
   *
   * The caller is never a legitimate SOURCE of an anchor value — only the
   * indexer mints them — so an anchor comment arriving in `content` is a copied
   * line by construction. Before this it was caught after the fact, by an
   * indexer warning and `check_consistency`; now it is refused in the operation
   * that produced it, before anything reaches disk.
   */
  /**
   * 2.1.14 — the criterion is stated outright: whatever a write returns as
   * `hash` is taken AFTER the indexer injected its anchors, so it is usable as
   * the very next `expectedHash`.
   *
   * The trap it guards is a write that introduces a NEW heading. The indexer
   * mints that heading's anchor and the write-back phase injects the comment
   * into the file — so a hash taken before that injection describes a page that
   * no longer exists on disk, and the caller's next write is refused with
   * `PAGE_CONFLICT` although nobody else touched anything.
   */
  describe('[ac:ac-zapis-strony-wprowadzajacy-nowy-naglo] the hash a write returns is armed for the next one', () => {
    /**
     * The two reactions production binds — `m06-anchor-injection` (write-back)
     * and `m06-section-indexer` (projection) — subscribed on the rig's chain, so
     * the primitive runs them IN-BAND, inside the write, exactly as it does in a
     * project. That ordering is the whole question: a rig that injected after the
     * write returned would prove nothing about which bytes the hash was taken of.
     * `suppress` is a no-op because the rig has no file events to swallow.
     */
    beforeEach(() => {
      indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
      const idx = indexer;
      const scoped = runtimeFor(pages).scoped(RIG_SCOPE);
      scoped.subscribe(
        'pages:pages',
        {
          onChange: async (_scope, source, relPath) => {
            await idx.mintAnchors('pages', source, relPath, () => {});
          },
          onUnlink: () => {},
        },
        { id: 'rig-anchor-injection', phase: 'write-back' },
      );
      scoped.subscribe(
        'pages:pages',
        {
          onChange: async (_scope, _source, relPath) => {
            await idx.indexPage('pages', relPath);
          },
          onUnlink: () => {},
        },
        { id: 'rig-section-indexer', phase: 'projection' },
      );
    });

    /** The anchor comment the chain injected above `heading`, read off disk. */
    async function injectedAnchorAbove(heading: string): Promise<string | undefined> {
      const raw = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');
      return new RegExp(`<!-- anchor: (\\S+) -->\\n#+ ${heading}\\n`).exec(raw)?.[1];
    }

    it('survives update_sections introducing a heading with no anchor', async () => {
      await index('doc.md', nested);
      const first = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [{ anchor: anchorOf('Sibling'), action: 'append', content: '\n### Fresh heading\n\nFRESH BODY\n' }],
        },
        'agent',
      );
      // The premise: the write-back DID change the file under the caller's text…
      expect(await injectedAnchorAbove('Fresh heading')).toBeDefined();
      // …and the hash describes the file AFTER it.
      expect(first.hash).toBe(await hashOfPage('doc.md'));

      const second = await updateSections(
        deps(),
        {
          expectedHash: first.hash,
          edits: [{ anchor: anchorOf('Sibling'), action: 'append', content: 'ONE MORE LINE\n' }],
        },
        'agent',
      ).catch((e: unknown) => e);

      expect(second).not.toBeInstanceOf(Error);
      expect((await pages.read('doc.md')).body).toContain('ONE MORE LINE');
    });

    it('survives update_page introducing a heading with no anchor', async () => {
      await index('doc.md', nested);
      const first = await updatePage(
        target,
        { path: 'doc.md', body: `${nested}\n## Brand new\n\nNEW BODY\n`, expectedHash: await hashOfPage('doc.md') },
        'agent',
      );
      // The premise: the body sent carried no anchor for `Brand new`, the chain injected one…
      expect(await injectedAnchorAbove('Brand new')).toBeDefined();
      // …and the returned hash is the hash of the settled file, injection included.
      expect(first.hash).toBe(await hashOfPage('doc.md'));

      const second = await updatePage(
        target,
        { path: 'doc.md', body: (await pages.read('doc.md')).body + '\nTRAILING\n', expectedHash: first.hash },
        'agent',
      ).catch((e: unknown) => e);

      expect(second).not.toBeInstanceOf(Error);
      expect((second as { hash: string }).hash).toBe(await hashOfPage('doc.md'));
      expect((await pages.read('doc.md')).body).toContain('TRAILING');
    });

    it('[ac:ac-hash-zwrocony-przez-update-page-przec] the hash update_page returns passes as the next expectedHash on the same page with no PAGE_CONFLICT — also when the write introduced a heading and the chain injected its anchor (over PUT /api/pages/:rootId/*)', async () => {
      await index('doc.md', nested);
      // The REST rendering of update_page's literal mode, on this rig's root.
      const app = express();
      app.use(express.json());
      app.use(
        '/api/pages/:rootId',
        pagesRouter(
          (id) => (id === 'pages' ? { root: { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }, pages, writer: null, versions: null } : undefined),
          null,
          {} as DiscoveryCore,
          () => ['pages'],
        ),
      );
      const put = (body: string, expectedHash: string) =>
        request(app).put('/api/pages/pages/doc.md').send({ body, expectedHash });

      // 1. A write that introduces a heading with no anchor: the chain injects one.
      const first = await put(`${nested}\n## Introduced\n\nINTRODUCED BODY\n`, await hashOfPage('doc.md'));
      expect(first.status).toBe(200);
      expect(await injectedAnchorAbove('Introduced')).toBeDefined();
      expect(first.body.hash).toBe(await hashOfPage('doc.md'));

      // 2. Its hash, passed straight back, is accepted — no PAGE_CONFLICT.
      const second = await put((await pages.read('doc.md')).body + '\nSECOND\n', first.body.hash);
      expect(second.status).toBe(200);
      expect(second.body.error).toBeUndefined();
      expect(second.body.hash).toBe(await hashOfPage('doc.md'));

      // 3. And a plain write (no new heading) chains the same way.
      const third = await put((await pages.read('doc.md')).body + '\nTHIRD\n', second.body.hash);
      expect(third.status).toBe(200);
      expect(third.body.hash).toBe(await hashOfPage('doc.md'));
      const body = (await pages.read('doc.md')).body;
      expect(body).toContain('SECOND');
      expect(body).toContain('THIRD');

      // The control: a hash from BEFORE the last write is what conflicts.
      const stale = await put(body + '\nSTALE\n', second.body.hash);
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('PAGE_CONFLICT');
    });
  });

  describe('addedAnchors and the ANCHOR_DUPLICATE guard', () => {
    it('reports an empty addedAnchors on a write that brings in nothing', async () => {
      await index('doc.md', nested);
      const res = await replaceParent('NEW PARENT BODY\n');
      expect(res.results[0]!.addedAnchors).toEqual([]);
    });

    it('reports a FREE, heading-adjacent value it let through', async () => {
      await index('doc.md', nested);
      const res = await replaceParent(
        ['NEW PARENT BODY', '', '<!-- anchor: brandnew1 -->', '### Brand new', '', 'NEW BODY', ''].join('\n'),
      );
      expect(res.results[0]!.addedAnchors).toEqual(['brandnew1']);
    });

    it('refuses the batch when the value is already held — anywhere in the project', async () => {
      await index('doc.md', nested);
      await index('other.md', ['# Other', '', '## Elsewhere', '', 'ELSEWHERE BODY', ''].join('\n'));
      const taken = anchorOf('Elsewhere');

      const err = await replaceParent(
        ['NEW PARENT BODY', '', `<!-- anchor: ${taken} -->`, '### Stolen', '', 'BODY', ''].join('\n'),
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe('ANCHOR_DUPLICATE');
      expect((err as AnchorDuplicateError).details).toEqual([
        { anchor: taken, page: 'other.md', headingText: 'Elsewhere' },
      ]);
      // Transactional: the refusal left the file untouched.
      expect((await pages.read('doc.md')).body).toContain('PARENT BODY');
    });

    it('refuses an anchor line that ends up over no heading of its own', async () => {
      await index('doc.md', nested);
      const err = await replaceParent(
        ['NEW PARENT BODY', '', '<!-- anchor: orphanaa -->', '', 'JUST PROSE, NO HEADING', ''].join('\n'),
      ).catch((e: unknown) => e);

      expect((err as DomainError).code).toBe('ANCHOR_DUPLICATE');
      expect((err as AnchorDuplicateError).details).toEqual([
        { anchor: 'orphanaa', page: 'doc.md', headingText: '' },
      ]);
    });

    it('refuses the upper half of a stacked block — the heading below already has one', async () => {
      await index('doc.md', nested);
      const err = await replaceParent(
        [
          'NEW PARENT BODY',
          '',
          '<!-- anchor: upperone -->',
          '<!-- anchor: lowerone -->',
          '### Two comments',
          '',
          'BODY',
          '',
        ].join('\n'),
      ).catch((e: unknown) => e);

      expect((err as DomainError).code).toBe('ANCHOR_DUPLICATE');
      // The nearest comment owns the heading and is fine; the one above owns
      // nothing, and a value naming no section is the thing being refused.
      expect((err as AnchorDuplicateError).details.map((d) => d.anchor)).toEqual(['upperone']);
    });

    /**
     * The case the guard must NOT catch. A move within one page is `delete` at
     * the source plus `insert_after` at the target in ONE batch: the value goes
     * out and comes back, the net is zero, and the section keeps the identity
     * every `page.md#anchor` link already points at.
     */
    it('lets a section MOVE within a page, identity intact', async () => {
      await index('doc.md', nested);
      const childOne = anchorOf('Child one');
      const moved = ['<!-- anchor: ' + childOne + ' -->', '### Child one', '', 'CHILD ONE BODY', ''].join('\n');

      const res = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'delete' },
            { anchor: anchorOf('Sibling'), action: 'insert_after', content: moved },
          ],
        },
        'agent',
      );

      const body = (await pages.read('doc.md')).body;
      expect(body.split(`anchor: ${childOne}`).length - 1).toBe(1);
      expect(body.indexOf('CHILD ONE BODY')).toBeGreaterThan(body.indexOf('SIBLING BODY'));
      /**
       * Nothing was DROPPED: `droppedAnchors` asks what the page lost, and the
       * page lost nothing — the anchor is still on it, further down. What the
       * `insert_after` entry did carry in is what its own row reports.
       */
      expect(res.results[0]!.droppedAnchors).toEqual([]);
      expect(res.results[1]!.addedAnchors).toEqual([childOne]);
    });

    /**
     * The same move with the heading LEFT OUT, which nets to zero just as
     * cleanly and must still be refused. Netting says the identity did not
     * multiply; it says nothing about where the line carrying it landed. Asking
     * about the net-new values alone would let a batch write an anchor comment
     * that names no section at all — the exact state this guard exists to keep
     * off the disk, arrived at from the one direction the arithmetic hides.
     */
    it('still refuses a move that reinstates the anchor over NO heading', async () => {
      await index('doc.md', nested);
      const childOne = anchorOf('Child one');

      const err = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'delete' },
            {
              anchor: anchorOf('Sibling'),
              action: 'insert_after',
              content: `<!-- anchor: ${childOne} -->\n\nCHILD ONE BODY, HEADING FORGOTTEN\n`,
            },
          ],
        },
        'agent',
      ).catch((e: unknown) => e);

      expect((err as DomainError).code).toBe('ANCHOR_DUPLICATE');
      expect((err as AnchorDuplicateError).details.map((d) => d.anchor)).toEqual([childOne]);
      // Transactional, as ever: the section is still where it started.
      expect((await pages.read('doc.md')).body).toContain('### Child one');
    });
  });

  /**
   * 0.2.100 — the `rename` action, hosted in the anchor-loss rig on purpose.
   *
   * Three of its four headline properties are claims ABOUT the guard this suite
   * exists for — that a rename drops no anchor, trips no `ANCHOR_LOSS` however
   * many referents the section has, and gives a `dropAnchors` declaration no
   * subject — and none of them can be proved against a stub referent lookup: a
   * fake that finds nothing would pass every one of them by finding nothing.
   */
  describe('the rename action', () => {
    interface SectionRow {
      anchor: string;
      heading_text: string;
      heading_level: number;
      content_hash: string;
    }

    /** The indexed row as it stands NOW. Re-index first — this rig has no reaction chain. */
    async function rowOf(anchor: string, relPath = 'doc.md'): Promise<SectionRow> {
      await indexer!.indexPage('pages', relPath);
      const row = db
        .prepare('SELECT anchor, heading_text, heading_level, content_hash FROM section_index WHERE anchor = ?')
        .get(anchor) as SectionRow | undefined;
      if (!row) throw new Error(`no indexed section for anchor ${anchor}`);
      return row;
    }

    const rename = (anchor: string, heading: string, dropAnchors?: string[]) =>
      hashOfPage('doc.md').then((expectedHash) =>
        updateSections(
          deps(),
          {
            expectedHash,
            edits: [{ anchor, action: 'rename', heading }],
            ...(dropAnchors ? { dropAnchors } : {}),
          },
          'agent',
        ),
      );

    it('[ac:ac-akcja-rename-zmienia-w-section-index] moves heading_text alone and keeps the anchor', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');
      const before = await rowOf(parent);

      await rename(parent, 'Parent, renamed');

      const after = await rowOf(parent);
      expect(after.anchor).toBe(before.anchor);
      expect(after.heading_text).toBe('Parent, renamed');
      // The anchor comment sits a line ABOVE the heading and is outside the
      // write entirely, so the file still carries the same identity line.
      expect((await pages.read('doc.md')).body).toContain(`<!-- anchor: ${parent} -->`);
    });

    it('[ac:ac-akcja-rename-nie-zmienia-content-hash] leaves content_hash untouched', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');
      const before = await rowOf(parent);

      await rename(parent, 'A completely different name');

      // `content_hash` is computed over the BODY, which the heading line is not
      // part of — so a rename is invisible to it by construction, not by luck.
      expect((await rowOf(parent)).content_hash).toBe(before.content_hash);
      expect((await pages.read('doc.md')).body).toContain('PARENT BODY');
      expect((await pages.read('doc.md')).body).toContain('CHILD ONE BODY');
    });

    it('[ac:ac-akcja-rename-zachowuje-poziom-naglowk] keeps the level it finds, whatever arrives', async () => {
      await index('doc.md', nested);
      const childOne = anchorOf('Child one');
      expect((await rowOf(childOne)).heading_level).toBe(3);

      await rename(childOne, 'Still a grandchild');

      expect((await rowOf(childOne)).heading_level).toBe(3);
      // Whole LINES, not a substring: `### x` contains `## x`, so the naive
      // check passes for a level that was in fact rewritten.
      const headings = (await pages.read('doc.md')).body.split('\n');
      expect(headings).toContain('### Still a grandchild');
      expect(headings).not.toContain('## Still a grandchild');
    });

    it('[ac:ac-akcja-rename-nigdy-nie-wyzwala-anchor] never trips ANCHOR_LOSS, however many cite it', async () => {
      await index('doc.md', nested);
      const childOne = anchorOf('Child one');
      await citeWithTag(childOne, 'cites.md');
      await citeWithTag(childOne, 'cites-again.md');
      // The referent sweep is real, so the premise is worth asserting: a
      // `replace` on the parent WOULD be refused for exactly these citations.
      expect(await findReferencesAll(core, { target: 'section', anchor: childOne })).toHaveLength(2);

      const res = await rename(childOne, 'Renamed under two citations');

      expect(res.results[0]!.droppedAnchors).toEqual([]);
      expect(res.results[0]!.addedAnchors).toEqual([]);
      expect((await pages.read('doc.md')).body).toContain('### Renamed under two citations');
    });

    it('[ac:ac-element-paczki-z-akcja-rename-i-podan] refuses a rename carrying content or textEdits', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');
      const expectedHash = await hashOfPage('doc.md');

      const withContent = await updateSections(
        deps(),
        { expectedHash, edits: [{ anchor: parent, action: 'rename', heading: 'New', content: 'BODY\n' }] },
        'agent',
      ).catch((e: unknown) => e);
      expect((withContent as DomainError).code).toBe('INVALID_ARGUMENT');

      const withTextEdits = await updateSections(
        deps(),
        {
          expectedHash,
          edits: [
            { anchor: parent, action: 'rename', heading: 'New', textEdits: [{ find: 'PARENT', replaceWith: 'P' }] },
          ],
        },
        'agent',
      ).catch((e: unknown) => e);
      expect((withTextEdits as DomainError).code).toBe('INVALID_ARGUMENT');

      // And the mirror: `heading` on an action that does not take one.
      const strayHeading = await updateSections(
        deps(),
        { expectedHash, edits: [{ anchor: parent, action: 'replace', content: 'x\n', heading: 'New' }] },
        'agent',
      ).catch((e: unknown) => e);
      expect((strayHeading as DomainError).code).toBe('INVALID_ARGUMENT');

      // Transactional throughout: nothing reached the file.
      expect((await pages.read('doc.md')).body).toContain('## Parent');
    });

    /**
     * The four bad shapes of heading text, each refused BEFORE the write and
     * each fatal to the whole batch. They share one table because they share one
     * reason: every one of them describes a line the indexer would not read back
     * as exactly one heading of this section.
     *
     * 400 rather than 409, and the second edit in each batch is what makes that
     * observable — a `replace` that would have succeeded on its own is still
     * sitting in the file untouched afterwards.
     */
    const badHeadings: Array<[string, string, string]> = [
      ['ac-rename-z-tekstem-naglowka-zawierajacy', 'a newline', 'Two\nlines'],
      ['ac-rename-z-tekstem-naglowka-zaczynajacy', 'a leading #', '## Already a heading'],
      ['ac-rename-z-komentarzem-kotwicy-w-teksci', 'an anchor comment', 'Name <!-- anchor: abc12345 -->'],
      ['ac-rename-z-tekstem-naglowka-pustym-po-o', 'nothing but whitespace', '   \t '],
    ];
    for (const [slug, what, heading] of badHeadings) {
      it(`[ac:${slug}] refuses the WHOLE batch for a heading carrying ${what}`, async () => {
        await index('doc.md', nested);
        const err = await updateSections(
          deps(),
          {
            expectedHash: await hashOfPage('doc.md'),
            edits: [
              { anchor: anchorOf('Parent'), action: 'rename', heading },
              { anchor: anchorOf('Sibling'), action: 'replace', content: 'WOULD HAVE LANDED\n' },
            ],
          },
          'agent',
        ).catch((e: unknown) => e);

        expect((err as DomainError).code).toBe('INVALID_ARGUMENT');
        const body = (await pages.read('doc.md')).body;
        expect(body).toContain('## Parent');
        expect(body).not.toContain('WOULD HAVE LANDED');
      });
    }

    it('[ac:ac-rename-na-kotwicy-ktorej-przodek-jest] refuses an ancestor delete in the same batch; an ancestor replace no longer blocks', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');
      const childOne = anchorOf('Child one');

      const err = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'rename', heading: 'Doomed' },
            { anchor: parent, action: 'delete' },
          ],
          dropAnchors: [parent, childOne, anchorOf('Child two')],
        },
        'agent',
      ).catch((e: unknown) => e);
      expect((err as DomainError).code).toBe('INVALID_ARGUMENT');
      expect((err as DomainError).message).toContain('rename');
      expect((await pages.read('doc.md')).body).toContain('### Child one');

      // 2.1.7 — `replace` writes the parent's OWN body, never the child's head.
      const res = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'rename', heading: 'Renamed child' },
            { anchor: parent, action: 'replace', content: 'JUST THE PARENT\n' },
          ],
        },
        'agent',
      );
      expect(res.results[0]!.previousHeading).toBe('Child one');
      const body = (await pages.read('doc.md')).body;
      expect(body).toContain('JUST THE PARENT');
      expect(body).toContain('### Renamed child');
    });

    it('[ac:ac-rename-w-jednej-paczce-z-append-albo] passes beside an append or insert_after on an ancestor', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');
      const childOne = anchorOf('Child one');

      const res = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'rename', heading: 'Renamed beside an append' },
            { anchor: parent, action: 'append', content: 'APPENDED TO PARENT\n' },
          ],
        },
        'agent',
      );

      expect(res.results).toHaveLength(2);
      let body = (await pages.read('doc.md')).body;
      expect(body).toContain('### Renamed beside an append');
      expect(body).toContain('APPENDED TO PARENT');

      // …and the same beside an `insert_after`, which splices past the subtree.
      await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: childOne, action: 'rename', heading: 'Renamed beside an insert' },
            { anchor: parent, action: 'insert_after', content: '## Inserted after the parent\n' },
          ],
        },
        'agent',
      );
      body = (await pages.read('doc.md')).body;
      expect(body).toContain('### Renamed beside an insert');
      expect(body).toContain('## Inserted after the parent');
    });

    it('[ac:ac-powtorzone-rename-z-tym-samym-tekstem] repeats harmlessly with the same text', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');

      await rename(parent, 'Renamed once');
      const afterFirst = (await pages.read('doc.md')).body;

      // Nothing was matched literally, so there is nothing to fail to find on a
      // replay — the difference from `edit`, which answers FIND_NOT_FOUND here.
      await rename(parent, 'Renamed once');
      expect((await pages.read('doc.md')).body).toBe(afterFirst);
    });

    it('[ac:ac-wiersz-results-akcji-rename-niesie-pr] answers with the heading from BEFORE the write', async () => {
      await index('doc.md', nested);
      const parent = anchorOf('Parent');

      const res = await rename(parent, 'Renamed for the record');

      expect(res.results[0]!.previousHeading).toBe('Parent');
      // Not an echo of the input — the caller addressed the section by anchor
      // and never sent the old text.
      expect(res.results[0]!.previousHeading).not.toBe('Renamed for the record');

      // A second rename reads the text the FIRST one left, not the original.
      const again = await rename(parent, 'Renamed again');
      expect(again.results[0]!.previousHeading).toBe('Renamed for the record');
    });

    it('[ac:ac-wiersz-results-akcji-innej-niz-rename] leaves the key absent on every other row', async () => {
      await index('doc.md', nested);

      const res = await updateSections(
        deps(),
        {
          expectedHash: await hashOfPage('doc.md'),
          edits: [
            { anchor: anchorOf('Child one'), action: 'rename', heading: 'Renamed' },
            { anchor: anchorOf('Sibling'), action: 'replace', content: 'NEW SIBLING BODY\n' },
          ],
        },
        'agent',
      );

      const [renamed, replaced] = res.results;
      expect(Object.keys(renamed!).sort()).toEqual([
        'action',
        'addedAnchors',
        'affectedAnchors',
        'anchor',
        'droppedAnchors',
        'previousHeading',
      ]);
      // Absent, not `null` and not `''`: a caller testing for the key has to get
      // a straight answer, and `previousHeading: undefined` would serialize away
      // in JSON while still being `in` the object in process.
      expect('previousHeading' in replaced!).toBe(false);
      expect(Object.keys(replaced!).sort()).toEqual([
        'action',
        'addedAnchors',
        'affectedAnchors',
        'anchor',
        'droppedAnchors',
      ]);
    });

    it('[ac:ac-dropanchors-z-anchorem-spoza-zakresow] gives a dropAnchors declaration no subject', async () => {
      await index('doc.md', nested);
      const childOne = anchorOf('Child one');
      await citeWithTag(childOne);

      /**
       * The third scope class, stated as a refusal. A `rename` touches one
       * heading line — not the anchor comment above it, not the body below —
       * so its scope is EMPTY and every anchor named alongside it is a stranger,
       * the addressed one included. Accepting it silently would let a caller
       * believe it had declared a loss that this action cannot cause.
       */
      const err = await rename(childOne, 'Renamed with a pointless declaration', [childOne]).catch(
        (e: unknown) => e,
      );

      expect((err as DomainError).code).toBe('INVALID_ARGUMENT');
      expect((err as DomainError).message).toContain('dropAnchors');
      expect((await pages.read('doc.md')).body).toContain('### Child one');
    });
  });
});

/**
 * 0.2.37 — the DIFFERENTIAL write, on both operations that got one.
 *
 * The rig is the anchor-loss rig above, rebuilt rather than shared, because
 * these cases need the same three real things it needs — a real section index,
 * a real referent sweep, and real anchor injection — and half of what is
 * asserted here is that the guard those give access to behaves identically on
 * the new path.
 */
describe('differential writes — textEdits', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let sections: SectionsService;
  let indexer: SectionIndexerService | undefined;
  let injection: WatchSubscriber | undefined;
  let target: PageWriteTarget;
  let core: DiscoveryCore;

  beforeEach(async () => {
    indexer = undefined;
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-text-edits-'));
    db = createTestDb();
    pages = await rigPages(cwd);
    sections = new SectionsService(db);
    target = { pages, writer: null };
    core = createDiscoveryCore({
      reader: new RawEntityReader(db, host),
      db,
      host,
      serialization: new SerializationEngine(host),
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
      projectDir: cwd,
      packageVersion: 'test',
    });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const findSectionReferents = async (anchor: string) =>
    (await findReferencesAll(core, { target: 'section' as const, anchor })).map((hit) => ({
      page: hit.pagePath,
      ...(hit.anchor !== undefined ? { anchor: hit.anchor } : {}),
    }));

  const deps = () => ({
    sections,
    resolveRoot: (id: string) => (id === 'pages' ? target : undefined),
    findSectionReferents,
  });

  const diffDeps = () => ({ sections, findSectionReferents });

  async function hashOfPage(relPath = 'doc.md'): Promise<string> {
    const { createHash } = await import('node:crypto');
    const raw = await fs.readFile(path.join(pages.root, relPath), 'utf-8');
    return createHash('sha256').update(raw, 'utf-8').digest('hex');
  }

  async function index(relPath: string, content: string, frontmatter?: Record<string, unknown>): Promise<void> {
    await pages.write(relPath, { body: content, ...(frontmatter ? { frontmatter } : {}) });
    indexer ??= new SectionIndexerService(db, new Map([['pages', { pages }]]), { broadcast: () => {} } as never, host);
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    await indexer.indexPage('pages', relPath);
    await injection!.onChange('context:test', 'pages:pages', relPath, 'external');
    await indexer.indexPage('pages', relPath);
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no indexed section titled ${heading}`);
    return row.anchor;
  }

  const nested = [
    '# Doc',
    '',
    '## Parent',
    '',
    'PARENT BODY with a typo: teh word',
    '',
    '### Child one',
    '',
    'CHILD ONE BODY',
    '',
    '### Child two',
    '',
    'CHILD TWO BODY',
    '',
    '## Sibling',
    '',
    'SIBLING BODY, teh again',
    '',
  ].join('\n');

  async function citeWithTag(anchor: string, relPath = 'cites.md'): Promise<void> {
    await index(relPath, ['# Cites', '', `<section_ref anchor="${anchor}"/>`, ''].join('\n'));
  }

  // ── update_page, the disjunction ────────────────────────────────────────

  it('[ac:ac-update-page-z-content-i-textedits-pod] refuses body and textEdits together — exactly one describes the new content', async () => {
    await index('doc.md', nested);
    const err = await updatePage(
      target,
      { path: 'doc.md', body: 'x', textEdits: [{ find: 'a', replaceWith: 'b' }], expectedHash: await hashOfPage() },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/mutually exclusive/);
  });

  it('[ac:ac-update-page-bez-content-i-bez-textedi] refuses neither of them — a write with no content description is a mistake, not a no-op', async () => {
    await index('doc.md', nested);
    const before = (await pages.read('doc.md')).body;
    const err = await updatePage(target, { path: 'doc.md', expectedHash: await hashOfPage() }, 'agent').catch(
      (e) => e,
    );
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('demands expectedHash in the differential branch too', async () => {
    await index('doc.md', nested);
    const err = await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }] },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/expectedHash/);
  });

  it('[entity:update-page] differential mode: a dropAnchors anchor this page does not have is outside every matched fragment → INVALID_ARGUMENT, file untouched', async () => {
    await index('doc.md', nested);
    const before = (await pages.read('doc.md')).body;
    const err = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'SIBLING BODY', replaceWith: 'X' }],
        dropAnchors: ['zzzzzzzz'],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/does not have/);
    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('[entity:update-page] two finds whose matches overlap → INVALID_ARGUMENT, file untouched', async () => {
    await index('doc.md', nested);
    const before = (await pages.read('doc.md')).body;
    const err = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [
          { find: 'CHILD ONE', replaceWith: 'A' },
          { find: 'ONE BODY', replaceWith: 'B' },
        ],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/overlap/);
    expect((await pages.read('doc.md')).body).toBe(before);
  });

  it('[entity:update-page] a page missing from a known root: the literal mode creates it, the differential mode has nothing to match → FIND_NOT_FOUND', async () => {
    const diff = await updatePage(
      target,
      { path: 'fresh-diff.md', textEdits: [{ find: 'anything', replaceWith: 'x' }], expectedHash: 'a'.repeat(64) },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(diff.code).toBe('FIND_NOT_FOUND');
    expect(await pages.exists('fresh-diff.md')).toBe(false);

    const res = await updatePage(target, { path: 'fresh.md', body: '# Fresh\n', expectedHash: 'a'.repeat(64) }, 'agent', diffDeps());
    expect(await pages.exists('fresh.md')).toBe(true);
    expect(res.hash).toBe(await hashOfPage('fresh.md'));
  });

  it('refuses a dropAnchors entry on a whole-body write that the page does not have (2.1.6)', async () => {
    await index('doc.md', nested);
    const err = await updatePage(
      target,
      { path: 'doc.md', body: 'x', dropAnchors: ['whatever'], expectedHash: await hashOfPage() },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
  });

  /**
   * The differential mode CAN reach frontmatter — by substituting its text. What
   * it cannot do is take a `frontmatter` object, and accepting one only to drop
   * it would answer 200 to a change that never happened.
   */
  it('refuses a frontmatter object alongside textEdits rather than silently dropping it', async () => {
    await index('doc.md', nested, { title: 'Old Title' });
    const err = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }],
        frontmatter: { title: 'New Title' },
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/frontmatter/);
    expect((await pages.read('doc.md')).frontmatter.title).toBe('Old Title');
  });

  /**
   * Substitution is blind to the fence it writes through, so a caller can leave
   * YAML that does not parse. That is a deterministic mistake in the request —
   * answering INTERNAL would invite a retry of a call that can only fail again.
   */
  it('answers INVALID_ARGUMENT, not INTERNAL, when a substitution corrupts the frontmatter', async () => {
    await index('doc.md', nested, { title: 'Old Title' });
    const before = await pages.read('doc.md');
    const err = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'Old Title', replaceWith: 'unbalanced: "quote' }],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    // The refusal precedes the write, so the page is byte-identical.
    expect((await pages.read('doc.md')).frontmatter.title).toBe('Old Title');
    expect((await pages.read('doc.md')).body).toBe(before.body);
  });

  // ── update_page, the happy path ─────────────────────────────────────────

  it('substitutes fragments and reports how many landed', async () => {
    await index('doc.md', nested);
    const res = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    );
    expect(res.replacements).toBe(2);
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('the word');
    expect(body).not.toContain('teh');
  });

  /**
   * The branch's whole reason for existing: frontmatter and the preamble are
   * text no anchor addresses, so no section-scoped write can reach them.
   */
  it('reaches the FRONTMATTER, which no section-scoped write can address', async () => {
    await index('doc.md', nested, { title: 'Old Title', status: 'draft' });
    await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: 'Old Title', replaceWith: 'New Title' }], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    );
    expect((await pages.read('doc.md')).frontmatter.title).toBe('New Title');
  });

  it('[ac:ac-update-page-z-textedits-podmienia-wys] substitutes over the FULL file — frontmatter and the preamble before the first heading included', async () => {
    const withPreamble = ['Preamble line: teh intro', '', nested].join('\n');
    await index('doc.md', withPreamble, { title: 'teh title' });
    const res = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    );
    // Frontmatter (1) + preamble (1) + two section bodies (2).
    expect(res.replacements).toBe(4);
    const page = await pages.read('doc.md');
    expect(page.frontmatter.title).toBe('the title');
    expect(page.body.slice(0, page.body.indexOf('# Doc'))).toContain('Preamble line: the intro');
    const raw = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');
    expect(raw).not.toContain('teh');
  });

  it('[ac:ac-content-i-textedits-w-update-page-sa] exactly one of body/textEdits describes the content, and expectedHash is required in BOTH modes', async () => {
    await index('doc.md', nested);
    const before = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');

    // Disjoint: both, or neither, is refused.
    const both = await updatePage(
      target,
      { path: 'doc.md', body: 'x', textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(both.code).toBe('INVALID_ARGUMENT');
    const neither = await updatePage(target, { path: 'doc.md', expectedHash: await hashOfPage() }, 'agent', diffDeps()).catch(
      (e) => e,
    );
    expect(neither.code).toBe('INVALID_ARGUMENT');

    // expectedHash missing → refused in the literal mode…
    const literalNoHash = await updatePage(target, { path: 'doc.md', body: 'x' }, 'agent', diffDeps()).catch((e) => e);
    expect(literalNoHash.code).toBe('INVALID_ARGUMENT');
    expect(literalNoHash.message).toMatch(/expectedHash/);
    // …and in the differential mode.
    const diffNoHash = await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }] },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(diffNoHash.code).toBe('INVALID_ARGUMENT');
    expect(diffNoHash.message).toMatch(/expectedHash/);

    expect(await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8')).toBe(before);

    // Exactly one mode with a hash goes through.
    const ok = await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: 'teh', replaceWith: 'the', expectedMatches: 'all' }], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    );
    expect(ok.replacements).toBe(2);
  });

  it('is not idempotent — a replay with a refreshed hash answers FIND_NOT_FOUND', async () => {
    await index('doc.md', nested);
    const edits = [{ find: 'SIBLING BODY', replaceWith: 'SIBLING TEXT' }];
    await updatePage(target, { path: 'doc.md', textEdits: edits, expectedHash: await hashOfPage() }, 'agent', diffDeps());

    const err = await updatePage(
      target,
      { path: 'doc.md', textEdits: edits, expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('FIND_NOT_FOUND');
  });

  it('answers MATCH_COUNT_MISMATCH with anchor + line, never a byte offset', async () => {
    await index('doc.md', nested);
    const err = await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: 'teh', replaceWith: 'the' }], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('MATCH_COUNT_MISMATCH');
    expect(err.details[0].actualMatches).toBe(2);
    expect(err.details[0].positions[0]).toEqual({ anchor: anchorOf('Parent'), line: expect.any(Number) });
  });

  // ── update_page, the inherited guard ────────────────────────────────────

  it('[ac:ac-textedits-gubiacy-anchor-majacy-refer] refuses with ANCHOR_LOSS when a find swallows a CITED anchor comment', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;
    const swallow = body.slice(body.indexOf(`<!-- anchor: ${childOne} -->`), body.indexOf('CHILD ONE BODY'));

    const err = await updatePage(
      target,
      { path: 'doc.md', textEdits: [{ find: swallow, replaceWith: '' }], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);

    expect(err.code).toBe('ANCHOR_LOSS');
    expect(err.details).toEqual([
      { anchor: childOne, headingText: 'Child one', referencedBy: [expect.objectContaining({ page: 'cites.md' })] },
    ]);
    // Refused BEFORE the write — the file must be untouched.
    expect((await pages.read('doc.md')).body).toBe(body);
  });

  it('lets the same write through once the anchor is declared in dropAnchors', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;
    const swallow = body.slice(body.indexOf(`<!-- anchor: ${childOne} -->`), body.indexOf('CHILD ONE BODY'));

    const res = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: swallow, replaceWith: '' }],
        dropAnchors: [childOne],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    );
    expect(res.replacements).toBe(1);
  });

  it('refuses a dropAnchors entry outside every matched fragment', async () => {
    await index('doc.md', nested);
    const err = await updatePage(
      target,
      {
        path: 'doc.md',
        textEdits: [{ find: 'SIBLING BODY', replaceWith: 'X' }],
        dropAnchors: [anchorOf('Child two')],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/matched fragments/);
  });

  // ── update_page, LITERAL (`body`) mode — the same guard, whole-page scope (2.1.6) ──

  /** The page's body with one section's anchor line and heading cut out — a wholesale rewrite that loses it. */
  const withoutSection = (body: string, anchor: string, heading: string): string =>
    body.replace(`<!-- anchor: ${anchor} -->\n`, '').replace(new RegExp(`^#+ ${heading}\n`, 'm'), '');

  it('[ac:ac-update-page-w-trybie-content-na-rooci] literal (`body`) mode on a page root: refuses with ANCHOR_LOSS when the new body loses a CITED anchor', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;

    const err = await updatePage(
      target,
      { path: 'doc.md', body: withoutSection(body, childOne, 'Child one'), expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);

    expect(err.code).toBe('ANCHOR_LOSS');
    expect(err.details).toEqual([
      { anchor: childOne, headingText: 'Child one', referencedBy: [expect.objectContaining({ page: 'cites.md' })] },
    ]);
    expect((await pages.read('doc.md')).body).toBe(body);
  });

  it('[ac:ac-update-page-w-trybie-content-ktorego] literal mode: the same write passes once the anchor is in dropAnchors, and reports it', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;
    const newBody = withoutSection(body, childOne, 'Child one');

    const res = await updatePage(
      target,
      {
        path: 'doc.md',
        body: newBody,
        dropAnchors: [childOne],
        expectedHash: await hashOfPage(),
      },
      'agent',
      diffDeps(),
    );
    expect(res.droppedAnchors).toEqual([childOne]);
    // The page IS written: the cited anchor and its heading are gone from disk.
    const written = (await pages.read('doc.md')).body;
    expect(written).not.toContain(`<!-- anchor: ${childOne} -->`);
    expect(written).not.toMatch(/^### Child one$/m);
    expect(written).toContain('CHILD TWO BODY');
    expect(res.hash).toBe(await hashOfPage());
  });

  it('literal mode: an uncited anchor lost passes and is listed informationally', async () => {
    await index('doc.md', nested);
    const childTwo = anchorOf('Child two');
    const body = (await pages.read('doc.md')).body;

    const res = await updatePage(
      target,
      { path: 'doc.md', body: withoutSection(body, childTwo, 'Child two'), expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    );
    expect(res.droppedAnchors).toEqual([childTwo]);
  });

  it('literal mode: a write that keeps every anchor reports no droppedAnchors', async () => {
    await index('doc.md', nested);
    const body = (await pages.read('doc.md')).body;
    const res = await updatePage(
      target,
      { path: 'doc.md', body: body.replace('SIBLING BODY', 'NEW SIBLING BODY'), expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    );
    expect(res).not.toHaveProperty('droppedAnchors');
  });

  it('literal mode: a body carrying frontmatter.raw is measured below it — YAML never swallows an anchor', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;
    // An unclosed `<!--` in a YAML value would, read as markdown, hide every anchor below it.
    const whole = `---\nnote: "<!-- draft"\n---\n${body}`;

    const res = await updatePage(target, { path: 'doc.md', body: whole, expectedHash: await hashOfPage() }, 'agent', diffDeps());
    expect(res).not.toHaveProperty('droppedAnchors');
  });

  it('literal mode: a dropAnchors entry this page does not have is INVALID_ARGUMENT', async () => {
    await index('doc.md', nested);
    const body = (await pages.read('doc.md')).body;
    const err = await updatePage(
      target,
      { path: 'doc.md', body, dropAnchors: ['zzzzzzzz'], expectedHash: await hashOfPage() },
      'agent',
      diffDeps(),
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/does not have/);
  });

  // ── update_sections, the `edit` action ──────────────────────────────────

  it('substitutes inside the addressed subtree and reports replacements on that row only', async () => {
    await index('doc.md', nested);
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Parent'), action: 'edit', textEdits: [{ find: 'teh', replaceWith: 'the' }] },
          { anchor: anchorOf('Sibling'), action: 'append', content: 'MORE\n' },
        ],
      },
      'agent',
    );
    expect(res.results[0]).toMatchObject({ action: 'edit', replacements: 1 });
    expect(res.results[1]!.replacements).toBeUndefined();
    const body = (await pages.read('doc.md')).body;
    // Scoped to the subtree: `Sibling`'s own "teh" is untouched.
    expect(body).toContain('the word');
    expect(body).toContain('SIBLING BODY, teh again');
  });

  it('refuses content on an edit, and textEdits on any other action', async () => {
    await index('doc.md', nested);
    const withContent = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [{ anchor: anchorOf('Parent'), action: 'edit', content: 'x', textEdits: [{ find: 'a', replaceWith: 'b' }] }],
      },
      'agent',
    ).catch((e) => e);
    expect(withContent.code).toBe('INVALID_ARGUMENT');

    const withEdits = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [{ anchor: anchorOf('Parent'), action: 'replace', content: 'x', textEdits: [{ find: 'a', replaceWith: 'b' }] }],
      },
      'agent',
    ).catch((e) => e);
    expect(withEdits.code).toBe('INVALID_ARGUMENT');
  });

  it('refuses an edit with no textEdits at all', async () => {
    await index('doc.md', nested);
    const err = await updateSections(
      deps(),
      { expectedHash: await hashOfPage(), edits: [{ anchor: anchorOf('Parent'), action: 'edit' }] },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
  });

  /**
   * 2.1.7 — `replace` on the parent claims its OWN body only, so an edit in a
   * subsection lands next to it.
   */
  it('lets an edit in a subsection land next to a replace on the parent', async () => {
    await index('doc.md', nested);
    await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Child one'), action: 'edit', textEdits: [{ find: 'CHILD ONE BODY', replaceWith: 'X' }] },
          { anchor: anchorOf('Parent'), action: 'replace', content: 'FLATTENED\n' },
        ],
      },
      'agent',
    );
    const body = (await pages.read('doc.md')).body;
    expect(body).toContain('FLATTENED');
    expect(body).toContain('### Child one\n\nX');
  });

  /**
   * The mirror of the case above — and since 2.1.x no longer a refusal on the
   * RANGE: the parent's `find` is matched on the page as the caller read it,
   * before the child's `replace` splices, so text this same batch wrote is
   * never visible to it. 'FRESHLY' was not on the page, hence FIND_NOT_FOUND.
   */
  it('never matches an enclosing edit against text another entry of the batch writes', async () => {
    await index('doc.md', nested);
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Child one'), action: 'replace', content: 'FRESHLY WRITTEN\n' },
          { anchor: anchorOf('Parent'), action: 'edit', textEdits: [{ find: 'FRESHLY', replaceWith: 'X' }] },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('FIND_NOT_FOUND');
  });

  it('lets a parent edit on its own intro land alongside a child replace, whatever the order', async () => {
    await index('doc.md', nested);
    const parent = anchorOf('Parent');
    const child = anchorOf('Child one');
    const editEntry = { anchor: parent, action: 'edit' as const, textEdits: [{ find: 'teh word', replaceWith: 'the word' }] };
    const replaceEntry = { anchor: child, action: 'replace' as const, content: '\nNEW CHILD ONE\n' };
    const original = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');

    const res = await updateSections(
      deps(),
      { expectedHash: await hashOfPage(), edits: [editEntry, replaceEntry] },
      'agent',
    );
    expect(res.results[0]).toMatchObject({ anchor: parent, action: 'edit', replacements: 1 });
    const first = await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8');
    expect(first).toContain('the word');
    expect(first).toContain('NEW CHILD ONE');
    expect(first).not.toContain('CHILD ONE BODY');

    await fs.writeFile(path.join(pages.root, 'doc.md'), original);
    await updateSections(
      deps(),
      { expectedHash: await hashOfPage(), edits: [replaceEntry, editEntry] },
      'agent',
    );
    expect(await fs.readFile(path.join(pages.root, 'doc.md'), 'utf-8')).toBe(first);
  });

  it('refuses a parent edit whose find lands in the body a child replace writes', async () => {
    await index('doc.md', nested);
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Child one'), action: 'replace', content: 'X\n' },
          { anchor: anchorOf('Parent'), action: 'edit', textEdits: [{ find: 'CHILD ONE BODY', replaceWith: 'Y' }] },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/own body \(line \d+\) collides with edits\[1\] \(anchor '[a-z0-9]+', edit\) match 'CHILD ONE BODY'/);
    expect(err.hint).toMatch(/write the change into that replace's `content`/);
  });

  it('names every collision of a batch in one refusal', async () => {
    await index('doc.md', nested);
    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [
          { anchor: anchorOf('Child one'), action: 'replace', content: 'X\n' },
          { anchor: anchorOf('Child two'), action: 'delete' },
          {
            anchor: anchorOf('Parent'),
            action: 'edit',
            textEdits: [
              { find: 'CHILD ONE BODY', replaceWith: 'Y' },
              { find: 'CHILD TWO BODY', replaceWith: 'Z' },
            ],
          },
        ],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/replace\) own body \(line \d+\) collides with edits\[2\] \([^)]*\) match 'CHILD ONE BODY'/);
    expect(err.message).toMatch(/delete\) subtree \(line \d+\) collides with edits\[2\] \([^)]*\) match 'CHILD TWO BODY'/);
  });

  it('a substitution that touches no anchor comment drops nothing', async () => {
    await index('doc.md', nested);
    await citeWithTag(anchorOf('Child one'));
    const res = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [{ anchor: anchorOf('Parent'), action: 'edit', textEdits: [{ find: 'CHILD ONE BODY', replaceWith: 'X' }] }],
      },
      'agent',
    );
    expect(res.results[0]!.droppedAnchors).toEqual([]);
  });

  it('refuses with ANCHOR_LOSS when an edit swallows a cited descendant anchor', async () => {
    await index('doc.md', nested);
    const childOne = anchorOf('Child one');
    await citeWithTag(childOne);
    const body = (await pages.read('doc.md')).body;
    const swallow = body.slice(body.indexOf(`<!-- anchor: ${childOne} -->`), body.indexOf('CHILD ONE BODY'));

    const err = await updateSections(
      deps(),
      {
        expectedHash: await hashOfPage(),
        edits: [{ anchor: anchorOf('Parent'), action: 'edit', textEdits: [{ find: swallow, replaceWith: '' }] }],
      },
      'agent',
    ).catch((e) => e);
    expect(err.code).toBe('ANCHOR_LOSS');
    expect(err.details[0].anchor).toBe(childOne);
  });

  it('an edit costs the WHOLE batch its idempotence — the replay refuses transactionally', async () => {
    await index('doc.md', nested);
    const edits = [
      { anchor: anchorOf('Parent'), action: 'edit' as const, textEdits: [{ find: 'teh', replaceWith: 'the' }] },
      { anchor: anchorOf('Sibling'), action: 'replace' as const, content: 'REPLACED\n' },
    ];
    await updateSections(deps(), { expectedHash: await hashOfPage(), edits }, 'agent');
    const after = (await pages.read('doc.md')).body;

    const err = await updateSections(deps(), { expectedHash: await hashOfPage(), edits }, 'agent').catch((e) => e);
    expect(err.code).toBe('FIND_NOT_FOUND');
    // All or nothing: the `replace` half did not land either.
    expect((await pages.read('doc.md')).body).toBe(after);
  });
});


/**
 * 0.2.77 — a page move performed BY THE APPLICATION.
 *
 * 0.2.78 wired the triggers — the sidebar's Rename, the `move_page` tool and
 * `POST /api/pages/:rootId/move` — but what is settled HERE is still the
 * SEQUENCE, and the argument checks, because all three arrive through this one
 * function and a rule proven per-channel is a rule three renderings can drift on.
 */
describe('movePage — the application\'s own move', () => {
  let cwd: string;
  let pages: PagesService;
  let target: PageWriteTarget;
  let links: PagesLinkIndexerService;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-move-page-'));
    pages = await rigPages(cwd);
    target = { pages, writer: null };
    links = new PagesLinkIndexerService(new Map([['pages', pages]]), { broadcast: () => {} } as never);
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-przeniesienie-strony-wykonane-przez-a] moves the page and rewrites @a.md to @b.md across the root, with both paths given outright', async () => {
    const a = await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await createPage(target, { path: 'one.md', content: '# One\n\ncites @a.md\n' }, 'user');
    await createPage(target, { path: 'two.md', content: '# Two\n\nalso [x](a.md)\n' }, 'user');
    await links.indexAll();

    const res = await movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user', (rootId, from, to, actor) =>
      links.renameSync(rootId, from, to, actor),
    );

    expect(res.path).toBe('b.md');
    expect(await pages.exists('a.md')).toBe(false);
    expect(await pages.exists('b.md')).toBe(true);

    /**
     * No 500 ms window was waited out and no `unlink`+`add` pair was correlated:
     * the primitive handed rename-sync both paths directly, so the propagation is
     * a consequence of the move rather than a guess about it. The move also
     * SUPPRESSES its own events, so nothing it produced could reach a pairing
     * heuristic even if one existed.
     */
    expect(await fs.readFile(path.join(pages.root, 'one.md'), 'utf-8')).toContain('@b.md');
    expect(await fs.readFile(path.join(pages.root, 'two.md'), 'utf-8')).toContain('[x](b.md)');
  });

  it('refuses an occupied destination as PAGE_EXISTS, leaving both files untouched', async () => {
    const a = await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await createPage(target, { path: 'b.md', content: '# B' }, 'user');

    await expect(
      movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user'),
    ).rejects.toMatchObject({ code: 'PAGE_EXISTS' });
    expect(await fs.readFile(path.join(pages.root, 'a.md'), 'utf-8')).toContain('# A');
    expect(await fs.readFile(path.join(pages.root, 'b.md'), 'utf-8')).toContain('# B');
  });

  it('reports a stale source hash as PAGE_CONFLICT, the same refusal a write gives', async () => {
    await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await expect(
      movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: 'f'.repeat(64) }, 'user'),
    ).rejects.toMatchObject({ code: 'PAGE_CONFLICT' });
    expect(await pages.exists('a.md')).toBe(true);
  });

  it('[ac:ac-powtorzone-wywolanie-move-page-z-tymi] answers NOT_FOUND on a replay — the delete class, not the replace class', async () => {
    /**
     * 0.2.78. The distinction this asserts is between two refusals that a
     * careless mapping puts in one bucket, because both arrive as an addressing
     * failure from the primitive.
     *
     * A replayed move is a REQUEST THAT WAS FINE and a world that has moved on:
     * the first call succeeded and took the source with it. Reporting that as
     * `INVALID_ARGUMENT` tells a client retrying after a timeout that its
     * arguments are wrong — sending it to fix a path that was never broken,
     * instead of to conclude that its work already landed. `NOT_FOUND` is the
     * only answer that lets it tell the two apart.
     */
    const a = await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user');
    await expect(
      movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // The first call's result stands: a failed replay undoes nothing.
    expect(await pages.exists('b.md')).toBe(true);
  });

  it('refuses a destination outside the root as INVALID_ARGUMENT — this one IS about the request', async () => {
    // The mirror of the case above, and the reason the two cannot share a code:
    // no state of the world makes `../escaped.md` a valid destination, so the
    // repair is in the request and a retry is pointless.
    const a = await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await expect(
      movePage(target, 'pages', { from: 'a.md', to: '../escaped.md', expectedHash: a.hash }, 'user'),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(await pages.exists('a.md')).toBe(true);
  });

  it.each([
    ['from', { from: '', to: 'b.md', expectedHash: 'x' }],
    ['to', { from: 'a.md', to: '', expectedHash: 'x' }],
    ['expectedHash', { from: 'a.md', to: 'b.md', expectedHash: '' }],
  ])('refuses a missing %s as INVALID_ARGUMENT, in the operation rather than per channel', async (_field, input) => {
    /**
     * Each of these used to be reported as something else, and each wrong answer
     * sent the caller somewhere useless. An empty `from` reached `readRaw('')`,
     * found nothing and came back `NOT_FOUND` — "your work already landed" to
     * someone who omitted a field. An empty `expectedHash` reached the
     * primitive's comparison and came back `PAGE_CONFLICT` — "your copy is
     * stale" to someone who never claimed to hold one.
     */
    await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    await expect(movePage(target, 'pages', input, 'user')).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    expect(await pages.exists('a.md')).toBe(true);
    expect(await pages.exists('b.md')).toBe(false);
  });

  it('reports a failed citation propagation WITHOUT failing the move that already committed', async () => {
    /**
     * The propagation runs after the commit point. It can throw for reasons that
     * have nothing to do with this move — a page-links projection marked stale
     * refuses before its first write — and letting that reach the caller would
     * report a move that HAPPENED as a move that failed: the file is at its new
     * path, the client is handed an error, and every consequence of success is
     * skipped. The route the reader is on stays at the old address, which now
     * 404s, and the tree never learns the page exists elsewhere.
     */
    const a = await createPage(target, { path: 'a.md', content: '# A' }, 'user');
    const res = await movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user', async () => {
      throw new DomainError('INDEX_STALE', 'the page-links projection is stale');
    });

    expect(res.path).toBe('b.md');
    expect(await pages.exists('b.md')).toBe(true);
    // The failure is told, not swallowed — it is news about the citations.
    expect(res.citationSync.rewritten).toEqual([]);
    expect(res.citationSync.error).toContain('stale');
  });

  it('leaves the hash untouched — the content is never re-serialized', async () => {
    /**
     * The claim that makes a move different from every other write in this file:
     * the format adapter does not run. The bytes are relocated by rename, so a
     * hash that CHANGED would mean something had round-tripped the content
     * through gray-matter on the way — silently reflowing frontmatter the caller
     * never asked to touch.
     */
    const created = await createPage(target, { path: 'a.md', content: '# A\n\nbody\n' }, 'user');
    const res = await movePage(target, 'pages', { from: 'a.md', to: 'moved.md', expectedHash: created.hash }, 'user');
    expect(res.hash).toBe(created.hash);
  });
});


/**
 * 2.1.27 — the four page writes refuse exactly as their records list it
 * (`create-page`, `update-page`, `move-page`, `delete-page`). Each refusal is
 * raised by the operation, so every channel inherits it; nothing a refusal
 * touches is written.
 */
describe('page write refusals as the records list them (2.1.27)', () => {
  let cwd: string;
  let pages: PagesService;
  let target: PageWriteTarget;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-page-refusals-'));
    // The rig's root is `<cwd>/pages`, so `../x.md` is a real place on disk: `<cwd>/x.md`.
    pages = await rigPages(cwd);
    target = { pages, writer: null };
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const outside = (rel: string) => fs.access(path.join(cwd, rel)).then(() => true, () => false);

  it('[entity:create-page] an empty path is VALIDATION; a path leaving the root is INVALID_ARGUMENT and writes nothing', async () => {
    await expect(createPage(target, { path: '', content: '# X' }, 'user')).rejects.toMatchObject({ code: 'VALIDATION' });
    const err = await createPage(target, { path: '../escaped.md', content: '# X' }, 'user').catch((e) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toMatch(/escapes/);
    expect(await outside('escaped.md')).toBe(false);
  });

  it('[entity:create-page] an occupied path is PAGE_EXISTS, not an overwrite; no content gives the titled template', async () => {
    await createPage(target, { path: 'a.md', content: '# A\n' }, 'user');
    await expect(createPage(target, { path: 'a.md', content: '# B\n' }, 'user')).rejects.toMatchObject({ code: 'PAGE_EXISTS' });
    const kept = await fs.readFile(path.join(pages.root, 'a.md'), 'utf-8');
    expect(kept).toContain('# A');
    expect(kept).not.toContain('# B');
    const tpl = await createPage(target, { path: 'b.md', title: 'Bee' }, 'user');
    expect(tpl.content).toMatch(/title: Bee/);
  });

  it('[entity:update-page] an empty path is VALIDATION; a path leaving the root is INVALID_ARGUMENT in both modes and writes nothing', async () => {
    await expect(updatePage(target, { path: '', body: 'x', expectedHash: NO_PRIOR_STATE }, 'user')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await fs.writeFile(path.join(cwd, 'victim.md'), 'outside the root\n');
    for (const input of [
      { path: '../victim.md', body: 'overwritten', expectedHash: NO_PRIOR_STATE },
      { path: '../victim.md', textEdits: [{ find: 'outside', replaceWith: 'inside' }], expectedHash: NO_PRIOR_STATE },
    ]) {
      const err = await updatePage(target, input, 'user').catch((e) => e);
      expect(err.code).toBe('INVALID_ARGUMENT');
    }
    expect(await fs.readFile(path.join(cwd, 'victim.md'), 'utf-8')).toBe('outside the root\n');
  });

  it('[entity:update-page] missing expectedHash, body+textEdits, neither, frontmatter beside textEdits → INVALID_ARGUMENT; a mismatched hash → PAGE_CONFLICT carrying the current hash', async () => {
    const created = await createPage(target, { path: 'a.md', content: '# A\n\nbody\n' }, 'user');
    const codeOf = (input: Record<string, unknown>) =>
      updatePage(target, { path: 'a.md', ...input } as never, 'user').then(() => 'OK', (e: { code: string }) => e.code);
    expect(await codeOf({ body: 'x' })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ body: 'x', textEdits: [{ find: 'body', replaceWith: 'b' }], expectedHash: created.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ expectedHash: created.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ textEdits: [{ find: 'body', replaceWith: 'b' }], frontmatter: { t: 1 }, expectedHash: created.hash })).toBe(
      'INVALID_ARGUMENT',
    );
    const stale = await updatePage(target, { path: 'a.md', body: 'x', expectedHash: 'f'.repeat(64) }, 'user').catch((e) => e);
    expect(stale.code).toBe('PAGE_CONFLICT');
    expect(stale.currentHash).toBe(created.hash);
    expect(await fs.readFile(path.join(pages.root, 'a.md'), 'utf-8')).toBe(created.content);
  });

  it('[entity:delete-page] an empty path is VALIDATION; a page already gone is a success with deleted: false', async () => {
    await expect(deletePage(target, { path: '' }, 'user')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await deletePage(target, { path: 'never.md' }, 'user')).toEqual({ ok: true, deleted: false });
  });

  it('[entity:delete-page] PAGE_CONFLICT only when the caller passed a hash — the guard is optional', async () => {
    const a = await createPage(target, { path: 'a.md', content: '# A\n' }, 'user');
    const err = await deletePage(target, { path: 'a.md', expectedHash: 'f'.repeat(64) }, 'user').catch((e) => e);
    expect(err.code).toBe('PAGE_CONFLICT');
    expect(err.currentHash).toBe(a.hash);
    expect(await pages.exists('a.md')).toBe(true);
    // No hash at all: no guard, the delete goes through.
    expect(await deletePage(target, { path: 'a.md' }, 'user')).toEqual({ ok: true, deleted: true });
    expect(await pages.exists('a.md')).toBe(false);
  });

  it('[entity:move-page] outside the root and into another root → INVALID_ARGUMENT; empty from/to and a missing expectedHash → INVALID_ARGUMENT; nothing moves', async () => {
    const a = await createPage(target, { path: 'a.md', content: '# A\n' }, 'user');
    await fs.mkdir(path.join(cwd, 'other-root'), { recursive: true });
    const codeOf = (input: { from: string; to: string; expectedHash: string }) =>
      movePage(target, 'pages', input, 'user').then(() => 'OK', (e: { code: string }) => e.code);
    expect(await codeOf({ from: 'a.md', to: '../escaped.md', expectedHash: a.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ from: '../outside.md', to: 'b.md', expectedHash: a.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ from: 'a.md', to: '../other-root/a.md', expectedHash: a.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ from: '', to: 'b.md', expectedHash: a.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ from: 'a.md', to: '', expectedHash: a.hash })).toBe('INVALID_ARGUMENT');
    expect(await codeOf({ from: 'a.md', to: 'b.md', expectedHash: '' })).toBe('INVALID_ARGUMENT');
    expect(await pages.exists('a.md')).toBe(true);
    expect(await outside('escaped.md')).toBe(false);
    expect(await outside('other-root/a.md')).toBe(false);
  });

  it('[entity:move-page] a root without a record store → NOT_IMPLEMENTED', async () => {
    const storeless: PageWriteTarget = { pages: new PagesService(pages.root, 'pages', 'pages'), writer: null };
    await expect(movePage(storeless, 'pages', { from: 'a.md', to: 'b.md', expectedHash: 'x' }, 'user')).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });

  it('[entity:move-page] a stale source hash → PAGE_CONFLICT; an occupied destination → PAGE_EXISTS; both files untouched', async () => {
    const a = await createPage(target, { path: 'a.md', content: '# A\n' }, 'user');
    await createPage(target, { path: 'b.md', content: '# B\n' }, 'user');
    await expect(movePage(target, 'pages', { from: 'a.md', to: 'c.md', expectedHash: 'f'.repeat(64) }, 'user')).rejects.toMatchObject({
      code: 'PAGE_CONFLICT',
      currentHash: a.hash,
    });
    await expect(movePage(target, 'pages', { from: 'a.md', to: 'b.md', expectedHash: a.hash }, 'user')).rejects.toMatchObject({
      code: 'PAGE_EXISTS',
    });
    expect(await fs.readFile(path.join(pages.root, 'a.md'), 'utf-8')).toBe(a.content);
    expect(await fs.readFile(path.join(pages.root, 'b.md'), 'utf-8')).toContain('# B');
  });

  it('[entity:move-page] a missing source → NOT_FOUND whose navigation lists the roots with a facade', async () => {
    const err = await movePage(
      target,
      'pages',
      { from: 'gone.md', to: 'b.md', expectedHash: 'f'.repeat(64) },
      'user',
      undefined,
      () => ['pages', 'skills'],
    ).catch((e) => e);
    expect(err.code).toBe('NOT_FOUND');
    expect(err.hint).toContain('roots in this project: pages, skills');
  });
});
