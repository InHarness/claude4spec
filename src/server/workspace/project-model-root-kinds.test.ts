import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configPath, parseRootsArray, readConfig, validateRootDirs } from '../config.js';
import { KIND_DECLARATIONS, kindHasFacade, namespacesOverlap, systemRootDir } from '../../shared/root-kinds.js';
import { FieldRegistry } from '../settings/field-registry.js';
import { PROJECT_SETTINGS_FIELDS } from './project-settings-fields.js';

/**
 * 2.1.89 — M01 project model and roots validation with the new root kinds:
 * the system root's fixed directory comes from the kind declaration (`.` for
 * `sources`, `dklcl4nf`), a root whose `dir` is the project directory does not
 * overlap the fixed-dir roots (`m01rootsval` rule 3), the base-root rule binds
 * only a project that has `roots[]` (rule 5), and `language` / `roots[]` need
 * the `pages` capability (`kt5gesnm`).
 */
describe('M01 project model and roots validation with the new root kinds', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m01-kinds-'));
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
  });
  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  it('[section:dklcl4nf] a system root\'s fixed directory comes from its kind declaration (`.claude4spec/<kind>`); 2.1.169: a code root\'s directory comes from the `dir` of its `roots[]` entry, not from the kind declaration', () => {
    expect(KIND_DECLARATIONS.sources.dir).toBeUndefined();
    expect(systemRootDir('plans')).toBe('.claude4spec/plans');
    expect(systemRootDir('entities')).toBe('.claude4spec/entities');
  });

  it('[section:m01rootsval] rule 3: a root whose dir is the project directory excludes `.claude4spec/**`, so it does not overlap the fixed-dir roots; a root on `.claude4spec/plans` does', () => {
    expect(KIND_DECLARATIONS.sources.exclusions).toContain('**/.claude4spec/**');
    expect(namespacesOverlap('.', '.claude4spec/plans')).toBe(false);
    expect(validateRootDirs([{ id: 'pages', name: 'Pages', dir: '.', builtin: true }]).errors).toEqual([]);
    expect(validateRootDirs([{ id: 'pages', name: 'Pages', dir: '.claude4spec/plans', builtin: true }]).errors).toEqual(
      expect.arrayContaining([expect.stringContaining("'pages' overlaps write-target")]),
    );
  });

  it('[section:m01rootsval] rule 5: binds only a project with a `roots[]` key — a file without the key loads, a `roots[]` without the base root is a hard error', () => {
    fs.writeFileSync(configPath(cwd), JSON.stringify({ $schemaVersion: 5, name: 'no-roots', projectType: 'spec' }));
    expect(() => readConfig(cwd)).not.toThrow();
    expect(() => parseRootsArray([{ id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false }])).toThrow(/exactly one root must have builtin: true/);
  });

  it('[section:m31ctx001] a PagesService facade per root with a facade: the kinds whose sidebar is not `hidden`', () => {
    for (const [kind, decl] of Object.entries(KIND_DECLARATIONS)) {
      expect(kindHasFacade(kind as keyof typeof KIND_DECLARATIONS)).toBe(decl.sidebar !== 'hidden');
    }
  });

  it('[section:kt5gesnm] `language` and `roots[]` require the `pages` capability: without it they are not active keys of the project settings', () => {
    const fields = new FieldRegistry();
    fields.register(...PROJECT_SETTINGS_FIELDS);
    const without = fields.active(new Set<string>());
    expect(without.list().map((d) => d.key)).not.toContain('language');
    expect(without.list().map((d) => d.key)).not.toContain('roots');
    expect(fields.inactiveKeys(new Set<string>())).toEqual(expect.arrayContaining(['language', 'roots']));
    const withPages = fields.active(new Set(['pages']));
    expect(withPages.list().map((d) => d.key)).toEqual(expect.arrayContaining(['language', 'roots']));
  });
});
