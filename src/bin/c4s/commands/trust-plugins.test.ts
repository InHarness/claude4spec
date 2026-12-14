import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError, codeToExit } from '../errors.js';
import { runTrustPlugins, trustPluginsCommand } from './trust-plugins.js';
import { runRegisterHome } from './register-home.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { activateProject } from '../../../server/workspace/bootstrap.js';
import { dirEntries, snapshotDir } from '../../../../tests/helpers/dir-snapshot.js';

/**
 * M31 `c4s trust-plugins` (mode `registry-write`), 2.1.58: a project of a
 * workspace with a home directory is trusted in the REGISTRY entry only; the
 * committed `workspace.json` and the project directory are never written.
 * Everything runs against a throwaway `C4S_HOME` and throwaway repos.
 */
describe('c4s trust-plugins', () => {
  let tmp: string;
  let registryHome: string;
  let registryFile: string;
  let prevHome: string | undefined;
  let stdout: string;
  let write: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-trust-plugins-')));
    // 2.1.111: a project must lie in a git repository — every directory below `tmp` does.
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    registryHome = path.join(tmp, 'registry');
    registryFile = path.join(registryHome, 'workspaces.json');
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryHome;
    stdout = '';
    write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    write.mockRestore();
    vi.unstubAllGlobals();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A team repo with its committed description, registered as a workspace with a home. */
  function teamHome(projects: Array<{ id: string; path: string }>): { home: string; file: string } {
    const home = path.join(tmp, 'team-repo');
    for (const p of projects) {
      fs.mkdirSync(path.join(home, p.path, '.claude4spec'), { recursive: true });
      fs.writeFileSync(path.join(home, p.path, '.claude4spec', 'config.json'), '{}');
    }
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    const file = path.join(home, '.claude4spec', 'workspace.json');
    fs.writeFileSync(file, JSON.stringify({ projects, plugins: [] }, null, 2));
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(
      registryFile,
      JSON.stringify({ $schemaVersion: 3, workspaces: [{ name: 'team', mode: 'prod', defaultPort: 4700, home }] }),
    );
    return { home, file };
  }

  const registryEntry = (name: string): Record<string, unknown> =>
    (JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { workspaces: Array<Record<string, unknown>> }).workspaces.find(
      (w) => w.name === name,
    )!;

  const refusal = async (argv: string[]): Promise<CliError> => {
    const err = await runTrustPlugins(parseArgs(argv)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    return err as CliError;
  };

  it('[entity:trust-plugins] registry-write; --cwd, --mode (+ the shared --workspace), no --port; value true|false; codes INVALID_ARGS, REGISTRY_MIGRATION_PENDING, PROJECT_NOT_IN_WORKSPACE_FILE, WORKSPACE_FILE_INVALID, PROJECT_NOT_IN_REPO, PROJECT_NESTED, AMBIGUOUS_WORKSPACE; returns { workspace, projectId, cwd, trustProjectPlugins }', async () => {
    expect(trustPluginsCommand.executionMode).toBe('registry-write');
    expect(trustPluginsCommand.flags).toEqual(['cwd', 'mode']);
    // 2.1.112: --port is no flag of this command — the dispatcher refuses it
    // locally; --workspace is the shared selector and passes.
    expect(() =>
      assertKnownFlags(parseArgs(['trust-plugins', '--cwd', tmp, '--port', '4612', 'true']), trustPluginsCommand),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
    expect(() =>
      assertKnownFlags(parseArgs(['trust-plugins', '--cwd', tmp, '--workspace', 'w', 'true']), trustPluginsCommand),
    ).not.toThrow();
    expect(trustPluginsCommand.errorCodes).toEqual([
      'INVALID_ARGS',
      'REGISTRY_MIGRATION_PENDING',
      'PROJECT_NOT_IN_WORKSPACE_FILE',
      'WORKSPACE_FILE_INVALID',
      'PROJECT_NOT_IN_REPO',
      'PROJECT_NESTED',
      'AMBIGUOUS_WORKSPACE',
    ]);
    expect(trustPluginsCommand.operation).toBeUndefined();

    // INVALID_ARGS: no --cwd; a value outside {true,false}; --mode outside {dev,prod}.
    expect((await refusal(['trust-plugins', 'true'])).code).toBe('INVALID_ARGS');
    expect((await refusal(['trust-plugins', '--cwd', tmp, 'yes'])).code).toBe('INVALID_ARGS');
    expect((await refusal(['trust-plugins', '--cwd', tmp, '--mode', 'staging', 'true'])).code).toBe('INVALID_ARGS');
    expect(fs.existsSync(registryFile)).toBe(false);

    // A registry workspace named by the shared --workspace selector, created
    // when absent (first free port from 4500); --mode seeds only the workspace
    // it creates.
    const cwd = path.join(tmp, 'solo-spec');
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', cwd, '--workspace', 'solo-ws', '--mode', 'dev', 'true']));
    expect(JSON.parse(stdout)).toEqual({ workspace: 'solo-ws', projectId: 'solo-spec', cwd, trustProjectPlugins: true });
    expect(registryEntry('solo-ws')).toMatchObject({ defaultPort: 4500, mode: 'dev' });
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', cwd, '--workspace', 'solo-ws', '--mode', 'prod', 'false']));
    expect(JSON.parse(stdout)).toEqual({ workspace: 'solo-ws', projectId: 'solo-spec', cwd, trustProjectPlugins: false });
    expect(registryEntry('solo-ws')).toMatchObject({ defaultPort: 4500, mode: 'dev' });

    // Without --workspace the CLI runtime resolves it: the registry workspace
    // already holding the directory…
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', cwd, 'true']));
    expect(JSON.parse(stdout)).toEqual({ workspace: 'solo-ws', projectId: 'solo-spec', cwd, trustProjectPlugins: true });

    // …and for a directory no workspace holds, the global workspace `default`.
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', path.join(tmp, 'other'), 'true']));
    expect(JSON.parse(stdout)).toMatchObject({ workspace: 'default', projectId: 'other', trustProjectPlugins: true });
    const created = new WorkspaceRegistry(registryHome).getWorkspace('default')!;
    expect(created.projects.map((p) => p.id)).toEqual(['other']);
    expect(created.defaultPort).toBe(4501);
  });

  it('[entity:trust-plugins] (2.1.112) without --workspace, a directory registered in two registry workspaces is AMBIGUOUS_WORKSPACE before any mutation — the CLI does not guess', async () => {
    const dir = path.join(tmp, 'shared-spec');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(registryHome, { recursive: true });
    const at = '2026-01-02T03:04:05.000Z';
    fs.writeFileSync(
      registryFile,
      JSON.stringify({
        $schemaVersion: 3,
        workspaces: [
          { name: 'one', mode: 'prod', defaultPort: 4500, projects: [{ id: 'shared-spec', cwd: dir, addedAt: at }] },
          { name: 'two', mode: 'prod', defaultPort: 4501, projects: [{ id: 'shared-spec', cwd: dir, addedAt: at }] },
        ],
      }),
    );
    const before = fs.readFileSync(registryFile, 'utf8');

    const err = await refusal(['trust-plugins', '--cwd', dir, 'true']);
    expect(err.code).toBe('AMBIGUOUS_WORKSPACE');
    expect(err.hint).toContain('--workspace');
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(before);

    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', dir, '--workspace', 'two', 'true']));
    expect(JSON.parse(stdout)).toMatchObject({ workspace: 'two', trustProjectPlugins: true });
  });

  it('[ac:ac-c4s-trust-plugins-cwd-dir-true-fal] [section:m31cli01] sets the machine-local trust in the global registry server-free — no server, no db slot, no write to the cwd files nor to workspace.json', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { home, file } = teamHome([{ id: 'app', path: 'specs/app' }]);
    const before = snapshotDir(home);

    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', path.join(home, 'specs', 'app'), 'true']));
    expect(JSON.parse(stdout)).toEqual({
      workspace: 'team',
      projectId: 'app',
      cwd: path.join(home, 'specs', 'app'),
      trustProjectPlugins: true,
    });
    // The consent lives in the registry entry, keyed by id with the relative path.
    expect(registryEntry('team').projectTrust).toEqual({ app: { path: 'specs/app', trustProjectPlugins: true } });
    expect(new WorkspaceRegistry(registryHome).getWorkspace('team')!.projects[0]).toMatchObject({
      id: 'app',
      trustProjectPlugins: true,
    });
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', path.join(home, 'specs', 'app'), 'false']));
    expect(registryEntry('team').projectTrust).toEqual({ app: { path: 'specs/app', trustProjectPlugins: false } });

    // Nothing in the home — workspace.json, the project's own files, a slot
    // under local/ — was written; no server was asked.
    expect(snapshotDir(home)).toEqual(before);
    expect(fs.existsSync(path.join(home, '.claude4spec', 'local'))).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(before['.claude4spec/workspace.json']);
    expect(fetchSpy).not.toHaveBeenCalled();

    // A registry workspace: the project directory gets no file either.
    const solo = path.join(tmp, 'solo-spec');
    fs.mkdirSync(solo, { recursive: true });
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', solo, '--workspace', 'solo-ws', 'true']));
    expect(dirEntries(solo)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-c4s-trust-plugins-cwd-dir-dla-katalog] a --cwd inside a home that workspace.json does not list → PROJECT_NOT_IN_WORKSPACE_FILE before any mutation', async () => {
    const { home } = teamHome([{ id: 'app', path: 'specs/app' }]);
    const homeBefore = snapshotDir(home);
    const registryBefore = fs.readFileSync(registryFile, 'utf8');
    const stray = path.join(home, 'specs', 'not-listed');
    fs.mkdirSync(stray, { recursive: true });

    for (const dir of [stray, home]) {
      const err = await refusal(['trust-plugins', '--cwd', dir, 'true']);
      expect(err.code, dir).toBe('PROJECT_NOT_IN_WORKSPACE_FILE');
      expect(err.message).toContain("workspace 'team'");
      expect(err.hint).toContain('workspace.json');
      expect(err.details?.steps).toEqual([
        { action: 'add-project', where: 'server UI or workspace.json' },
        { action: 'rerun' },
      ]);
      expect(codeToExit(err.code)).toBeGreaterThan(0);
    }
    // Before any mutation: neither the registry (not even lastOpened) nor the home changed.
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(registryBefore);
    expect(snapshotDir(home)).toEqual({ ...homeBefore });
    expect(stdout).toBe('');
  });

  it('[entity:trust-plugins] [ac:ac-m31-rejestracja-poza-repo-odmowa] (2.1.111, 2.1.112 M31 `p0iwgg4o`) a --cwd outside any git repository → PROJECT_NOT_IN_REPO with the terminal\'s hint — run `claude4spec` in that directory — before any mutation: no workspace, no record, no trust', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-trust-plugins-no-repo-')));
    try {
      const err = await refusal(['trust-plugins', '--cwd', outside, '--workspace', 'fresh-ws', 'true']);
      expect(err.code).toBe('PROJECT_NOT_IN_REPO');
      expect(err.message).toContain(outside);
      // The terminal's repair, not the interface's.
      expect(err.hint).toContain('`claude4spec`');
      expect(err.hint).toContain(outside);
      expect(`${err.message} ${err.hint ?? ''}`).not.toContain('git init');
      expect(err.details?.steps).toEqual([
        { action: 'start-server', command: 'npx @inharness-ai/claude4spec', cwd: outside },
        { action: 'rerun' },
      ]);
      expect(codeToExit(err.code)).toBe(1);
      // The registry was not even created; the directory got no file.
      expect(fs.existsSync(registryFile)).toBe(false);
      expect(dirEntries(outside)).toEqual([]);
      expect(stdout).toBe('');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('[section:m31cli01] an unreadable workspace.json of the home --cwd lies in → WORKSPACE_FILE_INVALID before any mutation', async () => {
    const { home, file } = teamHome([{ id: 'app', path: 'specs/app' }]);
    fs.writeFileSync(file, '{ "projects": [ ');
    const registryBefore = fs.readFileSync(registryFile, 'utf8');

    const err = await refusal(['trust-plugins', '--cwd', path.join(home, 'specs', 'app'), 'true']);
    expect(err.code).toBe('WORKSPACE_FILE_INVALID');
    expect(err.message).toContain(file);
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(registryBefore);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "projects": [ ');
  });

  it('[section:m31cli01] a --workspace naming the workspace with a home, for a directory outside that home, is refused instead of writing workspace.json', async () => {
    const { home } = teamHome([{ id: 'app', path: 'specs/app' }]);
    const homeBefore = snapshotDir(home);
    const registryBefore = fs.readFileSync(registryFile, 'utf8');
    const err = await refusal(['trust-plugins', '--cwd', path.join(tmp, 'elsewhere'), '--workspace', 'team', 'true']);
    expect(err.code).toBe('INVALID_ARGS');
    expect(err.message).toContain('--workspace team');
    expect(err.message).toContain(home);
    expect(snapshotDir(home)).toEqual(homeBefore);
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(registryBefore);
  });

  it('[section:m31cli01] without --workspace, the global fallback `default` held by a workspace with a home (a home in a directory called `default`) is refused instead of writing workspace.json', async () => {
    const home = path.join(tmp, 'default');
    fs.mkdirSync(path.join(home, 'specs', 'app', '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(home, 'specs', 'app', '.claude4spec', 'config.json'), '{}');
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude4spec', 'workspace.json'),
      JSON.stringify({ projects: [{ id: 'app', path: 'specs/app' }], plugins: [] }, null, 2),
    );
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(
      registryFile,
      JSON.stringify({ $schemaVersion: 3, workspaces: [{ name: 'default', mode: 'prod', defaultPort: 4500, home }] }),
    );
    const homeBefore = snapshotDir(home);
    const registryBefore = fs.readFileSync(registryFile, 'utf8');

    const err = await refusal(['trust-plugins', '--cwd', path.join(tmp, 'unrelated'), 'true']);
    expect(err.code).toBe('INVALID_ARGS');
    expect(err.message).toContain(home);
    expect(err.hint).toContain('--workspace');
    expect(snapshotDir(home)).toEqual(homeBefore);
    expect(fs.readFileSync(registryFile, 'utf8')).toBe(registryBefore);
    expect(stdout).toBe('');
  });
  /**
   * 2.1.67 (M31 `m31cli01`): the registry built server-free in an empty HOME —
   * `register-home` first, then the consent. A cloned team repo, no entry yet.
   */
  function clonedTeamRepo(): { home: string; projectDir: string } {
    const home = path.join(tmp, 'team-clone');
    const projectDir = path.join(home, 'specs', 'app');
    fs.mkdirSync(path.join(projectDir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.claude4spec', 'config.json'), '{}');
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude4spec', 'workspace.json'),
      JSON.stringify({ projects: [{ id: 'app', path: 'specs/app' }], plugins: [] }, null, 2),
    );
    return { home, projectDir };
  }

  const allEntries = (): Array<Record<string, unknown>> =>
    (JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { workspaces: Array<Record<string, unknown>> }).workspaces;

  it('[ac:ac-po-c4s-register-home-cwd-home-komenda] after register-home --cwd <home>, trust-plugins --cwd <home>/<project> true writes the trust into the entry with home <home>', async () => {
    const { home, projectDir } = clonedTeamRepo();
    await runRegisterHome(parseArgs(['register-home', '--cwd', home]));
    stdout = '';

    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', projectDir, 'true']));

    expect(JSON.parse(stdout)).toEqual({ workspace: 'team-clone', projectId: 'app', cwd: projectDir, trustProjectPlugins: true });
    const entry = allEntries().find((w) => w.home === home)!;
    expect(entry.name).toBe('team-clone');
    expect(entry.projectTrust).toEqual({ app: { path: 'specs/app', trustProjectPlugins: true } });
    expect(new WorkspaceRegistry(registryHome).getWorkspace('team-clone')!.projects[0]).toMatchObject({
      id: 'app',
      trustProjectPlugins: true,
    });
  });

  it('[ac:ac-po-c4s-register-home-cwd-home-komenda-2] after register-home --cwd <home>, trust-plugins --cwd <home>/<project> true creates no registry workspace', async () => {
    const { home, projectDir } = clonedTeamRepo();
    await runRegisterHome(parseArgs(['register-home', '--cwd', home]));
    const before = allEntries();
    expect(before).toHaveLength(1);

    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', projectDir, 'true']));

    // Still exactly the one entry with the home — no entry without a home (a
    // registry workspace, e.g. `default` on 4500) appeared.
    const after = allEntries();
    expect(after.map((w) => w.name)).toEqual(['team-clone']);
    expect(after.filter((w) => w.home === undefined)).toEqual([]);
    expect(new WorkspaceRegistry(registryHome).findByPort(4500)?.home).toBe(home);
  });

  it('[ac:ac-c4s-trust-plugins-cwd-home-projekt-tr] trust-plugins --cwd <home>/<project> true without --workspace, after register-home --cwd <home> --port <n>, writes the trust into the entry with home <home>', async () => {
    const { home, projectDir } = clonedTeamRepo();
    await runRegisterHome(parseArgs(['register-home', '--cwd', home, '--port', '4777']));
    stdout = '';

    // No --workspace: the runtime resolution must not divert the write to a registry workspace.
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', projectDir, 'true']));

    expect(JSON.parse(stdout)).toMatchObject({ workspace: 'team-clone', projectId: 'app', trustProjectPlugins: true });
    const entries = allEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ name: 'team-clone', home, defaultPort: 4777 });
    expect(entries[0]!.projectTrust).toEqual({ app: { path: 'specs/app', trustProjectPlugins: true } });
    expect(new WorkspaceRegistry(registryHome).findByPort(4500)).toBeNull();
  });

  it('[ac:ac-powtorzone-c4s-trust-plugins-cwd-dir] a repeated trust-plugins --cwd <dir> true ends with exit code 0', async () => {
    const { home, projectDir } = clonedTeamRepo();
    // A home entry and, for `solo` (no workspace holds it), the global `default`.
    await runRegisterHome(parseArgs(['register-home', '--cwd', home, '--port', '4777']));
    const solo = path.join(tmp, 'solo-spec');
    fs.mkdirSync(solo, { recursive: true });

    for (const dir of [projectDir, solo]) {
      await expect(runTrustPlugins(parseArgs(['trust-plugins', '--cwd', dir, 'true']))).resolves.toBeUndefined();
      const first = fs.readFileSync(registryFile, 'utf8');
      stdout = '';
      // The repeat: resolves (the bin exits 0), same answer, no new record.
      await expect(runTrustPlugins(parseArgs(['trust-plugins', '--cwd', dir, 'true']))).resolves.toBeUndefined();
      expect(JSON.parse(stdout)).toMatchObject({ cwd: dir, trustProjectPlugins: true });
      // 2.1.69 (M31 `m31cli01`): the command does not open the workspace, so
      // the idempotent repeat changes nothing in the registry — byte for byte.
      expect(fs.readFileSync(registryFile, 'utf8')).toBe(first);
    }
  });

  it('[ac:ac-powtorzone-c4s-trust-plugins-nie-zmie] a repeated trust-plugins does not change the lastOpened of the workspace', async () => {
    const opened = '2026-01-02T03:04:05.000Z';
    const { home, projectDir } = clonedTeamRepo();
    // A home workspace and a registry workspace (on the default 4500), both
    // opened before by the server: `lastOpened`, `lastOpenedProject` and
    // `lastOpenedProjectByType` set (M31 `yj7fa9ph`, `m31cli01`).
    const solo = path.join(tmp, 'solo-spec');
    fs.mkdirSync(solo, { recursive: true });
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(
      registryFile,
      JSON.stringify({
        $schemaVersion: 3,
        workspaces: [
          {
            name: 'team-clone',
            mode: 'prod',
            defaultPort: 4777,
            home,
            lastOpened: opened,
            lastOpenedProject: 'app',
            lastOpenedProjectByType: { spec: 'app' },
          },
          {
            name: 'default',
            mode: 'prod',
            defaultPort: 4500,
            lastOpened: opened,
            lastOpenedProject: 'solo-spec',
            lastOpenedProjectByType: { spec: 'solo-spec' },
            projects: [{ id: 'solo-spec', cwd: solo, addedAt: opened }],
          },
        ],
      }),
    );

    for (const [name, dir, last] of [
      ['team-clone', projectDir, 'app'],
      ['default', solo, 'solo-spec'],
    ] as const) {
      for (let i = 0; i < 2; i++) {
        await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', dir, 'true']));
        expect(registryEntry(name).lastOpened, `${name} run ${i + 1}`).toBe(opened);
        expect(registryEntry(name).lastOpenedProject, `${name} run ${i + 1}`).toBe(last);
        expect(registryEntry(name).lastOpenedProjectByType, `${name} run ${i + 1}`).toEqual({ spec: last });
      }
    }

    // A registry workspace the command itself creates was never opened: no `lastOpened`.
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', path.join(tmp, 'fresh'), '--workspace', 'fresh-ws', 'true']));
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', path.join(tmp, 'fresh'), '--workspace', 'fresh-ws', 'true']));
    const created = allEntries().find((w) => w.name === 'fresh-ws')!;
    expect(created).not.toHaveProperty('lastOpened');
    expect(created).not.toHaveProperty('lastOpenedProject');
    expect(created).not.toHaveProperty('lastOpenedProjectByType');
  });
  it('[section:t97gncju] rev-0001: trust-plugins registering a new directory stores the copy of the type its config.json holds, so the next activation finds no PROJECT_TYPE_MISMATCH; a directory without config.json gets no copy', async () => {
    const skill = path.join(tmp, 'my-skill');
    fs.mkdirSync(path.join(skill, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(skill, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'my-skill', projectType: 'skill', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] }),
    );
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', skill, '--workspace', 'typed', 'true']));
    const reg = new WorkspaceRegistry(registryHome);
    const ws = reg.getWorkspace('typed')!;
    const record = ws.projects.find((p) => p.id === JSON.parse(stdout).projectId)!;
    expect(record.projectType).toBe('skill');
    // The copy matches the file: the activation settles `skill` instead of refusing.
    expect(activateProject(reg, ws, record).type.entry.slug).toBe('skill');

    // A file without the key is a Specification: the copy says `spec`.
    const spec = path.join(tmp, 'plain-spec');
    fs.mkdirSync(path.join(spec, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(spec, '.claude4spec', 'config.json'), '{}');
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', spec, '--workspace', 'typed', 'true']));
    const specRecord = new WorkspaceRegistry(registryHome).getWorkspace('typed')!.projects.find((p) => p.id === JSON.parse(stdout).projectId)!;
    expect(specRecord.projectType).toBe('spec');

    // No config.json: nothing to copy, the field stays absent (read as `spec`).
    const bare = path.join(tmp, 'bare-dir');
    stdout = '';
    await runTrustPlugins(parseArgs(['trust-plugins', '--cwd', bare, '--workspace', 'typed', 'true']));
    const bareRecord = new WorkspaceRegistry(registryHome).getWorkspace('typed')!.projects.find((p) => p.id === JSON.parse(stdout).projectId)!;
    expect(bareRecord).not.toHaveProperty('projectType');
  });
});
