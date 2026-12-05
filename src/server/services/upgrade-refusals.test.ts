import { describe, expect, it } from 'vitest';
import { UpgradeRefusalRegistry, refusalKey, type UpgradeRefusalEntry } from './upgrade-refusals.js';

/**
 * 2.1.118 (M29 `ou3zx7q8`) — the register's own rules: one entry per file, a
 * hit only under the exact key, a new key replaces the entry.
 */
const entry = (slug: string): UpgradeRefusalEntry => ({
  type: 'ac',
  slug,
  path: `ac/${slug}.json`,
  from: 2,
  to: 3,
  step: { from: 2, to: 3 },
  reason: 'too long',
});
const chain = { type: 'ac', payloadVersion: 3, packageVersion: '1.0.0' };

describe('UpgradeRefusalRegistry', () => {
  it('hits only under the same path, fingerprint and chain identity', () => {
    const reg = new UpgradeRefusalRegistry();
    const key = refusalKey('ac/a.json', 'h1', chain);
    expect(reg.record('ac/a.json', key, entry('a'))).toBe(true);

    expect(reg.lookup('ac/a.json', key)).toEqual(entry('a'));
    expect(reg.lookup('ac/a.json', refusalKey('ac/a.json', 'h2', chain))).toBeNull();
    expect(reg.lookup('ac/a.json', refusalKey('ac/a.json', 'h1', { ...chain, payloadVersion: 4 }))).toBeNull();
    expect(reg.lookup('ac/a.json', refusalKey('ac/a.json', 'h1', { ...chain, packageVersion: '1.0.1' }))).toBeNull();
  });

  it('keeps one entry per file: the same key is not new, another key replaces it', () => {
    const reg = new UpgradeRefusalRegistry();
    const k1 = refusalKey('ac/a.json', 'h1', chain);
    const k2 = refusalKey('ac/a.json', 'h2', chain);
    reg.record('ac/a.json', k1, entry('a'));
    expect(reg.record('ac/a.json', k1, entry('a'))).toBe(false);
    expect(reg.record('ac/a.json', k2, entry('a'))).toBe(true);
    expect(reg.size).toBe(1);
  });

  it('forgets a removed file, and sweeps the files a rebuild did not meet', () => {
    const reg = new UpgradeRefusalRegistry();
    reg.record('ac/a.json', 'k', entry('a'));
    reg.record('ac/b.json', 'k', entry('b'));
    reg.record('ac/c.json', 'k', entry('c'));
    expect(reg.forget('ac/a.json')).toBe(true);
    reg.retainOnly(new Set(['ac/c.json']));
    expect(reg.list().map((e) => e.slug)).toEqual(['c']);
  });

  it('expires an entry whose file no longer holds the refused content, or is gone', () => {
    const reg = new UpgradeRefusalRegistry();
    reg.record('ac/same.json', refusalKey('ac/same.json', 'h1', chain), entry('same'), 'h1');
    reg.record('ac/rewritten.json', refusalKey('ac/rewritten.json', 'h1', chain), entry('rewritten'), 'h1');
    reg.record('ac/gone.json', refusalKey('ac/gone.json', 'h1', chain), entry('gone'), 'h1');
    reg.record('ac/unreadable.json', refusalKey('ac/unreadable.json', 'h1', chain), entry('unreadable'), 'h1');
    const now: Record<string, string | null> = { same: 'h1', rewritten: 'h2', gone: null };

    reg.expireChanged((e) => {
      if (e.slug === 'unreadable') throw new Error('EACCES');
      return now[e.slug] ?? null;
    });

    expect(reg.list().map((e) => e.slug)).toEqual(['same', 'unreadable']);
  });
});
