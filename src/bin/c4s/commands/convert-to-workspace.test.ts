import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError, codeToExit } from '../errors.js';
import { assertExecutionModeSelectors, validateCommandContributions } from '../registry.js';
import { convertCliError, convertToWorkspaceCommand, runConvertToWorkspace, type ConvertCommandDeps } from './convert-to-workspace.js';
import { ConvertToWorkspaceError, type ConvertToWorkspaceErrorCode } from '../../../server/workspace/convert-to-workspace.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { workspaceFilePath } from '../../../server/workspace/home-workspace.js';
import { CATALOG } from '../../../server/operations/catalog.js';
import { registerCoreOperations } from '../../../server/operations/core-operations.js';
import type { PromptIO } from '../../start-prompts.js';

/**
 * 2.1.112 (M31 `udmmamcq`, `m31cli01`; M11 `e6zl4ble`; M43 `hueys3ol`) —
 * `c4s convert-to-workspace`, mode `home-write`: flags `--cwd`/`--to`/`--yes`,
 * the conversion's refusal codes through the M11 envelope, the confirmation of
 * a non-idempotent operation, and its place outside the operations catalog.
 * "Exit 0" is the handler resolving; a refusal is a `CliError` whose code
 * `codeToExit` maps to a status > 0.
 */
describe('c4s convert-to-workspace', () => {
  let tmp: string;
  let registry: WorkspaceRegistry;
  let stdout: string;
  let write: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-convert-cmd-')));
    registry = new WorkspaceRegistry(path.join(tmp, 'registry'));
    stdout = '';
    write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    write.mockRestore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A committed project in the root of its repository, with one page and a README. */
  function rootProject(name = 'repo'): string {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name }));
    fs.writeFileSync(path.join(dir, 'README.md'), '# Readme\n');
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...a], { cwd: dir });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    return dir;
  }

  /** A terminal that answers from a script. */
  function terminal(answers: string[]): PromptIO & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      async ask(q) {
        asked.push(q);
        const a = answers.shift();
        if (a === undefined) throw new Error(`unexpected prompt: ${q}`);
        return a;
      },
      say() {},
    };
  }

  const run = async (argv: string[], deps: ConvertCommandDeps = {}): Promise<Record<string, unknown>> => {
    stdout = '';
    await runConvertToWorkspace(parseArgs(argv), { registry, ...deps });
    return JSON.parse(stdout) as Record<string, unknown>;
  };

  const refusal = async (argv: string[], deps: ConvertCommandDeps = {}): Promise<CliError> => {
    const err = await runConvertToWorkspace(parseArgs(argv), { registry, ...deps }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    expect(codeToExit((err as CliError).code)).toBeGreaterThan(0);
    return err as CliError;
  };

  it('[section:m31cli01] mode home-write; flags --cwd, --to, --yes; the refusal codes of the conversion; no catalog operation (M43 hueys3ol)', () => {
    expect(convertToWorkspaceCommand.name).toBe('convert-to-workspace');
    expect(convertToWorkspaceCommand.executionMode).toBe('home-write');
    expect(convertToWorkspaceCommand.flags).toEqual(['cwd', 'to', 'yes']);
    expect(convertToWorkspaceCommand.operation).toBeUndefined();
    expect(convertToWorkspaceCommand.errorCodes).toEqual(
      expect.arrayContaining([
        'NOT_A_ROOT_PROJECT',
        'PROJECT_IS_CODEBASE',
        'WORKTREE_DIRTY',
        'CONVERT_TARGET_EXISTS',
        'SERVER_RUNNING',
        'TTY_REQUIRED',
      ]),
    );
    // Registry administration stands outside the operations catalog: no row, and
    // the contribution invariant admits a home-write command naming no operation.
    registerCoreOperations();
    const names = CATALOG.list().map((op) => op.name);
    expect(names).not.toContain('convert_to_workspace');
    expect(names.some((n) => /convert/.test(n))).toBe(false);
    expect(validateCommandContributions([convertToWorkspaceCommand], (n) => CATALOG.get(n) !== undefined)).toEqual([]);
  });

  it('[section:m31cli01] the dispatcher refuses the shared selectors and any other flag with INVALID_ARGS', () => {
    for (const flag of ['--project', '--workspace', '--server']) {
      const args = parseArgs(['convert-to-workspace', flag, 'x', '--yes']);
      expect(() => assertExecutionModeSelectors(args, convertToWorkspaceCommand)).toThrow(CliError);
    }
    expect(() => assertKnownFlags(parseArgs(['convert-to-workspace', '--port', '4500']), convertToWorkspaceCommand)).toThrow(CliError);
    // --yes is a boolean flag: it does not swallow its neighbour.
    const args = parseArgs(['convert-to-workspace', '--yes', '--cwd', '/x']);
    expect(args.flags.get('yes')).toBe(true);
    expect(args.flags.get('cwd')).toBe('/x');
  });

  it('[section:udmmamcq] --yes converts the root project and prints { home, workspace, created, id, path, moved, slot, unpinned }; a repeat is refused NOT_A_ROOT_PROJECT', async () => {
    const repo = rootProject();
    const out = await run(['convert-to-workspace', '--cwd', repo, '--yes']);
    expect(Object.keys(out)).toEqual(['home', 'workspace', 'created', 'id', 'path', 'moved', 'slot', 'unpinned']);
    expect(out).toMatchObject({ home: repo, id: 'repo', path: 'repo', created: true, slot: null, unpinned: [] });
    expect(fs.existsSync(path.join(repo, 'repo', '.claude4spec', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'README.md'))).toBe(true);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(true);

    const err = await refusal(['convert-to-workspace', '--cwd', repo, '--yes']);
    expect(err.code).toBe('NOT_A_ROOT_PROJECT');
  });

  it('[section:udmmamcq] --to names the target directory', async () => {
    const repo = rootProject();
    const out = await run(['convert-to-workspace', '--cwd', repo, '--to', 'specs/main', '--yes']);
    expect(out).toMatchObject({ path: 'specs/main', id: 'repo' });
    expect(fs.existsSync(path.join(repo, 'specs', 'main', '.claude4spec', 'config.json'))).toBe(true);
  });

  it('[section:m31cli01] without --yes and without a terminal it is refused TTY_REQUIRED before anything is written', async () => {
    const repo = rootProject();
    let called = false;
    const err = await refusal(['convert-to-workspace', '--cwd', repo], {
      interactive: false,
      convert: async () => {
        called = true;
        throw new Error('unreachable');
      },
    });
    expect(err.code).toBe('TTY_REQUIRED');
    expect(called).toBe(false);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
    expect(registry.listStoredEntries()).toEqual([]);
  });

  it('[section:udmmamcq] in a terminal it asks for a confirmation: "no" (and Enter) changes nothing, "yes" converts', async () => {
    const repo = rootProject();
    const calls: unknown[] = [];
    const convert: NonNullable<ConvertCommandDeps['convert']> = async (_r, opts) => {
      calls.push(opts);
      return { home: repo, workspace: 'repo', created: true, id: 'repo', path: 'repo', moved: [], slot: null, unpinned: [] };
    };
    const no = terminal(['n']);
    expect((await refusal(['convert-to-workspace', '--cwd', repo], { interactive: true, io: no, convert })).code).toBe('ABORTED');
    const enter = terminal(['']);
    expect((await refusal(['convert-to-workspace', '--cwd', repo], { interactive: true, io: enter, convert })).code).toBe('ABORTED');
    expect(calls).toEqual([]);

    const yes = terminal(['y']);
    await run(['convert-to-workspace', '--cwd', repo, '--to', 'x'], { interactive: true, io: yes, convert });
    expect(yes.asked).toHaveLength(1);
    expect(calls).toEqual([{ cwd: repo, to: 'x' }]);
  });

  it('[section:m31cli01] every refusal of the conversion leaves with its own code; WORKTREE_DIRTY carries the paths and the repair steps', () => {
    const codes: ConvertToWorkspaceErrorCode[] = [
      'NOT_A_ROOT_PROJECT',
      'PROJECT_IS_CODEBASE',
      'WORKTREE_DIRTY',
      'CONVERT_TARGET_EXISTS',
      'SERVER_RUNNING',
      'INVALID_ARGS',
    ];
    for (const code of codes) {
      const mapped = convertCliError(new ConvertToWorkspaceError(code, 'm', 'h', code === 'WORKTREE_DIRTY' ? ['pages/a.md'] : undefined));
      expect(mapped?.code).toBe(code);
      expect(mapped?.hint).toBe('h');
      expect(codeToExit(code)).toBeGreaterThan(0);
    }
    const dirty = convertCliError(new ConvertToWorkspaceError('WORKTREE_DIRTY', 'm', 'h', ['pages/a.md']));
    expect(dirty?.details).toEqual({
      paths: ['pages/a.md'],
      steps: [{ action: 'commit-or-stash', paths: ['pages/a.md'] }, { action: 'rerun' }],
    });
    expect(convertCliError(new Error('other'))).toBeNull();
  });

  it('[section:udmmamcq] a dirty moved path is refused WORKTREE_DIRTY with nothing moved', async () => {
    const repo = rootProject();
    fs.writeFileSync(path.join(repo, '.claude4spec', 'extra.md'), 'untracked\n');
    const err = await refusal(['convert-to-workspace', '--cwd', repo, '--yes']);
    expect(err.code).toBe('WORKTREE_DIRTY');
    expect(fs.existsSync(path.join(repo, 'repo'))).toBe(false);
    expect(fs.existsSync(workspaceFilePath(repo))).toBe(false);
  });

  it('[section:udmmamcq] a codebase project is refused PROJECT_IS_CODEBASE', async () => {
    const repo = rootProject('code');
    fs.writeFileSync(
      path.join(repo, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'code', projectType: 'codebase' }),
    );
    expect((await refusal(['convert-to-workspace', '--cwd', repo, '--yes'])).code).toBe('PROJECT_IS_CODEBASE');
  });
});
