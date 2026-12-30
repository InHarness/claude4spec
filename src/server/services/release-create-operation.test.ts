import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { FileVersionService } from './file-version.js';
import { ReleaseFileStore } from './release-store.js';
import { releaseMutexFor } from './release-mutex.js';
import { resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { GitService } from './git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { GitCommitResult } from '../../shared/git.js';

/**
 * 2.2.47 (M17 `xy3wxevh`, code-snippet `release-service-contract`) —
 * `releaseService.releaseCreateOperation`, the one release sequence of every
 * channel: refusal while a run holds the loop lock (before the mutex), the
 * release mutex (before validation), `createRelease()`, the broadcast, the
 * commit (also after a failed metadata file write), the mutex released, the
 * push outside it, the answer with `countBreakdown`, `gitSync` and `gitPush`.
 */

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const serializer = { version: 'v1' } as unknown as FileSerializer;
const RUN_ID = '2-2-46-to-2-2-47';

describe('releaseCreateOperation — one release sequence for every channel (M17 xy3wxevh)', () => {
  let repo: string;
  let projectDir: string;
  let db: Database.Database;
  let releases: ReleaseService;
  let store: ReleaseFileStore;
  const events: string[] = [];

  const releaseCount = (): number => (db.prepare('SELECT COUNT(*) AS n FROM spec_release').get() as { n: number }).n;
  const unreleased = (): number =>
    (db.prepare('SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL').get() as { n: number }).n;
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  /**
   * The push checks the release mutex is free by taking it: under the mutex
   * the sequence would wait on itself and the test would time out.
   */
  const gitService = {
    commitOnRelease: async (release: { name: string }) => {
      events.push(`commit:${release.name}`);
      return { status: 'committed', branch: 'main', sha: 'abc' } satisfies GitCommitResult;
    },
    pushOnRelease: async (commit: GitCommitResult | null) => {
      await releases.withReleaseMutex(async () => {
        events.push('mutex-free');
      });
      events.push(`push:${commit?.status ?? 'null'}`);
      return commit?.status === 'committed' ? { status: 'pushed', branch: commit.branch } : null;
    },
  } as unknown as GitService;

  const broadcast = (release: { name: string }) => events.push(`broadcast:${release.name}`);

  beforeEach(() => {
    resetLoopLocksForTests();
    events.length = 0;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-create-op-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    projectDir = path.join(repo, 'spec');
    fs.mkdirSync(projectDir);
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
    store = new ReleaseFileStore(projectDir, '.claude4spec/releases', { suppress: () => {} } as unknown as SelfWriteSuppressor);
    releases.setReleaseStore(store);
    releases.setGitService(gitService);
  });

  afterEach(() => {
    resetLoopLocksForTests();
    db.close();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('[entity:release-service-contract] [section:xy3wxevh] [ac:ac-utworzenie-wydania-z-commitem-committ] the sequence runs createRelease, the broadcast, the commit, then the push outside the release mutex, and answers countBreakdown, gitSync and gitPush pushed', async () => {
    const res = await releases.releaseCreateOperation({ name: 'v1', description: 'first' }, 'agent', { broadcast });

    expect(events).toEqual(['broadcast:v1', 'commit:v1', 'mutex-free', 'push:committed']);
    expect(res).toMatchObject({
      name: 'v1',
      description: 'first',
      createdBy: 'agent',
      countBreakdown: { entities: { endpoint: 1 }, pages: 0, total: 1 },
      gitSync: { status: 'committed', branch: 'main', sha: 'abc' },
      gitPush: { status: 'pushed', branch: 'main' },
    });
    expect(releaseCount()).toBe(1);
    expect(unreleased()).toBe(0);
  });

  it('[section:1gm93tt7] [section:g4rsukyw] the refusal falls before the mutex: with the loop lock taken and the mutex held elsewhere the operation refuses at once — internal callers carry no consent; nothing is created, committed or pushed', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    let open!: () => void;
    const holder = releaseMutexFor(projectDir).run(() => new Promise<void>((resolve) => (open = resolve)));
    try {
      await expect(
        releases.releaseCreateOperation({ name: 'v1', description: 'first' }, 'agent', { broadcast }),
      ).rejects.toMatchObject({ code: 'RELEASE_WORKFLOW_RUNNING' });
      expect(releaseCount()).toBe(0);
      expect(events).toEqual([]);
    } finally {
      open();
      await holder;
    }
  });

  it('[section:1gm93tt7] acknowledgedRunId (passed by the REST channel only) lifts the refusal for exactly the run holding the lock', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    await expect(
      releases.releaseCreateOperation({ name: 'v1', description: 'first', acknowledgedRunId: 'another-run' }, 'user'),
    ).rejects.toMatchObject({ code: 'RELEASE_WORKFLOW_RUNNING' });

    const res = await releases.releaseCreateOperation(
      { name: 'v1', description: 'first', acknowledgedRunId: RUN_ID },
      'user',
      { broadcast },
    );
    expect(res.name).toBe('v1');
    expect(res.gitPush).toEqual({ status: 'pushed', branch: 'main' });
  });

  it('[section:g4rsukyw] the mutex is taken before validation: an invalid name waits for the mutex held elsewhere and is refused only after it is released', async () => {
    let open!: () => void;
    const holder = releaseMutexFor(projectDir).run(() => new Promise<void>((resolve) => (open = resolve)));
    let settled = false;
    const pending = releases
      .releaseCreateOperation({ name: '   ', description: 'first' }, 'agent', { broadcast })
      .finally(() => {
        settled = true;
      });
    pending.catch(() => {});
    await tick();
    expect(settled).toBe(false);
    open();
    await holder;
    await expect(pending).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(events).toEqual([]);
  });

  it('[section:5vn4m7z2] [section:spdg8mon] the commit runs also when the metadata file write failed — the release stands, then the push', async () => {
    store.write = () => {
      throw new Error('disk full');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await releases.releaseCreateOperation({ name: 'v1', description: 'first' }, 'agent', { broadcast });
      expect(error).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['broadcast:v1', 'commit:v1', 'mutex-free', 'push:committed']);
      expect(res.gitSync).toMatchObject({ status: 'committed' });
      expect(res.gitPush).toEqual({ status: 'pushed', branch: 'main' });
      expect(releaseCount()).toBe(1);
    } finally {
      error.mockRestore();
    }
  });

  it('[section:18dkumzo] without a git service the answer carries gitSync and gitPush null', async () => {
    const res = await releases.releaseCreateOperation({ name: 'v1', description: 'first' }, 'user', {
      gitService: null,
      broadcast,
    });
    expect(events).toEqual(['broadcast:v1']);
    expect(res.gitSync).toBeNull();
    expect(res.gitPush).toBeNull();
    expect(releaseCount()).toBe(1);
  });
});
