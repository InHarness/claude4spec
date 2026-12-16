/**
 * 2.1.11 — `c4s release-list` / `release-show` / `release-diff`, all
 * `server-delegating` over the release routes' `view=operation`. Asserted
 * against a real HTTP server, so the URL each command builds is part of what is
 * checked — and so is the absence of a request when the refusal is local.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../args.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { __resetDelegateTargets } from '../delegate.js';
import { toCliHint } from '../release-hint.js';
import { runReleaseList } from './release-list.js';
import express from 'express';
import { releaseShowCommand, runReleaseShow } from './release-show.js';
import { releasesRouter } from '../../../server/routes/releases.js';
import { errorHandler } from '../../../server/routes/errors.js';
import { LEGACY_REASON, releaseRejectedRig } from '../../../../tests/helpers/release-rejected-rig.js';
import { releaseDiffCommand, runReleaseDiff } from './release-diff.js';
import { codeToExit } from '../errors.js';

const CONFIG = { name: 'test-project', $schemaVersion: 4, configHash: 'sha256:test', roots: [], entitiesDir: 'entities', writingStyle: null, onboarding: {} };

describe('c4s release commands (2.1.11)', () => {
  let registryDir: string;
  let projectDir: string;
  let projectId: string;
  let prevHome: string | undefined;
  let stdout: string;
  let server: http.Server;
  let seen: string[];
  let status: number;
  let reply: unknown;
  /** 2.1.118 — when set, requests go to this handler (the real release routes) instead of `reply`. */
  let forward: http.RequestListener | null;

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;
    seen = [];
    status = 200;
    reply = {};
    forward = null;
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      seen.push(url);
      if (forward) return forward(req, res);
      res.statusCode = status;
      res.end(JSON.stringify(reply));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const registry = new WorkspaceRegistry(registryDir);
    const ws = registry.selectOrCreate({ name: 'default', port });
    projectId = registry.registerProject(ws, projectDir).id;
    __resetDelegateTargets();
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    __resetDelegateTargets();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(registryDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  const args = (...argv: string[]) => parseArgs([...argv, '--project', projectId, '--workspace', 'default']);
  const query = (url: string) => new URL(url, 'http://x').searchParams;

  describe('release-list', () => {
    it('prints the operation payload unchanged and sends no window it was not given', async () => {
      const payload = { releases: [{ id: 3, name: 'v3' }], total: 9 };
      reply = { data: payload };
      await runReleaseList(args('release-list'));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/\/releases\?view=operation$/);
      expect(JSON.parse(stdout)).toEqual(payload);
    });

    it('passes --limit / --offset through when given', async () => {
      reply = { data: { releases: [], total: 0 } };
      await runReleaseList(args('release-list', '--limit', '2', '--offset', '4'));
      const q = query(seen[0]!);
      expect(q.get('limit')).toBe('2');
      expect(q.get('offset')).toBe('4');
    });
  });

  describe('release-show', () => {
    it('encodes --release as one path segment and never interprets it', async () => {
      reply = { data: { release: { id: 1, name: 'team/v1' }, total: {} } };
      await runReleaseShow(args('release-show', '--release', 'team/v1', '--entity-types', 'endpoint,dto'));
      expect(seen[0]).toMatch(/\/releases\/team%2Fv1\/snapshot\?/);
      expect(query(seen[0]!).getAll('entityTypes')).toEqual(['endpoint', 'dto']);
    });

    it('passes a server refusal through with its own code', async () => {
      status = 404;
      reply = { error: { code: 'RELEASE_NOT_FOUND', message: "release 'current' not found" } };
      await expect(runReleaseShow(args('release-show', '--release', 'current'))).rejects.toMatchObject({
        code: 'RELEASE_NOT_FOUND',
      });
    });

    /**
     * 2.1.118 — the `cli-command` record `release-show`: its flags (with
     * `--paths`, `--slugs`, `--projection`), the delegated call, the printed
     * return (the operation payload as received) and a local error code with its exit.
     */
    it('[entity:cli-command/release-show] declares the record\'s flags, delegates to the snapshot route under view=operation (view=presence with --projection presence) with --paths repeated and --slugs as a list, prints the payload as received, and refuses a missing --release with INVALID_ARGUMENT (exit 4)', async () => {
      expect(releaseShowCommand.name).toBe('release-show');
      expect(releaseShowCommand.operation).toBe('release_show');
      expect(releaseShowCommand.executionMode).toBe('server-delegating');
      for (const flag of ['release', 'include', 'entity-types', 'paths', 'slugs', 'projection']) {
        expect(releaseShowCommand.flags, flag).toContain(flag);
      }
      expect(releaseShowCommand.errorCodes).toEqual(expect.arrayContaining(['INVALID_ARGUMENT', 'INVALID_ARGS']));

      const identification = {
        release: { id: 2, name: 'v2', description: 'v2', created_by: 'user', created_at: 'x', accepted_shadow: null },
        total: { entities: 1 },
        entities: [{ type: 'ac', slug: 'a', name: 'A', rejected: { fromVersion: 1, toVersion: 2, reason: 'refused' } }],
      };
      reply = { data: identification };
      await runReleaseShow(args('release-show', '--release', 'v2', '--entity-types', 'ac', '--slugs', 'a,b', '--paths', 'pages/x.md', '--paths', 'pages/y.md'));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/\/releases\/v2\/snapshot\?/);
      let q = query(seen[0]!);
      expect(q.get('view')).toBe('operation');
      expect(q.getAll('entityTypes')).toEqual(['ac']);
      expect(q.getAll('slugs')).toEqual(['a', 'b']);
      expect(q.getAll('paths')).toEqual(['pages/x.md', 'pages/y.md']);
      expect(q.has('projection')).toBe(false);
      expect(JSON.parse(stdout)).toEqual(identification);

      seen = [];
      stdout = '';
      const presence = { release: identification.release, total: { pages: 1 }, pages: [{ rootId: 'pages', path: 'x.md', exists: false }] };
      reply = { data: presence };
      await runReleaseShow(args('release-show', '--release', 'v2', '--paths', 'pages/x.md', '--projection', 'presence'));
      q = query(seen[0]!);
      expect(q.get('view')).toBe('presence');
      expect(q.has('projection')).toBe(false);
      expect(JSON.parse(stdout)).toEqual(presence);

      seen = [];
      await expect(runReleaseShow(args('release-show', '--include', 'pages'))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(codeToExit('INVALID_ARGUMENT')).toBe(4);
      await expect(runReleaseShow(args('release-show', '--release', 'v2', '--projection', 'sizes'))).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
      expect(codeToExit('INVALID_ARGS')).toBe(4);
      expect(seen).toEqual([]);
    });

    it('[ac:ac-c4s-release-show-z-projection-presenc] c4s release-show with --projection presence returns presence rows', async () => {
      // The real release routes over a real release service, behind the test server.
      const rig = releaseRejectedRig();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const app = express()
          .use(express.json())
          .use('/api/projects/:projectId/releases', releasesRouter(rig.releaseService))
          .use(errorHandler);
        forward = app as unknown as http.RequestListener;
        await runReleaseShow(
          args(
            'release-show',
            '--release', 'v2',
            '--paths', 'pages/a.md',
            '--paths', 'pages/gone.md',
            '--entity-types', 'endpoint',
            '--slugs', 'ep-legacy-a,ep-gone',
            '--projection', 'presence',
          ),
        );
        expect(query(seen[0]!).get('view')).toBe('presence');
        const out = JSON.parse(stdout);
        expect(out.release).toMatchObject({ id: rig.v2Id, name: 'v2' });
        expect(out.total).toEqual({ entities: 2, pages: 2 });
        // Presence rows: existence and sizes, a section map per page, no content, no payload.
        expect(out.pages).toEqual([
          { rootId: 'pages', path: 'a.md', exists: true, size: 12, sections: [{ anchor: null, heading: 'A', level: 1, size: 8 }] },
          { rootId: 'pages', path: 'gone.md', exists: false },
        ]);
        expect(out.entities).toEqual([
          { type: 'endpoint', slug: 'ep-gone', exists: false },
          {
            type: 'endpoint',
            slug: 'ep-legacy-a',
            exists: true,
            size: fs.statSync(path.join(rig.entitiesDir, 'endpoint', 'ep-legacy-a.json')).size,
            rejected: { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` },
          },
        ]);
      } finally {
        warn.mockRestore();
        rig.cleanup();
      }
    });
  });

  describe('release-diff', () => {
    it('builds the diff route with literals untouched and every flag as its parameter', async () => {
      reply = { data: { from: null, to: { id: 2, name: 'v2' }, total: { entities: 0 }, entities: [] } };
      await runReleaseDiff(
        args(
          'release-diff',
          '--from', 'initial',
          '--to', 'v2',
          '--entity-types', 'endpoint',
          '--slugs', 'get-user',
          '--paths', 'pages/a.md',
          '--section-offset', '3',
          '--section-limit', '1',
          '--summary-only',
          '--limit', '7',
        ),
      );
      expect(seen[0]).toMatch(/\/releases\/initial\/diff\/v2\?/);
      const q = query(seen[0]!);
      expect(q.get('view')).toBe('operation');
      expect(q.getAll('entityTypes')).toEqual(['endpoint']);
      expect(q.getAll('slugs')).toEqual(['get-user']);
      expect(q.getAll('paths')).toEqual(['pages/a.md']);
      expect(q.get('sectionOffset')).toBe('3');
      expect(q.get('sectionLimit')).toBe('1');
      expect(q.get('summaryOnly')).toBe('true');
      expect(q.get('limit')).toBe('7');
      expect(q.has('offset')).toBe(false);
      expect(JSON.parse(stdout)).toEqual((reply as { data: unknown }).data);
    });

    /**
     * 2.1.118 — the `cli-command` record `release-diff`: its flags, the delegated
     * call, the printed return (the operation payload as received — a refused
     * entity with `rejected` included), and a local error code with its exit.
     */
    it('[entity:cli-command/release-diff] declares the record\'s flags, delegates to the diff route under view=operation with --entity-types / --slugs as the read filters, prints the payload with `rejected` as received, and refuses a missing --from with INVALID_ARGUMENT (exit 4)', async () => {
      expect(releaseDiffCommand.name).toBe('release-diff');
      expect(releaseDiffCommand.operation).toBe('release_diff');
      expect(releaseDiffCommand.executionMode).toBe('server-delegating');
      for (const flag of ['from', 'to', 'include', 'entity-types', 'slugs', 'roots', 'paths', 'summary-only', 'section-offset', 'section-limit']) {
        expect(releaseDiffCommand.flags, flag).toContain(flag);
      }
      expect(releaseDiffCommand.errorCodes).toEqual(expect.arrayContaining(['INVALID_ARGUMENT', 'INVALID_ARGS']));

      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: { entities: 1 },
          entities: [
            {
              type: 'endpoint',
              slug: 'ep-legacy',
              name: 'Legacy',
              op: 'update',
              before: { name: 'Legacy', legacy: true },
              after: { name: 'Legacy 2', legacy: true },
              rejected: { fromVersion: 1, toVersion: 2, reason: 'step v1 threw: legacy payload' },
            },
          ],
        },
      };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--entity-types', 'endpoint', '--slugs', 'ep-legacy,ep-gone'));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/\/releases\/v1\/diff\/v2\?/);
      const q = query(seen[0]!);
      expect(q.get('view')).toBe('operation');
      expect(q.getAll('entityTypes')).toEqual(['endpoint']);
      // An absent slug is the server's to answer with an empty list — sent as given.
      expect(q.getAll('slugs')).toEqual(['ep-legacy', 'ep-gone']);
      expect(JSON.parse(stdout)).toEqual((reply as { data: unknown }).data);

      seen = [];
      const refused = runReleaseDiff(args('release-diff', '--to', 'v2'));
      await expect(refused).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(codeToExit('INVALID_ARGUMENT')).toBe(4);
      expect(seen).toEqual([]);
    });

    it('repeats --paths', async () => {
      reply = { data: { from: null, to: { id: 2, name: 'v2' }, total: {} } };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--paths', 'pages/a.md', '--paths', 'pages/b.md'));
      expect(query(seen[0]!).getAll('paths')).toEqual(['pages/a.md', 'pages/b.md']);
    });

    it('sends empty list elements as written — the server judges them', async () => {
      status = 400;
      reply = { error: { code: 'INVALID_SLUGS_FILTER', message: 'slugs must not contain an empty element' } };
      await expect(
        runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--entity-types', 't', '--slugs', 'a,,b')),
      ).rejects.toMatchObject({ code: 'INVALID_SLUGS_FILTER' });
      expect(query(seen[0]!).getAll('slugs')).toEqual(['a', '', 'b']);
    });

    it('refuses a missing required flag locally, before any request', async () => {
      await expect(runReleaseDiff(args('release-diff', '--to', 'v2'))).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining('--from'),
      });
      expect(seen).toEqual([]);
    });

    it('refuses an unknown flag locally with INVALID_ARGS (2.1.53) and lists the legal ones', async () => {
      await expect(
        runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--types', 'x')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('--entity-types') });
      expect(seen).toEqual([]);
    });

    it('refuses a non-repeatable list flag given twice instead of keeping the last', async () => {
      await expect(
        runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--entity-types', 't', '--slugs', 'a', '--slugs', 'b')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('--slugs') });
      expect(seen).toEqual([]);
    });

    it('refuses a trailing valueless --paths rather than dropping it', async () => {
      await expect(
        runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--paths', 'pages/a.md', '--paths')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(seen).toEqual([]);
    });

    it('reads --summary-only=true as the switch', async () => {
      reply = { data: { from: null, to: { id: 2, name: 'v2' }, total: {} } };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--summary-only=true'));
      expect(query(seen[0]!).get('summaryOnly')).toBe('true');
    });

    /**
     * 2.1.193 (M17 `t7d0uj8j`) — `--entity-view` is the operation's
     * `entityView`: sent as written, absent when not given, and a bare flag is
     * refused locally because it carries no value.
     */
    it('[ac:ac-c4s-release-diff-from-a-to-b-entity-v] CLI release-diff: --entity-view full travels as entityView=full, is absent without the flag, and a bare --entity-view is INVALID_ARGS', async () => {
      expect(releaseDiffCommand.flags).toContain('entity-view');
      const before = { name: 'Get user', method: 'GET' };
      const after = { name: 'Get user', method: 'POST' };
      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: { entities: 1 },
          entities: [{ type: 'endpoint', slug: 'get-user', name: 'Get user', op: 'update', before, after }],
        },
      };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--entity-view', 'full'));
      expect(query(seen[0]!).get('view')).toBe('operation');
      expect(query(seen[0]!).get('entityView')).toBe('full');
      const out = JSON.parse(stdout);
      expect(out.entities[0].before).toEqual(before);
      expect(out.entities[0].after).toEqual(after);

      seen = [];
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2'));
      expect(query(seen[0]!).has('entityView')).toBe(false);

      seen = [];
      await expect(
        runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2', '--entity-view')),
      ).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      expect(seen).toEqual([]);
    });

    it('[ac:ac-c4s-release-diff-from-a-to-b-entity-v] CLI release-diff: a truncationHint naming `entityView: \'full\'` is printed as `--entity-view full`', async () => {
      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: { entities: 1 },
          entities: [{ type: 'endpoint', slug: 'get-user', name: 'Get user', op: 'update', hunks: [], truncated: true }],
          truncationHint:
            "entity `endpoint/get-user` is the floor for its content — what is left: " +
            "`entityTypes: ['endpoint'], slugs: ['get-user']` so it stands first, or `entityView: 'full'` for both full states.",
        },
      };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2'));
      const out = JSON.parse(stdout);
      expect(out.truncated).toBe(true);
      expect(out.truncationHint).toContain('`--entity-view full`');
      expect(out.truncationHint).toContain('`--entity-types endpoint --slugs get-user`');
      expect(out.truncationHint).not.toContain('entityView');
    });

    it('marks a cut answer `truncated` and prints the hint in flag form', async () => {
      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: {},
          truncationHint:
            "page `pages/a.md` did not fit — continue with `paths: ['pages/a.md'], sectionOffset: 4, sectionLimit: 2` (without `roots`).",
        },
      };
      await runReleaseDiff(args('release-diff', '--from', 'v1', '--to', 'v2'));
      const out = JSON.parse(stdout);
      expect(out.truncated).toBe(true);
      expect(out.truncationHint).toContain('`--paths pages/a.md --section-offset 4 --section-limit 2`');
      expect(out.truncationHint).toContain('`--roots`');
    });

    /**
     * 2.1.78 (M17) — the CLI channel of the floor: the operation's hint names
     * no parameter, so the flag rewrite leaves it as it is — no next
     * `--section-offset`, no further call — and the answer is still `truncated`.
     */
    it('[ac:ac-release-diff-z-sectionlimit-1-ktorego] CLI release-diff: the floor hint of a sectionLimit 1 window passes through with truncated: true and names no next offset or call', async () => {
      const floor =
        'the section at position 0 of page pages/big.md exceeds the response budget on its own and was cut as text ' +
        '(truncated: true). The rest of its content cannot be read through release_diff — the operation does not split a section.';
      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: { pages: 1, sections: 2 },
          pages: [{ rootId: 'pages', path: 'big.md', op: 'update', sections: [{ anchor: 's0', content: 'qqq', truncated: true }] }],
          truncationHint: floor,
        },
      };
      await runReleaseDiff(
        args('release-diff', '--from', 'v1', '--to', 'v2', '--paths', 'pages/big.md', '--section-offset', '0', '--section-limit', '1'),
      );
      expect(query(seen[0]!).get('sectionLimit')).toBe('1');
      const out = JSON.parse(stdout);
      expect(out.truncated).toBe(true);
      expect(out.pages[0].sections[0].truncated).toBe(true);
      expect(out.truncationHint).toBe(floor);
      expect(out.truncationHint).not.toMatch(/--section-offset|--section-limit|--summary-only/);
    });

    /**
     * 2.1.79 (M17) — the CLI channel of the shared-budget retry: the operation's
     * parameter span is rewritten into runnable flags, `include: ['pages']` as
     * `--include pages`, with no object literal left in the hint.
     */
    it('[ac:ac-release-diff-z-include-obu-wymiarow-i] CLI release-diff: the shared-budget retry hint is printed in flag form — same --section-offset, --include pages', async () => {
      reply = {
        data: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          total: { entities: 1, pages: 1, sections: 2 },
          entities: [{ type: 'endpoint', slug: 'e1', op: 'update' }],
          pages: [{ rootId: 'pages', path: 'big.md', op: 'update', sections: [{ anchor: 's0', content: 'qqq', truncated: true }] }],
          truncationHint:
            'the section at position 0 of page pages/big.md was cut as text (truncated: true) because it shared the ' +
            "response budget with entity rows — read the same section again without them: `paths: ['pages/big.md'], " +
            "sectionOffset: 0, sectionLimit: 1, include: ['pages']` (without `roots`, which `paths` replaces).",
        },
      };
      await runReleaseDiff(
        args('release-diff', '--from', 'v1', '--to', 'v2', '--paths', 'pages/big.md', '--section-offset', '0', '--section-limit', '1'),
      );
      const out = JSON.parse(stdout);
      expect(out.truncated).toBe(true);
      expect(out.truncationHint).toContain('`--paths pages/big.md --section-offset 0 --section-limit 1 --include pages`');
      expect(out.truncationHint).not.toMatch(/include: \[|sectionOffset:|\['pages'\]/);
    });
  });
});

describe('toCliHint (2.1.11)', () => {
  it('maps parameters to flags by the one mechanical rule', () => {
    expect(toCliHint("read it with `entityTypes: ['endpoint'], slugs: ['get-user']`.")).toBe(
      'read it with `--entity-types endpoint --slugs get-user`.',
    );
    expect(toCliHint("continue with `include: ['entities'], offset: 7` next")).toBe(
      'continue with `--include entities --offset 7` next',
    );
    expect(toCliHint('`summaryOnly: true` and `sectionLimit: 1`')).toBe('`--summary-only` and `--section-limit 1`');
    expect(toCliHint('pass `toReleaseName` or `fromReleaseName`')).toBe('pass `--to` or `--from`');
  });

  it('[ac:ac-c4s-release-diff-from-a-to-b-entity-v] rewrites `entityView` like every other parameter', () => {
    expect(toCliHint("or `entityView: 'full'` for both full states")).toBe('or `--entity-view full` for both full states');
    expect(toCliHint('pass `entityView`')).toBe('pass `--entity-view`');
  });

  it('keeps a hinted value one shell word, apostrophes and spaces included', () => {
    expect(toCliHint("continue with `paths: ['pages/my notes.md'], sectionOffset: 2, sectionLimit: 1`")).toBe(
      "continue with `--paths 'pages/my notes.md' --section-offset 2 --section-limit 1`",
    );
    expect(toCliHint("continue with `paths: ['pages/don't.md'], sectionOffset: 2`")).toBe(
      "continue with `--paths 'pages/don'\\''t.md' --section-offset 2`",
    );
  });

  it('leaves prose and unknown code spans alone', () => {
    expect(toCliHint('marked `truncated: true` and `before`/`after`')).toBe('marked `truncated: true` and `before`/`after`');
  });
});
