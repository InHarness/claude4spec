import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { patchFileName, patchTimestamp, randomPatchSuffix, writePatchFs } from './create-patch.js';
import { BriefFsError } from './types.js';

describe('writePatchFs', () => {
  let dir: string;
  let patchesDirAbs: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-patch-'));
    patchesDirAbs = path.join(dir, 'patches');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-plik-patcha-frontmatter-type-patch-br] writes a patch file with `release` in the frontmatter, the release-slug + desc + marker name, and the body header', async () => {
    const result = await writePatchFs({
      patchesDirAbs,
      release: '0.2.13',
      desc: 'Missing X detail',
      kind: 'missing',
      body: 'Explanation of the gap.',
      createdBy: 'claude-code',
      now: new Date('2026-08-21T10:15:00.123Z'),
      randomSuffix: () => 'k3x9',
    });

    expect(result.path).toBe('0-2-13-missing-x-detail-20260821t101500z-k3x9.md');
    const written = fs.readFileSync(path.join(patchesDirAbs, result.path), 'utf8');
    const parsed = matter(written);
    expect(parsed.data).toMatchObject({
      type: 'patch',
      release: '0.2.13',
      patch_kind: 'missing',
      created_by: 'claude-code',
      state: 'pending',
      applied: false,
    });
    expect(parsed.data).not.toHaveProperty('brief');
    expect(typeof parsed.data.created_at).toBe('string');
    expect(parsed.content).toContain('# Patch — Missing X detail');
    expect(parsed.content).toContain('Explanation of the gap.');
  });

  it('[ac:ac-plik-patcha-zapisany-przez-create-pat] the frontmatter carries no field naming a project of origin', async () => {
    const { path: p } = await writePatchFs({ patchesDirAbs, release: '1.0', desc: 'd', kind: 'drift', body: 'b', createdBy: 'builder' });
    const data = matter(fs.readFileSync(path.join(patchesDirAbs, p), 'utf8')).data;
    expect(Object.keys(data).sort()).toEqual(['applied', 'created_at', 'created_by', 'patch_kind', 'release', 'state', 'type']);
  });

  it('[ac:ac-plik-patcha-frontmatter-type-patch-br] P-U4: the new header carries type, release, patch_kind and state: pending, with applied: false right after state as its derived predecessor', async () => {
    const { path: p } = await writePatchFs({ patchesDirAbs, release: '2.2.47', desc: 'state header', kind: 'clarification', body: 'b', createdBy: 'rest' });
    const written = fs.readFileSync(path.join(patchesDirAbs, p), 'utf8');
    const data = matter(written).data;
    expect(data).toMatchObject({ type: 'patch', release: '2.2.47', patch_kind: 'clarification', state: 'pending', applied: false });
    expect(data).not.toHaveProperty('rejected_reason');
    expect(data).not.toHaveProperty('status');
    // State first, `applied` after it.
    expect(written).toMatch(/\nstate: pending\napplied: false\n/);
  });

  it('[ac:ac-dwa-zgloszenia-create-patch-z-tym-sam] two filings with the same release and desc give two files with different names', async () => {
    const at = new Date('2026-08-21T10:15:00Z');
    const a = await writePatchFs({ patchesDirAbs, release: '1.0', desc: 'same', kind: 'drift', body: 'b', createdBy: 't', now: at });
    const b = await writePatchFs({ patchesDirAbs, release: '1.0', desc: 'same', kind: 'drift', body: 'b', createdBy: 't', now: at });
    expect(a.path).not.toBe(b.path);
    expect(fs.readdirSync(patchesDirAbs)).toHaveLength(2);
  });

  it('[ac:ac-brak-katalogu-patchesdir-nie-jest-ble] creates patchesDir lazily when it does not exist yet', async () => {
    expect(fs.existsSync(patchesDirAbs)).toBe(false);
    await writePatchFs({ patchesDirAbs, release: '1.0', desc: 'lazy mkdir', kind: 'drift', body: 'body', createdBy: 'test' });
    expect(fs.existsSync(patchesDirAbs)).toBe(true);
  });

  it('throws PATCH_WRITE_FAILED when patchesDir is read-only', async () => {
    if (process.platform === 'win32') return; // chmod semantics differ; skip
    fs.mkdirSync(patchesDirAbs, { recursive: true });
    fs.chmodSync(patchesDirAbs, 0o400);
    try {
      await expect(
        writePatchFs({ patchesDirAbs, release: '1.0', desc: 'readonly', kind: 'drift', body: 'body', createdBy: 'test' }),
      ).rejects.toThrow(BriefFsError);
    } finally {
      fs.chmodSync(patchesDirAbs, 0o700);
    }
  });
});

describe('patch file name (M23 hshupdgo)', () => {
  it('marker: the UTC moment to the second, lowercase', () => {
    expect(patchTimestamp(new Date('2026-12-06T16:30:18.904Z'))).toBe('20261206t163018z');
  });

  it('suffix: four characters of [a-z0-9]', () => {
    for (let i = 0; i < 50; i++) expect(randomPatchSuffix()).toMatch(/^[a-z0-9]{4}$/);
  });

  it('{release-slug}-{slugify(desc)}-{marker}.md', () => {
    expect(patchFileName('2.1.120', 'Brak path w get_brief', new Date('2026-08-21T10:15:00Z'), 'ab12')).toBe(
      '2-1-120-brak-path-w-get-brief-20260821t101500z-ab12.md',
    );
  });
});
