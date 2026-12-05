/**
 * 2.1.118 (M17 `87eua06x`) — a real `ReleaseService` over a temporary git
 * repository with a `pages` root and an `entities` root, and two active entity
 * types whose payload upgrade chains REFUSE some files.
 *
 * Both types are at `payloadVersion: 2`; every file is written without the
 * marker (version 1), so each read runs the one step v1 → v2. The step throws
 * for a payload carrying `legacy: true` — a refusal of that step, as a value of
 * the chain (`runUpgradeChain` → `StepRefusal`) — and upgrades every other
 * payload by adding a field.
 *
 * Two releases, committed one after the other:
 *   - v1: `endpoint/ep-ok`, `endpoint/ep-legacy-a`, `endpoint/ep-legacy-b`
 *     (both legacy), `dto/d-legacy` (legacy), `dto/d-same` and the pages
 *     `a.md`, `b.md`;
 *   - v2: every entity but `d-same` renamed (the legacy ones still legacy),
 *     `a.md` edited, `b.md` untouched.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/server/db/migrate.js';
import type { PluginHost } from '../../src/server/core/plugin-host/types.js';
import type { RawEntityReader } from '../../src/server/discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../../src/server/fs/sources.js';
import { diffEntity } from '../../src/server/serialization/snapshot.js';
import type { SnapshotData } from '../../src/server/serialization/types.js';
import type { EntityStore } from '../../src/server/services/entity-store.js';
import { FileSerializer } from '../../src/server/services/file-serializer.js';
import type { FileVersionService } from '../../src/server/services/file-version.js';
import { GitService } from '../../src/server/services/git.js';
import type { PagesService } from '../../src/server/services/pages.js';
import { ReleaseFileStore } from '../../src/server/services/release-store.js';
import { ReleaseService } from '../../src/server/services/release.js';
import type { TagsService } from '../../src/server/services/tags.js';
import type { VersionService } from '../../src/server/services/versions.js';

/** The reason the step gives, per type — `runUpgradeChain` reports it as `step v1 threw: <message>`. */
export const LEGACY_REASON = {
  endpoint: 'legacy endpoint payload has no summary',
  dto: 'legacy dto payload has no fields',
} as const;

function refusingStep(type: keyof typeof LEGACY_REASON, field: string) {
  return (payload: SnapshotData): SnapshotData => {
    const p = payload as Record<string, unknown>;
    if (p.legacy === true) throw new Error(LEGACY_REASON[type]);
    return { ...p, [field]: 'upgraded' };
  };
}

const ACTIVE = [
  { type: 'endpoint', payloadVersion: 2, payloadUpgrades: [refusingStep('endpoint', 'summary')] },
  { type: 'dto', payloadVersion: 2, payloadUpgrades: [refusingStep('dto', 'fields')] },
];

export function releaseRejectedRig() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-rejected-')));
  const pagesDir = path.join(dir, 'pages');
  const entitiesDir = path.join(dir, '.claude4spec', 'entities');
  fs.mkdirSync(pagesDir, { recursive: true });
  fs.mkdirSync(entitiesDir, { recursive: true });
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'test' }));

  // The ACTIVE types, mutable per rig: a test changes a chain's identity by
  // editing a type's `payloadVersion` / steps, removing a type (deactivating
  // it) or setting its package version in `packageVersions`.
  const active = ACTIVE.map((m) => ({ ...m, payloadUpgrades: [...m.payloadUpgrades] }));
  const packageVersions = new Map<string, string>();
  const host = {
    listEntities: () => active,
    getEntity: (type: string) => active.find((m) => m.type === type) ?? null,
    getAvailable: (type: string) => ACTIVE.find((m) => m.type === type) ?? null,
    packageVersionOf: (type: string): string | null => packageVersions.get(type) ?? null,
    diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity(host as never, type, a, b),
  };
  const db = new Database(':memory:');
  runMigrations(db);
  const gitService = new GitService(dir, [pagesDir]);
  const pagesService = {} as unknown as PagesService;
  const releaseService = new ReleaseService(
    db,
    host as unknown as PluginHost,
    {} as unknown as VersionService,
    { assignToRelease: () => {} } as unknown as FileVersionService,
    new FileSerializer(pagesService),
    {} as unknown as RawEntityReader,
    {} as unknown as TagsService,
    pagesService,
    () => null,
    dir,
    ['pages'],
    [pagesDir],
  );
  releaseService.setEntityStore({
    root: entitiesDir,
    parseRelPath: (rel: string) => {
      const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
      return m ? { type: m[1]!, slug: m[2]! } : null;
    },
    relPathFor: (type: string, slug: string) => `${type}/${slug}.json`,
  } as unknown as EntityStore);
  releaseService.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
  const store = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
  store.ensureRoot();
  releaseService.setReleaseStore(store);
  releaseService.setGitService(gitService);

  const writePage = (rel: string, text: string) => fs.writeFileSync(path.join(pagesDir, rel), text);
  const writeEntity = (type: string, slug: string, data: Record<string, unknown>) => {
    fs.mkdirSync(path.join(entitiesDir, type), { recursive: true });
    fs.writeFileSync(path.join(entitiesDir, type, `${slug}.json`), JSON.stringify({ slug, ...data }));
  };
  const release = (name: string) => {
    const id = releaseService.createRelease({ name, description: name }, 'user').id;
    git('add', '-A');
    git('commit', '-q', '-m', name);
    return id;
  };

  writePage('a.md', '# A\n\nfirst\n');
  writePage('b.md', '# B\n\nuntouched\n');
  writeEntity('endpoint', 'ep-ok', { name: 'OK' });
  writeEntity('endpoint', 'ep-legacy-a', { name: 'A', legacy: true });
  writeEntity('endpoint', 'ep-legacy-b', { name: 'B', legacy: true });
  writeEntity('dto', 'd-legacy', { name: 'D', legacy: true });
  writeEntity('dto', 'd-same', { name: 'Same' });
  const v1Id = release('v1');

  writePage('a.md', '# A\n\nsecond\n');
  writeEntity('endpoint', 'ep-ok', { name: 'OK 2' });
  writeEntity('endpoint', 'ep-legacy-a', { name: 'A 2', legacy: true });
  writeEntity('endpoint', 'ep-legacy-b', { name: 'B 2', legacy: true });
  writeEntity('dto', 'd-legacy', { name: 'D 2', legacy: true });
  const v2Id = release('v2');

  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return {
    dir,
    pagesDir,
    entitiesDir,
    db,
    gitService,
    releaseService,
    v1Id,
    v2Id,
    roots: () => [{ id: 'pages' }],
    git,
    writeEntity,
    active,
    packageVersions,
    cleanup,
  };
}
