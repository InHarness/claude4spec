import { describe, expect, it } from 'vitest';
import {
  SkillRegistry,
  type SkillMetadata,
  type SkillSourceRegistration,
} from './skill-registry.js';

/**
 * The registry rebuilds its views from the registered sources on demand (M37
 * `klj37apv`): a source declaring `changeStamp()` is rebuilt on the first read
 * after its stamp changes, whatever the coalescing window says; a source without
 * one is coalesced by the window alone (`SkillRegistryOptions.rescanTtlMs`). The
 * registry scans no directory of its own — disk pickup of the project's `skills`
 * root is covered in `project-rooted-skills.test.ts`.
 */

function entry(slug: string): SkillMetadata {
  return { slug, title: slug, description: `about ${slug}`, language: 'en', scope: 'writing-style', source: 'project-exposed', path: '' };
}

/** A mutable in-memory source; `stamped` declares `changeStamp()` over its entry list. */
type MutableSource = SkillSourceRegistration & { slugs: string[]; scans: number };

function mutableSource(stamped: boolean): MutableSource {
  const state = { slugs: [] as string[], scans: 0 };
  const src: MutableSource = {
    name: 'mutable',
    source: 'project-exposed',
    scopes: ['writing-style'],
    rank: { 'writing-style': 'project-exposed' },
    writable: false,
    scan: 'live',
    get slugs(): string[] {
      return state.slugs;
    },
    get scans(): number {
      return state.scans;
    },
    list: () => {
      state.scans++;
      return { entries: state.slugs.map(entry), skipped: [] };
    },
    read: () => ({ content: '', files: {} }),
    unresolved: () => [],
    ...(stamped ? { changeStamp: (): string => state.slugs.join('|') } : {}),
  };
  return src;
}

describe('SkillRegistry — on-demand rebuild from its sources', () => {
  it('sees a change a stamping source reports on the next read, inside a long coalescing window', () => {
    const registry = SkillRegistry.load({ rescanTtlMs: 60_000 });
    const src = mutableSource(true);
    registry.registerSource(src);
    expect(registry.has('terse')).toBe(false);

    src.slugs.push('terse');
    expect(registry.has('terse')).toBe(true);
    expect(registry.listSelectable().map((s) => s.slug)).toEqual(['terse']);

    src.slugs.length = 0;
    expect(registry.has('terse')).toBe(false);
  });

  it('coalesces a burst of reads of a source without changeStamp within the window', () => {
    const registry = SkillRegistry.load({ rescanTtlMs: 60_000 });
    const src = mutableSource(false);
    registry.registerSource(src);
    expect(registry.has('terse')).toBe(false);
    const scansAfterFirstRead = src.scans;

    src.slugs.push('terse');
    expect(registry.has('terse')).toBe(false); // coalesced — still serving the last rebuild
    expect(registry.listSelectable()).toHaveLength(0);
    expect(src.scans).toBe(scansAfterFirstRead);
  });

  it('rescanTtlMs: 0 rebuilds on every read', () => {
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    const src = mutableSource(false);
    registry.registerSource(src);
    expect(registry.has('terse')).toBe(false);

    src.slugs.push('terse');
    expect(registry.has('terse')).toBe(true);
  });

  it('a registration change is seen by the next read, whatever the window', () => {
    const registry = SkillRegistry.load({ rescanTtlMs: 60_000 });
    expect(registry.has('terse')).toBe(false);
    const src = mutableSource(false);
    src.slugs.push('terse');
    registry.registerSource(src);
    expect(registry.has('terse')).toBe(true);
    registry.unregisterSource('mutable');
    expect(registry.has('terse')).toBe(false);
  });
});
