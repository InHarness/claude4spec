import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry, SUPPORTED_SKILL_COMPAT_VERSION, type SkillRoot } from './skill-registry.js';
import type { WritingStyleContribution } from '../../shared/plugin-host/manifest.js';

function style(over: Partial<WritingStyleContribution> = {}): WritingStyleContribution {
  return {
    slug: 'terse',
    title: 'Terse',
    description: 'Short and punchy',
    language: 'en',
    content: '# Terse\nBe brief.',
    ...over,
  };
}

/** Write a SKILL.md skill dir under `root` and return the root spec. */
function writeSkill(
  root: string,
  slug: string,
  source: SkillRoot['source'],
  title: string,
  scope: 'writing-style' | 'contextual' = 'writing-style',
): SkillRoot {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${title}\ndescription: from ${source}\nlanguage: en\nscope: ${scope}\n---\nbody from ${source}\n`,
  );
  return { dir: root, source };
}

describe('SkillRegistry — plugin writing styles (M15 phase 2)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('registers a plugin style as source "plugin" and resolves its inline body', () => {
    const registry = SkillRegistry.load([]);
    registry.addPluginStyle(style({ content: '# Terse\nBe brief.', files: { 'examples/a.md': 'x' } }));

    const sel = registry.listSelectable();
    expect(sel).toHaveLength(1);
    expect(sel[0]).toMatchObject({ slug: 'terse', source: 'plugin', scope: 'writing-style' });

    const resolved = registry.resolve('terse');
    expect(resolved.content).toBe('# Terse\nBe brief.');
    // 0.2.36: a contribution's `Record<path, string>` is widened on ingest into the
    // metric-carrying record `load_skill_file`'s manifest is built from. Contributed
    // files are text by construction — they are strings in a JS module.
    expect(resolved.files).toEqual({
      'examples/a.md': { path: 'examples/a.md', bytes: 1, lines: 1, isText: true, content: 'x' },
    });
  });

  it('a user style (project/global) wins over a same-slug plugin style', () => {
    const userRoot = writeSkill(path.join(tmp, 'user'), 'terse', 'user', 'User Terse');
    const registry = SkillRegistry.load([userRoot]);
    registry.addPluginStyle(style({ title: 'Plugin Terse' }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.source).toBe('user');
    expect(meta?.title).toBe('User Terse');
    // Resolve reads the FS body, not the plugin content.
    expect(registry.resolve('terse').content).toContain('body from user');
  });

  /**
   * 0.2.66 — `plugin` is the LAST rung, so this test asserts the opposite of what it
   * used to. There is no class beneath a contribution for it to override any more:
   * either a file on disk claims the slug and wins, or nothing does and the
   * contribution stands unopposed.
   */
  it('stands unopposed when no FS root claims the slug', () => {
    const registry = SkillRegistry.load([{ dir: path.join(tmp, 'empty'), source: 'user' }]);
    registry.addPluginStyle(style({ title: 'Plugin Terse', content: '# plugin body' }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.source).toBe('plugin');
    expect(meta?.title).toBe('Plugin Terse');
    expect(registry.resolve('terse').content).toBe('# plugin body');
  });

  it('first plugin wins among plugins for the same slug', () => {
    const registry = SkillRegistry.load([]);
    registry.addPluginStyle(style({ title: 'First', compatVersion: 1 }));
    registry.addPluginStyle(style({ title: 'Second', compatVersion: 2 }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.title).toBe('First');
    expect(meta?.compatVersion).toBe(1);
  });

  /**
   * M37 r23brl2y — "compatVersion above supported → warn + skip" is enforced only
   * by sources reading a `SKILL.md` header from disk. A `plugin` entry arrives with
   * its package, whose compatibility the loader's `hostApiVersion` gate decides, so
   * the same out-of-range `compatVersion` that skips a disk entry is admitted here.
   */
  it('[section:r23brl2y] a plugin entry with compatVersion above SUPPORTED_SKILL_COMPAT_VERSION is admitted, while the same compatVersion on disk (user) is skipped', () => {
    const future = SUPPORTED_SKILL_COMPAT_VERSION + 1;
    const userRoot = path.join(tmp, 'user');
    const dir = path.join(userRoot, 'disk-future');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\ntitle: Disk Future\ndescription: from disk\ncompatVersion: ${future}\nlanguage: en\nscope: writing-style\n---\nbody\n`,
    );
    const registry = SkillRegistry.load([{ dir: userRoot, source: 'user' }]);
    registry.addPluginStyle(style({ slug: 'plugin-future', compatVersion: future }));
    registry.addPluginSkill({ ...style({ slug: 'plugin-future-ctx', compatVersion: future }), scope: 'contextual' });

    const slugs = registry.list().map((m) => m.slug);
    expect(slugs).toContain('plugin-future');
    expect(slugs).toContain('plugin-future-ctx');
    expect(registry.list().find((m) => m.slug === 'plugin-future')?.compatVersion).toBe(future);
    expect(registry.has('plugin-future')).toBe(true);
    expect(registry.resolve('plugin-future').content).toBe('# Terse\nBe brief.');
    // The disk source keeps its gate.
    expect(slugs).not.toContain('disk-future');
    expect(registry.has('disk-future')).toBe(false);
  });

  it('[section:2k3yrou1] a disk header without compatVersion is admitted unchecked, and a stray `version` is ignored', () => {
    const userRoot = path.join(tmp, 'user');
    for (const [slug, extra] of [
      ['no-compat', ''],
      ['stray-version', 'version: 99\n'],
      ['compat-one', `compatVersion: ${SUPPORTED_SKILL_COMPAT_VERSION}\n`],
    ] as const) {
      const dir = path.join(userRoot, slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\ntitle: ${slug}\ndescription: from disk\n${extra}language: en\nscope: writing-style\n---\nbody\n`,
      );
    }
    const registry = SkillRegistry.load([{ dir: userRoot, source: 'user' }]);

    expect(registry.has('no-compat')).toBe(true);
    expect(registry.list().find((m) => m.slug === 'no-compat')?.compatVersion).toBeUndefined();
    expect(registry.has('stray-version')).toBe(true);
    expect(registry.list().find((m) => m.slug === 'stray-version')).not.toHaveProperty('version');
    expect(registry.list().find((m) => m.slug === 'compat-one')?.compatVersion).toBe(SUPPORTED_SKILL_COMPAT_VERSION);
  });

  it('isSelectable recognises a plugin style', () => {
    const registry = SkillRegistry.load([]);
    registry.addPluginStyle(style());
    expect(registry.isSelectable('terse')).toBe(true);
  });

  /**
   * The scope-reclassification collision this pair used to guard is now UNREACHABLE
   * rather than refused, so what is asserted is the two rules that closed it off.
   *
   * First: an FS root cannot hold a contextual skill at all, so a contribution can
   * never land on a contextual incumbent. Second: a writing-style incumbent on disk
   * outranks the contribution outright, whatever scope the contribution declares —
   * which is what keeps a project from losing its selected style to a plugin it
   * merely installed.
   */
  it('cannot collide with a contextual skill on disk, an FS root being unable to hold one', () => {
    const fsRoot = writeSkill(path.join(tmp, 'styles'), 'terse', 'user', 'Ctx', 'contextual');
    const registry = SkillRegistry.load([fsRoot]);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse' }), scope: 'contextual' });

    const meta = registry.list().find((s) => s.slug === 'terse');
    expect(meta?.source).toBe('plugin');
    expect(meta?.title).toBe('Plugin Terse');
    // Still contextual, so still not offered in the writing-style selector.
    expect(meta?.scope).toBe('contextual');
    expect(registry.isSelectable('terse')).toBe(false);
  });

  /**
   * 2.1.9 (M37 `aw9kcadc`) reverses the two cases below: a slug collision ACROSS
   * scopes goes to the `contextual` entry, and the writing style is skipped with a
   * warning. Before, an FS-root style outranked any plugin push of either scope.
   */
  it('a contextual contribution wins a cross-scope collision with an FS-root writing style', () => {
    const fsRoot = writeSkill(path.join(tmp, 'styles'), 'terse', 'user', 'Disk Terse', 'writing-style');
    const registry = SkillRegistry.load([fsRoot]);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse' }), scope: 'contextual' });

    expect(registry.resolve('terse').metadata).toMatchObject({ source: 'plugin', scope: 'contextual' });
    expect(registry.isSelectable('terse')).toBe(false);
    expect(registry.listSelectable().map((s) => s.slug)).not.toContain('terse');
    // `list()` does not deduplicate: both entries are there, differing in `source`.
    expect(registry.list().filter((s) => s.slug === 'terse').map((s) => s.source)).toEqual(['user', 'plugin']);
  });

  it('a same-slug user style loses its body to the contextual contribution', () => {
    const userRoot = writeSkill(path.join(tmp, 'user'), 'terse', 'user', 'User Terse');
    const registry = SkillRegistry.load([userRoot]);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse', content: 'PLUGIN BODY' }), scope: 'contextual' });

    expect(registry.resolve('terse').metadata.source).toBe('plugin');
    expect(registry.resolve('terse').content).toBe('PLUGIN BODY');
  });
});
