import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError, codeToExit } from '../errors.js';
import { assertExecutionModeSelectors, validateCommandContributions, WORKSPACE_DELEGATING_CODES } from '../registry.js';
import { __resetDelegateTargets } from '../delegate.js';
import { setServerWaitSeconds } from '../../../core/agent/http.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { runWaitReady, waitReadyCommand, READINESS_PATH } from './wait-ready.js';
import { runRegisterHome } from './register-home.js';
import { runTrustImport } from './trust-import.js';
import type { WorkspaceNotReadyError, WorkspaceReadinessResponse } from '../../../shared/workspace-readiness.js';

/**
 * 2.1.116 — M31 `m31cli01` / `m06sqld7`: the workspace readiness command
 * `c4s wait-ready --cwd <home>` (mode `workspace-delegating`, M11 `e6zl4ble`)
 * and the machine build in an empty HOME that ends with it. The server is a
 * real HTTP double answering the two workspace-level routes the command uses:
 * the health-check (`GET /api/workspace`) and the readiness.
 */

/** A free loopback port, not listened on once this returns. */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

interface Srv {
  port: number;
  urls: string[];
  close(): Promise<void>;
}

async function serve(port: number, readiness: () => { status: number; body: unknown }): Promise<Srv> {
  const urls: string[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    urls.push(url);
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    };
    if (url === '/api/workspace') return send(200, { name: 'team', projects: [] });
    if (url === READINESS_PATH) {
      const r = readiness();
      return send(r.status, r.body);
    }
    send(404, { error: { code: 'NOT_FOUND', message: url } });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    urls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const READY: WorkspaceReadinessResponse = {
  projects: [
    { projectId: 'api', path: 'specs/api', state: 'ready', overlayVerdict: 'positive' },
    { projectId: 'docs', path: 'specs/docs', state: 'ready' },
  ],
  warnings: ["project 'ext' (/elsewhere/ext) does not lie in the git repository of the workspace's home; readiness skipped it"],
};

const NOT_READY: WorkspaceNotReadyError = {
  error: 'the workspace is not ready: docs (failed)',
  code: 'WORKSPACE_NOT_READY',
  projects: [
    { projectId: 'api', path: 'specs/api', state: 'ready' },
    { projectId: 'docs', path: 'specs/docs', state: 'failed', reason: 'config.json is broken' },
  ],
  warnings: [],
};

describe('c4s wait-ready (M31 m31cli01, m06sqld7)', () => {
  let tmp: string;
  let registryHome: string;
  let prevHome: string | undefined;
  let stdout: string;
  let write: ReturnType<typeof vi.spyOn>;
  const servers: Srv[] = [];

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wait-ready-')));
    registryHome = path.join(tmp, 'registry');
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryHome;
    __resetDelegateTargets();
    stdout = '';
    write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    write.mockRestore();
    setServerWaitSeconds(0);
    __resetDelegateTargets();
    for (const s of servers.splice(0)) await s.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A cloned team repository: a home with its committed description. */
  function makeHome(): string {
    const home = path.join(tmp, 'team');
    const projects = [
      { id: 'api', path: 'specs/api' },
      { id: 'docs', path: 'specs/docs' },
    ];
    for (const p of projects) fs.mkdirSync(path.join(home, p.path, '.claude4spec'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude4spec', 'workspace.json'), JSON.stringify({ projects, plugins: [] }, null, 2));
    return home;
  }

  /** The bin's path for one command: flag boundary, mode branch, then the handler. */
  async function dispatch(argv: string[]): Promise<void> {
    const args = parseArgs(argv);
    assertKnownFlags(args, waitReadyCommand);
    assertExecutionModeSelectors(args, waitReadyCommand);
    await waitReadyCommand.handler(args);
  }

  it('[section:m31cli01] the contribution: mode workspace-delegating, --cwd only, no readiness refusal of its own, no catalog operation (M43 l3admit0)', () => {
    expect(waitReadyCommand.name).toBe('wait-ready');
    expect(waitReadyCommand.executionMode).toBe('workspace-delegating');
    expect(waitReadyCommand.flags).toEqual(['cwd']);
    expect(waitReadyCommand.errorCodes).toEqual([]);
    expect(waitReadyCommand.errorCodes).not.toContain('WORKSPACE_NOT_READY');
    expect(waitReadyCommand.operation).toBeUndefined();
    expect(validateCommandContributions([waitReadyCommand], () => true)).toEqual([]);
    expect(WORKSPACE_DELEGATING_CODES).toContain('SERVER_NOT_RUNNING');
  });

  it('[section:m06sqld7] [entity:workspace-readiness-response] prints the projects and their states and the warnings; nothing goes under the project prefix', async () => {
    const home = makeHome();
    const srv = await serve(0, () => ({ status: 200, body: READY }));
    servers.push(srv);
    new WorkspaceRegistry(registryHome).registerHome(home, { port: srv.port, name: 'team' });

    await dispatch(['wait-ready', '--cwd', home]);

    expect(JSON.parse(stdout)).toEqual(READY);
    expect(srv.urls).toEqual(['/api/workspace', READINESS_PATH]);
    expect(srv.urls.some((u) => u.startsWith('/api/projects/'))).toBe(false);
  });

  it('[section:m06sqld7] [entity:workspace-not-ready-error] a failed build → WORKSPACE_NOT_READY with every project and its state, exit > 0', async () => {
    const home = makeHome();
    const srv = await serve(0, () => ({ status: 409, body: NOT_READY }));
    servers.push(srv);
    new WorkspaceRegistry(registryHome).registerHome(home, { port: srv.port, name: 'team' });

    const err = await dispatch(['wait-ready', '--cwd', home]).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CliError);
    const cli = err as CliError;
    expect(cli.code).toBe('WORKSPACE_NOT_READY');
    expect(cli.message).toContain('docs');
    expect(cli.details).toEqual({ projects: NOT_READY.projects, warnings: [] });
    expect(codeToExit(cli.code)).toBeGreaterThan(0);
    expect(stdout).toBe('');
  });

  it('[section:e6zl4ble] refuses the shared selectors and a positional argument with INVALID_ARGS, before any server is addressed', async () => {
    const home = makeHome();
    for (const argv of [
      ['wait-ready', '--cwd', home, '--project', 'api'],
      ['wait-ready', '--cwd', home, '--workspace', 'team'],
      ['wait-ready', '--cwd', home, '--server', 'http://localhost:1'],
      ['wait-ready', 'extra', '--cwd', home],
      ['wait-ready'],
    ]) {
      const err = await dispatch(argv).catch((e: unknown) => e);
      expect(err, argv.join(' ')).toBeInstanceOf(CliError);
      expect((err as CliError).code, argv.join(' ')).toBe('INVALID_ARGS');
    }
  });

  it('[ac:ac-komenda-trybu-workspace-delegating-wy] called with --cwd <home> outside any project directory, reaches the server of that home and does not end with PROJECT_NOT_FOUND', async () => {
    const home = makeHome();
    const srv = await serve(0, () => ({ status: 200, body: READY }));
    servers.push(srv);
    new WorkspaceRegistry(registryHome).registerHome(home, { port: srv.port, name: 'team' });
    const outside = path.join(tmp, 'elsewhere');
    fs.mkdirSync(outside);
    const prevCwd = process.cwd();
    process.chdir(outside);
    try {
      await expect(runWaitReady(parseArgs(['wait-ready', '--cwd', home]))).resolves.toBeUndefined();
    } finally {
      process.chdir(prevCwd);
    }
    expect(srv.urls).toContain(READINESS_PATH);
  });

  it('[section:m31cli01] no server and no --wait-server → SERVER_NOT_RUNNING (exit 8); wait-ready never starts one', async () => {
    const home = makeHome();
    const port = await freePort();
    new WorkspaceRegistry(registryHome).registerHome(home, { port, name: 'team' });
    const err = await dispatch(['wait-ready', '--cwd', home]).catch((e: unknown) => e);
    expect((err as CliError).code).toBe('SERVER_NOT_RUNNING');
    expect(codeToExit('SERVER_NOT_RUNNING')).toBe(8);
  });

  it('[section:m31cli01] the machine build in an empty HOME ends with readiness: register-home → trust-import → server start → wait-ready --cwd <home> --wait-server <limit>', async () => {
    const home = makeHome();
    const port = await freePort();
    expect(fs.existsSync(path.join(registryHome, 'workspaces.json'))).toBe(false);

    // 1. register-home — the entry of the home, with the port the server will listen on.
    await runRegisterHome(parseArgs(['register-home', '--cwd', home, '--port', String(port)]));
    // 2. trust-import — the plugin trust exported on another machine.
    const file = path.join(tmp, 'trust.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, projects: [{ projectId: 'api', path: 'specs/api' }] }));
    await runTrustImport(parseArgs(['trust-import', file, '--cwd', home]));
    const view = new WorkspaceRegistry(registryHome).getWorkspace('team')!;
    expect(view.home).toBe(home);
    expect(view.projects.find((p) => p.id === 'api')).toMatchObject({ trustProjectPlugins: true });

    // 3. the server starts listening only after wait-ready was called …
    let srv: Srv | undefined;
    const late = new Promise<void>((resolve) => {
      setTimeout(() => {
        void serve(port, () => ({ status: 200, body: READY })).then((s) => {
          srv = s;
          servers.push(s);
          resolve();
        });
      }, 400);
    });

    // 4. … and wait-ready waits for it with --wait-server (the bin sets the limit after the mode branch).
    stdout = '';
    const args = parseArgs(['wait-ready', '--cwd', home, '--wait-server', '10']);
    assertKnownFlags(args, waitReadyCommand);
    assertExecutionModeSelectors(args, waitReadyCommand);
    setServerWaitSeconds(10);
    await waitReadyCommand.handler(args);
    await late;

    expect(JSON.parse(stdout)).toEqual(READY);
    expect(srv!.urls).toEqual(['/api/workspace', READINESS_PATH]);
  });
});
