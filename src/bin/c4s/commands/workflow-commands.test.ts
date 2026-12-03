/**
 * 2.1.114 — M66 (Workflow Runs), CLI (L14 `n0f2z4dn`): cli-commands
 * `run-workflow` and `stop-workflow`, the `cli` channel of the catalog
 * operations `run_workflow` and `stop_workflow`. Both are HTTP clients of the
 * server's workflow engine and nothing else: their contract is the flags they
 * accept and refuse, the requests they make (`POST /api/workflow-runs`, `GET
 * /api/workflow-runs/:id`, `POST /api/workflow-runs/:id/stop`), the polling of
 * `--wait` and what they print — asserted against a real HTTP server.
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
import { validateCommandContributions } from '../registry.js';
import { RUN_WORKFLOW_ARGS_CONFLICT, runRunWorkflow, runWorkflowCommand, runWorkflowRequest } from './run-workflow.js';
import { runStopWorkflow, stopWorkflowCommand } from './stop-workflow.js';

const CONFIG = {
  name: 'spec-project',
  roots: [],
  entitiesDir: 'entities',
  writingStyle: null,
  onboarding: {},
  $schemaVersion: 4,
  configHash: 'sha256:test',
};

describe('c4s run-workflow / stop-workflow', () => {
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
  /** The answer of `POST /workflow-runs/:id/stop`. */
  let stopReply: { status: number; body: unknown };

  beforeEach(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wf-registry-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wf-project-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = registryDir;

    seen = [];
    status = 202;
    reply = { data: { id: 'silnik-workflow', threadId: 'wf-thread-1', state: 'running' } };
    details = [{ state: 'running', threadId: 'wf-thread-1' }];
    stopReply = { status: 200, body: { data: { id: 'silnik-workflow', state: 'running' } } };
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (url.endsWith('/config')) return res.end(JSON.stringify(CONFIG));
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? 'GET', url, body });
        if (req.method === 'POST' && /\/workflow-runs\/[^/]+\/stop$/.test(url)) {
          res.statusCode = stopReply.status;
          return res.end(JSON.stringify(stopReply.body));
        }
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

  const runArgs = (...argv: string[]) => parseArgs(['run-workflow', ...argv, '--project', projectId, '--workspace', 'default']);
  const stopArgs = (...argv: string[]) => parseArgs(['stop-workflow', ...argv, '--project', projectId, '--workspace', 'default']);
  const printed = () => JSON.parse(stdout) as Record<string, unknown>;
  const runsUrl = () => `/api/projects/${projectId}/workflow-runs`;

  describe('[entity:run-workflow] c4s run-workflow', () => {
    it('[entity:run-workflow] a name and an artifact are ONE POST /api/workflow-runs with `{ workflow, input: { projectId, path } }` (the kind is the declaration\'s), then a read of the run; it prints `{ id, state, threadId }`', async () => {
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md'));
      const posts = seen.filter((r) => r.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(posts[0]!.url).toBe(runsUrl());
      expect(JSON.parse(posts[0]!.body)).toEqual({
        workflow: 'plan-execution',
        input: { projectId, path: 'silnik-workflow.md' },
      });
      const gets = seen.filter((r) => r.method === 'GET');
      expect(gets.map((r) => r.url)).toEqual([`${runsUrl()}/silnik-workflow`]);
      expect(printed()).toEqual({ id: 'silnik-workflow', state: 'running', threadId: 'wf-thread-1' });
    });

    it('[entity:run-workflow] --input-project names the artifact\'s project; --new adds `new: true`', async () => {
      await runRunWorkflow(runArgs('brief-implementation', '2-1-99-to-2-1-100.md', '--input-project', 'app-spec', '--new'));
      expect(JSON.parse(seen[0]!.body)).toEqual({
        workflow: 'brief-implementation',
        input: { projectId: 'app-spec', path: '2-1-99-to-2-1-100.md' },
        new: true,
      });

    });

    it('[entity:run-workflow] --resume sends `{ id }`, with --answer `{ id, answer }`', async () => {
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ id: 'silnik-workflow' });

      seen = [];
      stdout = '';
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--answer', 'Podziel resztę od nowa'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ id: 'silnik-workflow', answer: 'Podziel resztę od nowa' });
      expect(seen[0]!.method).toBe('POST');
      expect(seen[0]!.url).toBe(runsUrl());
    });

    it('[entity:run-workflow] RUN_WORKFLOW_ARGS_CONFLICT before the server is addressed', async () => {
      const cases: string[][] = [
        [],
        ['flow', '--resume', 'r'],
        ['some-flow'],
        ['some-flow', '--new', '--wait'],
        ['--resume', 'r', 'flow', 'p.md'],
        ['--resume', 'r', '--input-project', 'x'],
        ['--resume', 'r', '--new'],
        ['flow', 'p.md', '--answer', 'yes'],
        ['--answer', 'yes'],
        ['flow', 'p.md', '--handoff', 'h.json'],
      ];
      for (const argv of cases) {
        const err = await runRunWorkflow(runArgs(...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err, argv.join(' ')).toBeInstanceOf(CliError);
        expect((err as CliError).code, argv.join(' ')).toBe(RUN_WORKFLOW_ARGS_CONFLICT);
      }
      expect(seen).toEqual([]);
      expect(codeToExit(RUN_WORKFLOW_ARGS_CONFLICT)).toBe(1);
      expect(runWorkflowCommand.errorCodes).toContain(RUN_WORKFLOW_ARGS_CONFLICT);
    });

    it('[entity:run-workflow] the flags are --input-project, --new, --resume, --answer, --wait, --handoff; it renders the catalog operation run_workflow (cli direct)', () => {
      expect([...runWorkflowCommand.flags].sort()).toEqual(['answer', 'handoff', 'input-project', 'new', 'resume', 'wait']);
      expect(() => assertKnownFlags(runArgs('f', 'p.md', '--wait', '--handoff', 'h.json'), runWorkflowCommand)).not.toThrow();
      expect(() => assertKnownFlags(runArgs('f', '--follow'), runWorkflowCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      expect(() => runWorkflowRequest(runArgs('f', 'a.md', 'b.md'))).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      registerCoreOperations();
      expect(runWorkflowCommand.executionMode).toBe('server-delegating');
      expect(runWorkflowCommand.operation).toBe('run_workflow');
      expect(CATALOG.require('run_workflow').channels.cli.kind).toBe('direct');
      expect(validateCommandContributions([runWorkflowCommand], (n) => CATALOG.has(n))).toEqual([]);
      for (const code of CATALOG.require('run_workflow').errorCodes) expect(runWorkflowCommand.errorCodes, code).toContain(code);
    });

    it('[entity:run-workflow] a refusal of the server is passed through under its own code (422 WORKFLOW_NOT_FOUND, 409 WORKFLOW_RUNNING)', async () => {
      for (const [code, httpStatus] of [
        ['WORKFLOW_NOT_FOUND', 422],
        ['WORKFLOW_RUNNING', 409],
      ] as const) {
        status = httpStatus;
        reply = { error: { code, message: `refused: ${code}` } };
        const err = await runRunWorkflow(runArgs('flow', 'p.md')).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).code).toBe(code);
      }
      expect(stdout).toBe('');
    });

    it('[ac:ac-c4s-run-workflow-wait-konczy-sie-dopi] [ac:ac-c4s-run-workflow-wait-handoff-plik-za] `c4s run-workflow --wait` ends only with the final report, once the run is in a state other than `running`; `--handoff <file>` writes it there in the runner\'s handoff format', async () => {
      const report = { outcome: 'done', summary: 'Run done.', commits: ['abc'], decisions: ['d1'], conflicts: [] };
      details = [{ state: 'running' }, { state: 'running' }, { state: 'running' }, { state: 'done', report }];
      const handoff = path.join(projectDir, 'out', 'handoff.json');
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1 });
      // It read the run until the state left `running`, and not one read longer.
      const gets = seen.filter((r) => r.method === 'GET');
      expect(gets).toHaveLength(4);
      expect(gets.every((r) => r.url === `${runsUrl()}/silnik-workflow`)).toBe(true);
      expect(printed()).toEqual(report);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toEqual(report);
    });

    it('[ac:ac-c4s-run-workflow-wait-konczy-sie-dopi] a run that stops in `waiting` ends the wait with the report the server gives for it', async () => {
      const report = { outcome: 'partial', summary: 'Waiting for an answer.', commits: [], decisions: [], conflicts: ['q?'] };
      details = [{ state: 'running' }, { state: 'waiting', report }];
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--wait'), { pollMs: 1 });
      expect(printed()).toEqual(report);
    });

    it('[entity:run-workflow] [ac:ac-odmowa-startu-przebiegu-daje-raport-z] a refused start with --wait --handoff writes a `failed` report and ends with the refusal', async () => {
      status = 409;
      reply = { error: { code: 'WORKFLOW_RUNNING', message: 'already running' } };
      const handoff = path.join(projectDir, 'handoff.json');
      const err = await runRunWorkflow(runArgs('flow', 'p.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe('WORKFLOW_RUNNING');
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written.outcome).toBe('failed');
      expect(String(written.summary)).toContain('WORKFLOW_RUNNING');
    });

    it('[entity:run-workflow] `run-workflow plan-execution`: the workflow\'s own refusals (404 PLAN_NOT_FOUND, 409 PLAN_ALREADY_APPLIED) pass through under their own code; with --wait --handoff they write a `failed` report', async () => {
      for (const [code, httpStatus] of [
        ['PLAN_NOT_FOUND', 404],
        ['PLAN_ALREADY_APPLIED', 409],
      ] as const) {
        expect(runWorkflowCommand.errorCodes, code).toContain(code);
        status = httpStatus;
        reply = { error: { code, message: `refused: ${code}` } };
        seen = [];
        stdout = '';

        const err = await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md')).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err, code).toBeInstanceOf(CliError);
        expect((err as CliError).code, code).toBe(code);
        expect(stdout, code).toBe('');

        const handoff = path.join(projectDir, `handoff-${code}.json`);
        const waited = await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
          () => null,
          (e: unknown) => e,
        );
        expect((waited as CliError).code, code).toBe(code);
        const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
        expect(written.outcome, code).toBe('failed');
        expect(String(written.summary), code).toContain(code);
        // A refused start is never waited for.
        expect(seen.filter((r) => r.method === 'GET'), code).toEqual([]);
      }
    });
  });

  describe('[entity:stop-workflow] c4s stop-workflow', () => {
    it('[entity:stop-workflow] ONE POST /api/workflow-runs/:id/stop; it prints `{ id, state }` as the server derived it', async () => {
      await runStopWorkflow(stopArgs('silnik-workflow'));
      expect(seen).toHaveLength(1);
      expect(seen[0]!.method).toBe('POST');
      expect(seen[0]!.url).toBe(`${runsUrl()}/silnik-workflow/stop`);
      expect(printed()).toEqual({ id: 'silnik-workflow', state: 'running' });
    });

    it('[ac:ac-c4s-stop-workflow-wywolane-na-przebie] `c4s stop-workflow` on a run in state `waiting` returns `state: waiting`', async () => {
      stopReply = { status: 200, body: { data: { id: 'r-wait', state: 'waiting' } } };
      await runStopWorkflow(stopArgs('r-wait'));
      expect(seen[0]!.url).toBe(`${runsUrl()}/r-wait/stop`);
      expect(printed()).toEqual({ id: 'r-wait', state: 'waiting' });
    });

    it('[entity:stop-workflow] an unknown run is WORKFLOW_RUN_NOT_FOUND, passed through; no id or two ids are INVALID_ARGS before the server', async () => {
      stopReply = { status: 404, body: { error: { code: 'WORKFLOW_RUN_NOT_FOUND', message: 'Workflow run nope not found.' } } };
      const err = await runStopWorkflow(stopArgs('nope')).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe('WORKFLOW_RUN_NOT_FOUND');
      expect(stdout).toBe('');

      seen = [];
      for (const argv of [[], ['a', 'b']]) {
        const bad = await runStopWorkflow(stopArgs(...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect((bad as CliError).code, argv.join(' ')).toBe('INVALID_ARGS');
      }
      expect(seen).toEqual([]);
    });

    it('[entity:stop-workflow] takes no flag of its own; it renders the catalog operation stop_workflow (cli direct)', () => {
      expect(stopWorkflowCommand.flags).toEqual([]);
      expect(() => assertKnownFlags(stopArgs('r', '--wait'), stopWorkflowCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      registerCoreOperations();
      expect(stopWorkflowCommand.executionMode).toBe('server-delegating');
      expect(stopWorkflowCommand.operation).toBe('stop_workflow');
      expect(CATALOG.require('stop_workflow').channels.cli.kind).toBe('direct');
      expect(validateCommandContributions([stopWorkflowCommand], (n) => CATALOG.has(n))).toEqual([]);
      expect(stopWorkflowCommand.errorCodes).toContain('WORKFLOW_RUN_NOT_FOUND');
    });
  });
});
