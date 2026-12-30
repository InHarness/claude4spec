import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { MarkdownFileStore } from './markdown-file-store.js';
import { FileSerializer, FILE_SERIALIZER_VERSION } from './file-serializer.js';
import { FileVersionService, fileBodyOf } from './file-version.js';
import { FileVersionCapture } from './file-version-capture.js';
import { RootRegistry } from '../roots/registry.js';
import { parseSections } from '../../shared/section-parser.js';
import { runMultiFileOperation } from '../fs/multi-file-operation.js';
import {
  BRIEF_HEADER,
  KIND_DECLARATIONS,
  PATCH_HEADER,
  PLAN_HEADER,
  fileMapEntryOf,
  headerInVersionAxis,
  type RootKind,
} from '../../shared/root-kinds.js';

/**
 * 2.1.102 (M17 `66ad6psh` / `zoa27k9r` / `fpcgjowg` / `cgtacwtx`, M02 `m02l13001`,
 * L13 `l13slice0`) — the version write compares a file with the last row of ITS
 * AXIS, read from the whole matched file-map entry of the root's kind:
 *  - `pages` stays on the file axis (the header is part of it);
 *  - `plans`, `briefs`, `patches` declare `nagłówek w osi wersji: nie` — the
 *    content axis, on which only the body after the frontmatter block counts.
 * `create` and `delete` always record a row; a write that records none returns
 * the axis's last version.
 *
 * Every case runs against a real temp directory, through the real registry
 * resolver the project context wires in, and — where the criterion names a
 * change "from disk" — through the watcher-driven `m17-capture` subscriber.
 */

const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];

interface Rig {
  cwd: string;
  db: Database.Database;
  registry: RootRegistry;
  versions: FileVersionService;
  stores: Map<string, MarkdownFileStore>;
  serializers: Map<string, FileSerializer>;
  capture: FileVersionCapture;
}

async function rig(): Promise<Rig> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-fv-axis-'));
  const db = createTestDb();
  const registry = new RootRegistry(userRoots);
  const stores = new Map<string, MarkdownFileStore>();
  const serializers = new Map<string, FileSerializer>();
  for (const kind of ['pages', 'plans', 'briefs', 'patches'] as RootKind[]) {
    const root = registry.byKind(kind)[0]!;
    const store = new MarkdownFileStore({ cwd, dir: root.dir, rootId: root.id, kind });
    await store.ensureRoot();
    stores.set(root.id, store);
    serializers.set(root.id, new FileSerializer(store));
  }
  const versions = new FileVersionService(db, serializers.get('pages')!, undefined, (rootId, relPath) =>
    registry.fileMapEntry(rootId, relPath),
  );
  const capture = new FileVersionCapture(versions, serializers, () => undefined);
  return { cwd, db, registry, versions, stores, serializers, capture };
}

const write = (r: Rig, rootId: string, relPath: string, content: string) =>
  fs.writeFile(path.join(r.stores.get(rootId)!.root, relPath), content, 'utf-8');

/** A change seen on disk, the way the watcher hands it to `m17-capture`. */
const fromDisk = (r: Rig, rootId: string, relPath: string) =>
  r.capture.onChange('process', `artifacts:${rootId}`, relPath, 'external', { rootId });
const unlinkedOnDisk = (r: Rig, rootId: string, relPath: string) =>
  r.capture.onUnlink('process', `artifacts:${rootId}`, relPath, 'external', { rootId });

const ops = (r: Rig, rootId: string, relPath: string) =>
  r.versions.listVersions(relPath, rootId).map((v) => v.op).reverse();

const plan = (title: string, applied: boolean, body: string) =>
  ['---', 'type: plan', `title: ${title}`, `applied: ${applied}`, 'created_at: 2026-11-24', 'created_by: user', '---', body].join('\n');

describe('2.1.102 — the version axis of a file', () => {
  let r: Rig;

  beforeEach(async () => {
    r = await rig();
  });

  afterEach(async () => {
    r.db.close();
    await fs.rm(r.cwd, { recursive: true, force: true });
  });

  it('declares the content axis on the plans, briefs and patches entries and keeps pages on the file axis', () => {
    for (const header of [PLAN_HEADER, BRIEF_HEADER, PATCH_HEADER]) expect(header.inVersionAxis).toBe(false);
    // 2.2.47 — the per-field contract leaves the axis alone: the execution-state
    // field of each header is part of the header, off the content axis.
    expect(PLAN_HEADER.fields?.applied?.executionState).toBe(true);
    expect(BRIEF_HEADER.fields?.implemented?.executionState).toBe(true);
    expect(PATCH_HEADER.fields?.state?.executionState).toBe(true);
    expect(PATCH_HEADER.mutable).toEqual(['state', 'rejected_reason']);
    for (const kind of ['plans', 'briefs', 'patches'] as const) {
      const entry = fileMapEntryOf(kind, 'a.md');
      expect(entry, kind).toBeDefined();
      expect(headerInVersionAxis(entry), kind).toBe(false);
    }
    const pageEntry = fileMapEntryOf('pages', 'modules/m01.md');
    expect(pageEntry?.header).toBeUndefined();
    expect(headerInVersionAxis(pageEntry)).toBe(true);
    // The registry resolves the WHOLE matched entry for a root id and a path.
    expect(r.registry.fileMapEntry('plans', 'x.md')).toBe(KIND_DECLARATIONS.plans.fileMap[0]);
    expect(r.registry.fileMapEntry('pages', 'a/b.md')).toBe(KIND_DECLARATIONS.pages.fileMap[0]);
    expect(r.registry.fileMapEntry('nope', 'a.md')).toBeUndefined();
  });

  it('the body is the bytes after the line closing the frontmatter block; no block or an unclosed one is all body', () => {
    expect(fileBodyOf('---\na: 1\n---\n# Body\n')).toBe('# Body\n');
    expect(fileBodyOf('---\r\na: 1\r\n---\r\n# Body\r\n')).toBe('# Body\r\n');
    expect(fileBodyOf('﻿---\na: 1\n---\nBody')).toBe('Body');
    expect(fileBodyOf('# No header\n')).toBe('# No header\n');
    expect(fileBodyOf('---\na: 1\n# never closed\n')).toBe('---\na: 1\n# never closed\n');
  });

  it('the block ends where the section parser says: a `--- ` (trailing whitespace) or `...` closer closes it, on the axis and in the snapshot', async () => {
    // fileBodyOf and the section index agree on the closer.
    expect(fileBodyOf('---\na: 1\n--- \n# Body\n')).toBe('# Body\n');
    expect(fileBodyOf('---\na: 1\n...\n# Body\n')).toBe('# Body\n');
    expect(fileBodyOf('--- \na: 1\n...\t\r\n# Body\r\n')).toBe('# Body\r\n');
    for (const text of ['---\na: 1\n--- \n# Body\n', '---\na: 1\n...\n# Body\n']) {
      expect(parseSections(text).frontmatter).not.toBeNull();
    }

    // The snapshot reads the header the index sees, not `{}`.
    const ser = new FileSerializer(null);
    expect(ser.snapshotFromContent('x.md', '---\ntitle: A\n...\n# Body\n').frontmatter).toEqual({ title: 'A' });
    expect(ser.snapshotFromContent('x.md', '---\ntitle: B\n--- \n# Body\n').frontmatter).toEqual({ title: 'B' });

    // On the content axis a header-only change behind a `...` closer adds no row.
    const withDots = (title: string) => ['---', `title: ${title}`, 'type: plan', '...', '# Plan', '', 'Body.', ''].join('\n');
    await write(r, 'plans', 'dots.md', withDots('One'));
    await fromDisk(r, 'plans', 'dots.md');
    await write(r, 'plans', 'dots.md', withDots('Two'));
    await fromDisk(r, 'plans', 'dots.md');
    expect(ops(r, 'plans', 'dots.md')).toEqual(['create']);
  });

  it('[ac:ac-zmiana-samego-frontmatteru-pliku-arte] a change of only the frontmatter of an artifact file, made on disk, adds no entry to its version history', async () => {
    await write(r, 'plans', 'p.md', plan('P', false, '# Plan\n\nBody.\n'));
    await fromDisk(r, 'plans', 'p.md');
    expect(ops(r, 'plans', 'p.md')).toEqual(['create']);

    // Only the header moves (the execution flag and the title), the body stays.
    await write(r, 'plans', 'p.md', plan('P renamed', true, '# Plan\n\nBody.\n'));
    await fromDisk(r, 'plans', 'p.md');
    expect(ops(r, 'plans', 'p.md')).toEqual(['create']);

    // The same on a brief and a patch — the axis comes from their entries too.
    const brief = (implemented: boolean) =>
      ['---', 'type: brief', 'from_release: a', 'to_release: b', `implemented: ${implemented}`, '---', '# Brief', ''].join('\n');
    await write(r, 'briefs', 'b.md', brief(false));
    await fromDisk(r, 'briefs', 'b.md');
    await write(r, 'briefs', 'b.md', brief(true));
    await fromDisk(r, 'briefs', 'b.md');
    expect(ops(r, 'briefs', 'b.md')).toEqual(['create']);

    // 2.2.47 — the patch header carries `state` (+ its predecessor `applied` and
    // the companion `rejected_reason`); a change of those alone is header-only.
    const patch = (state: 'pending' | 'applied' | 'rejected') =>
      [
        '---',
        'type: patch',
        'brief: b.md',
        'patch_kind: drift',
        `state: ${state}`,
        `applied: ${state === 'applied'}`,
        ...(state === 'rejected' ? ['rejected_reason: out of date'] : []),
        '---',
        '# Patch',
        '',
      ].join('\n');
    await write(r, 'patches', 'x.md', patch('pending'));
    await fromDisk(r, 'patches', 'x.md');
    await write(r, 'patches', 'x.md', patch('applied'));
    await fromDisk(r, 'patches', 'x.md');
    await write(r, 'patches', 'x.md', patch('rejected'));
    await fromDisk(r, 'patches', 'x.md');
    expect(ops(r, 'patches', 'x.md')).toEqual(['create']);

    // A body change still records: the log is withheld, not stuck.
    await write(r, 'plans', 'p.md', plan('P renamed', true, '# Plan\n\nBody, edited.\n'));
    await fromDisk(r, 'plans', 'p.md');
    expect(ops(r, 'plans', 'p.md')).toEqual(['create', 'update']);
  });

  it('a write with no difference on the axis returns the last version number, also when called directly with the chain switched off', async () => {
    await write(r, 'plans', 'p.md', plan('P', false, 'Body.\n'));
    const first = await r.versions.recordVersion('p.md', 'create', 'user', undefined, r.serializers.get('plans'), 'plans');
    expect(first.version).toBe(1);
    await write(r, 'plans', 'p.md', plan('P', true, 'Body.\n'));
    // A direct call by the owner of the write (no chain) — the comparison binds it as well.
    const again = await r.versions.recordVersion('p.md', 'update', 'agent', undefined, r.serializers.get('plans'), 'plans', 'flip');
    expect(again.version).toBe(1);
    expect(again.id).toBe(first.id);
    expect(r.versions.listVersions('p.md', 'plans')).toHaveLength(1);
  });

  it('[ac:ac-zapis-zmieniajacy-cialo-i-frontmatter] a write changing both the body and the frontmatter of an artifact adds exactly one entry to its history', async () => {
    await write(r, 'plans', 'p.md', plan('P', false, '# Plan\n\nOld body.\n'));
    await r.versions.recordVersion('p.md', 'create', 'user', undefined, r.serializers.get('plans'), 'plans');
    const before = r.versions.listVersions('p.md', 'plans').length;

    await write(r, 'plans', 'p.md', plan('P', true, '# Plan\n\nNew body.\n'));
    await r.versions.recordVersion('p.md', 'update', 'user', undefined, r.serializers.get('plans'), 'plans');

    const after = r.versions.listVersions('p.md', 'plans');
    expect(after).toHaveLength(before + 1);
    expect(after[0]!.op).toBe('update');
    expect(after[0]!.version).toBe(2);
  });

  it('[ac:ac-migawka-wpisu-dolozonego-przez-zapis] the snapshot of the entry added by a write changing body and frontmatter carries the frontmatter after the write', async () => {
    await write(r, 'plans', 'p.md', plan('P', false, '# Plan\n\nOld body.\n'));
    await r.versions.recordVersion('p.md', 'create', 'user', undefined, r.serializers.get('plans'), 'plans');

    const next = plan('P v2', true, '# Plan\n\nNew body.\n');
    await write(r, 'plans', 'p.md', next);
    const row = await r.versions.recordVersion('p.md', 'update', 'user', undefined, r.serializers.get('plans'), 'plans');

    const detail = r.versions.getVersion('p.md', row.version, 'plans');
    expect(detail).not.toBeNull();
    expect(detail!.data.frontmatter).toMatchObject({ title: 'P v2', applied: true });
    // A FULL snapshot: the whole file, header after the write included.
    expect(detail!.data.content).toBe(next);
  });

  it('[ac:ac-usuniecie-pliku-artefaktu-doklada-wpi] deleting an artifact file adds a delete entry even when only its frontmatter changed since the last entry', async () => {
    await write(r, 'briefs', 'b.md', ['---', 'type: brief', 'implemented: false', '---', '# Brief', ''].join('\n'));
    await fromDisk(r, 'briefs', 'b.md');
    // Header-only change — no row on the content axis.
    await write(r, 'briefs', 'b.md', ['---', 'type: brief', 'implemented: true', '---', '# Brief', ''].join('\n'));
    await fromDisk(r, 'briefs', 'b.md');
    expect(ops(r, 'briefs', 'b.md')).toEqual(['create']);

    await fs.rm(path.join(r.stores.get('briefs')!.root, 'b.md'));
    await unlinkedOnDisk(r, 'briefs', 'b.md');

    expect(ops(r, 'briefs', 'b.md')).toEqual(['create', 'delete']);
    expect(r.versions.getLatestForPath('b.md', undefined, 'briefs')?.op).toBe('delete');
  });

  it('[ac:ac-plik-artefaktu-odtworzony-po-usunieci] an artifact file recreated after deletion adds a create entry, also when its body equals the body of the last version before deletion', async () => {
    const body = '# Patch\n\nSame body.\n';
    const patch = (applied: boolean) =>
      ['---', 'type: patch', 'brief: b.md', `applied: ${applied}`, '---', body].join('\n');
    await write(r, 'patches', 'x.md', patch(false));
    await fromDisk(r, 'patches', 'x.md');
    await fs.rm(path.join(r.stores.get('patches')!.root, 'x.md'));
    await unlinkedOnDisk(r, 'patches', 'x.md');
    expect(ops(r, 'patches', 'x.md')).toEqual(['create', 'delete']);

    // Recreated with the same body (and a different header): the capture sees a
    // path with history and asks for an `update`; it is the first write after a
    // `delete` row, so it is a `create` — and it is recorded.
    await write(r, 'patches', 'x.md', patch(true));
    await fromDisk(r, 'patches', 'x.md');
    expect(ops(r, 'patches', 'x.md')).toEqual(['create', 'delete', 'create']);

    // ...and with byte-identical content too, through a direct call.
    await fs.rm(path.join(r.stores.get('patches')!.root, 'x.md'));
    await unlinkedOnDisk(r, 'patches', 'x.md');
    await write(r, 'patches', 'x.md', patch(true));
    await r.versions.recordVersion('x.md', 'update', 'user', undefined, r.serializers.get('patches'), 'patches');
    expect(ops(r, 'patches', 'x.md')).toEqual(['create', 'delete', 'create', 'delete', 'create']);
  });

  it('[ac:ac-zmiana-pliku-artefaktu-z-niedomkniety] a change of an artifact file whose frontmatter block is never closed adds an entry to its version history', async () => {
    // No closing fence: the whole file is body, so the would-be header is content.
    await write(r, 'plans', 'u.md', ['---', 'type: plan', 'applied: false', '# Plan', 'Body.', ''].join('\n'));
    await fromDisk(r, 'plans', 'u.md');
    await write(r, 'plans', 'u.md', ['---', 'type: plan', 'applied: true', '# Plan', 'Body.', ''].join('\n'));
    await fromDisk(r, 'plans', 'u.md');

    expect(ops(r, 'plans', 'u.md')).toEqual(['create', 'update']);
  });

  it('[ac:ac-zmiana-samego-frontmatteru-strony-kor] a change of only the frontmatter of a page of a `pages` root adds an entry to its version history', async () => {
    await fs.mkdir(path.join(r.stores.get('pages')!.root, 'modules'), { recursive: true });
    const page = (status: string) => ['---', `status: ${status}`, '---', '# Module', '', 'Body.', ''].join('\n');
    await write(r, 'pages', 'modules/m.md', page('draft'));
    await r.capture.onChange('process', 'pages:pages', 'modules/m.md', 'external', { rootId: 'pages' });
    await write(r, 'pages', 'modules/m.md', page('done'));
    await r.capture.onChange('process', 'pages:pages', 'modules/m.md', 'external', { rootId: 'pages' });

    expect(ops(r, 'pages', 'modules/m.md')).toEqual(['create', 'update']);
    expect(r.versions.getLatestForPath('modules/m.md', undefined, 'pages')?.data.frontmatter).toMatchObject({ status: 'done' });
  });

  it('[entity:file-version] the store writes and reads back every column of the record', async () => {
    await write(r, 'pages', 'e.md', '---\ntitle: E\n---\n# E\n');
    const row = await runMultiFileOperation(() =>
      r.versions.recordVersion('e.md', 'create', 'agent', undefined, r.serializers.get('pages'), 'pages', 'first write'),
    );
    const raw = r.db.prepare('SELECT * FROM file_version WHERE id = ?').get(row.id) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(
      ['change_summary', 'changed_by', 'created_at', 'data', 'id', 'op', 'operation_id', 'path', 'release_id', 'rootId', 'serializer_version', 'version'].sort(),
    );
    expect(raw.path).toBe('e.md');
    expect(raw.version).toBe(1);
    expect(raw.op).toBe('create');
    expect(raw.rootId).toBe('pages');
    expect(raw.changed_by).toBe('agent');
    expect(raw.serializer_version).toBe(FILE_SERIALIZER_VERSION);
    expect(raw.release_id).toBeNull();
    expect(typeof raw.operation_id).toBe('string');
    expect(typeof raw.created_at).toBe('string');
    const data = JSON.parse(raw.data as string) as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(['anchors', 'content', 'frontmatter', 'path', 'xml_refs']);
    expect(data.content).toBe('---\ntitle: E\n---\n# E\n');

    // Read back through the store.
    const detail = r.versions.getVersion('e.md', 1, 'pages')!;
    expect(detail).toMatchObject({
      id: row.id,
      path: 'e.md',
      version: 1,
      op: 'create',
      changedBy: 'agent',
      releaseId: null,
      serializerVersion: FILE_SERIALIZER_VERSION,
      rootId: 'pages',
      changeSummary: 'first write',
    });
    expect(detail.createdAt).toBe(raw.created_at);
    expect(detail.data.frontmatter).toEqual({ title: 'E' });

    // `release_id` is written by the release assignment and read back.
    const rel = r.db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('r1', 'r1', 'd', 'user', datetime('now'))`)
      .run();
    expect(r.versions.assignToRelease(Number(rel.lastInsertRowid), ['pages'])).toBe(1);
    expect(r.versions.getVersion('e.md', 1, 'pages')!.releaseId).toBe(Number(rel.lastInsertRowid));
  });
});
