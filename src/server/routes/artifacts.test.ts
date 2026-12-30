import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, expectTypeOf, beforeEach, afterEach, vi } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { runMigrations } from '../db/migrate.js';
import { MarkdownFileStore } from '../services/pages.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { artifactSource, boundWriter } from '../fs/sources.js';
import { FileSerializer, fileBodyOf } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { PagesFrontmatterIndexer } from '../services/pages-frontmatter-indexer.js';
import { ChatService } from '../services/chat.js';
import { BriefService } from '../services/brief.js';
import { PatchService } from '../services/patch.js';
import { PlanService } from '../services/plan.js';
import {
  artifactsRouter,
  assertFrontmatterCompanions,
  assertFrontmatterKeysAndValues,
} from './artifacts.js';
import { chatArtifactDescriptors } from '../services/chat-artifacts.js';
import { errorHandler } from './errors.js';
import {
  fieldDomainValues,
  headerContractOf,
  predecessorFieldsOf,
  systemRootId,
  type HeaderContract,
} from '../../shared/root-kinds.js';
import type { ReleaseService } from '../services/release.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { ArtifactFrontmatterUpdateRequest, ArtifactListItem } from '../../shared/entities.js';
import { expectPatchOperationRecord } from '../../../tests/helpers/patch-tool-records.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { runAgent, AgentError } from '../../core/agent/run-agent.js';
import { markBriefImplemented } from '../../core/agent/mark-brief-implemented.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { toBriefListItemView } from '../../client/lib/briefs-api.js';
import { createPatch } from '../services/patch-write.js';

const fakeWs = { broadcast: () => {} } as unknown as WsEmitter;
/** Release names in creation order (index = rank); tests that need ranks set it. */
let releasesInCreationOrder: string[] = [];
const fakeReleaseService = {
  releaseRankByName: () => new Map(releasesInCreationOrder.map((name, i) => [name, i])),
} as unknown as ReleaseService;

describe('artifactsRouter — /api/artifacts/:kind/*', () => {
  let cwd: string;
  let db: Database.Database;
  let app: express.Express;
  let briefsSerializer: FileSerializer;
  let patchesSerializer: FileSerializer;
  let pageVersions: FileVersionService;
  let frontmatterIndexer: PagesFrontmatterIndexer;
  let plans: PlanService;
  let briefs: BriefService;
  let patches: PatchService;
  /** What the frontmatter indexer broadcast (its artifact-change events included). */
  let indexerEvents: Array<{ kind: string; path?: string }>;

  const briefsDir = 'briefs';
  const patchesDir = 'patches';
  const plansDir = 'plans';

  async function writeArtifact(
    kind: 'brief' | 'patch',
    relPath: string,
    frontmatter: Record<string, unknown>,
    body: string,
  ): Promise<void> {
    const dir = kind === 'brief' ? briefsDir : patchesDir;
    const rootId = kind === 'brief' ? systemRootId('briefs') : systemRootId('patches');
    const serializer = kind === 'brief' ? briefsSerializer : patchesSerializer;
    const abs = path.join(cwd, dir, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, matter.stringify(body, frontmatter), 'utf-8');
    await frontmatterIndexer.indexPage(rootId, relPath);
    await pageVersions.recordVersion(relPath, 'create', 'filesystem', undefined, serializer, rootId);
  }

  beforeEach(async () => {
    releasesInCreationOrder = [];
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-artifacts-test-'));
    db = new Database(':memory:');
    runMigrations(db);

    const briefsPages = new MarkdownFileStore({ cwd, dir: briefsDir, rootId: systemRootId('briefs'), kind: 'briefs' });
    await briefsPages.ensureRoot();
    const patchesPages = new MarkdownFileStore({ cwd, dir: patchesDir, rootId: systemRootId('patches'), kind: 'patches' });
    await patchesPages.ensureRoot();
    const plansPages = new MarkdownFileStore({ cwd, dir: plansDir, rootId: systemRootId('plans'), kind: 'plans' });
    await plansPages.ensureRoot();
    const watchRuntime = new FileWatchRuntime({ fsEvents: false });
    const scoped = watchRuntime.scoped('context:test');
    for (const [kind, svc] of [['brief', briefsPages], ['patch', patchesPages], ['plan', plansPages]] as const) {
      watchRuntime.mountSource({ source: artifactSource(kind), dir: svc.root, scope: 'context:test' });
    }
    const briefsWatcher = boundWriter(scoped, artifactSource('brief'));
    const patchesWatcher = boundWriter(scoped, artifactSource('patch'));
    const plansWatcher = boundWriter(scoped, artifactSource('plan'));
    briefsSerializer = new FileSerializer(briefsPages);
    patchesSerializer = new FileSerializer(patchesPages);
    const plansSerializer = new FileSerializer(plansPages);
    pageVersions = new FileVersionService(db, briefsSerializer);
    const frontmatterRoots = new Map([
      [systemRootId('briefs'), briefsPages],
      [systemRootId('patches'), patchesPages],
      [systemRootId('plans'), plansPages],
    ]);
    indexerEvents = [];
    frontmatterIndexer = new PagesFrontmatterIndexer(
      frontmatterRoots,
      { broadcast: (e: { kind: string; path?: string }) => void indexerEvents.push(e) } as unknown as WsEmitter,
      new Map([
        [systemRootId('briefs'), 'briefs:changed'],
        [systemRootId('patches'), 'patches:changed'],
        [systemRootId('plans'), 'plans:changed'],
      ] as const),
    );
    const chatService = new ChatService(db);

    const briefService = new BriefService({
      briefsPages,
      briefsWatcher,
      briefsSerializer,
      pageVersions,
      chatService,
      releaseService: fakeReleaseService,
      frontmatterIndexer,
      ws: fakeWs,
    });
    const patchService = new PatchService({
      patchesPages,
      patchesWatcher,
      patchesSerializer,
      pageVersions,
      chatService,
      frontmatterIndexer,
      // 2.1.121 (M23 `m23rel01`): the releases a patch's `release` resolves among.
      releaseNames: () => new Set(['v1', 'v2']),
    });
    const planService = new PlanService({
      plansPages,
      plansWatcher,
      plansSerializer,
      pageVersions,
      chatService,
      frontmatterIndexer,
      ws: fakeWs,
    });
    plans = planService;
    briefs = briefService;
    patches = patchService;

    app = express()
      // The production body limit (src/server/index.ts): the editor's Save sends
      // the WHOLE file, and the 2.1.48 fixtures are longer than express's 100kb
      // default — under it a Save would be a 400 `entity.too.large`, not the route.
      .use(express.json({ limit: '2mb' }))
      .use(
        '/api/artifacts',
        artifactsRouter({ brief: briefService, patch: patchService, plan: planService, pageVersions, chat: chatService }),
      )
      .use(errorHandler);
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('404s an unknown :kind with UNKNOWN_ARTIFACT_KIND', async () => {
    const res = await request(app).get('/api/artifacts/bogus');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('UNKNOWN_ARTIFACT_KIND');
  });

  it('[ac:ac-przy-odrzuconej-zmianie-immutable-pol] [ac:ac-immutable-field-jest-kodem-wspolnym-w] a refused immutable-field change names the field in the message; the code is the shared IMMUTABLE_FIELD for every kind (brief, patch, plan)', async () => {
    await writeArtifact(
      'brief',
      'v1-to-v2.md',
      { type: 'brief', origin: { spec: 'spec-a', from: 'v1', to: 'v2' }, generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
      '# Brief\n',
    );
    await writeArtifact(
      'patch',
      'v1-to-v2-drift.md',
      { type: 'patch', release: 'v2', patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z', created_by: 'implementer', applied: false },
      '# Patch — drift\n',
    );
    const planPath = (await plans.create({ title: 'Guarded', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;

    const briefRoots = await request(app)
      .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
      .send({ frontmatter: { roots: ['docs'] } });
    const patchBrief = await request(app)
      .patch('/api/artifacts/patch/v1-to-v2-drift.md/frontmatter')
      .send({ frontmatter: { release: 'v3' } });
    const planCreatedAt = await request(app)
      .patch(`/api/artifacts/plan/${planPath}/frontmatter`)
      .send({ frontmatter: { created_at: '2030-01-01T00:00:00.000Z' } });
    const detail = await request(app).get('/api/artifacts/brief/v1-to-v2.md');
    const briefContent = await request(app)
      .put('/api/artifacts/brief/v1-to-v2.md/content')
      .send({
        content: detail.body.data.content.replace('to: v2', 'to: v3'),
        expectedHash: detail.body.data.hash,
      });

    const refusals = [
      [briefRoots, 'roots'],
      [patchBrief, 'release'],
      [planCreatedAt, 'created_at'],
      [briefContent, 'origin'],
    ] as const;
    for (const [res, field] of refusals) {
      expect(res.status, field).toBe(400);
      // One code for every kind — no BRIEF_… / PATCH_… / PLAN_… variant …
      expect(res.body.error.code, field).toBe('IMMUTABLE_FIELD');
      // … the refused field is told by the message.
      expect(res.body.error.message, field).toContain(field);
    }
    expect(briefRoots.body.error.message).not.toContain('origin');
    expect(briefContent.body.error.message).not.toContain('roots');
  });

  describe('brief', () => {
    beforeEach(async () => {
      await writeArtifact(
        'brief',
        'v1-to-v2.md',
        {
          type: 'brief',
          from_release: 'v1',
          to_release: 'v2',
          generated_at: '2026-01-01T00:00:00.000Z',
          implemented: false,
        },
        '# Brief: v1 -> v2\n',
      );
    });

    /**
     * 0.2.40 — the artifact read family's window, over REST.
     *
     * Channel parity is the point: the same `range` that `get_brief` takes over
     * MCP has to exist here, or a brief too large to answer in one response is
     * unreadable from every channel but one.
     */
    describe('the read window (0.2.40)', () => {
      beforeEach(async () => {
        await writeArtifact(
          'brief',
          'long.md',
          {
            type: 'brief',
            from_release: null,
            to_release: null,
            generated_at: '2026-01-01T00:00:00.000Z',
            implemented: false,
          },
          Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n',
        );
      });

      it('[ac:ac-get-brief-ma-okno-odczytu-range-i-jaw] ?view=operation&range narrows the content, and nothing gates it', async () => {
        const whole = await request(app).get('/api/artifacts/brief/long.md');
        const windowed = await request(app).get('/api/artifacts/brief/long.md?view=operation&range=1-4');

        expect(windowed.status).toBe(200);
        // 2.2.10 — the get_brief payload: the window is in `windows[]`, no `content` beside it.
        expect(windowed.body.data).not.toHaveProperty('content');
        expect(windowed.body.data.windows).toHaveLength(1);
        expect(windowed.body.data.windows[0].range).toEqual({ start: 1, end: 4 });
        expect(windowed.body.data.windows[0].content.split('\n')).toHaveLength(4);
        expect(windowed.body.data.windows[0].content.length).toBeLessThan(whole.body.data.content.length);
      });

      it('the hash stays the WHOLE file’s, so a windowed read still arms expectedHash', async () => {
        const whole = await request(app).get('/api/artifacts/brief/long.md');
        const windowed = await request(app).get('/api/artifacts/brief/long.md?view=operation&range=5-6');
        // A hash of the window would fail every write made with it, and the
        // value itself would not say which of the two it is.
        expect(windowed.body.data.hash).toBe(whole.body.data.hash);
      });

      it('[ac:ac-range-poza-zakresem-pliku-artefaktu-z] a range past the end of the file refuses with INVALID_ARGUMENT, stating the size', async () => {
        const whole = await request(app).get('/api/artifacts/brief/long.md?view=operation');
        expect(whole.status).toBe(200);
        const size = whole.body.data.lines as number;
        expect(size).toBeGreaterThan(20);
        const res = await request(app).get('/api/artifacts/brief/long.md?view=operation&range=900-999');
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_ARGUMENT');
        // The size is the file's own line count, the number the next call corrects with.
        expect(res.body.error.message).toContain(`has ${size} lines`);
      });

      it('a window opening on a `---` line is served, not re-parsed as frontmatter', async () => {
        await writeArtifact(
          'brief',
          'sep.md',
          {
            type: 'brief',
            from_release: null,
            to_release: null,
            generated_at: '2026-01-01T00:00:00.000Z',
            implemented: false,
          },
          // A thematic break, then a line that is not valid YAML. Handing this
          // window back to gray-matter read the break as an opening fence and
          // turned a valid read into a 500 out of a YAML parser.
          ['intro', '', '---', '', 'a: b: c', 'tail'].join('\n') + '\n',
        );
        const whole = await request(app).get('/api/artifacts/brief/sep.md');
        // The LAST `---` is the thematic break in the body; the first two are
        // the frontmatter fences.
        const breakLine = whole.body.data.content.split('\n').lastIndexOf('---') + 1;

        const res = await request(app).get(`/api/artifacts/brief/sep.md?view=operation&range=${breakLine}-${breakLine + 3}`);
        expect(res.status).toBe(200);
        expect(res.body.data.windows[0].content.split('\n')[0]).toBe('---');
        // The window is served as is — no line silently eaten as frontmatter.
        expect(res.body.data.windows[0].content).toContain('a: b: c');
        expect(res.body.data).not.toHaveProperty('body');
      });

      it('a malformed ?range is refused rather than ignored', async () => {
        // Ignoring it would answer with the whole file to a caller who asked
        // for a window precisely because the whole file is too much.
        const res = await request(app).get('/api/artifacts/brief/long.md?view=operation&range=nonsense');
        expect(res.status).toBe(400);
      });

      it('omitting ?view returns the whole artifact (the editor projection)', async () => {
        const res = await request(app).get('/api/artifacts/brief/long.md');
        expect(res.status).toBe(200);
        expect(res.body.data.content.split('\n').length).toBeGreaterThan(19);
        expect(res.body.data.truncated).toBeUndefined();
      });
    });

    it('GET /api/artifacts/brief lists with frontmatter + hash + updatedAt, filtered by ?implemented=', async () => {
      const all = await request(app).get('/api/artifacts/brief');
      expect(all.status).toBe(200);
      expect(all.body.data).toHaveLength(1);
      expect(all.body.data[0]).toMatchObject({
        path: 'v1-to-v2.md',
        frontmatter: { from_release: 'v1', to_release: 'v2' },
      });
      expect(typeof all.body.data[0].hash).toBe('string');
      expect(all.body.data[0].hash.length).toBeGreaterThan(0);

      const implementedOnly = await request(app).get('/api/artifacts/brief?implemented=true');
      expect(implementedOnly.body.data).toHaveLength(0);

      const pendingOnly = await request(app).get('/api/artifacts/brief?implemented=false');
      expect(pendingOnly.body.data).toHaveLength(1);
    });

    describe('the list order: generated_at descending (2.1.121, M21 `0kz2u8g7`)', () => {
      /**
       * The order is the operation's, and `c4s list-briefs` pages over it. The
       * origin takes no part in the key: a brief from a window and a brief from
       * a conversation stand in one order. Equal `generated_at` → `path`
       * descending in numeric segments.
       */
      const fm = (generatedAt: string, window: { from: string | null; to: string } | null, implemented = false) => ({
        type: 'brief',
        ...(window ? { origin: { spec: 'spec-a', from: window.from, to: window.to } } : {}),
        generated_at: generatedAt,
        implemented,
      });
      const paths = (res: request.Response) => res.body.data.map((r: { path: string }) => r.path);

      beforeEach(async () => {
        await writeArtifact('brief', 'a-talk.md', fm('2026-03-05T00:00:00.000Z', null), '# talk\n');
        await writeArtifact('brief', 'b-v010.md', fm('2026-03-04T00:00:00.000Z', { from: 'v0.9', to: 'v0.10' }, true), '# 0.10\n');
        await writeArtifact('brief', 'c-initial.md', fm('2026-03-03T00:00:00.000Z', { from: null, to: 'v0.8' }), '# first\n');
        // Equal generated_at: path descending, numerically (`0-2-108` before `0-2-71`).
        await writeArtifact('brief', 'd-0-2-71.md', fm('2026-02-01T00:00:00.000Z', { from: '0-2-70', to: '0-2-71' }, true), '# 71\n');
        await writeArtifact('brief', 'd-0-2-108.md', fm('2026-02-01T00:00:00.000Z', { from: '0-2-107', to: '0-2-108' }), '# 108\n');
        // Malformed: an origin without `to` is left out of the list.
        await writeArtifact(
          'brief',
          'z-malformed.md',
          { type: 'brief', origin: { spec: 'spec-a', from: 'v1' }, generated_at: '2026-09-01T00:00:00.000Z' },
          '# broken\n',
        );
      });

      // The describe's fixture `v1-to-v2.md` is dated 2026-01-01 — the oldest.
      const FULL = ['a-talk.md', 'b-v010.md', 'c-initial.md', 'd-0-2-108.md', 'd-0-2-71.md', 'v1-to-v2.md'];

      it('[ac:ac-remis-pozycji-generated-at-malejaco] [ac:ac-remis-generated-at-path-numerycznie] lists the youngest brief first, whatever its origin; an equal generated_at by path in numeric segments', async () => {
        expect(paths(await request(app).get('/api/artifacts/brief'))).toEqual(FULL);
      });

      it('the implemented filter removes rows and never reorders the rest', async () => {
        const done = paths(await request(app).get('/api/artifacts/brief?implemented=true'));
        const pending = paths(await request(app).get('/api/artifacts/brief?implemented=false'));
        expect(done).toEqual(FULL.filter((p) => done.includes(p)));
        expect(pending).toEqual(FULL.filter((p) => pending.includes(p)));
        expect(done.length + pending.length).toBe(FULL.length);
      });

      it('[ac:ac-po-odbudowie-spec-release-z-plikow-re-4] the order reads no release: an empty release table leaves it as it is', async () => {
        releasesInCreationOrder = [];
        expect(paths(await request(app).get('/api/artifacts/brief'))).toEqual(FULL);
      });

      it('[ac:ac-plik-z-type-brief-ale-bez-from-releas] a brief whose origin has no `to` is left out of the list; a brief without origin is listed', async () => {
        const got = paths(await request(app).get('/api/artifacts/brief'));
        expect(got).not.toContain('z-malformed.md');
        expect(got).toContain('a-talk.md');
      });
    });

    it('404 on an unknown brief carries the list of real ones', async () => {
      // `assertBriefExists`, the filesystem reader this replaced, put up to ten
      // real filenames in the hint. Losing it left the caller a bare "not
      // found" — the least useful thing to say to someone who has just proved
      // they do not know the filename — and the agent reading it is forbidden
      // from looking in the repo itself.
      const res = await request(app).get('/api/artifacts/brief/no-such-brief.md');
      expect(res.status).toBe(404);
      expect(res.body.error.hint).toContain('v1-to-v2.md');
    });

    it('GET /api/artifacts/brief/:path returns detail WITHOUT a threads payload', async () => {
      // 0.1.139: threads left the detail response — they have their own paged
      // endpoint, and merging them here cost a second chat_thread scan per
      // fetch that no client read.
      await request(app).post('/api/artifacts/brief/v1-to-v2.md/threads').send({ name: 'a thread' });

      const res = await request(app).get('/api/artifacts/brief/v1-to-v2.md');
      expect(res.status).toBe(200);
      expect(res.body.data.path).toBe('v1-to-v2.md');
      expect(res.body.data.frontmatter.from_release).toBe('v1');
      expect(res.body.data.body).toContain('Brief: v1 -> v2');
      expect(res.body.data).not.toHaveProperty('threads');
    });

    it('GET /api/artifacts/brief/:path/versions lists captured versions', async () => {
      const res = await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions');
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].op).toBe('create');
    });

    it('[ac:ac-get-api-artifacts-kind-path-versions] GET /api/artifacts/:kind/:path/versions answers one entry more after a PUT .../content that changes the body than before it', async () => {
      const url = '/api/artifacts/brief/v1-to-v2.md';
      const before = await request(app).get(`${url}/versions`);
      expect(before.status).toBe(200);
      const countBefore = before.body.data.length;

      const detail = await request(app).get(url);
      const edited = detail.body.data.content.replace('# Brief: v1 -> v2', '# Brief: v1 -> v2\n\nA body change.');
      expect(edited).not.toBe(detail.body.data.content);
      const saved = await request(app).put(`${url}/content`).send({ content: edited, expectedHash: detail.body.data.hash });
      expect(saved.status).toBe(200);

      const after = await request(app).get(`${url}/versions`);
      expect(after.status).toBe(200);
      expect(after.body.data).toHaveLength(countBefore + 1);
    });

    it('[ac:ac-get-api-artifacts-kind-path-versions-2] GET /api/artifacts/:kind/:path/versions/:version answers the content as it was when that version was saved, also after later saves', async () => {
      const url = '/api/artifacts/brief/v1-to-v2.md';

      const first = await request(app).get(url);
      const firstContent = first.body.data.content.replace('# Brief: v1 -> v2', '# Brief: v1 -> v2\n\nFirst save marker.');
      const savedFirst = await request(app).put(`${url}/content`).send({ content: firstContent, expectedHash: first.body.data.hash });
      expect(savedFirst.status).toBe(200);
      const firstVersion = (await request(app).get(`${url}/versions`)).body.data[0].version as number;

      const second = await request(app).get(url);
      const secondContent = second.body.data.content.replace('First save marker.', 'Second save marker.');
      expect(secondContent).not.toBe(second.body.data.content);
      const savedSecond = await request(app).put(`${url}/content`).send({ content: secondContent, expectedHash: second.body.data.hash });
      expect(savedSecond.status).toBe(200);
      const versions = (await request(app).get(`${url}/versions`)).body.data as Array<{ version: number }>;
      expect(versions[0]!.version).toBe(firstVersion + 1);

      const res = await request(app).get(`${url}/versions/${firstVersion}`);
      expect(res.status).toBe(200);
      expect(res.body.data.version).toBe(firstVersion);
      expect(res.body.data.data.content).toContain('First save marker.');
      expect(res.body.data.data.content).not.toContain('Second save marker.');
      // The current file holds the second save — the version did not follow it.
      expect((await request(app).get(url)).body.data.content).toContain('Second save marker.');
    });

    it('PUT .../content updates on a hash match and answers echo-free: path, frontmatter, hash — no body/content', async () => {
      const detail = await request(app).get('/api/artifacts/brief/v1-to-v2.md');
      const newContent = matter.stringify('# Brief: v1 -> v2 (edited)\n', detail.body.data.frontmatter);

      const res = await request(app)
        .put('/api/artifacts/brief/v1-to-v2.md/content')
        .send({ content: newContent, expectedHash: detail.body.data.hash });

      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data).sort()).toEqual(['frontmatter', 'hash', 'path']);
      expect(res.body.data.hash).not.toBe(detail.body.data.hash);
      const after = await request(app).get('/api/artifacts/brief/v1-to-v2.md');
      expect(after.body.data.body).toContain('edited');
      expect(after.body.data.hash).toBe(res.body.data.hash);
    });

    it('[ac:ac-put-api-artifacts-kind-path-content-z] PUT .../content 409s on a hash mismatch, with currentHash + currentContent, and leaves the file on disk unchanged', async () => {
      const abs = path.join(cwd, briefsDir, 'v1-to-v2.md');
      const before = await fs.readFile(abs, 'utf-8');
      const detail = await request(app).get('/api/artifacts/brief/v1-to-v2.md');

      const res = await request(app)
        .put('/api/artifacts/brief/v1-to-v2.md/content')
        .send({ content: 'irrelevant', expectedHash: 'stale-hash' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('BRIEF_CONFLICT');
      expect(res.body.currentHash).toBe(detail.body.data.hash);
      expect(res.body.currentContent).toContain('Brief: v1 -> v2');
      expect(await fs.readFile(abs, 'utf-8')).toBe(before);
    });

    it('PUT .../content 400s VALIDATION (not a 409) when expectedHash is omitted', async () => {
      const res = await request(app)
        .put('/api/artifacts/brief/v1-to-v2.md/content')
        .send({ content: 'irrelevant' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    });

    it('[ac:ac-jedynym-mutable-polem-frontmatteru-br] PATCH /api/artifacts/brief/:path/frontmatter accepts `implemented` alone and refuses every other key with 400 IMMUTABLE_FIELD', async () => {
      for (const [key, value] of [
        ['type', 'patch'],
        ['origin', { spec: 'spec-a', from: 'v0', to: 'v3' }],
        ['from_release', 'v0'],
        ['to_release', 'v3'],
        ['generated_at', '2027-01-01T00:00:00.000Z'],
        ['roots', ['docs']],
        ['title', 'renamed'],
      ] as const) {
        const res = await request(app)
          .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
          .send({ frontmatter: { [key]: value } });
        expect(res.status, key).toBe(400);
        expect(res.body.error.code, key).toBe('IMMUTABLE_FIELD');
      }
      // A mix of the mutable key and another one is refused whole — nothing is written.
      const mixed = await request(app)
        .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
        .send({ frontmatter: { implemented: true, to_release: 'v3' } });
      expect(mixed.status).toBe(400);
      expect(mixed.body.error.code).toBe('IMMUTABLE_FIELD');
      expect(matter(await fs.readFile(path.join(cwd, briefsDir, 'v1-to-v2.md'), 'utf-8')).data.implemented).toBe(false);

      const ok = await request(app)
        .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
        .send({ frontmatter: { implemented: true } });
      expect(ok.status).toBe(200);
      expect(ok.body.data.frontmatter.implemented).toBe(true);
    });

    /**
     * The server half of `c4s mark-brief-implemented` (the CLI half — one PATCH
     * of this route — is in src/core/agent/mark-brief-implemented.test.ts).
     * 2.1.102 — the criterion that had this flip land an `update` on the version
     * axis (`ac-ustawienie-implemented-true-przez-c4s`) is deprecated: the axis of
     * `briefs` is content-only (M36 `w0gma02l`), so the flip adds no entry.
     */
    it('setting implemented: true through the route mark-brief-implemented wraps writes the file on the server, emits the briefs source event, adds no entry to the version axis (header-only, M36 `w0gma02l`) and flips the listed badge from pending to implemented', async () => {
      const pending = await request(app).get('/api/artifacts/brief?implemented=false');
      expect(pending.body.data.map((b: { path: string }) => b.path)).toEqual(['v1-to-v2.md']);
      indexerEvents.length = 0;

      const res = await request(app)
        .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
        .send({ frontmatter: { implemented: true } });
      expect(res.status).toBe(200);

      // The file on the server.
      const onDisk = matter(await fs.readFile(path.join(cwd, briefsDir, 'v1-to-v2.md'), 'utf-8'));
      expect(onDisk.data.implemented).toBe(true);
      expect(onDisk.content).toContain('# Brief: v1 -> v2');
      // The source's event.
      expect(indexerEvents).toContainEqual({ kind: 'briefs:changed', path: 'v1-to-v2.md' });
      // The version axis is content-only: the header-only flip adds no entry,
      // the seeding `create` stays the only one.
      const versions = pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'));
      expect(versions.map((v) => v.op)).toEqual(['create']);
      // The reindex moves the badge: the list now answers it as implemented.
      const done = await request(app).get('/api/artifacts/brief?implemented=true');
      expect(done.body.data.map((b: { path: string }) => b.path)).toEqual(['v1-to-v2.md']);
      expect((await request(app).get('/api/artifacts/brief?implemented=false')).body.data).toEqual([]);
    });

    /**
     * 2.1.102 — the UI's save of the brief body (the editor → PUT .../content,
     * changedBy 'user') adds a `file_version` entry; this replaces the UI part of
     * the deprecated aggregate `ac-wersjonowanie-briefu-reuse-uje-tabele`.
     */
    it('[ac:ac-zmiana-ciala-briefu-zapisana-z-ui-dok] a change of the brief body saved from the UI adds an entry to its version history with changedBy "user"', async () => {
      const url = '/api/artifacts/brief/v1-to-v2.md';
      const before = pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'));
      expect(before.map((v) => [v.version, v.op, v.changedBy])).toEqual([[1, 'create', 'filesystem']]);

      const detail = await request(app).get(url);
      const edited = detail.body.data.content.replace('# Brief: v1 -> v2', '# Brief: v1 -> v2\n\nWritten in the editor.');
      const saved = await request(app).put(`${url}/content`).send({ content: edited, expectedHash: detail.body.data.hash });
      expect(saved.status).toBe(200);

      const after = pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'));
      expect(after).toHaveLength(2);
      expect(after[0]).toMatchObject({ version: 2, op: 'update', changedBy: 'user', rootId: 'briefs' });
      // The history route the page's History panel reads answers the same entry.
      const listed = await request(app).get(`${url}/versions`);
      expect(listed.body.data[0]).toMatchObject({ version: 2, op: 'update', changedBy: 'user' });
    });

    /**
     * 2.1.102 — `c4s mark-brief-implemented` end to end: the command's library
     * (`markBriefImplemented`, behind the `c4s` contribution) resolves the project
     * from a real workspace registry and talks to this router through a fetch shim.
     * Only `/config` (the health-check) is answered by the shim.
     */
    describe('c4s mark-brief-implemented over this router (2.1.102)', () => {
      let home: string;
      let prevHome: string | undefined;
      let projectId: string;

      beforeEach(async () => {
        home = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-mbi-home-'));
        prevHome = process.env.C4S_HOME;
        process.env.C4S_HOME = home;
        const projectDir = path.join(home, 'spec-project');
        await fs.mkdir(projectDir, { recursive: true });
        const registry = new WorkspaceRegistry(home);
        const ws = registry.selectOrCreate({ name: 'default', port: 4531 });
        projectId = registry.registerProject(ws, projectDir).id;
        vi.stubGlobal(
          'fetch',
          vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
            const route = String(url).replace(/^https?:\/\/[^/]+\/api\/projects\/[^/]+/, '/api');
            const reply = (status: number, body: unknown) => ({ status, ok: status < 400, json: async () => body });
            if (route === '/api/config') {
              return reply(200, { name: 'peer', $schemaVersion: 4, configHash: 'sha256:test', roots: [], entitiesDir: 'entities', writingStyle: null, onboarding: {} });
            }
            const method = (init?.method ?? 'GET').toLowerCase() as 'get' | 'patch';
            const res = await request(app)[method](route).send(init?.body ? JSON.parse(init.body) : undefined);
            return reply(res.status, res.body);
          }),
        );
      });
      afterEach(async () => {
        vi.unstubAllGlobals();
        if (prevHome === undefined) delete process.env.C4S_HOME;
        else process.env.C4S_HOME = prevHome;
        await fs.rm(home, { recursive: true, force: true });
      });

      const mark = () => markBriefImplemented({ briefPath: 'v1-to-v2.md', project: projectId, workspace: 'default' });

      it('[ac:ac-c4s-mark-brief-implemented-nie-doklad] `c4s mark-brief-implemented` adds no entry to the brief\'s version history', async () => {
        const before = pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'));
        expect(before.map((v) => v.op)).toEqual(['create']);
        const bodyBefore = fileBodyOf(await fs.readFile(path.join(cwd, briefsDir, 'v1-to-v2.md'), 'utf-8'));

        const result = await mark();
        expect((result.frontmatter as { implemented?: boolean }).implemented).toBe(true);
        const onDisk = await fs.readFile(path.join(cwd, briefsDir, 'v1-to-v2.md'), 'utf-8');
        expect(matter(onDisk).data.implemented).toBe(true);
        expect(fileBodyOf(onDisk)).toBe(bodyBefore);

        // The history is exactly what it was — and stays so on a repeat.
        expect(pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'))).toEqual(before);
        await mark();
        expect(pageVersions.listVersions('v1-to-v2.md', systemRootId('briefs'))).toEqual(before);
        expect((await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions')).body.data).toHaveLength(1);
      });

      it('[ac:ac-c4s-mark-brief-implemented-przestawia] `c4s mark-brief-implemented` flips the brief\'s badge on the /briefs list from pending to implemented', async () => {
        // The /briefs list renders `ImplementedBadge implemented={row.implemented}` from the
        // view the client maps each list row to (`toBriefListItemView`): false = `pending`, true = `implemented`.
        const row = async () => {
          const items = (await request(app).get('/api/artifacts/brief')).body.data as ArtifactListItem[];
          return toBriefListItemView(items.find((b) => b.path === 'v1-to-v2.md')!);
        };
        expect((await row()).implemented).toBe(false);
        expect((await request(app).get('/api/artifacts/brief?implemented=false')).body.data.map((b: { path: string }) => b.path)).toEqual(['v1-to-v2.md']);
        indexerEvents.length = 0;

        await mark();

        // The list the page invalidates on `briefs:changed` now answers the brief as implemented.
        expect(indexerEvents).toContainEqual({ kind: 'briefs:changed', path: 'v1-to-v2.md' });
        expect((await row()).implemented).toBe(true);
        expect((await request(app).get('/api/artifacts/brief?implemented=true')).body.data.map((b: { path: string }) => b.path)).toEqual(['v1-to-v2.md']);
        expect((await request(app).get('/api/artifacts/brief?implemented=false')).body.data).toEqual([]);
      });
    });

    it('POST .../threads creates a thread bound to this brief', async () => {
      const res = await request(app).post('/api/artifacts/brief/v1-to-v2.md/threads').send({ name: 'my thread' });
      expect(res.status).toBe(200);
      expect(typeof res.body.data.threadId).toBe('string');

      const listed = await request(app).get('/api/artifacts/brief/v1-to-v2.md/threads');
      expect(listed.body.data).toHaveLength(1);
      expect(listed.body.data[0].title).toBe('my thread');
    });

    /**
     * Wiersz `chat_thread` powstaje z samej sciezki, wiec bez tego sprawdzenia
     * literowka w `c4s agent "<msg>" --brief <path>` mintowala sierotę i
     * odpalala pelna, platna ture bez snapshotu briefu (`agent-turn` polyka
     * pozniejszy NOT_FOUND w `console.warn`).
     */
    it('POST .../threads 404s for a brief path that does not exist', async () => {
      const res = await request(app).post('/api/artifacts/brief/no-such-brief.md/threads').send({});
      expect(res.status).toBe(404);

      const listed = await request(app).get('/api/artifacts/brief/no-such-brief.md/threads');
      expect(listed.body.data).toHaveLength(0);
    });

    it('GET .../threads lists them as ArtifactThreadListItem rows', async () => {
      await request(app).post('/api/artifacts/brief/v1-to-v2.md/threads').send({ name: 'first' });

      const res = await request(app).get('/api/artifacts/brief/v1-to-v2.md/threads');
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toEqual({
        id: expect.any(String),
        title: 'first',
        contextType: 'codebase_chat',
        planMode: false,
        messageCount: 0,
        hasSystemPrompt: false,
        updatedAt: expect.any(String),
        isLast: true,
      });
    });

    it('GET .../threads pages with ?limit/?offset and rejects a non-numeric one', async () => {
      for (const name of ['t1', 't2', 't3']) {
        await request(app).post('/api/artifacts/brief/v1-to-v2.md/threads').send({ name });
      }

      const firstPage = await request(app).get('/api/artifacts/brief/v1-to-v2.md/threads?limit=2');
      expect(firstPage.body.data).toHaveLength(2);
      // `isLast` marks the freshest thread overall — only ever on page one.
      expect(firstPage.body.data[0].isLast).toBe(true);

      const secondPage = await request(app).get('/api/artifacts/brief/v1-to-v2.md/threads?limit=2&offset=2');
      expect(secondPage.body.data).toHaveLength(1);
      expect(secondPage.body.data[0].isLast).toBe(false);

      const bad = await request(app).get('/api/artifacts/brief/v1-to-v2.md/threads?limit=nope');
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    });

    it('GET .../threads 404s UNKNOWN_ARTIFACT_KIND for an unregistered kind', async () => {
      const res = await request(app).get('/api/artifacts/bogus/v1-to-v2.md/threads');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('UNKNOWN_ARTIFACT_KIND');
    });

    /**
     * 2.1.13 — the `rest` renderings of `katalog-operacji-m21`, answering with
     * their rows' codes (BRIEF_NOT_FOUND for an unknown path, never the generic
     * NOT_FOUND nor an empty list; INVALID_ARGUMENT for a window or a version
     * off the file).
     */
    describe('brief rows — REST renderings answer with the rows\' codes (2.1.13)', () => {
      it('[entity:katalog-operacji-m21#get_brief] rest rendering: GET /api/artifacts/brief/<path>?view=operation — an unknown path is 404 BRIEF_NOT_FOUND, a window past the end 400 INVALID_ARGUMENT', async () => {
        const unknown = await request(app).get('/api/artifacts/brief/no-such-brief.md');
        expect(unknown.status).toBe(404);
        expect(unknown.body.error.code).toBe('BRIEF_NOT_FOUND');
        const past = await request(app).get('/api/artifacts/brief/v1-to-v2.md?view=operation&range=900-999');
        expect(past.status).toBe(400);
        expect(past.body.error.code).toBe('INVALID_ARGUMENT');
        const ok = await request(app).get('/api/artifacts/brief/v1-to-v2.md?view=operation&range=1-2');
        expect(ok.status).toBe(200);
        expect(ok.body.data.windows[0].content.split('\n')).toHaveLength(2);
      });

      it('[entity:katalog-operacji-m21#list_briefs] rest rendering: GET /api/artifacts/brief pages with ?limit/?offset AFTER the implemented filter; a non-numeric one is VALIDATION', async () => {
        const fm = (implemented: boolean) => ({
          type: 'brief',
          from_release: null,
          to_release: null,
          generated_at: '2026-01-01T00:00:00.000Z',
          implemented,
        });
        await writeArtifact('brief', 'p1.md', fm(false), '# p1\n');
        await writeArtifact('brief', 'p2.md', fm(true), '# p2\n');
        await writeArtifact('brief', 'p3.md', fm(false), '# p3\n');
        const pending = (await request(app).get('/api/artifacts/brief?implemented=false')).body.data.map(
          (r: { path: string }) => r.path,
        );
        expect(pending).toHaveLength(3);
        const page = await request(app).get('/api/artifacts/brief?implemented=false&limit=2&offset=1');
        expect(page.status).toBe(200);
        expect(page.body.data.map((r: { path: string }) => r.path)).toEqual(pending.slice(1, 3));
        const bad = await request(app).get('/api/artifacts/brief?limit=nope');
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe('VALIDATION');
      });

      it('[entity:katalog-operacji-m21#update_brief] rest rendering: PUT /api/artifacts/brief/<path>/content on an unknown path is 404 BRIEF_NOT_FOUND', async () => {
        const res = await request(app)
          .put('/api/artifacts/brief/no-such-brief.md/content')
          .send({ content: 'x', expectedHash: 'h' });
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('BRIEF_NOT_FOUND');
      });

      it('[entity:katalog-operacji-m21#mark_brief_implemented] rest rendering: PATCH /api/artifacts/brief/<path>/frontmatter { implemented } — an unknown path is 404 BRIEF_NOT_FOUND, another key 400 IMMUTABLE_FIELD, a repeat is a no-op', async () => {
        const unknown = await request(app)
          .patch('/api/artifacts/brief/no-such-brief.md/frontmatter')
          .send({ frontmatter: { implemented: true } });
        expect(unknown.status).toBe(404);
        expect(unknown.body.error.code).toBe('BRIEF_NOT_FOUND');
        const immutable = await request(app)
          .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
          .send({ frontmatter: { to_release: 'v3' } });
        expect(immutable.status).toBe(400);
        expect(immutable.body.error.code).toBe('IMMUTABLE_FIELD');
        const first = await request(app)
          .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
          .send({ frontmatter: { implemented: true } });
        expect(first.body.data.frontmatter.implemented).toBe(true);
        const versions = (await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions')).body.data.length;
        const again = await request(app)
          .patch('/api/artifacts/brief/v1-to-v2.md/frontmatter')
          .send({ frontmatter: { implemented: true } });
        expect(again.status).toBe(200);
        expect(again.body.data.hash).toBe(first.body.data.hash);
        expect((await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions')).body.data).toHaveLength(versions);
      });

      it('[entity:katalog-operacji-m21#list_brief_versions] rest rendering: GET /api/artifacts/brief/<path>/versions — an unknown path is 404 BRIEF_NOT_FOUND, not an empty list', async () => {
        const res = await request(app).get('/api/artifacts/brief/no-such-brief.md/versions');
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('BRIEF_NOT_FOUND');
        const known = await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions');
        expect(known.status).toBe(200);
        expect(known.body.data.map((v: { version: number }) => v.version)).toEqual([1]);
      });

      it('[entity:katalog-operacji-m21#get_brief_version] rest rendering: GET /api/artifacts/brief/<path>/versions/:version — an unknown path is BRIEF_NOT_FOUND, a version off the history INVALID_ARGUMENT (never VERSION_NOT_FOUND / VALIDATION)', async () => {
        const ok = await request(app).get('/api/artifacts/brief/v1-to-v2.md/versions/1');
        expect(ok.status).toBe(200);
        expect(ok.body.data.version).toBe(1);
        const unknown = await request(app).get('/api/artifacts/brief/no-such-brief.md/versions/1');
        expect(unknown.status).toBe(404);
        expect(unknown.body.error.code).toBe('BRIEF_NOT_FOUND');
        for (const v of ['9', '0', 'abc']) {
          const off = await request(app).get(`/api/artifacts/brief/v1-to-v2.md/versions/${v}`);
          expect(off.status, v).toBe(400);
          expect(off.body.error.code, v).toBe('INVALID_ARGUMENT');
        }
      });
    });
  });

  describe('patch', () => {
    beforeEach(async () => {
      await writeArtifact(
        'patch',
        'v1-to-v2-drift.md',
        {
          type: 'patch',
          release: 'v2',
          patch_kind: 'drift',
          created_at: '2026-01-02T00:00:00.000Z',
          created_by: 'agent',
          applied: false,
        },
        '# Patch — drift\n',
      );
    });

    it('GET /api/artifacts/patch lists, filterable by ?state= (2.2.47; ?applied= is undeclared)', async () => {
      const all = await request(app).get('/api/artifacts/patch');
      expect(all.status).toBe(200);
      expect(all.body.data).toHaveLength(1);
      expect(all.body.data[0].frontmatter.patch_kind).toBe('drift');
      // The resolved state rides in `frontmatter` (the file carries only `applied: false`).
      expect(all.body.data[0].frontmatter.state).toBe('pending');

      const appliedOnly = await request(app).get('/api/artifacts/patch?state=applied');
      expect(appliedOnly.body.data).toHaveLength(0);

      const pendingOnly = await request(app).get('/api/artifacts/patch?state=pending');
      expect(pendingOnly.body.data).toHaveLength(1);

      const bogus = await request(app).get('/api/artifacts/patch?state=any');
      expect(bogus.status).toBe(400);
      expect(bogus.body.error.code).toBe('VALIDATION');

      const breaking = await request(app).get('/api/artifacts/patch?applied=false');
      expect(breaking.status).toBe(400);
      expect(breaking.body.error.code).toBe('VALIDATION');
      expect(breaking.body.error.message).toContain('?applied');
    });

    it('[entity:list-patches] [ac:ac-list-patches-z-filtrem-brief-zwraca-w] list_patches as its record declares it: project, direct, internal/cli/rest direct (cli rendered by c4s list-patches), mcp n/a with the record\'s reason, no effects, idempotent, filters `release` / `state` + window, code VALIDATION, rendered by transagent-tools · list_patches (internal) — created_at ascending with ties by path and undated last, the `release` filter only the patches pinned to that release, a release that does not exist an empty list rather than a refusal, an invalid state filter VALIDATION', async () => {
      const op = expectPatchOperationRecord({
        nazwa: 'list_patches',
        channels: {
          internal: { kind: 'direct' },
          cli: { kind: 'direct' },
          mcp: { kind: 'na', reason: 'przegląd zbioru zgłoszeń należy do UI, `c4s list-patches` i REST; klient kanału `mcp` nie ma intencji, której obiektem byłby zbiór patchy' },
          rest: { kind: 'direct' },
        },
        efekty: ['none'],
        idempotencja: true,
        opisTresci: undefined,
        kodyBledow: ['VALIDATION'],
        narzedzia: { internal: ['transagent-tools-list-patches'] },
      });
      expect(operationClassOf(op)).toBe('read');
      expect(Object.keys(op.inputSchema).sort()).toEqual(['limit', 'offset', 'release', 'state']);

      // The order: created_at ascending, ties by path, a patch without created_at last.
      const fm = (created_at?: string) => ({
        type: 'patch',
        release: 'v2',
        patch_kind: 'drift',
        ...(created_at ? { created_at } : {}),
        applied: false,
      });
      await writeArtifact('patch', 'a-late.md', fm('2026-01-05T00:00:00.000Z'), '# Patch — late\n');
      await writeArtifact('patch', 'z-tie.md', fm('2026-01-03T00:00:00.000Z'), '# Patch — tie\n');
      await writeArtifact('patch', 'c-tie.md', fm('2026-01-03T00:00:00.000Z'), '# Patch — tie\n');
      await writeArtifact('patch', 'b-undated.md', fm(), '# Patch — undated\n');
      const all = await request(app).get('/api/artifacts/patch');
      expect(all.status).toBe(200);
      expect(all.body.data.map((r: { path: string }) => r.path)).toEqual([
        'v1-to-v2-drift.md',
        'c-tie.md',
        'z-tie.md',
        'a-late.md',
        'b-undated.md',
      ]);
      // Idempotent: the same query answers the same rows.
      expect((await request(app).get('/api/artifacts/patch')).body.data).toEqual(all.body.data);

      // A patch pinned to another release, and a legacy one with `brief` only.
      await writeArtifact('patch', 'other.md', { ...fm('2026-01-04T00:00:00.000Z'), release: 'v1' }, '# Patch — other\n');
      await writeArtifact(
        'patch',
        'legacy.md',
        { type: 'patch', brief: 'v1-to-v2.md', patch_kind: 'drift', created_at: '2026-01-04T00:00:00.000Z', applied: false },
        '# Patch — legacy\n',
      );
      const ofRelease = await request(app).get('/api/artifacts/patch?release=v2');
      expect(ofRelease.status).toBe(200);
      expect(ofRelease.body.data).toHaveLength(5);
      expect((ofRelease.body.data as Array<{ path: string }>).map((r) => r.path)).not.toContain('other.md');
      expect((ofRelease.body.data as Array<{ path: string }>).map((r) => r.path)).not.toContain('legacy.md');
      const noSuchRelease = await request(app).get('/api/artifacts/patch?release=9.9.9');
      expect(noSuchRelease.status).toBe(200);
      expect(noSuchRelease.body.data).toEqual([]);
      // No `?brief=` filter any more: the patch list does not declare it, so it
      // is a 400 (2.1.167, M36 `9p8nltkf`) — never a silently ignored filter.
      const legacyBrief = await request(app).get('/api/artifacts/patch?brief=v1-to-v2.md');
      expect(legacyBrief.status).toBe(400);
      expect(legacyBrief.body.error.code).toBe('VALIDATION');

      const bogus = await request(app).get('/api/artifacts/patch?state=maybe');
      expect(bogus.status).toBe(400);
      expect(bogus.body.error.code).toBe('VALIDATION');
    });

    it('GET /api/artifacts/patch/:path returns detail (no top-level title)', async () => {
      const res = await request(app).get('/api/artifacts/patch/v1-to-v2-drift.md');
      expect(res.status).toBe(200);
      expect(res.body.data.frontmatter.patch_kind).toBe('drift');
      expect(res.body.data.title).toBeUndefined();
    });

    it('[section:7kzxldee] PATCH .../frontmatter refuses `applied` (the predecessor of `state`) with IMMUTABLE_FIELD and a `state` outside its domain with INVALID_FIELD_VALUE', async () => {
      const predecessor = await request(app)
        .patch('/api/artifacts/patch/v1-to-v2-drift.md/frontmatter')
        .send({ frontmatter: { applied: true } });
      expect(predecessor.status).toBe(400);
      expect(predecessor.body.error.code).toBe('IMMUTABLE_FIELD');
      expect(predecessor.body.error.message).toContain('applied');

      const badValue = await request(app)
        .patch('/api/artifacts/patch/v1-to-v2-drift.md/frontmatter')
        .send({ frontmatter: { state: 'completed' } });
      expect(badValue.status).toBe(400);
      expect(badValue.body.error.code).toBe('INVALID_FIELD_VALUE');
      expect(badValue.body.error.message).toContain('"completed"');
    });

    // 0.2.14: `status` is an UNKNOWN field now — a pre-0.2.14 patch reads as
    // pending even when it says `completed`, and the key survives in the file.
    it('reads a legacy `status: completed` patch as pending, without dropping the key', async () => {
      await writeArtifact(
        'patch',
        'legacy.md',
        {
          type: 'patch',
          brief: 'v1-to-v2.md',
          patch_kind: 'drift',
          created_at: '2026-01-02T00:00:00.000Z',
          created_by: 'agent',
          status: 'completed',
        },
        '# Patch — legacy\n',
      );

      const pending = await request(app).get('/api/artifacts/patch?state=pending');
      expect(pending.body.data.map((d: { path: string }) => d.path)).toContain('legacy.md');

      // 2.2.47: `applied` is the predecessor of `state`, no longer mutable
      // through the route; the state operation writes it, derived, and merges.
      await patches.setPatchState({ path: 'legacy.md', state: 'applied', changedBy: 'user' });
      const flipped = await patches.getPatch('legacy.md', { full: true });
      // gray-matter pass-through: the unknown key is not migrated away.
      expect(flipped.frontmatter.status).toBe('completed');
      expect(flipped.frontmatter.applied).toBe(true);
    });

    it('[0.2.86] PUT .../content cannot flip `applied` — only PATCH .../frontmatter may', async () => {
      const detail = await request(app).get('/api/artifacts/patch/v1-to-v2-drift.md');
      const flipped = matter.stringify(detail.body.data.body, { ...detail.body.data.frontmatter, applied: true });
      const refused = await request(app)
        .put('/api/artifacts/patch/v1-to-v2-drift.md/content')
        .send({ content: flipped, expectedHash: detail.body.data.hash });
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe('IMMUTABLE_FIELD');
      expect(refused.body.error.message).toContain('applied');

      // A body edit that preserves the flag goes through, and answers echo-free.
      const edited = matter.stringify('# Patch — drift (edited)\n', detail.body.data.frontmatter);
      const ok = await request(app)
        .put('/api/artifacts/patch/v1-to-v2-drift.md/content')
        .send({ content: edited, expectedHash: detail.body.data.hash });
      expect(ok.status).toBe(200);
      expect(ok.body.data.body).toBeUndefined();
      expect(ok.body.data.content).toBeUndefined();
      expect(ok.body.data.frontmatter.applied).toBe(false);
    });

    it('PATCH .../frontmatter 400s IMMUTABLE_FIELD on an immutable key', async () => {
      const res = await request(app)
        .patch('/api/artifacts/patch/v1-to-v2-drift.md/frontmatter')
        .send({ frontmatter: { patch_kind: 'missing' } });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('IMMUTABLE_FIELD');
    });
  });

  /**
   * 2.1.167 (M36 `9p8nltkf`, `GET /api/artifacts/:kind`) — the list route takes
   * only the parameters the kind's owner declares: plan `?search=` / `?order=`,
   * `total` next to `data`; anything undeclared, an `order` outside the
   * declaration and the literal `all` are a 400.
   */
  describe('declared list parameters (2.1.167)', () => {
    it('[ac:ac-trasa-listy-artefaktow-odrzuca-kodem] rejects with 400 an `order` value outside the kind\'s declaration, the literal `all` included', async () => {
      await plans.create({ title: 'Ordered', content: '## Step\n\nx\n', changedBy: 'agent' });
      for (const order of ['created', 'updated']) {
        const ok = await request(app).get(`/api/artifacts/plan?order=${order}`);
        expect(ok.status, order).toBe(200);
        expect(ok.body.data, order).toHaveLength(1);
      }
      for (const order of ['newest', 'all', '']) {
        const res = await request(app).get(`/api/artifacts/plan?order=${order}`);
        expect(res.status, order).toBe(400);
        expect(res.body.error.code, order).toBe('VALIDATION');
      }
      // `order` is declared only by plan.
      for (const kind of ['brief', 'patch']) {
        const res = await request(app).get(`/api/artifacts/${kind}?order=created`);
        expect(res.status, kind).toBe(400);
        expect(res.body.error.code, kind).toBe('VALIDATION');
      }
      // The literal `all` of a flag toggle is a validation error, not "all".
      expect((await request(app).get('/api/artifacts/plan?applied=all')).status).toBe(400);
      expect((await request(app).get('/api/artifacts/brief?implemented=all')).status).toBe(400);
    });

    /**
     * 2.2.47 (brief §1.3, endpoint `GET /api/artifacts/:kind`) — the filter's
     * parameter is named after the field the kind's header contract marks as
     * the execution state, takes that field's domain and compares the RESOLVED
     * value; the rows carry it in `frontmatter` with the file and `hash` as they
     * are. A parameter the kind does not declare is a 400 — `?applied=` on patch
     * included.
     */
    it('[ac:ac-lista-artefaktow-filtruje-po-polu-ozn] the list filters on the execution-state field with a parameter of that field\'s name: ?implemented (brief), ?applied (plan), ?state (patch); an undeclared one is 400', async () => {
      const paths = (res: request.Response) => (res.body.data as ArtifactListItem[]).map((r) => r.path).sort();

      // brief — `implemented`, boolean, default false: a file without the key resolves to false.
      await writeArtifact('brief', 'b-done.md', { type: 'brief', from_release: 'v1', to_release: 'v2', implemented: true }, '# Brief\n');
      await writeArtifact('brief', 'b-bare.md', { type: 'brief', from_release: 'v2', to_release: 'v3' }, '# Brief\n');
      const briefDone = await request(app).get('/api/artifacts/brief?implemented=true');
      expect(briefDone.status).toBe(200);
      expect(paths(briefDone)).toEqual(['b-done.md']);
      const briefPending = await request(app).get('/api/artifacts/brief?implemented=false');
      expect(paths(briefPending)).toEqual(['b-bare.md']);
      expect((briefPending.body.data as ArtifactListItem[])[0]!.frontmatter.implemented).toBe(false);
      expect((await request(app).get('/api/artifacts/brief?implemented=yes')).status).toBe(400);

      // plan — `applied`, boolean, default false.
      const appliedPlan = (await plans.create({ title: 'Applied', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      const openPlan = (await plans.create({ title: 'Open', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      await plans.updateFrontmatter({ path: appliedPlan, patch: { applied: true }, changedBy: 'user', threadId: null });
      const planApplied = await request(app).get('/api/artifacts/plan?applied=true');
      expect(planApplied.status).toBe(200);
      expect(paths(planApplied)).toEqual([appliedPlan]);
      expect(planApplied.body.total).toBe(1);
      const planOpen = await request(app).get('/api/artifacts/plan?applied=false');
      expect(paths(planOpen)).toEqual([openPlan]);
      expect((planOpen.body.data as ArtifactListItem[])[0]!.frontmatter.applied).toBe(false);

      // patch — `state`, compared RESOLVED: the predecessor `applied` counts
      // when `state` is absent, and wins when it disagrees with it.
      const pfm = (extra: Record<string, unknown>) => ({
        type: 'patch',
        release: 'v2',
        patch_kind: 'drift',
        created_at: '2026-01-02T00:00:00.000Z',
        ...extra,
      });
      await writeArtifact('patch', 'p-bare.md', pfm({}), '# Patch\n');
      await writeArtifact('patch', 'p-legacy-applied.md', pfm({ applied: true }), '# Patch\n');
      await writeArtifact('patch', 'p-applied.md', pfm({ state: 'applied', applied: true }), '# Patch\n');
      await writeArtifact('patch', 'p-disagree.md', pfm({ state: 'pending', applied: true }), '# Patch\n');
      await writeArtifact('patch', 'p-rejected.md', pfm({ state: 'rejected', applied: false, rejected_reason: 'no' }), '# Patch\n');
      await writeArtifact('patch', 'p-out-of-domain.md', pfm({ state: 'completed' }), '# Patch\n');
      const patchApplied = await request(app).get('/api/artifacts/patch?state=applied');
      expect(patchApplied.status).toBe(200);
      expect(paths(patchApplied)).toEqual(['p-applied.md', 'p-disagree.md', 'p-legacy-applied.md']);
      for (const row of patchApplied.body.data as ArtifactListItem[]) expect(row.frontmatter.state, row.path).toBe('applied');
      expect(paths(await request(app).get('/api/artifacts/patch?state=pending'))).toEqual(['p-bare.md', 'p-out-of-domain.md']);
      expect(paths(await request(app).get('/api/artifacts/patch?state=rejected'))).toEqual(['p-rejected.md']);
      // The file itself is untouched: the resolved value lives only in the answer.
      const onDisk = matter(await fs.readFile(path.join(cwd, patchesDir, 'p-legacy-applied.md'), 'utf-8')).data;
      expect(onDisk.state).toBeUndefined();
      // The detail route carries the resolved state too.
      expect((await request(app).get('/api/artifacts/patch/p-disagree.md')).body.data.frontmatter.state).toBe('applied');

      // An undeclared parameter for the kind: 400, `?applied=` on patch included (breaking).
      for (const url of [
        '/api/artifacts/patch?applied=true',
        '/api/artifacts/brief?applied=true',
        '/api/artifacts/brief?state=pending',
        '/api/artifacts/plan?implemented=true',
        '/api/artifacts/plan?state=applied',
        '/api/artifacts/patch?implemented=false',
      ]) {
        const res = await request(app).get(url);
        expect(res.status, url).toBe(400);
        expect(res.body.error.code, url).toBe('VALIDATION');
      }
    });

    it('[ac:ac-trasa-listy-artefaktow-odrzuca-kodem-2] rejects with 400 `search` for a kind that does not declare it', async () => {
      for (const kind of ['brief', 'patch']) {
        const res = await request(app).get(`/api/artifacts/${kind}?search=x`);
        expect(res.status, kind).toBe(400);
        expect(res.body.error.code, kind).toBe('VALIDATION');
        expect(res.body.error.message, kind).toContain('?search');
      }
      expect((await request(app).get('/api/artifacts/plan?search=x')).status).toBe(200);
      // Any undeclared parameter, on any kind.
      expect((await request(app).get('/api/artifacts/plan?bogus=1')).status).toBe(400);
      // A declared parameter given twice is not a single value.
      expect((await request(app).get('/api/artifacts/plan?order=created&order=updated')).status).toBe(400);
    });

    it('[ac:ac-wyszukiwanie-na-liscie-planow-znajduj] search on the plan list finds a plan by its file name; `total` counts the filtered rows next to `data`', async () => {
      const renamed = (await plans.create({ title: 'Migration Steps', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      await plans.create({ title: 'Other Work', content: '## Step\n\nx\n', changedBy: 'agent' });
      // The title no longer carries the file name's words.
      await plans.updateFrontmatter({ path: renamed, patch: { title: 'Renamed' }, changedBy: 'user', threadId: null });
      const needle = path.basename(renamed, '.md');

      const found = await request(app).get(`/api/artifacts/plan?search=${encodeURIComponent(needle)}`);
      expect(found.status).toBe(200);
      expect((found.body.data as ArtifactListItem[]).map((r) => r.path)).toEqual([renamed]);
      expect(found.body.total).toBe(1);

      const all = await request(app).get('/api/artifacts/plan');
      expect(all.body.total).toBe(2);
      const page = await request(app).get('/api/artifacts/plan?limit=1');
      expect(page.body.data).toHaveLength(1);
      expect(page.body.total).toBe(2);
    });
  });

  /**
   * 2.2.8 (M36 `m36bind01`, brief §6) — one pin mode for every subject:
   * `POST /api/artifacts/:kind/:path/threads` founds a NEW thread on every call
   * with the subject's `chat_thread` column set to `:path`. The artifact's
   * earlier threads stay untouched, so every kind holds N threads → 1 artifact.
   * The context-type value follows from the row cells, not from the artifact.
   */
  describe('N threads per artifact, one pin mode (2.2.8)', () => {
    const PATCH = 'v1-to-v2-drift.md';
    const BRIEF = 'v1-to-v2.md';

    beforeEach(async () => {
      await writeArtifact('brief', BRIEF, { type: 'brief', from_release: 'v1', to_release: 'v2', generated_at: '2026-01-01T00:00:00.000Z', implemented: false }, '# Brief\n');
      await writeArtifact(
        'patch',
        PATCH,
        { type: 'patch', brief: BRIEF, patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z', created_by: 'agent', applied: false },
        '# Patch — drift\n',
      );
    });

    type Row = { id: string; title: string; context_type: string; brief_path: string | null; patch_path: string | null; plan_path: string | null };
    const row = (id: string): Row =>
      db.prepare('SELECT id, title, context_type, brief_path, patch_path, plan_path FROM chat_thread WHERE id = ?').get(id) as Row;

    it('[ac:ac-po-dwoch-post-api-artifacts-patch-pat] after two POST /api/artifacts/patch/:path/threads on the same patch, the patch\'s thread list holds both threads', async () => {
      const first = await request(app).post(`/api/artifacts/patch/${PATCH}/threads`).send({ name: 'first' });
      const second = await request(app).post(`/api/artifacts/patch/${PATCH}/threads`).send({ name: 'second' });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const a = first.body.data.threadId as string;
      const b = second.body.data.threadId as string;
      expect(a).not.toBe(b);

      const listed = await request(app).get(`/api/artifacts/patch/${PATCH}/threads`);
      expect(listed.status).toBe(200);
      const ids = (listed.body.data as Array<{ id: string }>).map((t) => t.id);
      expect(ids).toHaveLength(2);
      expect(ids.sort()).toEqual([a, b].sort());
      for (const item of listed.body.data as Array<{ contextType: string }>) expect(item.contextType).toBe('patch');
    });

    it('[entity:post-api-artifacts-kind-path-threads] every subject: each call founds a new thread with the value the row cells select and the subject column set; the answer is the new thread\'s metadata; the earlier thread is left exactly as it was', async () => {
      const planPath = (await plans.create({ title: 'Pinned', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      // The value whose row has the subject in `self` and whose `Wątek` names the column.
      const cases = [
        ['brief', BRIEF, 'brief_path', 'briefPath', 'codebase_chat'],
        ['patch', PATCH, 'patch_path', 'patchPath', 'patch'],
        ['plan', planPath, 'plan_path', 'planPath', 'chat'],
      ] as const;
      for (const [kind, p, column, field, contextType] of cases) {
        const first = await request(app).post(`/api/artifacts/${kind}/${p}/threads`).send({ name: `${kind} one` });
        const before = row(first.body.data.threadId);
        const second = await request(app).post(`/api/artifacts/${kind}/${p}/threads`).send({});
        expect(second.status, kind).toBe(200);
        expect(second.body.data, kind).toMatchObject({
          id: second.body.data.threadId,
          contextType,
          [field]: p,
          parentThreadId: null,
        });
        expect(second.body.data.threadId, kind).not.toBe(first.body.data.threadId);

        const fresh = row(second.body.data.threadId);
        expect(fresh.context_type, kind).toBe(contextType);
        expect(fresh[column], kind).toBe(p);
        // The earlier thread is untouched: same title, same binding.
        expect(row(first.body.data.threadId), kind).toEqual(before);
        expect(before[column], kind).toBe(p);
      }
    });

    it('[entity:post-api-artifacts-kind-path-threads] attach (plan): each call attaches a new thread to the plan; the plan\'s carrier thread and earlier attached threads stay', async () => {
      const created = await plans.create({ title: 'Many Threads', content: '## Step\n\nbody\n', changedBy: 'agent' });
      const planPath = created.planPath;
      const carrier = (await request(app).get(`/api/artifacts/plan/${planPath}/threads`)).body.data as Array<{ id: string }>;
      expect(carrier).toHaveLength(1);
      const carrierBefore = row(carrier[0].id);

      const one = await request(app).post(`/api/artifacts/plan/${planPath}/threads`).send({});
      const two = await request(app).post(`/api/artifacts/plan/${planPath}/threads`).send({});
      expect(one.status).toBe(200);
      expect(two.status).toBe(200);
      expect(one.body.data.threadId).not.toBe(two.body.data.threadId);
      const oneBefore = row(one.body.data.threadId);
      expect(oneBefore.plan_path).toBe(planPath);

      const listed = (await request(app).get(`/api/artifacts/plan/${planPath}/threads`)).body.data as Array<{ id: string }>;
      expect(listed.map((t) => t.id).sort()).toEqual([carrier[0].id, one.body.data.threadId, two.body.data.threadId].sort());
      expect(row(carrier[0].id)).toEqual(carrierBefore);
      expect(row(one.body.data.threadId)).toEqual(oneBefore);
    });

    it('[entity:post-api-artifacts-kind-path-threads] a missing artifact file is 404 for every kind and founds no thread', async () => {
      const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
      const before = count();
      for (const kind of ['brief', 'patch', 'plan']) {
        const res = await request(app).post(`/api/artifacts/${kind}/no-such-file.md/threads`).send({});
        expect(res.status, kind).toBe(404);
      }
      expect(count()).toBe(before);
    });

    it('[section:m36bind01] a pin of a missing patch is 404 PATCH_NOT_FOUND (getPatch\'s refusal) and inserts no chat_thread row', async () => {
      const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
      const before = count();
      const res = await request(app).post('/api/artifacts/patch/missing.md/threads').send({ name: 'never' });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('PATCH_NOT_FOUND');
      expect(count()).toBe(before);
      expect(db.prepare('SELECT COUNT(*) AS n FROM chat_thread WHERE patch_path = ?').get('missing.md')).toEqual({ n: 0 });
    });

    it('[entity:artifact-thread-create-request] the request\'s only field is an optional string `name`: given, it titles the thread; absent, the kind\'s auto-title applies; a non-string name is 400 VALIDATION and founds nothing', async () => {
      const named = await request(app).post(`/api/artifacts/patch/${PATCH}/threads`).send({ name: 'named thread' });
      expect(named.status).toBe(200);
      expect(row(named.body.data.threadId).title).toBe('named thread');

      const unnamed = await request(app).post(`/api/artifacts/patch/${PATCH}/threads`).send({});
      expect(unnamed.status).toBe(200);
      expect(row(unnamed.body.data.threadId).title).toBe(`Patch: ${PATCH}`);

      const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
      const before = count();
      for (const name of [42, true, { x: 1 }, ['a']]) {
        const bad = await request(app).post(`/api/artifacts/brief/${BRIEF}/threads`).send({ name });
        expect(bad.status, JSON.stringify(name)).toBe(400);
        expect(bad.body.error.code, JSON.stringify(name)).toBe('VALIDATION');
      }
      expect(count()).toBe(before);
      expectTypeOf<import('../../shared/entities.js').ArtifactThreadCreateRequest>().toEqualTypeOf<{ name?: string }>();
    });

    it('[entity:artifact-thread-create-request] plan (attach): a given `name` titles the attached thread; absent, the plan\'s title applies', async () => {
      const planPath = (await plans.create({ title: 'Named Plan', content: '## Step\n\nbody\n', changedBy: 'agent' })).planPath;

      const named = await request(app).post(`/api/artifacts/plan/${planPath}/threads`).send({ name: 'plan thread' });
      expect(named.status).toBe(200);
      expect(row(named.body.data.threadId)).toMatchObject({ title: 'plan thread', plan_path: planPath });

      const unnamed = await request(app).post(`/api/artifacts/plan/${planPath}/threads`).send({});
      expect(unnamed.status).toBe(200);
      expect(row(unnamed.body.data.threadId)).toMatchObject({ title: 'Named Plan', plan_path: planPath });
    });

    it('[ac:ac-w-obu-trybach-wiazania-wiele-watkow-m] in both binding modes many threads point at the same artifact: two foundings on one brief, one patch (anchor) and one plan (attach) each add a thread, and the artifact lists all of them', async () => {
      const planPath = (await plans.create({ title: 'Many', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      for (const [kind, p, column] of [['brief', BRIEF, 'brief_path'], ['patch', PATCH, 'patch_path'], ['plan', planPath, 'plan_path']] as const) {
        const before = ((await request(app).get(`/api/artifacts/${kind}/${p}/threads`)).body.data as Array<{ id: string }>).map((t) => t.id);
        const a = (await request(app).post(`/api/artifacts/${kind}/${p}/threads`).send({})).body.data.threadId as string;
        const b = (await request(app).post(`/api/artifacts/${kind}/${p}/threads`).send({})).body.data.threadId as string;
        expect(a, kind).not.toBe(b);
        expect(row(a)[column], kind).toBe(p);
        expect(row(b)[column], kind).toBe(p);
        const after = ((await request(app).get(`/api/artifacts/${kind}/${p}/threads`)).body.data as Array<{ id: string }>).map((t) => t.id);
        expect(after.sort(), kind).toEqual([...before, a, b].sort());
      }
    });

    it('[ac:ac-jeden-watek-moze-miec-jednoczesnie-ar] one chat_thread row carries an anchored artifact (brief_path) and an attached plan (plan_path) at once, and both artifacts list that thread', async () => {
      const planPath = (await plans.create({ title: 'Coexist', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
      const anchored = (await request(app).post(`/api/artifacts/brief/${BRIEF}/threads`).send({})).body.data.threadId as string;
      expect(row(anchored)).toMatchObject({ brief_path: BRIEF, plan_path: null, context_type: 'codebase_chat' });
      new ChatService(db).attachPlanToThread(anchored, planPath);
      // Both per-kind columns on the same row — the attach left the anchor alone.
      expect(row(anchored)).toMatchObject({ brief_path: BRIEF, plan_path: planPath, context_type: 'codebase_chat' });
      const briefIds = ((await request(app).get(`/api/artifacts/brief/${BRIEF}/threads`)).body.data as Array<{ id: string }>).map((t) => t.id);
      const planIds = ((await request(app).get(`/api/artifacts/plan/${planPath}/threads`)).body.data as Array<{ id: string }>).map((t) => t.id);
      expect(briefIds).toContain(anchored);
      expect(planIds).toContain(anchored);
    });

    it('[section:m36bind01] the pin\'s value follows from the row cells: without a value that has the subject in self and Wątek naming its column, the pin is refused and founds nothing', async () => {
      const noPatchPin = express()
        .use(express.json())
        .use(
          '/api/artifacts',
          artifactsRouter({ patch: patches, pageVersions, chat: new ChatService(db), contextTypes: ['chat', 'codebase_chat'] }),
        )
        .use(errorHandler);
      const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
      const before = count();
      const res = await request(noPatchPin).post(`/api/artifacts/patch/${PATCH}/threads`).send({});
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
      expect(count()).toBe(before);
    });

    it('[section:m36bind01] an artifact subject carries no context type: its descriptor is subject, chat_thread column and root kind only', () => {
      for (const d of chatArtifactDescriptors()) {
        expect(Object.keys(d).sort(), d.subject).toEqual(['rootKind', 'subject', 'threadColumn']);
      }
    });
  });

  /**
   * 2.1.74 (M11) — `c4s agent "<msg>" --ct patch --patch <path>` end to end over
   * the real attach route: `runAgent` (the library behind `c4s agent`) talks to
   * this router through a fetch shim. Only the run-turn (`/threads/:id/ask`) is
   * answered by the shim — the turn runtime is not under test here; the thread it
   * is addressed to is.
   */
  describe('c4s agent --ct patch --patch over the attach route (2.1.74)', () => {
    const BRIEF = 'v1-to-v2.md';
    const PEER = { server: 'http://localhost:9999', project: 'peer' };
    let asks: string[];

    beforeEach(async () => {
      asks = [];
      await writeArtifact('brief', BRIEF, { type: 'brief', from_release: 'v1', to_release: 'v2', generated_at: '2026-01-01T00:00:00.000Z', implemented: false }, '# Brief\n');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
          const route = String(url).replace(/^http:\/\/localhost:9999\/api\/projects\/peer/, '/api');
          const reply = (status: number, body: unknown) => ({ status, ok: status < 400, json: async () => body });
          if (route === '/api/config') return reply(200, { name: 'peer', $schemaVersion: 4, configHash: 'sha256:test', roots: [], entitiesDir: 'entities', writingStyle: null, onboarding: {} });
          const ask = /^\/api\/threads\/([^/]+)\/ask$/.exec(route);
          if (ask) {
            asks.push(decodeURIComponent(ask[1]!));
            return reply(200, { threadId: decodeURIComponent(ask[1]!), answer: 'done' });
          }
          const res = await request(app).post(route).send(init?.body ? JSON.parse(init.body) : {});
          return reply(res.status, res.body);
        }),
      );
    });
    afterEach(() => vi.unstubAllGlobals());

    type Row = { context_type: string; patch_path: string | null };
    const row = (id: string): Row => db.prepare('SELECT context_type, patch_path FROM chat_thread WHERE id = ?').get(id) as Row;
    const writePatch = (p: string, applied: boolean, extra: Record<string, unknown> = {}) =>
      writeArtifact('patch', p, { type: 'patch', release: 'v2', patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z', created_by: 'agent', applied, ...extra }, '# Patch — drift\n');
    const agentPatch = (patchPath: string) => runAgent({ ...PEER, message: 'Wdroz patch', contextType: 'patch', patchPath });

    it('[ac:ac-c4s-agent-msg-ct-patch-patch-path-zwr] returns the threadId of a thread that appears on the patch\'s thread list', async () => {
      await writePatch('v1-to-v2-drift.md', false);
      const result = await agentPatch('v1-to-v2-drift.md');
      expect(result.threadId).toEqual(expect.any(String));
      const listed = await request(app).get('/api/artifacts/patch/v1-to-v2-drift.md/threads');
      expect(listed.status).toBe(200);
      expect((listed.body.data as Array<{ id: string }>).map((t) => t.id)).toContain(result.threadId);
      expect(row(result.threadId)).toEqual({ context_type: 'patch', patch_path: 'v1-to-v2-drift.md' });
      // and the turn ran in exactly that thread
      expect(asks).toEqual([result.threadId]);
    });

    it('[ac:ac-patch-na-patchu-z-applied-true-zaklad] P-U7: founds a thread on a patch in state applied — no refusal', async () => {
      await writePatch('done.md', true, { state: 'applied' });
      const result = await agentPatch('done.md');
      expect(row(result.threadId)).toEqual({ context_type: 'patch', patch_path: 'done.md' });
      expect(asks).toEqual([result.threadId]);
    });

    it('[ac:ac-agent-patch-na-patchu-w-stanie-reject] P-AG1: founds a thread on a patch in state rejected — no refusal', async () => {
      await writePatch('refused.md', false, { state: 'rejected', rejected_reason: 'contradicts M10' });
      const result = await agentPatch('refused.md');
      expect(result.threadId).toEqual(expect.any(String));
      expect(row(result.threadId)).toEqual({ context_type: 'patch', patch_path: 'refused.md' });
      expect(asks).toEqual([result.threadId]);
    });

    it('[ac:ac-patch-ze-sciezka-nieistniejacego-patc] a path naming no patch ends in NOT_FOUND, founds no thread and runs no turn', async () => {
      const before = (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
      const err = await agentPatch('nope.md').catch((e) => e);
      expect(err).toBeInstanceOf(AgentError);
      expect((err as AgentError).code).toBe('NOT_FOUND');
      expect((db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n).toBe(before);
      expect(asks).toEqual([]);
    });

    it('[ac:ac-path-pozycji-z-c4s-list-patches-jest] the `path` of a list-patches row is taken by --patch untransformed', async () => {
      // The patches root serves `*.md` at its top level only (M23 file map), so a
      // listed path is a bare file name; one that needs URL-encoding (a space)
      // shows the row is passed through as printed, the encoding being the
      // transport's business, not the caller's.
      const FILE = 'v1-to-v2 drift (rev 2).md';
      await writePatch(FILE, false);
      // `c4s list-patches` prints the route's rows untouched.
      const list = await request(app).get('/api/artifacts/patch');
      expect(list.status).toBe(200);
      const item = (list.body.data as Array<{ path: string }>).find((r) => r.path === FILE)!;
      expect(item).toBeDefined();
      const result = await agentPatch(item.path);
      expect(row(result.threadId)).toEqual({ context_type: 'patch', patch_path: item.path });
      expect(asks).toEqual([result.threadId]);
    });

    it('[ac:ac-path-zwrocony-przez-c4s-create-patch] the `path` create-patch returns is taken by --patch untransformed', async () => {
      // The core behind `c4s create-patch` (POST /api/patches answers its `{ path }`).
      const created = await createPatch(
        { patchesDirAbs: path.join(cwd, patchesDir), releaseExists: (name) => name === 'v2' },
        { release: 'v2', desc: 'endpoint drift', patchKind: 'drift', body: 'details\n' },
        'rest',
      );
      const result = await agentPatch(created.path);
      expect(row(result.threadId)).toEqual({ context_type: 'patch', patch_path: created.path });
    });
  });

  /**
   * 2.1.57 (M36 `m36l4fam`) — the frontmatter write MERGES the keys it was sent
   * into the file read under the same per-path lock it writes under: no
   * `expectedHash`, and neither a concurrent content save nor a second
   * frontmatter write loses a change — for every kind of the family (the patch
   * joined plan and brief here).
   */
  describe('the frontmatter write merges under the per-path lock (2.1.57)', () => {
    const PATCH_FILE = 'v1-to-v2-drift.md';
    const BRIEF_FILE = 'v1-to-v2.md';
    const PATCH_FM = {
      type: 'patch',
      release: 'v2',
      patch_kind: 'drift',
      created_at: '2026-01-02T00:00:00.000Z',
      created_by: 'implementer',
      applied: false,
    };
    const BRIEF_FM = {
      type: 'brief',
      from_release: 'v1',
      to_release: 'v2',
      generated_at: '2026-01-01T00:00:00.000Z',
      implemented: false,
    };
    let planPath: string;
    const read = (dir: string, rel: string) => fs.readFile(path.join(cwd, dir, rel), 'utf-8');
    const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf-8').digest('hex');

    beforeEach(async () => {
      await writeArtifact('brief', BRIEF_FILE, BRIEF_FM, '# Brief: v1 -> v2\n');
      await writeArtifact('patch', PATCH_FILE, PATCH_FM, '# Patch — drift\n');
      planPath = (await plans.create({ title: 'Merge Plan', content: '## Step\n\noriginal\n', changedBy: 'agent' })).planPath;
    });

    it('[entity:patch-api-artifacts-kind-path-frontmatter] [ac:ac-patch-api-artifacts-kind-path-frontma] PATCH /api/artifacts/:kind/:path/frontmatter — the mutable keys of the kind (brief: implemented; plan: title, applied) answer 200 with the write payload, any other key 400 IMMUTABLE_FIELD naming it (patch: the predecessor `applied` too), an unknown path 404; the route takes no expectedHash; for every kind the write adds no file_version row and leaves the body bytes as they were', async () => {
      const cases = [
        { kind: 'brief', dir: briefsDir, file: BRIEF_FILE, ok: { implemented: true }, bad: 'from_release' },
        // 2.2.47: patch `applied` is the predecessor of `state` — not mutable.
        // (The accepted patch `state` write, with its derived predecessor, is
        // the write path's: K7/K8.)
        { kind: 'patch', dir: patchesDir, file: PATCH_FILE, ok: null, bad: 'applied' },
        { kind: 'plan', dir: plansDir, file: () => planPath, ok: { title: 'Renamed', applied: true }, bad: 'created_at' },
      ] as const;
      for (const c of cases) {
        const file = typeof c.file === 'function' ? c.file() : c.file;
        const url = `/api/artifacts/${c.kind}/${file}/frontmatter`;
        const beforeBytes = await read(c.dir, file);
        const before = matter(beforeBytes);
        const rootId = systemRootId(c.kind === 'brief' ? 'briefs' : c.kind === 'patch' ? 'patches' : 'plans');
        const versionsBefore = pageVersions.listVersions(file, rootId);

        let after = beforeBytes;
        if (c.ok) {
          // A stale `expectedHash` beside the frontmatter is not a guard of this route.
          const ok = await request(app).patch(url).send({ frontmatter: c.ok, expectedHash: 'stale' });
          expect(ok.status, c.kind).toBe(200);
          after = await read(c.dir, file);
          expect(ok.body.data, c.kind).toEqual({
            path: file,
            frontmatter: { ...before.data, ...c.ok },
            hash: sha256(after),
          });
          // Only the sent keys changed; the body is the file's, byte for byte.
          expect(matter(after).data, c.kind).toEqual({ ...before.data, ...c.ok });
          expect(fileBodyOf(after), c.kind).toBe(fileBodyOf(beforeBytes));
          // 2.1.102 (M36 `w0gma02l`) — no entry in the artifact's version history, for every kind.
          expect(pageVersions.listVersions(file, rootId), c.kind).toEqual(versionsBefore);
        }

        const refused = await request(app).patch(url).send({ frontmatter: { [c.bad]: 'x' } });
        expect(refused.status, c.kind).toBe(400);
        expect(refused.body.error.code, c.kind).toBe('IMMUTABLE_FIELD');
        expect(refused.body.error.message, c.kind).toContain(c.bad);
        // The refused write leaves the file byte for byte as it was, and records no version.
        expect(await read(c.dir, file), c.kind).toBe(after);
        expect(pageVersions.listVersions(file, rootId), c.kind).toEqual(versionsBefore);

        // An unknown path is 404 — for patch, with a write the guard admits
        // and whose companion check reads the (missing) file.
        const missingBody = c.ok ?? { state: 'rejected', rejected_reason: 'superseded' };
        const missing = await request(app).patch(`/api/artifacts/${c.kind}/no-such.md/frontmatter`).send({ frontmatter: missingBody });
        expect(missing.status, c.kind).toBe(404);
        expect(missing.body.error.code, c.kind).toMatch(/_NOT_FOUND$/);
      }
      // kind `plan`: frontmatter-only writes record no version (create only) — as for brief and patch.
      expect(pageVersions.listVersions(planPath, systemRootId('plans'))).toHaveLength(1);
    });

    it('[entity:get-api-artifacts-kind-path] 2.1.100 (M36): GET /api/artifacts/:kind/:path on a path with no file is 404 with the kind\'s code (plan PLAN_NOT_FOUND, brief BRIEF_NOT_FOUND, patch PATCH_NOT_FOUND) in both projections — the default and view=operation (with or without range)', async () => {
      const cases = [
        { kind: 'plan', code: 'PLAN_NOT_FOUND' },
        { kind: 'brief', code: 'BRIEF_NOT_FOUND' },
        { kind: 'patch', code: 'PATCH_NOT_FOUND' },
      ] as const;
      for (const c of cases) {
        for (const query of ['', '?view=operation', '?view=operation&range=1-10']) {
          const res = await request(app).get(`/api/artifacts/${c.kind}/no-such.md${query}`);
          expect(res.status, `${c.kind}${query}`).toBe(404);
          expect(res.body.error.code, `${c.kind}${query}`).toBe(c.code);
        }
      }
      // The rest is unchanged: an unknown view and a range without view=operation are 400 INVALID_ARGUMENT.
      expect((await request(app).get(`/api/artifacts/plan/${planPath}?view=bogus`)).body.error.code).toBe('INVALID_ARGUMENT');
      expect((await request(app).get(`/api/artifacts/plan/${planPath}?range=1-2`)).body.error.code).toBe('INVALID_ARGUMENT');
    });

    it('[entity:artifact-frontmatter-update-request] the body is `{ frontmatter }` — a partial map: only the keys it carries change, the rest of the frontmatter is the file\'s; no expectedHash field exists in it', async () => {
      const body: ArtifactFrontmatterUpdateRequest = { frontmatter: { title: 'Only the title' } };
      expectTypeOf<keyof ArtifactFrontmatterUpdateRequest>().toEqualTypeOf<'frontmatter'>();
      const url = `/api/artifacts/plan/${planPath}/frontmatter`;

      const titled = await request(app).patch(url).send(body);
      expect(titled.status).toBe(200);
      expect(titled.body.data.frontmatter).toMatchObject({ title: 'Only the title', applied: false });

      const flagged = await request(app).patch(url).send({ frontmatter: { applied: true } });
      expect(flagged.status).toBe(200);
      // The earlier title survives a write that did not carry it.
      expect(matter(await read(plansDir, planPath)).data).toMatchObject({ title: 'Only the title', applied: true, type: 'plan' });
    });

    it('[section:m36l4fam] a frontmatter write racing a content save loses neither — for patch, brief and plan alike; when the flag lands first, the content save is refused by its own guard instead of overwriting it', async () => {
      // Patch: the save is queued first, the flag reads the file the save left.
      const p = await patches.getPatch(PATCH_FILE, { full: true });
      await Promise.all([
        // 2.2.47: the detail's `frontmatter` carries the RESOLVED state; a save
        // recomposes the file from the header as stored, i.e. from `content`.
        patches.updateContent({ path: PATCH_FILE, content: matter.stringify('# Patch — edited by the user\n', matter(p.content).data), expectedHash: p.hash }),
        patches.setPatchState({ path: PATCH_FILE, state: 'applied', changedBy: 'user' }),
      ]);
      let onDisk = matter(await read(patchesDir, PATCH_FILE));
      expect(onDisk.content).toContain('edited by the user');
      expect(onDisk.data).toEqual({ ...PATCH_FM, state: 'applied', applied: true });

      // Brief: the same race.
      const b = await briefs.getBrief(BRIEF_FILE, { full: true });
      await Promise.all([
        briefs.updateContent({ path: BRIEF_FILE, content: matter.stringify('# Brief — edited by the user\n', b.frontmatter), expectedHash: b.hash, changedBy: 'user' }),
        briefs.updateFrontmatter({ path: BRIEF_FILE, patch: { implemented: true }, changedBy: 'user' }),
      ]);
      onDisk = matter(await read(briefsDir, BRIEF_FILE));
      expect(onDisk.content).toContain('edited by the user');
      expect(onDisk.data.implemented).toBe(true);

      // Plan: the same race.
      const pl = await plans.getByPath(planPath, { full: true });
      await Promise.all([
        plans.updateContent({ path: planPath, content: pl.content.replace('original', 'edited by the user'), expectedHash: pl.hash, changedBy: 'user' }),
        plans.updateFrontmatter({ path: planPath, patch: { applied: true }, changedBy: 'user', threadId: null }),
      ]);
      onDisk = matter(await read(plansDir, planPath));
      expect(onDisk.content).toContain('edited by the user');
      expect(onDisk.data.applied).toBe(true);

      // The other order: the flag first, then a save armed with the hash from
      // before it — refused (409), and the flag stays written.
      const stale = await patches.getPatch(PATCH_FILE, { full: true });
      const results = await Promise.allSettled([
        patches.setPatchState({ path: PATCH_FILE, state: 'pending', changedBy: 'user' }),
        patches.updateContent({ path: PATCH_FILE, content: matter.stringify('# Patch — late save\n', matter(stale.content).data), expectedHash: stale.hash }),
      ]);
      expect(results[0].status).toBe('fulfilled');
      expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'PATCH_CONFLICT' } });
      onDisk = matter(await read(patchesDir, PATCH_FILE));
      expect(onDisk.data.applied).toBe(false);
      expect(onDisk.content).toContain('edited by the user');
    });

    it('[section:m36l4fam] two frontmatter writes in flight keep both keys', async () => {
      await Promise.all([
        plans.updateFrontmatter({ path: planPath, patch: { title: 'Both survive' }, changedBy: 'user', threadId: null }),
        plans.updateFrontmatter({ path: planPath, patch: { applied: true }, changedBy: 'user', threadId: null }),
      ]);
      expect(matter(await read(plansDir, planPath)).data).toMatchObject({ title: 'Both survive', applied: true });

      // 2.2.47: patch `applied` is no longer mutable through the route (it is
      // the predecessor of `state`); the state operation keeps the lock, and the
      // second of two equal transitions is a repeat.
      const both = await Promise.all([
        patches.setPatchState({ path: PATCH_FILE, state: 'applied', changedBy: 'agent' }),
        patches.setPatchState({ path: PATCH_FILE, state: 'applied', changedBy: 'agent' }),
      ]);
      expect(both.map((r) => r.changed)).toEqual([true, false]);
      expect(matter(await read(patchesDir, PATCH_FILE)).data).toEqual({ ...PATCH_FM, state: 'applied', applied: true });
    });

    it('[section:m23mcp01] [section:m23edg01] mark_patch_applied racing the user\'s content save: no expectedHash, no refusal, and the user\'s edit survives — the write merges only `applied` under the per-path lock', async () => {
      const p = await patches.getPatch(PATCH_FILE, { full: true });
      const [, marked] = await Promise.all([
        patches.updateContent({ path: PATCH_FILE, content: matter.stringify('# Patch — the user\'s concurrent edit\n', matter(p.content).data), expectedHash: p.hash }),
        patches.setPatchState({ path: PATCH_FILE, state: 'applied', changedBy: 'agent' }),
      ]);
      expect(marked).toEqual({ state: 'applied', changed: true });
      const onDisk = matter(await read(patchesDir, PATCH_FILE));
      expect(onDisk.content).toContain("the user's concurrent edit");
      expect(onDisk.data).toEqual({ ...PATCH_FM, state: 'applied', applied: true });
      // 2.1.102 (M36 `w0gma02l`): the save is on the patch's version axis; the
      // flag alone, a header-only change, adds no entry.
      const rows = pageVersions.listVersions(PATCH_FILE, systemRootId('patches'));
      expect(rows.map((r) => [r.op, r.changedBy])).toEqual([
        ['update', 'user'],
        ['create', 'filesystem'],
      ]);
    });

    it('[ac:ac-patch-api-artifacts-plan-path-frontma] changing a plan frontmatter key other than title and applied is refused, and the refusal names that key', async () => {
      for (const key of ['type', 'created_at', 'created_by', 'roots'] as const) {
        const res = await request(app)
          .patch(`/api/artifacts/plan/${planPath}/frontmatter`)
          .send({ frontmatter: { [key]: 'x' } });
        expect(res.status, key).toBe(400);
        expect(res.body.error.code, key).toBe('IMMUTABLE_FIELD');
        expect(res.body.error.message, key).toContain(key);
      }
      // title and applied are the two that pass.
      const ok = await request(app)
        .patch(`/api/artifacts/plan/${planPath}/frontmatter`)
        .send({ frontmatter: { title: 'Fine', applied: true } });
      expect(ok.status).toBe(200);
    });

    /**
     * 2.2.8 (M36 `m36l4fam`, brief §6, criterion 6-03) — the guard reads the
     * root-kind declaration of the subject: per kind, every mutable key of
     * `headerContractOf(<root kind>)` is accepted, every immutable key and any
     * other key is 400 IMMUTABLE_FIELD, and the declaration's version axis
     * (`inVersionAxis: false`) keeps a header-only write off the history.
     */
    it('[section:m36l4fam] per kind, the guard admits exactly the mutable keys of the subject\'s root-kind declaration; any other key is 400 IMMUTABLE_FIELD; a header-only write adds no version', async () => {
      const files: Record<string, { file: string; dir: string }> = {
        briefs: { file: BRIEF_FILE, dir: briefsDir },
        patches: { file: PATCH_FILE, dir: patchesDir },
        plans: { file: planPath, dir: plansDir },
      };
      const kindOf: Record<string, string> = { briefs: 'brief', patches: 'patch', plans: 'plan' };
      const descriptors = chatArtifactDescriptors();
      expect(descriptors.map((d) => d.rootKind).sort()).toEqual(['briefs', 'patches', 'plans']);
      for (const d of descriptors) {
        const contract = headerContractOf(d.rootKind)!;
        expect(contract, d.rootKind).toBeDefined();
        expect(contract.inVersionAxis, d.rootKind).toBe(false);
        const { file, dir } = files[d.rootKind];
        const url = `/api/artifacts/${kindOf[d.rootKind]}/${file}/frontmatter`;
        const rootId = systemRootId(d.rootKind);
        const versionsBefore = pageVersions.listVersions(file, rootId);
        const bodyBefore = fileBodyOf(await read(dir, file));

        // 2.2.47: the value comes from the field's declared domain; a field
        // without one takes any string. Patch `state` / `rejected_reason` writes
        // land through the write path (derived predecessor, companion removal —
        // K7/K8), so the accepted patch write is asserted there, not here.
        const accepted = d.rootKind === 'patches' ? [] : contract.mutable;
        for (const key of accepted) {
          const value = fieldDomainValues(contract, key)?.[0] ?? 'Declared title';
          const res = await request(app).patch(url).send({ frontmatter: { [key]: value } });
          expect(res.status, `${d.rootKind}.${key}`).toBe(200);
          expect(res.body.data.frontmatter[key], `${d.rootKind}.${key}`).toEqual(value);
        }
        // Header-only writes: the body is untouched and no version is added.
        expect(fileBodyOf(await read(dir, file)), d.rootKind).toBe(bodyBefore);
        expect(pageVersions.listVersions(file, rootId), d.rootKind).toEqual(versionsBefore);

        // A predecessor (patch `applied`) is not mutable either: IMMUTABLE_FIELD.
        for (const key of [...contract.immutable, ...predecessorFieldsOf(contract), 'not_a_declared_key']) {
          const res = await request(app).patch(url).send({ frontmatter: { [key]: 'x' } });
          expect(res.status, `${d.rootKind}.${key}`).toBe(400);
          expect(res.body.error.code, `${d.rootKind}.${key}`).toBe('IMMUTABLE_FIELD');
          expect(res.body.error.message, `${d.rootKind}.${key}`).toContain(key);
        }
      }
    });

    it('[section:m36l4fam] changing the root-kind declaration\'s mutable list changes what the guard accepts — the route holds no field names of its own', async () => {
      const contract = headerContractOf('plans') as { -readonly [K in keyof HeaderContract]: HeaderContract[K] };
      const original = contract.mutable;
      const url = `/api/artifacts/plan/${planPath}/frontmatter`;
      try {
        // A key the declaration does not list is refused…
        const before = await request(app).patch(url).send({ frontmatter: { reviewer: 'ann' } });
        expect(before.status).toBe(400);
        expect(before.body.error.code).toBe('IMMUTABLE_FIELD');

        // …and passes the guard once the declaration lists it, while a key it
        // drops (`title`) is refused from then on.
        contract.mutable = ['applied', 'reviewer'];
        const added = await request(app).patch(url).send({ frontmatter: { reviewer: 'ann', applied: true } });
        expect(added.status).toBe(200);
        const dropped = await request(app).patch(url).send({ frontmatter: { title: 'No longer mutable' } });
        expect(dropped.status).toBe(400);
        expect(dropped.body.error.code).toBe('IMMUTABLE_FIELD');
        expect(dropped.body.error.message).toContain('title');
      } finally {
        contract.mutable = original;
      }
      // Restored: title is mutable again.
      const restored = await request(app).patch(url).send({ frontmatter: { title: 'Mutable again' } });
      expect(restored.status).toBe(200);
    });
  });

  /**
   * 2.2.47 (M36 `7kzxldee`, brief §1.3 write validation) — the guard validates
   * values from the kind's header contract: a domain, the companion rule on the
   * merged state, and the predecessor as an immutable key.
   */
  describe('frontmatter values against the kind contract (2.2.47)', () => {
    const PATCH_FILE = 'v1-to-v2-drift.md';
    const BRIEF_FILE = 'v1-to-v2.md';
    const PATCH_FM = {
      type: 'patch',
      release: 'v2',
      patch_kind: 'drift',
      created_at: '2026-01-02T00:00:00.000Z',
      created_by: 'implementer',
      applied: false,
    };
    let planPath: string;
    const read = (dir: string, rel: string) => fs.readFile(path.join(cwd, dir, rel), 'utf-8');
    const patchUrl = `/api/artifacts/patch/${PATCH_FILE}/frontmatter`;

    beforeEach(async () => {
      await writeArtifact(
        'brief',
        BRIEF_FILE,
        { type: 'brief', origin: { spec: 'spec-a', from: 'v1', to: 'v2' }, generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
        '# Brief\n',
      );
      await writeArtifact('patch', PATCH_FILE, PATCH_FM, '# Patch — drift\n');
      planPath = (await plans.create({ title: 'Valued', content: '## Step\n\nx\n', changedBy: 'agent' })).planPath;
    });

    it('[ac:ac-pole-zmienne-bez-dziedziny-np-title-p] a mutable field without a domain (plan `title`) accepts any string', async () => {
      const url = `/api/artifacts/plan/${planPath}/frontmatter`;
      for (const title of ['Plain', 'yes', '123', 'true', 'Zażółć gęślą jaźń — "quoted": [x]']) {
        const res = await request(app).patch(url).send({ frontmatter: { title } });
        expect(res.status, title).toBe(200);
        expect(res.body.data.frontmatter.title, title).toBe(title);
        expect(matter(await read(plansDir, planPath)).data.title, title).toBe(title);
      }
    });

    it('[ac:ac-zapis-wartosci-spoza-dziedziny-pola-z] a value outside the mutable field\'s domain is 400 INVALID_FIELD_VALUE naming the field and the value, for every kind, and the file stays as it was', async () => {
      const cases = [
        { url: `/api/artifacts/brief/${BRIEF_FILE}/frontmatter`, dir: briefsDir, file: BRIEF_FILE, field: 'implemented', value: 'true' },
        { url: patchUrl, dir: patchesDir, file: PATCH_FILE, field: 'state', value: 'done' },
        { url: `/api/artifacts/plan/${planPath}/frontmatter`, dir: plansDir, file: planPath, field: 'applied', value: 1 },
      ];
      for (const c of cases) {
        const before = await read(c.dir, c.file);
        const res = await request(app).patch(c.url).send({ frontmatter: { [c.field]: c.value } });
        expect(res.status, c.field).toBe(400);
        expect(res.body.error.code, c.field).toBe('INVALID_FIELD_VALUE');
        expect(res.body.error.message, c.field).toContain(c.field);
        expect(res.body.error.message, c.field).toContain(JSON.stringify(c.value));
        expect(await read(c.dir, c.file), c.field).toBe(before);
      }
    });

    it('[ac:ac-zapis-applied-yes-w-planie-trasa-fron] writing `applied: "yes"` to a plan through the frontmatter route is 400 INVALID_FIELD_VALUE', async () => {
      const url = `/api/artifacts/plan/${planPath}/frontmatter`;
      const before = await read(plansDir, planPath);
      const res = await request(app).patch(url).send({ frontmatter: { applied: 'yes' } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_FIELD_VALUE');
      expect(res.body.error.message).toContain('applied');
      expect(res.body.error.message).toContain('"yes"');
      expect(await read(plansDir, planPath)).toBe(before);
    });

    it('[ac:ac-zapis-wartosci-ktora-wymaga-pola-towa] a value requiring a companion field sent without it, or with it empty after trim, is 400 INVALID_FIELD_VALUE', async () => {
      const before = await read(patchesDir, PATCH_FILE);
      for (const frontmatter of [
        { state: 'rejected' },
        { state: 'rejected', rejected_reason: '' },
        { state: 'rejected', rejected_reason: '   \n\t' },
      ]) {
        const res = await request(app).patch(patchUrl).send({ frontmatter });
        expect(res.status, JSON.stringify(frontmatter)).toBe(400);
        expect(res.body.error.code, JSON.stringify(frontmatter)).toBe('INVALID_FIELD_VALUE');
        expect(res.body.error.message).toContain('rejected_reason');
        expect(res.body.error.message).toContain('state');
      }
      expect(await read(patchesDir, PATCH_FILE)).toBe(before);
    });

    it('[ac:ac-pole-towarzyszace-przeslane-przy-wart] a companion field sent with a value that does not require it is 400 INVALID_FIELD_VALUE — sent beside that value, or alone over a file whose state does not require it', async () => {
      const before = await read(patchesDir, PATCH_FILE);
      for (const frontmatter of [
        { state: 'pending', rejected_reason: 'superseded' },
        { state: 'applied', rejected_reason: 'superseded' },
        // Alone: the merged state is the file's (pending), which needs no reason.
        { rejected_reason: 'superseded' },
      ]) {
        const res = await request(app).patch(patchUrl).send({ frontmatter });
        expect(res.status, JSON.stringify(frontmatter)).toBe(400);
        expect(res.body.error.code, JSON.stringify(frontmatter)).toBe('INVALID_FIELD_VALUE');
        expect(res.body.error.message).toContain('rejected_reason');
        expect(res.body.error.message).toContain('"superseded"');
      }
      expect(await read(patchesDir, PATCH_FILE)).toBe(before);
    });

    it('[section:7kzxldee] the predecessor (patch `applied`) is not mutable: 400 IMMUTABLE_FIELD naming it, even beside a valid `state`', async () => {
      for (const frontmatter of [{ applied: true }, { state: 'applied', applied: true }]) {
        const res = await request(app).patch(patchUrl).send({ frontmatter });
        expect(res.status, JSON.stringify(frontmatter)).toBe(400);
        expect(res.body.error.code, JSON.stringify(frontmatter)).toBe('IMMUTABLE_FIELD');
        expect(res.body.error.message).toContain('applied');
      }
    });

    it('[section:7kzxldee] the companion rule runs on the merged state with the predecessor resolved first: `rejected_reason` alone passes over a rejected file and is refused otherwise', () => {
      const contract = headerContractOf('patches')!;
      const reasonOnly = { rejected_reason: 'superseded by v3' };
      // The file is already rejected (and carries the matching predecessor): the reason alone passes.
      expect(() =>
        assertFrontmatterCompanions(contract, reasonOnly, { ...PATCH_FM, state: 'rejected', applied: false, rejected_reason: 'old' }),
      ).not.toThrow();
      // Refused over a pending file, an applied file and a legacy file whose
      // predecessor alone says applied.
      for (const header of [
        { ...PATCH_FM },
        { ...PATCH_FM, state: 'applied', applied: true },
        { ...PATCH_FM, applied: true },
        // A predecessor that disagrees with the field wins the resolution: applied, not rejected.
        { ...PATCH_FM, state: 'rejected', applied: true, rejected_reason: 'old' },
      ]) {
        let code: unknown;
        try {
          assertFrontmatterCompanions(contract, reasonOnly, header);
        } catch (err) {
          code = (err as { code?: unknown }).code;
        }
        expect(code, JSON.stringify(header)).toBe('INVALID_FIELD_VALUE');
      }
      // `state: rejected` sent over a file that already carries a reason: the merged state has it.
      expect(() =>
        assertFrontmatterCompanions(contract, { state: 'rejected' }, { ...PATCH_FM, rejected_reason: 'kept' }),
      ).not.toThrow();
      // A write that touches neither the field nor its companion is not checked.
      expect(() => assertFrontmatterCompanions(contract, {}, { ...PATCH_FM, state: 'rejected' })).not.toThrow();
      // Domain and key checks need no file: a valid `state` passes them.
      expect(() => assertFrontmatterKeysAndValues(contract, { state: 'rejected', rejected_reason: 'x' })).not.toThrow();
    });

    const versionCount = async () => {
      const res = await request(app).get(`/api/artifacts/patch/${PATCH_FILE}/versions`);
      expect(res.status).toBe(200);
      return (res.body.data as unknown[]).length;
    };
    const bodyOf = (content: string) => content.slice(content.indexOf('# Patch'));

    it('[ac:ac-zapis-pola-z-poprzednikiem-zapisuje-w] writing `state` also writes its predecessor `applied`, derived through the reverse mapping (applied == (state == applied)), in the same header-only write', async () => {
      const versionsBefore = await versionCount();
      const bodyBefore = bodyOf(await read(patchesDir, PATCH_FILE));
      for (const [state, applied, extra] of [
        ['applied', true, {}],
        ['pending', false, {}],
        ['rejected', false, { rejected_reason: 'superseded by v3' }],
        ['applied', true, {}],
      ] as const) {
        const res = await request(app).patch(patchUrl).send({ frontmatter: { state, ...extra } });
        expect(res.status, state).toBe(200);
        const fm = matter(await read(patchesDir, PATCH_FILE)).data;
        expect(fm.state, state).toBe(state);
        expect(fm.applied, state).toBe(applied);
        expect(res.body.data.frontmatter.applied, state).toBe(applied);
        // The rest of the header is the file's.
        expect(fm.release).toBe('v2');
        expect(fm.patch_kind).toBe('drift');
      }
      // A header-only write: the body bytes are untouched and no version is added.
      expect(bodyOf(await read(patchesDir, PATCH_FILE))).toBe(bodyBefore);
      expect(await versionCount()).toBe(versionsBefore);
    });

    it('[ac:ac-zapis-wartosci-innej-niz-wymagajaca-p] writing a value that needs no companion removes the companion from the file; `rejected` with a reason keeps it', async () => {
      const reject = await request(app)
        .patch(patchUrl)
        .send({ frontmatter: { state: 'rejected', rejected_reason: 'superseded by v3' } });
      expect(reject.status).toBe(200);
      expect(matter(await read(patchesDir, PATCH_FILE)).data.rejected_reason).toBe('superseded by v3');
      // `rejected` again with a new reason keeps (replaces) it.
      const again = await request(app).patch(patchUrl).send({ frontmatter: { state: 'rejected', rejected_reason: 'obsolete' } });
      expect(again.status).toBe(200);
      let fm = matter(await read(patchesDir, PATCH_FILE)).data;
      expect(fm.state).toBe('rejected');
      expect(fm.rejected_reason).toBe('obsolete');

      for (const state of ['pending', 'applied'] as const) {
        // Back to rejected with a reason, then the value that needs none.
        await request(app).patch(patchUrl).send({ frontmatter: { state: 'rejected', rejected_reason: 'r' } }).expect(200);
        const res = await request(app).patch(patchUrl).send({ frontmatter: { state } });
        expect(res.status, state).toBe(200);
        fm = matter(await read(patchesDir, PATCH_FILE)).data;
        expect(fm.state, state).toBe(state);
        expect(Object.prototype.hasOwnProperty.call(fm, 'rejected_reason'), state).toBe(false);
        expect(res.body.data.frontmatter.rejected_reason, state).toBeUndefined();
      }
    });

    it('[ac:ac-czlowiek-przestawia-patch-ze-stanu-re] P-H1: a human moves a rejected patch back to pending through PATCH /api/artifacts/patch/:path/frontmatter — state: pending, applied: false, no rejected_reason, and the patch is back in the pending list', async () => {
      await request(app)
        .patch(patchUrl)
        .send({ frontmatter: { state: 'rejected', rejected_reason: 'superseded by v3' } })
        .expect(200);
      expect(matter(await read(patchesDir, PATCH_FILE)).data.state).toBe('rejected');
      const listed = async (state: string) =>
        ((await request(app).get(`/api/artifacts/patch?state=${state}`)).body.data as ArtifactListItem[]).map((i) => i.path);
      expect(await listed('rejected')).toContain(PATCH_FILE);
      expect(await listed('pending')).not.toContain(PATCH_FILE);

      // rejected → pending: allowed to a human (the agent channel has no such move).
      const res = await request(app).patch(patchUrl).send({ frontmatter: { state: 'pending' } });
      expect(res.status).toBe(200);
      const fm = matter(await read(patchesDir, PATCH_FILE)).data;
      expect(fm.state).toBe('pending');
      expect(fm.applied).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(fm, 'rejected_reason')).toBe(false);
      expect(res.body.data.frontmatter.state).toBe('pending');
      expect(res.body.data.frontmatter.applied).toBe(false);
      expect(res.body.data.frontmatter.rejected_reason).toBeUndefined();
      // Back in the queue.
      expect(await listed('pending')).toContain(PATCH_FILE);
      expect(await listed('rejected')).not.toContain(PATCH_FILE);
    });

    it('[ac:ac-get-api-artifacts-patch-state-rejecte] P-L3: GET /api/artifacts/patch?state=rejected returns only rejected patches, each carrying state and rejected_reason in frontmatter; an omitted filter returns them all', async () => {
      const pfm = (name: string, extra: Record<string, unknown>) => ({ ...PATCH_FM, created_at: `2026-01-0${name}T00:00:00.000Z`, ...extra });
      await writeArtifact('patch', 'r-one.md', pfm('3', { state: 'rejected', applied: false, rejected_reason: 'obsolete' }), '# Patch\n');
      await writeArtifact('patch', 'r-applied.md', pfm('4', { state: 'applied', applied: true }), '# Patch\n');
      await writeArtifact('patch', 'r-legacy.md', pfm('5', { applied: true }), '# Patch\n');
      // A rejected state the predecessor overrules: resolved applied, not rejected.
      await writeArtifact('patch', 'r-overruled.md', pfm('6', { state: 'rejected', applied: true, rejected_reason: 'x' }), '# Patch\n');
      await writeArtifact('patch', 'r-two.md', pfm('7', { state: 'rejected', applied: false, rejected_reason: 'duplicate' }), '# Patch\n');

      const res = await request(app).get('/api/artifacts/patch?state=rejected');
      expect(res.status).toBe(200);
      const rows = res.body.data as ArtifactListItem[];
      expect(rows.map((r) => r.path)).toEqual(['r-one.md', 'r-two.md']);
      for (const row of rows) expect(row.frontmatter.state, row.path).toBe('rejected');
      expect(rows.map((r) => r.frontmatter.rejected_reason)).toEqual(['obsolete', 'duplicate']);

      const all = ((await request(app).get('/api/artifacts/patch')).body.data as ArtifactListItem[]).map((r) => r.path);
      expect([...all].sort()).toEqual([PATCH_FILE, 'r-applied.md', 'r-legacy.md', 'r-one.md', 'r-overruled.md', 'r-two.md'].sort());
    });
  });

  /**
   * 2.1.48 (M36 `r2nekhf5`) — the detail route's two projections, for all three
   * kinds at once (the route is shared). Every artifact here is LONGER than the
   * response budget, so "the whole file" is proven by its last line.
   */
  describe('the detail route\'s two projections (2.1.48)', () => {
    const LAST = 'LAST LINE OF THE FILE';
    const bigBody =
      Array.from({ length: Math.ceil(DEFAULT_BUDGET_CHARS / 30) }, (_, i) => `${i} ${'x'.repeat(60)}`).join('\n') +
      `\n${LAST}\n`;
    const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
    const KINDS = [
      { kind: 'brief', file: path.join(briefsDir, 'big.md'), url: '/api/artifacts/brief/big.md' },
      { kind: 'patch', file: path.join(patchesDir, 'big.md'), url: '/api/artifacts/patch/big.md' },
      { kind: 'plan', file: path.join(plansDir, 'big-plan.md'), url: '/api/artifacts/plan/big-plan.md' },
    ] as const;
    const onDisk = (file: string) => fs.readFile(path.join(cwd, file), 'utf-8');
    /**
     * 2.2.10 (spec-operation `get-brief`) — the text a `view=operation` answer
     * carries: a brief and (spec-operation `get-patch`) a patch answer the
     * artifact read contract's payload, whose text is only in
     * `windows[].content`; (spec-operation `get-plan`) so does a plan, whose
     * header also carries the plan's own fields.
     */
    const opText = (_kind: string, data: Record<string, any>): string =>
      (data.windows as Array<{ content: string }>).map((w) => w.content).join('\n');
    const CONTRACT_KEYS = ['chars', 'frontmatter', 'hash', 'lines', 'outline', 'path', 'truncated', 'truncationHint', 'windows'];
    const PLAN_KIND_KEYS = ['applied', 'createdAt', 'currentVersion', 'title', 'updatedAt'];

    beforeEach(async () => {
      await writeArtifact(
        'brief',
        'big.md',
        { type: 'brief', from_release: null, to_release: null, generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
        bigBody,
      );
      await writeArtifact('patch', 'big.md', { type: 'patch', patch_kind: 'drift', brief: 'big.md', applied: false }, bigBody);
      const made = await plans.create({ title: 'Big Plan', content: bigBody, changedBy: 'agent' });
      expect(made.planPath).toBe('big-plan.md');
    });

    it('[entity:get-api-artifacts-kind-path] GET /api/artifacts/:kind/:path — default projection: the whole ArtifactResponse with no budget, window or truncated; view=operation: the get_<kind> payload with the line window and the budget; an unknown view or a range without view=operation is 400 INVALID_ARGUMENT', async () => {
      for (const { kind, file, url } of KINDS) {
        const bytes = await onDisk(file);
        expect(bytes.length, kind).toBeGreaterThan(DEFAULT_BUDGET_CHARS);

        // Default projection: { data: ArtifactResponse } — path, frontmatter, body, content, hash.
        const editor = await request(app).get(url);
        expect(editor.status, kind).toBe(200);
        expect(Object.keys(editor.body.data).sort(), kind).toEqual(['body', 'content', 'frontmatter', 'hash', 'path']);
        expect(typeof editor.body.data.path, kind).toBe('string');
        expect(typeof editor.body.data.frontmatter, kind).toBe('object');
        expect(editor.body.data.content, kind).toBe(bytes);
        expect(editor.body.data.body, kind).toContain(LAST);
        expect(editor.body.data.hash, kind).toBe(sha256(bytes));

        // Operation projection: the get_<kind> payload, cut at the budget and flagged.
        const op = await request(app).get(`${url}?view=operation`);
        expect(op.status, kind).toBe(200);
        expect(Object.keys(op.body.data).sort(), kind).toEqual(
          (kind === 'plan' ? [...CONTRACT_KEYS, ...PLAN_KIND_KEYS] : CONTRACT_KEYS).sort(),
        );
        expect(op.body.data.truncated, kind).toBe(true);
        expect(op.body.data.hash, kind).toBe(sha256(bytes));
        const windowed = await request(app).get(`${url}?view=operation&range=2-4`);
        expect(windowed.status, kind).toBe(200);
        expect(opText(kind, windowed.body.data), kind).toBe(bytes.split('\n').slice(1, 4).join('\n'));

        // The refusals.
        for (const bad of [`${url}?view=raw`, `${url}?range=1-4`]) {
          const res = await request(app).get(bad);
          expect(res.status, `${kind} ${bad}`).toBe(400);
          expect(res.body.error.code, `${kind} ${bad}`).toBe('INVALID_ARGUMENT');
        }
      }
    });

    it('[ac:ac-get-api-artifacts-kind-path-bez-view] without view an artifact longer than the response budget comes back whole, its last line included', async () => {
      for (const { kind, file, url } of KINDS) {
        const bytes = await onDisk(file);
        const res = await request(app).get(url);
        expect(res.status, kind).toBe(200);
        expect(res.body.data.content.length, kind).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
        expect(res.body.data.content.trimEnd().split('\n').at(-1), kind).toBe(LAST);
        expect(res.body.data.content, kind).toBe(bytes);
        expect(res.body.data.truncated, kind).toBeUndefined();
        expect(res.body.data.truncationHint, kind).toBeUndefined();
      }
    });

    it('[ac:ac-get-api-artifacts-kind-path-view-oper] view=operation for an artifact longer than the response budget answers truncated: true', async () => {
      for (const { kind, file, url } of KINDS) {
        const bytes = await onDisk(file);
        const res = await request(app).get(`${url}?view=operation`);
        expect(res.status, kind).toBe(200);
        expect(res.body.data.truncated, kind).toBe(true);
        expect(opText(kind, res.body.data).length, kind).toBeLessThan(bytes.length);
        expect(opText(kind, res.body.data), kind).not.toContain(LAST);
      }
    });

    it('[ac:ac-get-api-artifacts-kind-path-z-range-a] range without view=operation is a 400 whose message points at view=operation', async () => {
      for (const { kind, url } of KINDS) {
        for (const range of ['1-10', '1:10', '']) {
          const res = await request(app).get(`${url}?range=${range}`);
          expect(res.status, `${kind} range=${range}`).toBe(400);
          expect(res.body.error.code, `${kind} range=${range}`).toBe('INVALID_ARGUMENT');
          expect(res.body.error.message, `${kind} range=${range}`).toContain('view=operation');
        }
      }
    });

    it('[ac:ac-get-api-artifacts-kind-path-z-wartosc] a view other than operation is a 400, never a silent default projection', async () => {
      for (const { kind, url } of KINDS) {
        for (const view of ['editor', 'OPERATION', '', 'operation&view=operation']) {
          const res = await request(app).get(`${url}?view=${view}`);
          expect(res.status, `${kind} view=${view}`).toBe(400);
          expect(res.body.error.code, `${kind} view=${view}`).toBe('INVALID_ARGUMENT');
          expect(res.body.error.message, `${kind} view=${view}`).toContain('view=operation');
          expect(res.body.data, `${kind} view=${view}`).toBeUndefined();
        }
      }
    });

    it('[ac:ac-hash-z-view-operation-z-oknem-range-j] the hash of view=operation with a range window equals the default projection\'s hash of the same file', async () => {
      for (const { kind, url } of KINDS) {
        const whole = await request(app).get(url);
        const windowed = await request(app).get(`${url}?view=operation&range=3-7`);
        expect(windowed.status, kind).toBe(200);
        expect(opText(kind, windowed.body.data).split('\n'), kind).toHaveLength(5);
        expect(windowed.body.data.hash, kind).toBe(whole.body.data.hash);
        // The cut read (no window) carries the same whole-file hash too.
        const cut = await request(app).get(`${url}?view=operation`);
        expect(cut.body.data.hash, kind).toBe(whole.body.data.hash);
      }
    });

    it('[ac:ac-truncationhint-z-view-operation-wskaz] the truncationHint of view=operation proposes a retry with range under the same view=operation, and that retry is served', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = (await onDisk(file)).split('\n');
        const cut = await request(app).get(`${url}?view=operation`);
        expect(cut.body.data.truncated, kind).toBe(true);
        const hint: string = cut.body.data.truncationHint;
        expect(hint, kind).toContain('?view=operation&range=');
        // Not the tool channel's spelling — that call does not exist on this route.
        expect(hint, kind).not.toContain('range: {');
        const m = /\?view=operation&range=(\d+)-(\d+)/.exec(hint);
        expect(m, kind).not.toBeNull();
        const retry = await request(app).get(`${url}?view=operation&range=${m![1]}-${m![2]}`);
        expect(retry.status, kind).toBe(200);
        expect(opText(kind, retry.body.data).split('\n')[0], kind).toBe(lines[Number(m![1]) - 1]);
      }
    });

    /*
     * 2.1.48 (M10 `plan-page`) — the plan editor's Save over the whole file it
     * read from the default projection. The client side (the screen, the
     * banner) is in `src/client/components/PlanPage.render.test.ts`.
     */
    it('[ac:ac-po-save-planu-dluzszego-niz-budzet-od] a Save of the whole plan (longer than the response budget) leaves the file ending with its last line', async () => {
      const url = '/api/artifacts/plan/big-plan.md';
      const read = await request(app).get(url);
      expect(read.body.data.content.length).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
      // What the editor sends: the frontmatter block it read + the edited body.
      const edited = read.body.data.content.replace('0 xxx', '0 EDITED xxx');
      const res = await request(app).put(`${url}/content`).send({ content: edited, expectedHash: read.body.data.hash });
      expect(res.status).toBe(200);
      const bytes = await onDisk(path.join(plansDir, 'big-plan.md'));
      expect(bytes).toBe(edited);
      expect(bytes).toContain('0 EDITED xxx');
      expect(bytes.trimEnd().split('\n').at(-1)).toBe(LAST);
      expect(res.body.data.hash).toBe(sha256(bytes));
    });

    it('[ac:ac-save-planu-zmienionego-w-miedzyczasie] a Save of a plan changed on disk meanwhile is refused 409 PLAN_CONFLICT and the file on disk stays byte-identical', async () => {
      const url = '/api/artifacts/plan/big-plan.md';
      const file = path.join(cwd, plansDir, 'big-plan.md');
      const read = await request(app).get(url);
      // Somebody else (vim, another tab) writes the plan after the editor read it.
      const foreign = read.body.data.content.replace(LAST, `${LAST} — changed on disk`);
      await fs.writeFile(file, foreign, 'utf-8');
      const versionsBefore = (await request(app).get(`${url}/versions`)).body.data.length;

      const res = await request(app)
        .put(`${url}/content`)
        .send({ content: read.body.data.content.replace('0 xxx', '0 MINE xxx'), expectedHash: read.body.data.hash });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PLAN_CONFLICT');
      expect(res.body.currentHash).toBe(sha256(foreign));
      expect(res.body.currentContent).toBe(foreign);
      // Nothing was overwritten: same bytes, no new file_version row.
      expect(await fs.readFile(file, 'utf-8')).toBe(foreign);
      expect((await request(app).get(`${url}/versions`)).body.data.length).toBe(versionsBefore);
    });
  });

  /**
   * 2.2.10 (M36 `r2nekhf5`, `9ughe5kw`, `7ssg1zgg`; endpoint
   * `get-api-artifacts-kind-path`) — `view=operation` takes the artifact read
   * contract's parameters in the query, for all three kinds at once.
   */
  describe('view=operation takes the read contract\'s parameters (2.2.10)', () => {
    const LONG = `a long line ${'y'.repeat(40)}`;
    const body = ['# Title', 'intro', '## Alpha', 'TODO one', LONG, '## Beta', 'TODO two', 'TODO three', 'tail'].join('\n') + '\n';
    const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
    const KINDS = [
      { kind: 'brief', file: path.join(briefsDir, 'small.md'), url: '/api/artifacts/brief/small.md' },
      { kind: 'patch', file: path.join(patchesDir, 'small.md'), url: '/api/artifacts/patch/small.md' },
      { kind: 'plan', file: path.join(plansDir, 'small-plan.md'), url: '/api/artifacts/plan/small-plan.md' },
    ] as const;
    const linesOf = async (file: string) => (await fs.readFile(path.join(cwd, file), 'utf-8')).split('\n');
    const lineOf = (lines: string[], text: string) => lines.indexOf(text) + 1;

    beforeEach(async () => {
      await writeArtifact(
        'brief',
        'small.md',
        { type: 'brief', from_release: null, to_release: null, generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
        body,
      );
      await writeArtifact('patch', 'small.md', { type: 'patch', patch_kind: 'drift', brief: 'small.md', applied: false }, body);
      const made = await plans.create({ title: 'Small Plan', content: body, changedBy: 'agent' });
      expect(made.planPath).toBe('small-plan.md');
    });

    it('[entity:get-api-artifacts-kind-path] range is a comma-separated list of windows, each served with its own range', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = await linesOf(file);
        const alpha = lineOf(lines, '## Alpha');
        const beta = lineOf(lines, '## Beta');
        const res = await request(app).get(`${url}?view=operation&range=${alpha}-${alpha + 1},${beta}-${beta + 2}`);
        expect(res.status, kind).toBe(200);
        expect(res.body.data.windows, kind).toEqual([
          { range: { start: alpha, end: alpha + 1 }, content: lines.slice(alpha - 1, alpha + 1).join('\n') },
          { range: { start: beta, end: beta + 2 }, content: lines.slice(beta - 1, beta + 2).join('\n') },
        ]);
        expect(res.body.data.truncated, kind).toBe(false);
      }
    });

    it('[entity:get-api-artifacts-kind-path] a window <start>:<offset>-<end> starts its content at that character of its first line', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = await linesOf(file);
        const long = lineOf(lines, LONG);
        const res = await request(app).get(`${url}?view=operation&range=${long}:4-${long + 1}`);
        expect(res.status, kind).toBe(200);
        expect(res.body.data.windows, kind).toHaveLength(1);
        expect(res.body.data.windows[0].range, kind).toEqual({ start: long, end: long + 1, offset: 4 });
        expect(res.body.data.windows[0].content, kind).toBe([LONG.slice(4), lines[long]].join('\n'));
        // An offset outside the window's first line is the core's refusal.
        const outside = await request(app).get(`${url}?view=operation&range=${long}:999-${long}`);
        expect(outside.status, kind).toBe(400);
        expect(outside.body.error.code, kind).toBe('INVALID_ARGUMENT');
      }
    });

    it('[entity:get-api-artifacts-kind-path] stat=true answers the outline view, without windows', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = await linesOf(file);
        const res = await request(app).get(`${url}?view=operation&stat=true`);
        expect(res.status, kind).toBe(200);
        expect(res.body.data.windows, kind).toBeUndefined();
        type Entry = { heading: string; range: { start: number }; children: Entry[] };
        const flat = (entries: Entry[]): Entry[] => entries.flatMap((e) => [e, ...flat(e.children)]);
        const entries = flat(res.body.data.outline as Entry[]);
        expect(entries.map((e) => e.heading), kind).toEqual(expect.arrayContaining(['Alpha', 'Beta']));
        expect(entries.find((e) => e.heading === 'Alpha')!.range.start, kind).toBe(lineOf(lines, '## Alpha'));
        // stat together with a pattern is the core's refusal: the view is one.
        const both = await request(app).get(`${url}?view=operation&stat=true&query=TODO`);
        expect(both.status, kind).toBe(400);
        expect(both.body.error.code, kind).toBe('INVALID_ARGUMENT');
      }
    });

    it('[entity:get-api-artifacts-kind-path] regex answers the hits view, paged by limit and offset, with a truncationHint in the query spelling under view=operation', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = await linesOf(file);
        const res = await request(app).get(url).query({ view: 'operation', regex: '^TODO', limit: '1', offset: '1' });
        expect(res.status, kind).toBe(200);
        expect(res.body.data.hits, kind).toHaveLength(1);
        expect(res.body.data.hits[0].line, kind).toBe(lineOf(lines, 'TODO two'));
        expect(res.body.data.hits[0].section.range.start, kind).toBe(lineOf(lines, '## Beta'));
        expect(res.body.data.truncated, kind).toBe(true);
        const hint: string = res.body.data.truncationHint;
        expect(hint, kind).toContain('?view=operation&regex=');
        expect(hint, kind).toContain('limit=1');
        expect(hint, kind).toContain('offset=2');
        // The hint's call is served and finishes the list.
        const next = /\?view=operation&\S+/.exec(hint)![0];
        const retry = await request(app).get(`${url}${next}`);
        expect(retry.status, kind).toBe(200);
        expect(retry.body.data.hits.map((h: { line: number }) => h.line), kind).toEqual([lineOf(lines, 'TODO three')]);
        expect(retry.body.data.truncated, kind).toBe(false);
      }
    });

    it('[entity:get-api-artifacts-kind-path] [ac:ac-odczyt-artefaktu-z-hash-niezgodnym-z] hash: the current one is served, a stale one is 409 CONTENT_CHANGED carrying the current hash', async () => {
      for (const { kind, file, url } of KINDS) {
        const current = sha256(await fs.readFile(path.join(cwd, file), 'utf-8'));
        const ok = await request(app).get(`${url}?view=operation&range=1-2&hash=${current}`);
        expect(ok.status, kind).toBe(200);
        expect(ok.body.data.hash, kind).toBe(current);
        const stale = await request(app).get(`${url}?view=operation&range=1-2&hash=${'0'.repeat(64)}`);
        expect(stale.status, kind).toBe(409);
        expect(stale.body.error.code, kind).toBe('CONTENT_CHANGED');
        expect(stale.body.error.message, kind).toContain(current);
        expect(stale.body.data, kind).toBeUndefined();
      }
    });

    it('[entity:get-api-artifacts-kind-path] each of the seven contract parameters without view=operation is 400 INVALID_ARGUMENT naming view=operation', async () => {
      const params = ['range=1-2', 'stat=true', 'query=TODO', 'regex=TODO', 'limit=1', 'offset=1', `hash=${'0'.repeat(64)}`];
      for (const { kind, url } of KINDS) {
        for (const param of params) {
          const res = await request(app).get(`${url}?${param}`);
          expect(res.status, `${kind} ${param}`).toBe(400);
          expect(res.body.error.code, `${kind} ${param}`).toBe('INVALID_ARGUMENT');
          expect(res.body.error.message, `${kind} ${param}`).toContain('view=operation');
          expect(res.body.error.message, `${kind} ${param}`).toContain(`?${param.split('=')[0]}`);
        }
        const unknown = await request(app).get(`${url}?view=lines&range=1-2`);
        expect(unknown.status, kind).toBe(400);
        expect(unknown.body.error.code, kind).toBe('INVALID_ARGUMENT');
        expect(unknown.body.error.message, kind).toContain('view=operation');
      }
    });

    it('[entity:get-api-artifacts-kind-path] a window past the end of the file and an unreadable range/limit/offset are 400 INVALID_ARGUMENT', async () => {
      for (const { kind, file, url } of KINDS) {
        const lines = await linesOf(file);
        for (const bad of [
          `range=${lines.length + 5}-${lines.length + 9}`,
          'range=1-2,x',
          'range=1-2,',
          'range=1:-2',
          'limit=abc',
          'offset=-1',
          'stat=yes',
        ]) {
          const res = await request(app).get(`${url}?view=operation&${bad}`);
          expect(res.status, `${kind} ${bad}`).toBe(400);
          expect(res.body.error.code, `${kind} ${bad}`).toBe('INVALID_ARGUMENT');
        }
      }
    });

    it('[entity:get-api-artifacts-kind-path] the default projection is unchanged: the whole file as ArtifactResponse, no budget, window or truncated', async () => {
      for (const { kind, file, url } of KINDS) {
        const bytes = await fs.readFile(path.join(cwd, file), 'utf-8');
        const res = await request(app).get(url);
        expect(res.status, kind).toBe(200);
        expect(Object.keys(res.body.data).sort(), kind).toEqual(['body', 'content', 'frontmatter', 'hash', 'path']);
        expect(res.body.data.content, kind).toBe(bytes);
        expect(res.body.data.hash, kind).toBe(sha256(bytes));
      }
    });
  });

  /**
   * 2.1.102 (M36 `m10appl1`) — the version axis of every kind of the family is
   * content-only, and a header-only write replaces the bytes of the frontmatter
   * block alone (`k2c1ehy4`): the body, its final newline, its line breaks and a
   * BOM, stays as it was.
   */
  describe('a header-only change adds no version and leaves the body bytes (2.1.102)', () => {
    const BRIEF_FILE = 'v1-to-v2.md';
    const PATCH_FILE = 'v1-to-v2-drift.md';
    let planPath: string;
    const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
    const rootOf = (kind: 'brief' | 'patch' | 'plan') =>
      systemRootId(kind === 'brief' ? 'briefs' : kind === 'patch' ? 'patches' : 'plans');
    const dirOf = (kind: 'brief' | 'patch' | 'plan') =>
      kind === 'brief' ? briefsDir : kind === 'patch' ? patchesDir : plansDir;
    const serializerOf = (kind: 'brief' | 'patch' | 'plan') =>
      kind === 'brief' ? briefsSerializer : kind === 'patch' ? patchesSerializer : undefined;
    const KINDS = [
      { kind: 'brief', file: () => BRIEF_FILE, flag: { implemented: true } },
      { kind: 'patch', file: () => PATCH_FILE, flag: { applied: true } },
      { kind: 'plan', file: () => planPath, flag: { applied: true } },
    ] as const;
    const bytesOf = (kind: 'brief' | 'patch' | 'plan', file: string) =>
      fs.readFile(path.join(cwd, dirOf(kind), file), 'utf-8');
    /**
     * A header-only flag write. 2.2.47: patch `applied` is the predecessor of
     * `state` and no longer mutable through the route (the route's accepted
     * patch `state` write is the write path's, K7/K8), so the patch flag goes
     * through the service's own header write — the same per-path write the
     * route used for it; brief and plan go through the route.
     */
    const writeFlag = async (
      kind: 'brief' | 'patch' | 'plan',
      file: string,
      flag: Record<string, boolean>,
    ): Promise<{ status: number; frontmatter: Record<string, unknown> }> => {
      if (kind === 'patch') {
        await patches.setPatchState({ path: file, state: flag.applied ? 'applied' : 'pending', changedBy: 'user' });
        const p = await patches.getPatch(file, { full: true });
        return { status: 200, frontmatter: p.frontmatter as Record<string, unknown> };
      }
      const res = await request(app).patch(`/api/artifacts/${kind}/${file}/frontmatter`).send({ frontmatter: flag });
      return { status: res.status, frontmatter: res.body.data?.frontmatter };
    };
    const versionsOf = async (kind: 'brief' | 'patch' | 'plan', file: string) =>
      (await request(app).get(`/api/artifacts/${kind}/${file}/versions`)).body.data as Array<{ version: number; op: string }>;

    /**
     * Rewrites the artifact's bytes on disk with `transform` — what an editor
     * outside the app leaves (no final newline, CRLF, a BOM) — and lets the
     * version write capture it, as the watcher would.
     */
    async function rewrite(kind: 'brief' | 'patch' | 'plan', file: string, transform: (bytes: string) => string): Promise<string> {
      const next = transform(await bytesOf(kind, file));
      await fs.writeFile(path.join(cwd, dirOf(kind), file), next, 'utf-8');
      await frontmatterIndexer.indexPage(rootOf(kind), file);
      await pageVersions.recordVersion(file, 'update', 'filesystem', undefined, serializerOf(kind) ?? plansSerializerOf(), rootOf(kind));
      return next;
    }
    // The plans serializer is private to the service; a FileSerializer over the same root reads the same bytes.
    const plansSerializerOf = () =>
      new FileSerializer(new MarkdownFileStore({ cwd, dir: plansDir, rootId: systemRootId('plans'), kind: 'plans' }));

    beforeEach(async () => {
      await writeArtifact(
        'brief',
        BRIEF_FILE,
        { type: 'brief', from_release: 'v1', to_release: 'v2', generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
        '# Brief: v1 -> v2\n\nThe body.\n',
      );
      await writeArtifact(
        'patch',
        PATCH_FILE,
        { type: 'patch', brief: BRIEF_FILE, patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z', created_by: 'implementer', applied: false },
        '# Patch — drift\n\nThe body.\n',
      );
      planPath = (await plans.create({ title: 'Axis Plan', content: '## Step\n\nThe body.\n', changedBy: 'agent' })).planPath;
    });

    it('[ac:ac-zapis-samego-frontmatteru-artefaktu-z] a frontmatter-only write leaves the bytes of the body as they were — for brief, patch and plan, with and without a BOM', async () => {
      for (const c of KINDS) {
        for (const bom of [false, true]) {
          const file = c.file();
          // Odd but legal body bytes: trailing blanks, a blank-line run, a trailing space.
          const seeded = await rewrite(c.kind, file, (b) => {
            const odd = b.replace('The body.', 'The body.  \n\n\n  indented line ');
            return bom && !odd.startsWith('﻿') ? `﻿${odd}` : odd;
          });
          const res = await writeFlag(c.kind, file, c.flag);
          expect(res.status, `${c.kind} bom=${bom}`).toBe(200);
          const after = await bytesOf(c.kind, file);
          // The header took the flag …
          expect(matter(after).data, `${c.kind} bom=${bom}`).toMatchObject(c.flag);
          // … and every byte after the frontmatter block is the one that was there.
          expect(fileBodyOf(after), `${c.kind} bom=${bom}`).toBe(fileBodyOf(seeded));
          expect(after.endsWith(fileBodyOf(seeded)), `${c.kind} bom=${bom}`).toBe(true);
          expect(after.startsWith('﻿'), `${c.kind} bom=${bom}`).toBe(bom);
          // Undo the flag for the next round.
          const off = Object.fromEntries(Object.keys(c.flag).map((k) => [k, false]));
          await writeFlag(c.kind, file, off);
        }
      }
    });

    it('[ac:ac-zapis-samego-frontmatteru-artefaktu-k] a frontmatter-only write on an artifact whose body does not end in a newline does not append one', async () => {
      for (const c of KINDS) {
        const file = c.file();
        const seeded = await rewrite(c.kind, file, (b) => b.replace(/\n+$/, ''));
        expect(seeded.endsWith('The body.'), c.kind).toBe(true);
        const res = await writeFlag(c.kind, file, c.flag);
        expect(res.status, c.kind).toBe(200);
        const after = await bytesOf(c.kind, file);
        expect(matter(after).data, c.kind).toMatchObject(c.flag);
        // Still no final newline: the last byte is the body's last byte.
        expect(after.endsWith('The body.'), c.kind).toBe(true);
        expect(after.endsWith('\n'), c.kind).toBe(false);
        expect(fileBodyOf(after), c.kind).toBe(fileBodyOf(seeded));
      }
    });

    it('[ac:ac-zapis-samego-frontmatteru-artefaktu-z-2] a frontmatter-only write on an artifact with CRLF line breaks leaves the body\'s line breaks as they were', async () => {
      for (const c of KINDS) {
        const file = c.file();
        const seeded = await rewrite(c.kind, file, (b) => b.replace(/\r?\n/g, '\r\n'));
        const bodyBefore = fileBodyOf(seeded);
        expect(bodyBefore, c.kind).toContain('\r\n');
        const res = await writeFlag(c.kind, file, c.flag);
        expect(res.status, c.kind).toBe(200);
        const after = await bytesOf(c.kind, file);
        expect(matter(after).data, c.kind).toMatchObject(c.flag);
        const bodyAfter = fileBodyOf(after);
        // Byte for byte the same body: every break is still CRLF, none became a bare LF.
        expect(bodyAfter, c.kind).toBe(bodyBefore);
        expect(bodyAfter.split('\r\n').length, c.kind).toBe(bodyBefore.split('\r\n').length);
        expect(/(^|[^\r])\n/.test(bodyAfter), c.kind).toBe(false);
      }
    });

    it('[ac:ac-przestawienie-applied-nie-doklada-wpi] flipping `applied` on a patch adds no entry to its version history — set and unset alike', async () => {
      const before = await versionsOf('patch', PATCH_FILE);
      expect(before.length).toBeGreaterThan(0);
      for (const applied of [true, false, true]) {
        const res = await writeFlag('patch', PATCH_FILE, { applied });
        expect(res.status).toBe(200);
        expect(res.frontmatter.applied).toBe(applied);
        expect(await versionsOf('patch', PATCH_FILE)).toEqual(before);
      }
      // The flag is in the file, and the last version is still the one before the flips.
      expect(matter(await bytesOf('patch', PATCH_FILE)).data.applied).toBe(true);
      expect(pageVersions.getLatestForPath(PATCH_FILE, undefined, systemRootId('patches'))?.version).toBe(before[0]!.version);
    });

    it('[ac:ac-przestawienie-implemented-nie-doklada] flipping `implemented` on a brief adds no entry to its version history — set and unset alike', async () => {
      const url = `/api/artifacts/brief/${BRIEF_FILE}`;
      const before = await versionsOf('brief', BRIEF_FILE);
      expect(before.length).toBeGreaterThan(0);
      for (const implemented of [true, false, true]) {
        const res = await request(app).patch(`${url}/frontmatter`).send({ frontmatter: { implemented } });
        expect(res.status).toBe(200);
        expect(res.body.data.frontmatter.implemented).toBe(implemented);
        expect(await versionsOf('brief', BRIEF_FILE)).toEqual(before);
      }
      expect(matter(await bytesOf('brief', BRIEF_FILE)).data.implemented).toBe(true);
      expect(pageVersions.getLatestForPath(BRIEF_FILE, undefined, systemRootId('briefs'))?.version).toBe(before[0]!.version);
    });

    it('[ac:ac-zapis-tresci-artefaktu-z-edytora-ktor] an editor content save that changes only the frontmatter adds no entry to the version history — for brief, patch and plan', async () => {
      for (const c of KINDS) {
        const file = c.file();
        const url = `/api/artifacts/${c.kind}/${file}`;
        const detail = await request(app).get(url);
        const before = await versionsOf(c.kind, file);
        // What the editor sends: the whole file, the header edited (a key the guard lets through), the body untouched.
        const edited = detail.body.data.content.replace(/^---\n/, '---\nnote: header only\n');
        expect(fileBodyOf(edited), c.kind).toBe(fileBodyOf(detail.body.data.content));
        const res = await request(app).put(`${url}/content`).send({ content: edited, expectedHash: detail.body.data.hash });
        expect(res.status, c.kind).toBe(200);
        // The save landed …
        const after = await bytesOf(c.kind, file);
        expect(after, c.kind).toBe(edited);
        expect(res.body.data.hash, c.kind).toBe(sha256(after));
        expect(matter(after).data.note, c.kind).toBe('header only');
        // … and the history did not grow.
        expect(await versionsOf(c.kind, file), c.kind).toEqual(before);
      }
    });

    it('[entity:put-api-artifacts-kind-path-content] [ac:ac-artefakty-sa-wersjonowane-we-wspolnym] PUT /api/artifacts/:kind/:path/content — a hash match answers 200 `{ path, frontmatter, hash }`, a mismatch 409 with `{ currentHash, currentContent }`; a body change captures one version keyed (rootId, path), a save whose body equals the last version captures none', async () => {
      for (const c of KINDS) {
        const file = c.file();
        const url = `/api/artifacts/${c.kind}/${file}`;
        const detail = await request(app).get(url);
        const before = await versionsOf(c.kind, file);

        const stale = await request(app).put(`${url}/content`).send({ content: detail.body.data.content, expectedHash: 'stale' });
        expect(stale.status, c.kind).toBe(409);
        expect(stale.body.currentHash, c.kind).toBe(detail.body.data.hash);
        expect(stale.body.currentContent, c.kind).toBe(detail.body.data.content);

        const bodyEdit = detail.body.data.content.replace('The body.', 'The body, edited.');
        const ok = await request(app).put(`${url}/content`).send({ content: bodyEdit, expectedHash: detail.body.data.hash });
        expect(ok.status, c.kind).toBe(200);
        expect(Object.keys(ok.body.data).sort(), c.kind).toEqual(['frontmatter', 'hash', 'path']);
        expect(ok.body.data.path, c.kind).toBe(file);
        expect(ok.body.data.hash, c.kind).toBe(sha256(bodyEdit));
        const afterBody = await versionsOf(c.kind, file);
        expect(afterBody.length, c.kind).toBe(before.length + 1);
        expect(afterBody[0], c.kind).toMatchObject({ version: before[0]!.version + 1, op: 'update' });
        const row = pageVersions.getVersion(file, afterBody[0]!.version, rootOf(c.kind));
        expect(row?.data.content, c.kind).toBe(bodyEdit);

        // The same bytes again: the body equals the last version's — no entry.
        const again = await request(app).put(`${url}/content`).send({ content: bodyEdit, expectedHash: ok.body.data.hash });
        expect(again.status, c.kind).toBe(200);
        expect(await versionsOf(c.kind, file), c.kind).toEqual(afterBody);
      }
    });

    it('[ac:ac-artefakt-odtworzony-z-historii-wersji] an artifact restored from its version history carries the frontmatter of the last version of its body, not the flag set afterwards', async () => {
      const url = `/api/artifacts/brief/${BRIEF_FILE}`;
      // A body edit under `implemented: false` → a version carrying that header.
      const first = await request(app).get(url);
      const edited = first.body.data.content.replace('The body.', 'The body, v2.');
      const saved = await request(app).put(`${url}/content`).send({ content: edited, expectedHash: first.body.data.hash });
      expect(saved.status).toBe(200);
      const [lastBodyVersion] = await versionsOf('brief', BRIEF_FILE);
      // The flag flipped afterwards: no new version, the file says `implemented: true`.
      await request(app).patch(`${url}/frontmatter`).send({ frontmatter: { implemented: true } });
      expect((await versionsOf('brief', BRIEF_FILE))[0]).toEqual(lastBodyVersion);
      expect(matter(await bytesOf('brief', BRIEF_FILE)).data.implemented).toBe(true);

      // The history's entry for that body holds the header of its own write.
      const fromHistory = await request(app).get(`${url}/versions/${lastBodyVersion!.version}`);
      expect(fromHistory.status).toBe(200);
      expect(fromHistory.body.data.data.frontmatter.implemented).toBe(false);
      expect(fileBodyOf(fromHistory.body.data.data.content)).toBe(fileBodyOf(edited));

      // Restored — its bytes written back through the editor's save.
      const current = await request(app).get(url);
      const restored = await request(app)
        .put(`${url}/content`)
        .send({ content: fromHistory.body.data.data.content, expectedHash: current.body.data.hash });
      expect(restored.status).toBe(200);
      const onDisk = matter(await bytesOf('brief', BRIEF_FILE));
      // The frontmatter is the one of the last version of the body …
      expect(onDisk.data).toEqual(fromHistory.body.data.data.frontmatter);
      expect(onDisk.data.implemented).toBe(false);
      // … and the restore, a header-only change against the last version, adds no entry.
      expect((await versionsOf('brief', BRIEF_FILE))[0]).toEqual(lastBodyVersion);
    });
  });
});
