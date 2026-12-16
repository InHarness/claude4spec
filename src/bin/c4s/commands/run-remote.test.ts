/**
 * 2.1.193 — M55 (Remote Runs), CLI (L14 `uvihvstj`): cli-command `run-remote`,
 * the `cli` channel of the catalog operation `run_remote`. An HTTP client of
 * `POST /api/projects/:id/runs` (endpoint `post-api-runs`) and nothing else: its
 * contract is the flags it accepts and refuses locally, the one request it makes
 * and what it prints — asserted against a real HTTP server.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError, codeToExit } from '../errors.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { CATALOG } from '../../../server/operations/catalog.js';
import { registerCoreOperations } from '../../../server/operations/core-operations.js';
import { __resetDelegateTargets } from '../delegate.js';
import { RUN_REMOTE_ARGS_CONFLICT, runRemoteBody, runRemoteCommand, runRunRemote } from './run-remote.js';

const CONFIG = {
  name: 'app',
  roots: [],
  entitiesDir: 'entities',
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

const PARENT = '01jb3k9x7q2m4n5p6r8s0t1v2w';

describe('[entity:run-remote] c4s run-remote', () => {
  let registryDir: string;
  let projectDir: string;
  let projectId: string;
  let prevHome: string | undefined;
  let stdout: string;
  let server: http.Server;
  let seen: Array<{ method: string; url: string; body: string }>;
  let status: number;
  let reply: unknown;

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rr-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rr-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    status = 201;
    reply = { data: { runId: '01jchild000000000000000000', host: { id: 'a', name: 'name-a' } } };
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? 'GET', url, body });
        res.statusCode = status;
        res.end(JSON.stringify(reply));
      });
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

  const args = (...argv: string[]) => parseArgs(['run-remote', ...argv, '--project', projectId, '--workspace', 'default']);
  const posts = () => seen.filter((r) => r.method === 'POST');
  const printed = () => JSON.parse(stdout) as Record<string, unknown>;
  const refusal = (argv: string[]) =>
    runRunRemote(args(...argv)).then(
      () => null,
      (e: unknown) => e,
    );

  it('[entity:run-remote] a first order is ONE POST /api/projects/:id/runs with workflow, artifact, settings, new, host and timeoutMinutes; it prints { runId, host }', async () => {
    await runRunRemote(
      args('--workflow', 'plan-execution', '--artifact', 'p1.md', '--set', 'maxRounds=3', '--set', 'note=a=b', '--new', '--host', 'a', '--timeout', '90'),
    );
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.url).toBe(`/api/projects/${projectId}/runs`);
    expect(JSON.parse(posts()[0]!.body)).toEqual({
      workflow: 'plan-execution',
      artifact: 'p1.md',
      settings: { maxRounds: '3', note: 'a=b' },
      new: true,
      host: 'a',
      timeoutMinutes: 90,
    });
    expect(printed()).toEqual({ runId: '01jchild000000000000000000', host: { id: 'a', name: 'name-a' } });
  });

  it('[entity:run-remote] without --host the body names no host (the server picks it); warnings and unconfirmed are printed when the server gives them', async () => {
    reply = { data: { runId: 'r1', host: { id: 'a', name: null }, warnings: ['w'], unconfirmed: true } };
    await runRunRemote(args('--workflow', 'plan-execution', '--artifact', 'p1.md'));
    expect(JSON.parse(posts()[0]!.body)).toEqual({ workflow: 'plan-execution', artifact: 'p1.md' });
    expect(printed()).toEqual({ runId: 'r1', host: { id: 'a', name: null }, warnings: ['w'], unconfirmed: true });
  });

  it('[ac:ac-c4s-run-remote-from-run-runid-instruc] --from-run with --instruction sends `{ fromRunId, instruction }` to the REST channel, which answers as `user`', async () => {
    await runRunRemote(args('--from-run', PARENT, '--instruction', 'Take B.'));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.url).toBe(`/api/projects/${projectId}/runs`);
    expect(JSON.parse(posts()[0]!.body)).toEqual({ fromRunId: PARENT, instruction: 'Take B.' });
  });

  it('[entity:run-remote] --from-run alone continues on the parent\'s host (no `host`); --host and --timeout pass', async () => {
    await runRunRemote(args('--from-run', PARENT));
    expect(JSON.parse(posts()[0]!.body)).toEqual({ fromRunId: PARENT });
    seen = [];
    stdout = '';
    await runRunRemote(args('--from-run', PARENT, '--host', 'b', '--timeout', '30'));
    expect(JSON.parse(posts()[0]!.body)).toEqual({ fromRunId: PARENT, host: 'b', timeoutMinutes: 30 });
  });

  it('[ac:ac-c4s-run-remote-from-run-runid-workflo] --from-run with --workflow (or --artifact, --set, --new), --instruction without --from-run, and neither end with RUN_REMOTE_ARGS_CONFLICT before the server is addressed', async () => {
    const cases: string[][] = [
      ['--from-run', PARENT, '--workflow', 'plan-execution'],
      ['--from-run', PARENT, '--artifact', 'p1.md'],
      ['--from-run', PARENT, '--set', 'a=1'],
      ['--from-run', PARENT, '--new'],
      ['--workflow', 'plan-execution', '--artifact', 'p1.md', '--instruction', 'yes'],
      ['--instruction', 'yes'],
      [],
    ];
    for (const argv of cases) {
      const err = await refusal(argv);
      expect(err, argv.join(' ')).toBeInstanceOf(CliError);
      expect((err as CliError).code, argv.join(' ')).toBe(RUN_REMOTE_ARGS_CONFLICT);
    }
    expect(seen).toEqual([]);
    expect(codeToExit(RUN_REMOTE_ARGS_CONFLICT)).toBe(1);
    expect(runRemoteCommand.errorCodes).toContain(RUN_REMOTE_ARGS_CONFLICT);
  });

  it('[entity:run-remote] a bad --timeout or --set is INVALID_ARGS locally; a positional argument too', async () => {
    for (const argv of [
      ['--workflow', 'w', '--artifact', 'a', '--timeout', 'long'],
      ['--workflow', 'w', '--artifact', 'a', '--set', 'novalue'],
      ['--workflow', 'w', '--artifact', 'a', '--set', 'k=1', '--set', 'k=2'],
      ['extra', '--workflow', 'w', '--artifact', 'a'],
    ]) {
      const err = await refusal(argv);
      expect(err, argv.join(' ')).toBeInstanceOf(CliError);
      expect((err as CliError).code, argv.join(' ')).toBe('INVALID_ARGS');
    }
    expect(seen).toEqual([]);
  });

  it('[entity:run-remote] a refusal of the server passes through 1:1 under its code', async () => {
    status = 404;
    reply = { error: { code: 'RUN_PARENT_NOT_FOUND', message: `Remote Run '${PARENT}' is not known` } };
    const err = await refusal(['--from-run', PARENT]);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe('RUN_PARENT_NOT_FOUND');
  });

  it('[entity:run-remote] the flags are --workflow, --artifact, --set, --new, --from-run, --instruction, --host, --timeout; it renders the catalog operation run_remote (cli direct)', () => {
    expect([...runRemoteCommand.flags].sort()).toEqual(['artifact', 'from-run', 'host', 'instruction', 'new', 'set', 'timeout', 'workflow']);
    expect(() => assertKnownFlags(args('--from-run', PARENT, '--instruction', 'x'), runRemoteCommand)).not.toThrow();
    expect(runRemoteCommand.name).toBe('run-remote');
    expect(runRemoteCommand.operation).toBe('run_remote');
    registerCoreOperations();
    expect(CATALOG.require('run_remote').channels.cli.kind).toBe('direct');
  });

  it('[entity:run-remote] runRemoteBody builds the body from argv alone', () => {
    expect(runRemoteBody(parseArgs(['run-remote', '--from-run', PARENT, '--instruction', 'Take B.']))).toEqual({ fromRunId: PARENT, instruction: 'Take B.' });
    expect(runRemoteBody(parseArgs(['run-remote', '--workflow', 'w']))).toEqual({ workflow: 'w' });
  });
});
