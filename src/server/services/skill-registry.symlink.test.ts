import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry } from './skill-registry.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';

/** Write `<root>/<slug>/SKILL.md` on disk and return the style dir path. */
function writeStyleDir(root: string, slug: string, body = 'body'): string {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${slug}\ndescription: from disk\nlanguage: en\nscope: writing-style\n---\n${body}\n`,
  );
  return dir;
}

describe('SkillRegistry — symlinked package dirs of the project skills root are discoverable', () => {
  let tmp: string;
  let skillsDir: string;
  let externalDir: string;

  /** The registry with the `project-rooted` source over the project's `skills` root (M52). */
  const loadRooted = (): SkillRegistry => {
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.registerSource(new ProjectRootedSkillSource(skillsDir));
    return registry;
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-symlink-'));
    skillsDir = path.join(tmp, 'skills');
    externalDir = path.join(tmp, 'external');
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(externalDir, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('discovers and selects a style symlinked into the skills root', () => {
    // Real style dir lives outside the root; only a symlink to it sits under `skills`.
    const target = writeStyleDir(externalDir, 'terse', 'Be terse.');
    fs.symlinkSync(target, path.join(skillsDir, 'terse'), 'dir');

    const registry = loadRooted();

    expect(registry.has('terse')).toBe(true);
    expect(registry.isSelectable('terse')).toBe(true);
    expect(registry.listSelectable().map((s) => s.slug)).toContain('terse');
    expect(registry.resolve('terse').content).toContain('Be terse.');
  });

  it('silently skips a broken symlink (no crash, not discovered)', () => {
    // Symlink pointing at a target that does not exist.
    fs.symlinkSync(path.join(externalDir, 'does-not-exist'), path.join(skillsDir, 'ghost'), 'dir');

    const registry = loadRooted();

    expect(registry.has('ghost')).toBe(false);
    expect(registry.listSelectable()).toHaveLength(0);
  });
});
