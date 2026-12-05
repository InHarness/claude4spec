import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertKnownFlags, parseArgs, waitServerSeconds } from './args.js';
import { CliError, codeToExit } from './errors.js';
import {
  assertExecutionModeSelectors,
  validateCommandContributions,
  WAIT_SERVER_MODES,
  WORKSPACE_DELEGATING_CODES,
  type CliCommandContribution,
  type CliExecutionMode,
} from './registry.js';
import { __resetDelegateTargets, delegateWorkspaceGet, resolveWorkspaceTarget } from './delegate.js';
import {
  AgentError,
  healthCheck,
  isWorkspaceShape,
  serverWaitLimitMs,
  setServerWaitSeconds,
  workspaceHealthCheck,
} from '../../core/agent/http.js';
import { resolveHomeServer, WorkspaceResolveError } from '../../core/workspace/resolve.js';
import { WorkspaceRegistry } from '../../server/workspace/registry.js';

/**
 * 2.1.116 (M11 `e6zl4ble`, `euyb84yv`, `hy4dlema`, `tcs1yuku`; L14 `flt0hm9r`)
 * — the `workspace-delegating` execution mode and the global `--wait-server`.
 *
 * A `workspace-delegating` command names no project: the dispatcher takes the
 * home from `--cwd <home>`, the server from that home's registry entry, and
 * health-checks it on `GET /api/workspace`, outside the project prefix. The
 * global `--wait-server <sekundy>` lengthens only the "connection refused"
 * outcome of the health-check, for the two modes that have one.
 */

const contribution = (over: Partial<CliCommandContribution>): CliCommandContribution => ({
  name: 'ws-cmd',
  executionMode: 'workspace-delegating',
  flags: ['cwd'],
  errorCodes: [],
  handler: async () => {},
  ...over,
});

const ALL_MODES: readonly CliExecutionMode[] = [
  'server-delegating',
  'fs-scoped',
  'registry-write',
  'registry-read',
  'scaffold',
  'home-write',
  'workspace-delegating',
];

/** A free loopback port, not listened on once this returns. */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** A real HTTP server on `port` (0 = any), answering with `route`; records every request URL. */
async function serve(
  port: number,
  route: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ port: number; baseUrl: string; urls: string[]; close(): Promise<void> }> {
  const urls: string[] = [];
  const server = http.createServer((req, res) => {
    urls.push(req.url ?? '');
    route(req, res);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const bound = (server.address() as AddressInfo).port;
  return {
    port: bound,
    baseUrl: `http://127.0.0.1:${bound}`,
    urls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sendJson(res: http.ServerResponse, body: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

const CONFIG = { name: 'peer', $schemaVersion: 4, configHash: 'sha256:abc' };

/** A claude4spec-shaped server: the project config and the workspace routes. */
const c4sRoute = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  const url = req.url ?? '';
  if (url.endsWith('/config')) return sendJson(res, CONFIG);
  if (url === '/api/workspace') return sendJson(res, { name: 'team', projects: [] });
  if (url.startsWith('/api/workspace/echo')) return sendJson(res, { data: { echoed: url } });
  sendJson(res, { error: { code: 'NOT_FOUND', message: url } }, 404);
};

afterEach(() => {
  setServerWaitSeconds(0);
});

describe('the workspace-delegating mode at the dispatcher (M11 e6zl4ble)', () => {
  const dispatch = async (argv: string[], command: CliCommandContribution): Promise<void> => {
    const args = parseArgs(argv);
    assertKnownFlags(args, command);
    assertExecutionModeSelectors(args, command);
    await command.handler(args);
  };

  for (const selector of ['project', 'workspace', 'server'] as const) {
    it(`[section:e6zl4ble] refuses --${selector} with INVALID_ARGS before the handler runs`, async () => {
      const calls: string[] = [];
      const command = contribution({ handler: async () => void calls.push('handler') });
      const run = dispatch(['ws-cmd', '--cwd', '/tmp/h', `--${selector}`, 'x'], command);
      await expect(run).rejects.toBeInstanceOf(CliError);
      await expect(run).rejects.toMatchObject({ code: 'INVALID_ARGS' });
      await expect(run).rejects.toThrow(/workspace-delegating/);
      expect(calls).toEqual([]);
    });
  }

  it('[section:flt0hm9r] a workspace-delegating contribution declares --cwd, no shared selector and no catalog operation', () => {
    expect(validateCommandContributions([contribution({})], () => true)).toEqual([]);
    const noCwd = validateCommandContributions([contribution({ flags: [] })], () => true);
    expect(noCwd).toHaveLength(1);
    expect(noCwd[0]).toContain('--cwd');
    const selector = validateCommandContributions([contribution({ flags: ['cwd', 'project'] })], () => true);
    expect(selector).toHaveLength(1);
    expect(selector[0]).toContain('--project');
    const operation = validateCommandContributions([contribution({ operation: 'overview' })], () => true);
    expect(operation).toHaveLength(1);
    expect(operation[0]).toContain("'server-delegating'");
  });

  it('[section:tcs1yuku] inherits the server-reachability codes, without PROJECT_NOT_IN_WORKSPACE', () => {
    expect(WORKSPACE_DELEGATING_CODES).toContain('SERVER_NOT_RUNNING');
    expect(WORKSPACE_DELEGATING_CODES).toContain('SERVER_NOT_RECOGNIZED');
    expect(WORKSPACE_DELEGATING_CODES).not.toContain('PROJECT_NOT_IN_WORKSPACE');
  });
});

describe('the global --wait-server flag (M11 hy4dlema)', () => {
  it('[section:hy4dlema] is a dispatcher flag: no command declares it, every command parses it', () => {
    const args = parseArgs(['ws-cmd', '--cwd', '/tmp/h', '--wait-server', '5']);
    expect(() => assertKnownFlags(args, contribution({}))).not.toThrow();
    expect(waitServerSeconds(args)).toBe(5);
    expect(waitServerSeconds(parseArgs(['ws-cmd', '--wait-server', '0.5']))).toBe(0.5);
    expect(waitServerSeconds(parseArgs(['ws-cmd']))).toBe(0);
    const declared = validateCommandContributions([contribution({ flags: ['cwd', 'wait-server'] })], () => true);
    expect(declared).toHaveLength(1);
    expect(declared[0]).toContain('--wait-server');
  });

  it('[section:hy4dlema] an unreadable value is INVALID_ARGS', () => {
    for (const bad of ['-1', 'soon', '1s', '']) {
      expect(() => waitServerSeconds(parseArgs(['ws-cmd', `--wait-server=${bad}`])), bad).toThrow(CliError);
    }
  });

  it('[section:euyb84yv] is honoured by server-delegating and workspace-delegating only', () => {
    expect([...WAIT_SERVER_MODES].sort()).toEqual(['server-delegating', 'workspace-delegating']);
    const args = parseArgs(['cmd', '--wait-server', '3']);
    for (const executionMode of ALL_MODES) {
      const check = (): void => assertExecutionModeSelectors(args, { name: 'cmd', executionMode });
      if (WAIT_SERVER_MODES.includes(executionMode)) expect(check, executionMode).not.toThrow();
      else expect(check, executionMode).toThrow(/--wait-server is not accepted/);
    }
  });

  it('the bin sets the limit after the mode branch and before the handler', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'c4s.ts'), 'utf8');
    const mode = src.indexOf('assertExecutionModeSelectors(args, command);');
    const wait = src.indexOf('setServerWaitSeconds(waitServerSeconds(args));');
    const handler = src.indexOf('return command.handler(args);');
    expect(mode).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(mode);
    expect(handler).toBeGreaterThan(wait);
  });
});

describe('the health-check under --wait-server (M11 euyb84yv)', () => {
  it('[ac:ac-komenda-c4s-z-wait-server-sekundy-gdy] no server starts listening within the limit → SERVER_NOT_RUNNING after the limit, exit 8', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    setServerWaitSeconds(0.6);
    expect(serverWaitLimitMs()).toBe(600);
    const started = Date.now();
    const err = await healthCheck(baseUrl, `${baseUrl}/api/projects/p`, 'team').catch((e: unknown) => e);
    const waited = Date.now() - started;
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('SERVER_NOT_RUNNING');
    expect((err as AgentError).message).toContain('team');
    expect(waited).toBeGreaterThanOrEqual(550);
    expect(codeToExit('SERVER_NOT_RUNNING')).toBe(8);

    // The same for the workspace-level health-check.
    const wsErr = await workspaceHealthCheck(baseUrl, 'team').catch((e: unknown) => e);
    expect((wsErr as AgentError).code).toBe('SERVER_NOT_RUNNING');
  });

  it('[ac:ac-komenda-c4s-z-wait-server-sekundy-wyw] a server that starts listening within the limit answers the command instead of SERVER_NOT_RUNNING', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    setServerWaitSeconds(10);
    let srv: Awaited<ReturnType<typeof serve>> | undefined;
    const late = new Promise<void>((resolve) => {
      setTimeout(() => {
        void serve(port, c4sRoute).then((s) => {
          srv = s;
          resolve();
        });
      }, 400);
    });
    try {
      await expect(healthCheck(baseUrl, `${baseUrl}/api/projects/p`)).resolves.toBeUndefined();
      await late;
      expect(srv!.urls).toContain('/api/projects/p/config');
    } finally {
      await late;
      await srv?.close();
    }
  });

  it('[section:euyb84yv] without the flag a refused connection answers at once', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const started = Date.now();
    const err = await healthCheck(baseUrl, `${baseUrl}/api/projects/p`).catch((e: unknown) => e);
    expect((err as AgentError).code).toBe('SERVER_NOT_RUNNING');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('[section:euyb84yv] the flag changes only the refused-connection outcome: a foreign process answers at once', async () => {
    const srv = await serve(0, (_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<html>nginx</html>');
    });
    setServerWaitSeconds(30);
    try {
      const started = Date.now();
      const err = await healthCheck(srv.baseUrl, `${srv.baseUrl}/api/projects/p`).catch((e: unknown) => e);
      expect((err as AgentError).code).toBe('SERVER_NOT_RECOGNIZED');
      const wsErr = await workspaceHealthCheck(srv.baseUrl).catch((e: unknown) => e);
      expect((wsErr as AgentError).code).toBe('SERVER_NOT_RECOGNIZED');
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await srv.close();
    }
  });
});

describe('the workspace-level health-check (M11 euyb84yv, variant workspace-delegating)', () => {
  it('[section:euyb84yv] calls GET /api/workspace, outside the project prefix', async () => {
    const srv = await serve(0, c4sRoute);
    try {
      await expect(workspaceHealthCheck(srv.baseUrl, 'team')).resolves.toBeUndefined();
      expect(srv.urls).toEqual(['/api/workspace']);
    } finally {
      await srv.close();
    }
  });

  it('[section:euyb84yv] has no PROJECT_NOT_IN_WORKSPACE outcome: any other answer is SERVER_NOT_RECOGNIZED', async () => {
    const srv = await serve(0, (_req, res) => sendJson(res, { error: { code: 'NOT_FOUND', message: 'x' } }, 404));
    try {
      const err = await workspaceHealthCheck(srv.baseUrl).catch((e: unknown) => e);
      expect((err as AgentError).code).toBe('SERVER_NOT_RECOGNIZED');
    } finally {
      await srv.close();
    }
    expect(isWorkspaceShape({ name: 'team', projects: [], extra: 1 })).toBe(true);
    expect(isWorkspaceShape({ name: 'team' })).toBe(false);
    expect(isWorkspaceShape([])).toBe(false);
  });
});

describe('the server of the home --cwd names (M11 e6zl4ble, euyb84yv)', () => {
  let tmp: string;
  let registryHome: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-mode-')));
    registryHome = path.join(tmp, 'registry');
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryHome;
    __resetDelegateTargets();
  });

  afterEach(() => {
    __resetDelegateTargets();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function makeHome(dir: string): string {
    const home = path.join(tmp, dir);
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude4spec', 'workspace.json'), JSON.stringify({ projects: [], plugins: [] }));
    return home;
  }

  it('[section:euyb84yv] takes the address from the home\'s registry entry, never from a project', () => {
    const home = makeHome('team');
    const registry = new WorkspaceRegistry(registryHome);
    registry.registerHome(home, { port: 4777, name: 'team' });
    expect(resolveHomeServer({ cwd: home }, registry)).toEqual({
      workspaceName: 'team',
      home,
      localUrl: 'http://localhost:4777',
    });
  });

  it('[section:e6zl4ble] a home without an entry is WORKSPACE_NOT_REGISTERED; a directory that is no home is INVALID_ARGS', () => {
    const registry = new WorkspaceRegistry(registryHome);
    const unregistered = makeHome('stranger');
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    const codeOf = (cwd: string): string => {
      try {
        resolveHomeServer({ cwd }, registry);
        return 'OK';
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceResolveError);
        return (err as WorkspaceResolveError).code;
      }
    };
    expect(codeOf(unregistered)).toBe('WORKSPACE_NOT_REGISTERED');
    expect(codeOf(plain)).toBe('INVALID_ARGS');
  });

  it('[section:e6zl4ble] health-checks the home\'s server and calls the workspace-level route', async () => {
    const srv = await serve(0, c4sRoute);
    try {
      const home = makeHome('team');
      new WorkspaceRegistry(registryHome).registerHome(home, { port: srv.port, name: 'team' });
      const args = parseArgs(['ws-cmd', '--cwd', home]);
      const target = await resolveWorkspaceTarget(args);
      expect(target).toMatchObject({ workspaceName: 'team', baseUrl: `http://localhost:${srv.port}` });
      const payload = await delegateWorkspaceGet(args, '/api/workspace/echo', { a: '1' });
      expect(payload).toEqual({ echoed: '/api/workspace/echo?a=1' });
      // The health-check ran once (memoized), and nothing went under the project prefix.
      expect(srv.urls).toEqual(['/api/workspace', '/api/workspace/echo?a=1']);
      expect(srv.urls.some((u) => u.startsWith('/api/projects/'))).toBe(false);
    } finally {
      await srv.close();
    }
  });

  it('[section:tcs1yuku] no server at the home\'s address → SERVER_NOT_RUNNING naming the workspace; no --cwd → INVALID_ARGS', async () => {
    const port = await freePort();
    const home = makeHome('team');
    new WorkspaceRegistry(registryHome).registerHome(home, { port, name: 'team' });
    const err = await resolveWorkspaceTarget(parseArgs(['ws-cmd', '--cwd', home])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe('SERVER_NOT_RUNNING');
    expect((err as CliError).message).toContain('team');

    const missing = await resolveWorkspaceTarget(parseArgs(['ws-cmd'])).catch((e: unknown) => e);
    expect((missing as CliError).code).toBe('INVALID_ARGS');
  });
});
