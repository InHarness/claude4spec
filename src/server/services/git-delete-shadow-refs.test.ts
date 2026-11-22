import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { GitService, type GitHeldRepo } from './git.js';
import type { GitShadowDeleteResult } from '../../shared/git.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { WsGateway } from '../ws/gateway.js';

/**
 * 2.1.97 (M28 kbmq3tvb / ezudoqef / h8tvjbdd, M49 7xmafzkd) — `deleteShadowRefs(pairs, held)`,
 * the primitive of the shadow rejection, against real repositories: a working
 * clone `dir` whose `main` tracks `origin/main` in a bare repository `bare`,
 * with shadow refs `refs/runs/<id>` on both sides.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

/** The SHA `ref` points at in `cwd`, `null` when the ref is absent. */
async function refSha(cwd: string, ref: string): Promise<string | null> {
  return pexec('git', ['rev-parse', '-q', '--verify', ref], { cwd })
    .then((r) => r.stdout.trim() || null)
    .catch(() => null);
}

function writeConfigJson(cwd: string, gitCfg: Record<string, unknown>): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', builtin: true }], git: gitCfg },
      null,
      2,
    ),
  );
}

// Isolate from the developer's global/system git config (hooks, push settings).
const savedEnv: Record<string, string | undefined> = {};
let emptyGlobalConfig: string;
beforeAll(() => {
  emptyGlobalConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-gitcfg-')), 'gitconfig');
  fs.writeFileSync(emptyGlobalConfig, '');
  for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: emptyGlobalConfig, GIT_CONFIG_NOSYSTEM: '1' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(path.dirname(emptyGlobalConfig), { recursive: true, force: true });
});

describe('GitService.deleteShadowRefs (2.1.97)', () => {
  let tmp: string;
  let bare: string;
  let dir: string;

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-del-shadow-')));
    bare = path.join(tmp, 'remote.git');
    dir = path.join(tmp, 'work');
    await pexec('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(dir);
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    writeConfigJson(dir, { enabled: true });
    fs.mkdirSync(path.join(dir, 'pages'));
    fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', 'init'], dir);
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-q', '-u', 'origin', 'main'], dir);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A commit on top of HEAD (not on any branch) — the tip of a shadow. */
  async function commitOffHead(message: string): Promise<string> {
    return (await git(['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', message], dir)).trim();
  }

  /** A shadow `refs/runs/<id>` at a fresh tip, locally and on the remote; returns its tip. */
  async function shadow(id: string): Promise<string> {
    const tip = await commitOffHead(`shadow ${id}`);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['push', '-q', 'origin', `refs/runs/${id}:refs/runs/${id}`], dir);
    return tip;
  }

  /** Call the primitive the only way it is meant to be called — under the lock its caller holds. */
  async function deleteUnderLock(
    svc: GitService,
    pairs: { id: string; tipSha: string }[],
  ): Promise<GitShadowDeleteResult> {
    const result = await svc.tryWithRepoLock((lock) => {
      const held: GitHeldRepo = { root: dir, lock };
      return svc.deleteShadowRefs(pairs, held);
    });
    if (result === null) throw new Error('repository lock unexpectedly taken');
    return result;
  }

  function withRoom(): { svc: GitService; broadcast: ReturnType<typeof vi.fn> } {
    const gateway = { broadcast: vi.fn() };
    const svc = new GitService(dir, [dir], () => false, new ProjectWsEmitter(gateway as unknown as WsGateway, 'proj-1'));
    return { svc, broadcast: gateway.broadcast };
  }

  it('[entity:git-service-contract] deleteShadowRefs(pairs, held) is on GitService with the snippet\'s signature and GitShadowDeleteResult; on a real repo it removes the refs on the remote and locally → { status: "deleted", ids }', async () => {
    expectTypeOf<GitService['deleteShadowRefs']>().parameters.toEqualTypeOf<
      [{ id: string; tipSha: string }[], GitHeldRepo]
    >();
    expectTypeOf<GitService['deleteShadowRefs']>().returns.resolves.toEqualTypeOf<GitShadowDeleteResult>();
    expectTypeOf<GitShadowDeleteResult>().toEqualTypeOf<
      | { status: 'deleted' | 'local-only' | 'stale'; ids: string[] }
      | { status: 'remote-only'; ids: string[]; message: string }
      | { status: 'no-branch' | 'skipped' }
      | { status: 'error'; message: string }
    >();

    const a = await shadow('r1/work');
    const b = await shadow('r2/work');
    const svc = new GitService(dir, [dir]);
    expect(typeof svc.deleteShadowRefs).toBe('function');

    const result = await deleteUnderLock(svc, [
      { id: 'r1/work', tipSha: a },
      { id: 'r2/work', tipSha: b },
    ]);

    expect(result).toEqual({ status: 'deleted', ids: ['r1/work', 'r2/work'] });
    for (const ref of ['refs/runs/r1/work', 'refs/runs/r2/work']) {
      expect(await refSha(dir, ref)).toBeNull();
      expect(await refSha(bare, ref)).toBeNull();
    }
  });

  it('[entity:git-service-contract] the gate: git off or no repository → skipped, detached HEAD → no-branch; nothing is deleted', async () => {
    const tip = await shadow('r1/work');
    const svc = new GitService(dir, [dir]);

    writeConfigJson(dir, { enabled: false });
    expect(await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }])).toEqual({ status: 'skipped' });

    writeConfigJson(dir, { enabled: true });
    await git(['checkout', '-q', '--detach', 'HEAD'], dir);
    expect(await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }])).toEqual({ status: 'no-branch' });

    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    expect(await refSha(bare, 'refs/runs/r1/work')).toBe(tip);

    const noRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-norepo-'));
    try {
      writeConfigJson(noRepo, { enabled: true });
      const outside = new GitService(noRepo, [noRepo]);
      const res = await outside.tryWithRepoLock((lock) =>
        outside.deleteShadowRefs([{ id: 'r1/work', tipSha: tip }], { root: noRepo, lock }),
      );
      expect(res).toEqual({ status: 'skipped' });
    } finally {
      fs.rmSync(noRepo, { recursive: true, force: true });
    }
  });

  it('[ac:ac-deleteshadowrefs-dla-pary-ktorej-ref] a pair whose ref on the remote points at a SHA other than the expected one → stale with that pair\'s id', async () => {
    const tip = await shadow('r1/work');
    const fresh = await shadow('r2/work');
    // Someone rewrote r1 on the remote; the local ref still holds the old tip.
    const rewritten = await commitOffHead('rewritten r1');
    await git(['push', '-q', 'origin', `+${rewritten}:refs/runs/r1/work`], dir);
    const svc = new GitService(dir, [dir]);

    const result = await deleteUnderLock(svc, [
      { id: 'r1/work', tipSha: tip },
      { id: 'r2/work', tipSha: fresh },
    ]);

    expect(result).toEqual({ status: 'stale', ids: ['r1/work'] });
  });

  it('[ac:ac-po-wyniku-stale-z-deleteshadowrefs-ws] after a stale result every ref of the given pairs still exists on the remote and locally', async () => {
    const tip = await shadow('r1/work');
    const fresh = await shadow('r2/work');
    const rewritten = await commitOffHead('rewritten r1');
    await git(['push', '-q', 'origin', `+${rewritten}:refs/runs/r1/work`], dir);
    const { svc, broadcast } = withRoom();

    const result = await deleteUnderLock(svc, [
      { id: 'r1/work', tipSha: tip },
      { id: 'r2/work', tipSha: fresh },
    ]);

    expect(result.status).toBe('stale');
    // Nothing pushed, nothing deleted locally — the not-stale pair included.
    expect(await refSha(bare, 'refs/runs/r1/work')).toBe(rewritten);
    expect(await refSha(bare, 'refs/runs/r2/work')).toBe(fresh);
    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    expect(await refSha(dir, 'refs/runs/r2/work')).toBe(fresh);
    // No ref changed → no git:status-changed.
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('[ac:ac-deleteshadowrefs-dla-pary-ktorej-refa] a pair whose ref is absent on the remote counts as already deleted → deleted, and the local ref is removed', async () => {
    const tip = await shadow('r1/work');
    await git(['push', '-q', 'origin', ':refs/runs/r1/work'], dir);
    expect(await refSha(bare, 'refs/runs/r1/work')).toBeNull();
    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    const svc = new GitService(dir, [dir]);

    const result = await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }]);

    expect(result).toEqual({ status: 'deleted', ids: ['r1/work'] });
    expect(await refSha(dir, 'refs/runs/r1/work')).toBeNull();
  });

  it('[ac:ac-deleteshadowrefs-ktorego-usuniecie-lo] the local deletion failing after the push landed on the remote → remote-only { ids, message }, and git:status-changed { headChanged: false }', async () => {
    const tip = await shadow('r1/work');
    // A held ref lock makes the local transaction fail.
    const lockFile = path.join(dir, '.git', 'refs', 'runs', 'r1', 'work.lock');
    fs.writeFileSync(lockFile, '');
    const { svc, broadcast } = withRoom();

    const result = await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }]);

    expect(result.status).toBe('remote-only');
    if (result.status !== 'remote-only') throw new Error('unreachable');
    expect(result.ids).toEqual(['r1/work']);
    expect(result.message.length).toBeGreaterThan(0);
    expect(await refSha(bare, 'refs/runs/r1/work')).toBeNull();
    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    expect(broadcast).toHaveBeenCalledWith('proj-1', { kind: 'git:status-changed', headChanged: false });

    // The next Fetch prunes the leftover local ref (the remote no longer has it).
    fs.rmSync(lockFile);
    expect((await svc.fetch()).status).toBe('fetched');
    expect(await refSha(dir, 'refs/runs/r1/work')).toBeNull();
  });

  it('[ac:ac-deleteshadowrefs-na-galezi-bez-upstre] on a branch without an upstream → local-only: the local refs go, the remote is not touched', async () => {
    const tip = await shadow('r1/work');
    await git(['branch', '--unset-upstream'], dir);
    const { svc, broadcast } = withRoom();

    const result = await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }]);

    expect(result).toEqual({ status: 'local-only', ids: ['r1/work'] });
    expect(await refSha(dir, 'refs/runs/r1/work')).toBeNull();
    expect(await refSha(bare, 'refs/runs/r1/work')).toBe(tip);
    expect(broadcast).toHaveBeenCalledWith('proj-1', { kind: 'git:status-changed', headChanged: false });
  });

  it('[ac:ac-deleteshadowrefs-wobec-remote-u-bez-o] a remote without atomic push support → error { message }, no non-atomic fallback: the refs stay on the remote and locally', async () => {
    const tip = await shadow('r1/work');
    await git(['config', 'receive.advertiseAtomic', 'false'], bare);
    const { svc, broadcast } = withRoom();

    const result = await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }]);

    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('unreachable');
    expect(result.message).toMatch(/atomic/i);
    expect(result).not.toHaveProperty('recovery');
    expect(await refSha(bare, 'refs/runs/r1/work')).toBe(tip);
    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('[ac:ac-po-wyniku-deleted-z-deleteshadowrefs] after a deleted result the next fetch() does not bring the deleted refs/runs/* ref back', async () => {
    const tip = await shadow('r1/work');
    const kept = await shadow('r2/work');
    const { svc, broadcast } = withRoom();

    expect(await deleteUnderLock(svc, [{ id: 'r1/work', tipSha: tip }])).toEqual({
      status: 'deleted',
      ids: ['r1/work'],
    });
    expect(broadcast).toHaveBeenCalledWith('proj-1', { kind: 'git:status-changed', headChanged: false });

    expect((await svc.fetch()).status).toBe('fetched');
    expect(await refSha(dir, 'refs/runs/r1/work')).toBeNull();
    // The shadow namespace still syncs: the other shadow is there.
    expect(await refSha(dir, 'refs/runs/r2/work')).toBe(kept);
  });

  it('[section:ezudoqef] runs only under the lock its caller holds: a handle that is no longer live → error, nothing deleted', async () => {
    const tip = await shadow('r1/work');
    const svc = new GitService(dir, [dir]);
    let stale: GitHeldRepo | undefined;
    await svc.tryWithRepoLock(async (lock) => {
      stale = { root: dir, lock };
    });

    const result = await svc.deleteShadowRefs([{ id: 'r1/work', tipSha: tip }], stale!);

    expect(result.status).toBe('error');
    expect(await refSha(dir, 'refs/runs/r1/work')).toBe(tip);
    expect(await refSha(bare, 'refs/runs/r1/work')).toBe(tip);
  });
});
