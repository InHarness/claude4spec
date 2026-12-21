import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { FileVersionService } from './file-version.js';
import { ReleaseFileStore } from './release-store.js';
import { releaseMutexFor } from './release-mutex.js';
import { createReleaseToolsServer } from '../mcp/release-tools/index.js';
import { releaseLoopLock, resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { GitService } from './git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { WsEmitter } from '../ws/project-emitter.js';

/**
 * 2.1.121 (M17 `1gm93tt7`) — `createRelease` refuses
 * `409 RELEASE_WORKFLOW_RUNNING` while a workflow run in the project's
 * repository is `running` (its loop holds the repository's loop lock, M66
 * `wkck84tf`), before the release mutex and before any transaction. A
 * `waiting` run (lock released) does not refuse. 2.1.125: `updateRelease`
 * edits the name or the description only, assigns nothing and never refuses.
 */

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const serializer = { version: 'v1' } as unknown as FileSerializer;
const RUN_ID = '2-1-120-to-2-1-121';

describe('release refusal while a workflow run is running (M17 1gm93tt7)', () => {
  let repo: string;
  let projectDir: string;
  let db: Database.Database;
  let releases: ReleaseService;
  const commits: string[] = [];

  const releaseCount = (): number => (db.prepare('SELECT COUNT(*) AS n FROM spec_release').get() as { n: number }).n;
  const unreleased = (): number =>
    (db.prepare('SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL').get() as { n: number }).n;

  // The runtime's registry of agent turns in flight (M28 `ezudoqef`): the
  // GitService answers `agentTurnActive()` from it. A test flips `turnActive`
  // to simulate a turn in progress; `turnChecks` counts every consultation.
  let turnActive = false;
  let turnChecks = 0;
  const gitService = {
    commitOnRelease: async () => {
      commits.push('release');
      return { status: 'committed', branch: 'main' };
    },
    pushOnRelease: async () => null,
    agentTurnActive: () => {
      turnChecks++;
      return turnActive;
    },
    hasInFlightTurn: () => {
      turnChecks++;
      return turnActive;
    },
  } as unknown as GitService;

  const tool = (name: string) => {
    const server = createReleaseToolsServer({
      releaseService: releases,
      gitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => [],
    });
    const t = server.tools.find((x) => x.name === name)!;
    return async (args: Record<string, unknown>) => {
      const res = (await t.handler(args, {} as never)) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
    };
  };

  beforeEach(() => {
    resetLoopLocksForTests();
    commits.length = 0;
    turnActive = false;
    turnChecks = 0;
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-wf-running-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    // A project in a subdirectory of the repository — the lock is the repository's.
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
    releases.setReleaseStore(
      new ReleaseFileStore(projectDir, '.claude4spec/releases', { suppress: () => {} } as unknown as SelfWriteSuppressor),
    );
    releases.setGitService(gitService);
  });

  afterEach(() => {
    resetLoopLocksForTests();
    db.close();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('[ac:ac-release-create-gdy-przebieg-workflow] release_create while a run is running in the repository → 409 RELEASE_WORKFLOW_RUNNING naming the run; no release, no assignment, no commit', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);

    const res = await tool('release_create')({ name: 'v1', description: 'first' });

    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('RELEASE_WORKFLOW_RUNNING');
    expect(res.body.error).toContain(RUN_ID);
    expect(releaseCount()).toBe(0);
    expect(unreleased()).toBe(1);
    expect(commits).toEqual([]);
    expect(fs.existsSync(path.join(projectDir, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
  });

  it('[section:1gm93tt7] [entity:release-tools-release-create] release_create has no consent field: an acknowledgedRunId naming exactly the running run is not a parameter and the tool still refuses; its description sends the human to the release dialog', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);

    const res = await tool('release_create')({ name: 'v1', description: 'first', acknowledgedRunId: RUN_ID });

    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('RELEASE_WORKFLOW_RUNNING');
    expect(releaseCount()).toBe(0);
    expect(unreleased()).toBe(1);
    expect(commits).toEqual([]);

    const server = createReleaseToolsServer({
      releaseService: releases,
      gitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => [],
    });
    const create = server.tools.find((x) => x.name === 'release_create')! as unknown as { description: string };
    expect(create.description).toContain(
      'On RELEASE_WORKFLOW_RUNNING do not retry: a release over a running workflow run can only be created by a human from the release dialog in the UI, so tell the user that instead.',
    );
    expect(create.description).not.toContain('decyzja 9');
  });

  it('[section:1gm93tt7] the refusal falls before the release mutex: it answers while another operation holds the mutex', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    let open!: () => void;
    const holder = releaseMutexFor(projectDir).run(() => new Promise<void>((resolve) => (open = resolve)));
    try {
      await expect(releases.assertNoWorkflowRunning()).rejects.toMatchObject({ code: 'RELEASE_WORKFLOW_RUNNING' });
    } finally {
      open();
      await holder;
    }
  });

  it('[ac:ac-release-create-przy-przebiegu-waiting] release_create with a waiting run (its loop released the lock) creates the release', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    // The loop wrote `waiting` and released the lock on its exit.
    releaseLoopLock(repo, RUN_ID);

    const res = await tool('release_create')({ name: 'v1', description: 'first' });

    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ name: 'v1' });
    expect(releaseCount()).toBe(1);
    expect(unreleased()).toBe(0);
    expect(commits).toEqual(['release']);
  });

  it('[section:1gm93tt7] [section:6uqvirjb] updateRelease while a run is running and another operation holds the release mutex: the edit neither refuses nor waits, assigns nothing and commits nothing; assignUnreleased is refused with VALIDATION', async () => {
    releases.createRelease({ name: 'v1', description: 'first' }, 'user');
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by) VALUES ('endpoint', 'b', 1, '{}', 'user')`,
    ).run();
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    let open!: () => void;
    const holder = releaseMutexFor(projectDir).run(() => new Promise<void>((resolve) => (open = resolve)));
    try {
      const edited = await releases.updateRelease({ releaseName: 'v1', description: 'renamed intent' });
      expect(edited.description).toBe('renamed intent');
      expect(edited).not.toHaveProperty('gitSync');
      expect(commits).toEqual([]);
      expect(unreleased()).toBe(1);

      await expect(
        releases.updateRelease({ releaseName: 'v1', assignUnreleased: true } as Parameters<ReleaseService['updateRelease']>[0]),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      expect(unreleased()).toBe(1);
    } finally {
      open();
      await holder;
    }
  });

  it('[ac:ac-release-create-wolane-przy-trwajacej] [section:d8871ce9] release_create called during an agent turn in the project creates the release without refusal and assigns the unreleased rows, the turn\'s own write included; the turn registry is not consulted', async () => {
    // The turn in progress, as the runtime represents it: the thread's turn is
    // in flight (the registry answers yes) and has already written, unreleased,
    // as `agent`. No workflow run holds the loop lock.
    turnActive = true;
    db.prepare(
      `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by) VALUES ('endpoint', 'turn-write', 1, '{}', 'agent')`,
    ).run();
    expect(unreleased()).toBe(2);

    // Called from the agent thread's own tool call.
    const res = await tool('release_create')({ name: 'v1', description: 'released from the conversation' });

    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ name: 'v1' });
    expect(releaseCount()).toBe(1);
    expect(unreleased()).toBe(0);
    const release = db.prepare(`SELECT id, created_by FROM spec_release WHERE name = 'v1'`).get() as {
      id: number;
      created_by: string;
    };
    expect(release.created_by).toBe('agent');
    const turnWrite = db
      .prepare(`SELECT release_id FROM entity_version WHERE entity_slug = 'turn-write'`)
      .get() as { release_id: number | null };
    expect(turnWrite.release_id).toBe(release.id);
    expect(commits).toEqual(['release']);
    // Neither the handler nor ReleaseService asks whether a turn is in flight.
    expect(turnChecks).toBe(0);
    await expect(releases.assertNoWorkflowRunning()).resolves.toBeUndefined();
    expect(turnChecks).toBe(0);
  });

  it('[section:rp99fpc1] [section:1gm93tt7] consent given in the thread does not lift RELEASE_WORKFLOW_RUNNING: release_create declaring the person\'s consent still refuses 409 while a run is running', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID)).toBe(true);
    turnActive = true;

    const res = await tool('release_create')({
      name: 'v1',
      description: 'The person explicitly consented in this thread to release v1 with this description.',
      consent: true,
      consentedBy: 'person',
    });

    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('RELEASE_WORKFLOW_RUNNING');
    expect(res.body.error).toContain(RUN_ID);
    expect(releaseCount()).toBe(0);
    expect(unreleased()).toBe(1);
    expect(commits).toEqual([]);
    expect(fs.existsSync(path.join(projectDir, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
    // The only refusal is the loop lock's; the turn registry plays no part.
    expect(turnChecks).toBe(0);
  });

  it('[section:1gm93tt7] a run holding the lock of ANOTHER repository does not refuse', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-wf-other-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: other });
      expect(tryTakeLoopLock(other, RUN_ID)).toBe(true);
      await expect(releases.assertNoWorkflowRunning()).resolves.toBeUndefined();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});
