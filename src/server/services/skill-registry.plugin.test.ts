import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry, SUPPORTED_SKILL_COMPAT_VERSION } from './skill-registry.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';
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

/** Write a SKILL.md package dir under the project's `skills` root `root`; returns the root dir. */
function writeSkill(
  root: string,
  slug: string,
  title: string,
  scope: 'writing-style' | 'contextual' = 'writing-style',
): string {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${title}\ndescription: from disk\nlanguage: en\nscope: ${scope}\n---\nbody from disk\n`,
  );
  return root;
}

/** The registry with the `project-rooted` source over `skillsRoot` registered (M52). */
function loadRooted(skillsRoot: string): SkillRegistry {
  const registry = SkillRegistry.load();
  registry.registerSource(new ProjectRootedSkillSource(skillsRoot));
  return registry;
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
    const registry = SkillRegistry.load();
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

  it('a project-rooted style wins over a same-slug plugin style', () => {
    const skillsRoot = writeSkill(path.join(tmp, 'skills'), 'terse', 'Project Terse');
    const registry = loadRooted(skillsRoot);
    registry.addPluginStyle(style({ title: 'Plugin Terse' }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.source).toBe('project-rooted');
    expect(meta?.title).toBe('Project Terse');
    // Resolve reads the file on disk, not the plugin content.
    expect(registry.resolve('terse').content).toContain('body from disk');
  });

  /**
   * `plugin` is the LAST rung of the writing-style chain: either a higher source
   * claims the slug and wins, or nothing does and the contribution stands unopposed.
   */
  it('stands unopposed when no project-rooted package claims the slug', () => {
    const registry = loadRooted(path.join(tmp, 'empty'));
    registry.addPluginStyle(style({ title: 'Plugin Terse', content: '# plugin body' }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.source).toBe('plugin');
    expect(meta?.title).toBe('Plugin Terse');
    expect(registry.resolve('terse').content).toBe('# plugin body');
  });

  it('first plugin wins among plugins for the same slug', () => {
    const registry = SkillRegistry.load();
    registry.addPluginStyle(style({ title: 'First', compatVersion: 1 }));
    registry.addPluginStyle(style({ title: 'Second', compatVersion: 2 }));

    const meta = registry.listSelectable().find((s) => s.slug === 'terse');
    expect(meta?.title).toBe('First');
    expect(meta?.compatVersion).toBe(1);
  });

  /**
   * M37 r23brl2y — "compatVersion above supported → warn + skip" is enforced only
   * by the source reading a `SKILL.md` header from disk (`project-rooted`). A
   * `plugin` entry arrives with its package, whose compatibility the loader's
   * `hostApiVersion` gate decides, so the same out-of-range `compatVersion` that
   * skips a disk entry is admitted here.
   */
  it('[section:r23brl2y] a plugin entry with compatVersion above SUPPORTED_SKILL_COMPAT_VERSION is admitted, while the same compatVersion on disk (project-rooted) is skipped', () => {
    const future = SUPPORTED_SKILL_COMPAT_VERSION + 1;
    const skillsRoot = path.join(tmp, 'skills');
    const dir = path.join(skillsRoot, 'disk-future');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\ntitle: Disk Future\ndescription: from disk\ncompatVersion: ${future}\nlanguage: en\nscope: writing-style\n---\nbody\n`,
    );
    const registry = loadRooted(skillsRoot);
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
    const skillsRoot = path.join(tmp, 'skills');
    for (const [slug, extra] of [
      ['no-compat', ''],
      ['stray-version', 'version: 99\n'],
      ['compat-one', `compatVersion: ${SUPPORTED_SKILL_COMPAT_VERSION}\n`],
    ] as const) {
      const dir = path.join(skillsRoot, slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\ntitle: ${slug}\ndescription: from disk\n${extra}language: en\nscope: writing-style\n---\nbody\n`,
      );
    }
    const registry = loadRooted(skillsRoot);

    expect(registry.has('no-compat')).toBe(true);
    expect(registry.list().find((m) => m.slug === 'no-compat')?.compatVersion).toBeUndefined();
    expect(registry.has('stray-version')).toBe(true);
    expect(registry.list().find((m) => m.slug === 'stray-version')).not.toHaveProperty('version');
    expect(registry.list().find((m) => m.slug === 'compat-one')?.compatVersion).toBe(SUPPORTED_SKILL_COMPAT_VERSION);
  });

  it('isSelectable recognises a plugin style', () => {
    const registry = SkillRegistry.load();
    registry.addPluginStyle(style());
    expect(registry.isSelectable('terse')).toBe(true);
  });

  /**
   * `contextual` chain: `plugin` > `project-rooted` (M37 `aw9kcadc`) — a project's
   * contextual package cannot take the slot of a plugin's contextual contribution.
   */
  it('a contextual contribution outranks a same-slug contextual package of the project', () => {
    const skillsRoot = writeSkill(path.join(tmp, 'skills'), 'terse', 'Ctx', 'contextual');
    const registry = loadRooted(skillsRoot);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse' }), scope: 'contextual' });

    const meta = registry.resolve('terse').metadata;
    expect(meta.source).toBe('plugin');
    expect(meta.title).toBe('Plugin Terse');
    // Still contextual, so still not offered in the writing-style selector.
    expect(meta.scope).toBe('contextual');
    expect(registry.isSelectable('terse')).toBe(false);
  });

  /**
   * 2.1.9 (M37 `aw9kcadc`): a slug collision ACROSS scopes goes to the `contextual`
   * entry, and the writing style is skipped with a warning.
   */
  it('a contextual contribution wins a cross-scope collision with a project-rooted writing style', () => {
    const skillsRoot = writeSkill(path.join(tmp, 'skills'), 'terse', 'Disk Terse', 'writing-style');
    const registry = loadRooted(skillsRoot);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse' }), scope: 'contextual' });

    expect(registry.resolve('terse').metadata).toMatchObject({ source: 'plugin', scope: 'contextual' });
    expect(registry.isSelectable('terse')).toBe(false);
    expect(registry.listSelectable().map((s) => s.slug)).not.toContain('terse');
    // `list()` does not deduplicate: both entries are there, differing in `source`.
    expect(registry.list().filter((s) => s.slug === 'terse').map((s) => s.source)).toEqual(['plugin', 'project-rooted']);
  });

  it('a same-slug project-rooted style loses its body to the contextual contribution', () => {
    const skillsRoot = writeSkill(path.join(tmp, 'skills'), 'terse', 'Project Terse');
    const registry = loadRooted(skillsRoot);
    registry.addPluginSkill({ ...style({ title: 'Plugin Terse', content: 'PLUGIN BODY' }), scope: 'contextual' });

    expect(registry.resolve('terse').metadata.source).toBe('plugin');
    expect(registry.resolve('terse').content).toBe('PLUGIN BODY');
  });
});
