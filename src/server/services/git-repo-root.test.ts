import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FETCH_FRESHNESS_MS, GitService } from './git.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { WsGateway } from '../ws/gateway.js';

/**
 * 2.1.158 (M28 `bd8ffw6w`, `qq85qs6g`, `ux3u0yhz`, `awf7h6j1`, `e5l1zqxa`) —
 * the operations of the GIT page take the repository root behind the shadow
 * list's gate (quiet forms without it), carry `lastFetchedAt`, refuse `busy`
 * on a disk-mutating turn of any project of the repository, fan
 * `git:status-changed` out to every project room of the repository; and the
 * non-blocking fetch with its in-flight map and fetch markers.
 * Real repositories: a working clone `dir` whose `main` tracks `origin/main`
 * in a bare repository `bare`.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function configureUser(dir: string): Promise<void> {
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
}

function writeConfigJson(cwd: string): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }], git: { enabled: true } },
      null,
      2,
    ),
  );
}

function write(dir: string, rel: string, content: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

type NetworkSpyTarget = { gitNetwork: (args: string[], dir: string) => Promise<{ stdout: string; stderr: string }> };

/** Spy on the network step, calling through; returns the spy. */
function spyNetwork(svc: GitService) {
  const target = svc as unknown as NetworkSpyTarget;
  const original = target.gitNetwork.bind(svc);
  const spy = vi.spyOn(target, 'gitNetwork');
  spy.mockImplementation((args, d) => original(args, d));
  return { spy, original };
}

/** The upstream fetches (`git fetch <remote>`, not the shadow namespace's) the spy saw. */
function upstreamFetches(spy: ReturnType<typeof spyNetwork>['spy']): number {
  return spy.mock.calls.filter(([args]) => args[0] === 'fetch' && args.length === 2).length;
}

function statusChangedIn(broadcast: ReturnType<typeof vi.fn>, room: string): unknown[] {
  return broadcast.mock.calls
    .filter(([r, msg]) => r === room && (msg as { kind?: string }).kind === 'git:status-changed')
    .map(([, msg]) => msg);
}

describe('GitService — repoRoot operations and the non-blocking fetch (2.1.158)', () => {
  let tmp: string;
  let bare: string;
  let dir: string;

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-repo-root-')));
    bare = path.join(tmp, 'remote.git');
    dir = path.join(tmp, 'work');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(dir);
    await git(['init', '-b', 'main'], dir);
    await configureUser(dir);
    writeConfigJson(dir);
    write(dir, 'pages/brief.md', '# brief v1\n');
    write(dir, 'b/pages/b.md', '# project b\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'init'], dir);
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-u', 'origin', 'main'], dir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A second clone of `bare` that pushes a commit changing `rel`. */
  async function pushFromOtherClone(rel: string, content: string): Promise<void> {
    const other = path.join(tmp, `other-${Math.random().toString(36).slice(2)}`);
    await pexec('git', ['clone', bare, other]);
    await configureUser(other);
    write(other, rel, content);
    await git(['add', '-A'], other);
    await git(['commit', '-m', `other: ${rel}`], other);
    await git(['push', 'origin', 'main'], other);
  }

  describe('the GIT page gate (the shadow list\'s) and lastFetchedAt', () => {
    it('statusAheadBehind(repoRoot) carries lastFetchedAt: null before the first fetch, an ISO time after it', async () => {
      const svc = new GitService(dir, [dir]);

      const before = await svc.statusAheadBehind(dir);
      expect(before).toEqual({ branch: 'main', isDirty: false, ahead: 0, behind: 0, lastFetchedAt: null });

      expect((await svc.fetch(dir)).status).toBe('fetched');
      const after = await svc.statusAheadBehind(dir);
      expect(after).toMatchObject({ branch: 'main', isDirty: false, ahead: 0, behind: 0 });
      expect(typeof after?.lastFetchedAt).toBe('string');
      expect(Number.isNaN(Date.parse(after!.lastFetchedAt!))).toBe(false);
    });

    it('a repoRoot that is not the repository of the project: statusAheadBehind/log → null, fetch/sync/publishBranch → skipped', async () => {
      const foreign = path.join(tmp, 'foreign');
      fs.mkdirSync(foreign);
      await git(['init', '-b', 'main'], foreign);
      await configureUser(foreign);
      write(foreign, 'x.md', '# x\n');
      await git(['add', '-A'], foreign);
      await git(['commit', '-m', 'foreign'], foreign);
      const svc = new GitService(dir, [dir]);
      const { spy } = spyNetwork(svc);

      expect(await svc.statusAheadBehind(foreign)).toBeNull();
      expect(await svc.log(null, null, 10, foreign)).toBeNull();
      expect((await svc.fetch(foreign)).status).toBe('skipped');
      expect((await svc.sync(foreign)).status).toBe('skipped');
      expect(await svc.publishBranch(foreign)).toEqual({ status: 'skipped' });
      expect(await svc.fetchNonBlocking({ repoRoot: foreign })).toEqual({ status: 'skipped' });
      // A subdirectory of the repository is not its root either.
      expect(await svc.statusAheadBehind(path.join(dir, 'pages'))).toBeNull();
      expect(spy).not.toHaveBeenCalled();

      // The repository's own root passes the gate.
      expect(await svc.log(null, null, 10, dir)).not.toBeNull();
    });

    it('a repoRoot given through a symlink to the worktree passes the gate (compared by realpath)', async () => {
      const link = path.join(tmp, 'link-to-work');
      fs.symlinkSync(dir, link, 'dir');
      const svc = new GitService(dir, [dir]);

      expect(await svc.statusAheadBehind(link)).toMatchObject({ branch: 'main', ahead: 0, behind: 0, lastFetchedAt: null });
      expect(await svc.log(null, null, 10, link)).not.toBeNull();
      expect((await svc.fetch(link)).status).toBe('fetched');
    });
  });

  describe('across the projects of one repository (setRepoPeers)', () => {
    let broadcast: ReturnType<typeof vi.fn>;
    let turnB: boolean;
    let a: GitService;
    let b: GitService;

    beforeEach(() => {
      broadcast = vi.fn();
      const gateway = { broadcast } as unknown as WsGateway;
      turnB = false;
      const bDir = path.join(dir, 'b');
      a = new GitService(dir, [dir], () => false, new ProjectWsEmitter(gateway, 'proj-a'));
      b = new GitService(bDir, [path.join(bDir, 'pages')], () => turnB, new ProjectWsEmitter(gateway, 'proj-b'));
      a.setRepoPeers(() => [a, b]);
      b.setRepoPeers(() => [a, b]);
    });

    it('publishBranch(repoRoot) returns busy on a disk-mutating turn in ANOTHER project of the repository; the quiet form does not', async () => {
      write(dir, 'pages/brief.md', '# brief local\n');
      await git(['commit', '-am', 'local'], dir);
      const remoteTip = (await git(['rev-parse', 'main'], bare)).trim();
      turnB = true;

      expect(await a.publishBranch(dir)).toEqual({ status: 'busy' });
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(remoteTip);

      // The quiet form (a Remote Run turn calls it) does not refuse on a turn.
      const quiet = await a.publishBranch();
      expect(quiet.status).toBe('published');
    });

    it('sync(repoRoot) returns busy when behind > 0 and a disk-mutating turn runs in ANOTHER project of the repository', async () => {
      await pushFromOtherClone('pages/remote.md', '# remote\n');
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();
      turnB = true;

      expect((await a.sync(dir)).status).toBe('busy');
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(headBefore);

      turnB = false;
      expect((await a.sync(dir)).status).toBe('fast-forwarded');
    });

    it('fetch(repoRoot) sends git:status-changed { headChanged: false } once to the room of every project of the repository', async () => {
      expect((await a.fetch(dir)).status).toBe('fetched');
      expect(statusChangedIn(broadcast, 'proj-a')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
      expect(statusChangedIn(broadcast, 'proj-b')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
    });

    it('sync(repoRoot) sends git:status-changed { headChanged: true } once to the room of every project of the repository', async () => {
      await pushFromOtherClone('pages/remote.md', '# remote\n');
      expect((await a.sync(dir)).status).toBe('fast-forwarded');
      expect(statusChangedIn(broadcast, 'proj-a')).toEqual([{ kind: 'git:status-changed', headChanged: true }]);
      expect(statusChangedIn(broadcast, 'proj-b')).toEqual([{ kind: 'git:status-changed', headChanged: true }]);
    });

    it('publishBranch(repoRoot) sends git:status-changed exactly once to every project room (push() already told its own)', async () => {
      write(dir, 'pages/brief.md', '# brief local\n');
      await git(['commit', '-am', 'local'], dir);

      expect((await a.publishBranch(dir)).status).toBe('published');
      expect(statusChangedIn(broadcast, 'proj-a')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
      expect(statusChangedIn(broadcast, 'proj-b')).toEqual([{ kind: 'git:status-changed', headChanged: false }]);
    });
  });

  describe('fetchNonBlocking (M28 awf7h6j1)', () => {
    it('[ac:ac-dwa-nieblokujace-wywolania-w-czasie-t] two non-blocking calls in the same tick: one started, one joined, a single git fetch', async () => {
      const svc = new GitService(dir, [dir]);
      const { spy } = spyNetwork(svc);

      const results = await Promise.all([
        svc.fetchNonBlocking({ repoRoot: dir }),
        svc.fetchNonBlocking({ repoRoot: dir }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual(['joined', 'started']);
      await vi.waitFor(async () => expect((await svc.fetchMarkers(dir)).lastFetchedAt).not.toBeNull(), { timeout: 10_000 });
      expect(upstreamFetches(spy)).toBe(1);
    });

    it('[ac:ac-nieblokujace-pobranie-wraca-do-wolaja] returns at once, before the fetch ends; git:status-changed { headChanged: false } comes after fetched', async () => {
      const broadcast = vi.fn();
      const svc = new GitService(dir, [dir], () => false, new ProjectWsEmitter({ broadcast } as unknown as WsGateway, 'proj-1'));
      const target = svc as unknown as NetworkSpyTarget;
      const original = target.gitNetwork.bind(svc);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      vi.spyOn(target, 'gitNetwork').mockImplementation(async (args, d) => {
        if (args[0] === 'fetch' && args.length === 2) await held;
        return original(args, d);
      });

      const result = await svc.fetchNonBlocking({ repoRoot: dir });

      // The fetch is still held back: the call returned without its result.
      expect(result).toEqual({ status: 'started' });
      expect(statusChangedIn(broadcast, 'proj-1')).toEqual([]);
      const during = await svc.fetchMarkers(dir);
      expect(during.lastStartedAt).not.toBeNull();
      expect(during.lastFetchedAt).toBeNull();
      // A call while it runs joins it.
      expect(await svc.fetchNonBlocking({ repoRoot: dir, force: true })).toEqual({ status: 'joined' });

      release();
      await vi.waitFor(() => expect(statusChangedIn(broadcast, 'proj-1')).toEqual([{ kind: 'git:status-changed', headChanged: false }]), {
        timeout: 10_000,
      });
      expect((await svc.fetchMarkers(dir)).lastFetchedAt).not.toBeNull();
    });

    it('[ac:ac-nieblokujace-wywolanie-przed-uplywem] a non-blocking call before FETCH_FRESHNESS_MS since the last fetch start returns fresh and does not fetch', async () => {
      expect(FETCH_FRESHNESS_MS).toBeGreaterThan(0);
      const svc = new GitService(dir, [dir]);
      expect((await svc.fetch(dir)).status).toBe('fetched');
      const { spy } = spyNetwork(svc);

      expect(await svc.fetchNonBlocking({ repoRoot: dir })).toEqual({ status: 'fresh' });
      expect(await svc.fetchNonBlocking()).toEqual({ status: 'fresh' });
      expect(spy).not.toHaveBeenCalled();
    });

    it('[ac:ac-wywolanie-z-pominieciem-progu-pobiera] with force the call fetches despite the freshness threshold', async () => {
      const svc = new GitService(dir, [dir]);
      expect((await svc.fetch(dir)).status).toBe('fetched');
      const firstFetchedAt = (await svc.fetchMarkers(dir)).lastFetchedAt;
      const { spy } = spyNetwork(svc);

      expect(await svc.fetchNonBlocking({ repoRoot: dir, force: true })).toEqual({ status: 'started' });
      await vi.waitFor(() => expect(upstreamFetches(spy)).toBe(1), { timeout: 10_000 });
      await vi.waitFor(async () => expect((await svc.fetchMarkers(dir)).lastFetchedAt).not.toBe(firstFetchedAt), {
        timeout: 10_000,
      });
    });

    it('fetch markers: lastStartedAt is set by a failing fetch too, lastFetchedAt only after fetched; markers are keyed by repository root', async () => {
      const svc = new GitService(dir, [dir]);
      expect(await svc.fetchMarkers(dir)).toEqual({ lastStartedAt: null, lastFetchedAt: null });

      await git(['remote', 'set-url', 'origin', path.join(tmp, 'missing.git')], dir);
      expect((await svc.fetch(dir)).status).toBe('error');
      const afterError = await svc.fetchMarkers(dir);
      expect(afterError.lastStartedAt).not.toBeNull();
      expect(afterError.lastFetchedAt).toBeNull();

      await git(['remote', 'set-url', 'origin', bare], dir);
      expect((await svc.fetch(dir)).status).toBe('fetched');
      const afterFetched = await svc.fetchMarkers(dir);
      expect(afterFetched.lastFetchedAt).not.toBeNull();

      // Another service of the same repository (another project) reads the same markers.
      const peer = new GitService(path.join(dir, 'b'), [path.join(dir, 'b', 'pages')]);
      expect(await peer.fetchMarkers(dir)).toEqual(afterFetched);
    });

    it('busy: the repository lock is taken by another operation — no fetch starts', async () => {
      const svc = new GitService(dir, [dir]);
      const { spy } = spyNetwork(svc);
      let inner: unknown;
      await svc.tryWithRepoLock(async () => {
        inner = await svc.fetchNonBlocking({ repoRoot: dir });
      });
      expect(inner).toEqual({ status: 'busy' });
      expect(spy).not.toHaveBeenCalled();
    });
  });
});
