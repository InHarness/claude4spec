/**
 * 2.1.139 (M28 `ek6ow539`, M29 `m29idx001` / `m29edge1`, M40 `j37qjvvh`) — a
 * branch switch made OUTSIDE the application (`git checkout` in a terminal or an
 * IDE) is not detected as a HEAD change: `.git` is not observed, nothing
 * triggers a full rebuild and the project context is not rebuilt. The files the
 * switch changed reach the index one by one, through the same file-change
 * reactions as any external edit — removed files included.
 *
 * The harness runs the M40 runtime with `fsEvents: false`, so the per-file
 * events the provider would deliver after the checkout are driven with
 * `flush()` — one per path the switch changed, `unlink` for a path the target
 * branch does not have. No `markOrigin` precedes them: the application did not
 * cause the switch.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../helpers/test-app.js';
import { EntityIndexerService } from '../../../src/server/services/entity-indexer.js';
import { ENTITIES_SOURCE, boundSuppress } from '../../../src/server/fs/sources.js';
import type { WatchScope } from '../../../src/server/fs/watcher.js';
import type { WsEvent } from '../../../src/shared/types.js';

/** The harness's context scope (`tests/helpers/test-app.ts`). */
const SCOPE: WatchScope = 'context:test';
const ENTITIES_DIR = path.join('.claude4spec', 'entities');

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    },
  );
}

describe('external branch switch — file-by-file reconciliation of the entity index', () => {
  let t: TestApp;
  let indexer: EntityIndexerService;
  let broadcasts: unknown[];
  let origins: Array<{ relPath: string; origin: string }>;
  let kept: string;
  let gone: string;

  /** The slug of the AC created with `title`. */
  async function createAc(title: string): Promise<string> {
    const res = await request(t.app).post('/api/acs').send({ title });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const slug = t.entityStore
      .listAll()
      .filter((f) => f.type === 'ac')
      .map((f) => f.slug)
      .find((s) => t.rawReader.getEntity('ac', s)?.data.title === title);
    expect(slug).toBeDefined();
    // The REST write left its own self-write token on the path; this test is
    // about the external events that follow, so hand it back now.
    t.watchRuntime.unsuppress(SCOPE, ENTITIES_SOURCE, t.entityStore.relPathFor('ac', slug!));
    return slug!;
  }

  const titleOf = (slug: string): unknown => t.rawReader.getEntity('ac', slug)?.data.title;

  /** Deliver one watcher event per entity file the switch from `from` to `to` changed. */
  async function deliverSwitchEvents(from: string, to: string): Promise<string[]> {
    const changed = git(t.cwd, 'diff', '--name-only', from, to, '--', ENTITIES_DIR)
      .split('\n')
      .filter(Boolean)
      .map((p) => path.relative(ENTITIES_DIR, p).replaceAll('\\', '/'));
    for (const relPath of changed) {
      const exists = fs.existsSync(path.join(t.entityStore.root, relPath));
      await t.watchRuntime.flush(SCOPE, ENTITIES_SOURCE, relPath, exists ? 'change' : 'unlink');
    }
    return changed;
  }

  beforeEach(async () => {
    t = await createTestApp();
    kept = await createAc('Kept on both branches');
    gone = await createAc('Only on main');

    git(t.cwd, 'init', '-q', '-b', 'main');
    git(t.cwd, 'add', ENTITIES_DIR);
    git(t.cwd, 'commit', '-q', '-m', 'main');

    // The target branch: `kept` rewritten, `gone` removed.
    git(t.cwd, 'checkout', '-q', '-b', 'feature');
    const keptAbs = path.join(t.entityStore.root, t.entityStore.relPathFor('ac', kept));
    const snap = JSON.parse(fs.readFileSync(keptAbs, 'utf8')) as { title: string };
    snap.title = 'Kept — feature wording';
    fs.writeFileSync(keptAbs, `${JSON.stringify(snap, null, 2)}\n`);
    git(t.cwd, 'rm', '-q', path.join(ENTITIES_DIR, t.entityStore.relPathFor('ac', gone)));
    git(t.cwd, 'commit', '-q', '-am', 'feature');
    git(t.cwd, 'checkout', '-q', 'main');

    broadcasts = [];
    indexer = new EntityIndexerService(
      t.db,
      t.entityStore,
      boundSuppress(t.watchRuntime.scoped(SCOPE), ENTITIES_SOURCE),
      { broadcast: (e: WsEvent) => void broadcasts.push(e) },
      t.host,
      t.tagsService,
      t.rawReader,
    );
    await indexer.indexAll();
    // Bound as the L13 implementor binds it in production (projection phase).
    t.watchRuntime.subscribe(ENTITIES_SOURCE, indexer, { id: 'm29-entity-indexer', phase: 'projection', scope: SCOPE });
    origins = [];
    t.watchRuntime.subscribe(
      ENTITIES_SOURCE,
      {
        onChange: (_s, _src, relPath, origin) => void origins.push({ relPath, origin }),
        onUnlink: (_s, _src, relPath, origin) => void origins.push({ relPath, origin }),
      },
      { id: 'test-origin-probe', phase: 'notification', scope: SCOPE },
    );

    expect(titleOf(kept)).toBe('Kept on both branches');
    expect(titleOf(gone)).toBe('Only on main');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await t.watchRuntime.close();
    t.cleanup();
  });

  it('[ac:ac-po-zmianie-galezi-poza-aplikacja-encj] after a branch switch outside the app, an entity the switch changed carries the target branch’s content in the index', async () => {
    git(t.cwd, 'checkout', '-q', 'feature');
    const changed = await deliverSwitchEvents('main', 'feature');

    expect(changed).toContain(t.entityStore.relPathFor('ac', kept));
    expect(titleOf(kept)).toBe('Kept — feature wording');
    expect(broadcasts).toContainEqual(expect.objectContaining({ kind: 'entity:indexed', type: 'ac', slug: kept }));
    // Not caused by the application: every event of the switch is external.
    expect(origins.length).toBe(changed.length);
    for (const o of origins) expect(o.origin).toBe('external');
  });

  it('[ac:ac-encja-ktorej-pliku-nie-ma-na-galezi-d] an entity whose file the target branch does not have leaves the index after a branch switch outside the app', async () => {
    git(t.cwd, 'checkout', '-q', 'feature');
    const changed = await deliverSwitchEvents('main', 'feature');

    expect(changed).toContain(t.entityStore.relPathFor('ac', gone));
    expect(fs.existsSync(path.join(t.entityStore.root, t.entityStore.relPathFor('ac', gone)))).toBe(false);
    expect(t.rawReader.getEntity('ac', gone)).toBeNull();
    expect(broadcasts).toContainEqual({ kind: 'entity:indexed', type: 'ac', slug: gone, op: 'delete' });
    // The entity both branches carry is still indexed.
    expect(t.rawReader.getEntity('ac', kept)).not.toBeNull();
  });

  // The "no context rebuild" criterion is proven in src/server/routes/git-sync.test.ts
  // (real ProjectContextCache: one build, the live context unchanged).
  it('[section:ek6ow539] switching back to main outside the app restores both titles through the per-file reactions alone, each event external', async () => {
    git(t.cwd, 'checkout', '-q', 'feature');
    const there = await deliverSwitchEvents('main', 'feature');
    // Switching back reconciles the same way.
    git(t.cwd, 'checkout', '-q', 'main');
    const back = await deliverSwitchEvents('feature', 'main');

    expect(titleOf(kept)).toBe('Kept on both branches');
    expect(titleOf(gone)).toBe('Only on main');
    // Exactly one event per file the two switches changed, none labelled by the app.
    expect(origins.map((o) => o.relPath)).toEqual([...there, ...back]);
    for (const o of origins) expect(o.origin).toBe('external');
  });
});
