// @vitest-environment happy-dom
/**
 * 2.1.102 (ui-views `brief-page`, `patch-page`; M36 `m10appl1`) — the version
 * history panel of the brief page and of the patch page shows content changes
 * only: a save that changes the body adds an entry, while flipping the header flag
 * (`implemented` on a brief, `applied` on a patch) adds none. The flag goes
 * through the same client call the Settings popover makes. The entry of the last
 * content change keeps the flag as it was at that write, which is what a restore
 * from history brings back.
 *
 * The real `FileVersionHistory` (the panel both pages mount under "History"),
 * `useArtifactVersions`, `briefsApi` and `patchesApi` run against the real
 * `artifactsRouter` over real services on a temp directory. `fetch` is bridged to
 * the router through supertest, so nothing on the server side is faked.
 */
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { runMigrations } from '../../server/db/migrate.js';
import { MarkdownFileStore } from '../../server/services/pages.js';
import { FileWatchRuntime } from '../../server/fs/watcher.js';
import { artifactSource, boundWriter } from '../../server/fs/sources.js';
import { FileSerializer } from '../../server/services/file-serializer.js';
import { FileVersionService } from '../../server/services/file-version.js';
import { PagesFrontmatterIndexer } from '../../server/services/pages-frontmatter-indexer.js';
import { ChatService } from '../../server/services/chat.js';
import { BriefService } from '../../server/services/brief.js';
import { PatchService } from '../../server/services/patch.js';
import { PlanService } from '../../server/services/plan.js';
import { artifactsRouter } from '../../server/routes/artifacts.js';
import { errorHandler } from '../../server/routes/errors.js';
import { systemRootId } from '../../shared/root-kinds.js';
import type { ReleaseService } from '../../server/services/release.js';
import type { WsEmitter } from '../../server/ws/project-emitter.js';
import { FileVersionHistory } from './FileVersionHistory.js';
import { artifactVersionsKey } from '../hooks/useArtifactVersions.js';
import { briefsApi } from '../lib/briefs-api.js';
import { patchesApi } from '../lib/patches-api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BRIEF = 'v1-to-v2.md';
const PATCH = 'v1-to-v2-drift.md';
const fakeWs = { broadcast: () => {} } as unknown as WsEmitter;
const fakeReleaseService = { releaseRankByName: () => new Map() } as unknown as ReleaseService;

let cwd: string;
let db: Database.Database;
let app: express.Express;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let patches: PatchService;

/** A file seeded on disk with its first history row, as the disk watcher records it. */
async function seed(
  dir: string,
  rel: string,
  frontmatter: Record<string, unknown>,
  body: string,
  serializer: FileSerializer,
  rootId: string,
  versions: FileVersionService,
  indexer: PagesFrontmatterIndexer,
) {
  await fs.writeFile(path.join(cwd, dir, rel), matter.stringify(body, frontmatter), 'utf-8');
  await indexer.indexPage(rootId, rel);
  await versions.recordVersion(rel, 'create', 'filesystem', undefined, serializer, rootId);
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-artifact-history-'));
  db = new Database(':memory:');
  runMigrations(db);
  const briefsPages = new MarkdownFileStore({ cwd, dir: 'briefs', rootId: systemRootId('briefs'), kind: 'briefs' });
  const patchesPages = new MarkdownFileStore({ cwd, dir: 'patches', rootId: systemRootId('patches'), kind: 'patches' });
  const plansPages = new MarkdownFileStore({ cwd, dir: 'plans', rootId: systemRootId('plans'), kind: 'plans' });
  for (const s of [briefsPages, patchesPages, plansPages]) await s.ensureRoot();
  const runtime = new FileWatchRuntime({ fsEvents: false });
  const scoped = runtime.scoped('context:test');
  for (const [kind, s] of [['brief', briefsPages], ['patch', patchesPages], ['plan', plansPages]] as const) {
    runtime.mountSource({ source: artifactSource(kind), dir: s.root, scope: 'context:test' });
  }
  const briefsSerializer = new FileSerializer(briefsPages);
  const patchesSerializer = new FileSerializer(patchesPages);
  const plansSerializer = new FileSerializer(plansPages);
  const pageVersions = new FileVersionService(db, briefsSerializer);
  const frontmatterIndexer = new PagesFrontmatterIndexer(
    new Map([
      [systemRootId('briefs'), briefsPages],
      [systemRootId('patches'), patchesPages],
      [systemRootId('plans'), plansPages],
    ]),
    fakeWs,
    new Map([
      [systemRootId('briefs'), 'briefs:changed'],
      [systemRootId('patches'), 'patches:changed'],
      [systemRootId('plans'), 'plans:changed'],
    ] as const),
  );
  const chatService = new ChatService(db);
  const brief = new BriefService({
    briefsPages,
    briefsWatcher: boundWriter(scoped, artifactSource('brief')),
    briefsSerializer,
    pageVersions,
    chatService,
    releaseService: fakeReleaseService,
    frontmatterIndexer,
    ws: fakeWs,
  });
  const patch = new PatchService({
    patchesPages,
    patchesWatcher: boundWriter(scoped, artifactSource('patch')),
    patchesSerializer,
    pageVersions,
    chatService,
    frontmatterIndexer,
  });
  patches = patch;
  const plan = new PlanService({
    plansPages,
    plansWatcher: boundWriter(scoped, artifactSource('plan')),
    plansSerializer,
    pageVersions,
    chatService,
    frontmatterIndexer,
    ws: fakeWs,
  });
  app = express()
    .use(express.json({ limit: '2mb' }))
    .use('/api/artifacts', artifactsRouter({ brief, patch, plan, pageVersions, chat: chatService }))
    .use(errorHandler);

  await seed(
    'briefs',
    BRIEF,
    { type: 'brief', from_release: 'v1', to_release: 'v2', generated_at: '2026-01-01T00:00:00.000Z', implemented: false },
    '# Brief: v1 -> v2\n\nThe body.\n',
    briefsSerializer,
    systemRootId('briefs'),
    pageVersions,
    frontmatterIndexer,
  );
  await seed(
    'patches',
    PATCH,
    { type: 'patch', brief: BRIEF, patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z', created_by: 'implementer', applied: false },
    '# Patch — drift\n\nThe body.\n',
    patchesSerializer,
    systemRootId('patches'),
    pageVersions,
    frontmatterIndexer,
  );

  // The browser's fetch, answered by the real router.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toLowerCase() as 'get' | 'put' | 'patch' | 'post';
      let req = request(app)[method](url);
      if (typeof init?.body === 'string') req = req.set('content-type', 'application/json').send(init.body);
      const res = await req;
      return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'content-type': 'application/json' } });
    }),
  );
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  qc.clear();
  vi.unstubAllGlobals();
  db.close();
  await fs.rm(cwd, { recursive: true, force: true });
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

async function renderHistory(kind: 'brief' | 'patch', file: string) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(FileVersionHistory, { kind, path: file })));
  });
  await settle();
}

/** After a write the page refetches the panel's query; the rows are what the server now lists. */
async function refetch(kind: 'brief' | 'patch', file: string) {
  await act(async () => {
    await qc.invalidateQueries({ queryKey: artifactVersionsKey(kind, file) });
  });
  await settle();
}

/** The panel's entries, newest first: `v{N} <op> <changedBy>`. */
const entries = () =>
  Array.from(host.querySelectorAll('li')).map((li) =>
    Array.from(li.querySelectorAll('span'))
      .slice(0, 3)
      .map((s) => s.textContent?.trim())
      .join(' '),
  );

describe('the version history panel of the brief and patch pages (2.1.102)', () => {
  it('[entity:brief-page] History shows only content changes: a body save adds an entry, the Settings popover\'s `implemented` flip adds none, and the last content entry keeps the flag of its own write', async () => {
    await renderHistory('brief', BRIEF);
    expect(entries()).toEqual(['v1 create filesystem']);

    // The editor's save, changing the body.
    const detail = await briefsApi.get(BRIEF);
    const edited = detail.content.replace('The body.', 'The body, edited.');
    await briefsApi.updateContent(BRIEF, { content: edited, expectedHash: detail.hash });
    await refetch('brief', BRIEF);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);

    // The Settings popover's toggle: the header only, no entry.
    await briefsApi.updateFrontmatter(BRIEF, { implemented: true });
    await refetch('brief', BRIEF);
    expect((await briefsApi.get(BRIEF)).frontmatter.implemented).toBe(true);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);
    // And back again: still no entry.
    await briefsApi.updateFrontmatter(BRIEF, { implemented: false });
    await briefsApi.updateFrontmatter(BRIEF, { implemented: true });
    await refetch('brief', BRIEF);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);

    // The entry of the last content change holds the flag as it was then (what a restore brings back).
    const v2 = await request(app).get(`/api/artifacts/brief/${BRIEF}/versions/2`);
    expect(v2.status).toBe(200);
    expect(v2.body.data.data.frontmatter.implemented).toBe(false);
  });

  it('[entity:patch-page] History shows only content changes: a body save adds an entry, the Settings popover\'s `applied` flip adds none, and the last content entry keeps the flag of its own write', async () => {
    await renderHistory('patch', PATCH);
    expect(entries()).toEqual(['v1 create filesystem']);

    const detail = await patchesApi.get(PATCH);
    const edited = detail.content.replace('The body.', 'The body, edited.');
    await patchesApi.updateContent(PATCH, { content: edited, expectedHash: detail.hash });
    await refetch('patch', PATCH);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);

    // `applied` is the predecessor of `state` in the patch kind contract (M36
    // `7kzxldee`): the generic frontmatter route refuses it with 400
    // IMMUTABLE_FIELD and writes nothing. The state flip is driven through the
    // service's state operation (`setPatchState`, 2.2.47), the same
    // header-only write under the same per-path lock.
    await expect(patchesApi.updateFrontmatter(PATCH, { applied: true })).rejects.toMatchObject({ code: 'IMMUTABLE_FIELD' });
    const refused = await request(app)
      .patch(`/api/artifacts/patch/${PATCH}/frontmatter`)
      .send({ frontmatter: { applied: true } });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('IMMUTABLE_FIELD');
    expect((await patchesApi.get(PATCH)).frontmatter.applied).toBe(false);

    // The header-only flag flip: no entry, either way.
    await patches.setPatchState({ path: PATCH, state: 'applied', changedBy: 'user' });
    await refetch('patch', PATCH);
    expect((await patchesApi.get(PATCH)).frontmatter.applied).toBe(true);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);
    await patches.setPatchState({ path: PATCH, state: 'pending', changedBy: 'user' });
    await refetch('patch', PATCH);
    expect((await patchesApi.get(PATCH)).frontmatter.applied).toBe(false);
    expect(entries()).toEqual(['v2 update user', 'v1 create filesystem']);

    await patches.setPatchState({ path: PATCH, state: 'applied', changedBy: 'user' });
    const v2 = await request(app).get(`/api/artifacts/patch/${PATCH}/versions/2`);
    expect(v2.status).toBe(200);
    expect(v2.body.data.data.frontmatter.applied).toBe(false);
  });
});
