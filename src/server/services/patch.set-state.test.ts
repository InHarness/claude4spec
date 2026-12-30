import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import matter from 'gray-matter';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { PatchService } from './patch.js';
import { MarkdownFileStore } from './pages.js';
import { FileSerializer } from './file-serializer.js';
import { FileVersionService } from './file-version.js';
import { PagesFrontmatterIndexer } from './pages-frontmatter-indexer.js';
import { systemRootId } from '../../shared/root-kinds.js';
import type { SelfWriteMarker } from '../fs/sources.js';

/**
 * 2.2.47 (brief §1.1, §1.4; M23 `bjl3jan6`, `z0xgexf6`, `m23edg01`; M36
 * `0wsf113n`, `w0gma02l`) — `PatchService.setPatchState` / `markRejected`: one
 * critical section under the per-path `KeyedQueue`, the derived `applied`, the
 * companion `rejected_reason`, the agent-channel transitions with
 * `PATCH_TRANSITION_DENIED`, and no version-history entry for a state change.
 */

const PATCHES = systemRootId('patches');
const FILE = 'p.md';

const noopWriter: SelfWriteMarker = {
  markOrigin: () => {},
  flush: async () => {},
  suppress: () => {},
  unsuppress: () => {},
};

const versionRows = (db: Database.Database, p: string): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM file_version WHERE path = ?').get(p) as { n: number }).n;

describe('PatchService.setPatchState (2.2.47)', () => {
  let cwd: string;
  let db: Database.Database;
  let root: string;
  let service: PatchService;
  let pageVersions: FileVersionService;
  let serializer: FileSerializer;

  const header = (extra: string) =>
    ['---', 'type: patch', 'release: r1', 'patch_kind: drift', "created_at: '2026-01-02T00:00:00.000Z'", 'created_by: agent', extra, '---', '', '# Patch', '', 'The body.', ''].join('\n');

  async function seed(extra: string, rel = FILE): Promise<void> {
    await fs.writeFile(path.join(root, rel), header(extra), 'utf-8');
    await pageVersions.recordVersion(rel, 'create', 'filesystem', undefined, serializer, PATCHES);
  }
  const bytes = (rel = FILE) => fs.readFile(path.join(root, rel), 'utf-8');
  const onDisk = async (rel = FILE) => matter(await bytes(rel)).data as Record<string, unknown>;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-patch-set-state-'));
    db = createTestDb();
    const patchesPages = new MarkdownFileStore({ cwd, dir: 'patches', rootId: PATCHES, kind: 'patches' });
    await patchesPages.ensureRoot();
    root = patchesPages.root;
    serializer = new FileSerializer(patchesPages);
    pageVersions = new FileVersionService(db, serializer);
    service = new PatchService({
      patchesPages,
      patchesWatcher: noopWriter,
      patchesSerializer: serializer,
      pageVersions,
      chatService: {} as ConstructorParameters<typeof PatchService>[0]['chatService'],
      frontmatterIndexer: new PagesFrontmatterIndexer(
        new Map([[PATCHES, patchesPages]]),
        { broadcast: () => {} },
        new Map([[PATCHES, 'patches:changed']]),
      ),
    } as ConstructorParameters<typeof PatchService>[0]);
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-kazdy-zapis-stanu-patcha-zapisuje-w-p] every state write writes `applied` equal to `state == applied` — agent and user channel alike', async () => {
    await seed('state: pending\napplied: false');
    await service.setPatchState({ path: FILE, state: 'applied', changedBy: 'agent' });
    expect(await onDisk()).toMatchObject({ state: 'applied', applied: true });

    for (const state of ['pending', 'rejected', 'applied', 'pending'] as const) {
      await service.setPatchState({ path: FILE, state, changedBy: 'user', ...(state === 'rejected' ? { reason: 'contradicts M10' } : {}) });
      const fm = await onDisk();
      expect(fm.state, state).toBe(state);
      expect(fm.applied, state).toBe(state === 'applied');
    }

    await service.markRejected({ path: FILE, reason: 'contradicts M10' });
    expect(await onDisk()).toMatchObject({ state: 'rejected', applied: false, rejected_reason: 'contradicts M10' });

    // A legacy file without `state`: the first state write adds it with the derived `applied`; `status` stays.
    await seed('status: completed', 'legacy.md');
    await service.setPatchState({ path: 'legacy.md', state: 'applied', changedBy: 'agent' });
    expect(await onDisk('legacy.md')).toMatchObject({ state: 'applied', applied: true, status: 'completed' });
  });

  it('[ac:ac-po-zapisie-stanu-patcha-innego-niz-re] after a state write other than `rejected` the file has no `rejected_reason`', async () => {
    for (const target of ['pending', 'applied'] as const) {
      await seed('state: rejected\napplied: false\nrejected_reason: contradicts M10');
      const res = await service.setPatchState({ path: FILE, state: target, changedBy: 'user' });
      expect(res).toEqual({ state: target, changed: true });
      const fm = await onDisk();
      expect(fm.state).toBe(target);
      expect(Object.prototype.hasOwnProperty.call(fm, 'rejected_reason'), target).toBe(false);
    }
    // A stale reason under `pending` (ignored on read) is removed by the next state write.
    await seed('state: pending\napplied: false\nrejected_reason: old');
    await service.setPatchState({ path: FILE, state: 'applied', changedBy: 'agent' });
    expect(Object.prototype.hasOwnProperty.call(await onDisk(), 'rejected_reason')).toBe(false);
  });

  it('[ac:ac-z-dwoch-rownoleglych-wywolan-mark-pat] of two parallel apply / reject calls on a pending patch, the lock lets exactly one win and the other gets PATCH_TRANSITION_DENIED', async () => {
    for (const order of ['apply-first', 'reject-first'] as const) {
      await seed('state: pending\napplied: false');
      const apply = () => service.setPatchState({ path: FILE, state: 'applied', changedBy: 'agent' });
      const reject = () => service.markRejected({ path: FILE, reason: 'contradicts M10' });
      const results = await Promise.allSettled(order === 'apply-first' ? [apply(), reject()] : [reject(), apply()]);
      expect(results.filter((r) => r.status === 'fulfilled'), order).toHaveLength(1);
      const denied = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(denied, order).toHaveLength(1);
      expect(denied[0]!.reason).toMatchObject({ code: 'PATCH_TRANSITION_DENIED' });
      // The first queued call won; the file carries its state, consistently.
      const fm = await onDisk();
      expect(fm.state, order).toBe(order === 'apply-first' ? 'applied' : 'rejected');
      expect(fm.applied, order).toBe(order === 'apply-first');
    }
  });

  it('[ac:ac-przestawienie-applied-nie-doklada-wpi] a state change adds no file_version row', async () => {
    await seed('state: pending\napplied: false');
    const before = versionRows(db, FILE);
    expect(before).toBe(1);
    await service.setPatchState({ path: FILE, state: 'applied', changedBy: 'agent' });
    await service.setPatchState({ path: FILE, state: 'pending', changedBy: 'user' });
    await service.markRejected({ path: FILE, reason: 'contradicts M10' });
    await service.setPatchState({ path: FILE, state: 'pending', changedBy: 'user' });
    expect(versionRows(db, FILE)).toBe(before);
    expect((await onDisk()).state).toBe('pending');
  });

  it('[entity:mark-patch-applied] [entity:mark-patch-rejected] agent-channel transitions: apply on rejected and reject on applied are PATCH_TRANSITION_DENIED; a repeat is changed: false and writes nothing; an empty reason is INVALID_ARGUMENT', async () => {
    await seed('state: rejected\napplied: false\nrejected_reason: first reason');
    const rejectedBytes = await bytes();
    await expect(service.setPatchState({ path: FILE, state: 'applied', changedBy: 'agent' })).rejects.toMatchObject({
      code: 'PATCH_TRANSITION_DENIED',
    });
    // A repeat keeps the existing reason, answers it, and does not touch the file.
    expect(await service.markRejected({ path: FILE, reason: 'another reason' })).toEqual({
      state: 'rejected',
      changed: false,
      rejectedReason: 'first reason',
    });
    expect(await bytes()).toBe(rejectedBytes);

    await seed('applied: true', 'applied.md');
    const appliedBytes = await bytes('applied.md');
    await expect(service.markRejected({ path: 'applied.md', reason: 'too late' })).rejects.toMatchObject({
      code: 'PATCH_TRANSITION_DENIED',
    });
    expect(await service.setPatchState({ path: 'applied.md', state: 'applied', changedBy: 'agent' })).toEqual({
      state: 'applied',
      changed: false,
    });
    expect(await bytes('applied.md')).toBe(appliedBytes);

    for (const reason of ['', '   ']) {
      await expect(service.markRejected({ path: 'applied.md', reason })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    await expect(service.setPatchState({ path: 'nope.md', state: 'applied' })).rejects.toMatchObject({ code: 'PATCH_NOT_FOUND' });
  });

  it('[section:bjl3jan6] updatePatch validates the header domain fields against the kind contract', async () => {
    await seed('state: pending\napplied: false');
    const current = await service.getPatch(FILE, { full: true });
    const raw = matter(current.content);
    const save = (data: Record<string, unknown>) =>
      service.updateContent({ path: FILE, content: matter.stringify(raw.content, data), expectedHash: current.hash });

    await expect(save({ ...raw.data, state: 'done' })).rejects.toMatchObject({ code: 'INVALID_FIELD_VALUE' });
    await expect(save({ ...raw.data, state: 'rejected', applied: false })).rejects.toMatchObject({ code: 'INVALID_FIELD_VALUE' });
    await expect(save({ ...raw.data, rejected_reason: 'why' })).rejects.toMatchObject({ code: 'INVALID_FIELD_VALUE' });
    // The predecessor alone stays immutable.
    await expect(save({ ...raw.data, applied: true })).rejects.toMatchObject({ code: 'IMMUTABLE_FIELD' });
    // A valid state change gets its derived predecessor.
    await save({ ...raw.data, state: 'applied' });
    expect(await onDisk()).toMatchObject({ state: 'applied', applied: true });

    // rejected → pending with the reason left as it was: the reason is removed (P-W2).
    await seed('state: rejected\napplied: false\nrejected_reason: x');
    const rejected = await service.getPatch(FILE, { full: true });
    const rejectedRaw = matter(rejected.content);
    await service.updateContent({
      path: FILE,
      content: matter.stringify(rejectedRaw.content, { ...rejectedRaw.data, state: 'pending' }),
      expectedHash: rejected.hash,
    });
    const fm = await onDisk();
    expect(fm).toMatchObject({ state: 'pending', applied: false });
    expect(Object.prototype.hasOwnProperty.call(fm, 'rejected_reason')).toBe(false);
  });
});
