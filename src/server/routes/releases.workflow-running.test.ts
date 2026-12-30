import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from '../services/release.js';
import { FileVersionService } from '../services/file-version.js';
import { ReleaseFileStore } from '../services/release-store.js';
import { releasesRouter } from './releases.js';
import { errorHandler } from './errors.js';
import { resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import { gitToplevelSync } from '../workspace/project-repo.js';
import type { CreateReleaseRequest } from '../../shared/entities.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from '../services/file-serializer.js';
import type { VersionService } from '../services/versions.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from '../services/tags.js';
import type { PagesService } from '../services/pages.js';
import type { GitService } from '../services/git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';

/**
 * 2.1.139 (M17 `1gm93tt7`, dto `release-create-request`, endpoint
 * `post-api-releases`) — `POST /api/releases` and the human consent to absorb
 * the work of a `running` workflow run. Without `acknowledgedRunId` a running
 * run refuses `409 RELEASE_WORKFLOW_RUNNING`; with the id of exactly that run
 * the release is created; with the id of another run it still refuses; with no
 * run the consent is ignored. The run is started from a SIBLING project of the
 * same repository: the lock is the repository's, resolved by its toplevel.
 */

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const serializer = { version: 'v1' } as unknown as FileSerializer;
const RUN_ID = '2-1-138-to-2-1-139';
const OTHER_RUN_ID = '2-1-137-to-2-1-138';

describe('POST /api/releases with a running workflow run (M17 1gm93tt7)', () => {
  let repo: string;
  let projectDir: string;
  let siblingDir: string;
  let db: Database.Database;
  let releases: ReleaseService;
  let app: express.Express;
  const commits: string[] = [];

  const releaseCount = (): number => (db.prepare('SELECT COUNT(*) AS n FROM spec_release').get() as { n: number }).n;
  const unreleased = (): number =>
    (db.prepare('SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL').get() as { n: number }).n;

  const gitService = {
    commitOnRelease: async () => {
      commits.push('release');
      return { status: 'committed', branch: 'main' };
    },
    pushOnRelease: async () => null,
  } as unknown as GitService;

  /** The run's loop holds the lock of the repository, started from the sibling project. */
  const runFromSibling = (runId: string): void => {
    const root = gitToplevelSync(siblingDir);
    expect(root).not.toBeNull();
    expect(tryTakeLoopLock(root!, runId)).toBe(true);
  };

  const post = (body: Record<string, unknown>) => request(app).post('/api/releases').send(body);

  beforeEach(() => {
    resetLoopLocksForTests();
    commits.length = 0;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-ack-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    // Two projects in one repository: the release is made in `spec`, the run
    // was started from `code`.
    projectDir = path.join(repo, 'spec');
    siblingDir = path.join(repo, 'code');
    fs.mkdirSync(projectDir);
    fs.mkdirSync(siblingDir);
    db = new Database(':memory:');
    runMigrations(db);
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by) VALUES ('endpoint', 'a', 1, '{}', 'user')`,
    ).run();
    releases = new ReleaseService(
      db,
      fakeHost,
      {} as unknown as VersionService,
      new FileVersionService(db, serializer),
      serializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      projectDir,
      ['pages'],
    );
    releases.setReleaseStore(
      new ReleaseFileStore(projectDir, '.claude4spec/releases', { suppress: () => {} } as unknown as SelfWriteSuppressor),
    );
    releases.setGitService(gitService);
    app = express()
      .use(express.json())
      .use('/api/releases', releasesRouter(releases, undefined, gitService))
      .use(errorHandler);
  });

  afterEach(() => {
    resetLoopLocksForTests();
    db.close();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('[ac:ac-post-api-releases-bez-acknowledgedrun] without acknowledgedRunId while a run of a sibling project is running → 409 RELEASE_WORKFLOW_RUNNING naming the run, hint to the release dialog; no release, no assignment, no commit', async () => {
    runFromSibling(RUN_ID);

    const res = await post({ name: 'v1', description: 'first' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RELEASE_WORKFLOW_RUNNING');
    expect(res.body.error.message).toContain(RUN_ID);
    expect(res.body.error.hint).toMatch(/release dialog/);
    expect(releaseCount()).toBe(0);
    expect(unreleased()).toBe(1);
    expect(commits).toEqual([]);
    expect(fs.existsSync(path.join(projectDir, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
  });

  it('[ac:ac-post-api-releases-z-acknowledgedrunid] with acknowledgedRunId of the running run → 201, the release absorbs the unreleased work and is committed', async () => {
    runFromSibling(RUN_ID);
    const body: CreateReleaseRequest = { name: 'v1', description: 'first', acknowledgedRunId: RUN_ID };

    const res = await post({ ...body });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'v1' });
    expect(releaseCount()).toBe(1);
    expect(unreleased()).toBe(0);
    expect(commits).toEqual(['release']);
  });

  it('[ac:ac-post-api-releases-z-acknowledgedrunid-2] with acknowledgedRunId of another run than the running one → 409 RELEASE_WORKFLOW_RUNNING naming the running run; nothing changes', async () => {
    runFromSibling(RUN_ID);

    const res = await post({ name: 'v1', description: 'first', acknowledgedRunId: OTHER_RUN_ID });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RELEASE_WORKFLOW_RUNNING');
    expect(res.body.error.message).toContain(RUN_ID);
    expect(releaseCount()).toBe(0);
    expect(unreleased()).toBe(1);
    expect(commits).toEqual([]);
  });

  it('[ac:ac-post-api-releases-z-acknowledgedrunid-3] with acknowledgedRunId while no run is running → 201, the consent is ignored', async () => {
    const res = await post({ name: 'v1', description: 'first', acknowledgedRunId: RUN_ID });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'v1' });
    expect(releaseCount()).toBe(1);
    expect(unreleased()).toBe(0);
    expect(commits).toEqual(['release']);
  });

  it('[entity:release-create-request] a non-string acknowledgedRunId → 400 VALIDATION before anything else', async () => {
    runFromSibling(RUN_ID);

    for (const value of [42, null, true, { id: RUN_ID }, [RUN_ID]]) {
      const res = await post({ name: 'v1', description: 'first', acknowledgedRunId: value });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    expect(releaseCount()).toBe(0);
    expect(commits).toEqual([]);
  });
});

/**
 * M17 (endpoint `post-api-releases`): a release is created only on request — by
 * a human through the interface or REST, or through the MCP tool — never by an
 * automatic trigger. 2.2.47 (M17 `xy3wxevh`): `createRelease(` is a step of
 * the one release sequence `releaseCreateOperation(`, whose only production
 * callers are the REST route and the MCP `release_create` tool.
 */
describe('createRelease has no automatic triggers', () => {
  const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  const productionSources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return productionSources(full);
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
      return [full];
    });

  /** Comments name `createRelease()` in prose; only code counts as a caller. */
  const withoutComments = (source: string): string =>
    source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('[ac:ac-brak-auto-triggerow-dla-createrelease-d] no auto-triggers for createRelease — a release is only manual, through MCP/REST/UI; a grep of the code finds no other callers', () => {
    const callersOf = (pattern: RegExp): string[] =>
      productionSources(serverDir)
        .filter((file) => pattern.test(withoutComments(fs.readFileSync(file, 'utf8'))))
        .map((file) => path.relative(serverDir, file).split(path.sep).join('/'))
        .sort();

    // `createRelease()` is called only by the release sequence of the service…
    expect(callersOf(/\.createRelease\(/)).toEqual(['services/release.ts']);
    // …and the sequence only by the channels.
    expect(callersOf(/\.releaseCreateOperation\(/)).toEqual(['mcp/release-tools/index.ts', 'routes/releases.ts']);
  });
});
