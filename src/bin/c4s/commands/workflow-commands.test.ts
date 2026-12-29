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
import {
  RUN_WORKFLOW_ARGS_CONFLICT,
  runRunWorkflow,
  runWorkflowCommand,
  runWorkflowRequest,
  writeRunWorkflowFailure,
} from './run-workflow.js';
import { runStopWorkflow, stopWorkflowCommand } from './stop-workflow.js';
import { runOverviewCommand, runRunOverview, toCliOverviewHint } from './run-overview.js';
import { runDiffCommand, runRunDiff } from './run-diff.js';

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
  /** Called on every `GET /workflow-runs/:id`, before it is answered. */
  let onDetailRead: (() => void) | null;
  /** The HTTP status of `GET /workflow-runs/:id` (an error body goes in `details`). */
  let detailStatus: number;
  /** The state of the last answer of `GET /workflow-runs/:id`. */
  let lastState: unknown;
  /** How many `GET /workflow-runs/:id?view=operation` were answered. */
  let viewReads: number;
  /** Called on every `GET /workflow-runs/:id?view=operation`, before it is answered. */
  let onViewRead: (() => void) | null;
  /** `GET /workflow-runs/:id?view=operation` answers 500. */
  let viewFails: boolean;
  /**
   * `GET /workflow-runs/:id?…` is answered as the mirror's projection (the
   * `--progress-file` tests), not from `details` (the run-overview tests).
   */
  let mirrorViews: boolean;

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
    onDetailRead = null;
    detailStatus = 200;
    lastState = undefined;
    viewReads = 0;
    onViewRead = null;
    viewFails = false;
    mirrorViews = false;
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
        if (mirrorViews && req.method === 'GET' && /\/workflow-runs\/[^/?]+\?/.test(url)) {
          // The overview projection: it mirrors the state of the last read of the run.
          onViewRead?.();
          viewReads += 1;
          if (viewFails) {
            res.statusCode = 500;
            return res.end(JSON.stringify({ error: { code: 'INTERNAL', message: 'the projection read fails' } }));
          }
          return res.end(JSON.stringify({ data: { view: 'operation', state: lastState, read: viewReads } }));
        }
        if (req.method === 'GET' && /\/workflow-runs\/[^/]+$/.test(url)) {
          onDetailRead?.();
          res.statusCode = detailStatus;
          const next = details.length > 1 ? details.shift() : details[0];
          lastState = (next as { state?: unknown } | undefined)?.state;
          return res.end(JSON.stringify(detailStatus === 200 ? { data: next } : next));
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
    it('[entity:run-workflow] a Workflow project id and an artifact are ONE POST /api/workflow-runs with `{ workflowProject, input: { projectId, path } }` (the kind is the description\'s), then a read of the run; it prints `{ id, state, threadId }`', async () => {
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md'));
      const posts = seen.filter((r) => r.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(posts[0]!.url).toBe(runsUrl());
      expect(JSON.parse(posts[0]!.body)).toEqual({
        workflowProject: 'plan-execution',
        input: { projectId, path: 'silnik-workflow.md' },
      });
      const gets = seen.filter((r) => r.method === 'GET');
      expect(gets.map((r) => r.url)).toEqual([`${runsUrl()}/silnik-workflow`]);
      expect(printed()).toEqual({ id: 'silnik-workflow', state: 'running', threadId: 'wf-thread-1' });
    });

    it('[entity:run-workflow] --input-project names the artifact\'s project; --new adds `new: true`', async () => {
      await runRunWorkflow(runArgs('brief-implementation', '2-1-99-to-2-1-100.md', '--input-project', 'app-spec', '--new'));
      expect(JSON.parse(seen[0]!.body)).toEqual({
        workflowProject: 'brief-implementation',
        input: { projectId: 'app-spec', path: '2-1-99-to-2-1-100.md' },
        new: true,
      });

    });

    it('[ac:ac-c4s-run-workflow-workflow-artefakt-se] --set key=value (repeatable) sends `settings` with the values as strings, for the server to read by the description', async () => {
      await runRunWorkflow(runArgs('plan-execution', 'p.md', '--set', 'review=false', '--set', 'maxRounds=3', '--set', 'note=a=b'));
      expect(JSON.parse(seen[0]!.body)).toEqual({
        workflowProject: 'plan-execution',
        input: { projectId, path: 'p.md' },
        settings: { review: 'false', maxRounds: '3', note: 'a=b' },
      });
    });

    it('[ac:ac-c4s-run-workflow-workflow-artefakt-dr] --draft sends `draft: true` (and does not swallow the id); --release-sha sends `releaseSha`', async () => {
      await runRunWorkflow(runArgs('--draft', 'my-workflow', 'test-plan.md'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ workflowProject: 'my-workflow', input: { projectId, path: 'test-plan.md' }, draft: true });

      seen = [];
      stdout = '';
      await runRunWorkflow(runArgs('my-workflow', 'test-plan.md', '--release-sha', 'abc1234'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ workflowProject: 'my-workflow', input: { projectId, path: 'test-plan.md' }, releaseSha: 'abc1234' });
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

    it('[ac:ac-answered-by-bez-answer-konczy-sie-run] --answered-by without --answer (or with a value other than user | agent) ends with RUN_WORKFLOW_ARGS_CONFLICT before the server is addressed; with --answer it is sent as `answeredBy`', async () => {
      for (const argv of [
        ['--resume', 'r', '--answered-by', 'agent'],
        ['--resume', 'r', '--answer', 'yes', '--answered-by', 'robot'],
      ]) {
        const err = await runRunWorkflow(runArgs(...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err, argv.join(' ')).toBeInstanceOf(CliError);
        expect((err as CliError).code, argv.join(' ')).toBe(RUN_WORKFLOW_ARGS_CONFLICT);
      }
      expect(seen).toEqual([]);
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--answer', 'tak', '--answered-by', 'agent'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ id: 'silnik-workflow', answer: 'tak', answeredBy: 'agent' });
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
        ['--resume', 'r', '--set', 'a=1'],
        ['--resume', 'r', '--draft'],
        ['--resume', 'r', '--release-sha', 'abc'],
        ['flow', 'p.md', '--draft', '--release-sha', 'abc'],
        ['flow', 'p.md', '--set', 'novalue'],
        ['flow', 'p.md', '--set', '=1'],
        ['flow', 'p.md', '--set', 'a=1', '--set', 'a=2'],
        ['flow', 'p.md', '--answer', 'yes'],
        ['--answer', 'yes'],
        ['flow', 'p.md', '--handoff', path.join(projectDir, 'h.json')],
        ['flow', 'p.md', '--progress-file', path.join(projectDir, 'progress.json')],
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

    it('[entity:run-workflow] the flags are --input-project, --set, --draft, --release-sha, --new, --resume, --answer, --answered-by, --queue, --wait, --handoff, --progress-file; it renders the catalog operation run_workflow (cli direct)', () => {
      expect([...runWorkflowCommand.flags].sort()).toEqual([
        'answer',
        'answered-by',
        'draft',
        'handoff',
        'input-project',
        'new',
        'progress-file',
        'queue',
        'release-sha',
        'resume',
        'set',
        'wait',
      ]);
      expect(() => assertKnownFlags(runArgs('f', 'p.md', '--wait', '--handoff', 'h.json'), runWorkflowCommand)).not.toThrow();
      expect(() =>
        assertKnownFlags(runArgs('f', 'p.md', '--wait', '--handoff', 'h.json', '--progress-file', 'progress.json'), runWorkflowCommand),
      ).not.toThrow();
      expect(() => assertKnownFlags(runArgs('f', '--follow'), runWorkflowCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      expect(() => runWorkflowRequest(runArgs('f', 'a.md', 'b.md'))).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      registerCoreOperations();
      expect(runWorkflowCommand.executionMode).toBe('server-delegating');
      expect(runWorkflowCommand.operation).toBe('run_workflow');
      expect(CATALOG.require('run_workflow').channels.cli.kind).toBe('direct');
      expect(validateCommandContributions([runWorkflowCommand], (n) => CATALOG.has(n))).toEqual([]);
      for (const code of CATALOG.require('run_workflow').errorCodes) expect(runWorkflowCommand.errorCodes, code).toContain(code);
    });

    it('[ac:ac-c4s-run-workflow-bez-queue-przy-zajet] [section:yevhwzus] without --queue no `queue` is sent and a busy repository ends with WORKFLOW_RUNNING, nothing printed', async () => {
      status = 409;
      reply = { error: { code: 'WORKFLOW_RUNNING', message: 'Another workflow run holds the loop lock of this repository.' } };
      const err = await runRunWorkflow(runArgs('flow', 'p.md')).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe('WORKFLOW_RUNNING');
      expect(JSON.parse(seen[0]!.body)).toEqual({ workflowProject: 'flow', input: { projectId, path: 'p.md' } });
      expect(stdout).toBe('');
    });

    it('[ac:ac-c4s-run-workflow-queue-przy-zajetym-r] [section:yevhwzus] --queue sends `queue: true` (and does not swallow the id); at a busy repository it prints `state: deferred` with `deferred: { ahead }`, threadId optional, without reading the run', async () => {
      reply = { data: { id: 'p', state: 'deferred', deferred: { ahead: 2 } } };
      await runRunWorkflow(runArgs('--queue', 'flow', 'p.md'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ workflowProject: 'flow', input: { projectId, path: 'p.md' }, queue: true });
      expect(seen.filter((r) => r.method === 'GET')).toEqual([]);
      expect(printed()).toEqual({ id: 'p', state: 'deferred', deferred: { ahead: 2 } });

      seen = [];
      stdout = '';
      reply = { data: { id: 'silnik-workflow', threadId: 'wf-thread-1', state: 'deferred', deferred: { ahead: 0 } } };
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--answer', 'tak', '--queue'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ id: 'silnik-workflow', answer: 'tak', queue: true });
      expect(printed()).toEqual({ id: 'silnik-workflow', state: 'deferred', threadId: 'wf-thread-1', deferred: { ahead: 0 } });
    });

    it('[section:yevhwzus] without --wait a queued NEW start never prints threadId, even when the answer carries one; --queue goes with --draft', async () => {
      reply = { data: { id: 'p', threadId: 'stray-thread', state: 'deferred', deferred: { ahead: 1 } } };
      await runRunWorkflow(runArgs('flow', 'p.md', '--draft', '--queue'));
      expect(JSON.parse(seen[0]!.body)).toEqual({ workflowProject: 'flow', input: { projectId, path: 'p.md' }, draft: true, queue: true });
      expect(printed()).toEqual({ id: 'p', state: 'deferred', deferred: { ahead: 1 } });
    });

    it('[section:5mi1wft5] `--queue --wait` waits through `deferred`; a start that left the queue without starting (`not-started`) ends with a `failed` report carrying the refusal code, also in --handoff', async () => {
      reply = { data: { id: 'plan', state: 'deferred', deferred: { ahead: 1 } } };
      details = [
        { state: 'deferred', queuePosition: { ahead: 1, kind: 'start' } },
        { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } },
        { state: 'not-started', queueExit: { exit: 'refused', code: 'WORKFLOW_SETTING_INVALID', message: 'bad setting' } },
      ];
      const handoff = path.join(projectDir, 'handoff-not-started.json');
      await runRunWorkflow(runArgs('plan-execution', 'plan.md', '--queue', '--wait', '--handoff', handoff), { pollMs: 1 });
      expect(JSON.parse(seen[0]!.body)).toMatchObject({ workflowProject: 'plan-execution', queue: true });
      expect(seen.filter((r) => r.method === 'GET')).toHaveLength(3);
      const report = printed();
      expect(report).toMatchObject({
        outcome: 'failed',
        id: 'plan',
        code: 'WORKFLOW_SETTING_INVALID',
        message: 'bad setting',
        commits: [],
        decisions: [],
        conflicts: [],
      });
      expect(report.summary).toContain('WORKFLOW_SETTING_INVALID');
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toEqual(report);
    });

    it('[section:ewp8o2w6] `--wait` on a queued start whose entry was cancelled ends with a `failed` report without a refusal code', async () => {
      reply = { data: { id: 'plan', state: 'deferred', deferred: { ahead: 0 } } };
      details = [{ state: 'not-started', queueExit: { exit: 'cancelled' } }];
      await runRunWorkflow(runArgs('plan-execution', 'plan.md', '--queue', '--wait'), { pollMs: 1 });
      const report = printed();
      expect(report).toMatchObject({ outcome: 'failed', id: 'plan' });
      expect(report.code).toBeUndefined();
      expect(report.summary).toContain('cancelled');
    });

    it('[entity:run-workflow] the help describes --queue and --wait through `deferred`, with the example `run-workflow plan-execution plan.md --queue --wait`', () => {
      // The source of the HELP template literal, its escaped backticks read as printed.
      const help = fs
        .readFileSync(new URL('../../c4s.ts', import.meta.url), 'utf8')
        .replace(/\\`/g, '`')
        .replace(/\s+/g, ' ');
      expect(help).toContain('[--new] [--queue]');
      expect(help).toContain('--resume <id> [--answer <text>] [--queue]');
      expect(help).toContain('--queue (also with --draft and --resume)');
      expect(help).toContain('Wait until the run is in a state other than `running` and `deferred`, and return the final report');
      expect(help).toContain('run-workflow plan-execution plan.md --queue --wait');
      expect(help).toContain('or cancels its entry in the start queue');
      expect(help).toContain('{ id, state, cancelled?, cancelTooLate? }');
      expect(help).toContain('stop-workflow silnik-workflow-2');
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
      expect(printed()).toEqual({ ...report, id: 'silnik-workflow' });
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toEqual({ ...report, id: 'silnik-workflow' });
    });

    it('[entity:run-workflow] [ac:ac-z-wait-progress-file-plik-kazde-odpyt] with `--wait --progress-file <file>` every read of the state is followed by one GET ?view=operation without scope, whose body lands in <file>', async () => {
      const report = { outcome: 'done', summary: 'Run done.', commits: [], decisions: [], conflicts: [] };
      details = [{ state: 'running' }, { state: 'running' }, { state: 'done', report }];
      mirrorViews = true;
      const progress = path.join(projectDir, 'progress.json');
      const mirrored: unknown[] = [];
      // Before each read of the run, the file holds the projection of the previous read.
      onDetailRead = () => {
        if (fs.existsSync(progress)) mirrored.push(JSON.parse(fs.readFileSync(progress, 'utf8')));
      };
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--progress-file', progress), { pollMs: 1 });
      const gets = seen.filter((r) => r.method === 'GET').map((r) => r.url);
      const detailUrl = `${runsUrl()}/silnik-workflow`;
      const viewUrl = `${detailUrl}?view=operation`;
      expect(gets).toEqual([detailUrl, viewUrl, detailUrl, viewUrl, detailUrl, viewUrl]);
      expect(gets.some((u) => u.includes('scope'))).toBe(false);
      expect(mirrored).toEqual([
        { view: 'operation', state: 'running', read: 1 },
        { view: 'operation', state: 'running', read: 2 },
      ]);
      expect(JSON.parse(fs.readFileSync(progress, 'utf8'))).toEqual({ view: 'operation', state: 'done', read: 3 });
      // The other delegated calls are unchanged: one POST of the start.
      expect(seen.filter((r) => r.method === 'POST').map((r) => r.url)).toEqual([runsUrl()]);
      // Atomic write: no temp file is left next to <file>.
      expect(fs.readdirSync(projectDir).filter((f) => f.includes('progress'))).toEqual(['progress.json']);
    });

    it('[entity:run-workflow] [ac:ac-po-wyjsciu-przebiegu-z-running-plik-l] once the run left `running` the mirror holds its final state, written before the handoff', async () => {
      const report = { outcome: 'partial', runState: 'waiting', summary: 'Waiting.', commits: [], decisions: [], conflicts: [] };
      details = [{ state: 'running' }, { state: 'waiting', report }];
      mirrorViews = true;
      const progress = path.join(projectDir, 'progress-final.json');
      const handoff = path.join(projectDir, 'handoff-progress.json');
      const handoffAtViewRead: boolean[] = [];
      onViewRead = () => handoffAtViewRead.push(fs.existsSync(handoff));
      // Every rename onto its target, in order, with the state a mirror carried.
      const renames: Array<{ target: string; state?: unknown }> = [];
      const rename = fs.renameSync.bind(fs);
      vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        rename(from, to);
        const target = String(to);
        renames.push(
          target === progress ? { target, state: (JSON.parse(fs.readFileSync(target, 'utf8')) as { state?: unknown }).state } : { target },
        );
      });
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--wait', '--handoff', handoff, '--progress-file', progress), { pollMs: 1 });
      expect(JSON.parse(fs.readFileSync(progress, 'utf8'))).toMatchObject({ view: 'operation', state: 'waiting' });
      // Every mirror was read before the handoff existed.
      expect(handoffAtViewRead).toEqual([false, false]);
      // The mirror of the final state was in place before the handoff was written.
      expect(renames).toEqual([
        { target: progress, state: 'running' },
        { target: progress, state: 'waiting' },
        { target: path.resolve(handoff) },
      ]);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toMatchObject({ outcome: 'partial', id: 'silnik-workflow' });
    });

    it('[entity:run-workflow] [ac:ac-progress-file-bez-wait-konczy-sie-run] `--progress-file` without `--wait` ends with RUN_WORKFLOW_ARGS_CONFLICT before the server is addressed', async () => {
      const progress = path.join(projectDir, 'progress-no-wait.json');
      for (const argv of [
        ['plan-execution', 'p.md', '--progress-file', progress],
        ['--resume', 'silnik-workflow', '--progress-file', progress],
      ]) {
        const err = await runRunWorkflow(runArgs(...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err, argv.join(' ')).toBeInstanceOf(CliError);
        expect((err as CliError).code, argv.join(' ')).toBe(RUN_WORKFLOW_ARGS_CONFLICT);
        expect((err as CliError).hint).toContain('--progress-file only with --wait');
      }
      expect(seen).toEqual([]);
      expect(fs.existsSync(progress)).toBe(false);
    });

    it('[entity:run-workflow] [ac:ac-c4s-run-workflow-bez-progress-file-ni] without `--progress-file` no view=operation is read and no mirror file is created', async () => {
      const report = { outcome: 'done', summary: 'Run done.', commits: [], decisions: [], conflicts: [] };
      mirrorViews = true;
      details = [{ state: 'running' }, { state: 'done', report }];
      const before = fs.readdirSync(projectDir);
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait'), { pollMs: 1 });
      expect(viewReads).toBe(0);
      expect(seen.some((r) => r.url.includes('view=operation'))).toBe(false);
      expect(fs.readdirSync(projectDir)).toEqual(before);
    });

    it('[entity:run-workflow] [ac:ac-c4s-run-workflow-wait-progress-file-p] [ac:ac-nieudany-zapis-lustra-z-progress-file] an unwritable <file> still ends with the run\'s result and the same exit code', async () => {
      const report = { outcome: 'done', summary: 'Run done.', commits: ['abc'], decisions: [], conflicts: [] };
      // A regular file where the mirror's directory should be: every write of the mirror fails.
      mirrorViews = true;
      const blocker = path.join(projectDir, 'not-a-dir');
      fs.writeFileSync(blocker, 'x');
      const progress = path.join(blocker, 'progress.json');
      const handoff = path.join(projectDir, 'handoff-unwritable.json');

      details = [{ state: 'running' }, { state: 'done', report }];
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff, '--progress-file', progress), { pollMs: 1 });
      const withMirror = { printed: printed(), handoff: JSON.parse(fs.readFileSync(handoff, 'utf8')) as unknown };
      expect(viewReads).toBe(2);
      expect(withMirror.printed).toEqual({ ...report, id: 'silnik-workflow' });
      expect(withMirror.handoff).toEqual({ ...report, id: 'silnik-workflow' });

      // The same run without the flag: the same result (the command resolves: exit 0 both times).
      seen = [];
      stdout = '';
      details = [{ state: 'running' }, { state: 'done', report }];
      fs.rmSync(handoff);
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1 });
      expect(printed()).toEqual(withMirror.printed);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toEqual(withMirror.handoff);

      // A failed read of the projection is swallowed too.
      seen = [];
      stdout = '';
      details = [{ state: 'done', report }];
      viewFails = true;
      const progressOk = path.join(projectDir, 'progress-read-fails.json');
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--progress-file', progressOk), { pollMs: 1 });
      expect(printed()).toEqual(withMirror.printed);
      expect(fs.existsSync(progressOk)).toBe(false);
    });

    it('[ac:ac-raport-w-plik-po-c4s-run-workflow-naz] [section:6eai970x] the report in `<file>` of a run that started carries that run\'s `id`, right after `outcome`', async () => {
      reply = { data: { id: 'silnik-workflow-2', threadId: 'wf-thread-2', state: 'running' } };
      details = [{ state: 'waiting', report: { outcome: 'partial', summary: 'Waiting (gate) at step s1: Go on?', commits: [], decisions: [], conflicts: [] } }];
      const handoff = path.join(projectDir, 'handoff-id.json');
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--new', '--wait', '--handoff', handoff), { pollMs: 1 });
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written.id).toBe('silnik-workflow-2');
      expect(Object.keys(written).slice(0, 2)).toEqual(['outcome', 'id']);
      expect(written).not.toHaveProperty('code');
    });

    it('[ac:ac-c4s-run-workflow-nazwa-artefakt-wait-2] [section:wkck84tf] `--wait --handoff <file>` that gets `SIGTERM` during the run stops it like stop_workflow and writes the `outcome: partial` report', async () => {
      const partial = { outcome: 'partial', summary: 'Workflow run silnik-workflow was interrupted.', commits: [], decisions: [], conflicts: [] };
      details = [{ state: 'running' }, { state: 'running' }, { state: 'interrupted', report: partial }];
      const listeners = new Map<string, (signal: NodeJS.Signals) => void>();
      const killed: string[] = [];
      // The runner sends SIGTERM while the run is going on: at the first read of its state.
      onDetailRead = () => {
        onDetailRead = null;
        listeners.get('SIGTERM')?.('SIGTERM');
      };
      const signals = {
        on: (signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void) => {
          listeners.set(signal, listener);
        },
        off: (signal: NodeJS.Signals) => listeners.delete(signal),
        kill: (signal: NodeJS.Signals) => killed.push(signal),
      };
      const handoff = path.join(projectDir, 'handoff-sigterm.json');
      await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1, signals });
      // The signal became one stop of the run, sent once the run's id was known.
      const stops = seen.filter((r) => r.method === 'POST' && r.url === `${runsUrl()}/silnik-workflow/stop`);
      expect(stops).toHaveLength(1);
      // The process was not ended: the command waited for the final report.
      expect(killed).toEqual([]);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toMatchObject({ outcome: 'partial', id: 'silnik-workflow' });
      expect(printed()).toMatchObject({ outcome: 'partial' });
      // The listeners are gone after the command.
      expect(listeners.size).toBe(0);
    });

    it('[entity:run-workflow] a signal before the start answered gives a `failed` report without `id` (ABORTED); the run the start made is stopped', async () => {
      const listeners = new Map<string, (signal: NodeJS.Signals) => void>();
      const signals = {
        on: (signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void) => {
          listeners.set(signal, listener);
          // The runner sends SIGTERM while the run is being ordered.
          if (signal === 'SIGTERM') queueMicrotask(() => listener('SIGTERM'));
        },
        off: (signal: NodeJS.Signals) => listeners.delete(signal),
      };
      const handoff = path.join(projectDir, 'handoff-early-sigterm.json');
      const err = await runRunWorkflow(runArgs('plan-execution', 'silnik-workflow.md', '--wait', '--handoff', handoff), { pollMs: 1, signals }).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe('ABORTED');
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written).toMatchObject({ outcome: 'failed', code: 'ABORTED' });
      expect(typeof written.message).toBe('string');
      expect(written).not.toHaveProperty('id');
      // The run is not waited for, and the stop of it was answered before the command ended.
      expect(seen.filter((r) => r.method === 'GET')).toEqual([]);
      expect(seen.filter((r) => r.method === 'POST' && r.url === `${runsUrl()}/silnik-workflow/stop`)).toHaveLength(1);
      expect(stdout).toBe('');
      expect(listeners.size).toBe(0);
    });

    it('[ac:ac-c4s-run-workflow-wait-konczy-sie-dopi] a run that stops in `waiting` ends the wait with the report the server gives for it', async () => {
      const report = { outcome: 'partial', summary: 'Waiting for an answer.', commits: [], decisions: [], conflicts: ['q?'] };
      details = [{ state: 'running' }, { state: 'waiting', report }];
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--wait'), { pollMs: 1 });
      expect(printed()).toEqual({ ...report, id: 'silnik-workflow' });
    });

    it('[ac:ac-raport-przebiegu-zatrzymanego-na-pyta] [section:6eai970x] the report of a run stopped on a question carries `runState: waiting`, printed and in `<file>` after `commits`', async () => {
      const report = { outcome: 'partial', runState: 'waiting', summary: 'Waiting (question) at step s1: Which way?', commits: ['abc'], decisions: [], conflicts: [] };
      details = [{ state: 'running' }, { state: 'waiting', report }];
      const handoff = path.join(projectDir, 'handoff-waiting.json');
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--wait', '--handoff', handoff), { pollMs: 1 });
      expect(printed()).toMatchObject({ outcome: 'partial', id: 'silnik-workflow', runState: 'waiting' });
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written).toMatchObject({ outcome: 'partial', id: 'silnik-workflow', runState: 'waiting' });
      const keys = Object.keys(written);
      expect(keys.indexOf('runState')).toBe(keys.indexOf('commits') + 1);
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

    it('[ac:ac-c4s-run-workflow-nazwa-artefakt-wait] a start the route refuses writes `outcome: failed` with the refusal\'s code in `code` and its message in `message`, without `id`', async () => {
      status = 422;
      reply = { error: { code: 'WORKFLOW_NOT_FOUND', message: 'no workflow named flow' } };
      const handoff = path.join(projectDir, 'handoff-refused.json');
      const err = await runRunWorkflow(runArgs('flow', 'p.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe('WORKFLOW_NOT_FOUND');
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written).toMatchObject({ outcome: 'failed', code: 'WORKFLOW_NOT_FOUND', message: (err as CliError).message, commits: [], decisions: [], conflicts: [] });
      expect(written).not.toHaveProperty('id');
      expect(written).not.toHaveProperty('runState');
    });

    it('[entity:run-workflow] a refused resume of a run that exists names the run: `id` with `code` and `message`', async () => {
      status = 422;
      reply = { error: { code: 'ANSWER_REQUIRED', message: 'the run waits for an answer' } };
      const handoff = path.join(projectDir, 'handoff-resume-refused.json');
      await runRunWorkflow(runArgs('--resume', 'silnik-workflow', '--wait', '--handoff', handoff), { pollMs: 1 }).catch(() => undefined);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toMatchObject({ outcome: 'failed', id: 'silnik-workflow', code: 'ANSWER_REQUIRED' });
    });

    it('[ac:ac-c4s-run-workflow-resume-id-artefakt-w] `--resume <id> <artefakt> --wait --handoff <file>` writes `outcome: failed` with `code: RUN_WORKFLOW_ARGS_CONFLICT`, before the server is addressed', async () => {
      const handoff = path.join(projectDir, 'handoff-conflict.json');
      const err = await runRunWorkflow(runArgs('--resume', 'silnik-workflow', 'p.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe(RUN_WORKFLOW_ARGS_CONFLICT);
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written).toMatchObject({ outcome: 'failed', code: RUN_WORKFLOW_ARGS_CONFLICT, message: (err as CliError).message });
      expect(seen).toEqual([]);
    });

    it('[entity:run-workflow] an error of the dispatcher (no server listening) writes a `failed` report with its code before the command ends', async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const handoff = path.join(projectDir, 'handoff-no-server.json');
      const err = await runRunWorkflow(runArgs('flow', 'p.md', '--wait', '--handoff', handoff), { pollMs: 1 }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CliError);
      const written = JSON.parse(fs.readFileSync(handoff, 'utf8')) as Record<string, unknown>;
      expect(written).toMatchObject({ outcome: 'failed', code: (err as CliError).code, message: (err as CliError).message });
    });

    it('[entity:run-workflow] a refusal the dispatcher raises before the handler writes the report when --handoff is readable, and nothing when it is not', () => {
      const handoff = path.join(projectDir, 'handoff-dispatch.json');
      const refusal = new CliError('INVALID_ARGS', 'run-workflow: unknown flag --follow');
      writeRunWorkflowFailure(runArgs('flow', 'p.md', '--wait', '--handoff', handoff, '--follow'), refusal);
      expect(JSON.parse(fs.readFileSync(handoff, 'utf8'))).toMatchObject({ outcome: 'failed', code: 'INVALID_ARGS', message: refusal.message });
      expect(runWorkflowCommand.onDispatchError).toBe(writeRunWorkflowFailure);

      // `--handoff` without a value: the path cannot be read, so no report is written anywhere.
      expect(() => writeRunWorkflowFailure(runArgs('flow', 'p.md', '--wait', '--handoff'), refusal)).not.toThrow();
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

    it('[section:ewp8o2w6] `c4s stop-workflow silnik-workflow-2` on a queued new start prints `cancelled: true` and `not-started`; a head past its decided start prints `cancelTooLate: true` and `deferred`', async () => {
      stopReply = { status: 200, body: { data: { id: 'silnik-workflow-2', state: 'not-started', cancelled: true } } };
      await runStopWorkflow(stopArgs('silnik-workflow-2'));
      expect(seen[0]!.url).toBe(`${runsUrl()}/silnik-workflow-2/stop`);
      expect(printed()).toEqual({ id: 'silnik-workflow-2', state: 'not-started', cancelled: true });

      stdout = '';
      stopReply = { status: 200, body: { data: { id: 'silnik-workflow-2', state: 'deferred', cancelTooLate: true } } };
      await runStopWorkflow(stopArgs('silnik-workflow-2'));
      expect(printed()).toEqual({ id: 'silnik-workflow-2', state: 'deferred', cancelTooLate: true });

      stdout = '';
      stopReply = { status: 200, body: { data: { id: 'silnik-workflow-2', state: 'not-started' } } };
      await runStopWorkflow(stopArgs('silnik-workflow-2'));
      expect(printed()).toEqual({ id: 'silnik-workflow-2', state: 'not-started' });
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

  /**
   * 2.1.134 — cli-commands `run-overview` and `run-diff`: the terminal's reads
   * of a run, over the engine's routes `GET /api/workflow-runs/:id?view=operation`
   * and `GET /api/workflow-runs/:id/diff`.
   */
  const overviewArgs = (...argv: string[]) => parseArgs(['run-overview', ...argv, '--project', projectId, '--workspace', 'default']);
  const diffArgs = (...argv: string[]) => parseArgs(['run-diff', ...argv, '--project', projectId, '--workspace', 'default']);
  const queryOf = (url: string) => new URL(url, 'http://x').searchParams;

  describe('[entity:run-overview] c4s run-overview', () => {
    it('[entity:run-overview] ONE GET /api/workflow-runs/:id, always with view=operation; it prints the projection as answered', async () => {
      const overview = { id: 'silnik-workflow', state: 'waiting', cursor: 'gate', nodes: [{ path: 'planner', status: 'done', size: 12 }], truncated: false };
      details = [overview];
      await runRunOverview(overviewArgs('silnik-workflow'));
      expect(seen).toHaveLength(1);
      expect(seen[0]!.method).toBe('GET');
      const url = new URL(seen[0]!.url, 'http://x');
      expect(url.pathname).toBe(`${runsUrl()}/silnik-workflow`);
      expect([...url.searchParams.entries()]).toEqual([['view', 'operation']]);
      expect(printed()).toEqual(overview);
    });

    it('[ac:ac-c4s-run-overview-stat-zwraca-instancj] `c4s run-overview --stat` asks for stat=true and prints the instance rows without `result`', async () => {
      details = [{ id: 'r', state: 'done', cursor: null, nodes: [{ path: 'planner', status: 'done', size: 120 }, { path: 'stages[0]', status: 'done', size: 40 }], truncated: false }];
      await runRunOverview(overviewArgs('--stat', 'r'));
      const q = queryOf(seen[0]!.url);
      expect(q.get('view')).toBe('operation');
      expect(q.get('stat')).toBe('true');
      expect(q.getAll('scope')).toEqual([]);
      const nodes = printed().nodes as Array<Record<string, unknown>>;
      expect(nodes.map((n) => n.path)).toEqual(['planner', 'stages[0]']);
      for (const n of nodes) {
        expect(n).not.toHaveProperty('result');
        expect(n).toHaveProperty('status');
        expect(n).toHaveProperty('size');
      }
      // `--stat=false` leaves the parameter absent; another value is refused before the server.
      seen = [];
      await runRunOverview(overviewArgs('r', '--stat=false'));
      expect(queryOf(seen[0]!.url).has('stat')).toBe(false);
      seen = [];
      const bad = await runRunOverview(overviewArgs('r', '--stat=maybe')).then(
        () => null,
        (e: unknown) => e,
      );
      expect((bad as CliError).code).toBe('INVALID_ARGS');
      expect(seen).toEqual([]);
    });

    it('[entity:run-overview] --scope repeats: every prefix travels as a repeated `scope`, in order and as written (an empty one included — the server judges it)', async () => {
      details = [{ id: 'r', state: 'running', cursor: 'waves[0]/units[3]', nodes: [], truncated: false }];
      await runRunOverview(overviewArgs('r', '--scope', 'waves[0]/units[2]', '--scope', 'waves[0]/units[3]'));
      expect(queryOf(seen[0]!.url).getAll('scope')).toEqual(['waves[0]/units[2]', 'waves[0]/units[3]']);
      seen = [];
      await runRunOverview(overviewArgs('r', '--scope='));
      expect(queryOf(seen[0]!.url).getAll('scope')).toEqual(['']);
    });

    it('[entity:run-overview] a cut answer carries truncationHint as a runnable `c4s run-overview <id> --scope …` call, not the REST call', async () => {
      details = [
        {
          id: 'r',
          state: 'done',
          cursor: null,
          nodes: [{ path: 'a', status: 'done', size: 9000, truncated: true }],
          truncated: true,
          truncationHint:
            'The content of 2 instance(s) was left out over the response budget; their rows carry `truncated: true`. Read them on with `GET /api/workflow-runs/r?view=operation&scope=waves%5B0%5D%2Funits%5B2%5D&scope=b`.',
        },
      ];
      await runRunOverview(overviewArgs('r'));
      const out = printed();
      expect(out.truncated).toBe(true);
      expect(out.truncationHint).toBe(
        "The content of 2 instance(s) was left out over the response budget; their rows carry `truncated: true`. Read them on with `c4s run-overview r --scope 'waves[0]/units[2]' --scope 'b'`.",
      );
      expect(toCliOverviewHint('Read them on with `GET /api/workflow-runs/r?view=operation&stat=true&scope=stages%5B10%5D`.')).toBe(
        "Read them on with `c4s run-overview r --stat --scope 'stages[10]'`.",
      );
    });

    it('[entity:run-overview] the server\'s refusals pass through 1:1; no id or two ids are INVALID_ARGS before the server', async () => {
      for (const [code, httpStatus] of [['SCOPE_NOT_FOUND', 404], ['INVALID_ARGUMENT', 400], ['WORKFLOW_RUN_NOT_FOUND', 404]] as const) {
        detailStatus = httpStatus;
        details = [{ error: { code, message: `refused ${code}` } }];
        const err = await runRunOverview(overviewArgs('r', '--scope', 'nope')).then(
          () => null,
          (e: unknown) => e,
        );
        expect((err as CliError).code, code).toBe(code);
        expect(stdout, code).toBe('');
      }
      for (const argv of [[], ['a', 'b']]) {
        const bad = await runRunOverview(overviewArgs(...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect((bad as CliError).code, argv.join(' ')).toBe('INVALID_ARGS');
      }
    });

    it('[entity:run-overview] takes --scope and --stat only; server-delegating; SCOPE_NOT_FOUND exits 1', () => {
      expect(runOverviewCommand.flags).toEqual(['scope', 'stat']);
      expect(() => assertKnownFlags(overviewArgs('r', '--from-path', 'x'), runOverviewCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      expect(runOverviewCommand.executionMode).toBe('server-delegating');
      registerCoreOperations();
      expect(validateCommandContributions([runOverviewCommand, runDiffCommand], (n) => CATALOG.has(n))).toEqual([]);
      expect(runOverviewCommand.errorCodes).toEqual(expect.arrayContaining(['SCOPE_NOT_FOUND', 'INVALID_ARGUMENT', 'WORKFLOW_RUN_NOT_FOUND']));
      expect(codeToExit('SCOPE_NOT_FOUND')).toBe(1);
    });
  });

  describe('[entity:run-diff] c4s run-diff', () => {
    it('[entity:run-diff] ONE GET /api/workflow-runs/:id/diff with scope, stat and fromPath; it prints the payload as answered', async () => {
      status = 200;
      reply = { data: { files: [{ path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 }], truncated: false } };
      await runRunDiff(diffArgs('silnik-workflow', '--scope', 'waves[0]/units[2]', '--stat'));
      expect(seen).toHaveLength(1);
      const url = new URL(seen[0]!.url, 'http://x');
      expect(url.pathname).toBe(`${runsUrl()}/silnik-workflow/diff`);
      expect(Object.fromEntries(url.searchParams)).toEqual({ scope: 'waves[0]/units[2]', stat: 'true' });
      expect(printed()).toEqual({ files: [{ path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 }], truncated: false });

      seen = [];
      await runRunDiff(diffArgs('silnik-workflow', '--from-path', 'src/b.ts'));
      expect(Object.fromEntries(queryOf(seen[0]!.url))).toEqual({ fromPath: 'src/b.ts' });
      seen = [];
      await runRunDiff(diffArgs('silnik-workflow'));
      expect([...queryOf(seen[0]!.url).keys()]).toEqual([]);
    });

    it('[entity:run-diff] --scope and --from-path are given once: a repetition is INVALID_ARGUMENT before the server; SCOPE_NOT_FOUND passes through', async () => {
      for (const argv of [['--scope', 'a', '--scope', 'b'], ['--from-path', 'x', '--from-path', 'y']]) {
        const err = await runRunDiff(diffArgs('r', ...argv)).then(
          () => null,
          (e: unknown) => e,
        );
        expect((err as CliError).code, argv.join(' ')).toBe('INVALID_ARGUMENT');
      }
      expect(seen).toEqual([]);
      status = 404;
      reply = { error: { code: 'SCOPE_NOT_FOUND', message: 'no instance' } };
      const err = await runRunDiff(diffArgs('r', '--scope', 'stages[10]')).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliError).code).toBe('SCOPE_NOT_FOUND');
      expect(stdout).toBe('');
    });

    it('[entity:run-diff] takes --scope, --stat and --from-path; the help states the segment-boundary rule with examples', () => {
      expect(runDiffCommand.flags).toEqual(['scope', 'stat', 'from-path']);
      expect(() => assertKnownFlags(diffArgs('r', '--range', '1'), runDiffCommand)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }));
      const bin = fs.readFileSync(new URL('../../c4s.ts', import.meta.url), 'utf8');
      expect(bin).toContain('run-overview <id> [--scope <instance path>]... [--stat]');
      expect(bin).toContain('run-diff <id> [--scope <instance path>] [--stat] [--from-path <file>]');
      expect(bin).toContain("'stages[1]' does not cover 'stages[10]'");
      expect(bin).toContain("'review' does not cover 'reviewOn'");
    });
  });
});
