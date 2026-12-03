/**
 * 2.1.63 / 2.1.112 (M01 `uxlvmu4n`, `mcdkzcb6`, `f2ob9gtq`): the Docker image
 * starts only through `docker/entrypoint.sh`, driven by PORT / PUBLIC_URL /
 * REMOTE_API_URL / WORKSPACE_DIR. It starts a workspace: the start runs in
 * WORKSPACE_DIR with `--yes --init-repo` and registers nothing over HTTP; the
 * old `project/.claude4spec/config.json` layout is refused with
 * LEGACY_PROJECT_MOUNT.
 *
 * No Docker here: the script is spawned with bash and a stub `node` first on
 * PATH. The stub replaces the image's CLI (`/app/dist/bin/claude4spec.js`)
 * with a stub server that records the argv and the directory it was started
 * with and listens on the `--port` it was given. So what is asserted is what
 * the real server would receive — its flags and its working directory — not
 * the text of the script. The container's git configuration is written to the
 * scratch directory, never to this machine's.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseLaunchArgs } from '../../../src/bin/launch.js';
import { effectiveRemoteUrl } from '../../../src/server/services/remote-http-client.js';

const REPO_ROOT = path.join(import.meta.dirname, '../../..');
const ENTRYPOINT = path.join(REPO_ROOT, 'docker/entrypoint.sh');
const DOCKERFILE = path.join(REPO_ROOT, 'docker/Dockerfile');
/** The image's CLI, as the entrypoint names it. */
const IMAGE_BIN = '/app/dist/bin/claude4spec.js';

/**
 * The stub server (CommonJS, `.cjs`).
 * - STUB_RECORD: JSON-lines file, one `{argv, pid, cwd, bin}` line at start;
 * - STUB_NO_LISTEN: never listen (argv-only cases on a fixed port).
 */
const STUB_SERVER = `
const fs = require('node:fs');
const http = require('node:http');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_RECORD, JSON.stringify({ argv, pid: process.pid, cwd: process.cwd(), bin: process.env.STUB_ORIG_BIN }) + '\\n');
const port = Number(argv[argv.indexOf('--port') + 1]);
const server = http.createServer((req, res) => { res.writeHead(200).end('ok'); });
const keepAlive = setInterval(() => {}, 60_000);
process.on('SIGTERM', () => { clearInterval(keepAlive); server.close(); process.exit(0); });
if (!process.env.STUB_NO_LISTEN) server.listen(port, '127.0.0.1');
`;

/**
 * The stub `node` (first on PATH): the start of the image's CLI runs the stub
 * server instead, with the same arguments; anything else runs the real node.
 */
const STUB_NODE = `#!/usr/bin/env bash
if [ "\${1:-}" = "${IMAGE_BIN}" ]; then
  export STUB_ORIG_BIN="$1"
  shift
  exec "$STUB_REAL_NODE" "$STUB_SERVER" "$@"
fi
exec "$STUB_REAL_NODE" "$@"
`;

/** A stub `mkdir` (first on PATH) for the default `/workspace`, which cannot be created here. */
const STUB_MKDIR = `#!/usr/bin/env bash
echo "$@" >> "$STUB_MKDIR_RECORD"
`;

interface StartRecord {
  argv: string[];
  pid: number;
  cwd: string;
  bin?: string;
}

let scratch: string;
let workspaceDir: string;
let binDir: string;
let globalConfig: string;
let recordPath: string;
let child: ChildProcess | undefined;
let exited: Promise<number | null> | undefined;
let stderr = '';

function readRecords(): StartRecord[] {
  if (!fs.existsSync(recordPath)) return [];
  return fs
    .readFileSync(recordPath, 'utf-8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as StartRecord);
}

async function waitFor<T>(probe: () => T | undefined, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; records: ${JSON.stringify(readRecords())}; stderr: ${stderr}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Runs the entrypoint as the container would, with exactly `env` (plus PATH,
 * HOME, the isolated git configuration and the stubs' knobs). WORKSPACE_DIR is
 * the scratch workspace unless `env` sets it, and unset with `unsetWorkspaceDir`.
 */
function startContainer(env: Record<string, string>, containerArgs: string[] = [], unsetWorkspaceDir = false): void {
  // `containerArgs` are what `docker run <image> <args…>` appends after the entrypoint.
  stderr = '';
  const fullEnv: Record<string, string> = {
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
    HOME: scratch,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    STUB_RECORD: recordPath,
    STUB_SERVER: path.join(scratch, 'stub-server.cjs'),
    STUB_REAL_NODE: process.execPath,
    WORKSPACE_DIR: workspaceDir,
    ...env,
  };
  if (unsetWorkspaceDir) delete fullEnv.WORKSPACE_DIR;
  child = spawn('bash', [ENTRYPOINT, ...containerArgs], {
    cwd: scratch,
    env: fullEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const proc = child;
  proc.stderr!.on('data', (c: Buffer) => {
    stderr += c.toString();
  });
  exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
}

async function startRecord(env: Record<string, string>, containerArgs: string[] = []): Promise<StartRecord> {
  startContainer(env, containerArgs);
  return waitFor(() => readRecords()[0], 'the server start');
}

async function startArgv(env: Record<string, string>): Promise<string[]> {
  return (await startRecord(env)).argv;
}

async function stopContainer(): Promise<void> {
  child!.kill('SIGTERM');
  await exited;
  fs.rmSync(recordPath, { force: true });
}

/** The value following `flag` in the server argv, or undefined when the flag is absent. */
function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

function safeDirectories(): string[] {
  if (!fs.existsSync(globalConfig)) return [];
  return fs
    .readFileSync(globalConfig, 'utf-8')
    .split('\n')
    .map((l) => /^\s*directory\s*=\s*(.*)$/.exec(l)?.[1]?.trim())
    .filter((v): v is string => v !== undefined);
}

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-entrypoint-')));
  workspaceDir = path.join(scratch, 'workspace');
  binDir = path.join(scratch, 'bin');
  globalConfig = path.join(scratch, '.gitconfig');
  recordPath = path.join(scratch, 'record.jsonl');
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(scratch, 'stub-server.cjs'), STUB_SERVER);
  fs.writeFileSync(path.join(binDir, 'node'), STUB_NODE, { mode: 0o755 });
});

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
  }
  // Safety net: a stub server must never outlive its test.
  for (const r of readRecords()) {
    try {
      process.kill(r.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  child = undefined;
  exited = undefined;
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('container entrypoint — environment contract (M01 mcdkzcb6)', () => {
  it('[ac:ac-kontener-uruchomiony-z-port-startuje] PORT becomes --port and the server listens on that port', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port) });
    expect(flagValue(argv, '--port')).toBe(String(port));
    // The server answers on 127.0.0.1:<PORT> — it listens there.
    const body = await (async () => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        try {
          return await (await fetch(`http://127.0.0.1:${port}/`)).text();
        } catch (err) {
          if (Date.now() > deadline) throw err;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
    })();
    expect(body).toBe('ok');
  });

  it('[section:mcdkzcb6] an unset or empty PORT starts with --port 3000', async () => {
    // Port 3000 may belong to a real app here: the stub server does not listen.
    for (const env of [{}, { PORT: '' }] as Record<string, string>[]) {
      const argv = await startArgv({ ...env, STUB_NO_LISTEN: '1' });
      expect(flagValue(argv, '--port'), JSON.stringify(env)).toBe('3000');
      await stopContainer();
    }
  });

  it('[ac:ac-kontener-uruchomiony-z-ustawiona-publ] a set PUBLIC_URL starts the server with --public-url equal to it', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), PUBLIC_URL: 'https://spec.example.test:8443' });
    expect(flagValue(argv, '--public-url')).toBe('https://spec.example.test:8443');
    expect(argv.filter((a) => a.startsWith('--public-url'))).toHaveLength(1);
  });

  it('[ac:ac-kontener-uruchomiony-bez-public-url-s] without PUBLIC_URL (unset or empty) the server starts without --public-url', async () => {
    for (const env of [{}, { PUBLIC_URL: '' }] as Record<string, string>[]) {
      const port = await freePort();
      const argv = await startArgv({ ...env, PORT: String(port) });
      expect(argv.some((a) => a.startsWith('--public-url')), JSON.stringify(env)).toBe(false);
      await stopContainer();
    }
  });

  it('[ac:ac-kontener-uruchomiony-z-ustawiona-remo] a set REMOTE_API_URL starts the server with --remote-url equal to it', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), REMOTE_API_URL: 'https://remote.example.test/api' });
    expect(flagValue(argv, '--remote-url')).toBe('https://remote.example.test/api');
    expect(argv.filter((a) => a.startsWith('--remote-url'))).toHaveLength(1);
  });

  it('[ac:ac-kontener-uruchomiony-bez-remote-api-u] without REMOTE_API_URL the server starts without --remote-url', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port) });
    expect(argv.some((a) => a.startsWith('--remote-url'))).toBe(false);
    // So the owner's value applies: config.remoteApiUrl, then the production address.
    const parsed = parseLaunchArgs(argv, workspaceDir);
    expect(parsed.remoteUrl).toBeUndefined();
    expect(effectiveRemoteUrl(parsed.remoteUrl, 'https://configured.example.test')).toBe('https://configured.example.test');
  });

  it('[ac:ac-remote-api-url-ustawiona-na-pusty-cia] REMOTE_API_URL set to an empty string starts without --remote-url (never an empty flag)', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), REMOTE_API_URL: '' });
    expect(argv.some((a) => a.startsWith('--remote-url'))).toBe(false);
    expect(argv).not.toContain('');
  });

  it('[ac:ac-kontener-z-ustawiona-remote-api-url-k] REMOTE_API_URL routes remote API traffic to its address without overriding the entrypoint', async () => {
    // 1. The image starts through the entrypoint script, with no CMD to override.
    const dockerfile = fs.readFileSync(DOCKERFILE, 'utf-8');
    expect(dockerfile).toMatch(/^COPY docker\/entrypoint\.sh \/usr\/local\/bin\/entrypoint\.sh$/m);
    expect(dockerfile).toMatch(/^ENTRYPOINT \["\/usr\/local\/bin\/entrypoint\.sh"\]$/m);
    expect(dockerfile).not.toMatch(/^CMD\b/m);

    // 2. With only the variable set, the server's effective remote base is its address,
    //    ahead of a different config.remoteApiUrl.
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), REMOTE_API_URL: 'https://remote.example.test' });
    const parsed = parseLaunchArgs(argv, workspaceDir);
    expect(parsed.remoteUrl).toBe('https://remote.example.test');
    expect(effectiveRemoteUrl(parsed.remoteUrl, 'https://configured.example.test')).toBe('https://remote.example.test');
  });

  it('[section:3zqke46q] a syntactically invalid REMOTE_API_URL reaches the server as --remote-url and is refused by its validation', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), REMOTE_API_URL: 'not a url' });
    expect(flagValue(argv, '--remote-url')).toBe('not a url');
    expect(() => parseLaunchArgs(argv, workspaceDir)).toThrow(/--remote-url/);
  });

  it('[section:mcdkzcb6] an unset or empty WORKSPACE_DIR means /workspace', async () => {
    // `/workspace` cannot be created outside a container: `mkdir` is stubbed.
    // Where `/workspace` is missing the start's `cd` then fails; where it
    // exists the start runs there. Either way the default is /workspace.
    fs.writeFileSync(path.join(binDir, 'mkdir'), STUB_MKDIR, { mode: 0o755 });
    for (const [label, env, unset] of [
      ['unset', {}, true],
      ['empty', { WORKSPACE_DIR: '' }, false],
    ] as [string, Record<string, string>, boolean][]) {
      const mkdirRecord = path.join(scratch, 'mkdir.log');
      const port = await freePort();
      startContainer({ ...env, PORT: String(port), STUB_MKDIR_RECORD: mkdirRecord, STUB_NO_LISTEN: '1' }, [], unset);
      await waitFor(() => (child!.exitCode !== null || readRecords()[0] ? true : undefined), 'the exit or the server start');
      expect(fs.readFileSync(mkdirRecord, 'utf-8'), label).toContain('/workspace');
      expect(safeDirectories(), label).toContain('/workspace');
      const started = readRecords()[0];
      if (started) expect(started.cwd, label).toBe(fs.realpathSync('/workspace'));
      if (child!.exitCode === null) child!.kill('SIGTERM');
      await exited;
      fs.rmSync(recordPath, { force: true });
      fs.rmSync(mkdirRecord, { force: true });
      fs.rmSync(globalConfig, { force: true });
    }
  });
});

describe('container entrypoint — the workspace start (M01 uxlvmu4n, r7ozfsa9, f2ob9gtq)', () => {
  it('[ac:ac-kontener-startuje-workspace-dir-jako] runs the image CLI in WORKSPACE_DIR with --yes --init-repo, without workspace selectors, on every interface, with no browser, in prod', async () => {
    const port = await freePort();
    const start = await startRecord({ PORT: String(port) });
    expect(start.bin).toBe(IMAGE_BIN);
    expect(start.cwd).toBe(workspaceDir);
    expect(fs.statSync(workspaceDir).isDirectory()).toBe(true);
    const { argv } = start;
    expect(argv).toContain('--yes');
    expect(argv).toContain('--init-repo');
    expect(argv.some((a) => a.startsWith('--cwd') || a.startsWith('--workspace'))).toBe(false);
    expect(flagValue(argv, '--host')).toBe('0.0.0.0');
    expect(argv).toContain('--no-open');
    expect(flagValue(argv, '--mode')).toBe('prod');
    // The flags parse as one start of the CLI.
    const parsed = parseLaunchArgs(argv, start.cwd);
    expect(parsed.port).toBe(port);

    // A stop is forwarded to the server, which shuts down cleanly.
    child!.kill('SIGTERM');
    expect(await exited).toBe(0);
  });

  it('[section:uxlvmu4n] the start runs with a fixed author identity and WORKSPACE_DIR trusted as safe.directory', async () => {
    const port = await freePort();
    await startRecord({ PORT: String(port) });
    const config = fs.readFileSync(globalConfig, 'utf-8');
    expect(config).toMatch(/name\s*=\s*claude4spec Docker/);
    expect(config).toMatch(/email\s*=\s*docker@claude4spec\.test/);
    expect(safeDirectories()).toEqual([workspaceDir]);
  });

  it('[section:f2ob9gtq] --mode has no variable: the start is prod whatever the environment says', async () => {
    const port = await freePort();
    const argv = await startArgv({ PORT: String(port), MODE: 'dev', C4S_MODE: 'dev' });
    expect(argv.filter((a) => a === '--mode')).toHaveLength(1);
    expect(flagValue(argv, '--mode')).toBe('prod');
  });

  it('[section:mcdkzcb6] nothing of the removed contract is read: PROJECT_DIR and PROJECT_TYPE change neither the flags nor the directory', async () => {
    const baselinePort = await freePort();
    const baseline = await startRecord({ PORT: String(baselinePort) });
    await stopContainer();

    const port = await freePort();
    const start = await startRecord({
      PORT: String(port),
      PROJECT_DIR: path.join(scratch, 'elsewhere'),
      PROJECT_TYPE: 'skill',
    });
    expect(start.argv).toEqual(baseline.argv.map((a) => (a === String(baselinePort) ? String(port) : a)));
    expect(start.cwd).toBe(workspaceDir);
    expect(fs.existsSync(path.join(scratch, 'elsewhere'))).toBe(false);
  });

  it('[ac:ac-kontener-ze-starym-ukladem-project-cl] the old project/.claude4spec/config.json layout under WORKSPACE_DIR ends with LEGACY_PROJECT_MOUNT, before anything is configured or started', async () => {
    const legacy = path.join(workspaceDir, 'project', '.claude4spec');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'project' }));
    const port = await freePort();
    startContainer({ PORT: String(port) });
    expect(await exited).toBe(1);
    expect(stderr).toContain('LEGACY_PROJECT_MOUNT');
    expect(readRecords()).toHaveLength(0);
    expect(fs.existsSync(globalConfig)).toBe(false);
  });
});

describe('container entrypoint — extra container arguments (M01, 2.1.78)', () => {
  it('[ac:ac-dodatkowe-argumenty-przekazane-konten] extra arguments passed to the container do not change the flags the server starts with', async () => {
    const baselinePort = await freePort();
    const baseline = await startArgv({ PORT: String(baselinePort) });
    await stopContainer();

    const port = await freePort();
    const start = await startRecord({ PORT: String(port) }, [
      '--mode', 'dev', '--port', '1', '--cwd', '/elsewhere', '--workspace', 'other', '--open', 'serve',
    ]);
    // Exactly the flags the environment contract yields — only the port differs, by PORT.
    expect(start.argv).toEqual(baseline.map((a) => (a === String(baselinePort) ? String(port) : a)));
    expect(start.argv).not.toContain('serve');
    expect(start.argv).not.toContain('--cwd');
    expect(flagValue(start.argv, '--mode')).toBe('prod');
    expect(start.cwd).toBe(workspaceDir);
  });
});
