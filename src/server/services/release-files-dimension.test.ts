/**
 * 2.1.121 (M17 `87eua06x`, `9vwvitnu`, `y6gh55n5`, `zbc9jdnr`; dto `raw-delta`,
 * `mcp-release-diff`) — the third dimension of a release delta: `files`, the
 * files of release-flag roots whose kind has no structural diff (the code root
 * of a Codebase project). A text file carries a line diff, a binary one the
 * byte sizes of both sides; the root's namespace (its kind's exclusions) keeps
 * `.claude4spec/**` — the workflow-runs root included — and `node_modules` out;
 * the unreleased counter counts the files; `include` without `'files'` neither
 * reads nor answers them.
 *
 * Everything runs against a real temporary repository, a project shaped like a
 * Codebase: no page root, no entity axis, the code root at `.`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { kindDeclaration } from '../../shared/root-kinds.js';
import { unreleasedCountOf } from '../../shared/unreleased-counter.js';
import { namespaceExclusions } from '../roots/namespace.js';
import { releasesRouter } from '../routes/releases.js';
import { errorHandler } from '../routes/errors.js';
import { FileSerializer } from './file-serializer.js';
import type { FileVersionService } from './file-version.js';
import { GitService } from './git.js';
import { classifyChangedFiles, fileLineDiff, isBinaryContent } from './git-two-state-delta.js';
import { ReleaseService } from './release.js';
import { releaseDiffOperation } from './release-operations.js';
import { ReleaseFileStore } from './release-store.js';
import type { TagsService } from './tags.js';
import type { VersionService } from './versions.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

const pageSerializer = new FileSerializer({} as unknown as ConstructorParameters<typeof FileSerializer>[0]);

const host = {
  getEntity: () => null,
  listEntities: () => [],
  getAvailable: () => true,
  diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
} as unknown as PluginHost;

const PNG_V1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]);
const PNG_V2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);

describe('M17 — the `files` dimension of a release delta (2.1.121)', () => {
  let dir: string;
  let db: Database.Database;
  let releaseStore: ReleaseFileStore;
  let service: ReleaseService;

  const write = (rel: string, content: string | Buffer): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commit = async (msg: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-m', msg], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  /** A release row + its metadata file; the caller commits it (the marker). */
  const cut = (name: string, createdAt: string): number => {
    releaseStore.write(name, { name, slug: name, description: name, createdAt, createdBy: 'user', roots: [] });
    return Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, 'user', ?)`)
        .run(name, name, name, createdAt).lastInsertRowid,
    );
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-files-')));
    await git(['init', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'code' }, null, 2));
    write('src/app.ts', 'a\nb\nc\n');
    write('src/same.ts', 'same\n');
    write('assets/logo.png', PNG_V1);

    db = new Database(':memory:');
    runMigrations(db);
    releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    service = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      null,
      () => null,
      dir,
      [],
      [],
    );
    service.setReleaseStore(releaseStore);
    service.setGitService(new GitService(dir, [dir]));
    service.setEntitiesCapability(false);
    // The code root at `.`, with the namespace the registry gives the `sources` kind.
    const namespace = namespaceExclusions(kindDeclaration('sources'), { id: 'sources', dir: '.' }, dir);
    service.setFileRoots([{ rootId: 'sources', dir, excludes: (rel) => namespace.excludes(rel) }]);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** v1 committed, then uncommitted work: a text edit, a new file, a binary edit, and three files outside the namespace. */
  async function unreleasedWork(): Promise<number> {
    const v1 = cut('v1', '2026-12-01T00:00:00.000Z');
    await commit('v1');
    write('src/app.ts', 'a\nB\nc\n');
    write('src/new.ts', 'export const x = 1;\n');
    write('assets/logo.png', PNG_V2);
    write('.claude4spec/workflow-runs/run-1.json', JSON.stringify({ status: 'running' }));
    write('node_modules/dep/index.js', 'module.exports = 1;\n');
    write('src/same.ts', 'same\n');
    return v1;
  }

  it('[ac:ac-delta-wydania-w-codebase-niesie-zmien] [section:87eua06x] the unreleased delta carries the changed code-root files in `files`: a line diff for text, both sizes for a binary file', async () => {
    const v1 = await unreleasedWork();
    const delta = await service.getUnreleasedDiff(v1);

    expect(delta.pages).toEqual([]);
    expect(delta.entities).toEqual([]);
    const byPath = new Map(delta.files.map((f) => [f.path, f]));
    expect([...byPath.keys()].sort()).toEqual(['assets/logo.png', 'src/app.ts', 'src/new.ts']);
    expect(byPath.get('src/app.ts')).toEqual({
      rootId: 'sources',
      path: 'src/app.ts',
      op: 'update',
      line_diff: {
        lines: [
          { op: 'keep', content: 'a' },
          { op: 'removed', content: 'b' },
          { op: 'added', content: 'B' },
          { op: 'keep', content: 'c' },
        ],
      },
    });
    expect(byPath.get('src/new.ts')).toEqual({
      rootId: 'sources',
      path: 'src/new.ts',
      op: 'create',
      line_diff: { lines: [{ op: 'added', content: 'export const x = 1;' }] },
    });
    // Binary: no line diff, the byte sizes of both sides.
    expect(byPath.get('assets/logo.png')).toEqual({
      rootId: 'sources',
      path: 'assets/logo.png',
      op: 'update',
      binary: { fromSize: PNG_V1.length, toSize: PNG_V2.length },
    });
  });

  it('[ac:ac-plik-korzenia-workflow-runs-nie-wchod] [section:9vwvitnu] a file of the workflow-runs root — and anything else outside the code root\'s namespace — never enters `files`', async () => {
    const v1 = await unreleasedWork();
    const delta = await service.getUnreleasedDiff(v1);
    const paths = delta.files.map((f) => f.path);
    expect(paths.some((p) => p.startsWith('.claude4spec/'))).toBe(false);
    expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
    // Committed too, it stays out — between two releases as well.
    const v2 = cut('v2', '2026-12-02T00:00:00.000Z');
    await commit('v2');
    const between = await service.getReleaseDiff(v1, v2);
    expect(between.files.map((f) => f.path).sort()).toEqual(['assets/logo.png', 'src/app.ts', 'src/new.ts']);
  });

  it('[ac:ac-licznik-niezreleasowanych-zmian-w-cod] [section:zbc9jdnr] the unreleased counter counts the changed code-root files', async () => {
    const v1 = await unreleasedWork();
    const app = express().use(express.json()).use('/api/releases', releasesRouter(service)).use(errorHandler);
    const res = await request(app).get(`/api/releases/v1/diff/current?view=operation&summaryOnly=true`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.total).toEqual({ entities: 0, pages: 0, files: 3 });
    expect(unreleasedCountOf(res.body.data.total)).toBe(3);
    // The light rows are identity and op only.
    expect(res.body.data.files).toEqual(
      expect.arrayContaining([
        { rootId: 'sources', path: 'src/app.ts', op: 'update' },
        { rootId: 'sources', path: 'src/new.ts', op: 'create' },
        { rootId: 'sources', path: 'assets/logo.png', op: 'update' },
      ]),
    );
    expect(v1).toBeGreaterThan(0);
  });

  it('[ac:ac-release-diff-z-include-bez-files-nie] [section:y6gh55n5] `release_diff` with `include` without `files` carries no `files` field and no `files` total; with it, the heavy rows carry the line diff', async () => {
    await unreleasedWork();
    const deps = { releaseService: service, roots: () => [] };
    const without = await releaseDiffOperation(deps, { fromReleaseName: 'v1', toReleaseName: 'current', include: ['pages', 'entities'] });
    expect(without).not.toHaveProperty('files');
    expect(without.total).toEqual({ entities: 0, pages: 0 });

    const only = await releaseDiffOperation(deps, { fromReleaseName: 'v1', toReleaseName: 'current', include: ['files'], limit: 10 });
    expect(only).not.toHaveProperty('entities');
    expect(only).not.toHaveProperty('pages');
    expect(only.total).toEqual({ files: 3 });
    const heavyRows = (only.files ?? []) as Array<{ path: string; line_diff?: unknown }>;
    const app = heavyRows.find((f) => f.path === 'src/app.ts')!;
    expect(app.line_diff).toBeDefined();

    // The window cuts files on its own.
    const windowed = await releaseDiffOperation(deps, { fromReleaseName: 'v1', toReleaseName: 'current', include: ['files'], limit: 1, offset: 1 });
    expect(windowed.files).toHaveLength(1);
    expect(windowed.total).toEqual({ files: 3 });
  });

  it('[section:y6gh55n5] the file-branch roots are no pathspec of a read that does not ask for files (a snapshot, `include` without files)', () => {
    const scope = (service as unknown as { resolveGitDiffScope(o?: object): { pathspecs: string[]; fileRoots?: unknown[] } }).resolveGitDiffScope.bind(service);
    expect(scope().pathspecs).not.toContain(dir);
    expect(scope().fileRoots).toEqual([]);
    expect(scope({ includeFiles: true }).pathspecs).toContain(dir);
  });
});

describe('M17 — the file-branch helpers (2.1.121)', () => {
  it('[section:87eua06x] a file a page root or the entities root claims is never the file branch\'s; an excluded path falls out', () => {
    const files = [
      { path: '/r/pages/a.md', status: 'M' as const },
      { path: '/r/.claude4spec/entities/endpoint/e.json', status: 'M' as const },
      { path: '/r/src/x.ts', status: 'A' as const },
      { path: '/r/dist/out.js', status: 'A' as const },
    ];
    const out = classifyChangedFiles(files, {
      pathspecs: [],
      pageRoots: new Map([['pages', '/r/pages']]),
      entities: { dir: '/r/.claude4spec/entities', parseRelPath: () => ({ type: 'endpoint', slug: 'e' }) },
      excluded: [],
      fileRoots: [{ rootId: 'sources', dir: '/r', excludes: (rel) => rel.startsWith('dist/') }],
    });
    expect(out.pages.map((p) => p.relPath)).toEqual(['a.md']);
    expect(out.entities.map((e) => e.slug)).toEqual(['e']);
    expect(out.files).toEqual([{ rootId: 'sources', relPath: 'src/x.ts', absPath: '/r/src/x.ts', status: 'A' }]);
  });

  it('[entity:raw-delta] a line diff keeps blank lines (code is not markdown); NUL bytes or non-UTF-8 make a file binary', () => {
    expect(fileLineDiff('a\n\nb\n', 'a\nb\n').lines).toEqual([
      { op: 'keep', content: 'a' },
      { op: 'removed', content: '' },
      { op: 'keep', content: 'b' },
    ]);
    expect(isBinaryContent(Buffer.from('plain text\n'))).toBe(false);
    expect(isBinaryContent(Buffer.from([0x41, 0x00, 0x42]))).toBe(true);
    expect(isBinaryContent(Buffer.from([0xff, 0xfe, 0x41]))).toBe(true);
  });
});
