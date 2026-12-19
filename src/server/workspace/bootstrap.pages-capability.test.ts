/**
 * 2.1.89 — M01 `hbib9dy0` (steps 4–6 read `pages`): the activation of a project
 * whose type has no `pages` writes a bootstrap set without `roots[]` and no
 * starter content. No host type lacks `pages` in this window, so the host's
 * entries are extended through their module seam with one that does (empty
 * set, `— brak` starter content — the only shape the registry admits).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProjectTypeEntry } from '../project-types/registry.js';

const NO_PAGES: ProjectTypeEntry = {
  slug: 'no-pages-type',
  name: 'No Pages',
  description: 'd',
  position: 990,
  icon: 'Circle',
  railLabel: 'No Pages',
  promptDescription: 'p',
  capabilities: { subjects: [], switches: [], others: {} },
  onboarding: null,
  starterContent: null,
};

describe('M01 activation — the `pages` capability decides the bootstrap set (2.1.89)', () => {
  let dir: string;
  let cwd: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-boot-pages-'));
    cwd = path.join(dir, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    vi.resetModules();
    vi.doMock('../project-types/entries.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../project-types/entries.js')>();
      return { ...actual, HOST_PROJECT_TYPE_ENTRIES: [...actual.HOST_PROJECT_TYPE_ENTRIES, NO_PAGES] };
    });
  });
  afterEach(() => {
    vi.doUnmock('../project-types/entries.js');
    vi.resetModules();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function activate(inputType: string) {
    const { WorkspaceRegistry } = await import('./registry.js');
    const { activateProjectDir } = await import('./bootstrap.js');
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType });
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as Record<string, unknown>;
    return { result, raw };
  }

  it('[ac:ac-bootstrap-projektu-bez-mozliwosci-pag] the bootstrap of a project without `pages` and without the subject `sources` writes no `roots[]` key into config.json', async () => {
    const { result, raw } = await activate('no-pages-type');
    expect(result.configCreated).toBe(true);
    expect(result.type.capabilities.has('pages')).toBe(false);
    expect(result.type.capabilities.has('sources')).toBe(false);
    expect(raw.projectType).toBe('no-pages-type');
    expect('roots' in raw).toBe(false);
    // No base-root directory and no starter page either (`— brak`).
    expect(fs.existsSync(path.join(cwd, 'pages'))).toBe(false);
  });

  it('[ac:ac-swiezy-config-json-projektu-typu-code] the fresh config.json of a codebase project holds in `roots[]` exactly one entry `{ id: code, name: Code, dir: ., kind: sources }`', async () => {
    const { result, raw } = await activate('codebase');
    expect(result.configCreated).toBe(true);
    expect(result.type.capabilities.has('sources')).toBe(true);
    expect(raw.roots).toEqual([{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }]);
    // No `builtin` on a `sources` entry, and no `pages` directory.
    expect(Object.keys((raw.roots as Record<string, unknown>[])[0]!)).toEqual(['id', 'name', 'dir', 'kind']);
    expect(fs.existsSync(path.join(cwd, 'pages'))).toBe(false);
  });

  it('[ac:ac-bootstrap-projektu-bez-mozliwosci-pag] contrast: a type with `pages` (spec) writes `roots[]` with the base root', async () => {
    const { result, raw } = await activate('spec');
    expect(result.type.capabilities.has('pages')).toBe(true);
    expect(raw.roots).toEqual([expect.objectContaining({ builtin: true })]);
    expect(fs.statSync(path.join(cwd, 'pages')).isDirectory()).toBe(true);
  });
});
