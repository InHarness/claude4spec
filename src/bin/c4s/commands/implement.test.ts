/**
 * 2.1.103 — M65 (Brief Implementation), CLI (L14 `w10lobd7`): cli-command
 * `implement`. An HTTP client of the code project's server and nothing else:
 * its contract is the flags it accepts and refuses, the one request it makes,
 * and what it prints — asserted against a real HTTP server, so the URL and the
 * body are asserted too. It runs no turn and waits for none (M11 `m11dcore`).
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertKnownFlags, parseArgs } from '../args.js';
import { CliError, codeToExit } from '../errors.js';
import { WorkspaceRegistry } from '../../../server/workspace/registry.js';
import { __resetDelegateTargets } from '../delegate.js';
import { validateCommandContributions } from '../registry.js';
import { IMPLEMENT_ARGS_CONFLICT, implementCommand, implementRequest, runImplement } from './implement.js';

const CONFIG = {
  name: 'code-project',
  roots: [],
  entitiesDir: 'entities',
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

describe('[entity:implement] c4s implement', () => {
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
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    status = 202;
    reply = { data: { id: '2-1-99-to-2-1-100', state: 'running' } };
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

  const args = (...argv: string[]) => parseArgs(['implement', ...argv, '--project', projectId, '--workspace', 'default']);
  const printed = () => JSON.parse(stdout) as Record<string, unknown>;

  it('[entity:implement] a brief with --spec-project is ONE POST /api/implementations with `{ brief: { projectId, path } }`, and it prints `{ id, state }`', async () => {
    await runImplement(args('2-1-99-to-2-1-100.md', '--spec-project', 'app-spec'));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe(`/api/projects/${projectId}/implementations`);
    expect(JSON.parse(seen[0]!.body)).toEqual({ brief: { projectId: 'app-spec', path: '2-1-99-to-2-1-100.md' } });
    expect(printed()).toEqual({ id: '2-1-99-to-2-1-100', state: 'running' });
  });

  it('[entity:implement] --new adds `new: true` (and does not swallow the brief); --resume sends `{ id }`, with --answer `{ id, answer }`', async () => {
    await runImplement(args('--new', '2-1-99-to-2-1-100.md', '--spec-project', 'app-spec'));
    expect(JSON.parse(seen[0]!.body)).toEqual({ brief: { projectId: 'app-spec', path: '2-1-99-to-2-1-100.md' }, new: true });

    stdout = '';
    await runImplement(args('--resume', '2-1-99-to-2-1-100'));
    expect(JSON.parse(seen[1]!.body)).toEqual({ id: '2-1-99-to-2-1-100' });

    stdout = '';
    reply = { data: { id: '2-1-99-to-2-1-100', state: 'running' } };
    await runImplement(args('--resume', '2-1-99-to-2-1-100', '--answer', 'Kontynuuj bez zmiany zakresu'));
    expect(JSON.parse(seen[2]!.body)).toEqual({ id: '2-1-99-to-2-1-100', answer: 'Kontynuuj bez zmiany zakresu' });
    expect(printed()).toEqual({ id: '2-1-99-to-2-1-100', state: 'running' });
    expect(seen.every((r) => r.method === 'POST' && r.url.endsWith('/implementations'))).toBe(true);
  });

  it('[entity:implement] IMPLEMENT_ARGS_CONFLICT before the server is addressed: a brief with --resume, --answer without --resume, neither, a brief without --spec-project', async () => {
    const cases: string[][] = [
      ['b.md', '--spec-project', 'app-spec', '--resume', 'b'],
      ['b.md', '--spec-project', 'app-spec', '--answer', 'yes'],
      ['--answer', 'yes'],
      [],
      ['b.md'],
      ['--resume', 'b', '--new'],
      ['--resume', 'b', '--spec-project', 'app-spec'],
    ];
    for (const argv of cases) {
      const err = await runImplement(args(...argv)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, argv.join(' ')).toBeInstanceOf(CliError);
      expect((err as CliError).code, argv.join(' ')).toBe(IMPLEMENT_ARGS_CONFLICT);
      expect((err as CliError).hint).toContain('--resume');
    }
    expect(seen).toEqual([]);
    // Not an exit of its own: the generic 1.
    expect(codeToExit(IMPLEMENT_ARGS_CONFLICT)).toBe(1);
    expect(implementCommand.errorCodes).toContain(IMPLEMENT_ARGS_CONFLICT);
  });

  it('[entity:implement] the flags it accepts are --spec-project, --resume, --answer, --new; any other flag is refused locally with INVALID_ARGS', () => {
    expect([...implementCommand.flags].sort()).toEqual(['answer', 'new', 'resume', 'spec-project']);
    expect(() => assertKnownFlags(args('b.md', '--spec-project', 'x', '--new'), implementCommand)).not.toThrow();
    expect(() => assertKnownFlags(args('b.md', '--spec-project', 'x', '--wait'), implementCommand)).toThrow(
      expect.objectContaining({ code: 'INVALID_ARGS' }),
    );
    expect(() => implementRequest(args('a.md', 'b.md', '--spec-project', 'x'))).toThrow(
      expect.objectContaining({ code: 'INVALID_ARGS' }),
    );
    // Mode `server-delegating` with no catalog operation: a declared exception.
    expect(implementCommand.executionMode).toBe('server-delegating');
    expect(implementCommand.operation).toBeUndefined();
    expect(validateCommandContributions([implementCommand], () => false)).toEqual([]);
  });

  it('[entity:implement] a refusal of the server is passed through under its own code (409 IMPLEMENTATION_RUNNING, 422 SPEC_PROJECT_NOT_CONFIRMED), exit 1', async () => {
    for (const [code, httpStatus] of [
      ['IMPLEMENTATION_RUNNING', 409],
      ['SPEC_PROJECT_NOT_CONFIRMED', 422],
    ] as const) {
      status = httpStatus;
      reply = { error: { code, message: `refused: ${code}` } };
      const err = await runImplement(args('b.md', '--spec-project', 'app-spec')).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe(code);
      expect(codeToExit(code)).toBe(1);
      expect(implementCommand.errorCodes).toContain(code);
    }
    expect(stdout).toBe('');
  });

  it('[entity:implement] runs no turn: it never founds a thread or calls a turn route, and ends on the 202 without waiting for the loop', async () => {
    const started = Date.now();
    await runImplement(args('b.md', '--spec-project', 'app-spec'));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(seen.map((r) => r.url)).toEqual([`/api/projects/${projectId}/implementations`]);
    expect(seen.some((r) => /\/threads|\/chat/.test(r.url))).toBe(false);
    expect(printed().state).toBe('running');
  });
});
