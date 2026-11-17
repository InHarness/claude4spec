import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { AgentError, healthCheck, isConfigShape } from './http.js';
import { WorkspaceRegistry } from '../../server/workspace/registry.js';
import { projectDispatchMiddleware } from '../../server/workspace/middleware.js';

/**
 * 2.1.90 (M11 `euyb84yv`) — the identity health-check of every
 * `server-delegating` command. The fingerprint is the triple the config read
 * guarantees in every project type: `name` (string), `$schemaVersion` (number),
 * `configHash` (string). Capability-gated keys (`roots`, `writingStyle`) are
 * not part of it; extra keys do not break it.
 */

/** A real HTTP server answering `GET /api/projects/p/config` with `send`. */
async function serve(send: (res: http.ServerResponse) => void): Promise<{ baseUrl: string; apiBase: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    if ((req.url ?? '').endsWith('/config')) return send(res);
    res.statusCode = 500;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    apiBase: `${baseUrl}/api/projects/p`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function json(body: unknown, status = 200): (res: http.ServerResponse) => void {
  return (res) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };
}

async function outcome(send: (res: http.ServerResponse) => void): Promise<string> {
  const srv = await serve(send);
  try {
    await healthCheck(srv.baseUrl, srv.apiBase);
    return 'OK';
  } catch (err) {
    expect(err).toBeInstanceOf(AgentError);
    return (err as AgentError).code;
  } finally {
    await srv.close();
  }
}

const TRIPLE = { name: 'peer', $schemaVersion: 4, configHash: 'sha256:abc' };

describe('healthCheck — the identity fingerprint (2.1.90)', () => {
  it('[ac:ac-przed-tura-runagent-wykonuje-health-ch] ends with SERVER_NOT_RECOGNIZED when the response is not a JSON object with name (string), $schemaVersion (number) and configHash (string)', async () => {
    // Not JSON at all.
    expect(
      await outcome((res) => {
        res.setHeader('content-type', 'text/html');
        res.end('<html>nginx</html>');
      }),
    ).toBe('SERVER_NOT_RECOGNIZED');
    // JSON, but not an object.
    expect(await outcome(json([TRIPLE]))).toBe('SERVER_NOT_RECOGNIZED');
    expect(await outcome(json('peer'))).toBe('SERVER_NOT_RECOGNIZED');
    expect(await outcome(json(null))).toBe('SERVER_NOT_RECOGNIZED');
    // Each of the three keys missing.
    for (const key of ['name', '$schemaVersion', 'configHash'] as const) {
      const body: Record<string, unknown> = { ...TRIPLE };
      delete body[key];
      expect(await outcome(json(body)), `missing ${key}`).toBe('SERVER_NOT_RECOGNIZED');
    }
    // Each of the three keys of another type.
    expect(await outcome(json({ ...TRIPLE, name: 7 }))).toBe('SERVER_NOT_RECOGNIZED');
    expect(await outcome(json({ ...TRIPLE, $schemaVersion: '4' }))).toBe('SERVER_NOT_RECOGNIZED');
    expect(await outcome(json({ ...TRIPLE, configHash: null }))).toBe('SERVER_NOT_RECOGNIZED');
    // The old spec-only fingerprint without the triple is a foreign process now.
    expect(await outcome(json({ name: 'peer', roots: [], writingStyle: null, onboarding: {} }))).toBe(
      'SERVER_NOT_RECOGNIZED',
    );

    // The triple alone passes — no `roots`, no `writingStyle` (a codebase project) —
    expect(await outcome(json(TRIPLE))).toBe('OK');
    // — and extra keys or their values do not break it.
    expect(
      await outcome(json({ ...TRIPLE, roots: [], writingStyle: null, onboarding: { completed: true }, extra: 1 })),
    ).toBe('OK');
    expect(await outcome(json({ name: '', $schemaVersion: 0, configHash: '' }))).toBe('OK');
    expect(isConfigShape(TRIPLE)).toBe(true);
    expect(isConfigShape({ ...TRIPLE, $schemaVersion: undefined })).toBe(false);
  });
});

describe('healthCheck — 404 from the projects layer (2.1.90)', () => {
  let home: string;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-health-404-'));
    const registry = new WorkspaceRegistry(home);
    const ws = registry.selectOrCreate({ name: 'ws-a', port: 0 });
    registry.registerProject(ws, path.join(home, 'projects', 'known'));
    // The real M31 prefix middleware: an id the workspace does not hold is
    // refused with 404 before any handler, so the cache is never reached.
    const app = express().use('/api/projects/:id', projectDispatchMiddleware(registry, ws, {} as never));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('[ac:ac-health-check-komendy-server-delegatin] a health-check that gets 404 from the server\'s projects layer ends with PROJECT_NOT_IN_WORKSPACE', async () => {
    const apiBase = `${baseUrl}/api/projects/${encodeURIComponent('elsewhere')}`;
    const direct = await fetch(`${apiBase}/config`);
    expect(direct.status).toBe(404);

    const err = await healthCheck(baseUrl, apiBase).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('PROJECT_NOT_IN_WORKSPACE');
    // Not mistaken for a foreign process nor for a missing server.
    expect((err as AgentError).code).not.toBe('SERVER_NOT_RECOGNIZED');
  });
});
