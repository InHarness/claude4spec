/**
 * 2.1.199 (M28 `j679fh8k`, `1w5c8rak`, `7y1m7skv`, `p668uh3f`; M49
 * `7xmafzkd`) — `commitWorkspaceComposition(root, opts)`: the gate (a
 * repository root with a named HEAD, no project-count condition), the commit
 * through `commitPaths`, the push of the branch to its upstream, and
 * `git:status-changed { headChanged: false }` to every project room of the
 * repository. Real repositories: `dir` whose `main` tracks `origin/main` in a
 * bare repository `bare`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService, projectlessGit, setWorkspaceGitServices, type GitCommitPathsOptions } from './git.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { WsGateway } from '../ws/gateway.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function configureUser(dir: string): Promise<void> {
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
}

function write(dir: string, rel: string, content: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function statusChangedIn(broadcast: ReturnType<typeof vi.fn>, room: string): unknown[] {
  return broadcast.mock.calls
    .filter(([r, msg]) => r === room && (msg as { kind?: string }).kind === 'git:status-changed')
    .map(([, msg]) => msg);
}

const opts: GitCommitPathsOptions = {
  paths: ['workspace.json'],
  subject: 'Workspace: add project spec',
  trailers: { 'C4s-Workspace': 'composition' },
};

describe('commitWorkspaceComposition(root, opts) (M28 j679fh8k)', () => {
  let tmp: string;
  let bare: string;
  let dir: string;
  let broadcast: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-composition-')));
    bare = path.join(tmp, 'remote.git');
    dir = path.join(tmp, 'work');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(dir);
    await git(['init', '-b', 'main'], dir);
    await configureUser(dir);
    write(dir, 'workspace.json', '{"projects":[]}\n');
    write(dir, 'a/pages/a.md', '# a\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'init'], dir);
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-u', 'origin', 'main'], dir);
    broadcast = vi.fn();
    setWorkspaceGitServices(() => []);
  });

  afterEach(() => {
    setWorkspaceGitServices(() => []);
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[ac:ac-po-commicie-zmiany-skladu-biezaca-gal] after a committed composition change the current branch is pushed to its upstream', async () => {
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitSync.status).toBe('committed');
    if (result.gitSync.status !== 'committed') return;
    expect(result.gitSync.branch).toBe('main');
    expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(result.gitSync.sha);
    expect(result.gitPush).toEqual({ status: 'pushed' });
    expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(result.gitSync.sha);
    const message = await git(['log', '-1', '--format=%B'], dir);
    expect(message).toContain('Workspace: add project spec');
    expect(message).toContain('C4s-Workspace: composition');
  });

  it('commits only the given paths: other changes stay out of the commit and untouched', async () => {
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');
    write(dir, 'a/pages/a.md', '# a changed\n');
    await git(['add', 'a/pages/a.md'], dir);

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitSync.status).toBe('committed');
    expect((await git(['show', '--name-only', '--format=', 'HEAD'], dir)).trim()).toBe('workspace.json');
    expect((await git(['diff', '--cached', '--name-only'], dir)).trim()).toBe('a/pages/a.md');
  });

  it('nothing changed in the paths → nothing-to-commit, gitPush: null, no event', async () => {
    const svc = new GitService(path.join(dir, 'a'), [path.join(dir, 'a', 'pages')], () => false, new ProjectWsEmitter({ broadcast } as unknown as WsGateway, 'proj-a'));
    setWorkspaceGitServices(() => [svc]);

    expect(await projectlessGit.commitWorkspaceComposition(dir, opts)).toEqual({
      gitSync: { status: 'nothing-to-commit' },
      gitPush: null,
    });
    expect(statusChangedIn(broadcast, 'proj-a')).toEqual([]);
  });

  it('a branch without an upstream → committed with the silent no-upstream', async () => {
    await git(['branch', '--unset-upstream'], dir);
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitSync.status).toBe('committed');
    expect(result.gitPush).toEqual({ status: 'no-upstream' });
  });

  it('a rejected push → error with git\'s message and no recovery; the commit stays committed', async () => {
    const other = path.join(tmp, 'other');
    await pexec('git', ['clone', bare, other]);
    await configureUser(other);
    write(other, 'remote.md', '# remote\n');
    await git(['add', '-A'], other);
    await git(['commit', '-m', 'other'], other);
    await git(['push', 'origin', 'main'], other);
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitSync.status).toBe('committed');
    expect(result.gitPush?.status).toBe('error');
    expect(result.gitPush && 'message' in result.gitPush ? result.gitPush.message : '').not.toBe('');
    expect(result.gitPush && 'recovery' in result.gitPush).toBe(false);
  });

  it('the gate: a root that is not a repository root, a detached HEAD and an unborn HEAD → skipped with gitPush: null', async () => {
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');
    const skipped = { gitSync: { status: 'skipped' }, gitPush: null };

    // A subdirectory of the repository is not its root.
    expect(await projectlessGit.commitWorkspaceComposition(path.join(dir, 'a'), opts)).toEqual(skipped);
    // A directory outside any repository.
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    expect(await projectlessGit.commitWorkspaceComposition(plain, opts)).toEqual(skipped);
    // An unborn HEAD.
    const unborn = path.join(tmp, 'unborn');
    fs.mkdirSync(unborn);
    await git(['init', '-b', 'main'], unborn);
    write(unborn, 'workspace.json', '{}\n');
    expect(await projectlessGit.commitWorkspaceComposition(unborn, opts)).toEqual(skipped);
    // A detached HEAD.
    const head = (await git(['rev-parse', 'HEAD'], dir)).trim();
    await git(['checkout', '--quiet', '--detach', head], dir);
    expect(await projectlessGit.commitWorkspaceComposition(dir, opts)).toEqual(skipped);
    expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(head);
  });

  it('no project of the workspace in the repository is not a gate condition', async () => {
    write(dir, 'workspace.json', '{"projects":["first"]}\n');
    setWorkspaceGitServices(() => []);

    expect((await projectlessGit.commitWorkspaceComposition(dir, opts)).gitSync.status).toBe('committed');
  });

  it('no busy refusal on an agent turn in a project of the repository', async () => {
    const svc = new GitService(path.join(dir, 'a'), [path.join(dir, 'a', 'pages')], () => true, null);
    setWorkspaceGitServices(() => [svc]);
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitSync.status).toBe('committed');
    expect(result.gitPush).toEqual({ status: 'pushed' });
  });

  it('after committed: git:status-changed { headChanged: false } once to the room of every project of the repository, none to another repository', async () => {
    const gateway = { broadcast } as unknown as WsGateway;
    const foreign = path.join(tmp, 'foreign');
    fs.mkdirSync(foreign);
    await git(['init', '-b', 'main'], foreign);
    write(foreign, 'pages/f.md', '# f\n');
    const a = new GitService(path.join(dir, 'a'), [path.join(dir, 'a', 'pages')], () => false, new ProjectWsEmitter(gateway, 'proj-a'));
    const b = new GitService(dir, [dir], () => false, new ProjectWsEmitter(gateway, 'proj-b'));
    const f = new GitService(foreign, [path.join(foreign, 'pages')], () => false, new ProjectWsEmitter(gateway, 'proj-f'));
    setWorkspaceGitServices(() => [a, b, f]);
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    expect((await projectlessGit.commitWorkspaceComposition(dir, opts)).gitSync.status).toBe('committed');

    expect(statusChangedIn(broadcast, 'proj-a')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
    expect(statusChangedIn(broadcast, 'proj-b')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
    expect(statusChangedIn(broadcast, 'proj-f')).toEqual([]);
  });

  it('the event goes out after committed whatever the push result (no-upstream)', async () => {
    await git(['branch', '--unset-upstream'], dir);
    const a = new GitService(dir, [dir], () => false, new ProjectWsEmitter({ broadcast } as unknown as WsGateway, 'proj-a'));
    setWorkspaceGitServices(() => [a]);
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');

    const result = await projectlessGit.commitWorkspaceComposition(dir, opts);

    expect(result.gitPush).toEqual({ status: 'no-upstream' });
    expect(statusChangedIn(broadcast, 'proj-a')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
  });

  it('never throws: an invalid subject is an error result', async () => {
    write(dir, 'workspace.json', '{"projects":["spec"]}\n');
    const result = await projectlessGit.commitWorkspaceComposition(dir, { ...opts, subject: '' });
    expect(result.gitSync.status).toBe('error');
    expect(result.gitPush).toBeNull();
  });
});
