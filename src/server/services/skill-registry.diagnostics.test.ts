import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry } from './skill-registry.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';

/** Write a SKILL.md into the project's `skills` root with arbitrary frontmatter overrides; returns the root dir. */
function writeSkill(
  root: string,
  slug: string,
  fm: { title?: string; description?: string; compatVersion?: number; language?: string; scope?: string } = {},
): string {
  const f = { title: slug, description: `from ${slug}`, language: 'en', scope: 'writing-style', ...fm };
  const compatLine = f.compatVersion !== undefined ? `compatVersion: ${f.compatVersion}\n` : '';
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${f.title}\ndescription: ${f.description}\n${compatLine}language: ${f.language}\nscope: ${f.scope}\n---\nbody\n`,
  );
  return root;
}

/** The registry with the `project-rooted` source over `skillsRoot` registered (M52). */
function loadRooted(skillsRoot: string): SkillRegistry {
  const registry = SkillRegistry.load();
  registry.registerSource(new ProjectRootedSkillSource(skillsRoot));
  return registry;
}

describe('SkillRegistry — unselectableReason diagnostics', () => {
  let tmp: string;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-diag-'));
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[section:r23brl2y] explains a compatVersion-skip: skill on disk but compatVersion > supported', () => {
    const root = writeSkill(path.join(tmp, 'skills'), 'ws-future', { compatVersion: 2 });
    const registry = loadRooted(root);

    // Skipped at scan time — never registered, never selectable.
    expect(registry.has('ws-future')).toBe(false);
    expect(registry.isSelectable('ws-future')).toBe(false);
    expect(registry.listSelectable().some((s) => s.slug === 'ws-future')).toBe(false);

    // ...but the reason names the version mismatch instead of just listing alternatives.
    const reason = registry.unselectableReason('ws-future');
    expect(reason).toContain('found on disk but skipped');
    expect(reason).toContain('compatVersion 2 > supported 1');
  });

  it('a contextual package of the project is in the registry, but no selectable style', () => {
    const root = writeSkill(path.join(tmp, 'skills'), 'ctx-skill', { scope: 'contextual' });
    const registry = loadRooted(root);

    expect(registry.has('ctx-skill')).toBe(true);
    expect(registry.isSelectable('ctx-skill')).toBe(false);
    expect(registry.unselectableReason('ctx-skill')).toContain('not a selectable writing-style skill');
  });

  it('falls back to the "Available: ..." list for a genuinely-unknown slug', () => {
    const root = writeSkill(path.join(tmp, 'skills'), 'real-style');
    const registry = loadRooted(root);

    const reason = registry.unselectableReason('does-not-exist');
    expect(reason).toContain('not a selectable writing-style skill');
    expect(reason).toContain('Available: real-style');
  });

  it('drops the skip once another source supplies a valid same-slug skill', () => {
    // The project-rooted package skips (compatVersion too high); a plugin style of that slug is valid.
    const root = writeSkill(path.join(tmp, 'skills'), 'dup', { compatVersion: 2 });
    const registry = loadRooted(root);
    registry.addPluginStyle({ slug: 'dup', title: 'dup', description: 'plugin dup', language: 'en', content: '# dup' });

    expect(registry.isSelectable('dup')).toBe(true);
    expect(registry.winnerOf('dup')?.source).toBe('plugin');
    // No stale skip reason — it resolves to the "Available" form, listing itself.
    expect(registry.unselectableReason('dup')).toContain('Available: dup');
  });
});
