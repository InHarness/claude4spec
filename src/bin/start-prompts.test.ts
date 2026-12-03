import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { WorkspaceRegistry } from '../server/workspace/registry.js';
import { workspaceFilePath } from '../server/workspace/home-workspace.js';
import { WorkspaceSelectionError } from '../server/workspace/start-selection.js';
import { StartCancelledError } from '../server/workspace/start-rule.js';
import { parseLaunchArgs, prepareStart, type StartDeps } from './launch.js';
import { hasInteractiveTerminal, startQuestions, terminalPromptIO, type PromptIO } from './start-prompts.js';

/** A terminal that answers from a script; `asked` lists the prompts in order. */
function scriptedTerminal(answers: string[]): PromptIO & { asked: string[]; said: string[] } {
  const asked: string[] = [];
  const said: string[] = [];
  return {
    asked,
    said,
    async ask(question) {
      asked.push(question);
      const a = answers.shift();
      if (a === undefined) throw new Error(`unexpected prompt: ${question}`);
      return a;
    },
    say(line) {
      said.push(line);
    },
  };
}

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

function projectDir(dir: string): string {
  fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: path.basename(dir) }));
  return dir;
}

async function refusalCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof WorkspaceSelectionError) return err.code;
    throw err;
  }
  throw new Error('expected a WorkspaceSelectionError');
}

/**
 * 2.1.112 (M01 `r7ozfsa9`, `k0rzeclx`; M31 `sgthrajg`): the start's questions
 * in a terminal — asked only interactively, `--yes` takes the defaults,
 * `--init-repo` consents to a repository.
 */
describe('claude4spec start questions in a terminal (M01 r7ozfsa9)', () => {
  let tmp: string;
  let registryHome: string;
  let registry: WorkspaceRegistry;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-start-prompts-'));
    registryHome = path.join(tmp, 'registry');
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const dir = (...segments: string[]) => {
    const d = path.join(tmp, ...segments);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const names = () => registry.listStoredEntries().map((w) => w.name);
  /** A start of `argv` in `launchDir`, asking in `io` as an interactive terminal (or none). */
  const start = (argv: string[], launchDir: string, io: PromptIO | undefined, extra: Omit<StartDeps, 'questions'> = {}) => {
    const args = parseLaunchArgs(argv, launchDir);
    const questions = startQuestions({ yes: args.yes, initRepo: args.initRepo, interactive: io !== undefined }, io);
    return prepareStart(registry, args, undefined, { ...extra, questions });
  };

  /** A repository that does not exist yet: `initRepo` makes `.git`, with or without an identity. */
  const fakeGit = (opts: { needsIdentity: boolean; identities?: unknown[] }): NonNullable<StartDeps['git']> => ({
    repoRoot: async () => ({ status: 'not-a-repo' }),
    findFiles: async () => ({ status: 'ok', paths: [] }),
    initRepo: async (d, id) => {
      opts.identities?.push(id);
      if (opts.needsIdentity && id === undefined) return { status: 'identity-missing' };
      fs.mkdirSync(path.join(d, '.git'), { recursive: true });
      return { status: 'initialized', root: d, sha: '0'.repeat(40), branch: 'main' };
    },
  });

  it('[ac:ac-enter-w-pytaniu-o-miejsce-zalozenia-w] Enter at the founding-place question founds the workspace in the repository root', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const io = scriptedTerminal(['']);
    const prepared = await start([], sub, io);
    expect(io.asked).toHaveLength(1);
    expect(io.said.join('\n')).toContain(repo);
    expect(io.said.join('\n')).toContain('(default)');
    expect(prepared.workspace.home).toBe(repo);
    expect(fs.existsSync(workspaceFilePath(sub))).toBe(false);
  });

  it('[ac:ac-gola-komenda-w-podkatalogu-repozytori] the founding-place question takes "here" by its number and cancels with nothing written; an unknown answer is asked again', async () => {
    gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const cancel = scriptedTerminal(['x', '3']);
    await expect(start([], sub, cancel)).rejects.toBeInstanceOf(StartCancelledError);
    expect(cancel.asked).toHaveLength(2);
    expect(names()).toEqual([]);

    const here = scriptedTerminal(['2']);
    expect((await start([], sub, here)).workspace.home).toBe(sub);
  });

  it('[ac:ac-enter-w-pytaniu-o-projekt-spoza-works] Enter at the question about a project outside the workspaces registers it in workspace default', async () => {
    const project = projectDir(gitRepo(dir('repo')));
    const io = scriptedTerminal(['']);
    const prepared = await start([], project, io);
    expect(io.asked).toHaveLength(1);
    expect(prepared.workspace.name).toBe('default');
    expect(prepared.workspace.projects.map((p) => path.resolve(p.cwd))).toEqual([project]);
    // Three choices: globally (the default), convert into a workspace, cancel.
    const choices = io.said.filter((l) => /^\s+\d\)/.test(l));
    expect(choices).toHaveLength(3);
    expect(choices[0]).toContain('(default)');
    expect(choices[1]).toMatch(/convert it into a workspace/);
  });

  it('[ac:ac-gola-komenda-w-katalogu-projektu-spoz] [section:sgthrajg] the conversion needs a second confirmation where the target can be changed; "no" there cancels with nothing changed', async () => {
    const project = projectDir(gitRepo(dir('repo')));
    const calls: unknown[] = [];
    const sentinel = new Error('converted');
    const convert: NonNullable<StartDeps['convert']> = async (opts) => {
      calls.push(opts);
      throw sentinel;
    };
    // Convert, keep the default target (the project's id), confirm.
    const keep = scriptedTerminal(['2', '', 'y']);
    await expect(start([], project, keep, { convert })).rejects.toBe(sentinel);
    expect(keep.asked[1]).toContain('Enter = repo');
    expect(calls).toEqual([{ cwd: project, to: 'repo' }]);
    // Convert into another target.
    const other = scriptedTerminal(['convert', 'specs/main', 'y']);
    await expect(start([], project, other, { convert })).rejects.toBe(sentinel);
    expect(calls[1]).toEqual({ cwd: project, to: 'specs/main' });
    // The second confirmation answered "no" (Enter): cancelled, the conversion never runs.
    const no = scriptedTerminal(['2', '', '']);
    await expect(start([], project, no, { convert })).rejects.toBeInstanceOf(StartCancelledError);
    expect(calls).toHaveLength(2);
    expect(names()).toEqual([]);
  });

  it('[ac:ac-pytanie-o-projekt-spoza-workspace-ow] the question about a project outside the workspaces offers no conversion for a codebase project', async () => {
    const project = projectDir(gitRepo(dir('code')));
    fs.writeFileSync(
      path.join(project, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'code', projectType: 'codebase' }),
    );
    const io = scriptedTerminal(['2']);
    await expect(start([], project, io)).rejects.toBeInstanceOf(StartCancelledError);
    const choices = io.said.filter((l) => /^\s+\d\)/.test(l));
    expect(choices).toHaveLength(2);
    expect(choices.join('\n')).not.toMatch(/convert/);
    // "convert" typed by name is no choice either: asked again, then cancelled.
    const typed = scriptedTerminal(['convert', '2']);
    await expect(start([], project, typed)).rejects.toBeInstanceOf(StartCancelledError);
    expect(typed.asked).toHaveLength(2);
  });

  it('[section:sgthrajg] no conversion is offered for a project whose repository was created in this start', async () => {
    const project = projectDir(dir('loose'));
    // Enter at the repository question, then "2" — cancel, the last of two choices.
    const io = scriptedTerminal(['', '2']);
    await expect(start([], project, io, { git: fakeGit({ needsIdentity: false }) })).rejects.toBeInstanceOf(StartCancelledError);
    const choices = io.said.filter((l) => /^\s+\d\)/.test(l));
    expect(choices).toHaveLength(2);
    expect(choices.join('\n')).not.toMatch(/convert/);
  });

  it('[ac:ac-w-katalogu-projektu-bez-repozytorium] in a project directory without a repository the terminal asks about the repository first, then about the project', async () => {
    const project = projectDir(dir('loose'));
    const io = scriptedTerminal(['', '']);
    const prepared = await start([], project, io, { git: fakeGit({ needsIdentity: false }) });
    expect(io.asked[0]).toMatch(/repository/i);
    expect(io.asked).toHaveLength(2);
    expect(fs.existsSync(path.join(project, '.git'))).toBe(true);
    expect(prepared.workspace.name).toBe('default');
  });

  it('[section:sgthrajg] the git identity question has no default: an empty answer is asked again, the answer goes to initRepo', async () => {
    const plain = dir('plain');
    const identities: unknown[] = [];
    const io = scriptedTerminal(['y', '', 'Ann', 'ann@example.com']);
    const prepared = await start([], plain, io, { git: fakeGit({ needsIdentity: true, identities }) });
    expect(identities).toEqual([undefined, { name: 'Ann', email: 'ann@example.com' }]);
    expect(prepared.workspace.home).toBe(plain);
  });

  it('[section:sgthrajg] "no" at the repository question refuses GIT_REPO_REQUIRED and creates nothing', async () => {
    const plain = dir('plain');
    const io = scriptedTerminal(['n']);
    expect(await refusalCode(start([], plain, io, { git: fakeGit({ needsIdentity: false }) }))).toBe('GIT_REPO_REQUIRED');
    expect(fs.readdirSync(plain)).toEqual([]);
    expect(names()).toEqual([]);
  });

  it('[entity:flagi-cli-m01#--init-repo] --init-repo in a terminal consents to the repository without its question', async () => {
    const plain = dir('plain');
    const io = scriptedTerminal([]);
    const prepared = await start(['--init-repo'], plain, io, { git: fakeGit({ needsIdentity: false }) });
    expect(io.asked).toEqual([]);
    expect(prepared.workspace.home).toBe(plain);
  });

  it('[ac:ac-yes-w-podkatalogu-repozytorium-bez-wo] --yes in a terminal asks nothing and takes the default — the repository root', async () => {
    const repo = gitRepo(dir('repo'));
    const sub = dir('repo', 'docs');
    const io = scriptedTerminal([]);
    expect((await start(['--yes'], sub, io)).workspace.home).toBe(repo);
    expect(io.asked).toEqual([]);
  });

  it('[ac:ac-lokalny-start-z-yes-bez-init-repo-w-k] [ac:ac-lokalny-start-z-yes-bez-tozsamosci-gi] --yes in a terminal does not consent to a repository, and a missing identity refuses instead of asking', async () => {
    const plain = dir('plain');
    const io = scriptedTerminal([]);
    expect(await refusalCode(start(['--yes'], plain, io))).toBe('GIT_REPO_REQUIRED');
    expect(await refusalCode(start(['--yes', '--init-repo'], plain, io, { git: fakeGit({ needsIdentity: true }) }))).toBe('GIT_IDENTITY_MISSING');
    expect(io.asked).toEqual([]);
    expect(fs.readdirSync(plain)).toEqual([]);
  });

  it('[ac:ac-start-bez-terminala-gdy-regula-wyboru] without a terminal and without --yes a needed question refuses TTY_REQUIRED', async () => {
    gitRepo(dir('repo'));
    expect(await refusalCode(start([], dir('repo', 'docs'), undefined))).toBe('TTY_REQUIRED');
    expect(await refusalCode(start([], dir('plain'), undefined))).toBe('TTY_REQUIRED');
    expect(names()).toEqual([]);
  });

  it('[ac:ac-gola-komenda-bez-terminala-w-katalogu] the choice of a workspace is asked in a terminal (no default), refused AMBIGUOUS_WORKSPACE without one', async () => {
    const project = projectDir(gitRepo(dir('repo')));
    for (const name of ['a', 'b']) {
      const ws = registry.selectOrCreate({ name, open: false });
      registry.registerProject(registry.getWorkspace(ws.name)!, project);
    }
    expect(await refusalCode(start([], project, undefined))).toBe('AMBIGUOUS_WORKSPACE');
    expect(await refusalCode(start(['--yes'], project, scriptedTerminal([])))).toBe('AMBIGUOUS_WORKSPACE');
    const io = scriptedTerminal(['', '2']);
    expect((await start([], project, io)).workspace.name).toBe('b');
    expect(io.asked).toHaveLength(2);
  });

  it('[ac:ac-start-z-jawnym-cwd-nie-zadaje-zadnego] an explicit --cwd asks nothing in a terminal', async () => {
    gitRepo(dir('repo'));
    const io = scriptedTerminal([]);
    const home = dir('repo', 'docs');
    expect((await start(['--cwd', home], tmp, io)).workspace.home).toBe(home);
    expect(io.asked).toEqual([]);
  });

  it('an interactive terminal needs both stdin and stdout to be TTYs', () => {
    expect(hasInteractiveTerminal({ isTTY: true }, { isTTY: true })).toBe(true);
    expect(hasInteractiveTerminal({ isTTY: true }, {})).toBe(false);
    expect(hasInteractiveTerminal({}, { isTTY: true })).toBe(false);
  });

  it('the terminal prompt reads a line, and the end of input cancels the start', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const io = terminalPromptIO(input, output);
    const answer = io.ask('? ');
    input.write('here\n');
    await expect(answer).resolves.toBe('here');
    const pending = io.ask('? ');
    input.end();
    await expect(pending).rejects.toBeInstanceOf(StartCancelledError);
    io.close();
  });
});
