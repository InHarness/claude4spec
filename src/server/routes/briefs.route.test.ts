import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { MarkdownFileStore } from '../services/pages.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { artifactSource, boundWriter } from '../fs/sources.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { PagesFrontmatterIndexer } from '../services/pages-frontmatter-indexer.js';
import { ChatService } from '../services/chat.js';
import { BriefService } from '../services/brief.js';
import { DomainError } from '../services/tags.js';
import { briefsRouter } from './briefs.js';
import { errorHandler } from './errors.js';
import { systemRootId } from '../../shared/root-kinds.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { accessDenied } from '../access/access-denied.js';
import type { BriefCreateRequest, BriefOrigin, BriefResponse } from '../../shared/entities.js';

const fakeWs = { broadcast: () => {} } as unknown as WsEmitter;

/** The attached specification of the rig: `shop-spec`, released `r1` < `r2` < `r3`. */
const RELEASED = ['r1', 'r2', 'r3'];

/**
 * A stand-in for M64's `validateBriefOrigin` (tested against the real gate in
 * `spec-project-reads.test.ts`): releases:read toward the spec (2.2.8:
 * `ACCESS_DENIED` otherwise), released ends, the order.
 */
function originValidator(origin: BriefOrigin): void {
  if (origin.spec !== 'shop-spec') throw accessDenied({ level: 2, cell: 'releases:read', target: origin.spec });
  const to = RELEASED.indexOf(origin.to);
  if (to < 0) throw new DomainError('RELEASE_NOT_FOUND', `release '${origin.to}' not found`);
  if (origin.from === null) return;
  const from = RELEASED.indexOf(origin.from);
  if (from < 0) throw new DomainError('RELEASE_NOT_FOUND', `release '${origin.from}' not found`);
  if (from > to) throw new DomainError('BRIEF_WINDOW_REVERSED', 'from is later than to');
}

const ORIGIN = { specProjectId: 'shop-spec', fromReleaseName: 'r1', toReleaseName: 'r2' };

/**
 * `POST /api/briefs` — the one brief-specific creation endpoint left outside the
 * M36 artifact family. Its response is a full `BriefResponse`, whose
 * `threads[0]` is the editorial thread minted alongside the file; the UI
 * create-brief dialog (`CreateBriefDialog`) reads that id from there. There is
 * no separate field carrying it. `c4s create-brief` takes only `path` and
 * `hash`; `runAgent` no longer creates briefs (2.1.151).
 *
 * 2.1.121 (M21 `evyvs198`, `m21srvct`): the request carries an optional
 * `origin`; with it the brief comes from a window of released releases of an
 * attached specification, without it from a conversation.
 */
describe('briefsRouter — POST /api/briefs', () => {
  let cwd: string;
  let db: Database.Database;
  let app: express.Express;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-briefs-route-test-'));
    db = new Database(':memory:');
    runMigrations(db);

    const briefsPages = new MarkdownFileStore({ cwd, dir: 'briefs', rootId: systemRootId('briefs'), kind: 'briefs' });
    await briefsPages.ensureRoot();
    const watchRuntime = new FileWatchRuntime({ fsEvents: false });
    const scoped = watchRuntime.scoped('context:test');
    watchRuntime.mountSource({ source: artifactSource('brief'), dir: briefsPages.root, scope: 'context:test' });
    const briefsSerializer = new FileSerializer(briefsPages);
    const pageVersions = new FileVersionService(db, briefsSerializer);
    const frontmatterIndexer = new PagesFrontmatterIndexer(
      new Map([[systemRootId('briefs'), briefsPages]]),
      fakeWs,
    );
    const chatService = new ChatService(db);
    const briefService = new BriefService({
      briefsPages,
      briefsWatcher: boundWriter(scoped, artifactSource('brief')),
      briefsSerializer,
      pageVersions,
      chatService,
      originValidator,
      frontmatterIndexer,
      ws: fakeWs,
    });

    app = express()
      .use(express.json())
      .use('/api/briefs', briefsRouter(briefService, chatService))
      .use(errorHandler);
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('answers with a full BriefResponse whose threads[0] is the initial thread', async () => {
    const res = await request(app).post('/api/briefs').send({ origin: ORIGIN });

    expect(res.status).toBe(200);
    const brief = res.body.data;
    expect(brief).toMatchObject({
      path: 'r1-to-r2.md',
      frontmatter: expect.objectContaining({ origin: { spec: 'shop-spec', from: 'r1', to: 'r2' } }),
      body: expect.any(String),
      content: expect.any(String),
      hash: expect.any(String),
    });
    // The shape the UI create-brief dialog (CreateBriefDialog) reads — a top-level thread, not a bare id field.
    expect(Array.isArray(brief.threads)).toBe(true);
    expect(brief.threads).toHaveLength(1);
    expect(brief.threads[0].id).toEqual(expect.any(String));
    expect(brief.threads[0].title).toBe('Brief: r1 → r2');
    expect(brief).not.toHaveProperty('initialThreadId');
    expect(brief).not.toHaveProperty('briefPath');
  });

  /**
   * 2.1.121: an empty body is a brief from a conversation — no `origin`, no
   * window to validate, the file named `brief-{date}`.
   */
  it('[ac:ac-post-api-briefs-przyjmuje-opcjonalne-po] accepts an empty body — a brief without origin', async () => {
    const res = await request(app).post('/api/briefs').send({});

    expect(res.status).toBe(200);
    expect(res.body.data.path).toMatch(/^brief-\d{4}-\d{2}-\d{2}\.md$/);
    expect(res.body.data.frontmatter).not.toHaveProperty('origin');
    expect(res.body.data.frontmatter).not.toHaveProperty('from_release');
    expect(res.body.data.frontmatter).not.toHaveProperty('to_release');
    expect(res.body.data.threads[0].title).toBe(`Brief: ${res.body.data.path}`);
  });

  /**
   * 0.2.94 — the second way a brief is born: the caller already wrote it. The
   * body is stored verbatim, the initial thread is opened all the same (it is
   * the `brief-detail` shell's anchor), and no turn runs.
   */
  it('stores a supplied `content` verbatim and still mints the initial thread', async () => {
    const content = '# Drift on X\n\n## What the spec says\n\n`a | b` — verbatim.\n';
    const res = await request(app).post('/api/briefs').send({ content });

    expect(res.status).toBe(200);
    expect(res.body.data.body).toBe(content);
    expect(res.body.data.content).toContain(content);
    expect(res.body.data.frontmatter).not.toHaveProperty('origin');
    expect(res.body.data.threads).toHaveLength(1);
    // The thread is an anchor, not a request to write: nothing was said in it.
    expect(res.body.data.threads[0].id).toEqual(expect.any(String));
  });

  it('rejects a blank `content` with VALIDATION and writes no brief', async () => {
    const before = await fs.readdir(path.join(cwd, 'briefs'));
    const res = await request(app).post('/api/briefs').send({ content: '   \n' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    await expect(fs.readdir(path.join(cwd, 'briefs'))).resolves.toEqual(before);
  });

  it('rejects a non-string `content` with VALIDATION', async () => {
    const res = await request(app).post('/api/briefs').send({ content: 42 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('[ac:ac-frontmatter-briefu-nie-ma-wartosci-st] rejects an origin without `toReleaseName`, or an origin that is not an object, with VALIDATION', async () => {
    for (const body of [
      { origin: { specProjectId: 'shop-spec', fromReleaseName: 'r1', toReleaseName: null } },
      { origin: { specProjectId: 'shop-spec', fromReleaseName: 'r1' } },
      { origin: 'shop-spec' },
      { origin: ['shop-spec'] },
    ]) {
      const res = await request(app).post('/api/briefs').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
  });

  it('[ac:ac-generate-brief-z-od-pozniejszym-niz-d] refuses `from` later than `to` with BRIEF_WINDOW_REVERSED, an end outside the released releases with RELEASE_NOT_FOUND, a spec without releases:read with ACCESS_DENIED 403 — before any file is written', async () => {
    const before = await fs.readdir(path.join(cwd, 'briefs'));
    for (const [origin, status, code] of [
      [{ ...ORIGIN, fromReleaseName: 'r3', toReleaseName: 'r1' }, 400, 'BRIEF_WINDOW_REVERSED'],
      [{ ...ORIGIN, toReleaseName: 'r9' }, 404, 'RELEASE_NOT_FOUND'],
      [{ ...ORIGIN, specProjectId: 'other-spec' }, 403, 'ACCESS_DENIED'],
    ] as Array<[BriefCreateRequest['origin'], number, string]>) {
      const res = await request(app).post('/api/briefs').send({ origin });
      expect(res.status, code).toBe(status);
      expect(res.body.error.code).toBe(code);
    }
    await expect(fs.readdir(path.join(cwd, 'briefs'))).resolves.toEqual(before);
  });

  /**
   * 2.1.27 — `post-api-briefs` (tag `m21`): the request DTO is
   * `brief-create-request`, the 200 response DTO is `brief-response`, and the
   * route — not `create_brief` — opens the initial thread: top-level, no turn.
   */
  it('[entity:post-api-briefs] [ac:ac-post-api-briefs-tworzy-brief-dla-trzech] POST /api/briefs takes a BriefCreateRequest and answers 200 with a BriefResponse; it composes the file write with a top-level initial thread (context_type brief, no parent, no turn) listed first; 400 VALIDATION for an origin with no end or blank content, 400 BRIEF_SAME_RELEASE for equal ends', async () => {
    const payload: BriefCreateRequest = { origin: ORIGIN, content: '# Drift\n' };
    const res = await request(app).post('/api/briefs').send(payload);

    expect(res.status).toBe(200);
    const data: BriefResponse = res.body.data;
    // The response DTO's fields, all of them and nothing else (no bare thread id).
    expect(Object.keys(data).sort()).toEqual(['body', 'content', 'frontmatter', 'hash', 'path', 'threads']);
    expect(data.body).toBe('# Drift\n');
    expect(data.frontmatter).toMatchObject({
      type: 'brief',
      origin: { spec: 'shop-spec', from: 'r1', to: 'r2' },
      implemented: false,
    });

    // The initial thread: one brief thread, top-level, and nothing said in it.
    const rows = db
      .prepare('SELECT id, context_type, parent_thread_id FROM chat_thread WHERE brief_path = ?')
      .all(data.path) as Array<{ id: string; context_type: string; parent_thread_id: string | null }>;
    expect(rows).toHaveLength(1);
    const initial = rows[0]!;
    expect(initial).toMatchObject({ context_type: 'codebase_chat', parent_thread_id: null });
    expect(data.threads.map((t) => t.id)).toEqual([initial.id]);
    expect(data.threads[0]?.contextType).toBe('codebase_chat');
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = ?').get(initial.id) as { n: number }).n,
    ).toBe(0);

    // Re-created under the same path, the NEW initial thread leads the list.
    await fs.rm(path.join(cwd, 'briefs', data.path));
    const again = await request(app).post('/api/briefs').send(payload);
    expect(again.status).toBe(200);
    const againData: BriefResponse = again.body.data;
    expect(againData.path).toBe(data.path);
    expect(againData.threads).toHaveLength(2);
    expect(againData.threads[0]?.id).not.toBe(initial.id);
    expect(againData.threads[1]?.id).toBe(initial.id);

    // A window from the beginning of the specification is legal too.
    const initialBrief = await request(app).post('/api/briefs').send({ origin: { ...ORIGIN, fromReleaseName: null } });
    expect(initialBrief.status).toBe(200);
    expect(initialBrief.body.data.path).toBe('initial-to-r2.md');
    expect(initialBrief.body.data.threads[0].title).toBe('Initial brief: r2');

    for (const [body, code] of [
      [{ origin: { ...ORIGIN, toReleaseName: null } }, 'VALIDATION'],
      [{ content: '  \n' }, 'VALIDATION'],
      [{ origin: { ...ORIGIN, toReleaseName: 'r1' } }, 'BRIEF_SAME_RELEASE'],
    ] as unknown as Array<[BriefCreateRequest, string]>) {
      const bad = await request(app).post('/api/briefs').send(body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expect(bad.body.error.code).toBe(code);
    }
  });

  it('rejects from === to with BRIEF_SAME_RELEASE', async () => {
    const res = await request(app)
      .post('/api/briefs')
      .send({ origin: { ...ORIGIN, fromReleaseName: 'r1', toReleaseName: 'r1' } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BRIEF_SAME_RELEASE');
  });
});
