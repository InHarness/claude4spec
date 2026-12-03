/**
 * 2.1.113 — M63 (Plan Execution), CLI (L14 `l5broakv`): cli-command
 * `apply-plan`. An HTTP client of the server's workflow engine and nothing
 * else: its contract is the flags it accepts and refuses, the one request it
 * makes (`POST /api/workflow-runs` with `workflow: plan-execution`), the polling
 * of `--wait` and what it prints — asserted against a real HTTP server.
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
import { APPLY_PLAN_ARGS_CONFLICT, applyPlanCommand, applyPlanRequest, runApplyPlan } from './apply-plan.js';

const CONFIG = {
  name: 'spec-project',
  roots: [],
  entitiesDir: 'entities',
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

describe('[entity:apply-plan] c4s apply-plan', () => {
  let registryDir: string;
  let projectDir: string;
  let projectId: string;
  let prevHome: string | undefined;
  let stdout: string;
  let server: http.Server;
  let seen: Array<{ method: string; url: string; body: string }>;
  let status: number;
  let reply: unknown;
  /** The answers of `GET /workflow-runs/:id`, in order; the last one repeats. */
  let details: unknown[];

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-apply-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-apply-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    status = 202;
    reply = { data: { id: 'silnik-workflow', state: 'running' } };
    details = [];
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? 'GET', url, body });
        if (req.method === 'GET' && /\/workflow-runs\/[^/]+$/.test(url)) {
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

  const args = (...argv: string[]) => parseArgs(['apply-plan', ...argv, '--project', projectId, '--workspace', 'default']);
  const printed = () => JSON.parse(stdout) as Record<string, unknown>;
  const runsUrl = () => `/api/projects/${projectId}/workflow-runs`;

  it('[entity:apply-plan] a plan is ONE POST /api/workflow-runs with `{ workflow: plan-execution, input: { kind: plan, projectId, path } }`; it prints `{ id, state }`', async () => {
    await runApplyPlan(args('silnik-workflow.md'));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe(runsUrl());
    expect(JSON.parse(seen[0]!.body)).toEqual({
      workflow: 'plan-execution',
      input: { kind: 'plan', projectId, path: 'silnik-workflow.md' },
    });
    expect(printed()).toEqual({ id: 'silnik-workflow', state: 'running' });
  });

  it('[entity:apply-plan] --new adds `new: true`; --resume sends `{ id }`, with --answer `{ id, answer }`', async () => {
    await runApplyPlan(args('--new', 'silnik-workflow.md'));
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ workflow: 'plan-execution', new: true });

    stdout = '';
    await runApplyPlan(args('--resume', 'silnik-workflow'));
    expect(JSON.parse(seen[1]!.body)).toEqual({ id: 'silnik-workflow' });

    stdout = '';
    await runApplyPlan(args('--resume', 'silnik-workflow', '--answer', 'Podziel resztę od nowa'));
    expect(JSON.parse(seen[2]!.body)).toEqual({ id: 'silnik-workflow', answer: 'Podziel resztę od nowa' });
    expect(seen.every((r) => r.method === 'POST' && r.url === runsUrl())).toBe(true);
  });

  it('[entity:apply-plan] APPLY_PLAN_ARGS_CONFLICT before the server is addressed', async () => {
    const cases: string[][] = [
      ['p.md', '--resume', 'p'],
      ['p.md', '--answer', 'yes'],
      ['--answer', 'yes'],
      [],
      ['p.md', '--handoff', 'h.json'],
      ['--resume', 'p', '--new'],
    ];
    for (const argv of cases) {
      const err = await runApplyPlan(args(...argv)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, argv.join(' ')).toBeInstanceOf(CliError);
      expect((err as CliError).code, argv.join(' ')).toBe(APPLY_PLAN_ARGS_CONFLICT);
    }
    expect(seen).toEqual([]);
    expect(codeToExit(APPLY_PLAN_ARGS_CONFLICT)).toBe(1);
    expect(applyPlanCommand.errorCodes).toContain(APPLY_PLAN_ARGS_CONFLICT);
  });

  it('[entity:apply-plan] the flags are --resume, --answer, --new, --wait, --handoff; the mode is server-delegating with no catalog operation', () => {
    expect([...applyPlanCommand.flags].sort()).toEqual(['answer', 'handoff', 'new', 'resume', 'wait']);
    expect(() => assertKnownFlags(args('p.md', '--wait', '--handoff', 'h.json'), applyPlanCommand)).not.toThrow();
    expect(() => assertKnownFlags(args('p.md', '--follow'), applyPlanCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
    expect(() => applyPlanRequest(args('a.md', 'b.md'))).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
    expect(applyPlanCommand.executionMode).toBe('server-delegating');
    expect(applyPlanCommand.operation).toBeUndefined();
    expect(validateCommandContributions([applyPlanCommand], () => false)).toEqual([]);
  });

  it('[entity:apply-plan] a refusal of the server is passed through under its own code (409 PLAN_ALREADY_APPLIED, 404 PLAN_NOT_FOUND)', async () => {
    for (const [code, httpStatus] of [
      ['PLAN_ALREADY_APPLIED', 409],
      ['PLAN_NOT_FOUND', 404],
    ] as const) {
      status = httpStatus;
      reply = { error: { code, message: `refused: ${code}` } };
      const err = await runApplyPlan(args('p.md')).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe(code);
      expect(applyPlanCommand.errorCodes).toContain(code);
    }
    expect(stdout).toBe('');
  });

  it('[ac:ac-c4s-apply-plan-plan-wait-konczy-sie-o] `c4s apply-plan <plan> --wait` polls until the run is not running and prints its report — `outcome: done` after a clean review', async () => {
    const report = { outcome: 'done', summary: 'Plan applied.', commits: ['abc'], decisions: ['d1'], conflicts: [] };
    details = [{ state: 'running' }, { state: 'done', report }];
    const handoff = path.join(projectDir, 'out', 'handoff.json');
    await runApplyPlan(args('silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1 });
    expect(printed()).toEqual(report);
    expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toEqual(report);
    const gets = seen.filter((r) => r.method === 'GET');
    expect(gets.length).toBeGreaterThanOrEqual(2);
    expect(gets.every((r) => r.url === `${runsUrl()}/silnik-workflow`)).toBe(true);
  });

  it('[entity:apply-plan] a refused start with --wait --handoff writes a `failed` report and ends with the refusal', async () => {
    status = 409;
    reply = { error: { code: 'PLAN_ALREADY_APPLIED', message: 'already applied' } };
    const handoff = path.join(projectDir, 'handoff.json');
    const err = await runApplyPlan(args('p.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as CliError).code).toBe('PLAN_ALREADY_APPLIED');
    const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
    expect(written.outcome).toBe('failed');
    expect(String(written.summary)).toContain('PLAN_ALREADY_APPLIED');
  });
});
