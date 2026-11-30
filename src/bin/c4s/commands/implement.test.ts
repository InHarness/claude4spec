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
import type { ImplementationReport } from '../../../shared/implementations.js';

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
  /** 2.1.109 — the answers of `GET /implementations/:id`, in order; the last one repeats. */
  let details: unknown[];

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    status = 202;
    reply = { data: { id: '2-1-99-to-2-1-100', state: 'running' } };
    details = [];
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? 'GET', url, body });
        if (req.method === 'GET' && /\/implementations\/[^/]+$/.test(url)) {
          res.statusCode = 200;
          const next = details.length > 1 ? details.shift() : details[0];
          return res.end(JSON.stringify({ data: next }));
        }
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

  it('[entity:implement] the flags it accepts are --spec-project, --resume, --answer, --new, --wait, --handoff; any other flag is refused locally with INVALID_ARGS', () => {
    expect([...implementCommand.flags].sort()).toEqual(['answer', 'handoff', 'new', 'resume', 'spec-project', 'wait']);
    expect(() => assertKnownFlags(args('b.md', '--spec-project', 'x', '--new'), implementCommand)).not.toThrow();
    expect(() => assertKnownFlags(args('b.md', '--spec-project', 'x', '--wait', '--handoff', 'h.json'), implementCommand)).not.toThrow();
    expect(() => assertKnownFlags(args('b.md', '--spec-project', 'x', '--follow'), implementCommand)).toThrow(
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

  // ── 2.1.109 (M65 L21 `b8n37nlo`, `dbbkm6tj`, `y5fht61t`): --wait and --handoff ──

  const ID = '2-1-99-to-2-1-100';
  const detailUrl = () => `/api/projects/${projectId}/implementations/${ID}`;
  const report = (outcome: ImplementationReport['outcome'], summary: string, extra: Partial<ImplementationReport> = {}): ImplementationReport => ({
    outcome,
    summary,
    commits: [],
    decisions: [],
    conflicts: [],
    ...extra,
  });
  const handoffPath = () => path.join(projectDir, 'out', 'handoff.json');
  const readHandoff = () => JSON.parse(fs.readFileSync(handoffPath(), 'utf8')) as Record<string, unknown>;
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => e,
    );

  it('[ac:ac-c4s-implement-wait-konczy-sie-dopiero] `--wait` reads GET /api/implementations/:id while it is `running` and ends only on `done`, `waiting` or `interrupted`, printing the final report', async () => {
    const ends: Array<[string, ImplementationReport]> = [
      ['done', report('done', 'done: 2 of 2 units committed', { commits: ['a1', 'b2'] })],
      ['waiting', report('partial', 'waiting (gate) at wave w1: Continue?')],
      ['interrupted', report('partial', 'interrupted — 1 of 2 units committed')],
      // A run that ended on an error: the state is `interrupted`, the report `failed`.
      ['interrupted', report('failed', 'failed: git is missing')],
    ];
    for (const [state, final] of ends) {
      seen = [];
      stdout = '';
      details = [
        { id: ID, state: 'running' },
        { id: ID, state: 'running' },
        { id: ID, state, report: final },
      ];
      await runImplement(args(ID.concat('.md'), '--spec-project', 'app-spec', '--wait'), { pollMs: 5 });
      expect(seen[0]!.method).toBe('POST');
      const reads = seen.slice(1);
      // Two reads that answered `running`, then the one that ended the wait — and nothing after it.
      expect(reads.map((r) => `${r.method} ${r.url}`)).toEqual(Array(3).fill(`GET ${detailUrl()}`));
      expect(printed()).toEqual(final);
    }
    expect(seen.some((r) => /\/threads|\/chat/.test(r.url))).toBe(false);
  });

  it('[ac:ac-c4s-implement-wait-handoff-plik-zapis] `--wait --handoff <file>` writes the report to <file> in the runner\'s handoff format: `{ outcome, summary, decisions, conflicts, commits }`', async () => {
    const final = report('done', 'Implementation is done: 2 of 2 units committed.', {
      commits: ['a1', 'b2'],
      decisions: ['u1: drift — a renamed helper (patch p.md in app-spec)'],
    });
    details = [{ id: ID, state: 'running' }, { id: ID, state: 'done', report: final }];
    await runImplement(args(`${ID}.md`, '--spec-project', 'app-spec', '--wait', '--handoff', handoffPath()), { pollMs: 5 });
    const written = readHandoff();
    expect(Object.keys(written).sort()).toEqual(['commits', 'conflicts', 'decisions', 'outcome', 'summary']);
    expect(written).toEqual(final);
    // The shape the runner's handoff reader takes: a string summary and lists of strings.
    expect(typeof written.summary).toBe('string');
    for (const k of ['decisions', 'conflicts', 'commits']) {
      expect(Array.isArray(written[k]) && (written[k] as unknown[]).every((x) => typeof x === 'string')).toBe(true);
    }
    expect(printed()).toEqual(final);
    expect(fs.readdirSync(path.dirname(handoffPath()))).toEqual(['handoff.json']);
  });

  it('[ac:ac-implementacja-w-waiting-daje-w-pliku] an implementation in `waiting` gives in the --handoff file `outcome: partial` with the question in `summary`', async () => {
    const question = 'Wave w1 is done. Continue with wave w2?';
    details = [
      { id: ID, state: 'running' },
      {
        id: ID,
        state: 'waiting',
        waiting: { reason: 'gate', question, at: { wave: 'w1' } },
        report: report('partial', `Implementation '${ID}' is waiting (gate) at wave 'w1': ${question} — 1 of 2 units committed.`, { commits: ['a1'] }),
      },
    ];
    await runImplement(args(`${ID}.md`, '--spec-project', 'app-spec', '--wait', '--handoff', handoffPath()), { pollMs: 5 });
    const written = readHandoff();
    expect(written.outcome).toBe('partial');
    expect(written.summary).toContain(question);
    expect(written.summary).toContain('gate');
    expect(written.conflicts).toEqual([]);
  });

  it('[ac:ac-odmowa-startu-implementacji-daje-rapo] a refused start with `--wait --handoff` writes `outcome: failed` with the refusal, and ends with the refusal\'s code without waiting', async () => {
    status = 409;
    reply = { error: { code: 'WORKTREE_NOT_CLEAN', message: 'the working tree has uncommitted changes', hint: 'commit or stash them' } };
    const err = await failure(runImplement(args(`${ID}.md`, '--spec-project', 'app-spec', '--wait', '--handoff', handoffPath()), { pollMs: 5 }));
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe('WORKTREE_NOT_CLEAN');
    const written = readHandoff();
    expect(written).toMatchObject({ outcome: 'failed', commits: [], decisions: [], conflicts: [] });
    expect(written.summary).toContain('WORKTREE_NOT_CLEAN');
    expect(written.summary).toContain('the working tree has uncommitted changes');
    expect(seen.map((r) => r.method)).toEqual(['POST']);
    expect(stdout).toBe('');
  });

  it('[entity:implement] a failure while waiting writes a `failed` report naming it, then ends with its code', async () => {
    details = [{ id: ID, state: 'running' }];
    let calls = 0;
    server.removeAllListeners('request');
    server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      req.resume();
      req.on('end', () => {
        seen.push({ method: req.method ?? 'GET', url, body: '' });
        if (req.method === 'POST') {
          res.statusCode = 202;
          return res.end(JSON.stringify({ data: { id: ID, state: 'running' } }));
        }
        calls++;
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { code: 'IMPLEMENTATION_NOT_FOUND', message: `implementation '${ID}' not found` } }));
      });
    });
    const err = await failure(runImplement(args('--resume', ID, '--wait', '--handoff', handoffPath()), { pollMs: 5 }));
    expect((err as CliError).code).toBe('IMPLEMENTATION_NOT_FOUND');
    expect(calls).toBe(1);
    const written = readHandoff();
    expect(written.outcome).toBe('failed');
    expect(written.summary).toContain('IMPLEMENTATION_NOT_FOUND');
  });

  it('[entity:implement] the resume with the person\'s answer waits as well: `{ id, answer }`, then GET of that id', async () => {
    details = [{ id: ID, state: 'done', report: report('done', 'done') }];
    await runImplement(args('--resume', ID, '--answer', 'Kontynuuj', '--wait'), { pollMs: 5 });
    expect(JSON.parse(seen[0]!.body)).toEqual({ id: ID, answer: 'Kontynuuj' });
    expect(seen.slice(1).map((r) => `${r.method} ${r.url}`)).toEqual([`GET ${detailUrl()}`]);
    expect(printed()).toEqual(report('done', 'done'));
  });

  it('[entity:implement] `--wait` does not swallow the brief; `--handoff` without `--wait` is IMPLEMENT_ARGS_CONFLICT before the server is addressed', async () => {
    expect(implementRequest(args('--wait', 'b.md', '--spec-project', 'app-spec'))).toEqual({ brief: { projectId: 'app-spec', path: 'b.md' } });
    for (const argv of [
      ['b.md', '--spec-project', 'app-spec', '--handoff', 'h.json'],
      ['--resume', 'b', '--handoff', 'h.json'],
    ]) {
      const err = await failure(runImplement(args(...argv)));
      expect((err as CliError).code, argv.join(' ')).toBe(IMPLEMENT_ARGS_CONFLICT);
      expect((err as CliError).hint).toContain('--wait');
    }
    expect(seen).toEqual([]);
    expect(fs.existsSync(path.join(process.cwd(), 'h.json'))).toBe(false);
  });
});
