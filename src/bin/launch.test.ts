import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceRegistry } from '../server/workspace/registry.js';
import { applyNetworkFlags } from '../server/workspace/network-flags.js';
import { WorkspaceFileError, workspaceFilePath } from '../server/workspace/home-workspace.js';
import { WorkspaceSelectionError, type WorkspaceSelectionErrorCode } from '../server/workspace/start-selection.js';
import { StartCancelledError, type StartQuestions } from '../server/workspace/start-rule.js';
import { effectivePublicUrl, localServerUrl } from '../core/workspace/network.js';
import type { StoredWorkspaceRecord, WorkspacesFile } from '../server/workspace/types.js';
import {
  GIT_BINARY_MISSING_CODE,
  hasGitBinary,
  openStartWorkspace,
  parseLaunchArgs,
  prepareStart,
  printStartWarnings,
  requireGitBinary,
  type CliArgs,
  type StartDeps,
} from './launch.js';

/** The refusal a start gets, with its code. */
async function refusal(fn: () => unknown): Promise<WorkspaceSelectionError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof WorkspaceSelectionError) return err;
    throw err;
  }
  throw new Error('expected a WorkspaceSelectionError');
}

async function expectRefused(fn: () => unknown, code: WorkspaceSelectionErrorCode): Promise<WorkspaceSelectionError> {
  const err = await refusal(fn);
  expect(err.code).toBe(code);
  return err;
}

/** The registry file as stored on disk (not the composed view). */
function storedEntries(registryHome: string): StoredWorkspaceRecord[] {
  const file = path.join(registryHome, 'workspaces.json');
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as WorkspacesFile).workspaces;
}

/** A git repository in `dir` (created when absent) — `git init` only, no commit needed by the rule. */
function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

/** A project directory: `.claude4spec/config.json`. */
function projectDir(dir: string): string {
  fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: path.basename(dir) }));
  return dir;
}

/**
 * Scripted answers to the start's questions; a question with no answer given
 * fails the test. `asked` lists the questions in the order they came.
 */
function answering(answers: Partial<StartQuestions> = {}): StartQuestions & { asked: string[] } {
  const asked: string[] = [];
  const unexpected = (q: string) => () => {
    throw new Error(`unexpected start question: ${q}`);
  };
  const wrap = <K extends keyof StartQuestions>(k: K): StartQuestions[K] =>
    ((...a: unknown[]) => {
      asked.push(k);
      return ((answers[k] ?? unexpected(k)) as (...x: unknown[]) => unknown)(...a);
    }) as StartQuestions[K];
  return {
    asked,
    repository: wrap('repository'),
    gitIdentity: wrap('gitIdentity'),
    foundingPlace: wrap('foundingPlace'),
    outsideProject: wrap('outsideProject'),
    convertTarget: wrap('convertTarget'),
    chooseWorkspace: wrap('chooseWorkspace'),
  };
}

/**
 * 2.1.12 — M31 edge cases of the launcher (`npx claude4spec`): the bare command
 * and the start warnings of a listen address beyond loopback.
 */
describe('claude4spec launcher — M31 edge cases', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[ac:ac-gola-komenda-uruchomiona-w-katalogu-z] the bare command run in a project directory that is in no workspace does not register it without an answer', async () => {
    const repo = projectDir(gitRepo(path.join(tmp, 'repo')));
    const configPath = path.join(repo, '.claude4spec', 'config.json');
    const config = fs.readFileSync(configPath, 'utf8');
    const registryHome = path.join(tmp, 'home');
    const registry = new WorkspaceRegistry(registryHome);

    // Bare, no terminal: the question about a project outside the workspaces cannot be asked.
    await expectRefused(() => prepareStart(registry, parseLaunchArgs([], repo)), 'TTY_REQUIRED');
    // Cancelled at the question: the same — nothing registered, nothing written.
    const cancel = answering({ outsideProject: async () => 'cancel' });
    await expect(prepareStart(registry, parseLaunchArgs([], repo), undefined, { questions: cancel })).rejects.toBeInstanceOf(StartCancelledError);
    expect(storedEntries(registryHome)).toEqual([]);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(config);
    expect(fs.readdirSync(path.join(repo, '.claude4spec'))).toEqual(['config.json']);
  });

  it('[ac:ac-start-z-nasluchem-poza-loopbackiem-i] a start listening beyond loopback with no publicUrl warns that handed-out addresses will point at localhost', () => {
    const registry = new WorkspaceRegistry(path.join(tmp, 'home'));
    const base = openStartWorkspace(registry, { name: 'default', port: 4590 });
    const ws = applyNetworkFlags(registry, base, { host: '0.0.0.0' });
    expect(ws.publicUrl).toBeUndefined();

    const printed: string[] = [];
    const warnings = printStartWarnings(ws, (line) => printed.push(line));
    const localhostWarning = printed.find((l) => l.includes('no public URL is set'));
    expect(localhostWarning).toBeDefined();
    expect(localhostWarning).toContain('http://localhost:4590');
    expect(localhostWarning).toContain('MCP connection snippets');
    expect(warnings).toHaveLength(2); // + the no-authentication warning

    // The attribute persists, so the NEXT start (fresh read, no flags) warns again.
    const next = registry.getWorkspace(ws.name)!;
    expect(printStartWarnings(next, () => {}).some((w) => w.includes('localhost:4590'))).toBe(true);

    // An explicit publicUrl silences it; loopback never raises it.
    const withUrl = applyNetworkFlags(registry, next, { publicUrl: 'https://spec.example.com' });
    expect(printStartWarnings(withUrl, () => {}).some((w) => w.includes('no public URL'))).toBe(false);
    expect(printStartWarnings({ defaultPort: 4590 }, () => {})).toEqual([]);
  });
});

/**
 * 2.1.58 (M01 `r7ozfsa9`, sheet `flagi-cli-m01`) — the start flags concern the
 * workspace and the process, never a project: each row's default and where
 * its value goes. No flag carries project configuration or registers a
 * directory as a project.
 */
describe('claude4spec launcher — start flags (M01 flagi-cli-m01)', () => {
  let tmp: string;
  let registryHome: string;
  let registry: WorkspaceRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-flags-'));
    registryHome = path.join(tmp, 'registry');
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const start = (argv: string[], launchDir: string = tmp, network?: Parameters<typeof prepareStart>[2]) =>
    prepareStart(registry, parseLaunchArgs(argv, launchDir), network);
  const ARG_KEYS: Array<keyof CliArgs> = [
    'port',
    'global',
    'yes',
    'initRepo',
    'cwd',
    'launchDir',
    'mode',
    'workspace',
    'noOpen',
    'remoteUrl',
    'host',
    'publicUrl',
  ];

  it('[entity:flagi-cli-m01] the parser reads exactly the sheet\'s flags — --create-project, --name, --pages and --clone are not read, and a start with them registers nothing', async () => {
    expect(Object.keys(parseLaunchArgs([], tmp)).sort()).toEqual([...ARG_KEYS].sort());
    const launchDir = path.join(tmp, 'launch');
    fs.mkdirSync(launchDir);
    for (const argv of [
      ['--create-project'],
      ['--name', 'Spec'],
      ['--name=Spec'],
      ['--pages', 'docs'],
      ['--pages=docs'],
      ['--clone', 'some-project'],
    ]) {
      const args = parseLaunchArgs([...argv, '--global'], launchDir);
      expect(Object.keys(args).sort(), argv.join(' ')).toEqual([...ARG_KEYS].sort());
      expect(Object.values(args), argv.join(' ')).not.toContain('Spec');
      expect(Object.values(args), argv.join(' ')).not.toContain('docs');
      expect(Object.values(args), argv.join(' ')).not.toContain('some-project');
      expect(args.cwd, argv.join(' ')).toBeUndefined();
      const prepared = await prepareStart(registry, args);
      expect(prepared.workspace.projects, argv.join(' ')).toEqual([]);
    }
    expect(fs.readdirSync(launchDir)).toEqual([]);
  });

  it('[entity:flagi-cli-m01#--global] [entity:flagi-cli-m01#--yes] [entity:flagi-cli-m01#--init-repo] --global, --yes and --init-repo default to off and take no value', () => {
    const none = parseLaunchArgs([], tmp);
    expect([none.global, none.yes, none.initRepo]).toEqual([false, false, false]);
    const all = parseLaunchArgs(['--global', '--yes', '--init-repo'], tmp);
    expect([all.global, all.yes, all.initRepo]).toEqual([true, true, true]);
    // A following argument is not consumed as their value.
    expect(parseLaunchArgs(['--yes', '--workspace', 'w'], tmp).workspace).toBe('w');
  });

  it('[entity:flagi-cli-m01#--cwd] --cwd has no default (the selection rule decides) and goes nowhere by itself — only the registry entry it creates records it as the home', async () => {
    expect(parseLaunchArgs([], tmp).cwd).toBeUndefined();
    expect(parseLaunchArgs(['--cwd', 'repo'], tmp).cwd).toBe(path.join(tmp, 'repo'));
    expect(parseLaunchArgs(['--cwd=repo'], tmp).cwd).toBe(path.join(tmp, 'repo'));

    const home = path.join(tmp, 'repo');
    const prepared = await start(['--cwd', 'repo']);
    expect(prepared.workspace.home).toBe(home);
    expect(storedEntries(registryHome).find((w) => w.name === prepared.workspace.name)?.home).toBe(home);
    // The committed description names no path — the home is the registry entry's attribute.
    expect(JSON.parse(fs.readFileSync(workspaceFilePath(home), 'utf8'))).toEqual({ projects: [], plugins: [] });
    expect(prepared.options.cwd).toBe(tmp);
  });

  it('[entity:flagi-cli-m01#--workspace] --workspace has no default (the selection rule decides) and goes to the registry as the name of a new entry', async () => {
    expect(parseLaunchArgs([], tmp).workspace).toBeUndefined();
    expect(parseLaunchArgs(['--workspace=team'], tmp).workspace).toBe('team');
    const prepared = await start(['--workspace', 'team']);
    expect(prepared.workspace.name).toBe('team');
    expect(storedEntries(registryHome).map((w) => w.name)).toEqual(['team']);
    expect(prepared.workspace.home).toBeUndefined();
  });

  it('[entity:flagi-cli-m01#--port] --port defaults to the first free port from 4500 among the entries and goes to the registry entry as defaultPort', async () => {
    expect(parseLaunchArgs([], tmp).port).toBeUndefined();
    expect((await start(['--workspace', 'first'])).options.port).toBe(4500);
    expect((await start(['--workspace', 'second'])).options.port).toBe(4501);
    expect((await start(['--workspace', 'third', '--port', '4700'])).workspace.defaultPort).toBe(4700);
    expect(storedEntries(registryHome).map((w) => [w.name, w.defaultPort])).toEqual([
      ['first', 4500],
      ['second', 4501],
      ['third', 4700],
    ]);
    // The next new entry fills the gap from 4500 up.
    expect((await start(['--workspace', 'fourth'])).options.port).toBe(4502);
  });

  it('[entity:flagi-cli-m01#--host] --host defaults to loopback and goes to the registry entry as bindHost', async () => {
    const network = (args: CliArgs) => (entry: StoredWorkspaceRecord) =>
      applyNetworkFlags(registry, entry, { host: args.host, publicUrl: args.publicUrl });
    const bareArgs = parseLaunchArgs(['--workspace', 'w'], tmp);
    expect(bareArgs.host).toBeUndefined();
    expect((await prepareStart(registry, bareArgs, network(bareArgs))).options.host).toBe('127.0.0.1');

    const args = parseLaunchArgs(['--workspace', 'w', '--host', '0.0.0.0'], tmp);
    const prepared = await prepareStart(registry, args, network(args));
    expect(prepared.options.host).toBe('0.0.0.0');
    expect(storedEntries(registryHome)[0]!.bindHost).toBe('0.0.0.0');
    // `--host=` restores the default.
    const reset = parseLaunchArgs(['--workspace', 'w', '--host='], tmp);
    expect((await prepareStart(registry, reset, network(reset))).options.host).toBe('127.0.0.1');
    expect(storedEntries(registryHome)[0]!.bindHost).toBeUndefined();
  });

  it('[entity:flagi-cli-m01#--public-url] --public-url defaults to http://localhost:<port> and goes to the registry entry as publicUrl', async () => {
    const network = (args: CliArgs) => (entry: StoredWorkspaceRecord) =>
      applyNetworkFlags(registry, entry, { host: args.host, publicUrl: args.publicUrl });
    const bare = parseLaunchArgs(['--workspace', 'w'], tmp);
    expect(bare.publicUrl).toBeUndefined();
    const byDefault = await prepareStart(registry, bare, network(bare));
    expect(storedEntries(registryHome)[0]!.publicUrl).toBeUndefined();
    expect(effectivePublicUrl(byDefault.workspace)).toBe('http://localhost:4500');

    const args = parseLaunchArgs(['--workspace', 'w', '--public-url', 'https://spec.example.com'], tmp);
    const prepared = await prepareStart(registry, args, network(args));
    expect(prepared.workspace.publicUrl).toBe('https://spec.example.com');
    expect(storedEntries(registryHome)[0]!.publicUrl).toBe('https://spec.example.com');
  });

  it('[entity:flagi-cli-m01#--mode] --mode defaults to prod and goes to the registry entry as mode — of a new entry only', async () => {
    expect(parseLaunchArgs([], tmp).mode).toBeUndefined();
    expect((await start(['--workspace', 'p'])).mode).toBe('prod');
    expect((await start(['--workspace', 'd', '--mode', 'dev'])).mode).toBe('dev');
    expect(storedEntries(registryHome).map((w) => [w.name, w.mode])).toEqual([
      ['p', 'prod'],
      ['d', 'dev'],
    ]);
    expect(() => parseLaunchArgs(['--mode', 'fast'], tmp)).toThrow(/--mode must be 'dev' or 'prod'/);
  });

  it('[entity:flagi-cli-m01#--no-open] --no-open defaults to false and goes nowhere — the stored entry is the same with and without it', async () => {
    expect(parseLaunchArgs([], tmp).noOpen).toBe(false);
    expect(parseLaunchArgs(['--no-open'], tmp).noOpen).toBe(true);
    await start(['--workspace', 'a']);
    await start(['--workspace', 'b', '--no-open']);
    const [a, b] = storedEntries(registryHome);
    expect(Object.keys(b!).sort()).toEqual(Object.keys(a!).sort());
    expect(fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8')).not.toMatch(/open"\s*:\s*(true|false)/i);
  });

  it('[entity:flagi-cli-m01#--remote-url] --remote-url has no default and goes nowhere — the process gets it, no file records it', async () => {
    expect(parseLaunchArgs([], tmp).remoteUrl).toBeUndefined();
    expect((await start(['--global'])).options.remoteApiUrl).toBeUndefined();
    const launchDir = path.join(tmp, 'launch');
    fs.mkdirSync(launchDir);
    const prepared = await start(['--global', '--remote-url', 'https://staging.example'], launchDir);
    expect(prepared.options.remoteApiUrl).toBe('https://staging.example');
    expect(fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8')).not.toContain('staging.example');
    expect(fs.readdirSync(launchDir)).toEqual([]);
  });

  it('[entity:flagi-cli-m01#--remote-url] --remote-url is validated once at the start with M24\'s rule (http/https URL); an invalid value refuses, an empty one is absent', async () => {
    for (const argv of [['--remote-url', 'https://staging.example'], ['--remote-url=http://localhost:3001']]) {
      const value = argv.length === 2 ? argv[1] : argv[0]!.slice('--remote-url='.length);
      expect(parseLaunchArgs(argv, tmp).remoteUrl, argv.join(' ')).toBe(value);
    }
    // Not an http(s) URL → the parse throws (the launcher prints INVALID_ARGS and exits 1).
    for (const argv of [['--remote-url', 'foo'], ['--remote-url=foo'], ['--remote-url', 'ftp://example.com']]) {
      expect(() => parseLaunchArgs(argv, tmp), argv.join(' ')).toThrow(/^--remote-url must be an http\(s\) URL, got '/);
    }
    // An address carrying userinfo is refused the same way (ASSUMPTION:dev-0802).
    for (const argv of [['--remote-url', 'https://user:secret@staging.example'], ['--remote-url=https://user@staging.example']]) {
      expect(() => parseLaunchArgs(argv, tmp), argv.join(' ')).toThrow(/^--remote-url must be an http\(s\) URL, got '/);
    }
    // An empty value is no override: the production constant still applies downstream.
    for (const argv of [['--remote-url='], ['--remote-url=  ']]) {
      const args = parseLaunchArgs(argv, tmp);
      expect(args.remoteUrl, argv.join(' ')).toBeUndefined();
    }
    // The validated value is what the server gets; an empty one reaches it as absent.
    expect((await start(['--global', '--remote-url=https://staging.example'])).options.remoteApiUrl).toBe('https://staging.example');
    expect((await start(['--global', '--remote-url='])).options.remoteApiUrl).toBeUndefined();
  });
});

/**
 * 2.1.58 / 2.1.112 (M31 `m31wsel01`, flag combinations `qglsgonq`) — the
 * explicit selectors of the start's workspace selection rule (`--workspace`,
 * `--global`, `--cwd`) and `--port`, through the launcher's own pre-listen
 * sequence.
 */
describe('claude4spec launcher — workspace selection at start, explicit selectors (M31 m31wsel01)', () => {
  let tmp: string;
  let registryHome: string;
  let registry: WorkspaceRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-select-'));
    registryHome = path.join(tmp, 'registry');
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const start = (argv: string[], launchDir: string = tmp, deps?: StartDeps) =>
    prepareStart(registry, parseLaunchArgs(argv, launchDir), undefined, deps);
  const dir = (...segments: string[]) => {
    const d = path.join(tmp, ...segments);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const names = () => storedEntries(registryHome).map((w) => w.name);

  it('[ac:ac-global-otwiera-workspace-default] --global opens workspace default — created when absent, the same entry afterwards', async () => {
    const first = await start(['--global']);
    expect(first.workspace.name).toBe('default');
    expect(first.workspace.home).toBeUndefined();
    await start(['--workspace', 'other']);
    expect((await start(['--global'], dir('anywhere'))).workspace.name).toBe('default');
    expect(names()).toEqual(['default', 'other']);
  });

  it('[ac:ac-global-razem-z-workspace-konczy-start] --global together with --workspace is refused GLOBAL_FLAG_CONFLICT before anything is written', async () => {
    await expectRefused(() => start(['--global', '--workspace', 'team']), 'GLOBAL_FLAG_CONFLICT');
    await expectRefused(() => start(['--global', '--workspace', 'default']), 'GLOBAL_FLAG_CONFLICT');
    expect(names()).toEqual([]);
  });

  it('[ac:ac-global-razem-z-cwd-konczy-start-odmow] --global together with --cwd is refused GLOBAL_FLAG_CONFLICT before anything is written', async () => {
    const home = path.join(tmp, 'repo');
    await expectRefused(() => start(['--global', '--cwd', home]), 'GLOBAL_FLAG_CONFLICT');
    expect(names()).toEqual([]);
    expect(fs.existsSync(home)).toBe(false);
  });

  it('[ac:ac-start-z-jawnym-cwd-nie-zadaje-zadnego] a start with an explicit --cwd asks no question — not even in a repository subdirectory or a directory without one', async () => {
    const questions = answering();
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    expect((await start(['--cwd', sub], tmp, { questions })).workspace.home).toBe(sub);
    expect((await start(['--cwd', '.'], dir('plain'), { questions })).workspace.home).toBe(path.join(tmp, 'plain'));
    expect(questions.asked).toEqual([]);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
  });

  it('[ac:ac-cwd-dir-na-katalogu-ktory-nie-jest-ho] --cwd on a directory that is no entry\'s home creates a registry entry with that home', async () => {
    await start(['--workspace', 'default']);
    const repo = dir('team-repo');
    const prepared = await start(['--cwd', repo]);
    const entry = storedEntries(registryHome).find((w) => w.name === prepared.workspace.name)!;
    expect(entry.home).toBe(repo);
    expect(entry.projects).toBeUndefined();
    expect(names()).toEqual(['default', 'team-repo']);
    // Selected and served: the view of that home.
    expect(prepared.workspace.home).toBe(repo);
    expect(prepared.options.workspace).toBe(prepared.workspace);
  });

  it('[ac:ac-cwd-home-wybiera-workspace-default] --cwd $HOME selects workspace default', async () => {
    const fakeHome = dir('user-home');
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
    try {
      await start(['--workspace', 'other']);
      const prepared = await start(['--cwd', fakeHome]);
      expect(prepared.workspace.name).toBe('default');
      expect(prepared.workspace.home).toBeUndefined();
      // No entry got $HOME as its home.
      expect(storedEntries(registryHome).some((w) => w.home !== undefined)).toBe(false);
      expect(names()).toEqual(['other', 'default']);
      // The same with --workspace default; another name is refused.
      expect((await start(['--workspace', 'default', '--cwd', fakeHome])).workspace.name).toBe('default');
      await expectRefused(() => start(['--workspace', 'other', '--cwd', fakeHome]), 'WORKSPACE_HOME_MISMATCH');
    } finally {
      homedir.mockRestore();
    }
  });

  it('[ac:ac-cwd-wskazujace-istniejacy-wpis-urucho] --cwd naming an existing entry, run with another --port, persists that entry\'s new defaultPort', async () => {
    const repo = dir('repo');
    const first = await start(['--cwd', repo]);
    expect(first.options.port).toBe(4500);

    const again = await start(['--cwd', repo, '--port', '4777']);
    expect(again.workspace.name).toBe(first.workspace.name);
    expect(again.options.port).toBe(4777);
    // Persisted: a fresh registry reads the new port, and no second entry appeared.
    expect(new WorkspaceRegistry(registryHome).getWorkspace(first.workspace.name)!.defaultPort).toBe(4777);
    expect(names()).toEqual([first.workspace.name]);
    // The next start without --port keeps it.
    expect((await start(['--cwd', repo])).options.port).toBe(4777);
  });

  it('[ac:ac-cwd-wskazujace-katalog-projektu-z-cla] --cwd naming a project directory (with .claude4spec/config.json) is refused with CWD_IS_PROJECT', async () => {
    const repo = gitRepo(dir('mono'));
    const project = projectDir(dir('mono', 'specs', 'app'));

    const err = await expectRefused(() => start(['--cwd', project]), 'CWD_IS_PROJECT');
    expect(err.message).toContain(project);
    // The hint: a start without flags in that directory, or --global.
    expect(err.hint).toContain(`without flags in ${project}`);
    expect(err.hint).toContain('--global');
    // Nothing was written: no entry, no workspace description in the project or the repository.
    expect(names()).toEqual([]);
    expect(fs.readdirSync(path.join(project, '.claude4spec'))).toEqual(['config.json']);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
  });

  it('[ac:ac-cwd-wskazujace-podkatalog-katalogu-do] --cwd naming a subdirectory of an existing entry\'s home is refused with CWD_INSIDE_HOME and the home as hint', async () => {
    const home = dir('repo');
    await start(['--cwd', home]);
    const sub = dir('repo', 'services');

    const err = await expectRefused(() => start(['--cwd', sub]), 'CWD_INSIDE_HOME');
    expect(err.message).toContain(home);
    expect(err.hint).toBe(`pass --cwd ${home}`);
    expect(names()).toEqual(['repo']);
    expect(fs.existsSync(workspaceFilePath(sub))).toBe(false);
  });

  it('[section:qglsgonq] --cwd under a workspace that the walk-up to the repository root finds (no registry entry yet) is refused CWD_INSIDE_HOME', async () => {
    const repo = gitRepo(dir('cloned'));
    fs.mkdirSync(path.join(repo, '.claude4spec'), { recursive: true });
    fs.writeFileSync(workspaceFilePath(repo), JSON.stringify({ projects: [], plugins: [] }));
    const sub = dir('cloned', 'services', 'billing');

    const err = await expectRefused(() => start(['--cwd', sub]), 'CWD_INSIDE_HOME');
    expect(err.hint).toBe(`pass --cwd ${repo}`);
    expect(names()).toEqual([]);
    expect(fs.existsSync(workspaceFilePath(sub))).toBe(false);
    // The home itself is accepted.
    expect((await start(['--cwd', repo])).workspace.home).toBe(repo);
  });

  it('[ac:ac-cwd-wskazuje-na-nieistniejacy-katalo] --cwd naming a directory that does not exist creates it as the home of a new entry', async () => {
    const home = path.join(tmp, 'not', 'yet');
    expect(fs.existsSync(home)).toBe(false);
    const prepared = await start(['--cwd', home]);
    expect(fs.statSync(home).isDirectory()).toBe(true);
    expect(prepared.workspace.home).toBe(home);
    expect(storedEntries(registryHome).find((w) => w.name === prepared.workspace.name)!.home).toBe(home);
    // Its description exists from the start: the view opened on it, .gitignore covers local/.
    expect(JSON.parse(fs.readFileSync(workspaceFilePath(home), 'utf8'))).toEqual({ projects: [], plugins: [] });
    expect(fs.readFileSync(path.join(home, '.claude4spec', '.gitignore'), 'utf8')).toBe('local/\n');
  });

  it('[ac:ac-mode-dev-prod-seeduje-pole-mode-wy] --mode seeds mode only of a newly created workspace; for an existing one it is ignored', async () => {
    const created = await start(['--workspace', 'w', '--mode', 'dev']);
    expect(created.mode).toBe('dev');
    expect(created.options.mode).toBe('dev');

    const existing = await start(['--workspace', 'w', '--mode', 'prod']);
    expect(existing.mode).toBe('dev');
    expect(existing.options.mode).toBe('dev');
    expect(storedEntries(registryHome)[0]!.mode).toBe('dev');
  });

  it('[ac:ac-nowy-wpis-tworzony-z-cwd-ktorego-nazw] a new entry created from --cwd whose name collides with an existing entry gets the suffix -2', async () => {
    await start(['--workspace', 'repo']);
    const repo = dir('elsewhere', 'repo');
    const prepared = await start(['--cwd', repo]);
    expect(prepared.workspace.name).toBe('repo-2');
    expect(prepared.workspace.home).toBe(repo);
    // A third directory of the same name: -3.
    expect((await start(['--cwd', dir('third', 'repo')])).workspace.name).toBe('repo-3');
  });

  it('[ac:ac-port-3000-uzywa-portu-3000-dla-insta] [ac:ac-port-n-ustawia-port-workspace-u-wybra] --port 3000 without --cwd and --workspace listens on 3000 — the port of the workspace the rule selected, persisted on it', async () => {
    const repo = gitRepo(dir('repo'));
    const prepared = await start(['--port', '3000'], repo);
    expect(prepared.workspace.home).toBe(repo);
    expect(prepared.workspace.defaultPort).toBe(3000);
    expect(prepared.options.port).toBe(3000);
    // Persisted on the selected entry: the next start without --port keeps it.
    expect((await start([], repo)).options.port).toBe(3000);
    // With --global the same: it lands on `default`.
    const global = await start(['--global', '--port', '3001']);
    expect([global.workspace.name, global.options.port]).toEqual(['default', 3001]);
  });

  it('[ac:ac-port-nie-wybiera-workspace-u-start-z] --port does not select a workspace: a start with --port n and no selector opens the workspace the rule selects', async () => {
    await start(['--workspace', 'b', '--port', '4601']);
    const repo = gitRepo(dir('repo'));
    const home = await start(['--cwd', repo]);
    // A bare start in the repository with b's old port moved away: the repository's workspace, not b.
    const prepared = await start(['--port', '4700'], repo);
    expect(prepared.workspace.name).toBe(home.workspace.name);
    expect(prepared.options.port).toBe(4700);
    expect(storedEntries(registryHome).map((w) => [w.name, w.defaultPort])).toEqual([
      ['b', 4601],
      [home.workspace.name, 4700],
    ]);
  });

  it('[ac:ac-port-n-gdy-n-jest-defaultport-innego] [ac:ac-port-n-podany-z-workspace-albo-cwd-gd] --port n, when n is another entry\'s defaultPort, is refused PORT_TAKEN_BY_WORKSPACE with the hint --workspace <name> of that entry', async () => {
    await start(['--workspace', 'a', '--port', '4600']);
    await start(['--workspace', 'b', '--port', '4601']);
    const home = dir('home-repo');
    await start(['--cwd', home, '--port', '4602']);
    const before = fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8');

    const taken = await expectRefused(() => start(['--workspace', 'a', '--port', '4601']), 'PORT_TAKEN_BY_WORKSPACE');
    expect(taken.message).toContain("'b'");
    expect(taken.hint).toContain('--workspace b');
    await expectRefused(() => start(['--cwd', home, '--port', '4601']), 'PORT_TAKEN_BY_WORKSPACE');
    await expectRefused(() => start(['--global', '--port', '4600']), 'PORT_TAKEN_BY_WORKSPACE');
    // New entries too: neither is created on a taken port — nor a workspace founded by a bare command.
    await expectRefused(() => start(['--workspace', 'c', '--port', '4600']), 'PORT_TAKEN_BY_WORKSPACE');
    await expectRefused(() => start(['--cwd', dir('other-repo'), '--port', '4600']), 'PORT_TAKEN_BY_WORKSPACE');
    const repo = gitRepo(dir('fresh-repo'));
    await expectRefused(() => start(['--port', '4600'], repo), 'PORT_TAKEN_BY_WORKSPACE');
    // Nothing changed.
    expect(fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8')).toBe(before);
    expect(fs.existsSync(workspaceFilePath(path.join(tmp, 'other-repo')))).toBe(false);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
  });

  it('[ac:ac-start-procesu-ktorego-lastopenedproje] a start whose lastOpenedProject names a project no longer in the workspace opens /welcome', async () => {
    const ws = (await start(['--workspace', 'default'])).workspace;
    const project = registry.registerProject(ws, gitRepo(dir('spec')));
    registry.touchLastOpened('default', project.id);
    expect((await start(['--workspace', 'default'])).openPath).toBe(`/p/${project.id}/`);

    registry.removeProject(registry.getWorkspace('default')!, project.id);
    const prepared = await start(['--workspace', 'default']);
    expect(prepared.workspace.lastOpenedProject).toBe(project.id);
    expect(prepared.openPath).toBe('/welcome');
  });

  it('[ac:ac-start-procesu-otwiera-w-przegladarce] the start opens the local address of the workspace\'s last opened project', async () => {
    const ws = (await start(['--workspace', 'default'])).workspace;
    const a = registry.registerProject(ws, gitRepo(dir('a')));
    const b = registry.registerProject(registry.getWorkspace('default')!, gitRepo(dir('b')));
    registry.touchLastOpened('default', b.id);
    registry.touchLastOpened('default', a.id);
    applyNetworkFlags(registry, storedEntries(registryHome)[0]!, { publicUrl: 'https://spec.example.com' });

    const prepared = await start(['--workspace', 'default']);
    expect(prepared.openPath).toBe(`/p/${a.id}/`);
    // The local address (loopback :defaultPort), never publicUrl — what `startServer` returns as `url`.
    const local = localServerUrl({ defaultPort: prepared.options.port, bindHost: prepared.options.host });
    expect(`${local}${prepared.openPath}`).toBe(`http://localhost:4500/p/${a.id}/`);
    expect(`${local}${prepared.openPath}`).not.toContain('spec.example.com');
  });

  it('[ac:ac-start-procesu-w-workspace-ie-bez-osta] a start in a workspace with no last opened project opens /welcome', async () => {
    const prepared = await start(['--workspace', 'default']);
    expect(prepared.workspace.lastOpenedProject).toBeUndefined();
    expect(prepared.openPath).toBe('/welcome');
    // Projects alone do not change it — only an opened one does.
    registry.registerProject(prepared.workspace, gitRepo(dir('spec')));
    expect((await start(['--workspace', 'default'])).openPath).toBe('/welcome');
  });

  it('[ac:ac-workspace-x-cwd-y-gdy-x-ma-inny-katal] --workspace X --cwd Y, when X has another home or is a registry workspace, is refused with WORKSPACE_HOME_MISMATCH', async () => {
    await start(['--workspace', 'reg']);
    const h1 = dir('repo-1');
    const h2 = dir('repo-2');
    await start(['--workspace', 'team', '--cwd', h1]);
    const before = fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8');

    // X is a registry workspace.
    expect((await expectRefused(() => start(['--workspace', 'reg', '--cwd', h2]), 'WORKSPACE_HOME_MISMATCH')).message).toContain('registry workspace');
    // X has another home.
    expect((await expectRefused(() => start(['--workspace', 'team', '--cwd', h2]), 'WORKSPACE_HOME_MISMATCH')).hint).toContain(h1);
    // Y is the home of another entry.
    await expectRefused(() => start(['--workspace', 'fresh', '--cwd', h1]), 'WORKSPACE_HOME_MISMATCH');
    expect(fs.readFileSync(path.join(registryHome, 'workspaces.json'), 'utf8')).toBe(before);
    expect(fs.existsSync(workspaceFilePath(h2))).toBe(false);
  });

  it('[ac:ac-workspace-x-uruchomione-wewnatrz-kata] --workspace X run inside the home of another workspace selects X', async () => {
    const home = dir('team-repo');
    await start(['--cwd', home, '--workspace', 'team']);
    const inside = dir('team-repo', 'specs');
    expect((await start([], inside)).workspace.name).toBe('team');
    expect((await start(['--workspace', 'solo'], inside)).workspace.name).toBe('solo');
    expect((await start(['--workspace', 'solo'], home)).workspace.name).toBe('solo');
  });

  it('[section:qglsgonq] the flag combination table: --workspace X --cwd Y creates X with home Y or selects X when its home is Y; --port creates with that port or overrides and persists it', async () => {
    const y = dir('y');
    // --workspace X --cwd Y, no X → new X with home Y.
    const created = await start(['--workspace', 'x', '--cwd', y]);
    expect([created.workspace.name, created.workspace.home]).toEqual(['x', y]);
    // --workspace X --cwd Y, X has home Y → X.
    expect((await start(['--workspace', 'x', '--cwd', y])).workspace.name).toBe('x');
    // --workspace X --port n, no X → new registry X with defaultPort n.
    const reg = await start(['--workspace', 'r', '--port', '4650']);
    expect([reg.workspace.home, reg.options.port]).toEqual([undefined, 4650]);
    // --workspace X --port n, X has another port → X, port overridden and persisted.
    expect((await start(['--workspace', 'r', '--port', '4651'])).options.port).toBe(4651);
    expect(new WorkspaceRegistry(registryHome).getWorkspace('r')!.defaultPort).toBe(4651);
    // --cwd Y --port n, no entry with home Y → new entry with home Y and defaultPort n.
    const z = dir('z');
    const withPort = await start(['--cwd', z, '--port', '4660']);
    expect([withPort.workspace.home, withPort.options.port]).toEqual([z, 4660]);
    // --cwd Y --port n, the entry with home Y has another port → that entry, overridden.
    expect((await start(['--cwd', z, '--port', '4661'])).workspace.name).toBe(withPort.workspace.name);
    expect(new WorkspaceRegistry(registryHome).getWorkspace(withPort.workspace.name)!.defaultPort).toBe(4661);
    // --cwd . → the launch directory, as --cwd Y.
    const here = dir('here');
    expect((await start(['--cwd', '.'], here)).workspace.home).toBe(here);
  });
});

/**
 * 2.1.112 (M31 `m31wsel01` steps 3–5, `ifqochdk`, `sgthrajg`; M01 `r7ozfsa9`)
 * — the bare command: the walk-up to a workspace description, the project
 * directory, and founding a workspace in the repository, with the start's
 * questions (scripted here, or the no-terminal answers of `--yes` /
 * `--init-repo`).
 */
describe('claude4spec launcher — the bare command (M31 m31wsel01 steps 3–5)', () => {
  let tmp: string;
  let registryHome: string;
  let registry: WorkspaceRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-bare-'));
    registryHome = path.join(tmp, 'registry');
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const start = (argv: string[], launchDir: string, deps?: StartDeps) =>
    prepareStart(registry, parseLaunchArgs(argv, launchDir), undefined, deps);
  const dir = (...segments: string[]) => {
    const d = path.join(tmp, ...segments);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const names = () => storedEntries(registryHome).map((w) => w.name);
  const registryWorkspace = (name: string, projects: string[]) => {
    const ws = registry.selectOrCreate({ name, open: false });
    for (const p of projects) registry.registerProject(registry.getWorkspace(ws.name)!, p);
  };

  it('[ac:ac-gola-komenda-w-korzeniu-repozytorium] [ac:ac-gola-komenda-w-korzeniu-repozytorium-2] [ac:ac-start-bez-terminala-w-korzeniu-repozy] [ac:ac-workspace-zalozony-gola-komenda-ma-wp] the bare command in a repository root without a workspace founds one there, asking nothing — workspace.json, .gitignore and a registry entry with that home', async () => {
    const repo = gitRepo(dir('repo'));
    const questions = answering();
    const prepared = await start([], repo, { questions });
    expect(questions.asked).toEqual([]);
    expect(prepared.workspace.home).toBe(repo);
    expect(prepared.workspace.name).toBe('repo');
    expect(JSON.parse(fs.readFileSync(workspaceFilePath(repo), 'utf8'))).toEqual({ projects: [], plugins: [] });
    expect(fs.readFileSync(path.join(repo, '.claude4spec', '.gitignore'), 'utf8')).toBe('local/\n');
    expect(storedEntries(registryHome).map((w) => [w.name, w.home])).toEqual([['repo', repo]]);
    // Without a terminal the same: no question is needed at the root.
    const other = gitRepo(dir('other'));
    expect((await start([], other)).workspace.home).toBe(other);
  });

  it('[ac:ac-otwarcie-workspace-u-walk-upem-do-wor] [section:m31wsel01] the walk-up of a bare command opens an unregistered home and creates its missing registry entry, keeping its description', async () => {
    // A cloned team repository: workspace.json exists, no registry entry.
    const clone = gitRepo(dir('clone'));
    fs.mkdirSync(path.join(clone, '.claude4spec'), { recursive: true });
    const description = JSON.stringify({ projects: [{ id: 'app', path: 'app' }], plugins: [] });
    fs.writeFileSync(workspaceFilePath(clone), description);
    const prepared = await start([], dir('clone', 'app'), { questions: answering() });
    expect(prepared.workspace.name).toBe('clone');
    expect(prepared.workspace.home).toBe(clone);
    expect(prepared.workspace.projects.map((p) => p.id)).toEqual(['app']);
    expect(fs.readFileSync(workspaceFilePath(clone), 'utf8')).toBe(description);
    expect(storedEntries(registryHome).map((w) => [w.name, w.home])).toEqual([['clone', clone]]);
    // The next bare start selects that entry — no second one.
    expect((await start([], clone)).workspace.name).toBe('clone');
    expect(names()).toEqual(['clone']);
  });

  it('[ac:ac-walk-up-do-workspace-json-w-repozytor] the walk-up to workspace.json in a repository does not go above the repository root', async () => {
    const outer = dir('outer');
    fs.mkdirSync(path.join(outer, '.claude4spec'), { recursive: true });
    fs.writeFileSync(workspaceFilePath(outer), JSON.stringify({ projects: [], plugins: [] }));
    const inner = gitRepo(dir('outer', 'inner'));

    const prepared = await start([], inner, { questions: answering() });
    // Not the outer workspace: a new one founded in the inner repository's root.
    expect(prepared.workspace.home).toBe(inner);
    expect(fs.existsSync(workspaceFilePath(inner))).toBe(true);
    expect(storedEntries(registryHome).some((w) => w.home === outer)).toBe(false);
  });

  it('[ac:ac-gola-komenda-w-podkatalogu-repozytori] [ac:ac-enter-w-pytaniu-o-miejsce-zalozenia-w] the bare command in a repository subdirectory asks where to found the workspace — the root (default), here, or cancel', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');

    // Cancel: nothing on disk or in the registry.
    const cancel = answering({ foundingPlace: async () => 'cancel' });
    await expect(start([], sub, { questions: cancel })).rejects.toBeInstanceOf(StartCancelledError);
    expect(cancel.asked).toEqual(['foundingPlace']);
    expect(names()).toEqual([]);
    expect(fs.existsSync(path.join(repo, '.claude4spec'))).toBe(false);

    // The question names the repository root and the launch directory.
    const seen: string[][] = [];
    const root = answering({
      foundingPlace: async (r, h) => {
        seen.push([r, h]);
        return 'root';
      },
    });
    expect((await start([], sub, { questions: root })).workspace.home).toBe(repo);
    expect(seen).toEqual([[repo, sub]]);
    expect(fs.existsSync(workspaceFilePath(sub))).toBe(false);
  });

  it('[ac:ac-gola-komenda-w-podkatalogu-repozytori] the answer "here" founds the workspace in the launch directory', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const prepared = await start([], sub, { questions: answering({ foundingPlace: async () => 'here' }) });
    expect(prepared.workspace.home).toBe(sub);
    expect(fs.existsSync(workspaceFilePath(sub))).toBe(true);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
  });

  it('[ac:ac-yes-w-podkatalogu-repozytorium-bez-wo] [ac:ac-gola-komenda-npx-inharness-ai-claude4-2] [ac:ac-gola-komenda-npx-inharness-ai-claude4-3] --yes in a repository subdirectory founds the workspace in the root without asking — nothing is created in the launch directory, no project config', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const prepared = await start(['--yes'], sub);
    expect(prepared.workspace.home).toBe(repo);
    expect(fs.readdirSync(sub)).toEqual([]);
    expect(fs.existsSync(path.join(repo, '.claude4spec', 'config.json'))).toBe(false);
  });

  it('[ac:ac-start-bez-terminala-gdy-regula-wyboru] a start without a terminal that needs a question, without --yes, is refused TTY_REQUIRED — nothing written', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const err = await expectRefused(() => start([], sub), 'TTY_REQUIRED');
    expect(err.hint).toContain('--yes');
    await expectRefused(() => start([], dir('plain')), 'TTY_REQUIRED');
    expect(names()).toEqual([]);
    expect(fs.existsSync(path.join(repo, '.claude4spec'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'plain', '.git'))).toBe(false);
  });

  it('[ac:ac-gola-komenda-uruchomiona-w-konczy-sta] the bare command run in ~ (or /) is refused HOME_DIR_NOT_ALLOWED with the hint --global', async () => {
    const fakeHome = dir('user-home');
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
    try {
      const err = await expectRefused(() => start(['--yes', '--init-repo'], fakeHome), 'HOME_DIR_NOT_ALLOWED');
      expect(err.hint).toContain('--global');
      expect(fs.readdirSync(fakeHome)).toEqual([]);
      expect(names()).toEqual([]);
    } finally {
      homedir.mockRestore();
    }
  });

  it('[ac:ac-gola-komenda-w-repozytorium-ktorego-k] the bare command in a repository whose root is $HOME is refused HOME_DIR_NOT_ALLOWED', async () => {
    const fakeHome = gitRepo(dir('user-home'));
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
    try {
      const sub = dir('user-home', 'code');
      await expectRefused(() => start(['--yes'], sub), 'HOME_DIR_NOT_ALLOWED');
      expect(fs.existsSync(path.join(fakeHome, '.claude4spec'))).toBe(false);
      expect(names()).toEqual([]);
    } finally {
      homedir.mockRestore();
    }
  });

  it('[ac:ac-niesledzony-i-nieignorowany-workspace] an untracked, not ignored workspace.json below the founding place in the same repository refuses the bare command WORKSPACE_NESTED; an ignored one does not count', async () => {
    const repo = gitRepo(dir('repo'));
    const nested = dir('repo', 'team');
    fs.mkdirSync(path.join(nested, '.claude4spec'), { recursive: true });
    fs.writeFileSync(workspaceFilePath(nested), JSON.stringify({ projects: [], plugins: [] }));

    const err = await expectRefused(() => start([], repo), 'WORKSPACE_NESTED');
    expect(err.message).toContain(nested);
    expect(fs.existsSync(path.join(repo, '.claude4spec'))).toBe(false);
    expect(names()).toEqual([]);

    // Ignored by the repository: not a workspace of the repository.
    fs.writeFileSync(path.join(repo, '.gitignore'), 'team/\n');
    expect((await start([], repo)).workspace.home).toBe(repo);
  });

  it('[section:ifqochdk] a registry entry whose home lies under the founding place refuses WORKSPACE_NESTED too', async () => {
    const repo = gitRepo(dir('repo'));
    const nested = dir('repo', 'svc');
    await start(['--cwd', nested], tmp);
    // Its description is ignored by the repository — the entry still counts.
    fs.writeFileSync(path.join(repo, '.gitignore'), 'svc/\n');
    await expectRefused(() => start([], repo), 'WORKSPACE_NESTED');
  });

  it('[ac:ac-gola-komenda-w-katalogu-projektu-nale] [ac:ac-gola-komenda-w-podkatalogu-projektu-t] the bare command in a project directory (or below it) of one registry workspace opens that workspace without a question', async () => {
    const repo = gitRepo(dir('repo'));
    const project = projectDir(repo);
    registryWorkspace('solo', [project]);
    registryWorkspace('other', []);
    const questions = answering();
    expect((await start([], project, { questions })).workspace.name).toBe('solo');
    expect((await start([], dir('repo', 'pages', 'deep'), { questions })).workspace.name).toBe('solo');
    expect(questions.asked).toEqual([]);
    // No workspace was founded in the repository.
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
    expect(names()).toEqual(['solo', 'other']);
  });

  it('[ac:ac-gola-komenda-bez-terminala-w-katalogu] the bare command without a terminal in a project of several registry workspaces is refused AMBIGUOUS_WORKSPACE with the candidates; an answer selects', async () => {
    const project = projectDir(gitRepo(dir('repo')));
    registryWorkspace('a', [project]);
    registryWorkspace('b', [project]);
    const err = await expectRefused(() => start([], project), 'AMBIGUOUS_WORKSPACE');
    expect(err.message).toContain('a, b');
    const choose = answering({ chooseWorkspace: async (_dir, candidates) => candidates[1] ?? null });
    expect((await start([], project, { questions: choose })).workspace.name).toBe('b');
    expect(choose.asked).toEqual(['chooseWorkspace']);
  });

  it('[ac:ac-enter-w-pytaniu-o-projekt-spoza-works] the default answer about a project outside the workspaces — "globally" — registers the project in workspace default', async () => {
    const project = projectDir(gitRepo(dir('repo')));
    const prepared = await start(['--yes'], project);
    expect(prepared.workspace.name).toBe('default');
    expect(prepared.workspace.projects.map((p) => path.resolve(p.cwd))).toEqual([project]);
    expect(storedEntries(registryHome).find((w) => w.name === 'default')!.projects!.map((p) => p.cwd)).toEqual([project]);
    // No workspace founded, no project config rewritten.
    expect(fs.existsSync(workspaceFilePath(project))).toBe(false);
    // The next bare start finds it in default without a question.
    expect((await start([], project, { questions: answering() })).workspace.name).toBe('default');
  });

  it('[ac:ac-w-katalogu-projektu-bez-repozytorium] in a project directory without a repository the repository question comes before the question about a project outside the workspaces', async () => {
    const project = projectDir(dir('loose'));
    const questions = answering({
      repository: async () => true,
      gitIdentity: async () => ({ name: 'Test', email: 'test@example.com' }),
      outsideProject: async (_dir, ctx) => {
        expect(ctx.freshRepository).toBe(true);
        return 'global';
      },
    });
    const prepared = await start([], project, { questions });
    expect(questions.asked.filter((q) => q !== 'gitIdentity')).toEqual(['repository', 'outsideProject']);
    expect(fs.existsSync(path.join(project, '.git'))).toBe(true);
    expect(prepared.workspace.name).toBe('default');
  });

  it('[ac:ac-lokalny-start-z-yes-bez-init-repo-w-k] a local start with --yes and without --init-repo in a directory without a repository is refused GIT_REPO_REQUIRED; --init-repo creates it and founds the workspace', async () => {
    const plain = dir('plain');
    await expectRefused(() => start(['--yes'], plain), 'GIT_REPO_REQUIRED');
    expect(fs.readdirSync(plain)).toEqual([]);
    expect(names()).toEqual([]);
    // Answered "no" at the question: the same refusal.
    await expectRefused(() => start([], plain, { questions: answering({ repository: async () => false }) }), 'GIT_REPO_REQUIRED');

    const identity = { name: 'Test', email: 'test@example.com' };
    const fake: StartDeps['git'] = {
      repoRoot: async () => ({ status: 'not-a-repo' }),
      findFiles: async () => ({ status: 'ok', paths: [] }),
      initRepo: async (d, id) => {
        if (id === undefined) return { status: 'identity-missing' };
        expect(id).toEqual(identity);
        fs.mkdirSync(path.join(d, '.git'));
        return { status: 'initialized', root: d, sha: '0'.repeat(40), branch: 'main' };
      },
    };
    const consent = answering({ repository: async () => true, gitIdentity: async () => identity });
    const prepared = await start([], plain, { questions: consent, git: fake });
    expect(consent.asked).toEqual(['repository', 'gitIdentity']);
    expect(prepared.workspace.home).toBe(plain);
    expect(fs.existsSync(workspaceFilePath(plain))).toBe(true);
  });

  it('[ac:ac-lokalny-start-z-yes-bez-tozsamosci-gi] a local start with --yes when the repository must be created and git has no identity is refused GIT_IDENTITY_MISSING', async () => {
    const plain = dir('plain');
    const noIdentity: StartDeps['git'] = {
      repoRoot: async () => ({ status: 'not-a-repo' }),
      findFiles: async () => ({ status: 'ok', paths: [] }),
      initRepo: async () => ({ status: 'identity-missing' }),
    };
    await expectRefused(() => start(['--yes', '--init-repo'], plain, { git: noIdentity }), 'GIT_IDENTITY_MISSING');
    expect(fs.readdirSync(plain)).toEqual([]);
    expect(names()).toEqual([]);
  });

  it('[section:ifqochdk] a git error other than "no repository" stops the start with git\'s message', async () => {
    const broken: StartDeps['git'] = {
      repoRoot: async () => ({ status: 'error', message: 'fatal: detected dubious ownership in repository' }),
      findFiles: async () => ({ status: 'ok', paths: [] }),
      initRepo: async () => ({ status: 'error', message: 'unreachable' }),
    };
    await expect(start(['--yes', '--init-repo'], dir('x'), { git: broken })).rejects.toThrow(/dubious ownership/);
    expect(names()).toEqual([]);
  });

  it('[ac:ac-gola-komenda-w-katalogu-projektu-spoz] [section:udmmamcq] the answer "convert" turns the root project into a project of a workspace with its home in the repository, and the start opens that home', async () => {
    const repo = fs.realpathSync(projectDir(gitRepo(dir('repo'))));
    fs.writeFileSync(path.join(repo, 'README.md'), '# Readme\n');
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...a], { cwd: repo });
    git('add', '-A');
    git('commit', '-q', '-m', 'init');

    const seen: Array<{ convertible: boolean; target?: string }> = [];
    const questions = answering({
      outsideProject: async (_dir, ctx) => {
        seen.push({ convertible: ctx.convertible });
        return 'convert';
      },
      convertTarget: async (_dir, dflt) => {
        seen.push({ convertible: true, target: dflt });
        return dflt;
      },
    });
    const prepared = await start([], repo, { questions });
    expect(questions.asked).toEqual(['outsideProject', 'convertTarget']);
    expect(seen).toEqual([{ convertible: true }, { convertible: true, target: 'repo' }]);
    expect(prepared.converted).toMatchObject({ home: repo, id: 'repo', path: 'repo' });
    expect(prepared.workspace.home).toBe(repo);
    expect(prepared.workspace.projects.map((p) => p.id)).toEqual(['repo']);
    expect(fs.existsSync(path.join(repo, 'repo', '.claude4spec', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'README.md'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(workspaceFilePath(repo), 'utf8')).projects).toEqual([{ id: 'repo', path: 'repo' }]);
    // No registry workspace holds the project; the next bare start opens the home without a question.
    expect(storedEntries(registryHome).filter((w) => w.home === undefined).flatMap((w) => w.projects ?? [])).toEqual([]);
    expect((await start([], repo, { questions: answering() })).workspace.home).toBe(repo);
  });

  it('[section:sgthrajg] a cancelled second confirmation of the conversion cancels the start with nothing changed', async () => {
    const repo = projectDir(gitRepo(dir('repo')));
    let converted = false;
    const questions = answering({ outsideProject: async () => 'convert', convertTarget: async () => null });
    await expect(
      start([], repo, {
        questions,
        convert: async () => {
          converted = true;
          throw new Error('unreachable');
        },
      }),
    ).rejects.toBeInstanceOf(StartCancelledError);
    expect(converted).toBe(false);
    expect(names()).toEqual([]);
    expect(fs.readdirSync(path.join(repo, '.claude4spec'))).toEqual(['config.json']);
  });

  it('[ac:ac-pytanie-o-projekt-spoza-workspace-ow] the conversion is not offered for a codebase project, nor below the repository root; "convert" answered anyway cancels', async () => {
    const code = projectDir(gitRepo(dir('code')));
    fs.writeFileSync(
      path.join(code, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'code', projectType: 'codebase' }),
    );
    const flags: boolean[] = [];
    const ask = () =>
      answering({
        outsideProject: async (_dir, ctx) => {
          flags.push(ctx.convertible);
          return 'convert';
        },
      });
    await expect(start([], code, { questions: ask() })).rejects.toBeInstanceOf(StartCancelledError);
    gitRepo(dir('mono'));
    const nested = projectDir(dir('mono', 'specs'));
    await expect(start([], nested, { questions: ask() })).rejects.toBeInstanceOf(StartCancelledError);
    expect(flags).toEqual([false, false]);
    expect(names()).toEqual([]);
  });

  it('[section:whxy8m3r] lastOpened selects nothing: the most recently opened workspace is not picked by a bare command', async () => {
    await start(['--workspace', 'recent'], tmp);
    const repo = gitRepo(dir('repo'));
    const prepared = await start([], repo);
    expect(prepared.workspace.name).toBe('repo');
    expect(names()).toEqual(['recent', 'repo']);
  });
});

/**
 * 2.1.58 (M31 `ssn335r8`) — the start of a workspace with a home, through the
 * launcher's own pre-listen sequence (`prepareStart`, which `claude4spec.ts`
 * runs before `startServer(prepared.options)`): `workspace.json` is read once,
 * strictly, after `.claude4spec/.gitignore` is ensured, and the server gets the
 * launcher's registry and view, so it reads nothing again.
 */
describe('claude4spec launcher — the start of a workspace with a home (M31 ssn335r8)', () => {
  let tmp: string;
  let registryHome: string;
  let home: string;
  let file: string;
  let gitignore: string;
  let gitignoreAtRead: boolean[];
  let read: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-home-'));
    registryHome = path.join(tmp, 'registry');
    home = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(
      path.join(registryHome, 'workspaces.json'),
      JSON.stringify({ $schemaVersion: 3, workspaces: [{ name: 'team', mode: 'prod', defaultPort: 4611, home }] }),
    );
    file = workspaceFilePath(home);
    fs.writeFileSync(file, JSON.stringify({ projects: [{ id: 'app', path: 'specs/app' }], plugins: [] }));
    gitignore = path.join(home, '.claude4spec', '.gitignore');
    // Whether .gitignore was already in place at each read of workspace.json.
    gitignoreAtRead = [];
    const origRead = fs.readFileSync.bind(fs);
    read = vi.spyOn(fs, 'readFileSync').mockImplementation(((...a: Parameters<typeof fs.readFileSync>) => {
      if (a[0] === file) gitignoreAtRead.push(fs.existsSync(gitignore));
      return origRead(...a);
    }) as typeof fs.readFileSync);
  });
  afterEach(() => {
    read.mockRestore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[section:ssn335r8] a start by name reads workspace.json once, after .gitignore, and hands its registry and view to startServer', async () => {
    const registry = new WorkspaceRegistry(registryHome);
    const args = parseLaunchArgs(['--workspace', 'team', '--host', '0.0.0.0'], tmp);

    const prepared = await prepareStart(registry, args, (entry) => applyNetworkFlags(registry, entry, { host: args.host }));

    expect(gitignoreAtRead).toEqual([true]);
    expect(fs.readFileSync(gitignore, 'utf8')).toBe('local/\n');
    // The server serves through the launcher's registry and the opened view.
    expect(prepared.options.registry).toBe(registry);
    expect(prepared.options.workspace).toBe(prepared.workspace);
    expect(prepared.workspace.projects.map((p) => p.id)).toEqual(['app']);
    // The network flag landed on the entry before the view was opened.
    expect(prepared.workspace.bindHost).toBe('0.0.0.0');
    expect(prepared.options.host).toBe('0.0.0.0');

    // What startServer reads of the workspace afterwards reuses the view.
    registry.getWorkspace('team');
    registry.getProject(prepared.workspace, 'app');
    registry.listWorkspaces();
    expect(gitignoreAtRead).toEqual([true]);
  });

  it('[section:ssn335r8] a start by the home (--cwd) or the walk-up reads workspace.json once, after .gitignore — the selection only probes for the file', async () => {
    const registry = new WorkspaceRegistry(registryHome);
    const prepared = await prepareStart(registry, parseLaunchArgs(['--cwd', home], tmp));
    expect(prepared.workspace.name).toBe('team');
    expect(gitignoreAtRead).toEqual([true]);
    expect(prepared.options.workspace.projects.map((p) => p.id)).toEqual(['app']);
    registry.getWorkspace('team');
    expect(gitignoreAtRead).toEqual([true]);
    // The committed file is untouched. Checked only after the count: this
    // read is the test's own and goes through the same spy.
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ projects: [{ id: 'app', path: 'specs/app' }], plugins: [] });

    // A bare command inside the home (a fresh process): the walk-up selects, the view reads once.
    gitignoreAtRead.length = 0;
    const next = new WorkspaceRegistry(registryHome);
    fs.mkdirSync(path.join(home, 'specs', 'app'), { recursive: true });
    expect((await prepareStart(next, parseLaunchArgs([], path.join(home, 'specs', 'app')))).workspace.name).toBe('team');
    expect(gitignoreAtRead).toEqual([true]);
  });

  it('[section:ssn335r8] a project added after the start is written under the file\'s lock — the view itself is not read again', async () => {
    const registry = new WorkspaceRegistry(registryHome);
    const prepared = await prepareStart(registry, parseLaunchArgs(['--workspace', 'team'], tmp));
    const billing = registry.registerProject(prepared.workspace, path.join(home, 'services', 'billing'));

    // The view's strict read, then the registration's read-modify-write under the lock.
    expect(gitignoreAtRead).toEqual([true, true]);
    expect(billing.id).toBe('billing');
    expect(registry.getWorkspace('team')!.projects.map((p) => p.id)).toEqual(['app', 'billing']);
    expect(gitignoreAtRead).toEqual([true, true]);
  });

  it('[section:ssn335r8] a broken workspace.json refuses the start before anything is created under local/', async () => {
    fs.writeFileSync(file, '{ "projects": [ ');
    const registry = new WorkspaceRegistry(registryHome);
    await expect(prepareStart(registry, parseLaunchArgs(['--cwd', home], tmp))).rejects.toThrow(WorkspaceFileError);
    expect(gitignoreAtRead).toEqual([true]);
    expect(fs.existsSync(path.join(home, '.claude4spec', 'local'))).toBe(false);
  });
});

/**
 * 2.1.111 (M01 `k0rzeclx`) — the application works only on a git repository:
 * a start without the `git` binary on PATH stops with a readable message and a
 * non-zero exit code, before anything is read or written.
 */
describe('claude4spec launcher — the git binary is required (M01 k0rzeclx)', () => {
  let emptyBin: string;

  beforeEach(() => {
    emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-launch-nogit-'));
  });
  afterEach(() => {
    fs.rmSync(emptyBin, { recursive: true, force: true });
  });

  /** An environment whose PATH has no `git` on it. */
  const noGitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, PATH: emptyBin, Path: emptyBin });

  it('finds the git binary on the PATH of this machine and not on a PATH without it', () => {
    expect(hasGitBinary()).toBe(true);
    expect(hasGitBinary(noGitEnv())).toBe(false);
  });

  it('[ac:ac-m01-brak-binarki-git-komunikat] a start without git on PATH prints that the application requires the git binary', () => {
    const printed: string[] = [];
    requireGitBinary(noGitEnv(), (line) => printed.push(line), () => {});
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(GIT_BINARY_MISSING_CODE);
    expect(printed[0]).toContain('requires the `git` binary');
  });

  it('[ac:ac-m01-brak-binarki-git-niezerowy-kod] a start without git on PATH ends the process with a non-zero exit code', () => {
    const exit = vi.fn();
    expect(requireGitBinary(noGitEnv(), () => {}, exit)).toBe(false);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls[0]![0]).not.toBe(0);
  });

  it('a start with git on PATH passes the gate silently', () => {
    const printed: string[] = [];
    const exit = vi.fn();
    expect(requireGitBinary(process.env, (line) => printed.push(line), exit)).toBe(true);
    expect(printed).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
  });
});

/**
 * 2.1.112 (M01 `uxlvmu4n`, `mcdkzcb6`, `3zqke46q`) — the container starts a
 * workspace only. `docker/entrypoint.sh` sets a fixed author identity and
 * `safe.directory` for WORKSPACE_DIR in the container's (global) git config,
 * then runs the start in WORKSPACE_DIR with `--yes --init-repo`; the rest is
 * the local rule's. The old `project/.claude4spec/config.json` layout is
 * refused LEGACY_PROJECT_MOUNT before anything happens.
 *
 * No Docker here: the entrypoint runs with bash, a stub `node` first on PATH
 * records the directory and argv of the start, and the recorded start is then
 * run in-process (`parseLaunchArgs` + `prepareStart`, what `claude4spec.ts`
 * runs before listen) with the git configuration the entrypoint wrote.
 */
describe.skipIf(process.platform === 'win32')('container entrypoint — the container starts a workspace (M01 uxlvmu4n)', () => {
  const dockerDir = fileURLToPath(new URL('../../docker/', import.meta.url));
  const entrypoint = path.join(dockerDir, 'entrypoint.sh');
  const ENV_KEYS = [
    'HOME',
    'XDG_CONFIG_HOME',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_CEILING_DIRECTORIES',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
    'EMAIL',
  ] as const;
  let tmp: string;
  let workspaceDir: string;
  let globalConfig: string;
  let stubBin: string;
  let record: string;
  let registryHome: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-entrypoint-')));
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    globalConfig = path.join(home, '.gitconfig');
    // The container's git configuration, in the temp dir: the entrypoint writes
    // it, the in-process start reads it. No identity of this machine leaks in.
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, '.config');
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CEILING_DIRECTORIES = tmp;
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'] as const) {
      delete process.env[k];
    }
    workspaceDir = path.join(tmp, 'workspace');
    registryHome = path.join(tmp, 'data');
    record = path.join(tmp, 'start.json');
    stubBin = path.join(tmp, 'bin');
    fs.mkdirSync(stubBin);
    // The stub `node`: records where and with what the start was run.
    fs.writeFileSync(
      path.join(stubBin, 'node'),
      '#!/usr/bin/env bash\nprintf \'%s\\n\' "$PWD" "$@" > "$STUB_START_RECORD"\n',
      { mode: 0o755 },
    );
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const runEntrypoint = (env: NodeJS.ProcessEnv = {}, args: string[] = []) => {
    fs.rmSync(record, { force: true });
    return spawnSync('bash', [entrypoint, ...args], {
      env: {
        ...process.env,
        PATH: `${stubBin}${path.delimiter}${process.env.PATH ?? ''}`,
        STUB_START_RECORD: record,
        WORKSPACE_DIR: workspaceDir,
        PORT: '',
        PUBLIC_URL: '',
        REMOTE_API_URL: '',
        ...env,
      },
      encoding: 'utf8',
    });
  };
  /** The recorded start: its directory and the arguments after the CLI path. */
  const recordedStart = (): { dir: string; bin: string; argv: string[] } => {
    const lines = fs.readFileSync(record, 'utf8').split('\n');
    lines.pop(); // the final newline
    const [dir, bin, ...argv] = lines;
    return { dir: dir!, bin: bin!, argv };
  };
  /** The recorded start, run in-process: the launcher's pre-listen sequence. */
  const runRecordedStart = () => {
    const { dir, argv } = recordedStart();
    return prepareStart(new WorkspaceRegistry(registryHome), parseLaunchArgs(argv, dir));
  };
  const safeDirectories = () =>
    spawnSync('git', ['config', '--global', '--get-all', 'safe.directory'], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((l) => l !== '');

  it('[ac:ac-kontener-startuje-workspace-dir-jako] [section:mcdkzcb6] the entrypoint runs the start in WORKSPACE_DIR with --yes --init-repo, and that start opens WORKSPACE_DIR as the workspace home', async () => {
    const res = runEntrypoint({}, ['--workspace', 'ignored']);
    expect(res.status, res.stderr).toBe(0);
    const { dir, bin, argv } = recordedStart();
    expect(dir).toBe(workspaceDir);
    expect(bin).toBe('/app/dist/bin/claude4spec.js');
    // Empty PUBLIC_URL / REMOTE_API_URL pass no flag; PORT empty is 3000; extra
    // container arguments are not forwarded; no workspace selector is passed.
    expect(argv).toEqual(['--mode', 'prod', '--port', '3000', '--host', '0.0.0.0', '--no-open', '--yes', '--init-repo']);

    const prepared = await runRecordedStart();
    expect(prepared.workspace.home).toBe(workspaceDir);
    expect(prepared.workspace.defaultPort).toBe(3000);
    expect(fs.existsSync(workspaceFilePath(workspaceDir))).toBe(true);
    expect(storedEntries(registryHome).map((w) => w.home)).toEqual([workspaceDir]);
  });

  it('[section:mcdkzcb6] PORT, PUBLIC_URL and REMOTE_API_URL become their flags when set', () => {
    const res = runEntrypoint({ PORT: '4999', PUBLIC_URL: 'https://c4s.example', REMOTE_API_URL: 'https://api.example' });
    expect(res.status, res.stderr).toBe(0);
    expect(recordedStart().argv).toEqual([
      '--mode', 'prod', '--port', '4999', '--host', '0.0.0.0',
      '--public-url', 'https://c4s.example', '--remote-url', 'https://api.example',
      '--no-open', '--yes', '--init-repo',
    ]);
  });

  it('[ac:ac-kontener-uruchomiony-nad-katalogiem-b] [ac:ac-kontener-zaklada-repozytorium-z-tozsa] a container over a directory without a repository ends its start with a repository in WORKSPACE_DIR, its initial commit by the identity the entrypoint set', async () => {
    fs.mkdirSync(workspaceDir);
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'hello\n');
    const res = runEntrypoint();
    expect(res.status, res.stderr).toBe(0);
    expect(git(tmp, 'config', '--global', 'user.name')).toBe('claude4spec Docker');
    expect(git(tmp, 'config', '--global', 'user.email')).toBe('docker@claude4spec.test');

    await runRecordedStart();
    expect(fs.existsSync(path.join(workspaceDir, '.git'))).toBe(true);
    expect(git(workspaceDir, 'rev-parse', '--show-toplevel')).toBe(workspaceDir);
    expect(git(workspaceDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(workspaceDir, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(workspaceDir, 'log', '-1', '--format=%an <%ae>')).toBe('claude4spec Docker <docker@claude4spec.test>');
    expect(git(workspaceDir, 'remote')).toBe('');
  });

  it('[section:uxlvmu4n] the entrypoint trusts WORKSPACE_DIR (safe.directory) once, also over restarts', () => {
    expect(runEntrypoint().status).toBe(0);
    expect(runEntrypoint().status).toBe(0);
    expect(safeDirectories()).toEqual([workspaceDir]);
  });

  it('[ac:ac-ponowny-start-kontenera-nad-istniejac] a restart of the container over an existing workspace founds nothing', async () => {
    expect(runEntrypoint().status).toBe(0);
    const first = await runRecordedStart();
    const description = fs.readFileSync(workspaceFilePath(workspaceDir), 'utf8');
    const head = git(workspaceDir, 'rev-parse', 'HEAD');

    expect(runEntrypoint().status).toBe(0);
    const second = await runRecordedStart();
    expect(second.workspace.name).toBe(first.workspace.name);
    expect(second.workspace.home).toBe(workspaceDir);
    expect(storedEntries(registryHome)).toHaveLength(1);
    expect(fs.readFileSync(workspaceFilePath(workspaceDir), 'utf8')).toBe(description);
    expect(git(workspaceDir, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(workspaceDir, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('[ac:ac-kontener-ze-starym-ukladem-project-cl] a container with the old project/.claude4spec/config.json layout in WORKSPACE_DIR refuses the start with LEGACY_PROJECT_MOUNT, before anything is configured or created', () => {
    const legacy = path.join(workspaceDir, 'project', '.claude4spec');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'project' }));

    const res = runEntrypoint();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('LEGACY_PROJECT_MOUNT');
    // The migration hint: mount the repository root.
    expect(res.stderr).toContain('mount the root');
    expect(fs.existsSync(record)).toBe(false); // no start
    expect(fs.existsSync(globalConfig)).toBe(false); // no git configuration
    expect(fs.existsSync(path.join(workspaceDir, '.git'))).toBe(false);
    expect(fs.existsSync(path.join(workspaceDir, '.claude4spec'))).toBe(false);
  });

  it('a project/ directory without config.json is not the old layout', () => {
    fs.mkdirSync(path.join(workspaceDir, 'project'), { recursive: true });
    expect(runEntrypoint().status).toBe(0);
    expect(fs.existsSync(record)).toBe(true);
  });

  it('[section:mcdkzcb6] the image contract: WORKSPACE_DIR defaults to /workspace; PROJECT_DIR, PROJECT_TYPE, init-git.sh and the HTTP registration are gone', () => {
    const script = fs.readFileSync(entrypoint, 'utf8');
    const dockerfile = fs.readFileSync(path.join(dockerDir, 'Dockerfile'), 'utf8');
    expect(script).toContain('WORKSPACE_DIR="${WORKSPACE_DIR:-/workspace}"');
    expect(dockerfile).toMatch(/WORKSPACE_DIR=\/workspace/);
    for (const text of [script, dockerfile]) {
      expect(text).not.toMatch(/PROJECT_DIR=|PROJECT_TYPE=/);
      expect(text).not.toMatch(/init-git\.sh/);
    }
    expect(script).not.toContain('/api/workspace/projects');
    expect(fs.existsSync(path.join(dockerDir, 'init-git.sh'))).toBe(false);
  });
});
