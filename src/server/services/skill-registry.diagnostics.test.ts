import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry, type SkillRoot } from './skill-registry.js';

/** Write a SKILL.md with arbitrary frontmatter overrides and return the root spec. */
function writeSkill(
  root: string,
  slug: string,
  source: SkillRoot['source'],
  fm: { title?: string; description?: string; compatVersion?: number; language?: string; scope?: string } = {},
): SkillRoot {
  const f = { title: slug, description: `from ${source}`, language: 'en', scope: 'writing-style', ...fm };
  const compatLine = f.compatVersion !== undefined ? `compatVersion: ${f.compatVersion}\n` : '';
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\ntitle: ${f.title}\ndescription: ${f.description}\n${compatLine}language: ${f.language}\nscope: ${f.scope}\n---\nbody\n`,
  );
  return { dir: root, source };
}

describe('SkillRegistry — unselectableReason diagnostics', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skill-diag-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[section:r23brl2y] explains a compatVersion-skip: skill on disk but compatVersion > supported', () => {
    const root = writeSkill(path.join(tmp, 'user'), 'ws-future', 'user', { compatVersion: 2 });
    const registry = SkillRegistry.load([root]);

    // Skipped at scan time — never registered, never selectable.
    expect(registry.has('ws-future')).toBe(false);
    expect(registry.isSelectable('ws-future')).toBe(false);
    expect(registry.listSelectable().some((s) => s.slug === 'ws-future')).toBe(false);

    // ...but the reason names the version mismatch instead of just listing alternatives.
    const reason = registry.unselectableReason('ws-future');
    expect(reason).toContain('found on disk but skipped');
    expect(reason).toContain('compatVersion 2 > supported 1');
  });

  it('explains a contextual-in-user-root skip', () => {
    const root = writeSkill(path.join(tmp, 'user'), 'ctx-skill', 'user', { scope: 'contextual' });
    const registry = SkillRegistry.load([root]);

    expect(registry.isSelectable('ctx-skill')).toBe(false);
    expect(registry.unselectableReason('ctx-skill')).toContain('contextual');
  });

  it('falls back to the "Available: ..." list for a genuinely-unknown slug', () => {
    const root = writeSkill(path.join(tmp, 'user'), 'real-style', 'user');
    const registry = SkillRegistry.load([root]);

    const reason = registry.unselectableReason('does-not-exist');
    expect(reason).toContain('not a selectable writing-style skill');
    expect(reason).toContain('Available: real-style');
  });

  it('drops the skip once a later root supplies a valid same-slug skill', () => {
    // Higher-precedence root skips (compatVersion too high); lower-precedence root is valid.
    const projectRoot = writeSkill(path.join(tmp, 'project'), 'dup', 'user', { compatVersion: 2 });
    const globalRoot = writeSkill(path.join(tmp, 'global'), 'dup', 'user', { compatVersion: 1 });
    const registry = SkillRegistry.load([projectRoot, globalRoot]);

    expect(registry.isSelectable('dup')).toBe(true);
    // No stale skip reason — it resolves to the "Available" form, listing itself.
    expect(registry.unselectableReason('dup')).toContain('Available: dup');
  });
});
