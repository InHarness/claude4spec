import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { PatchService, resolvePatchHeader } from './patch.js';
import { hashContent } from './artifact-content.js';
import { systemRootId } from '../../shared/root-kinds.js';
import type { PatchFrontmatter } from '../../shared/entities.js';

/**
 * 2.2.47 (brief §1.2, §1.4; M23 `m23fmt01`, `m23brsv01`, `m23edg01`) — the patch
 * state is RESOLVED on every read: `listPatches` (filter, row `state`, row
 * `frontmatter`) and `getPatch` (full and operation projection), through the
 * shared resolver of the `patches` header contract. No on-disk migration: a
 * read leaves the file and its hash untouched.
 */

const PATCHES = systemRootId('patches');

const HEADERS: Record<string, string> = {
  // P-R1: `applied: true`, no `state`.
  'r1-applied-no-state.md': 'applied: true\n',
  // P-R2: `state: pending` + `applied: true`.
  'r2-pending-applied-true.md': 'state: pending\napplied: true\n',
  // P-R3: `state: applied` + `applied: false`.
  'r3-applied-applied-false.md': 'state: applied\napplied: false\n',
  // P-R4: `state: rejected` + `applied: false`.
  'r4-rejected.md': 'state: rejected\napplied: false\nrejected_reason: contradicts m10\n',
  // P-R5: `state` outside the domain, no `applied: true`.
  'r5-typo.md': 'state: rejectd\napplied: false\n',
  'r5-typo-no-applied.md': 'state: done\n',
  // P-U2: legacy `status`, no `state` / `applied`.
  'u2-awaiting.md': 'status: awaiting\n',
  'u2-completed.md': 'status: completed\n',
  // Neither field.
  'bare.md': '',
  // `rejected` without a reason; a reason under another state.
  'rej-no-reason.md': 'state: rejected\napplied: false\n',
  'stale-reason.md': 'state: pending\napplied: false\nrejected_reason: old\n',
};

const EXPECTED: Record<string, 'pending' | 'applied' | 'rejected'> = {
  'r1-applied-no-state.md': 'applied',
  'r2-pending-applied-true.md': 'applied',
  'r3-applied-applied-false.md': 'pending',
  'r4-rejected.md': 'rejected',
  'r5-typo.md': 'pending',
  'r5-typo-no-applied.md': 'pending',
  'u2-awaiting.md': 'pending',
  'u2-completed.md': 'pending',
  'bare.md': 'pending',
  'rej-no-reason.md': 'rejected',
  'stale-reason.md': 'pending',
};

let dir: string;
let service: PatchService;

const fileOf = (rel: string, extra: string) =>
  `---\ntype: patch\nrelease: r1\npatch_kind: drift\ncreated_at: '2026-01-${String(Object.keys(HEADERS).indexOf(rel) + 1).padStart(2, '0')}T00:00:00.000Z'\ncreated_by: agent\n${extra}---\n\n# ${rel}\n\nbody line\n`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-state-read-'));
  for (const [rel, extra] of Object.entries(HEADERS)) fs.writeFileSync(path.join(dir, rel), fileOf(rel, extra), 'utf8');
  const records = () =>
    Object.keys(HEADERS)
      .map((rel) => ({ rootId: PATCHES, path: rel, frontmatter: matter(fs.readFileSync(path.join(dir, rel), 'utf8')).data }))
      .sort((a, b) => a.path.localeCompare(b.path));
  service = new PatchService({
    patchesPages: { rootId: PATCHES, root: dir, exists: async (rel: string) => fs.existsSync(path.join(dir, rel)) },
    frontmatterIndexer: {
      findByFrontmatterType: (type: string) => records().filter((r) => r.frontmatter.type === type),
    },
    pageVersions: { getLatestForPath: () => null },
    chatService: { threadCountForPatch: () => 0 },
    releaseNames: () => new Set(['r1']),
  } as unknown as ConstructorParameters<typeof PatchService>[0]);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const listed = (state?: 'pending' | 'applied' | 'rejected') =>
  service.listPatches(state ? { state } : {}).map((p) => p.path);

async function expectResolved(rel: string, state: 'pending' | 'applied' | 'rejected') {
  const before = fs.readFileSync(path.join(dir, rel), 'utf8');
  // List: the row's state, its frontmatter, and the filter.
  const row = service.listPatches().find((p) => p.path === rel)!;
  expect(row.state).toBe(state);
  expect(row.frontmatter.state).toBe(state);
  expect(listed(state)).toContain(rel);
  for (const other of ['pending', 'applied', 'rejected'] as const) {
    if (other !== state) expect(listed(other)).not.toContain(rel);
  }
  // Detail: the writer-shaped full read and the operation projection.
  const full = await service.getPatch(rel, { full: true });
  expect(full.frontmatter.state).toBe(state);
  const read = await service.getPatch(rel);
  expect(read.frontmatter.state).toBe(state);
  // No migration: the file and its hash are as they were.
  const after = fs.readFileSync(path.join(dir, rel), 'utf8');
  expect(after).toBe(before);
  expect(full.hash).toBe(hashContent(before));
  expect(read.hash).toBe(hashContent(before));
}

describe('PatchService — resolved state on read (2.2.47, brief §1.2)', () => {
  it('[ac:ac-patch-z-applied-true-i-bez-pola-state] a patch with applied: true and no state reads as applied', async () => {
    await expectResolved('r1-applied-no-state.md', 'applied');
  });

  it('[ac:ac-patch-ze-state-pending-i-applied-true] a patch with state: pending and applied: true reads as applied', async () => {
    await expectResolved('r2-pending-applied-true.md', 'applied');
  });

  it('[ac:ac-patch-ze-state-applied-i-applied-fals] a patch with state: applied and applied: false reads as pending', async () => {
    await expectResolved('r3-applied-applied-false.md', 'pending');
  });

  it('[ac:ac-patch-ze-state-rejected-i-applied-fal] a patch with state: rejected and applied: false reads as rejected, with its reason', async () => {
    await expectResolved('r4-rejected.md', 'rejected');
    const row = service.listPatches({ state: 'rejected' }).find((p) => p.path === 'r4-rejected.md')!;
    expect(row.rejectedReason).toBe('contradicts m10');
    expect((await service.getPatch('r4-rejected.md', { full: true })).frontmatter.rejected_reason).toBe('contradicts m10');
  });

  it('[ac:ac-patch-ze-state-spoza-dziedziny-pendin] a patch with a state outside the domain and no applied: true reads as pending', async () => {
    await expectResolved('r5-typo.md', 'pending');
    await expectResolved('r5-typo-no-applied.md', 'pending');
  });

  it('[ac:ac-patch-z-legacy-polem-status-awaiting] a legacy patch with status: awaiting|completed and no state/applied reads as pending, even completed; status stays in the file, not reinterpreted', async () => {
    await expectResolved('u2-awaiting.md', 'pending');
    await expectResolved('u2-completed.md', 'pending');
    const full = await service.getPatch('u2-completed.md', { full: true });
    expect(full.frontmatter.status).toBe('completed');
    expect(full.frontmatter).not.toHaveProperty('applied');
    expect(fs.readFileSync(path.join(dir, 'u2-completed.md'), 'utf8')).toMatch(/^status: completed$/m);
    expect(fs.readFileSync(path.join(dir, 'u2-completed.md'), 'utf8')).not.toMatch(/^state:/m);
  });

  it('[section:m23edg01] a patch with neither field reads as pending; rejected without a reason reads rejected with an empty reason; a reason under another state is ignored on read', async () => {
    await expectResolved('bare.md', 'pending');
    await expectResolved('rej-no-reason.md', 'rejected');
    const rejected = service.listPatches().find((p) => p.path === 'rej-no-reason.md')!;
    expect(rejected.rejectedReason).toBe('');
    await expectResolved('stale-reason.md', 'pending');
    const stale = service.listPatches().find((p) => p.path === 'stale-reason.md')!;
    expect(stale).not.toHaveProperty('rejectedReason');
    expect(stale.frontmatter).not.toHaveProperty('rejected_reason');
    expect((await service.getPatch('stale-reason.md', { full: true })).frontmatter).not.toHaveProperty('rejected_reason');
    // Ignored on read only: the key is still in the file.
    expect(fs.readFileSync(path.join(dir, 'stale-reason.md'), 'utf8')).toMatch(/^rejected_reason: old$/m);
  });

  it('[section:m23brsv01] listPatches({ state }) filters only on the resolved state; rows carry `state`, never `applied`; order and the unknown-release empty list are unchanged', () => {
    const all = service.listPatches();
    for (const row of all) {
      expect(row.state).toBe(EXPECTED[row.path]);
      expect(row).not.toHaveProperty('applied');
      if (row.state !== 'rejected') expect(row).not.toHaveProperty('rejectedReason');
    }
    // created_at ascending (the files are dated in HEADERS order).
    expect(all.map((p) => p.path)).toEqual(Object.keys(HEADERS));
    expect(listed('applied')).toEqual(['r1-applied-no-state.md', 'r2-pending-applied-true.md']);
    expect(listed('rejected')).toEqual(['r4-rejected.md', 'rej-no-reason.md']);
    expect(listed('pending')).toEqual(
      Object.keys(HEADERS).filter((rel) => EXPECTED[rel] === 'pending'),
    );
    expect(service.listPatches({ release: 'nope' })).toEqual([]);
    expect(service.listPatches({ release: 'nope', state: 'pending' })).toEqual([]);
  });

  it('resolvePatchHeader does not modify its input', () => {
    const fm = { type: 'patch', state: 'pending', applied: true, rejected_reason: 'x' } as unknown as PatchFrontmatter;
    const copy = { ...fm };
    expect(resolvePatchHeader(fm)).toMatchObject({ state: 'applied', applied: true });
    expect(resolvePatchHeader(fm)).not.toHaveProperty('rejected_reason');
    expect(fm).toEqual(copy);
  });
});
