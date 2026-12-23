import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildRunToolsServer } from './run-tools.js';
import { RESULT_FILE_MARKER, TRUST_WARNING_PLUGINS, type RunRemoteDeps } from '../runs/run-remote.js';
import { pluginTrustExportOf } from '../workspace/trust-transfer.js';
import { runConsentNeedsOf } from '../runs/run-consent-needs.js';
import type { RunReadDeps } from '../runs/run-read.js';
import { GET_RUN_ERROR_CODES, RUN_READ_ERROR_CODES, RUN_REASON_HINTS } from '../runs/run-read.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { CATALOG } from '../operations/catalog.js';
import { expectToolMatchesToolRecord, type WriteToolRecord } from '../../../tests/helpers/write-tool-records.js';
import { expectOperationMatchesRecord, type OperationRecord } from '../../../tests/helpers/operation-records.js';
import { host, makeRunRemoteFixture, RunsApiStub, write, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';
import { createCrossProjectReader } from '../workspace/project-addressing.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import type { RowCells } from '../services/context-types/row.js';
import type { AccessConfig } from '../config.js';

/** mcp-tools `run-tools-run-remote`, `run-tools-get-run` (2.1.69) and `run-tools-cancel-run`, verbatim. */
const RUN_TOOL_RECORDS: Record<string, WriteToolRecord> = {
  'run-tools-run-remote': {
    server: 'run-tools',
    name: 'run_remote',
    description:
      "Starts a Remote Run on a runner host: a run of the workflow of the named Workflow project, in the version of that project's latest release, over its input artifact, executed on a remote machine the same way `c4s run-workflow` runs it locally. Use it when the user asks to execute a workflow remotely (Remote Run) — for the plan attached to this thread, that is the plan-execution workflow whose Workflow project the user names, with that plan's file name as `artifact` — or when the user asks to continue a Remote Run whose workflow run is waiting or did not finish. Remote Run executes released workflows only: the tool does not accept `prompt`, `planPath`, `agent`, `draft` or `releaseSha`, and a call with any of them is refused. A Workflow project without a release is refused; tell the user it has to be released first. The call returns as soon as the host accepts the Remote Run; it does not wait for it to finish. The result reaches the master as a shadow of the workspace, which a human reviews and accepts on the Shadows screen. Use get_run later to report its state.",
    params: [
      {
        name: 'workflow',
        type: 'string',
        required: false,
        description: 'Id of the Workflow project whose workflow to run, from the workflow registry. Required without `fromRunId`; not together with it.',
      },
      {
        name: 'artifact',
        type: 'string',
        required: false,
        description:
          'Input artifact of the workflow, as its input declaration expects — e.g. the plan file name for a plan-execution workflow. Required without `fromRunId`; not together with it.',
      },
      {
        name: 'settings',
        type: 'object',
        required: false,
        description:
          "Values of the workflow's declared settings, as an object of setting key to value, e.g. { \"maxRounds\": \"3\" }. Pass only values the user asks for; an omitted key takes the workflow's default. Not together with `fromRunId`: a continuation keeps the settings of its parent.",
      },
      { name: 'projectId', type: 'string', required: false, description: 'Project of the Remote Run. Defaults to the current project. Not together with `fromRunId`.' },
      {
        name: 'fromRunId',
        type: 'string',
        required: false,
        description:
          'Id of a finished Remote Run to continue; resumes its workflow run from its result. Only a run whose chain was dispatched from this project. Not together with `workflow`, `artifact`, `settings`, `projectId` or `new`.',
      },
      {
        name: 'instruction',
        type: 'string',
        required: false,
        description:
          "The answer to the question the parent's workflow run is waiting on. Only when the parent's `handoff.runState` is `waiting`; omit it for an interrupted run, which resumes without an answer. Only with `fromRunId`.",
      },
      {
        name: 'new',
        type: 'boolean',
        required: false,
        description:
          'Start a new workflow run for this input instead of resuming the one recorded for it. Pass it only when the user asks for a fresh run. Not together with `fromRunId`.',
      },
      {
        name: 'host',
        type: 'string',
        required: false,
        description:
          "Local id of the runner host. Omit when exactly one connected host offers Remote Runs; with several, the call is refused with the list of hosts to choose from. With `fromRunId`, omit to use the parent's host.",
      },
      {
        name: 'timeoutMinutes',
        type: 'number',
        required: false,
        description:
          'Remote Run time limit in minutes. Omit to use the host default; pass it only when the user names a limit. The host enforces its own upper bound.',
      },
    ],
    hints: { readOnlyHint: null, destructiveHint: null, idempotentHint: null, openWorldHint: true },
  },
  'run-tools-get-run': {
    server: 'run-tools',
    name: 'get_run',
    description:
      'Reports the state of a Remote Run ordered earlier with run_remote: state, outcome, reason and the handoff when there is one — never logs. When the Remote Run left a result, tells that its shadow can be reviewed on the workspace Shadows screen, with changes grouped by project, that the shadow is already accepted, or that it is superseded by a continuation. The handoff carries runState (waiting, interrupted or done) when the report gives it. shadow is null when the Remote Run has no resultSha, else { id, visible, accepted, filter?, refMissing?, supersededBy? }: filter is why the shadow list rejected it, refMissing that the result ref is not in the repository, supersededBy the runIds of the continuations. Use it when the user asks how a Remote Run is doing.',
    params: [{ name: 'runId', type: 'string', required: true, description: 'Id returned by run_remote.' }],
    hints: { readOnlyHint: false, destructiveHint: null, idempotentHint: true, openWorldHint: true },
  },
  'run-tools-cancel-run': {
    server: 'run-tools',
    name: 'cancel_run',
    description:
      'Cancels a Run ordered earlier with run_remote. Use it only when the user asks to stop the Run. Cancelling a Run that has already finished changes nothing and reports the Run as it is.',
    params: [{ name: 'runId', type: 'string', required: true, description: 'Id returned by run_remote.' }],
    hints: { readOnlyHint: null, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
};

function connectTo(deps: RunRemoteDeps, readDeps: RunReadDeps, threadId: string | null = 't1') {
  const server = buildRunToolsServer({ deps, readDeps, threadId });
  return async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
  };
}

/** 2.1.116: the first order of the plan `p1.md` by `plan-execution`. */
const PLAN = { workflow: 'plan-execution', artifact: 'p1.md' } as const;

/** 2.1.116 (dto `remote-run-task`): the task of that order, as a record carries it and `run` echoes it. */
const PLAN_TASK = { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } };

async function call(client: Client, args: Record<string, unknown>, name = 'run_remote') {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
}

describe('run-tools · run_remote (mcp-tool run-tools-run-remote)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  it('[entity:run-tools-run-remote] lists run_remote with the record\'s name, description, parameters (all optional; 2.1.116: no `prompt`, `planPath`, `agent`, `notes` or `model`) and openWorldHint alone; master-computed fields are not parameters', async () => {
    const { client, server } = await connectTo(fx.deps(), fx.readDeps())();
    expect(server.tools.map((t) => t.name)).toEqual(['run_remote', 'get_run', 'cancel_run']);
    expectToolMatchesToolRecord(server.tools[0], RUN_TOOL_RECORDS['run-tools-run-remote']!);
    const listed = (await client.listTools()).tools;
    expect(listed.map((t) => t.name)).toEqual(['run_remote', 'get_run', 'cancel_run']);
    expect(listed[0]!.annotations).toEqual({ openWorldHint: true });
    const props = listed[0]!.inputSchema.properties as Record<string, unknown>;
    for (const computed of ['repo', 'home', 'baseSha', 'command', 'task', 'private']) expect(props).not.toHaveProperty(computed);
    for (const gone of ['prompt', 'planPath', 'agent', 'notes', 'model']) expect(props).not.toHaveProperty(gone);
    // `projectId` is a parameter, but optional: the master computes it when it is not given.
    expect(props).toHaveProperty('projectId');
    expect(listed[0]!.inputSchema.required ?? []).toEqual([]);
  });

  it('[entity:run-tools-run-remote] returns { runId, host } once the host accepts, ordering the named workflow with its artifact', async () => {
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const { isError, body } = await call(client, { workflow: 'plan-execution', artifact: 'p1.md' });
    expect(isError).toBe(false);
    expect(body.runId).toMatch(RUN_ID_PATTERN);
    expect(body.host).toEqual({ id: 'a', name: 'name-a' });
    const order = stub.requests[0]!.body;
    expect(order.task).toEqual({ version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plans', projectId: 'app', path: 'p1.md' } });
    expect(order.command).toEqual([
      'c4s',
      'run-workflow',
      'plan-execution',
      'p1.md',
      '--release-sha',
      fx.markerSha,
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
  });

  it('[entity:run-tools-run-remote] `settings` go to the command as `--set`; `draft` or `releaseSha` is INVALID_ARGS on the MCP channel — the keys reach the operation; no row, no PUT', async () => {
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    for (const args of [{ ...PLAN, draft: true }, { ...PLAN, releaseSha: fx.markerSha }]) {
      const res = await call(client, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    const ok = await call(client, { ...PLAN, settings: { maxRounds: '3' } });
    expect(ok.isError).toBe(false);
    expect((stub.requests[0]!.body.command as string[]).slice(4, 8)).toEqual(['--release-sha', fx.markerSha, '--set', 'maxRounds=3']);
  });

  it('[ac:ac-run-remote-z-planem-przypietym-do-wat] [entity:run-tools-run-remote] the plan pinned to the thread is no default input: a call without `workflow` and `artifact` is INVALID_ARGS — no row, no PUT', async () => {
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    for (const args of [{}, { projectId: 'app' }, { workflow: 'plan-execution' }, { artifact: 'p1.md' }]) {
      const res = await call(client, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-parametrem-prompt-konczy] [entity:run-tools-run-remote] a complete first order with `prompt`, `planPath` or `agent` beside it ends with INVALID_ARGS on the MCP channel — the keys reach the operation instead of being stripped; no row, no PUT', async () => {
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    for (const args of [
      { ...PLAN, prompt: 'x' },
      { ...PLAN, agent: 'plan-execution' },
      { ...PLAN, planPath: 'p1.md' },
    ]) {
      const res = await call(client, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('INVALID_ARGS');
      expect(res.body.runId, JSON.stringify(args)).toBeUndefined();
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:run-tools-run-remote] `new` passes to the command as `--new`; 2.1.121: `inputProjectId` is no parameter — a call with it is INVALID_ARGS', async () => {
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const props = (await client.listTools()).tools.find((t) => t.name === 'run_remote')!.inputSchema.properties ?? {};
    expect(props).not.toHaveProperty('inputProjectId');
    const refused = await call(client, { workflow: 'plan-execution', artifact: 'p1.md', inputProjectId: 'app' });
    expect(refused.isError).toBe(true);
    expect(refused.body.code).toBe('INVALID_ARGS');
    expect(stub.requests).toHaveLength(0);
    const { isError } = await call(client, { workflow: 'plan-execution', artifact: 'p1.md', new: true });
    expect(isError).toBe(false);
    expect(stub.requests[0]!.body.command).toEqual([
      'c4s',
      'run-workflow',
      'plan-execution',
      'p1.md',
      '--release-sha',
      fx.markerSha,
      '--new',
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
  });

  it('[entity:run-tools-run-remote] fromRunId and instruction pass to the operation: the order is a continuation of the parent; instruction without fromRunId is INVALID_ARGS', async () => {
    const PARENT = '01jparent0000000000000000p';
    const url = fx.hosts[0]!.url;
    fx.hosts.length = 0;
    fx.hosts.push(host('a', url, { capabilities: ['runs', 'run-continuation'] }));
    // 2.1.193 (`a7zq1uuk`): a chain ordered from a thread of this project.
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', threadId: 't0', threadProjectId: 'app' });
    const sha = await fx.pushRunRecord(
      PARENT,
      {
        runId: PARENT,
        hostId: 'h_a',
        outcome: 'partial',
        task: { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } },
        handoff: { id: 'wr-parent', summary: 'Waiting on a question.', decisions: [], conflicts: [], commits: [] },
      },
      { 'ws/app/pages/run.md': '# by the parent\n' },
    );
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const ok = await call(client, { fromRunId: PARENT, instruction: 'finish it' });
    expect(ok.isError).toBe(false);
    expect(ok.body.host).toEqual({ id: 'a', name: 'name-a' });
    // 2.1.116 (`e9ce6072`): `continuation` is only `{ parentRunId }`.
    expect(stub.requests[0]!.body).toMatchObject({ baseSha: sha, continuation: { parentRunId: PARENT } });
    expect(stub.requests[0]!.body.continuation).toEqual({ parentRunId: PARENT });
    // 2.1.116 (`1ebjftvg`): the instruction is the answer of the resume in `command`.
    expect(stub.requests[0]!.body.command).toEqual([
      'c4s',
      'run-workflow',
      '--resume',
      'wr-parent',
      '--answer',
      'finish it',
      // 2.1.193 (`1ebjftvg`): the agent's channel answers as `agent`.
      '--answered-by',
      'agent',
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
    const bad = await call(client, { instruction: 'finish it' });
    expect(bad.isError).toBe(true);
    expect(bad.body.code).toBe('INVALID_ARGS');
    // The calling thread is written to the child's row (the agent's channel).
    expect(fx.fullRow(ok.body.runId as string)).toMatchObject({ thread_id: 't1', thread_project_id: 'app' });
  });

  it('[ac:ac-kanal-agenta-odmawia-kontynuacji-lanc] [entity:run-tools-run-remote] a continuation of a chain ordered from another project (or from a window) is RUN_NOT_DISPATCHED — no row, no PUT', async () => {
    const url = fx.hosts[0]!.url;
    fx.hosts.length = 0;
    fx.hosts.push(host('a', url, { capabilities: ['runs', 'run-continuation'] }));
    const record = (runId: string) => ({
      runId,
      hostId: 'h_a',
      outcome: 'partial',
      task: { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } },
      handoff: { id: 'wr-parent', runState: 'interrupted', summary: 'Stopped.', decisions: [], conflicts: [], commits: [] },
    });
    const FOREIGN = '01jforeignparent0000000000';
    fx.registry.insert({ runId: FOREIGN, hostId: 'h_a', threadId: 't-docs', threadProjectId: 'docs' });
    await fx.pushRunRecord(FOREIGN, record(FOREIGN), { 'ws/app/pages/f.md': '# f\n' });
    const WINDOW = '01jwindowparent00000000000';
    fx.registry.insert({ runId: WINDOW, hostId: 'h_a' });
    await fx.pushRunRecord(WINDOW, record(WINDOW), { 'ws/app/pages/w.md': '# w\n' });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    for (const fromRunId of [FOREIGN, WINDOW]) {
      const res = await call(client, { fromRunId });
      expect(res.isError, fromRunId).toBe(true);
      expect(res.body.code, fromRunId).toBe('RUN_NOT_DISPATCHED');
    }
    expect(fx.rows()).toHaveLength(2);
    expect(stub.requests).toHaveLength(0);
  });

  /** 2.1.116 (M55 `ffb3rhrs`): brief-implementation is ordered on the agent's channel like any workflow. */
  it('[ac:ac-narzedzie-run-remote-z-agent-brief-im] [entity:run-tools-run-remote] `agent: brief-implementation` without a workflow ends with INVALID_ARGS — no row, no PUT; brief-implementation is ordered by `workflow` and `artifact` like any workflow', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    for (const args of [{ agent: 'brief-implementation' }, { agent: 'brief-implementation', prompt: 'p' }, { agent: 'brief-implementation', planPath: 'p1.md' }]) {
      const res = await call(client, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    const props = (await client.listTools()).tools.find((t) => t.name === 'run_remote')!.inputSchema.properties ?? {};
    for (const brief of ['specProjectId', 'briefPath', 'agent']) expect(props).not.toHaveProperty(brief);

    // 2.1.121: the brief lies in the Remote Run's project — `artifact.projectId` equals `projectId`.
    const ok = await call(client, { workflow: 'brief-implementation', artifact: 'b1.md', projectId: 'spec' });
    expect(ok.isError).toBe(false);
    expect(stub.requests[0]!.body.task).toEqual({
      version: 1,
      projectId: 'spec',
      workflow: 'brief-implementation',
      artifact: { kind: 'brief', projectId: 'spec', path: 'b1.md' },
    });
  });

  it('[entity:run-tools-run-remote] a refusal carries its remedy: the host list of RUN_HOST_REQUIRED, the field of RUN_REJECTED', async () => {
    fx.hosts.push(host('b', fx.hosts[0]!.url));
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const several = await call(client, PLAN);
    expect(several.body.code).toBe('RUN_HOST_REQUIRED');
    expect(several.body.hosts).toEqual([
      { id: 'a', name: 'name-a' },
      { id: 'b', name: 'name-b' },
    ]);

    stub.reply = () => ({ status: 400, body: { code: 'invalid_request', message: 'too long', field: 'timeoutMinutes' } });
    const rejected = await call(client, { ...PLAN, host: 'a', timeoutMinutes: 100000 });
    expect(rejected.body.code).toBe('RUN_REJECTED');
    expect(rejected.body.field).toBe('timeoutMinutes');
  });
});

describe('run-tools · run_remote warnings (mcp-tool run-tools-run-remote, returns `warnings?`)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  it('[ac:ac-zwrot-run-remote-dla-projektu-z-plugi] the return of run_remote for a project with plugins and no trust on this machine carries a warning naming it — the Remote Run is still ordered, with an empty export in `private`', async () => {
    // A project plugin package in the repository, and no trust on this machine.
    write(fx.project, '.claude4spec/plugins/acme/package.json', '{"name":"acme"}');
    await fx.pushAll('project plugin');
    const deps = fx.deps({ trustExport: () => pluginTrustExportOf({}), consentNeeds: () => runConsentNeedsOf(fx.project) });
    const { client } = await connectTo(deps, fx.readDeps())();
    const { isError, body } = await call(client, PLAN);
    expect(isError).toBe(false);
    expect(body.runId).toMatch(RUN_ID_PATTERN);
    expect(body.host).toEqual({ id: 'a', name: 'name-a' });
    expect(body.warnings).toEqual([`${TRUST_WARNING_PLUGINS}: app`]);
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.body.private).toEqual({ version: 1, projects: [] });
  });

  it('[ac:ac-zwrot-run-remote-przy-zgodzie-dla-inn] the return of run_remote with a trust for another path carries exactly one warning — the path one — and the export still goes verbatim in `private`', async () => {
    write(fx.project, '.claude4spec/plugins/acme/package.json', '{"name":"acme"}');
    await fx.pushAll('project plugin');
    // The trust was given under `old-app`; workspace.json at the base sha lists the project under `app`.
    const deps = fx.deps({
      trustExport: () => pluginTrustExportOf({ app: { path: 'old-app', trustProjectPlugins: true } }),
      consentNeeds: () => ({ plugins: true }),
    });
    const { client } = await connectTo(deps, fx.readDeps())();
    const { isError, body } = await call(client, PLAN);
    expect(isError).toBe(false);
    expect(body.warnings).toHaveLength(1);
    const [warning] = body.warnings as string[];
    expect(warning).toContain("'old-app'");
    expect(warning).toContain("'app'");
    expect(warning).not.toContain(TRUST_WARNING_PLUGINS);
    expect(stub.requests[0]!.body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'old-app' }] });
  });

  it('[entity:run-tools-run-remote] `warnings` (2.1.116 `returns`): at most two — the projects with plugins without trust, and the trust for another path', async () => {
    fx.addProject('docs');
    await fx.pushAll('add project docs');
    const deps = fx.deps({
      trustExport: () => pluginTrustExportOf({ docs: { path: 'old-docs', trustProjectPlugins: true } }),
      consentNeeds: (id) => ({ plugins: id === 'app' || id === 'docs' }),
    });
    const { client } = await connectTo(deps, fx.readDeps())();
    const { isError, body } = await call(client, PLAN);
    expect(isError).toBe(false);
    const warnings = body.warnings as string[];
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe(`${TRUST_WARNING_PLUGINS}: app`);
    expect(warnings[1]).toContain("'old-docs'");
  });

  it('[entity:run-tools-run-remote] returns { runId, host } without `warnings` when the trust of the project is exported for its path', async () => {
    write(fx.project, '.claude4spec/plugins/acme/package.json', '{"name":"acme"}');
    await fx.pushAll('project plugin');
    const deps = fx.deps({
      trustExport: () => pluginTrustExportOf({ app: { path: 'app', trustProjectPlugins: true } }),
      consentNeeds: () => runConsentNeedsOf(fx.project),
    });
    const { client } = await connectTo(deps, fx.readDeps())();
    const { isError, body } = await call(client, PLAN);
    expect(isError).toBe(false);
    expect(body).not.toHaveProperty('warnings');
    expect(Object.keys(body).sort()).toEqual(['host', 'runId']);
    expect(stub.requests[0]!.body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'app' }] });
  });
});

describe('run-tools · get_run and cancel_run (mcp-tools run-tools-get-run, run-tools-cancel-run)', () => {
  const RUN = '01jb3k9x7q2m4n5p6r8s0t1v2w';
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  it('[entity:run-tools-get-run] lists get_run with the record\'s name, description, one required string `runId` and the hints readOnlyHint false, idempotentHint and openWorldHint true', async () => {
    const { client, server } = await connectTo(fx.deps(), fx.readDeps())();
    expectToolMatchesToolRecord(server.tools.find((t) => t.name === 'get_run'), RUN_TOOL_RECORDS['run-tools-get-run']!);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'get_run')!;
    expect(listed.annotations).toEqual({ readOnlyHint: false, idempotentHint: true, openWorldHint: true });
    expect(listed.inputSchema.required).toEqual(['runId']);
    expect(Object.keys(listed.inputSchema.properties ?? {})).toEqual(['runId']);
  });

  it('[entity:run-tools-get-run] get_run returns the Run with its source and shadow; a refusal comes back as its code', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    stub.reply = () => ({ status: 200, body: { runId: RUN, hostId: 'h_a', state: 'queued', resultRef: `refs/runs/${RUN}/work`, logs: ['x'] } });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const ok = await call(client, { runId: RUN }, 'get_run');
    expect(ok.isError).toBe(false);
    expect(ok.body).toEqual({ runId: RUN, source: 'host', state: 'queued', resultRef: `refs/runs/${RUN}/work`, shadow: null, hint: null });
    const unknown = await call(client, { runId: '01jb3k9x7q2m4n5p6r8s0t1v2x' }, 'get_run');
    expect(unknown.isError).toBe(true);
    expect(unknown.body.code).toBe('RUN_UNKNOWN');
  });

  it('[entity:run-tools-get-run] get_run returns resultSha and parentRunId as the runner gives them (the record\'s `returns`), next to the shadow', async () => {
    const PARENT = '01jparent0000000000000000p';
    fx.registry.insert({ runId: RUN, hostId: 'h_a', parentRunId: PARENT });
    const sha = await fx.pushRunRecord(RUN, { runId: RUN, hostId: 'h_a', outcome: 'partial', parentRunId: PARENT, task: PLAN_TASK }, {
      'ws/app/pages/run.md': '# by the Run\n',
    });
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'partial', resultRef: `refs/runs/${RUN}/work`, resultSha: sha, parentRunId: PARENT },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ runId: RUN, source: 'host', resultSha: sha, parentRunId: PARENT });
    expect(res.body.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
  });

  it('[entity:remote-run-row] (2.2.30) get_run never carries the stage fields (`stages`, `progressAt`, `stagesStatus`), even when the host answers with a mirror', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a', progressRequested: 1 });
    const progress = { $schemaVersion: 3, id: 'wr_01', cursor: null, state: 'running', truncated: false, nodes: [] };
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'running', resultRef: `refs/runs/${RUN}/work`, progress, progressAt: '2026-12-07T10:00:00Z' },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(false);
    expect(res.body).not.toHaveProperty('stages');
    expect(res.body).not.toHaveProperty('progressAt');
    expect(res.body).not.toHaveProperty('stagesStatus');
    expect(res.body).not.toHaveProperty('progress');
  });

  /** A finished, failed Run whose runner answer carries `reason` (`c4s-runner` dto `run`). */
  async function getRunWithReason(reason: string) {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'failed', reason, resultRef: `refs/runs/${RUN}/work` },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(false);
    return res.body;
  }

  it('[ac:ac-get-run-z-powodem-environment-failed] get_run with the reason `environment-failed` carries in `reasonHint` the hint to order the Run again with a new runId', async () => {
    const body = await getRunWithReason('environment-failed');
    expect(body.reason).toBe('environment-failed');
    expect(body.reasonHint).toBe(RUN_REASON_HINTS['environment-failed']);
    // The hint (M55 `361n2mqb`): a failure of the environment on the host, the cause in the Run's log, again with a new runId.
    expect(body.reasonHint).toMatch(/environment failed on the host/);
    expect(body.reasonHint).toMatch(/log with the host's operator/);
    expect(body.reasonHint).toMatch(/again with a new runId/);
  });

  it('[ac:ac-get-run-z-powodem-reserved-subject-ni] get_run with the reason `reserved-subject` carries in `reasonHint` the hint to check the recipe\'s `c4sVersion` before ordering again', async () => {
    const body = await getRunWithReason('reserved-subject');
    expect(body.reasonHint).toBe(RUN_REASON_HINTS['reserved-subject']);
    // The hint (2.1.116, M55 `361n2mqb`): the reserved subject left no result; check `c4sVersion` and the process first, then again with a new runId.
    expect(body.reasonHint).toMatch(/subject reserved for the record commit/);
    expect(body.reasonHint).toMatch(/c4sVersion/);
    expect(body.reasonHint).toMatch(/before ordering it again with a new runId/);
    expect(body.reasonHint).not.toMatch(/agent definition/);
  });

  it('[ac:ac-get-run-remote-runu-zakonczonego-rapo] get_run of a Remote Run finished with a `failed` report gives the report\'s code (and message) on the agent\'s channel', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    const report = { outcome: 'failed', id: 'wr_01', code: 'WORKFLOW_INPUT_INVALID', message: 'no such plan', summary: 'Failed.', decisions: [], conflicts: [], commits: [] };
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'failed', reason: 'handoff-failed', task: PLAN_TASK, handoff: report },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ reason: 'handoff-failed', reasonHint: RUN_REASON_HINTS['handoff-failed'] });
    expect(res.body.handoff).toMatchObject({ code: 'WORKFLOW_INPUT_INVALID', message: 'no such plan' });
  });

  it('[ac:ac-get-run-remote-runu-anulowanego-ktore] get_run of a cancelled Remote Run whose run ended in the grace period gives `stopSignal: "cancel"` on the agent\'s channel', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'partial', stopSignal: 'cancel', task: PLAN_TASK, resultRef: `refs/runs/${RUN}/work` },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({ outcome: 'partial', stopSignal: 'cancel' });
  });

  it('[ac:ac-get-run-z-odpowiedzia-run-ktorej-mast] get_run with a `run` answer the master cannot read ends with RUN_RECORD_UNREADABLE on the agent\'s channel', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    stub.reply = () => ({ status: 200, body: { runId: RUN, hostId: 'h_a', state: 'running', task: ['plan-execution'] } });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'get_run');
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('RUN_RECORD_UNREADABLE');
  });

  it('[ac:ac-get-run-z-powodem-reserved-subject-po] get_run with the reason `reserved-subject` gives the reason verbatim, not as the general outcome', async () => {
    const body = await getRunWithReason('reserved-subject');
    // Verbatim: the runner's value is in the answer (an unknown reason would be left out — the general outcome).
    expect(body.reason).toBe('reserved-subject');
    expect(body.outcome).toBe('failed');
    expect(body).toMatchObject({ runId: RUN, source: 'host', state: 'finished', outcome: 'failed', reason: 'reserved-subject' });
  });

  it('[entity:run-tools-get-run] get_run: a reason outside the table of `361n2mqb` goes without `reasonHint`, and a reason unknown to the master goes as the general outcome, without a hint', async () => {
    const other = await getRunWithReason('agent-failed');
    expect(other.reason).toBe('agent-failed');
    expect(other).not.toHaveProperty('reasonHint');
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'failed', reason: 'quantum-flux', resultRef: `refs/runs/${RUN}/work` },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const unknown = (await call(client, { runId: RUN }, 'get_run')).body;
    expect(unknown.outcome).toBe('failed');
    expect(unknown).not.toHaveProperty('reason');
    expect(unknown).not.toHaveProperty('reasonHint');
  });

  it('[entity:run-tools-get-run] (2.1.110) the handoff contract has no `planProposals`: get_run of a Run whose handoff still carries the field reports the handoff without it — from the host and from the Run record', async () => {
    // A runner or a record from before 2.1.110 may still carry the field (`c4s-runner` dto `run-handoff`).
    const planProposals = [
      {
        projectId: 'docs',
        kind: 'create',
        title: 'Eksport do CSV',
        content: '# Eksport do CSV\n\n## Intencja\n\nUżytkownik eksportuje listę zamówień do pliku CSV.\n',
        reason: 'Wpis 6 planu `p1.md` wymaga osobnego planu dla eksportu CSV.',
      },
      {
        projectId: 'app',
        kind: 'update',
        path: 'p2.md',
        title: 'Import',
        content: '# Import\n\nCała nowa treść.\n',
        reason: 'Wpis 3 planu `p1.md` zmienia zakres planu importu.',
      },
    ];
    const handoff = {
      outcome: 'partial',
      summary: 'Wykonano wpisy 1–5 z 6; wpis 6 wstrzymany — propozycja planu „Eksport do CSV” jest w `planProposals`.',
      decisions: [],
      conflicts: [],
      commits: [],
      planProposals,
    };
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'partial', resultRef: `refs/runs/${RUN}/work`, handoff },
    });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const fromHost = await call(client, { runId: RUN }, 'get_run');
    expect(fromHost.isError).toBe(false);
    expect(fromHost.body.source).toBe('host');
    const hostHandoff = fromHost.body.handoff as Record<string, unknown>;
    expect(hostHandoff).not.toHaveProperty('planProposals');
    expect(hostHandoff).toEqual({ summary: handoff.summary, decisions: [], conflicts: [], commits: [] });

    // The same from the Run record in git, once the runner no longer knows the Run.
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'runner: run_not_found' } });
    await fx.pushRunRecord(RUN, {
      runId: RUN,
      hostId: 'h_a',
      outcome: 'partial',
      task: PLAN_TASK,
      handoff,
    });
    const fromRecord = await call(client, { runId: RUN }, 'get_run');
    expect(fromRecord.isError).toBe(false);
    expect(fromRecord.body.source).toBe('record');
    expect(fromRecord.body.handoff).not.toHaveProperty('planProposals');
    expect(fromRecord.body.handoff).toEqual({ summary: handoff.summary, decisions: [], conflicts: [], commits: [] });

    // An empty list is not reported either.
    stub.reply = () => ({
      status: 200,
      body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'done', handoff: { ...handoff, outcome: 'done', planProposals: [] } },
    });
    const none = await call(client, { runId: RUN }, 'get_run');
    expect(none.body.handoff).not.toHaveProperty('planProposals');
  });

  it('[entity:run-tools-cancel-run] lists cancel_run with the record\'s name, description, one required string `runId` and the hints destructiveHint, idempotentHint and openWorldHint true', async () => {
    const { client, server } = await connectTo(fx.deps(), fx.readDeps())();
    expectToolMatchesToolRecord(server.tools.find((t) => t.name === 'cancel_run'), RUN_TOOL_RECORDS['run-tools-cancel-run']!);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'cancel_run')!;
    expect(listed.annotations).toEqual({ destructiveHint: true, idempotentHint: true, openWorldHint: true });
    expect(listed.inputSchema.required).toEqual(['runId']);
  });

  it('[entity:run-tools-cancel-run] cancel_run posts the cancel and returns the Run with its source; a finished Run comes back unchanged', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a' });
    const finished = { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'cancelled', resultRef: `refs/runs/${RUN}/work` };
    stub.reply = () => ({ status: 200, body: finished });
    const { client } = await connectTo(fx.deps(), fx.readDeps())();
    const res = await call(client, { runId: RUN }, 'cancel_run');
    expect(res.isError).toBe(false);
    expect(stub.requests[0]).toMatchObject({ method: 'POST', url: `/runs/${RUN}/cancel` });
    expect(res.body).toEqual({ runId: RUN, source: 'host', state: 'finished', outcome: 'cancelled', resultRef: `refs/runs/${RUN}/work` });
    stub.reply = () => ({ status: 401, body: { code: 'unauthenticated', message: 'bad token' } });
    expect((await call(client, { runId: RUN }, 'cancel_run')).body.code).toBe('RUN_HOST_UNAUTHENTICATED');
  });
});

// 2.1.193 (spec-operations `get-run`, `cancel-run`): the cli reasons name an open extension, the mcp
// reasons the external consumer that orders no work on another machine.
const CHANNEL_REASONS: Record<'get_run' | 'cancel_run', { cli: string; mcp: string }> = {
  get_run: {
    cli: 'odczyt stanu z terminala nie ma jeszcze komendy: stan Remote Runu pokazuje jego strona, a komenda jest otwartym rozszerzeniem, nie wykluczeniem',
    mcp: 'konsument zewnętrzny nie zleca pracy na cudzej maszynie, więc nie ma własnych Remote Runów do odczytania',
  },
  // 2.1.111: cancel_run has the REST channel of the project window too (`post-api-runs-run-id-cancel`);
  // 2.1.124: and of the workspace Remote Runs screen (`post-api-workspace-runs-run-id-cancel`).
  cancel_run: {
    cli: 'anulowanie z terminala nie ma jeszcze komendy: operator anuluje Remote Run z ekranów Remote Runów, a komenda jest otwartym rozszerzeniem, nie wykluczeniem',
    mcp: 'konsument zewnętrzny nie zleca pracy na cudzej maszynie, więc nie ma własnych Remote Runów do anulowania',
  },
};

const READ_ROW = (nazwa: 'get_run' | 'cancel_run', tool: string, rest: string | null): OperationRecord => ({
  nazwa,
  zasieg: 'workspace',
  mediacja: 'direct',
  channels: {
    internal: { kind: 'direct' },
    cli: { kind: 'na', reason: CHANNEL_REASONS[nazwa].cli },
    mcp: { kind: 'na', reason: CHANNEL_REASONS[nazwa].mcp },
    rest: rest === null ? { kind: 'direct' } : { kind: 'na', reason: rest },
  },
  // 2.1.198 — both declare `db`: get_run writes a derived index in the workspace database (the registry row, the final state).
  efekty: ['db'],
  // 2.1.116 (M55 `92k7635u`): the two-phase cancel is `warunkowa`.
  idempotencja: nazwa === 'get_run' ? true : 'conditional',
  opisTresci: undefined,
  kodyBledow: [
    'RUN_UNKNOWN',
    'RUN_UNTRACEABLE',
    // 2.1.116: a code of `get-run` only.
    ...(nazwa === 'get_run' ? ['RUN_RECORD_UNREADABLE'] : []),
    'RUN_HOST_WITHOUT_RUNS',
    'RUN_HOST_NOT_FOUND',
    // 2.1.116 (M55 `g9939pj0`): a code of `cancel-run` only.
    ...(nazwa === 'cancel_run' ? ['RUN_HOST_PROTOCOL_MISMATCH'] : []),
    'RUN_HOST_UNAUTHENTICATED',
    'RUN_HOST_ERROR',
    'RUN_HOST_UNREACHABLE',
    'GIT_UNAVAILABLE',
  ],
  narzedzia: { internal: [tool] },
});

describe('the catalog rows get_run and cancel_run (spec-operations get-run, cancel-run)', () => {
  it('[entity:get-run] get_run: workspace, direct, internal direct rendered by run-tools.get_run, cli/mcp/rest n/a with the record\'s reasons, effect db (2.1.198), idempotent, the record\'s 9 codes (2.1.116: RUN_RECORD_UNREADABLE), rules error-code-once/echo-free/explicit-addressing', () => {
    const op = expectOperationMatchesRecord(
      READ_ROW(
        'get_run',
        'run-tools-get-run',
        'stan dla UI podaje `list_runs`, także dla jednego Remote Runu (filtr `runId`), więc osobna trasa nie miałaby konsumenta',
      ),
      RUN_TOOL_RECORDS,
    );
    expect(op.summary).toBe("Podaje zwięzły stan Remote Runu zleconego wcześniej i drogę do jego cienia na ekranie cieni workspace'u.");
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }]);
    expect(Object.keys(op.inputSchema)).toEqual(['runId']);
    expect([...op.errorCodes]).toEqual([...GET_RUN_ERROR_CODES]);
    const cancelOnly = RUN_READ_ERROR_CODES.filter((c) => c !== 'RUN_HOST_PROTOCOL_MISMATCH');
    expect([...op.errorCodes]).toEqual([...cancelOnly.slice(0, 2), 'RUN_RECORD_UNREADABLE', ...cancelOnly.slice(2)]);
  });

  it('[entity:cancel-run] cancel_run: workspace, direct, internal direct rendered by run-tools.cancel_run, rest direct (2.1.111, POST /api/runs/:runId/cancel), cli/mcp n/a with the record\'s reasons, effect db, conditionally idempotent (2.1.116), the record\'s 9 codes (2.1.116: RUN_HOST_PROTOCOL_MISMATCH), rules error-code-once/echo-free/explicit-addressing', () => {
    const op = expectOperationMatchesRecord(
      READ_ROW('cancel_run', 'run-tools-cancel-run', null),
      RUN_TOOL_RECORDS,
    );
    expect(op.summary).toBe(
      'Anuluje Remote Run zlecony wcześniej; w toku przebiegu najpierw zatrzymuje go z okresem łaski, a Remote Run zakończony zwraca bez zmian.',
    );
    expect(op.idempotent).toBe('conditional');
    expect([...op.errorCodes]).toEqual([...RUN_READ_ERROR_CODES]);
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }]);
    expect(Object.keys(op.inputSchema)).toEqual(['runId']);
  });
});

describe('the catalog row run_remote (spec-operation run-remote)', () => {
  it('[entity:run-remote] run_remote: workspace, agent-mediated, internal direct rendered by run-tools.run_remote, rest direct (POST /api/runs), 2.1.193: cli direct (c4s run-remote), mcp n/a with the record\'s reason, effect db, not idempotent, the record\'s codes (RUN_NOT_DISPATCHED in), rules error-code-once/echo-free/explicit-addressing', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'run_remote',
        zasieg: 'workspace',
        mediacja: 'agent-mediated',
        channels: {
          internal: { kind: 'direct' },
          cli: { kind: 'direct' },
          mcp: { kind: 'na', reason: 'konsument zewnętrzny nie zleca pracy na cudzej maszynie' },
          rest: { kind: 'direct' },
        },
        efekty: ['db'],
        idempotencja: false,
        opisTresci: undefined,
        kodyBledow: [
          'GIT_UNAVAILABLE',
          'RUN_NO_BRANCH',
          'RUN_WORKSPACE_WITHOUT_HOME',
          'RUN_PROJECT_OUTSIDE_HOME',
          'RUN_PROJECT_NOT_FOUND',
          'RUN_NO_HOST',
          'RUN_HOST_REQUIRED',
          'RUN_HOST_NOT_FOUND',
          'RUN_HOST_NOT_CONNECTED',
          'RUN_HOST_WITHOUT_RUNS',
          'RUN_HOST_WITHOUT_CONTINUATION',
          'RUN_PARENT_NOT_FOUND',
          'RUN_NOT_DISPATCHED',
          'RUN_PARENT_WITHOUT_RESULT',
          'RUN_PARENT_RECIPE_MODIFIED',
          'RUN_PARENT_SUPERSEDED',
          'RUN_PARENT_ARTIFACT_MISSING',
          'RUN_RECORD_UNREADABLE',
          'ANSWER_REQUIRED',
          'ANSWER_NOT_EXPECTED',
          'WORKFLOW_DONE',
          'WORKFLOW_INPUT_INVALID',
          'WORKFLOW_NOT_RELEASED',
          'RELEASE_CONTENT_UNAVAILABLE',
          'WORKFLOW_DESCRIPTION_INVALID',
          'RUN_WORKFLOW_RELEASE_NOT_PUSHED',
          'RUN_C4S_VERSION_INCOMPATIBLE',
          'INVALID_ARGS',
          'RUN_NO_UPSTREAM',
          'RUN_PUBLISH_FAILED',
          'RUN_GIT_BUSY',
          'RUN_REJECTED',
          'RUN_HOST_UNAUTHENTICATED',
          'RUN_HOST_ERROR',
          'RUN_HOST_UNREACHABLE',
          'RUN_INTERNAL',
        ],
        narzedzia: { internal: ['run-tools-run-remote'] },
      },
      RUN_TOOL_RECORDS,
    );
    expect(op.summary).toBe(
      'Zleca Remote Run: przebieg workflowu projektu Workflow z jego najnowszego wydania na hoście runnera, tak samo jak lokalnie; wraca przed końcem Remote Runu.',
    );
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }]);
    // The row's input is the tool's wire contract.
    expect(Object.keys(op.inputSchema).sort()).toEqual(RUN_TOOL_RECORDS['run-tools-run-remote']!.params.map((p) => p.name).sort());
    expect(operationClassOf(CATALOG.require('run_remote'))).toBe('runs');
  });
});

describe('job:M55 — ordering a Run from the chat and reporting it (through the run-tools server, the agent\'s channel)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  it('[job:M55] the chat agent orders the thread\'s plan with run_remote (workflow "plan-execution"), gets the runId back before the Run ends, then reports its state with get_run and stops it with cancel_run', async () => {
    let runId = '';
    stub.reply = (req) => {
      if (req.method === 'PUT') return { status: 202, body: { runId: req.url.split('/').pop(), state: 'queued' } };
      if (req.method === 'GET') return { status: 200, body: { runId, hostId: 'h_a', state: 'running' } };
      return { status: 200, body: { runId, hostId: 'h_a', state: 'finished', outcome: 'cancelled', resultRef: `refs/runs/${runId}/work` } };
    };
    const { client } = await connectTo(fx.deps(), fx.readDeps())();

    // 1. Order: the workflow `plan-execution` with the thread's plan as its artifact (2.1.116: the
    // pinned plan is no default input).
    const ordered = await call(client, PLAN);
    expect(ordered.isError).toBe(false);
    runId = ordered.body.runId as string;
    expect(runId).toMatch(RUN_ID_PATTERN);
    expect(ordered.body.host).toEqual({ id: 'a', name: 'name-a' });
    const order = stub.requests[0]!;
    expect(order).toMatchObject({ method: 'PUT', url: `/runs/${runId}` });
    expect(order.body.task).toMatchObject({ projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plans', projectId: 'app', path: 'p1.md' } });
    expect(order.body).not.toHaveProperty('agent');
    expect(order.body).not.toHaveProperty('input');
    // The master remembers on which host the Run runs.
    expect(fx.rows()).toEqual([{ run_id: runId, host_id: 'h_a' }]);

    // 2. Later, on request: the state of the ordered Run, from its host.
    const state = await call(client, { runId }, 'get_run');
    expect(state.isError).toBe(false);
    expect(state.body).toMatchObject({ runId, source: 'host', state: 'running' });
    expect(stub.requests[1]).toMatchObject({ method: 'GET', url: `/runs/${runId}` });

    // 3. On request: stop it.
    const cancelled = await call(client, { runId }, 'cancel_run');
    expect(cancelled.isError).toBe(false);
    expect(stub.requests[2]).toMatchObject({ method: 'POST', url: `/runs/${runId}/cancel` });
    expect(cancelled.body).toMatchObject({ runId, state: 'finished', outcome: 'cancelled', resultRef: `refs/runs/${runId}/work` });
  });
});

/**
 * 2.2.8 (brief §10.1; M55 `7bo43wak`, `fvmgyimv`; M77 `n9aokqj2`, `3wkpfj2n`) — the
 * call check of `run_remote`'s target parameters through the access evaluation:
 * `workflow` → `workflow:dispatch` toward the Workflow project, `projectId` →
 * `workflow-runs:dispatch` toward a Remote Run project other than the turn's.
 * The refusal is ACCESS_DENIED and comes before the start commit and the
 * registry row. The turn's row is a test row carrying `remote-runs:dispatch`.
 */
describe('run-tools · run_remote call checks on `workflow` and `projectId` (ACCESS_DENIED before the registry row)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  /** A test row with `remote-runs:dispatch` at home and both target cells toward others. */
  const ROW: RowCells = {
    self: ['*:read', 'remote-runs:dispatch'],
    others: ['workflow:dispatch', 'workflow-runs:dispatch'],
    except: [],
  };

  /** The turn's call check, as the turn handler binds it, over the project's relation `access`. */
  function admitCallOf(access: AccessConfig) {
    const reader = createCrossProjectReader({
      currentProjectId: 'app',
      currentCapabilities: projectCapabilitySet(['pages', 'entities', 'plans', 'patches']),
      currentOthers: { 'workflow:dispatch': 'pick', 'workflow-runs:dispatch': 'pick' },
      readAccess: () => access,
      workspaceProjects: () => [],
      capabilitiesOfCopy: () => null,
    });
    return (args: Readonly<Record<string, unknown>>) =>
      reader.admitOperationCall('run_remote', args, { row: ROW, modifiers: null });
  }

  function connectChecked(access: AccessConfig) {
    const server = buildRunToolsServer({ deps: fx.deps(), readDeps: fx.readDeps(), threadId: 't1', admitCall: admitCallOf(access) });
    return async () => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      await server.server.connect(serverTransport);
      await client.connect(clientTransport);
      return { client };
    };
  }

  it('[section:7bo43wak] [section:fvmgyimv] [section:3wkpfj2n] a `workflow` the relation does not connect is ACCESS_DENIED (workflow:dispatch toward the Workflow project) — no registry row, no PUT', async () => {
    const { client } = await connectChecked({})();
    const res = await call(client, PLAN);
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'workflow:dispatch', target: 'plan-execution' });
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:7bo43wak] [section:fvmgyimv] a `projectId` of another project the relation does not connect is ACCESS_DENIED (workflow-runs:dispatch) — no registry row, no PUT', async () => {
    const { client } = await connectChecked({ 'plan-execution': { allow: ['workflow:dispatch'] } })();
    const res = await call(client, { ...PLAN, projectId: 'docs' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'workflow-runs:dispatch', target: 'docs' });
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:7bo43wak] a connected Workflow project passes, and a `projectId` equal to the turn\'s project is no target — the Remote Run is ordered', async () => {
    const { client } = await connectChecked({ 'plan-execution': { allow: ['workflow:dispatch'] } })();
    const res = await call(client, { ...PLAN, projectId: 'app' });
    expect(res.isError).toBe(false);
    expect(res.body.runId).toMatch(RUN_ID_PATTERN);
    expect(stub.requests).toHaveLength(1);
  });
});
