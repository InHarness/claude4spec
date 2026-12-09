import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { FileWatchRuntime, type WatchScope } from '../fs/watcher.js';
import { RecordStore } from '../fs/record-store.js';
import { markdownAdapter, type MarkdownRecord } from '../fs/record-adapters.js';
import { runMigrations } from '../db/migrate.js';
import { FileSerializer } from './file-serializer.js';
import { FileVersionService } from './file-version.js';
import { FileVersionCapture } from './file-version-capture.js';
import { MarkdownFileStore } from './markdown-file-store.js';
import { PagesService } from './pages.js';
import { updatePage, type PageWriteTarget } from './page-write.js';

/**
 * 2.1.134 — two M02/M17 criteria the code already met, pinned against the REAL
 * `capture` phase: the M42 primitive drives the chain in-band, `m17-capture`
 * writes the `file_version` row, and the actor reaches it through the
 * runtime's `peekActor` exactly as `project-context.ts` wires it.
 */

const SCOPE: WatchScope = 'context:page-version-capture';
const SOURCE = 'pages:pages';
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function harness() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-page-version-capture-'));
  const dir = path.join(cwd, 'pages');
  fs.mkdirSync(dir);
  const db = new Database(':memory:');
  runMigrations(db);
  const runtime = new FileWatchRuntime({ fsEvents: false });
  runtime.mountSource({ source: SOURCE, dir, scope: SCOPE });
  cleanups.push(() => fs.rmSync(cwd, { recursive: true, force: true }));
  cleanups.push(() => {
    db.close();
  });
  cleanups.push(() => runtime.close());

  const serializer = new FileSerializer(new MarkdownFileStore({ cwd, dir: 'pages', rootId: 'pages' }));
  const versions = new FileVersionService(db, serializer);
  // Wired as production wires it: the actor is read off the in-flight write.
  const capture = new FileVersionCapture(versions, new Map([['pages', serializer]]), (scope, source, relPath) =>
    runtime.peekActor(scope, source, relPath),
  );
  runtime.subscribe(SOURCE, capture, { id: 'm17-capture', phase: 'capture', scope: SCOPE });

  const pages = new PagesService(cwd, 'pages', 'pages');
  const records = new RecordStore<MarkdownRecord>({
    registrar: runtime.scoped(SCOPE),
    source: SOURCE,
    dir,
    adapter: markdownAdapter,
  });
  pages.records = records;
  const target: PageWriteTarget = { pages, writer: null, versions };
  return { pages, records, versions, target };
}

describe('page writes and the capture phase (M02 m02octconc, M17 m2shjk1e)', () => {
  it('[ac:ac-odpowiedz-zapisu-strony-niesie-numer] the page write answers with the version number capture recorded for that write', async () => {
    const { versions, target } = harness();

    const first = await updatePage(
      target,
      { path: 'v.md', body: '# One\n', expectedHash: 'a'.repeat(64) },
      'user',
    );
    const firstRow = versions.getLatestForPath('v.md', undefined, 'pages');
    expect(firstRow).toBeTruthy();
    expect(first.version).toBe(firstRow!.version);
    expect(first.version).toBe(1);

    const second = await updatePage(target, { path: 'v.md', body: '# Two\n', expectedHash: first.hash }, 'agent');
    const secondRow = versions.getLatestForPath('v.md', undefined, 'pages');
    expect(second.version).toBe(secondRow!.version);
    expect(second.version).toBe(2);
  });

  it('[ac:ac-zapis-strony-przez-prymityw-bez-podan] a page written through the primitive with no actor is versioned with changed_by: user', async () => {
    const { records, versions } = harness();

    await records.write('plain.md', { body: '# Plain\n' });

    const rows = versions.listVersions('plain.md', 'pages');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ op: 'create', changedBy: 'user' });
  });

  it('a primitive write that names its actor keeps it — `user` is the default, not a constant', async () => {
    const { records, versions } = harness();

    await records.write('by-agent.md', { body: '# Agent\n' }, { actor: 'agent' });

    expect(versions.listVersions('by-agent.md', 'pages')[0]).toMatchObject({ op: 'create', changedBy: 'agent' });
  });
});
