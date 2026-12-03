/**
 * 2.1.112 (M31 `udmmamcq`, `44viw74p`, `vzkw903j`, `c79b10cv`) — turning a
 * project in the root of a git repository into a project of a workspace with a
 * home in that repository. Against real repositories and a registry in a temp
 * directory, with the global and system git config isolated from the machine's.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  convertToWorkspace,
  ConvertToWorkspaceError,
  isWorkspaceServerListening,
  type ConvertToWorkspaceOptions,
} from './convert-to-workspace.js';
import { WorkspaceRegistry } from './registry.js';
import { readSlotMarker } from './slot-marker.js';
import type { StoredWorkspaceRecord, WorkspaceRecord } from './types.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

function write(file: string, content = 'x\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const ENV_KEYS = ['HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CEILING_DIRECTORIES'] as const;

let base: string;
let userHome: string;
let repo: string;
let registry: WorkspaceRegistry;
let savedEnv: Record<string, string | undefined>;

/** A committed project in the repository root: config, one page, README, root `.gitignore`, an ignored file in the pages root. */
async function makeRootProject(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '--quiet'], dir);
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
  write(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ name: 'My Spec' }));
  write(path.join(dir, 'pages', 'intro.md'), '# Intro\n');
  write(path.join(dir, 'README.md'), '# Readme\n');
  write(path.join(dir, '.gitignore'), '*.log\n');
  await git(['add', '-A'], dir);
  await git(['commit', '--quiet', '-m', 'init'], dir);
  write(path.join(dir, 'pages', 'build.log'), 'ignored\n');
}

function registryView(name: string): WorkspaceRecord {
  registry.selectOrCreateEntry({ name, open: false });
  return registry.getWorkspace(name)!;
}

function convert(extra: Partial<ConvertToWorkspaceOptions> = {}) {
  return convertToWorkspace(registry, {
    cwd: repo,
    userHome,
    isServerListening: async () => false,
    ...extra,
  });
}

async function refusal(promise: Promise<unknown>): Promise<ConvertToWorkspaceError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ConvertToWorkspaceError);
  return err as ConvertToWorkspaceError;
}

function homeEntries(): StoredWorkspaceRecord[] {
  return registry.listStoredEntries().filter((e) => e.home !== undefined);
}

beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-convert-')));
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  userHome = path.join(base, 'home');
  fs.mkdirSync(userHome);
  process.env.HOME = userHome;
  process.env.XDG_CONFIG_HOME = path.join(userHome, '.config');
  process.env.GIT_CONFIG_GLOBAL = path.join(userHome, '.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CEILING_DIRECTORIES = base;
  repo = path.join(base, 'repo');
  await makeRootProject(repo);
  registry = new WorkspaceRegistry(path.join(base, 'registry'));
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe('convertToWorkspace — the conversion (M31 udmmamcq)', () => {
  it('moves .claude4spec/ and the roots into <id>/ with history, writes workspace.json with the same id, registers the home, unpins and moves the slot', async () => {
    const def = registryView('default');
    const project = registry.registerProject(def, repo);
    const other = registryView('other');
    registry.registerProject(other, repo);
    expect(project.id).toBe('my-spec');
    const oldSlot = registry.slotDir(def, 'my-spec');
    write(path.join(oldSlot, 'project.sqlite'), 'db');

    const result = await convert({ workspace: 'default' });

    expect(result).toMatchObject({ home: repo, id: 'my-spec', path: 'my-spec', created: true });
    expect(result.unpinned.sort()).toEqual(['default', 'other']);
    expect(result.moved).toEqual(
      expect.arrayContaining([
        { from: '.claude4spec', to: 'my-spec/.claude4spec' },
        { from: 'pages', to: 'my-spec/pages' },
      ]),
    );

    // The project's files moved; the rest of the repository stayed in the root.
    expect(fs.existsSync(path.join(repo, 'my-spec', '.claude4spec', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'my-spec', 'pages', 'intro.md'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'my-spec', 'pages', 'build.log'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'pages'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'README.md'))).toBe(true);
    expect(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8')).toBe('*.log\n');
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'config.json'))).toBe(false);

    // Tracked files are renames in the index (history kept); nothing is committed.
    const status = await git(['status', '--porcelain'], repo);
    expect(status).toContain('R  .claude4spec/config.json -> my-spec/.claude4spec/config.json');
    expect(status).toContain('R  pages/intro.md -> my-spec/pages/intro.md');
    expect((await git(['rev-list', '--count', 'HEAD'], repo)).trim()).toBe('1');

    // workspace.json in the root with the project's record under the same id, and the home's .gitignore.
    expect(JSON.parse(fs.readFileSync(path.join(repo, '.claude4spec', 'workspace.json'), 'utf8'))).toEqual({
      projects: [{ id: 'my-spec', path: 'my-spec' }],
      plugins: [],
    });
    expect(fs.readFileSync(path.join(repo, '.claude4spec', '.gitignore'), 'utf8')).toBe('local/\n');

    // The registry: an entry with the repository root as its home, the project unpinned everywhere.
    const homes = homeEntries();
    expect(homes).toHaveLength(1);
    expect(homes[0]!.home).toBe(repo);
    expect(homes[0]!.name).toBe(result.workspace);
    expect(registry.getWorkspace('default')!.projects).toEqual([]);
    expect(registry.getWorkspace('other')!.projects).toEqual([]);
    const view = registry.getWorkspace(result.workspace)!;
    expect(view.projects.map((p) => ({ id: p.id, cwd: p.cwd }))).toEqual([
      { id: 'my-spec', cwd: path.join(repo, 'my-spec') },
    ]);

    // The slot moved into the home's local/, naming the new directory.
    const newSlot = path.join(repo, '.claude4spec', 'local', 'my-spec');
    expect(result.slot).toBe(newSlot);
    expect(fs.existsSync(oldSlot)).toBe(false);
    expect(fs.readFileSync(path.join(newSlot, 'project.sqlite'), 'utf8')).toBe('db');
    expect(readSlotMarker(newSlot)).toEqual({ cwd: path.join(repo, 'my-spec') });
  });

  it('carries the copy of the type and the plugins of the source workspace into workspace.json', async () => {
    registry.selectOrCreateEntry({ name: 'default', open: false });
    registry.updateEntry({ name: 'default' }, (e) => {
      e.plugins = ['@acme/c4s-plugin-x'];
    });
    registry.registerProject(registry.getWorkspace('default')!, repo, 'design');

    await convert();

    expect(JSON.parse(fs.readFileSync(path.join(repo, '.claude4spec', 'workspace.json'), 'utf8'))).toEqual({
      projects: [{ id: 'my-spec', path: 'my-spec', projectType: 'design' }],
      plugins: ['@acme/c4s-plugin-x'],
    });
  });

  it('honours --to as the target directory', async () => {
    registry.registerProject(registryView('default'), repo);

    const result = await convert({ to: 'specs/main/' });

    expect(result.path).toBe('specs/main');
    expect(fs.existsSync(path.join(repo, 'specs', 'main', '.claude4spec', 'config.json'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(repo, '.claude4spec', 'workspace.json'), 'utf8')).projects).toEqual([
      { id: 'my-spec', path: 'specs/main' },
    ]);
  });

  it('a project in no registry workspace gets its id minted from config.json, with no slot to move', async () => {
    const result = await convert();

    expect(result).toMatchObject({ id: 'my-spec', slot: null, unpinned: [] });
    expect(fs.existsSync(path.join(repo, 'my-spec', '.claude4spec', 'config.json'))).toBe(true);
  });

  it('voids the three consents: the project reads as undecided in the new workspace', async () => {
    const def = registryView('default');
    registry.registerProject(def, repo);
    registry.setProjectTrust(def, 'my-spec', true);
    registry.setSkillUsesConfirmation(def, 'my-spec', ['some-skill']);

    const result = await convert();

    const project = registry.getWorkspace(result.workspace)!.projects[0]!;
    expect(project.trustProjectPlugins).toBeUndefined();
    expect(project.confirmedSkillUses).toBeUndefined();
    expect(project.confirmedSpecProjects).toBeUndefined();
    expect(registry.listStoredEntries().find((e) => e.name === result.workspace)!.projectTrust).toBeUndefined();
  });

  it('is not idempotent: a repeat is refused NOT_A_ROOT_PROJECT', async () => {
    registry.registerProject(registryView('default'), repo);
    await convert();

    const err = await refusal(convert());
    expect(err.code).toBe('NOT_A_ROOT_PROJECT');
  });

  it('is not a nesting: other projects of the registry workspace stay, and the moved project registers in its home workspace', async () => {
    const def = registryView('default');
    registry.registerProject(def, repo);
    const elsewhere = path.join(base, 'elsewhere');
    write(path.join(elsewhere, '.claude4spec', 'config.json'), JSON.stringify({ name: 'Elsewhere' }));
    registry.registerProject(def, elsewhere);

    const result = await convert();

    expect(registry.getWorkspace('default')!.projects.map((p) => p.id)).toEqual(['elsewhere']);
    const view = registry.getWorkspace(result.workspace)!;
    expect(() => registry.registerProject(view, path.join(repo, 'my-spec'))).not.toThrow();
  });
});

describe('convertToWorkspace — refusals before any write (M31 m31cli01)', () => {
  async function expectUntouched(): Promise<void> {
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'workspace.json'))).toBe(false);
    expect(homeEntries()).toEqual([]);
  }

  it('NOT_A_ROOT_PROJECT for a project below the repository root', async () => {
    const sub = path.join(repo, 'sub');
    write(path.join(sub, '.claude4spec', 'config.json'), JSON.stringify({ name: 'Sub' }));

    const err = await refusal(convertToWorkspace(registry, { cwd: sub, userHome, isServerListening: async () => false }));
    expect(err.code).toBe('NOT_A_ROOT_PROJECT');
    await expectUntouched();
  });

  it('NOT_A_ROOT_PROJECT for a directory outside any repository', async () => {
    const plain = path.join(base, 'plain');
    write(path.join(plain, '.claude4spec', 'config.json'), JSON.stringify({ name: 'Plain' }));

    const err = await refusal(convertToWorkspace(registry, { cwd: plain, userHome, isServerListening: async () => false }));
    expect(err.code).toBe('NOT_A_ROOT_PROJECT');
  });

  it('PROJECT_IS_CODEBASE for a codebase project', async () => {
    registry.registerProject(registryView('default'), repo, 'codebase');

    const err = await refusal(convert());
    expect(err.code).toBe('PROJECT_IS_CODEBASE');
    await expectUntouched();
  });

  it('WORKTREE_DIRTY with the paths for a change or an untracked file in the moved paths', async () => {
    registry.registerProject(registryView('default'), repo);
    write(path.join(repo, 'pages', 'intro.md'), '# Changed\n');
    write(path.join(repo, 'pages', 'new.md'), '# New\n');

    const err = await refusal(convert());
    expect(err.code).toBe('WORKTREE_DIRTY');
    expect(err.paths).toEqual(expect.arrayContaining(['pages/intro.md', 'pages/new.md']));
    await expectUntouched();
    expect(fs.existsSync(path.join(repo, 'my-spec'))).toBe(false);
  });

  it('a change outside the moved paths does not block the conversion', async () => {
    registry.registerProject(registryView('default'), repo);
    write(path.join(repo, 'README.md'), '# Changed readme\n');

    await expect(convert()).resolves.toMatchObject({ id: 'my-spec' });
  });

  it('CONVERT_TARGET_EXISTS when the target directory exists', async () => {
    registry.registerProject(registryView('default'), repo);
    fs.mkdirSync(path.join(repo, 'my-spec'));

    const err = await refusal(convert());
    expect(err.code).toBe('CONVERT_TARGET_EXISTS');
    await expectUntouched();
  });

  it('SERVER_RUNNING when a server listens at the address of a registry workspace holding the project', async () => {
    registry.registerProject(registryView('default'), repo);
    registry.registerProject(registryView('other'), repo);

    const err = await refusal(convert({ isServerListening: async (e) => e.name === 'other' }));
    expect(err.code).toBe('SERVER_RUNNING');
    await expectUntouched();
    expect(registry.getWorkspace('other')!.projects).toHaveLength(1);
  });
});

describe('convertToWorkspace — rollback (M31 udmmamcq)', () => {
  it('a failing step undoes the steps already done: repository and registry are as before', async () => {
    class FailingRegistry extends WorkspaceRegistry {
      override updateEntry<T>(): T {
        throw new Error('boom');
      }
    }
    registry = new FailingRegistry(path.join(base, 'registry'));
    const def = registryView('default');
    registry.registerProject(def, repo);
    const slot = registry.slotDir(def, 'my-spec');
    const registryBefore = fs.readFileSync(registry.filePath, 'utf8');

    await expect(convert()).rejects.toThrow('boom');

    expect(fs.existsSync(path.join(repo, '.claude4spec', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'workspace.json'))).toBe(false);
    expect(fs.existsSync(path.join(repo, '.claude4spec', '.gitignore'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'pages', 'intro.md'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'pages', 'build.log'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'my-spec'))).toBe(false);
    expect(await git(['status', '--porcelain'], repo)).toBe('');
    expect(fs.readFileSync(registry.filePath, 'utf8')).toBe(registryBefore);
    expect(readSlotMarker(slot)).toEqual({ cwd: repo });
  });
});

describe('isWorkspaceServerListening', () => {
  it('is true while something listens on the entry port at loopback, false after', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;

    expect(await isWorkspaceServerListening({ defaultPort: port })).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await isWorkspaceServerListening({ defaultPort: port })).toBe(false);
  });
});
