import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUN_ID_PATTERN } from './run-id.js';
import {
  compareVersions,
  FILE_VERSION_PARAMS_MIN_C4S_VERSION,
  PROGRESS_FILE_MARKER,
  REMOTE_RUN_MIN_C4S_VERSION,
  RESULT_FILE_MARKER,
  RUN_PROGRESS_CAPABILITY,
  runHostsFromSupervisor,
  runRemote,
  RunRemoteError,
  TRUST_WARNING_PLUGINS,
  type RunRemoteDeps,
  type RunRemoteInput,
} from './run-remote.js';
import { RUN_REQUEST_KEYS } from './run-request.js';
import { runConsentNeedsOf } from './run-consent-needs.js';
import { pluginTrustExportOf } from '../workspace/trust-transfer.js';
import type { HomeProjectTrust } from '../workspace/types.js';
import { rejectShadow } from '../services/release-reject-shadow.js';
import { DomainError } from '../services/tags.js';
import {
  deadUrl,
  fixtureWorkflowSource,
  git,
  host,
  makeRunRemoteFixture,
  RunsApiStub,
  write,
  type RunRemoteFixture,
} from '../../../tests/helpers/run-remote-fixture.js';

/**
 * M55 — `run_remote` (spec-operation `run-remote`) against a real repository
 * with an upstream, the real workspace DB and a local stub of a runner's Runs
 * API.
 */

/**
 * A call from the thread `t1`; a first order without `workflow` and `artifact` is the order of the
 * plan `p1.md` by `plan-execution`. A continuation (`fromRunId`) gets no defaults — its input is the
 * parent's.
 */
const run = (deps: RunRemoteDeps, input: RunRemoteInput) =>
  runRemote(deps, {
    threadId: 't1',
    ...(input.fromRunId === undefined ? { workflow: 'plan-execution', artifact: 'p1.md' } : {}),
    ...input,
  });

/** The `task` of an order, as the runner gets it. */
const taskOf = (body: Record<string, unknown>) =>
  body.task as { version: number; projectId: string; workflow: string; artifact: { kind: string; projectId: string; path: string } };

/**
 * A first order of the brief `b1.md` of the project `spec`. 2.1.121 (M55 `ffb3rhrs`): the brief lies in
 * the Remote Run's project, named by `projectId` — there is no `inputProjectId`.
 */
const BRIEF_ORDER = { workflow: 'brief-implementation', artifact: 'b1.md', projectId: 'spec' } as const;

/** 2.1.116 (dto `remote-run-task`): the task of a brief-implementation order; 2.1.121: `artifact.projectId` equals `projectId`. */
const briefTask = (briefPath = 'b1.md', projectId = 'spec') => ({
  version: 1,
  projectId,
  workflow: 'brief-implementation',
  artifact: { kind: 'briefs', projectId, path: briefPath },
});

/** The real git of the fixture behind a plain object, with some primitives replaced. */
const wrapGit = (real: RunRemoteDeps['git'], over: Partial<RunRemoteDeps['git']> = {}): RunRemoteDeps['git'] => ({
  probeRepo: () => real.probeRepo(),
  workspaceHomePath: (h) => real.workspaceHomePath(h),
  checkPathOnUpstream: (p) => real.checkPathOnUpstream(p),
  commitProject: (o) => real.commitProject(o),
  showFile: (s, a, r) => real.showFile(s, a, r),
  fetch: () => real.fetch(),
  shadowTip: (id, r) => real.shadowTip(id, r),
  resolveShadow: (id, r, o) => real.resolveShadow(id, r, o),
  upstreamRemoteUrl: () => real.upstreamRemoteUrl(),
  publishBranch: () => real.publishBranch(),
  upstreamTip: () => real.upstreamTip(),
  isAncestor: (a, d) => real.isAncestor(a, d),
  ...over,
});

/** A commit in the fixture's repository, not pushed; returns the new HEAD. */
async function commitLocally(fx: RunRemoteFixture, rel: string, content: string): Promise<string> {
  write(fx.repo, rel, content);
  await git(['add', '--', rel], fx.repo);
  await git(['commit', '-m', `local: ${rel}`], fx.repo);
  return git(['rev-parse', 'HEAD'], fx.repo);
}

async function refusal(p: Promise<unknown>): Promise<RunRemoteError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(RunRemoteError);
    return err as RunRemoteError;
  }
  throw new Error('expected a refusal');
}

describe('run_remote (M55)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let url: string;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    url = await stub.listen();
    fx.hosts.push(host('a', url));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const put = () => {
    expect(stub.requests).toHaveLength(1);
    return stub.requests[0]!;
  };

  it('ac-run-remote-zwraca-runid-i-host-przed: returns { runId, host } as soon as the host accepts the order, before the Run starts', async () => {
    // The host only queues the order (`202`, state `queued`): nothing has run yet.
    const result = await run(fx.deps(), {});
    const req = put();
    expect(req.method).toBe('PUT');
    expect(req.url).toBe(`/runs/${result.runId}`);
    expect(req.authorization).toBe('Bearer c4sr_token_a');
    expect(result).toEqual({ runId: result.runId, host: { id: 'a', name: 'name-a' } });
    expect(result.unconfirmed).toBeUndefined();
    expect(fx.rows()).toEqual([{ run_id: result.runId, host_id: 'h_a' }]);
  });

  it('ac-dwa-wywolania-run-remote-daja-dwa-roz: two calls give two different runIds, each a lower-case ULID', async () => {
    const first = await run(fx.deps(), {});
    const second = await run(fx.deps(), {});
    expect(first.runId).not.toBe(second.runId);
    for (const id of [first.runId, second.runId]) {
      expect(id).toMatch(RUN_ID_PATTERN);
      expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/);
    }
    expect(stub.requests.map((r) => r.url)).toEqual([`/runs/${first.runId}`, `/runs/${second.runId}`]);
  });

  it('[ac:ac-sciezka-planu-w-zleceniu-jest-wzgledn] the plan path in the order\'s task is relative to the plans directory of the artifact\'s project — the file name, not recomputed', async () => {
    const result = await run(fx.deps(), {});
    const { body } = put();
    const task = body.task as { projectId: string; workflow: string; artifact: { kind: string; projectId: string; path: string } };
    expect(task.artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p1.md' });
    // Not repository- or home-relative (ws/app/plans/p1.md, app/plans/p1.md).
    expect(body.home).toBe('ws');
    // <plans directory of the project>/<artifact.path> is the plan file.
    expect(fs.existsSync(path.join(fx.plansDir, task.artifact.path))).toBe(true);
    expect(fs.existsSync(path.join(fx.repo, body.home as string, task.artifact.path))).toBe(false);
    expect(fx.fullRow(result.runId)).toMatchObject({ artifact_path: 'p1.md' });

    // A plan of another project: relative to THAT project's plans directory.
    const docs = fx.addProject('docs');
    await fx.pushAll('add project docs');
    stub.requests.length = 0;
    await run(fx.deps(), { projectId: 'docs' });
    expect((put().body.task as { artifact: unknown }).artifact).toEqual({ kind: 'plans', projectId: 'docs', path: 'p1.md' });
    expect(fs.existsSync(path.join(docs.plansDir, 'p1.md'))).toBe(true);
  });

  it('[ac:ac-zlecenie-z-planem-przypietym-do-watku] the plan pinned to the thread is no default input (2.1.116): without `workflow` and `artifact` the order is INVALID_ARGS; named as the artifact it carries the projectId of the thread\'s project', async () => {
    for (const input of [{}, { projectId: 'app' }]) {
      const err = await refusal(runRemote(fx.deps(), { threadId: 't1', ...input }));
      expect(err.code, JSON.stringify(input)).toBe('INVALID_ARGS');
    }
    expect(stub.requests).toHaveLength(0);
    await run(fx.deps(), {});
    expect(put().body.task).toMatchObject({ projectId: 'app', artifact: { kind: 'plans', projectId: 'app', path: 'p1.md' } });
  });

  it('[ac:ac-zlecenie-z-promptem-bez-parametru-pro] [ac:ac-run-remote-z-parametrem-prompt-konczy] [ac:ac-run-remote-z-wejsciem-prompt-bez-para] a call with `prompt` or `planPath` — with or without a workflow — ends with INVALID_ARGS before the registry row and the PUT', async () => {
    for (const input of [{ prompt: 'Tidy the glossary.' }, { planPath: 'p1.md' }, { prompt: 'x', workflow: undefined, artifact: undefined }]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code, JSON.stringify(input)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  /**
   * 2.1.116 (M55 `lejky9ov`, `4nq84ypu`, `e9ce6072`) — the order: `command` (argv of `c4s
   * run-workflow`), `task` and `private`, in the closed shape.
   */
  describe('2.1.116 — the order: command, task and private', () => {
    it('[section:4nq84ypu] [section:gwi3zty5] [ac:ac-zlecenie-remote-runu-niesie-w-task-na] the first order carries `command` `c4s run-workflow <workflowProject> <artifact> --release-sha <sha> --wait --project <projectId> --handoff {{resultFile}}` and the task with the Workflow project\'s id and the resolved artifact', async () => {
      await run(fx.deps(), {});
      const { body } = put();
      expect(body.command).toEqual([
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
      expect(body.task).toEqual({ version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plans', projectId: 'app', path: 'p1.md' } });
    });

    it('[ac:ac-argv-pierwszego-zlecenia-do-hosta-z-r] [section:4lg02grk] 2.2.30: the first order to a host with `run-progress` carries `--progress-file {{progressFile}}` after `--handoff {{resultFile}}`; the registry row has progress_requested 1', async () => {
      expect(RUN_PROGRESS_CAPABILITY).toBe('run-progress');
      expect(PROGRESS_FILE_MARKER).toBe('{{progressFile}}');
      fx.hosts[0] = host('a', url, { capabilities: ['runs', RUN_PROGRESS_CAPABILITY] });
      const result = await run(fx.deps(), {});
      expect(put().body.command).toEqual([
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
        '--progress-file',
        PROGRESS_FILE_MARKER,
      ]);
      expect(fx.registry.get(result.runId)!.progressRequested).toBe(1);
    });

    it('[ac:ac-argv-pierwszego-zlecenia-do-hosta-bez] [section:4lg02grk] 2.2.30: the first order to a host without `run-progress` carries no `--progress-file` and no `{{progressFile}}` — no refusal; the registry row has progress_requested 0', async () => {
      const result = await run(fx.deps(), {});
      const command = put().body.command as string[];
      expect(command).not.toContain('--progress-file');
      expect(command.some((a) => a.includes(PROGRESS_FILE_MARKER))).toBe(false);
      expect(command.slice(-2)).toEqual(['--handoff', RESULT_FILE_MARKER]);
      expect(fx.registry.get(result.runId)!.progressRequested).toBe(0);
    });

    it('[ac:ac-zlecenie-remote-runu-z-new-niesie-new] `new` goes to the command as `--new`; 2.1.121: no `--input-project` — the artifact lies in the project of `--project`', async () => {
      fx.addSpecProject('spec');
      await fx.pushAll('add specification project spec with brief b1.md');
      await run(fx.deps(), { ...BRIEF_ORDER, new: true });
      expect(put().body.command).toEqual([
        'c4s',
        'run-workflow',
        'brief-implementation',
        'b1.md',
        '--release-sha',
        fx.markerSha,
        '--new',
        '--wait',
        '--project',
        'spec',
        '--handoff',
        RESULT_FILE_MARKER,
      ]);
      stub.requests.length = 0;
      await run(fx.deps(), { new: false });
      expect(put().body.command).not.toContain('--new');
    });

    it('[section:e9ce6072] the order carries only the keys of the closed shape — no agent, input, notes, model or c4sTrust', async () => {
      await run(fx.deps(), { timeoutMinutes: 30 });
      const { body } = put();
      expect(Object.keys(body).sort()).toEqual(['baseSha', 'command', 'home', 'private', 'repo', 'task', 'timeoutMinutes']);
      for (const key of Object.keys(body)) expect(RUN_REQUEST_KEYS as readonly string[]).toContain(key);
    });

    it('[ac:ac-zlecenie-remote-runu-niesie-w-private] `private` is the trust export of the workspace home, verbatim — every project with a trust on this machine, whatever the workflow', async () => {
      fx.addProject('docs');
      await fx.pushAll('add project docs');
      const projectTrust: Record<string, HomeProjectTrust> = {
        app: { path: 'app', trustProjectPlugins: true },
        docs: { path: 'docs', trustProjectPlugins: true },
        other: { path: 'other', trustProjectPlugins: false },
      };
      const deps = fx.deps({ trustExport: () => pluginTrustExportOf(projectTrust) });
      const result = await run(deps, {});
      expect(put().body.private).toEqual({
        version: 1,
        projects: [
          { projectId: 'app', path: 'app' },
          { projectId: 'docs', path: 'docs' },
        ],
      });
      expect(result.warnings).toBeUndefined();
      // The trust goes neither to the task nor to the registry row.
      expect(JSON.stringify(put().body.task)).not.toContain('trust');
      expect(Object.keys(fx.fullRow(result.runId)!).join(',')).not.toMatch(/trust/);
    });

    it('[ac:ac-zlecenie-remote-runu-nie-niesie-zaufa] without any trust on this machine `private` is still sent — the export with an empty list', async () => {
      await run(fx.deps(), {});
      expect(put().body.private).toEqual({ version: 1, projects: [] });
    });

    it('[ac:ac-bez-parametru-timeout-zlecenie-nie-ni] without `timeoutMinutes` the order carries no time limit — for every workflow; a given value passes unchanged', async () => {
      fx.addSpecProject('spec');
      await fx.pushAll('add specification project spec with brief b1.md');
      for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
        stub.requests.length = 0;
        await run(fx.deps(), input);
        expect(put().body, JSON.stringify(input)).not.toHaveProperty('timeoutMinutes');
      }
      stub.requests.length = 0;
      await run(fx.deps(), { timeoutMinutes: 45 });
      expect(put().body.timeoutMinutes).toBe(45);
    });
  });

  describe('2.1.73 — the registry row carries the ordering thread and the plan (database-table remote-run)', () => {
    it('[ac:ac-wiersz-rejestru-runu-zleconego-run-re] the row of a Run ordered by run_remote from a thread points at that thread and its project', async () => {
      const result = await run(fx.deps(), { threadId: 't-caller' });
      expect(fx.fullRow(result.runId)).toMatchObject({ thread_id: 't-caller', thread_project_id: 'app' });
      // A brief keeps the pair just the same (2.1.116: any workflow, ordered from a thread).
      fx.addSpecProject('spec');
      await fx.pushAll('add specification project spec with brief b1.md');
      const brief = await run(fx.deps(), { ...BRIEF_ORDER, threadId: 't-other' });
      expect(fx.fullRow(brief.runId)).toMatchObject({ thread_id: 't-other', thread_project_id: 'app' });
    });

    it('[ac:ac-wiersz-rejestru-runu-zleconego-z-plan] the row of a Run ordered with a plan carries the Run\'s project (step 4) and the input\'s plan path — also when the project differs from the thread\'s', async () => {
      const own = await run(fx.deps(), {});
      expect(fx.fullRow(own.runId)).toEqual({
        run_id: own.runId,
        host_id: 'h_a',
        parent_run_id: null,
        thread_id: 't1',
        thread_project_id: 'app',
        project_id: 'app',
        workflow: 'plan-execution',
        artifact_kind: 'plans',
        artifact_project_id: 'app',
        artifact_path: 'p1.md',
        resume_id: null,
        task_version: 1,
      });

      fx.addProject('docs');
      await fx.pushAll('add project docs');
      const other = await run(fx.deps(), { projectId: 'docs' });
      expect(fx.fullRow(other.runId)).toMatchObject({
        thread_id: 't1',
        thread_project_id: 'app',
        project_id: 'docs',
        artifact_kind: 'plans',
        artifact_project_id: 'docs',
        artifact_path: 'p1.md',
      });
    });

    it('[ac:ac-wiersz-rejestru-runu-zleconego-z-prom] a prompt orders no Remote Run (2.1.116): no row is written for it', async () => {
      expect((await refusal(run(fx.deps(), { prompt: 'Tidy the glossary.' }))).code).toBe('INVALID_ARGS');
      expect(fx.rows()).toEqual([]);
    });
  });

  it('[ac:ac-run-remote-z-projectid-spoza-workspac] a projectId outside the workspace ends with RUN_PROJECT_NOT_FOUND — with a plan and with a brief — and leaves no row and no PUT', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    for (const input of [{ projectId: 'ghost' }, { ...BRIEF_ORDER, projectId: 'ghost' }]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code).toBe('RUN_PROJECT_NOT_FOUND');
      expect(err.message).toContain('ghost');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-remote-runu-z-wejsciem-ktore] an input the workflow engine does not resolve ends with WORKFLOW_INPUT_INVALID — before the publication, the registry row and the PUT', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    // An unpushed artifact: a refusal must come before its publication.
    write(fx.plansDir, 'p1.md', '---\ntype: plan\ntitle: P1\n---\n# P1 — edited\n');
    const before = await fx.upstreamTip();
    const headBefore = await git(['rev-parse', 'HEAD'], fx.repo);
    const inputs: RunRemoteInput[] = [
      // A name outside the workflow registry.
      { workflow: 'no-such-workflow' },
      // An artifact off the declaration's `Wejście`: not a markdown file, a path leaving the root.
      { artifact: 'p1.txt' },
      { artifact: '../p1.md' },
      // 2.1.121: the brief is looked for in the Remote Run's project — `app` has no brief b1.md.
      { workflow: 'brief-implementation', artifact: 'b1.md' },
      // A resolved input whose file is not in the root of its kind.
      { artifact: 'nope.md' },
      { ...BRIEF_ORDER, artifact: 'nope.md' },
    ];
    for (const input of inputs) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code, JSON.stringify(input)).toBe('WORKFLOW_INPUT_INVALID');
    }
    expect(await fx.upstreamTip()).toBe(before);
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(headBefore);
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('a first order without a workflow or an artifact, with an empty one, with `agent`, with `instruction`, or with an artifact carrying `{{resultFile}}` ends with INVALID_ARGS — no row, no PUT', async () => {
    const inputs: RunRemoteInput[] = [
      { workflow: undefined },
      { artifact: undefined },
      { workflow: '' },
      { artifact: ' ' },
      // 2.1.121 (`ffb3rhrs`): `inputProjectId` is no field of any order.
      { inputProjectId: 'spec' },
      { inputProjectId: '' },
      { agent: 'plan-execution' },
      { instruction: 'x' },
      { artifact: 'p{{resultFile}}.md' },
    ];
    for (const input of inputs) {
      expect((await refusal(run(fx.deps(), input))).code, JSON.stringify(input)).toBe('INVALID_ARGS');
    }
    // A continuation takes its input from the parent's record.
    for (const field of ['workflow', 'artifact', 'inputProjectId', 'projectId'] as const) {
      const err = await refusal(runRemote(fx.deps(), { threadId: 't1', fromRunId: '01jb3k9x7q2m4n5p6r8s0t1v2w', [field]: 'x' }));
      expect(err.code, field).toBe('INVALID_ARGS');
    }
    // 2.1.116: `new` is no field of a continuation; an instruction carrying the result-file marker is refused.
    for (const extra of [{ new: true }, { instruction: `answer ${RESULT_FILE_MARKER}` }]) {
      const err = await refusal(runRemote(fx.deps(), { threadId: 't1', fromRunId: '01jb3k9x7q2m4n5p6r8s0t1v2w', ...extra }));
      expect(err.code, JSON.stringify(extra)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-sha-bazy-w-zleceniu-rowna-sie-sha-tip] the base sha in an order without fromRunId equals the upstream tip — also when the upstream moved past the local HEAD', async () => {
    const remoteTip = await fx.pushFromOtherClone('ws/app/pages/other.md', '# other\n');
    const localHead = await git(['rev-parse', 'HEAD'], fx.repo);
    expect(remoteTip).not.toBe(localHead);

    await run(fx.deps(), {});
    const { body } = put();
    expect(body.baseSha).toBe(remoteTip);
    expect(body.baseSha).toBe(await fx.upstreamTip());
    // `repo` is the upstream's remote, computed by the master.
    expect(body.repo).toBe(fx.bare);
    // Without fromRunId the order is no continuation.
    expect(body).not.toHaveProperty('continuation');
  });

  it('[ac:ac-niewypchniety-plan-jest-publikowany-p] 2.1.121: an artifact file that is not pushed — a plan — enters the start commit of the whole project, pushed before the order is sent', async () => {
    write(fx.plansDir, 'p1.md', '---\ntype: plan\ntitle: P1\n---\n# P1 — edited\n');
    write(fx.project, 'pages/index.md', '# index — local edit of the same project\n');
    let tipAtPut: string | null = null;
    const reply = stub.reply;
    stub.reply = (req) => {
      tipAtPut = req.body.baseSha as string;
      return reply(req);
    };

    await run(fx.deps(), {});

    const tip = await fx.upstreamTip();
    expect(await git(['log', '-1', '--format=%(trailers:key=C4s-Step,valueonly)', tip], fx.bare)).toBe('start');
    const files = (await git(['show', '--name-only', '--format=', tip], fx.bare)).split('\n');
    expect(files).toContain('ws/app/plans/p1.md');
    expect(files).toContain('ws/app/pages/index.md');
    expect(await git(['show', `${tip}:ws/app/plans/p1.md`], fx.bare)).toContain('# P1 — edited');
    // The order went out after the start commit, on top of it.
    expect(tipAtPut).toBe(tip);
  });

  it('2.1.121: the start commit carries the start trailers with the run id of the declaration', async () => {
    write(fx.plansDir, 'p1.md', '# P1 — edited\n');
    const deps = fx.deps();
    const realGit = deps.git;
    const commitProject = vi.fn((o: { subject: string; body?: string; trailers: Record<string, string> }) => realGit.commitProject(o));
    const git2 = wrapGit(realGit, { commitProject });
    await run({ ...deps, git: git2 }, {});
    expect(commitProject).toHaveBeenCalledTimes(1);
    expect(commitProject.mock.calls[0]![0].trailers['C4s-Step']).toBe('start');
    expect(commitProject.mock.calls[0]![0].trailers['C4s-Workflow-Run']).toEqual(expect.any(String));
  });

  it('[section:co15xdon] [section:1rjdg8u6] 2.1.122: the run id of the start trailers follows the rule of a new run\'s id of the local start — the input\'s file name; with `new` the first free `-2`, `-3` among the project\'s run files', async () => {
    const runsDir = path.join(fx.project, '.claude4spec', 'workflow-runs');
    const base = fx.deps();
    const realGit = base.git;
    const commitProject = vi.fn((o: { subject: string; body?: string; trailers: Record<string, string> }) => realGit.commitProject(o));
    const deps: RunRemoteDeps = {
      ...base,
      git: wrapGit(realGit, { commitProject }),
      projects: () => base.projects().map((p) => (p.id === 'app' ? { ...p, workflowRunsRoot: runsDir } : p)),
    };
    const runIdOfCall = (n: number) => commitProject.mock.calls[n]![0].trailers['C4s-Workflow-Run'];

    // No run of the input yet: the file name without its extension, with or without `new`.
    write(fx.plansDir, 'p1.md', '# P1 — edit 1\n');
    await run(deps, { new: true });
    expect(runIdOfCall(0)).toBe('p1');

    // A run `p1` exists: without `new` the order resumes it — the same id.
    write(runsDir, 'p1.json', '{}\n');
    write(fx.plansDir, 'p1.md', '# P1 — edit 2\n');
    await run(deps, {});
    expect(runIdOfCall(1)).toBe('p1');

    // With `new`: the first free suffix, as `c4s run-workflow --new` on the runner gives it.
    write(fx.plansDir, 'p1.md', '# P1 — edit 3\n');
    await run(deps, { new: true });
    expect(runIdOfCall(2)).toBe('p1-2');

    write(runsDir, 'p1-2.json', '{}\n');
    write(fx.plansDir, 'p1.md', '# P1 — edit 4\n');
    await run(deps, { new: true });
    expect(runIdOfCall(3)).toBe('p1-3');
  });

  it('[ac:ac-plik-planu-rozny-na-head-i-upstreamie] 2.1.111: a plan file still different on HEAD and the upstream after the publication is no refusal — the path check only gives the base sha (the upstream tip) and the remote', async () => {
    write(fx.plansDir, 'p1.md', '# P1 — edited\n');
    const deps = fx.deps();
    // A start commit that takes nothing and a push that reports success leave the upstream behind: the check sees `path-dirty`.
    const git2 = wrapGit(deps.git, {
      commitProject: async () => ({ status: 'nothing-to-commit' }),
      publishBranch: async () => ({ status: 'published', sha: 'f'.repeat(40), branch: 'main' }),
    });
    expect((await deps.git.checkPathOnUpstream('ws/app/plans/p1.md')).status).toBe('path-dirty');
    const result = await run({ ...deps, git: git2 }, {});
    const { body } = put();
    expect(body.baseSha).toBe(await fx.upstreamTip());
    expect(body.repo).toBe(fx.bare);
    expect((body.task as { artifact: unknown }).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p1.md' });
    expect(fx.rows()).toEqual([{ run_id: result.runId, host_id: 'h_a' }]);
  });

  it('[ac:ac-plik-planu-rozny-na-head-i-upstreamie] 2.1.111: a plan reported `path-differs` after the publication is no refusal either', async () => {
    const deps = fx.deps();
    const git2 = wrapGit(deps.git, { checkPathOnUpstream: async () => ({ status: 'path-differs' }) });
    await run({ ...deps, git: git2 }, {});
    expect(put().body.baseSha).toBe(await fx.upstreamTip());
  });

  it('2.1.121: an uncommitted (untracked) artifact — a plan — orders the Remote Run: the start commit takes the whole project and is pushed before the order', async () => {
    write(fx.plansDir, 'p3.md', '---\ntype: plan\ntitle: P3\n---\n# P3 — new\n');
    write(fx.project, 'pages/index.md', '# index — local edit of the same project\n');
    expect(await git(['status', '--porcelain'], fx.repo)).toContain('ws/app/plans/p3.md');
    await run(fx.deps(), { artifact: 'p3.md' });
    const tip = await fx.upstreamTip();
    expect((await git(['show', '--name-only', '--format=', tip], fx.bare)).split('\n')).toContain('ws/app/plans/p3.md');
    expect(put().body.baseSha).toBe(tip);
    expect((put().body.task as { artifact: unknown }).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p3.md' });
    expect(put().body.command).toContain('p3.md');
    expect(await git(['status', '--porcelain'], fx.repo)).not.toContain('ws/app/plans/p3.md');
    expect(await git(['status', '--porcelain'], fx.repo)).not.toContain('ws/app/pages/index.md');
  });

  it('[ac:ac-zlecenie-runu-z-definicja-komenda-nie] 2.1.116: no order names an agent definition — neither a plan-execution nor a brief-implementation one carries `agent`; without the timeout parameter neither carries `timeoutMinutes`', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
      stub.requests.length = 0;
      await run(fx.deps(), input);
      const { body } = put();
      expect(body, JSON.stringify(input)).not.toHaveProperty('agent');
      expect(body, JSON.stringify(input)).not.toHaveProperty('input');
      expect(body, JSON.stringify(input)).not.toHaveProperty('timeoutMinutes');
    }
  });

  /**
   * 2.1.121 (M55 `ffb3rhrs`, `co15xdon`, `e9ce6072`) — a Remote Run of another project than the
   * thread's (`projectId`): its artifact lies in that project (`artifact.projectId` equals
   * `projectId`), the start commit takes that whole project, and the current branch is pushed
   * before every first order (M28 `qq85qs6g`).
   */
  describe('2.1.121 — a Remote Run of another project: its artifact, its start commit and the push', () => {
    const BRIEF = BRIEF_ORDER;
    beforeEach(async () => {
      fx.addSpecProject('spec');
      await fx.pushAll('add specification project spec with brief b1.md');
    });

    it('[ac:ac-zadanie-remote-runu-niesie-artifact-p] [entity:remote-run-task] a brief order carries `artifact.projectId` equal to `projectId` — the Remote Run\'s project — and runs brief-implementation', async () => {
      // The window that orders a brief has no thread.
      const result = await runRemote(fx.deps(), { ...BRIEF, host: 'a', threadId: null });
      const { body } = put();
      expect(body.task).toEqual(briefTask());
      expect(taskOf(body).artifact.projectId).toBe(taskOf(body).projectId);
      expect(body.command).not.toContain('--input-project');
      expect(body).not.toHaveProperty('agent');
      expect(body).not.toHaveProperty('timeoutMinutes');
      // The base is the upstream tip, with the brief on it.
      expect(body.baseSha).toBe(await fx.upstreamTip());
      expect(body).not.toHaveProperty('continuation');
      // The registry row: the brief pair, no thread, no plan.
      expect(fx.registry.get(result.runId)).toMatchObject({ parentRunId: null, artifactKind: 'brief', artifactProjectId: 'spec', artifactPath: 'b1.md' });
      expect(fx.fullRow(result.runId)).toMatchObject({ thread_id: null, thread_project_id: null, project_id: 'spec', workflow: 'brief-implementation' });
    });

    it('[ac:ac-zadanie-remote-runu-niesie-artifact-p] the artifact is looked for in the Remote Run\'s project only — a brief of another project is no input of this one', async () => {
      // `app` (the thread's project, the default `projectId`) has no brief b1.md; `spec` has.
      const err = await refusal(run(fx.deps(), { workflow: 'brief-implementation', artifact: 'b1.md' }));
      expect(err.code).toBe('WORKFLOW_INPUT_INVALID');
      expect(err.message).toContain("project 'app'");
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
    });

    it('[ac:ac-zlecenie-bez-fromrunid-z-niezacommito] [ac:ac-commit-startu-zlecenia-bez-fromrunid] [ac:ac-commit-startu-przed-zleceniem-nie-nie] 2.1.121: the start commit takes the uncommitted files of the Remote Run\'s project — not those of another project of the repository — and is on the upstream before the order', async () => {
      // An uncommitted brief b2 and an edited, uncommitted brief b1 of the Remote Run's project.
      write(path.join(fx.home, 'spec/.claude4spec/briefs'), 'b2.md', '---\ntype: brief\n---\n# Brief b2\n');
      write(path.join(fx.home, 'spec/.claude4spec/briefs'), 'b1.md', '---\ntype: brief\n---\n# Brief b1 — edited, uncommitted\n');
      // An uncommitted file in a root of another project of the repository (the thread's).
      write(fx.project, 'pages/index.md', '# index — local edit of another project\n');
      let tipAtPut: string | null = null;
      const reply = stub.reply;
      stub.reply = (req) => {
        tipAtPut = req.body.baseSha as string;
        return reply(req);
      };

      const result = await runRemote(fx.deps(), { ...BRIEF, artifact: 'b2.md', host: 'a', threadId: null });

      const tip = await fx.upstreamTip();
      expect(await git(['log', '-1', '--format=%(trailers:key=C4s-Step,valueonly)', tip], fx.bare)).toBe('start');
      expect((await git(['show', '--name-only', '--format=', tip], fx.bare)).split('\n').sort()).toEqual([
        'ws/spec/.claude4spec/briefs/b1.md',
        'ws/spec/.claude4spec/briefs/b2.md',
      ]);
      expect(await git(['show', `${tip}:ws/spec/.claude4spec/briefs/b2.md`], fx.bare)).toContain('# Brief b2');
      // The order went out after the commit was on the upstream, on top of it.
      expect(tipAtPut).toBe(tip);
      expect(put().body.task).toEqual(briefTask('b2.md'));
      expect(fx.registry.get(result.runId)).toMatchObject({ artifactKind: 'brief', artifactProjectId: 'spec', artifactPath: 'b2.md' });
      // The uncommitted file of the other project stays uncommitted.
      expect(await git(['status', '--porcelain'], fx.repo)).toContain('ws/app/pages/index.md');
    });

    it('[ac:ac-commit-startu-zlecenia-bez-fromrunid] a clean Remote Run project makes no start commit; the order still goes out on the upstream tip', async () => {
      const before = await fx.upstreamTip();
      await run(fx.deps(), { ...BRIEF });
      expect(await fx.upstreamTip()).toBe(before);
      expect(put().body.baseSha).toBe(before);
    });

    it('2.1.121: a Remote Run project without a git service in this process is refused before the commit and the push — no row, no PUT', async () => {
      const before = await fx.upstreamTip();
      const deps = fx.deps();
      const err = await refusal(run({ ...deps, projectGit: () => null }, { ...BRIEF }));
      expect(err.code).toBe('RUN_PUBLISH_FAILED');
      expect(err.message).toContain("project 'spec'");
      expect(await fx.upstreamTip()).toBe(before);
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
    });

    it('[ac:ac-m55-brief-codebase-z-upstreamem-zwraca-runid] a brief order from a Codebase project in a repository with an upstream returns a runId and the host', async () => {
      const result = await runRemote(fx.deps(), { ...BRIEF, host: 'a', threadId: null });
      expect(result.runId).toMatch(RUN_ID_PATTERN);
      expect(result.host).toEqual({ id: 'a', name: 'name-a' });
      expect(put().url).toBe(`/runs/${result.runId}`);
    });

    it('an unknown Remote Run project ends with RUN_PROJECT_NOT_FOUND, a brief not in it with WORKFLOW_INPUT_INVALID — no row, no PUT', async () => {
      expect((await refusal(run(fx.deps(), { ...BRIEF, artifact: 'nope.md' }))).code).toBe('WORKFLOW_INPUT_INVALID');
      // A path leaving the briefs directory is no brief of the project.
      expect((await refusal(run(fx.deps(), { ...BRIEF, artifact: '../../../app/plans/p1.md' }))).code).toBe('WORKFLOW_INPUT_INVALID');
      expect((await refusal(run(fx.deps(), { ...BRIEF, projectId: 'ghost' }))).code).toBe('RUN_PROJECT_NOT_FOUND');
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
    });

    it('[entity:run-remote] brief-implementation is ordered on the agent\'s channel like any workflow — no parent needed; the row carries the calling thread', async () => {
      const result = await run(fx.deps(), { ...BRIEF });
      expect(put().body.task).toEqual(briefTask());
      expect(fx.fullRow(result.runId)).toMatchObject({ thread_id: 't1', thread_project_id: 'app', project_id: 'spec', workflow: 'brief-implementation', artifact_kind: 'briefs' });
    });

    it('[ac:ac-narzedzie-run-remote-z-agent-brief-im] `agent: brief-implementation` without fromRunId (and without a brief) ends with INVALID_ARGS — no push, no row, no PUT', async () => {
      // 2.1.116: a first order names no agent definition at all — its workflow is `workflow`.
      const commitProject = vi.spyOn(fx.git, 'commitProject');
      for (const input of [{ agent: 'brief-implementation' }, { ...BRIEF, agent: 'brief-implementation' }] as RunRemoteInput[]) {
        const err = await refusal(run(fx.deps(), input));
        expect(err.code).toBe('INVALID_ARGS');
        expect(err.message).toContain('`agent`');
      }
      expect(commitProject).not.toHaveBeenCalled();
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
    });

    it('a brief order pushes the current branch as well, and its base is the pushed tip', async () => {
      const head = await commitLocally(fx, 'ws/app/pages/local.md', '# local\n');
      await run(fx.deps(), { ...BRIEF });
      expect(await fx.upstreamTip()).toBe(head);
      expect(put().body.baseSha).toBe(head);
    });

    it('a plan order pushes the current branch also when the plan itself is already pushed', async () => {
      const head = await commitLocally(fx, 'ws/app/pages/local.md', '# local\n');
      await run(fx.deps(), {});
      expect(await fx.upstreamTip()).toBe(head);
      expect(put().body.baseSha).toBe(head);
    });

    it('[ac:ac-odrzucony-push-biezacej-galezi-przed] a rejected push of the current branch ends with RUN_PUBLISH_FAILED before the registry row — for a brief and a plan; the local commit stays ahead', async () => {
      const remoteTip = await fx.pushFromOtherClone('ws/app/pages/other.md', '# other\n');
      const head = await commitLocally(fx, 'ws/app/pages/local.md', '# local\n');
      for (const input of [{ ...BRIEF }, {}] as RunRemoteInput[]) {
        const err = await refusal(run(fx.deps(), input));
        expect(err.code, JSON.stringify(input)).toBe('RUN_PUBLISH_FAILED');
      }
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
      // No sync: the local commit stays, the upstream is untouched.
      expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(head);
      expect(await fx.upstreamTip()).toBe(remoteTip);
    });

    it('step 3 maps the push results: skipped → RUN_NO_BRANCH (a repository is detected), no-upstream → RUN_NO_UPSTREAM, busy → RUN_GIT_BUSY, error → RUN_PUBLISH_FAILED', async () => {
      const cases: Array<[Awaited<ReturnType<RunRemoteDeps['git']['publishBranch']>>, string]> = [
        [{ status: 'skipped' }, 'RUN_NO_BRANCH'],
        [{ status: 'no-upstream' }, 'RUN_NO_UPSTREAM'],
        [{ status: 'busy' }, 'RUN_GIT_BUSY'],
        [
          { status: 'error', message: 'rejected (non-fast-forward)', recovery: { reason: 'pull first' } } as unknown as Awaited<
            ReturnType<RunRemoteDeps['git']['publishBranch']>
          >,
          'RUN_PUBLISH_FAILED',
        ],
      ];
      for (const [result, code] of cases) {
        const deps = fx.deps();
        const git2 = wrapGit(deps.git, { publishBranch: async () => result });
        for (const input of [{ ...BRIEF }, {}] as RunRemoteInput[]) {
          expect((await refusal(run({ ...deps, git: git2 }, input))).code).toBe(code);
        }
      }
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
    });
  });

  // 2.1.111 (M55 `e9ce6072`): `git.enabled` is no gate — git is unavailable
  // when no repository is detected (`probeRepo()` gives null).
  it('[ac:ac-m55-brak-repozytorium-git-unavailable] [ac:ac-git-enabled-false-konczy-sie-git-unav] no detected repository ends with GIT_UNAVAILABLE — for a plan and a brief; no publication, no row, no PUT', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    const deps = fx.deps();
    const commitProject = vi.fn(deps.git.commitProject.bind(deps.git));
    const publishBranch = vi.fn(deps.git.publishBranch.bind(deps.git));
    const noRepo = wrapGit(deps.git, { probeRepo: async () => null, commitProject, publishBranch });
    for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
      const err = await refusal(run({ ...deps, git: noRepo }, input));
      expect(err.code, JSON.stringify(input)).toBe('GIT_UNAVAILABLE');
    }
    expect(commitProject).not.toHaveBeenCalled();
    expect(publishBranch).not.toHaveBeenCalled();
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('a repository gone between the conditions and the push (M28 skipped, no repository probed) ends with GIT_UNAVAILABLE', async () => {
    const deps = fx.deps();
    let probes = 0;
    const vanishing = wrapGit(deps.git, {
      probeRepo: async () => (probes++ === 0 ? deps.git.probeRepo() : null),
      commitProject: async () => ({ status: 'skipped' }),
    });
    const err = await refusal(run({ ...deps, git: vanishing }, {}));
    expect(err.code).toBe('GIT_UNAVAILABLE');
    expect(fx.rows()).toEqual([]);
  });

  it('[ac:ac-m55-detached-head-run-no-branch] a detached HEAD ends with RUN_NO_BRANCH — for a plan and a brief; no row, no PUT', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    await git(['checkout', '--detach'], fx.repo);
    for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code, JSON.stringify(input)).toBe('RUN_NO_BRANCH');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-m55-zlecenie-bez-upstreamu-run-no-upstream] a branch without an upstream ends with RUN_NO_UPSTREAM — for a plan and a brief; no row, no PUT', async () => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    await git(['branch', '--unset-upstream'], fx.repo);
    for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code, JSON.stringify(input)).toBe('RUN_NO_UPSTREAM');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('ac-workspace-rejestrowy-konczy-sie-run-w: a registry workspace (no home) ends with RUN_WORKSPACE_WITHOUT_HOME', async () => {
    const err = await refusal(run(fx.deps({ homeless: true }), {}));
    expect(err.code).toBe('RUN_WORKSPACE_WITHOUT_HOME');
    expect(stub.requests).toHaveLength(0);
  });

  it('a project and a home not in one repository end with RUN_PROJECT_OUTSIDE_HOME', async () => {
    const deps = fx.deps();
    const err = await refusal(run({ ...deps, workspace: () => ({ name: 'ws', home: path.join(fx.tmp, 'elsewhere') }) }, {}));
    expect(err.code).toBe('RUN_PROJECT_OUTSIDE_HOME');
  });

  it('ac-jeden-host-polaczony-z-runs-jest-wybi: the one connected host with `runs` is chosen without the host parameter', async () => {
    const other = new RunsApiStub();
    const otherUrl = await other.listen();
    try {
      fx.hosts.length = 0;
      fx.hosts.push(
        host('no-runs', otherUrl, { capabilities: [] }),
        host('down', otherUrl, { status: 'unreachable' }),
        host('a', url),
      );
      const result = await run(fx.deps(), {});
      expect(result.host).toEqual({ id: 'a', name: 'name-a' });
      expect(stub.requests).toHaveLength(1);
      expect(other.requests).toHaveLength(0);
      expect(fx.rows()).toEqual([{ run_id: result.runId, host_id: 'h_a' }]);
    } finally {
      await other.close();
    }
  });

  it('ac-kilka-hostow-polaczonych-bez-parametr: several connected hosts without the host parameter end with RUN_HOST_REQUIRED and the list of hosts', async () => {
    fx.hosts.push(host('b', url), host('c', url, { capabilities: [] }));
    const err = await refusal(run(fx.deps(), {}));
    expect(err.code).toBe('RUN_HOST_REQUIRED');
    expect(err.extra).toEqual({ hosts: [{ id: 'a', name: 'name-a' }, { id: 'b', name: 'name-b' }] });
    expect(stub.requests).toHaveLength(0);
    expect(fx.rows()).toEqual([]);

    // Naming one of them dispatches.
    const result = await run(fx.deps(), { host: 'b' });
    expect(result.host.id).toBe('b');
  });

  it('host selection: no candidate, an unknown host, a host not connected and a host without runs each have their own code', async () => {
    fx.hosts.length = 0;
    fx.hosts.push(host('down', url, { status: 'retrying' }), host('plain', url, { capabilities: [] }));
    expect((await refusal(run(fx.deps(), {}))).code).toBe('RUN_NO_HOST');
    expect((await refusal(run(fx.deps(), { host: 'nope' }))).code).toBe('RUN_HOST_NOT_FOUND');
    expect((await refusal(run(fx.deps(), { host: 'down' }))).code).toBe('RUN_HOST_NOT_CONNECTED');
    expect((await refusal(run(fx.deps(), { host: 'plain' }))).code).toBe('RUN_HOST_WITHOUT_RUNS');
    expect(stub.requests).toHaveLength(0);
  });

  describe('the environment recipe (kcxoa7qg)', () => {
    const recipe = (o: Record<string, unknown>) => write(fx.home, '.c4s-runner/environment.json', JSON.stringify(o));

    it('[ac:ac-wersja-c4s-w-przepisie-nizsza-od-mini] a c4s version in the recipe lower than the minimal c4s version ends with RUN_C4S_VERSION_INCOMPATIBLE, no row and no PUT', async () => {
      recipe({ schemaVersion: 1, c4sVersion: '2.0.0', image: 'node:22' });
      await fx.pushAll('recipe');
      const err = await refusal(run(fx.deps(), {}));
      expect(err.code).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
      expect(err.message).toContain(REMOTE_RUN_MIN_C4S_VERSION);
      expect(compareVersions('2.0.0', REMOTE_RUN_MIN_C4S_VERSION)).toBeLessThan(0);
      expect(stub.requests).toHaveLength(0);
      expect(fx.rows()).toEqual([]);

      // The minimum itself passes.
      recipe({ schemaVersion: 1, c4sVersion: REMOTE_RUN_MIN_C4S_VERSION, image: 'node:22' });
      await fx.pushAll('recipe at the minimum');
      await run(fx.deps(), {});
      expect(stub.requests).toHaveLength(1);
    });

    it('[section:kcxoa7qg] the minimal c4s version is one for every workflow: the release before it refuses a plan-execution and a brief-implementation order alike, the minimum passes both', async () => {
      fx.addSpecProject('spec');
      await fx.pushAll('add specification project spec with brief b1.md');
      // 2.1.193 — the release with the readiness commands, the run report's `id`, the stop signal,
      // the resume in a following Remote Run, `--new` and `--answered-by` of a resume with an answer.
      // 2.2.30: also `--progress-file` of the stage mirror (ASSUMPTION: the spec gives no number).
      expect(REMOTE_RUN_MIN_C4S_VERSION).toBe('2.2.30');
      // The releases before it — 2.1.116 without `--answered-by`, 2.1.193 without `--progress-file` — are no longer enough.
      for (const below of ['2.1.116', '2.1.193', '2.2.29']) {
        recipe({ schemaVersion: 1, c4sVersion: below });
        await fx.pushAll(`recipe below the minimum ${below}`);
        expect((await refusal(run(fx.deps(), {}))).code, below).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
      }
      recipe({ schemaVersion: 1, c4sVersion: '2.1.115' });
      await fx.pushAll('recipe below the minimum');
      for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) {
        expect((await refusal(run(fx.deps(), input))).code, JSON.stringify(input)).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
      }
      expect(stub.requests).toHaveLength(0);
      expect(fx.rows()).toEqual([]);

      recipe({ schemaVersion: 1, c4sVersion: REMOTE_RUN_MIN_C4S_VERSION });
      await fx.pushAll('recipe at the minimum');
      for (const input of [{}, BRIEF_ORDER] as RunRemoteInput[]) await run(fx.deps(), input);
      expect(stub.requests).toHaveLength(2);
    });

    it('the recipe is read at the base sha, not in the working tree', async () => {
      recipe({ schemaVersion: 1, c4sVersion: '2.0.0' });
      // Not committed: the base sha has no recipe.
      await run(fx.deps(), {});
      expect(stub.requests).toHaveLength(1);
    });

    it('ac-brak-przepisu-w-sha-bazy-nie-daje-odm: no recipe at the base sha gives no refusal of the master; nor does an unreadable one', async () => {
      await run(fx.deps(), {});
      expect(stub.requests).toHaveLength(1);

      write(fx.home, '.c4s-runner/environment.json', '{ not json');
      await fx.pushAll('broken recipe');
      await run(fx.deps(), {});
      expect(stub.requests).toHaveLength(2);
    });

    it('ac-przepis-o-nieznanej-schemaversion-nie: a recipe of an unknown `schemaVersion` gives no refusal of the master, whatever its `c4sVersion`', async () => {
      recipe({ schemaVersion: 2, c4sVersion: '0.0.1' });
      await fx.pushAll('recipe v2');
      const result = await run(fx.deps(), {});
      expect(result.runId).toMatch(RUN_ID_PATTERN);
      expect(stub.requests).toHaveLength(1);
    });

    it('[ac:ac-remote-run-ktorego-config-w-sha-bazy] [section:kcxoa7qg] 2.2.47: the project\'s config at `$schemaVersion: 7` at the base sha and a recipe pinning 2.2.30 end with RUN_C4S_VERSION_INCOMPATIBLE, no row and no PUT; a recipe at or above the bar passes', async () => {
      const docs = fx.addProject('docs');
      write(docs.dir, '.claude4spec/config.json', JSON.stringify({ $schemaVersion: 7, name: 'docs' }));
      recipe({ schemaVersion: 1, c4sVersion: '2.2.30' });
      await fx.pushAll('config v7, recipe 2.2.30');
      const err = await refusal(run(fx.deps(), { projectId: 'docs' }));
      expect(err.code).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
      expect(err.message).toContain('config.json');
      expect(err.message).toContain('$schemaVersion 7');
      expect(err.hint).toContain('c4sVersion');
      expect(err.hint).toContain(FILE_VERSION_PARAMS_MIN_C4S_VERSION);
      expect(stub.requests).toHaveLength(0);
      expect(fx.rows()).toEqual([]);

      for (const pinned of [FILE_VERSION_PARAMS_MIN_C4S_VERSION, '2.3.0']) {
        recipe({ schemaVersion: 1, c4sVersion: pinned });
        await fx.pushAll(`recipe ${pinned}`);
        await run(fx.deps(), { projectId: 'docs' });
      }
      expect(stub.requests).toHaveLength(2);
    });

    it('[section:kcxoa7qg] 2.2.47: a config below 7 or without `$schemaVersion` raises no bar; an unreadable config or an unknown recipe `schemaVersion` gives no refusal', async () => {
      const docs = fx.addProject('docs');
      recipe({ schemaVersion: 1, c4sVersion: '2.2.30' });
      const cases: Array<[string, string]> = [
        ['v6', JSON.stringify({ $schemaVersion: 6, name: 'docs' })],
        ['no version', JSON.stringify({ name: 'docs' })],
        ['unreadable', '{ not json'],
      ];
      for (const [label, text] of cases) {
        write(docs.dir, '.claude4spec/config.json', text);
        await fx.pushAll(`config ${label}`);
        await run(fx.deps(), { projectId: 'docs' });
      }
      write(docs.dir, '.claude4spec/config.json', JSON.stringify({ $schemaVersion: 7, name: 'docs' }));
      recipe({ schemaVersion: 2, c4sVersion: '2.2.30' });
      await fx.pushAll('config v7, recipe of an unknown schemaVersion');
      await run(fx.deps(), { projectId: 'docs' });
      expect(stub.requests).toHaveLength(cases.length + 1);
    });
  });

  describe('the host\'s answer to PUT', () => {
    it('ac-odmowa-400-invalid-request-usuwa-wpis: a `400 invalid_request` refusal deletes the registry row written before the PUT', async () => {
      let rowsAtPut: unknown[] = [];
      stub.reply = () => {
        rowsAtPut = fx.rows();
        return { status: 400, body: { code: 'invalid_request', message: '`timeoutMinutes` is above this host\'s maximum.', field: 'timeoutMinutes' } };
      };
      const err = await refusal(run(fx.deps(), { timeoutMinutes: 100000 }));
      expect(err.code).toBe('RUN_REJECTED');
      expect(err.extra).toEqual({ field: 'timeoutMinutes' });
      expect(rowsAtPut).toHaveLength(1);
      expect(fx.rows()).toEqual([]);
    });

    it('ac-repo-kotwicy-spoza-gatewayrepos-hosta: an anchor repo outside the host\'s `gatewayRepos` ends with RUN_REJECTED carrying the field `repo`', async () => {
      const gatewayRepos = new Set(['https://github.com/acme/spec.git']);
      stub.reply = (req) =>
        gatewayRepos.has(req.body.repo as string)
          ? { status: 202, body: {} }
          : { status: 400, body: { code: 'invalid_request', message: "The repository is not on this host's allowed list.", field: 'repo' } };
      const err = await refusal(run(fx.deps(), {}));
      expect(put().body.repo).toBe(fx.bare);
      expect(err.code).toBe('RUN_REJECTED');
      expect(err.extra).toEqual({ field: 'repo' });
      expect(fx.rows()).toEqual([]);
    });

    it('ac-put-z-odpowiedzia-404-not-found-koncz: `PUT` answered `404 not_found` ends with RUN_HOST_WITHOUT_RUNS', async () => {
      stub.reply = () => ({ status: 404, body: { code: 'not_found', message: 'No such endpoint.' } });
      const err = await refusal(run(fx.deps(), {}));
      expect(err.code).toBe('RUN_HOST_WITHOUT_RUNS');
      expect(fx.rows()).toEqual([]);
    });

    it('ac-put-z-odpowiedzia-409-conflict-konczy: `PUT` answered `409 conflict` ends with RUN_INTERNAL, without a retry under that runId', async () => {
      stub.reply = () => ({ status: 409, body: { code: 'conflict', message: 'This runId already names a Run with a different order.' } });
      const err = await refusal(run(fx.deps(), {}));
      expect(err.code).toBe('RUN_INTERNAL');
      // Exactly one PUT: no retry, neither with this runId nor another.
      expect(stub.requests).toHaveLength(1);
      expect(fx.rows()).toEqual([]);
    });

    it('the shared mapping: `401 unauthenticated` → RUN_HOST_UNAUTHENTICATED (row deleted), `500 internal` and an unknown code → RUN_HOST_ERROR', async () => {
      stub.reply = () => ({ status: 401, body: { code: 'unauthenticated', message: 'no' } });
      expect((await refusal(run(fx.deps(), {}))).code).toBe('RUN_HOST_UNAUTHENTICATED');
      expect(fx.rows()).toEqual([]);

      stub.reply = () => ({ status: 500, body: { code: 'internal', message: 'boom' } });
      expect((await refusal(run(fx.deps(), {}))).code).toBe('RUN_HOST_ERROR');
      stub.reply = () => ({ status: 418, body: { code: 'teapot' } });
      expect((await refusal(run(fx.deps(), {}))).code).toBe('RUN_HOST_ERROR');
    });

    it('ac-blad-sieci-przy-put-zostawia-wpis-rej: a network error at the PUT keeps the registry row and answers unconfirmed, not a refusal', async () => {
      fx.hosts.length = 0;
      fx.hosts.push(host('gone', await deadUrl()));
      const result = await run(fx.deps(), {});
      expect(result).toEqual({ runId: result.runId, host: { id: 'gone', name: 'name-gone' }, unconfirmed: true });
      expect(fx.rows()).toEqual([{ run_id: result.runId, host_id: 'h_gone' }]);
    });
  });

  it('the artifact file is looked up in the root of its kind of the artifact\'s project: a plan of the current project, named with `projectId`, is that project\'s plan', async () => {
    const docs = fx.addProject('docs');
    await fx.pushAll('add project docs');
    write(fx.plansDir, 'only-in-app.md', '# app only\n');
    // plan-execution takes the plan of the Remote Run's project — docs, not the thread's.
    expect((await refusal(run(fx.deps(), { artifact: 'only-in-app.md', projectId: 'docs' }))).code).toBe('WORKFLOW_INPUT_INVALID');
    const result = await run(fx.deps(), { projectId: 'docs' });
    expect((put().body.task as { artifact: unknown }).artifact).toEqual({ kind: 'plans', projectId: 'docs', path: 'p1.md' });
    expect(fx.fullRow(result.runId)).toMatchObject({ project_id: 'docs', artifact_project_id: 'docs', artifact_path: 'p1.md' });
    expect(fs.existsSync(path.join(docs.plansDir, 'p1.md'))).toBe(true);
  });

  it('a plan of another project reached through a symlink inside its plans directory that points outside it is WORKFLOW_INPUT_INVALID, with no publication, no row and no PUT (rev-0001)', async () => {
    const docs = fx.addProject('docs');
    await fx.pushAll('add project docs');
    // A file of the repository outside docs' plans directory, and a link to it from inside.
    write(fx.repo, 'secret.md', '# not a plan\n');
    await fx.pushAll('add secret.md');
    fs.symlinkSync(path.join(fx.repo, 'secret.md'), path.join(docs.plansDir, 'escape.md'));
    // A symlinked directory inside the plans directory pointing at another project's plans.
    fs.symlinkSync(fx.plansDir, path.join(docs.plansDir, 'linked'));
    const headBefore = await git(['rev-parse', 'HEAD'], fx.repo);
    for (const artifact of ['escape.md', 'linked/p1.md']) {
      const err = await refusal(run(fx.deps(), { artifact, projectId: 'docs' }));
      expect(err.code).toBe('WORKFLOW_INPUT_INVALID');
    }
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(headBefore);
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('a workflow named after an Object.prototype key (constructor, toString, __proto__) is WORKFLOW_INPUT_INVALID, with no registry row and no PUT', async () => {
    for (const workflow of ['constructor', 'toString', '__proto__']) {
      const err = await refusal(run(fx.deps(), { workflow }));
      expect(err.code, workflow).toBe('WORKFLOW_INPUT_INVALID');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('a plans directory under a home directory whose name begins with two dots (`..drafts/`) is in the repository, not RUN_PROJECT_OUTSIDE_HOME', async () => {
    const drafts = path.join(fx.home, '..drafts');
    write(drafts, 'plan.md', '---\ntype: plan\ntitle: Draft\n---\n# Draft\n');
    await fx.pushAll('add ..drafts/plan.md');
    const base = fx.deps();
    const deps: RunRemoteDeps = { ...base, projects: () => base.projects().map((p) => (p.id === 'app' ? { ...p, plansRoot: drafts } : p)) };
    await run(deps, { artifact: 'plan.md' });
    const { body } = put();
    expect(body.home).toBe('ws');
    expect((body.task as { artifact: unknown }).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'plan.md' });
    // The publication and the upstream check took the file's repository path.
    expect(body.baseSha).toBe(await fx.upstreamTip());
  });

  it('[ac:ac-run-remote-bez-parametru-agent-zleca] run_remote without the `agent` parameter orders the Remote Run of the named workflow — the order names no agent definition', async () => {
    const result = await run(fx.deps(), {});
    expect(result.runId).toBeDefined();
    expect(put().body).not.toHaveProperty('agent');
    expect((put().body.task as { workflow: string }).workflow).toBe('plan-execution');
  });

  it('a workflow outside the registry ("shadow") is WORKFLOW_INPUT_INVALID, with no PUT', async () => {
    const err = await refusal(run(fx.deps(), { workflow: 'shadow' }));
    expect(err.code).toBe('WORKFLOW_INPUT_INVALID');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-parametrem-agent-spoza-d] run_remote with any `agent` — the Run agent definitions are gone — ends with INVALID_ARGS (2.1.116)', async () => {
    for (const agent of ['custom', 'plan-execution', 'brief-implementation']) {
      const err = await refusal(run(fx.deps(), { agent }));
      expect(err.code, agent).toBe('INVALID_ARGS');
      expect(err.message).toContain('`agent`');
    }
  });

  it('[ac:ac-odmowa-run-agent-not-found-nie-zostaw] the refusal of `agent` leaves no row in the Runs registry — and no publication, no PUT', async () => {
    write(fx.plansDir, 'unpushed.md', '# not pushed\n');
    const headBefore = await git(['rev-parse', 'HEAD'], fx.repo);
    expect((await refusal(run(fx.deps(), { agent: 'custom', artifact: 'unpushed.md' }))).code).toBe('INVALID_ARGS');
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    // The addressing precedes the publication of the artifact.
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(headBefore);
  });

  it('a recipe at the one minimal c4s version passes, whatever the workflow', async () => {
    write(fx.home, '.c4s-runner/environment.json', JSON.stringify({ schemaVersion: 1, c4sVersion: REMOTE_RUN_MIN_C4S_VERSION }));
    await fx.pushAll('recipe at the minimal c4s version');
    await run(fx.deps(), {});
    expect((put().body.task as { workflow: string }).workflow).toBe('plan-execution');
  });

  it('runHostsFromSupervisor names each host by its label, else the bound host name', () => {
    const read = { url: 'u', token: 't', status: 'connected' as const, hostId: 'h', capabilities: ['runs'] };
    const hosts = runHostsFromSupervisor({
      readHosts: () => [{ id: 'x', ...read }, { id: 'y', ...read }, { id: 'z', ...read }],
      list: () => [
        { record: { id: 'x', label: 'Lab', binding: { hostName: 'kb' } } },
        { record: { id: 'y', binding: { hostName: 'kb-ec2' } } },
        { record: { id: 'z', binding: null } },
      ],
    });
    expect(hosts.map((h) => h.name)).toEqual(['Lab', 'kb-ec2', null]);
  });

  describe('the trust in the order (jlgucjnq)', () => {
    /** The registry's stored `projectTrust`, exported the way the server exports it (M31 `yqlkq2xm`). */
    const consentDeps = (projectTrust: Record<string, HomeProjectTrust>, over: Partial<RunRemoteDeps> = {}) =>
      fx.deps({
        trustExport: () => pluginTrustExportOf(projectTrust),
        consentNeeds: (id) => runConsentNeedsOf(id === 'app' ? fx.project : path.join(fx.home, id)),
        ...over,
      });

    it('[ac:ac-zlecenie-runu-projektu-z-lokalnym-zau] the order of a project with a local plugin trust for the path of workspace.json at the base sha carries the export with that pair in `private`', async () => {
      write(fx.project, '.claude4spec/plugins/acme/package.json', '{"name":"acme"}');
      await fx.pushAll('project plugin');
      const result = await run(consentDeps({ app: { path: 'app', trustProjectPlugins: true } }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'app' }] });
      expect(put().body).not.toHaveProperty('c4sTrust');
      // Granted and sent: nothing to warn about.
      expect(result.warnings).toBeUndefined();
      expect(result).toEqual({ runId: result.runId, host: { id: 'a', name: 'name-a' } });
    });

    it('[ac:ac-zlecenie-runu-projektu-z-lokalnym-zau] a path equal in its canonical form (`app/`) is the same path — the export carries it canonical; a refused trust (false) is no pair', async () => {
      // 2.1.69 (M31 `44viw74p`): the one tolerated trailing `/` is not part of the path.
      const same = await run(consentDeps({ app: { path: 'app/', trustProjectPlugins: true } }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'app' }] });
      expect(same.warnings).toBeUndefined();

      // `./app` is not the canonical `app`: the trust is for another path — still exported, warned about.
      stub.requests.length = 0;
      const other = await run(consentDeps({ app: { path: './app', trustProjectPlugins: true } }), {});
      expect((put().body.private as { projects: unknown[] }).projects).toHaveLength(1);
      expect(other.warnings).toEqual([expect.stringContaining("is for path '")]);

      stub.requests.length = 0;
      await run(consentDeps({ app: { path: 'app', trustProjectPlugins: false } }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [] });
    });

    it('[ac:ac-zlecenie-runu-nie-niesie-zaufania-pro] 2.1.116: the export covers every project of the workspace with a trust — not chosen by the Remote Run\'s project or by the workflow', async () => {
      fx.addProject('docs');
      await fx.pushAll('add project docs');
      const trust = {
        app: { path: 'app', trustProjectPlugins: true },
        docs: { path: 'docs', trustProjectPlugins: true },
      };
      const both = [
        { projectId: 'app', path: 'app' },
        { projectId: 'docs', path: 'docs' },
      ];
      // The thread's project.
      await run(consentDeps(trust), {});
      expect(put().body.private).toEqual({ version: 1, projects: both });

      // A Remote Run of `docs`: the same export.
      stub.requests.length = 0;
      await run(consentDeps(trust), { projectId: 'docs' });
      expect(put().body.private).toEqual({ version: 1, projects: both });

      // A Remote Run of a project with no trust of its own still carries the other project's pair.
      stub.requests.length = 0;
      await run(consentDeps({ docs: trust.docs }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'docs', path: 'docs' }] });
    });

    it('[ac:ac-zlecenie-runu-projektu-ktorego-lokaln] the order of a project whose local trust is for another path than workspace.json at the base sha sends the export as it is (the import in the container skips the pair) — and warns, without refusing', async () => {
      // The trust was given under `old-app`; the base sha lists the project under `app`.
      const moved = await run(consentDeps({ app: { path: 'old-app', trustProjectPlugins: true } }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'old-app' }] });
      expect(moved.warnings).toHaveLength(1);
      expect(moved.warnings![0]).toContain("'old-app'");
      expect(moved.warnings![0]).toContain("'app'");
      expect(fx.rows()).toEqual([{ run_id: moved.runId, host_id: 'h_a' }]);

      // One cause, one warning: a project that also needs plugins and skill uses
      // gets the mismatch warning alone, not the "without local approval" ones.
      stub.requests.length = 0;
      const movedNeeds = await run(consentDeps({ app: { path: 'old-app', trustProjectPlugins: true } }, { consentNeeds: () => ({ plugins: true }) }), {});
      expect(movedNeeds.warnings).toEqual([moved.warnings![0]]);
      expect(movedNeeds.warnings![0]).not.toContain(TRUST_WARNING_PLUGINS);

      // The path is read at the base sha, not in the working tree: the project
      // renamed to `app2` in an uncommitted workspace.json, the consent given for
      // `app2` — the base sha still says `app`, so no trust goes.
      write(fx.home, '.claude4spec/workspace.json', JSON.stringify({ projects: [{ id: 'app', path: 'app2' }] }));
      stub.requests.length = 0;
      const local = await run(consentDeps({ app: { path: 'app2', trustProjectPlugins: true } }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'app2' }] });
      expect(local.warnings![0]).toContain("'app2'");
    });

    it('[entity:run-remote] no trust and a project with plugins: `private` carries an empty export, the answer warns, and nothing is refused', async () => {
      const result = await run(consentDeps({}, { consentNeeds: () => ({ plugins: true }) }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [] });
      expect(result.warnings).toEqual([`${TRUST_WARNING_PLUGINS}: app`]);
    });

    it('[entity:run-remote] the trust step stands between the version check and the registry: a version refusal reads no trust; the trust reaches neither the registry nor a commit', async () => {
      const trustExport = vi.fn(() => pluginTrustExportOf({ app: { path: 'app', trustProjectPlugins: true } }));
      write(fx.home, '.c4s-runner/environment.json', JSON.stringify({ schemaVersion: 1, c4sVersion: '2.0.0' }));
      await fx.pushAll('old recipe');
      expect((await refusal(run(fx.deps({ trustExport }), {}))).code).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
      expect(trustExport).not.toHaveBeenCalled();

      write(fx.home, '.c4s-runner/environment.json', JSON.stringify({ schemaVersion: 1, c4sVersion: REMOTE_RUN_MIN_C4S_VERSION }));
      const tip = await fx.pushAll('recipe at the minimum');
      let rowsAtPut: unknown[] = [];
      stub.reply = (req) => {
        rowsAtPut = fx.rows();
        return { status: 202, body: { runId: req.url.split('/').pop(), state: 'queued' } };
      };
      const result = await run(fx.deps({ trustExport }), {});
      expect(trustExport).toHaveBeenCalled();
      expect(put().body.private).toEqual({ version: 1, projects: [{ projectId: 'app', path: 'app' }] });
      // The row is written before the PUT and holds only runId → hostId.
      expect(rowsAtPut).toEqual([{ run_id: result.runId, host_id: 'h_a' }]);
      // No commit: the plan was pushed, so the upstream is where it was.
      expect(await fx.upstreamTip()).toBe(tip);
      expect(await git(['log', '-1', '--format=%H'], fx.repo)).toBe(tip);
    });

    it('[section:jlgucjnq] a trust with `trustProjectPlugins: false` is no pair of the export, and gives no path-mismatch warning either', async () => {
      const nothing = await run(consentDeps({ app: { path: 'old-app', trustProjectPlugins: false } }, { consentNeeds: () => ({ plugins: false }) }), {});
      expect(put().body.private).toEqual({ version: 1, projects: [] });
      expect(nothing.warnings).toBeUndefined();
    });

    it('[section:jlgucjnq] at most two warnings: the projects with plugins without a trust (with their ids), and the trusts for another path — several projects in one warning each', async () => {
      fx.addProject('docs');
      fx.addProject('ops');
      await fx.pushAll('add projects docs and ops');
      const deps = consentDeps(
        { docs: { path: 'old-docs', trustProjectPlugins: true }, ops: { path: 'old-ops', trustProjectPlugins: true } },
        { consentNeeds: () => ({ plugins: true }) },
      );
      const result = await run(deps, {});
      expect(result.warnings).toHaveLength(2);
      // `app` has plugins and no pair; docs and ops have pairs, for other paths.
      expect(result.warnings![0]).toBe(`${TRUST_WARNING_PLUGINS}: app`);
      expect(result.warnings![1]).toContain("is for path 'old-docs'");
      expect(result.warnings![1]).toContain("is for path 'old-ops'");
      expect(result.warnings![1]).not.toContain(TRUST_WARNING_PLUGINS);
    });

    it('[entity:run-remote] a network error at the PUT keeps the warnings next to `unconfirmed`', async () => {
      fx.hosts.length = 0;
      fx.hosts.push(host('gone', await deadUrl()));
      const result = await run(consentDeps({}, { consentNeeds: () => ({ plugins: true }) }), {});
      expect(result).toEqual({
        runId: result.runId,
        host: { id: 'gone', name: 'name-gone' },
        unconfirmed: true,
        warnings: [`${TRUST_WARNING_PLUGINS}: app`],
      });
    });
  });
});

/**
 * 2.1.68 — the continuation of a Run (`fromRunId`, M55 `fdu51xri`): the parent
 * recognized before any registry row, the base sha at the tip of the parent's
 * result ref, the parent's host by default, no publication of the plan.
 */
describe('run_remote with fromRunId — the continuation (M55 fdu51xri)', () => {
  const PARENT = '01jb3k9x7q2m4n5p6r8s0t1v2w';
  const CONTINUATION = ['runs', 'run-continuation'];
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let url: string;

  /** 2.1.116: the `id` of the parent's workflow run, from the handoff of its record (M66 `6eai970x`). */
  const RESUME = 'wr-01jb3k9x7q2m4n5p6r8s0t1v2w';

  /**
   * 2.1.193 (M55 `a7zq1uuk`): on the agent's channel (the helper `run` calls from thread `t1` of
   * `app`) only a chain ordered from the turn's project is continued — a parent row ordered by a
   * thread of `app`.
   */
  const DISPATCHED = { threadId: 't0', threadProjectId: 'app' } as const;

  /** 2.1.116 (dto `remote-run-task`): the task of a `plan-execution` Remote Run of the plan `path` of `projectId`. */
  const planTask = (planPath = 'p1.md', projectId = 'app', workflow = 'plan-execution') => ({
    version: 1,
    projectId,
    workflow,
    artifact: { kind: 'plan', projectId, path: planPath },
  });

  /**
   * The continuation's argv (`1ebjftvg`): the resume of `RESUME`, with `--answer` for a non-empty answer.
   * 2.1.193: the answer always goes with `--answered-by` — `agent` on the agent's channel (the default here).
   */
  const resumeCommand = (answer?: string, projectId = 'app', resumeId = RESUME, answeredBy: 'agent' | 'user' = 'agent') => [
    'c4s',
    'run-workflow',
    '--resume',
    resumeId,
    ...(answer !== undefined ? ['--answer', answer, '--answered-by', answeredBy] : []),
    '--wait',
    '--project',
    projectId,
    '--handoff',
    RESULT_FILE_MARKER,
  ];

  /**
   * `c4s-runner` dto `run-record` of the parent: a `plan-execution` Remote Run of the plan `p1.md`
   * of `app`, run on host `h_a`, whose handoff (the run report) carries the run's `id`.
   */
  const parentRecord = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    runId: PARENT,
    hostId: 'h_a',
    runnerVersion: '0.6.0',
    contractVersion: 2,
    repo: 'github.com/acme/workspace',
    baseSha: '3f2a9c1e7b4d6f8a0c2e4b6d8f1a3c5e7b9d0f2a',
    resultRef: `refs/runs/${PARENT}/work`,
    task: planTask(),
    startedAt: '2026-11-03T10:00:02Z',
    finishedAt: '2026-11-03T10:41:05Z',
    outcome: 'partial',
    handoff: { id: RESUME, outcome: 'waiting', summary: 'Did 4 of 6.', decisions: [], conflicts: [], commits: [] },
    ...over,
  });

  /** A parent ordered from this workspace (row on `h_a`) that left its result ref; returns its `resultSha`. */
  const parentWithResult = async (over: Record<string, unknown> = {}, id = PARENT): Promise<string> => {
    fx.registry.insert({ runId: id, hostId: 'h_a', ...DISPATCHED });
    return fx.pushRunRecord(id, parentRecord({ runId: id, resultRef: `refs/runs/${id}/work`, ...over }), {
      [`ws/app/pages/${id}.md`]: `# by Run ${id}\n`,
    });
  };

  const put = () => {
    expect(stub.requests).toHaveLength(1);
    return stub.requests[0]!;
  };

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    url = await stub.listen();
    fx.hosts.push(host('a', url, { capabilities: CONTINUATION }));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  it('[ac:ac-sha-bazy-w-zleceniu-z-fromrunid-rowna] the base sha of an order with fromRunId equals the tip of refs/runs/<fromRunId>/work after fetch() — not the upstream tip', async () => {
    const resultSha = await parentWithResult();
    // Before the call the result ref is only on the remote: the operation's fetch() brings it.
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBeNull();
    const upstreamTip = await fx.pushFromOtherClone('ws/app/pages/other.md', '# other\n');

    await run(fx.deps(), { fromRunId: PARENT });

    const { body } = put();
    expect(body.baseSha).toBe(resultSha);
    expect(body.baseSha).toBe(await fx.git.shadowTip(`${PARENT}/work`));
    expect(body.baseSha).not.toBe(upstreamTip);
    // `repo` is still the upstream's remote, computed by the master.
    expect(body.repo).toBe(fx.bare);
  });

  it('[ac:ac-run-remote-z-parametrem-agent-spoza-d] with fromRunId, any `agent` ends with INVALID_ARGS (2.1.116)', async () => {
    await parentWithResult();
    for (const agent of ['custom', 'plan-execution']) {
      expect((await refusal(run(fx.deps(), { fromRunId: PARENT, agent }))).code, agent).toBe('INVALID_ARGS');
    }
  });

  it('[ac:ac-odmowa-run-agent-not-found-nie-zostaw] with fromRunId, the refusal of `agent` leaves no new registry row — before fetch(), no PUT', async () => {
    await parentWithResult();
    expect((await refusal(run(fx.deps(), { fromRunId: PARENT, agent: 'custom' }))).code).toBe('INVALID_ARGS');
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    // Step 1 precedes fetch(): the parent's result ref is still only on the remote.
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-niesie-w-command-resume-z] [ac:ac-command-kontynuacji-nie-niesie-set] the continuation carries in `command` `--resume` with the `id` of the run from the parent\'s handoff — no workflow name, no artifact, no `--new`; 2.1.129: no `--release-sha` and no `--set`', async () => {
    await parentWithResult();
    await run(fx.deps(), { fromRunId: PARENT });
    expect(put().body).not.toHaveProperty('agent');
    expect(put().body.command).toEqual(resumeCommand());
    expect(put().body.command).not.toContain('--new');
    expect(put().body.command).not.toContain('plan-execution');
    expect(put().body.command).not.toContain('--release-sha');
    expect(put().body.command).not.toContain('--set');
    // 2.2.30 (`4lg02grk`): a host without `run-progress` — no `--progress-file`, progress_requested 0.
    expect(put().body.command).not.toContain('--progress-file');
    const child = fx.rowsWithParent().find((r) => r.parent_run_id === PARENT)!;
    expect(fx.registry.get(child.run_id)!.progressRequested).toBe(0);
  });

  it('[ac:ac-argv-kontynuacji-do-hosta-z-run-progr] [section:1ebjftvg] 2.2.30: the continuation to a host with `run-progress` carries `--progress-file {{progressFile}}` after `--handoff {{resultFile}}`; the registry row has progress_requested 1', async () => {
    fx.hosts[0] = host('a', url, { capabilities: [...CONTINUATION, RUN_PROGRESS_CAPABILITY] });
    await parentWithResult();
    const result = await run(fx.deps(), { fromRunId: PARENT, instruction: 'Take B.' });
    expect(put().body.command).toEqual([...resumeCommand('Take B.'), '--progress-file', PROGRESS_FILE_MARKER]);
    expect(fx.registry.get(result.runId)!.progressRequested).toBe(1);
  });

  it('[section:1ebjftvg] 2.1.129: a continuation takes no `settings` — it keeps its parent\'s (INVALID_ARGS before the push and the registry row)', async () => {
    await parentWithResult();
    const before = fx.rowsWithParent();
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT, settings: { maxRounds: '3' } }));
    expect(err.code).toBe('INVALID_ARGS');
    expect(err.message).toContain('`settings`');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:ffb3rhrs] the continuation runs the workflow of the parent\'s `task` — whatever its name: the module tells no workflow apart', async () => {
    await parentWithResult({ task: planTask('p1.md', 'app', 'custom-flow') });
    await run(fx.deps(), { fromRunId: PARENT });
    expect(taskOf(put().body)).toEqual({ ...planTask('p1.md', 'app', 'custom-flow'), resumeId: RESUME });
    expect(put().body.command).toEqual(resumeCommand());
  });

  it('[section:1ebjftvg] an empty or blank instruction gives the resume alone, without `--answer`', async () => {
    await parentWithResult();
    await run(fx.deps(), { fromRunId: PARENT, instruction: '' });
    await run(fx.deps(), { fromRunId: PARENT, instruction: '   ' });
    expect(stub.requests).toHaveLength(2);
    for (const req of stub.requests) expect(req.body.command).toEqual(resumeCommand());
  });

  it('[ac:ac-kontynuacja-z-instruction-zawierajaca] a continuation with an instruction containing `{{resultFile}}` ends with INVALID_ARGS — before fetch(), no row, no PUT', async () => {
    await parentWithResult();
    const fetch = vi.spyOn(fx.git, 'fetch');
    for (const instruction of [RESULT_FILE_MARKER, `answer with ${RESULT_FILE_MARKER} inside`, `answer with ${PROGRESS_FILE_MARKER} inside`]) {
      expect((await refusal(run(fx.deps(), { fromRunId: PARENT, instruction }))).code, instruction).toBe('INVALID_ARGS');
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-z-fromrunid-niesie-continuat] the order with fromRunId carries continuation.parentRunId equal to fromRunId (no instruction when none is given)', async () => {
    await parentWithResult();
    await run(fx.deps(), { fromRunId: PARENT });
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
  });

  it('[section:e9ce6072] the order with fromRunId and instruction carries `continuation` as `{ parentRunId }` alone — the closed shape has no instruction there', async () => {
    await parentWithResult();
    const instruction = 'Finish entries 5 and 6; entry 5 now follows M12.';
    await run(fx.deps(), { fromRunId: PARENT, instruction });
    const { continuation } = put().body as { continuation: Record<string, unknown> };
    expect(continuation).toEqual({ parentRunId: PARENT });
  });

  it('[ac:ac-zlecenie-z-fromrunid-niesie-projectid] the order with fromRunId carries in `task` the project, the workflow and the artifact of the parent\'s `task`, with `resumeId` — not the thread\'s project', async () => {
    const docs = fx.addProject('docs');
    write(docs.plansDir, 'q7.md', '---\ntype: plan\ntitle: Q7\n---\n# Q7\n');
    await fx.pushAll('add project docs with plan q7.md');
    await parentWithResult({ task: planTask('q7.md', 'docs') });

    // The thread belongs to `app`.
    await run(fx.deps(), { fromRunId: PARENT });

    expect(taskOf(put().body)).toEqual({ ...planTask('q7.md', 'docs'), resumeId: RESUME });
    expect(put().body.command).toEqual(resumeCommand(undefined, 'docs'));
  });

  it('[ac:ac-zlecenie-z-fromrunid-nie-tworzy-commi] the order with fromRunId makes no start commit — a resume is no start — and no path check on the upstream, even with the plan edited locally', async () => {
    await parentWithResult();
    write(fx.plansDir, 'p1.md', '---\ntype: plan\ntitle: P1\n---\n# P1 — edited after the parent\n');
    const tipBefore = await fx.upstreamTip();
    const headBefore = await git(['rev-parse', 'HEAD'], fx.repo);
    const commitProject = vi.spyOn(fx.git, 'commitProject');
    const checkPath = vi.spyOn(fx.git, 'checkPathOnUpstream');

    await run(fx.deps(), { fromRunId: PARENT });

    expect(commitProject).not.toHaveBeenCalled();
    expect(checkPath).not.toHaveBeenCalled();
    expect(await fx.upstreamTip()).toBe(tipBefore);
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(headBefore);
    expect(await git(['status', '--porcelain'], fx.repo)).toContain('ws/app/plans/p1.md');
    // The parent's legacy `plan` is written as `plans` (M56 `1kvkuthm`).
    expect(taskOf(put().body).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p1.md' });
  });

  it('[ac:ac-wiersz-rejestru-runu-kontynuacji-nies] the registry row of a continuation Run carries the runId of the parent; a Run without a parent carries none', async () => {
    await parentWithResult();
    const child = await run(fx.deps(), { fromRunId: PARENT });
    const plain = await run(fx.deps(), {});
    const rows = fx.rowsWithParent();
    expect(rows.find((r) => r.run_id === child.runId)).toEqual({ run_id: child.runId, host_id: 'h_a', parent_run_id: PARENT });
    expect(rows.find((r) => r.run_id === plain.runId)).toEqual({ run_id: plain.runId, host_id: 'h_a', parent_run_id: null });
    expect(fx.registry.get(child.runId)?.parentRunId).toBe(PARENT);
  });

  it('[ac:ac-wiersz-rejestru-runu-kontynuacji-nies-2] the row of a continuation carries the project, the workflow and the artifact of the parent\'s `task` (with the child\'s resumeId), and, on the agent\'s channel, the thread calling the continuation — never the parent row\'s thread', async () => {
    const docs = fx.addProject('docs');
    write(docs.plansDir, 'q7.md', '---\ntype: plan\ntitle: Q7\n---\n# Q7\n');
    await fx.pushAll('add project docs with plan q7.md');
    // The parent's row was ordered by another thread of `app` (2.1.193: the chain dispatched from `app`),
    // its Remote Run in `docs`.
    fx.registry.insert({
      runId: PARENT,
      hostId: 'h_a',
      threadId: 't-parent',
      threadProjectId: 'app',
      projectId: 'docs',
      workflow: 'plan-execution',
      artifactKind: 'plan',
      artifactProjectId: 'docs',
      artifactPath: 'q7.md',
      taskVersion: 1,
    });
    await fx.pushRunRecord(PARENT, parentRecord({ task: planTask('q7.md', 'docs') }), {
      [`ws/app/pages/${PARENT}.md`]: '# by the parent\n',
    });

    // The calling thread belongs to `app`.
    const child = await runRemote(fx.deps(), { threadId: 't-continuer', fromRunId: PARENT });
    expect(fx.fullRow(child.runId)).toEqual({
      run_id: child.runId,
      host_id: 'h_a',
      parent_run_id: PARENT,
      thread_id: 't-continuer',
      thread_project_id: 'app',
      project_id: 'docs',
      workflow: 'plan-execution',
      // The parent's legacy `plan` is written as `plans` (M56 `1kvkuthm`).
      artifact_kind: 'plans',
      artifact_project_id: 'docs',
      artifact_path: 'q7.md',
      resume_id: RESUME,
      task_version: 1,
    });
  });

  it('[ac:ac-run-remote-z-fromrunid-bez-parametru] run_remote with fromRunId and no host parameter orders the Run on the parent\'s host — also with several connected hosts', async () => {
    await parentWithResult();
    const other = new RunsApiStub();
    try {
      fx.hosts.unshift(host('b', await other.listen(), { capabilities: CONTINUATION }));
      const result = await run(fx.deps(), { fromRunId: PARENT });
      expect(result.host).toEqual({ id: 'a', name: 'name-a' });
      expect(put().url).toBe(`/runs/${result.runId}`);
      expect(put().authorization).toBe('Bearer c4sr_token_a');
      expect(other.requests).toHaveLength(0);
      expect(fx.rowsWithParent().find((r) => r.run_id === result.runId)?.host_id).toBe('h_a');
    } finally {
      await other.close();
    }
  });

  it('[ac:ac-run-remote-z-fromrunid-bez-parametru] without a registry row the parent\'s host is the record\'s hostId', async () => {
    // The parent's row is gone (e.g. a new workspace DB); its record names h_a. 2.1.193: without a row
    // the agent's channel knows no orderer (`RUN_NOT_DISPATCHED`), so the REST channel continues it.
    await fx.pushRunRecord(PARENT, parentRecord(), { 'ws/app/pages/x.md': '# x\n' });
    fx.hosts.unshift(host('b', await deadUrl(), { capabilities: CONTINUATION }));
    const result = await runRemote(fx.deps(), { fromRunId: PARENT, threadId: null, channel: 'rest' });
    expect(result.host.id).toBe('a');
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
  });

  it('[entity:run-remote] the parent\'s host without a host record ends with RUN_HOST_NOT_FOUND, with no row and no PUT', async () => {
    await parentWithResult({ hostId: 'h_gone' });
    fx.registry.delete(PARENT);
    fx.registry.insert({ runId: PARENT, hostId: 'h_gone', ...DISPATCHED });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_HOST_NOT_FOUND');
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_gone' }]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-i-jawnym-hoste] run_remote with fromRunId and an explicit host other than the parent\'s orders the Run on that host', async () => {
    await parentWithResult();
    const other = new RunsApiStub();
    try {
      fx.hosts.push(host('b', await other.listen(), { capabilities: CONTINUATION }));
      const result = await run(fx.deps(), { fromRunId: PARENT, host: 'b' });
      expect(result.host).toEqual({ id: 'b', name: 'name-b' });
      expect(stub.requests).toHaveLength(0);
      expect(other.requests).toHaveLength(1);
      expect(other.requests[0]!.authorization).toBe('Bearer c4sr_token_b');
      expect(other.requests[0]!.body.continuation).toEqual({ parentRunId: PARENT });
      expect(fx.rowsWithParent().find((r) => r.run_id === result.runId)).toEqual({ run_id: result.runId, host_id: 'h_b', parent_run_id: PARENT });
    } finally {
      await other.close();
    }
  });

  it('[ac:ac-run-remote-z-fromrunid-na-hoscie-bez] run_remote with fromRunId on a host without `run-continuation` in its capabilities ends with RUN_HOST_WITHOUT_CONTINUATION — the parent\'s host and an explicit one — with no row and no PUT', async () => {
    await parentWithResult();
    fx.hosts.length = 0;
    fx.hosts.push(host('a', url, { capabilities: ['runs'] }), host('b', url, { capabilities: ['runs'] }));
    for (const input of [{ fromRunId: PARENT }, { fromRunId: PARENT, host: 'b' }]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code).toBe('RUN_HOST_WITHOUT_CONTINUATION');
    }
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    expect(stub.requests).toHaveLength(0);
    // The host conditions still come first: a host without `runs` keeps its own code.
    fx.hosts.length = 0;
    fx.hosts.push(host('a', url, { capabilities: ['run-continuation'] }));
    expect((await refusal(run(fx.deps(), { fromRunId: PARENT }))).code).toBe('RUN_HOST_WITHOUT_RUNS');
  });

  it('[ac:ac-run-remote-z-fromrunid-i-planpath-kon] run_remote with fromRunId and planPath ends with INVALID_ARGS — so do prompt and projectId with fromRunId — with no fetch, no row and no PUT', async () => {
    await parentWithResult();
    const fetch = vi.spyOn(fx.git, 'fetch');
    for (const input of [
      { fromRunId: PARENT, planPath: 'p1.md' },
      { fromRunId: PARENT, prompt: 'x' },
      { fromRunId: PARENT, projectId: 'app' },
    ]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code).toBe('INVALID_ARGS');
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-instruction-bez-fromruni] run_remote with instruction and no fromRunId ends with INVALID_ARGS, with no row and no PUT', async () => {
    for (const input of [{ instruction: 'do more' }, { instruction: 'do more', prompt: 'x' }, { instruction: 'do more', planPath: 'p1.md' }]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code).toBe('INVALID_ARGS');
      expect(err.message).toContain('fromRunId');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-nieznanym-mast] run_remote with a fromRunId unknown to the master ends with RUN_PARENT_NOT_FOUND — no row and no record, a runId off the pattern, and a Run of another workspace', async () => {
    expect((await refusal(run(fx.deps(), { fromRunId: '01jzzzzzzzzzzzzzzzzzzzzzzz' }))).code).toBe('RUN_PARENT_NOT_FOUND');
    expect((await refusal(run(fx.deps(), { fromRunId: '../../etc' }))).code).toBe('RUN_PARENT_NOT_FOUND');
    // A Run of another workspace in the same repository: its result ref exists, its record lies under another home.
    const foreign = '01jforeign0000000000000000';
    await fx.pushRunRecord(foreign, parentRecord({ runId: foreign }), { 'ws/app/pages/f.md': '# f\n' }, { home: 'other-ws' });
    const err = await refusal(run(fx.deps(), { fromRunId: foreign }));
    expect(err.code).toBe('RUN_PARENT_NOT_FOUND');
    expect(err.message).toContain(foreign);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-runu-bez-refa] run_remote with fromRunId of a Run without a result ref ends with RUN_PARENT_WITHOUT_RESULT — also a parent still running', async () => {
    // Ordered from this workspace (row), still running: no ref on the remote yet.
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', ...DISPATCHED });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_PARENT_WITHOUT_RESULT');
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-remote-runu-kt] run_remote with fromRunId of a Remote Run whose handoff carries no run `id` ends with RUN_PARENT_WITHOUT_RESULT — also without a handoff — no row, no PUT', async () => {
    const noId = '01jnoid0000000000000000000';
    await parentWithResult({ handoff: { summary: 'Did 4 of 6.', decisions: [], conflicts: [], commits: [] } }, noId);
    const blank = '01jblankid0000000000000000';
    await parentWithResult({ handoff: { id: '  ', summary: 'x', decisions: [], conflicts: [], commits: [] } }, blank);
    const none = '01jnohandoff00000000000000';
    await parentWithResult({ handoff: undefined }, none);
    const before = fx.rowsWithParent();
    for (const fromRunId of [noId, blank, none]) {
      const err = await refusal(run(fx.deps(), { fromRunId }));
      expect(err.code, fromRunId).toBe('RUN_PARENT_WITHOUT_RESULT');
    }
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:j8svkkoq] run_remote with fromRunId of a record without `task`, with a task of an unknown version or without a field the child copies ends with RUN_RECORD_UNREADABLE — the old `input` is not read — no row, no PUT', async () => {
    const ids = {
      noTask: '01jnotask00000000000000000',
      oldInput: '01joldinput000000000000000',
      version: '01jversion0000000000000000',
      noWorkflow: '01jnoworkflow0000000000000',
      noArtifactProject: '01jnoartproject00000000000',
    };
    await parentWithResult({ task: undefined }, ids.noTask);
    await parentWithResult({ task: undefined, input: { kind: 'plan', projectId: 'app', path: 'p1.md' } }, ids.oldInput);
    await parentWithResult({ task: { ...planTask(), version: 99 } }, ids.version);
    await parentWithResult({ task: { ...planTask(), workflow: undefined } }, ids.noWorkflow);
    await parentWithResult({ task: { ...planTask(), artifact: { kind: 'plan', path: 'p1.md' } } }, ids.noArtifactProject);
    const before = fx.rowsWithParent();
    for (const fromRunId of Object.values(ids)) {
      const err = await refusal(run(fx.deps(), { fromRunId }));
      expect(err.code, fromRunId).toBe('RUN_RECORD_UNREADABLE');
    }
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-runu-ktorego-r] run_remote with fromRunId of a Run whose record has `reason` `recipe-modified` ends with RUN_PARENT_RECIPE_MODIFIED', async () => {
    await parentWithResult({ outcome: 'failed', reason: 'recipe-modified' });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_PARENT_RECIPE_MODIFIED');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-fromrunid-runu-ktorego-c] run_remote with fromRunId of a Run whose shadow is superseded ends with RUN_PARENT_SUPERSEDED, naming the child', async () => {
    await parentWithResult();
    const CHILD = '01jchild0000000000000000ab';
    fx.registry.insert({ runId: CHILD, hostId: 'h_a', parentRunId: PARENT, ...DISPATCHED });
    await fx.pushRunRecord(CHILD, parentRecord({ runId: CHILD, parentRunId: PARENT, resultRef: `refs/runs/${CHILD}/work` }), {}, { base: PARENT });

    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_PARENT_SUPERSEDED');
    expect(err.extra).toEqual({ supersededBy: [CHILD] });
    expect(stub.requests).toHaveLength(0);
    // The child — the end of the chain — can be continued.
    const next = await run(fx.deps(), { fromRunId: CHILD });
    expect(put().body.continuation).toEqual({ parentRunId: CHILD });
    expect(fx.registry.get(next.runId)?.parentRunId).toBe(CHILD);
  });

  /** 2.1.149 (`yckf19t3`): a parent whose handoff carries `runState`. */
  const parentInState = (runState: string, id = PARENT) =>
    parentWithResult({ handoff: { id: RESUME, runState, summary: 'S.', decisions: [], conflicts: [], commits: [] } }, id);

  it('[ac:ac-run-remote-z-rodzicem-done-odmawia-wo] run_remote with a `done` parent ends with WORKFLOW_DONE before the registry row — with or without instruction — no push, no PUT', async () => {
    await parentInState('done');
    const publishBranch = vi.spyOn(fx.git, 'publishBranch');
    const before = fx.rowsWithParent();
    for (const input of [{}, { instruction: 'go on' }]) {
      const err = await refusal(run(fx.deps({ newRunId: () => '01jnewrun00000000000000000' }), { fromRunId: PARENT, ...input }));
      expect(err.code, JSON.stringify(input)).toBe('WORKFLOW_DONE');
    }
    expect(publishBranch).not.toHaveBeenCalled();
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jnewrun00000000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-run-remote-z-rodzicem-waiting-bez-ins] run_remote with a `waiting` parent without instruction ends with ANSWER_REQUIRED before the registry row — also a blank instruction', async () => {
    await parentInState('waiting');
    const before = fx.rowsWithParent();
    for (const input of [{}, { instruction: '' }, { instruction: '   ' }]) {
      const err = await refusal(run(fx.deps({ newRunId: () => '01jnewrun00000000000000000' }), { fromRunId: PARENT, ...input }));
      expect(err.code, JSON.stringify(input)).toBe('ANSWER_REQUIRED');
    }
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jnewrun00000000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
    // With the answer the continuation goes through, carrying it as `--answer`.
    await run(fx.deps(), { fromRunId: PARENT, instruction: 'Take B.' });
    expect(put().body.command).toEqual(resumeCommand('Take B.'));
  });

  it('[ac:ac-run-remote-z-instruction-i-rodzicem-b] run_remote with instruction and a parent not `waiting` ends with ANSWER_NOT_EXPECTED before the registry row; without instruction it resumes', async () => {
    await parentInState('interrupted');
    const before = fx.rowsWithParent();
    const err = await refusal(run(fx.deps({ newRunId: () => '01jnewrun00000000000000000' }), { fromRunId: PARENT, instruction: 'yes' }));
    expect(err.code).toBe('ANSWER_NOT_EXPECTED');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jnewrun00000000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
    await run(fx.deps(), { fromRunId: PARENT });
    expect(put().body.command).toEqual(resumeCommand());
  });

  it('[section:yckf19t3] a handoff without `runState` gives no state refusal: the engine decides in the child', async () => {
    await parentWithResult();
    await run(fx.deps(), { fromRunId: PARENT, instruction: 'yes' });
    expect(put().body.command).toEqual(resumeCommand('yes'));
  });

  it('[ac:ac-odmowa-run-parent-nie-zostawia-wpisu] a RUN_PARENT_* refusal leaves no row in the registry', async () => {
    // Parents of every refusal, each already in the registry (or not, for NOT_FOUND).
    const running = '01jrunning0000000000000000';
    fx.registry.insert({ runId: running, hostId: 'h_a', ...DISPATCHED });
    const unreadable = '01junreadable0000000000000';
    await parentWithResult({ task: undefined }, unreadable);
    const recipe = '01jrecipe00000000000000000';
    await parentWithResult({ outcome: 'failed', reason: 'recipe-modified' }, recipe);
    await parentWithResult();
    const child = '01jchild0000000000000000cd';
    await fx.pushRunRecord(child, parentRecord({ runId: child, parentRunId: PARENT }), {}, { base: PARENT });
    const before = fx.rowsWithParent();

    const codes: string[] = [];
    for (const fromRunId of ['01jnobody00000000000000000', running, unreadable, recipe, PARENT]) {
      codes.push((await refusal(run(fx.deps({ newRunId: () => '01jnewrun00000000000000000' }), { fromRunId }))).code);
    }
    expect(codes).toEqual([
      'RUN_PARENT_NOT_FOUND',
      'RUN_PARENT_WITHOUT_RESULT',
      'RUN_RECORD_UNREADABLE',
      'RUN_PARENT_RECIPE_MODIFIED',
      'RUN_PARENT_SUPERSEDED',
    ]);
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jnewrun00000000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:7bo43wak] a call must name a workflow with its artifact or a parent Run: fromRunId alone is enough, nothing at all is INVALID_ARGS', async () => {
    await parentWithResult();
    const none = await refusal(runRemote(fx.deps(), { threadId: 't1' }));
    expect(none.code).toBe('INVALID_ARGS');
    expect(none.message).toContain('`workflow`');
    const result = await run(fx.deps(), { fromRunId: PARENT });
    expect(put().url).toBe(`/runs/${result.runId}`);
    // The parent's legacy `plan` is written as `plans` (M56 `1kvkuthm`).
    expect(taskOf(put().body).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p1.md' });
  });

  it('[entity:run-remote] a parent already accepted (its tip an ancestor of HEAD) is no refusal: the continuation starts from its result', async () => {
    const resultSha = await parentWithResult();
    await fx.acceptShadow(PARENT);
    await run(fx.deps(), { fromRunId: PARENT });
    expect(put().body.baseSha).toBe(resultSha);
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
  });

  /**
   * 2.1.101 (`fdu51xri`): the Run Agent commits from the plan file at most its
   * field `applied` (M63 `6nyj9gs2`), so the plan at the base sha may carry
   * `applied: true` — with the parent's content otherwise.
   */
  const PLAN_REL = 'ws/app/plans/p1.md';
  const MARKED_PLAN = '---\ntype: plan\ntitle: P1\napplied: true\n---\n# P1\n';
  const parentWithMarkedPlan = async (): Promise<string> => {
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', ...DISPATCHED });
    return fx.pushRunRecord(PARENT, parentRecord({ outcome: 'done' }), {
      [`ws/app/pages/${PARENT}.md`]: `# by Run ${PARENT}\n`,
      [PLAN_REL]: MARKED_PLAN,
    });
  };

  it('[section:fdu51xri] a continuation whose plan at the base sha has applied: true is no refusal: the order starts from the parent\'s result with the parent\'s plan', async () => {
    const resultSha = await parentWithMarkedPlan();

    const result = await run(fx.deps(), { fromRunId: PARENT });

    const { body } = put();
    expect(put().url).toBe(`/runs/${result.runId}`);
    expect(body.baseSha).toBe(resultSha);
    expect(taskOf(body).artifact).toEqual({ kind: 'plans', projectId: 'app', path: 'p1.md' });
    expect(body.continuation).toEqual({ parentRunId: PARENT });
    // The plan at the base sha is the parent's plan, the flag being its only change.
    expect(await git(['show', `${resultSha}:${PLAN_REL}`], fx.repo)).toBe(MARKED_PLAN.trimEnd());
    expect(fx.rowsWithParent().find((r) => r.run_id === result.runId)?.parent_run_id).toBe(PARENT);
  });

  it('[section:fdu51xri] a parent already accepted whose shadow brought applied: true (the flag at HEAD too) is still continued from its result', async () => {
    const resultSha = await parentWithMarkedPlan();
    await fx.acceptShadow(PARENT);
    expect(await git(['show', `HEAD:${PLAN_REL}`], fx.repo)).toContain('applied: true');

    await run(fx.deps(), { fromRunId: PARENT });

    expect(put().body.baseSha).toBe(resultSha);
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
  });

  it('[section:1la4achf] run_remote does not mark the plan as applied — neither a fresh order nor a continuation, also when the parent\'s shadow carries the flag', async () => {
    await parentWithMarkedPlan();
    const planAbs = path.join(fx.plansDir, 'p1.md');
    const before = fs.readFileSync(planAbs, 'utf8');
    const headBefore = await git(['rev-parse', 'HEAD'], fx.repo);
    const tipBefore = await fx.upstreamTip();

    await run(fx.deps(), {});
    await run(fx.deps(), { fromRunId: PARENT });

    expect(stub.requests).toHaveLength(2);
    // The local plan stays as it was: the flag arrives only with the Run's shadow, never from M55.
    expect(fs.readFileSync(planAbs, 'utf8')).toBe(before);
    expect(before).not.toContain('applied');
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(headBefore);
    expect(await fx.upstreamTip()).toBe(tipBefore);
    expect(await git(['show', `main:${PLAN_REL}`], fx.bare)).not.toContain('applied');
  });

  it('[ac:ac-run-remote-z-fromrunid-remote-runu-kt-2] run_remote with fromRunId of a Remote Run whose artifact\'s file from `task` is not at the base sha ends with RUN_PARENT_ARTIFACT_MISSING — also a path out of the root — no row, no PUT', async () => {
    await parentWithResult({ task: planTask('gone.md') });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_PARENT_ARTIFACT_MISSING');
    expect(err.message).toContain('gone.md');
    const outside = '01joutside0000000000000000';
    await parentWithResult({ task: planTask('../../workspace.json') }, outside);
    expect((await refusal(run(fx.deps(), { fromRunId: outside }))).code).toBe('RUN_PARENT_ARTIFACT_MISSING');
    expect(fx.rows().map((r) => r.run_id).sort()).toEqual([PARENT, outside].sort());
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:run-remote] a project of the parent\'s `task` — the Remote Run\'s or the artifact\'s — outside the workspace ends with RUN_PROJECT_NOT_FOUND — no row, no PUT', async () => {
    const ghostRun = '01jghostrun000000000000000';
    await parentWithResult({ task: { ...planTask(), projectId: 'ghost' } }, ghostRun);
    const ghostArtifact = '01jghostartifact0000000000';
    await parentWithResult({ task: planTask('p1.md', 'ghost') }, ghostArtifact);
    for (const fromRunId of [ghostRun, ghostArtifact]) {
      expect((await refusal(run(fx.deps(), { fromRunId }))).code, fromRunId).toBe('RUN_PROJECT_NOT_FOUND');
    }
    expect(fx.rows().map((r) => r.run_id).sort()).toEqual([ghostRun, ghostArtifact].sort());
    expect(stub.requests).toHaveLength(0);
  });

  /** The parent's result ref brought into the local repository, as an earlier fetch would have left it. */
  const fetchParentRef = (id = PARENT) => git(['fetch', 'origin', `+refs/runs/${id}/work:refs/runs/${id}/work`], fx.repo);

  it('[ac:ac-kontynuacja-bez-upstreamu-konczy-sie] a continuation without an upstream of the current branch ends with RUN_NO_UPSTREAM — no row and no PUT', async () => {
    await parentWithResult();
    await fetchParentRef();
    await git(['branch', '--unset-upstream'], fx.repo);
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_NO_UPSTREAM');
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-z-repo-spoza-repozytoriow] a continuation on another host whose gateway does not serve the order\'s `repo` ends with RUN_REJECTED carrying the field `repo`', async () => {
    await parentWithResult();
    const other = new RunsApiStub();
    try {
      fx.hosts.push(host('b', await other.listen(), { capabilities: CONTINUATION }));
      // Host b's gateway serves another repository only: the synchronous rejection names `repo`.
      const gatewayRepos = new Set(['https://github.com/acme/elsewhere.git']);
      other.reply = (req) =>
        gatewayRepos.has(req.body.repo as string)
          ? { status: 202, body: { runId: req.url.split('/').pop(), state: 'queued' } }
          : { status: 400, body: { code: 'invalid_request', message: "The repository is not on this host's allowed list.", field: 'repo' } };
      const err = await refusal(run(fx.deps({ newRunId: () => '01jrejected0000000000000000' }), { fromRunId: PARENT, host: 'b' }));
      expect(err.code).toBe('RUN_REJECTED');
      expect(err.extra).toEqual({ field: 'repo' });
      expect(other.requests).toHaveLength(1);
      // The order's `repo` is the cleared remote of the current branch's upstream.
      expect(other.requests[0]!.body.repo).toBe(fx.bare);
      expect(other.requests[0]!.body.continuation).toEqual({ parentRunId: PARENT });
      // The `4xx` deletes the continuation's row; the parent's stays.
      expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    } finally {
      await other.close();
    }
  });

  it('[section:fdu51xri] a failed fetch() is no refusal: the parent is recognized from the local refs and the continuation is ordered', async () => {
    const resultSha = await parentWithResult();
    await fetchParentRef();
    const fetch = vi.spyOn(fx.git, 'fetch').mockResolvedValue({ status: 'error', ahead: null, behind: null, message: 'network unreachable' });
    const result = await run(fx.deps(), { fromRunId: PARENT });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(put().body.baseSha).toBe(resultSha);
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
    expect(fx.registry.get(result.runId)?.parentRunId).toBe(PARENT);
  });

  it('[section:fdu51xri] the order of the parent\'s refusals: a handoff without a run id before an unreadable task, an unreadable task before `recipe-modified`', async () => {
    // No run id and no task: the missing id is checked first.
    const noIdNoTask = '01jnoidnotask0000000000000';
    await parentWithResult({ handoff: { summary: 'x', decisions: [], conflicts: [], commits: [] }, task: undefined }, noIdNoTask);
    // An unreadable task and `recipe-modified`: the unreadable task is checked first.
    const both = '01jboth0000000000000000000';
    await parentWithResult({ task: { ...planTask(), projectId: 7 }, outcome: 'failed', reason: 'recipe-modified' }, both);
    const before = fx.rowsWithParent();
    expect((await refusal(run(fx.deps(), { fromRunId: noIdNoTask }))).code).toBe('RUN_PARENT_WITHOUT_RESULT');
    expect((await refusal(run(fx.deps(), { fromRunId: both }))).code).toBe('RUN_RECORD_UNREADABLE');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:fdu51xri] the parent\'s supersession is computed on demand: resolveShadow is asked with `supersession: true`', async () => {
    await parentWithResult();
    const resolve = vi.spyOn(fx.git, 'resolveShadow');
    await run(fx.deps(), { fromRunId: PARENT });
    expect(resolve).toHaveBeenCalledWith(`${PARENT}/work`, expect.anything(), { supersession: true });
    expect(put().body.continuation).toEqual({ parentRunId: PARENT });
  });

  /** 2.1.97 — the human rejection of the parent's shadow (M56 `a6jfkb91`), through the real rejection over the real primitive. */
  const rejectParent = async (resultSha: string, id = PARENT) => {
    const ref = `${id}/work`;
    return rejectShadow({ git: fx.git }, { ref, expectedTipSha: resultSha, expectedRejectSet: [{ id: ref, tipSha: resultSha }] });
  };

  it('[section:fdu51xri] [section:zozdbd1a] a parent whose shadow a human rejected is a missing ref: a new continuation from it ends with RUN_PARENT_WITHOUT_RESULT — no row, no PUT', async () => {
    const resultSha = await parentWithResult();
    await fetchParentRef();
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBe(resultSha);

    const answer = await rejectParent(resultSha);
    expect(answer).toEqual({ rejected: [`${PARENT}/work`], outcome: 'deleted' });
    // The rejection removed the ref locally and on the remote: the continuation's fetch() cannot bring it back.
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBeNull();
    expect((await git(['ls-remote', fx.bare, `refs/runs/${PARENT}/work`], fx.repo)).trim()).toBe('');
    const before = fx.rowsWithParent();

    const err = await refusal(run(fx.deps({ newRunId: () => '01jafterreject000000000000' }), { fromRunId: PARENT }));
    // The master does not tell a rejected parent from a ref deleted outside the app: the code is that of a parent without a result.
    expect(err.code).toBe('RUN_PARENT_WITHOUT_RESULT');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jafterreject000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:3k0yvmrn] [section:28fe18e4] the parent of a continuation in progress is rejected all the same — the Runs registry is not consulted, and a new continuation from it ends with RUN_PARENT_WITHOUT_RESULT', async () => {
    const resultSha = await parentWithResult();
    await fetchParentRef();
    // A child ordered from the parent and still running: a registry row, no result ref yet.
    const CHILD = '01jchildrunning00000000000';
    fx.registry.insert({ runId: CHILD, hostId: 'h_a', parentRunId: PARENT });
    expect(await fx.git.shadowTip(`${CHILD}/work`)).toBeNull();

    // The human's rejection goes through and deletes the parent's ref — the protective rule binds only the automatic retention.
    const answer = await rejectParent(resultSha);
    expect(answer.outcome).toBe('deleted');
    expect(answer.rejected).toEqual([`${PARENT}/work`]);
    expect(await fx.git.shadowTip(`${PARENT}/work`)).toBeNull();
    // The registry is left as it was: the child's row stays, its end (`parent-not-found`) is the runner's result.
    expect(fx.registry.get(CHILD)?.parentRunId).toBe(PARENT);
    expect(fx.registry.get(PARENT)).not.toBeNull();

    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_PARENT_WITHOUT_RESULT');
    expect(stub.requests).toHaveLength(0);
  });

  /** 2.1.109 (`0105vx9s`): the push of the current branch before the registry row. */
  it('[ac:ac-kontynuacja-wypycha-biezaca-galaz-na] [ac:ac-sha-bazy-kontynuacji-ktora-wypchnela] a continuation pushes the current branch before its registry row, and its base stays the tip of the parent\'s result ref', async () => {
    const resultSha = await parentWithResult();
    const head = await commitLocally(fx, 'ws/app/pages/local.md', '# local\n');
    expect(await fx.upstreamTip()).not.toBe(head);
    const publishBranch = vi.spyOn(fx.git, 'publishBranch');
    const insert = vi.spyOn(fx.registry, 'insert');

    const child = await run(fx.deps(), { fromRunId: PARENT });

    expect(await fx.upstreamTip()).toBe(head);
    expect(publishBranch).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(publishBranch.mock.invocationCallOrder[0]!).toBeLessThan(insert.mock.invocationCallOrder[0]!);
    const { body } = put();
    expect(body.baseSha).toBe(resultSha);
    expect(body.baseSha).not.toBe(head);
    expect(fx.registry.get(child.runId)?.parentRunId).toBe(PARENT);
  });

  it('[ac:ac-odrzucony-push-biezacej-galezi-daje-o] a rejected push of the current branch refuses the continuation with no registry row and no PUT', async () => {
    await parentWithResult();
    const remoteTip = await fx.pushFromOtherClone('ws/app/pages/other.md', '# other\n');
    const head = await commitLocally(fx, 'ws/app/pages/local.md', '# local\n');
    const before = fx.rowsWithParent();

    const err = await refusal(run(fx.deps({ newRunId: () => '01jrejectedpush00000000000' }), { fromRunId: PARENT }));

    expect(err.code).toBe('RUN_PUBLISH_FAILED');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jrejectedpush00000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(head);
    expect(await fx.upstreamTip()).toBe(remoteTip);
  });

  it('2.1.111 (`0105vx9s`): a continuation on a detached HEAD ends with RUN_NO_BRANCH at the push (its fetch refuses nothing); without a detected repository with GIT_UNAVAILABLE', async () => {
    await parentWithResult();
    // On a detached HEAD the continuation's fetch() is skipped: the parent's ref must already be local.
    await fetchParentRef();
    await git(['checkout', '--detach'], fx.repo);
    const before = fx.rowsWithParent();
    expect((await refusal(run(fx.deps(), { fromRunId: PARENT }))).code).toBe('RUN_NO_BRANCH');

    const deps = fx.deps();
    const noRepo = wrapGit(deps.git, { probeRepo: async () => null });
    expect((await refusal(run({ ...deps, git: noRepo }, { fromRunId: PARENT }))).code).toBe('GIT_UNAVAILABLE');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  /**
   * 2.1.116 (`1ebjftvg`): the task of a parent `brief-implementation` Remote Run of the brief `b1.md` of
   * `spec`, ordered in `app` — a record from before 2.1.121, whose artifact's project differs from the
   * Remote Run's; a continuation copies the parent's task as it is.
   */
  const PARENT_BRIEF_TASK = {
    version: 1,
    projectId: 'app',
    workflow: 'brief-implementation',
    artifact: { kind: 'brief', projectId: 'spec', path: 'b1.md' },
  };
  const briefParent = async (task: Record<string, unknown> = PARENT_BRIEF_TASK) => {
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
    return parentWithResult({ task });
  };

  it('[ac:ac-kontynuacja-runu-z-wejsciem-brief-prz] [section:m737nwsx] a continuation of a brief-implementation Remote Run passes the human\'s answer from the instruction to the resumed run as `--answer`, with the parent\'s brief as its artifact', async () => {
    const resultSha = await briefParent();
    const answer = 'Take option B: keep the old endpoint.';

    const child = await run(fx.deps(), { fromRunId: PARENT, instruction: answer });

    const { body } = put();
    expect(body).not.toHaveProperty('agent');
    expect(body.command).toEqual(resumeCommand(answer));
    expect(taskOf(body)).toEqual({ ...PARENT_BRIEF_TASK, resumeId: RESUME });
    // 2.1.116 (`e9ce6072`): the closed shape — `continuation` is `{ parentRunId }` alone.
    expect(body.continuation).toEqual({ parentRunId: PARENT });
    expect(body.baseSha).toBe(resultSha);
    // `arzrwkiq`: no timeout without the parameter.
    expect(body).not.toHaveProperty('timeoutMinutes');
    expect(fx.registry.get(child.runId)).toMatchObject({
      parentRunId: PARENT,
      artifactKind: 'brief',
      artifactProjectId: 'spec',
      artifactPath: 'b1.md',
      resumeId: RESUME,
    });
    expect(fx.fullRow(child.runId)).toMatchObject({ project_id: 'app', workflow: 'brief-implementation' });
  });

  it('[section:0105vx9s] a continuation of a brief Remote Run reads the brief at the base sha in the briefs of its specification project — no plan', async () => {
    const resultSha = await briefParent();
    const showFile = vi.spyOn(fx.git, 'showFile');
    await run(fx.deps(), { fromRunId: PARENT, instruction: 'yes' });
    const reads = showFile.mock.calls.map((c) => [String(c[0]), String(c[1])]);
    expect(reads.some(([, p]) => p.includes(`${path.sep}plans${path.sep}`))).toBe(false);
    expect(reads).toContainEqual([resultSha, path.join(fx.home, 'spec', '.claude4spec', 'briefs', 'b1.md')]);
    expect(stub.requests).toHaveLength(1);
  });

  it('[section:j8svkkoq] a brief parent whose `task` carries no artifact project ends with RUN_RECORD_UNREADABLE', async () => {
    await briefParent({ ...PARENT_BRIEF_TASK, artifact: { kind: 'brief', path: 'b1.md' } });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT, instruction: 'yes' }));
    expect(err.code).toBe('RUN_RECORD_UNREADABLE');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-runu-z-wejsciem-plan-prze] a continuation passes a non-empty answer from the instruction to the resumed workflow run as `--answer`', async () => {
    await parentWithResult();

    await run(fx.deps(), { fromRunId: PARENT, instruction: 'Keep the old endpoint.' });

    const { body } = put();
    expect(body).not.toHaveProperty('agent');
    expect(body.command).toEqual(resumeCommand('Keep the old endpoint.'));
    expect(taskOf(body)).toEqual({ ...planTask(), resumeId: RESUME });
    expect(body.continuation).toEqual({ parentRunId: PARENT });
  });

  it('a continuation with `agent: brief-implementation` ends with INVALID_ARGS before the push and the registry row', async () => {
    await parentWithResult();
    const publishBranch = vi.spyOn(fx.git, 'publishBranch');
    const before = fx.rowsWithParent();

    const err = await refusal(run(fx.deps(), { fromRunId: PARENT, agent: 'brief-implementation' }));

    expect(err.code).toBe('INVALID_ARGS');
    expect(err.message).toContain('`agent`');
    expect(publishBranch).not.toHaveBeenCalled();
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:run-remote] the version check and the trust read the base sha of the continuation (the parent\'s result)', async () => {
    // The parent's result pins a c4s lower than the definition's minimum; the upstream does not.
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', ...DISPATCHED });
    await fx.pushRunRecord(PARENT, parentRecord(), {
      'ws/.c4s-runner/environment.json': JSON.stringify({ schemaVersion: 1, c4sVersion: '0.0.1' }),
    });
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-remote-runu-z-plikiem-prz] [section:kcxoa7qg] 2.2.47: a continuation whose run file at the base sha is at `$schemaVersion: 4` and whose recipe pins an older c4s ends with RUN_C4S_VERSION_INCOMPATIBLE, no row and no PUT; a run file at 3 gives no refusal', async () => {
    const runFile = `ws/app/workflow-runs/${RESUME}.json`;
    const pinned = { 'ws/.c4s-runner/environment.json': JSON.stringify({ schemaVersion: 1, c4sVersion: '2.2.30' }) };
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', ...DISPATCHED });
    await fx.pushRunRecord(PARENT, parentRecord(), { ...pinned, [runFile]: JSON.stringify({ $schemaVersion: 4, id: RESUME }) });
    const before = fx.rowsWithParent();
    const err = await refusal(run(fx.deps(), { fromRunId: PARENT }));
    expect(err.code).toBe('RUN_C4S_VERSION_INCOMPATIBLE');
    expect(err.message).toContain(`${RESUME}.json`);
    expect(err.message).toContain('$schemaVersion 4');
    expect(err.hint).toContain('c4sVersion');
    expect(fx.rowsWithParent()).toEqual(before);
    expect(stub.requests).toHaveLength(0);

    const other = '01jrunfilev300000000000000';
    fx.registry.insert({ runId: other, hostId: 'h_a', ...DISPATCHED });
    await fx.pushRunRecord(other, parentRecord({ runId: other, resultRef: `refs/runs/${other}/work` }), {
      ...pinned,
      [runFile]: JSON.stringify({ $schemaVersion: 3, id: RESUME }),
    });
    await run(fx.deps(), { fromRunId: other });
    expect(stub.requests).toHaveLength(1);
  });

  it('[ac:ac-kanal-agenta-odmawia-kontynuacji-lanc] [section:a7zq1uuk] [section:yckf19t3] the agent\'s channel refuses a chain ordered from another project, from a window or without a row with RUN_NOT_DISPATCHED — no row, no PUT; an unknown parent stays RUN_PARENT_NOT_FOUND', async () => {
    const fromDocs = '01jfromdocs000000000000000';
    await parentWithResult({}, fromDocs);
    fx.registry.delete(fromDocs);
    fx.registry.insert({ runId: fromDocs, hostId: 'h_a', threadId: 't-docs', threadProjectId: 'docs' });
    const fromWindow = '01jfromwindow0000000000000';
    await parentWithResult({}, fromWindow);
    fx.registry.delete(fromWindow);
    fx.registry.insert({ runId: fromWindow, hostId: 'h_a' });
    const noRow = '01jnorow000000000000000000';
    await fx.pushRunRecord(noRow, parentRecord({ runId: noRow, resultRef: `refs/runs/${noRow}/work` }), { 'ws/app/pages/n.md': '# n\n' });
    const before = fx.rowsWithParent();
    for (const fromRunId of [fromDocs, fromWindow, noRow]) {
      const err = await refusal(runRemote(fx.deps({ newRunId: () => '01jnewrun00000000000000000' }), { threadId: 't1', channel: 'agent', fromRunId }));
      expect(err.code, fromRunId).toBe('RUN_NOT_DISPATCHED');
    }
    expect((await refusal(runRemote(fx.deps(), { threadId: 't1', channel: 'agent', fromRunId: '01jzzzzzzzzzzzzzzzzzzzzzzz' }))).code).toBe(
      'RUN_PARENT_NOT_FOUND',
    );
    expect(fx.rowsWithParent()).toEqual(before);
    expect(fx.registry.get('01jnewrun00000000000000000')).toBeNull();
    expect(stub.requests).toHaveLength(0);
    // The REST channel continues the same parent of its project, whoever ordered it.
    const child = await runRemote(fx.deps(), { threadId: null, channel: 'rest', fromRunId: fromWindow });
    expect(fx.registry.get(child.runId)?.parentRunId).toBe(fromWindow);
  });

  it('[section:1ebjftvg] [section:a7zq1uuk] the REST channel: an answer goes with `--answered-by user`, the child inherits the parent row\'s thread pair; a parent of another project is RUN_PARENT_NOT_FOUND', async () => {
    await parentInState('waiting');
    const child = await runRemote(fx.deps(), { threadId: null, channel: 'rest', fromRunId: PARENT, instruction: 'Take B.' });
    expect(put().body.command).toEqual(resumeCommand('Take B.', 'app', RESUME, 'user'));
    expect(fx.fullRow(child.runId)).toMatchObject({ thread_id: DISPATCHED.threadId, thread_project_id: DISPATCHED.threadProjectId });
    const docsParent = '01jdocsparent0000000000000';
    await parentWithResult({ task: planTask('p1.md', 'docs') }, docsParent);
    const err = await refusal(runRemote(fx.deps(), { threadId: null, channel: 'rest', fromRunId: docsParent }));
    expect(err.code).toBe('RUN_PARENT_NOT_FOUND');
    expect(stub.requests).toHaveLength(1);
  });
});

/**
 * 2.1.129 (M55 `co15xdon`, `e9ce6072`, `gwi3zty5`, `fvmgyimv`, `gsw1z1h3`) — a first order runs the
 * workflow of a Workflow project in the version of its latest release: the marker in `--release-sha`,
 * the settings in `--set`, the refusals of the release and of the repository, no draft.
 */
describe('run_remote of a Workflow project\'s latest release (M55 2.1.129)', () => {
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

  const put = () => {
    expect(stub.requests).toHaveLength(1);
    return stub.requests[0]!;
  };

  /** The order with a spy on the start commit, to tell whether step 3 ran. */
  const withCommitSpy = (over: Partial<RunRemoteDeps> = {}) => {
    const deps = fx.deps(over);
    const realGit = deps.git;
    const commitProject = vi.fn((o: { subject: string; body?: string; trailers: Record<string, string> }) => realGit.commitProject(o));
    return { deps: { ...deps, git: wrapGit(realGit, { commitProject }) }, commitProject };
  };

  it('[ac:ac-command-pierwszego-zlecenia-remote-ru] the first order\'s `command` carries `--release-sha` with the marker sha of the Workflow project\'s latest release', async () => {
    await run(fx.deps(), {});
    const command = put().body.command as string[];
    expect(command.slice(0, 6)).toEqual(['c4s', 'run-workflow', 'plan-execution', 'p1.md', '--release-sha', fx.markerSha]);
    expect(command).not.toContain('--draft');
  });

  it('[ac:ac-command-pierwszego-zlecenia-remote-ru-2] the first order\'s `command` carries `--set <key>=<value>` for each setting value given, in order; none without settings', async () => {
    await run(fx.deps(), { settings: { maxRounds: '3', mode: 'strict', retry: true } });
    const command = put().body.command as string[];
    expect(command).toEqual([
      'c4s',
      'run-workflow',
      'plan-execution',
      'p1.md',
      '--release-sha',
      fx.markerSha,
      '--set',
      'maxRounds=3',
      '--set',
      'mode=strict',
      '--set',
      'retry=true',
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
    // The task carries neither the marker nor the settings.
    expect(Object.keys(put().body.task as object).sort()).toEqual(['artifact', 'projectId', 'version', 'workflow']);
    stub.requests.length = 0;
    await run(fx.deps(), {});
    expect(put().body.command).not.toContain('--set');
  });

  it('[section:gwi3zty5] [ac:ac-wartosc-ustawienia-zawierajaca-progre] a setting value or key with `{{resultFile}}` or (2.2.30) `{{progressFile}}` is INVALID_ARGS before the start commit and the registry row', async () => {
    for (const settings of [
      { note: `x${RESULT_FILE_MARKER}` },
      { [RESULT_FILE_MARKER]: 'x' },
      { note: PROGRESS_FILE_MARKER },
      { note: `see ${PROGRESS_FILE_MARKER} here` },
      { [PROGRESS_FILE_MARKER]: 'x' },
      { 'a=b': 'x' },
      { k: { nested: true } },
    ]) {
      const { deps, commitProject } = withCommitSpy();
      const err = await refusal(run(deps, { settings: settings as Record<string, unknown> }));
      expect(err.code, JSON.stringify(settings)).toBe('INVALID_ARGS');
      expect(commitProject).not.toHaveBeenCalled();
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-remote-runu-z-polem-draft-ko] an order with `draft` (or `releaseSha`) ends with INVALID_ARGS before the registry row', async () => {
    for (const input of [{ draft: true }, { draft: false }, { releaseSha: fx.markerSha }]) {
      const err = await refusal(run(fx.deps(), input));
      expect(err.code, JSON.stringify(input)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-remote-runu-z-projektem-work] [ac:ac-zlecenie-remote-runu-odrzucone-przy-r] [ac:ac-zlecenie-remote-runu-odrzucone-przy-r-2] a Workflow project without a release ends with WORKFLOW_NOT_RELEASED — no start commit, no registry row, no PUT', async () => {
    write(fx.plansDir, 'p1.md', '# P1 — edited, uncommitted\n');
    const head = await git(['rev-parse', 'HEAD'], fx.repo);
    const { deps, commitProject } = withCommitSpy({ workflowSource: fixtureWorkflowSource(fx.markerSha, { unreleased: ['plan-execution'] }) });
    const err = await refusal(run(deps, {}));
    expect(err.code).toBe('WORKFLOW_NOT_RELEASED');
    expect(commitProject).not.toHaveBeenCalled();
    expect(await git(['rev-parse', 'HEAD'], fx.repo)).toBe(head);
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[section:co15xdon] the other refusals of step 1 carry the local start\'s reasons — an invalid description, a marker out of the history, an id that is no Workflow project — before the start commit', async () => {
    const cases: Array<[Partial<RunRemoteDeps>, RunRemoteInput, string]> = [
      [{ workflowSource: fixtureWorkflowSource(fx.markerSha, { descriptions: { 'plan-execution': { $schema: 'nope' } } }) }, {}, 'WORKFLOW_DESCRIPTION_INVALID'],
      [
        {
          workflowSource: {
            read: () => Promise.reject(new DomainError('RELEASE_CONTENT_UNAVAILABLE', 'the marker is not in the history')),
          },
        },
        {},
        'RELEASE_CONTENT_UNAVAILABLE',
      ],
      [{}, { workflow: 'no-such-workflow-project' }, 'WORKFLOW_INPUT_INVALID'],
      [{ workflowSource: { read: async () => ({ kind: 'not-found' as const }) } }, {}, 'WORKFLOW_INPUT_INVALID'],
    ];
    for (const [over, input, code] of cases) {
      const { deps, commitProject } = withCommitSpy(over);
      const err = await refusal(run(deps, input));
      expect(err.code, code).toBe(code);
      expect(commitProject).not.toHaveBeenCalled();
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-remote-runu-z-projektem-work-2] a Workflow project in another repository than the workspace home ends with RUN_PROJECT_OUTSIDE_HOME — before the start commit and the registry row', async () => {
    const outside = path.join(fx.tmp, 'elsewhere', 'plan-execution');
    write(outside, '.claude4spec/config.json', '{}\n');
    const { deps, commitProject } = withCommitSpy({
      projects: () => [...fx.projects, { id: 'plan-execution', plansRoot: path.join(outside, '.claude4spec', 'plans') }],
    });
    const err = await refusal(run(deps, {}));
    expect(err.code).toBe('RUN_PROJECT_OUTSIDE_HOME');
    expect(err.message).toContain('plan-execution');
    expect(commitProject).not.toHaveBeenCalled();
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-zlecenie-remote-runu-ktorego-marker-w] an order whose release marker is no ancestor of the base sha ends with RUN_WORKFLOW_RELEASE_NOT_PUSHED — after the push, before the registry row', async () => {
    // A commit outside the history of the branch: its tree is HEAD\'s, its parent none.
    const dangling = await git(['commit-tree', 'HEAD^{tree}', '-m', 'release elsewhere'], fx.repo);
    const err = await refusal(run(fx.deps({ workflowSource: fixtureWorkflowSource(dangling) }), {}));
    expect(err.code).toBe('RUN_WORKFLOW_RELEASE_NOT_PUSHED');
    expect(err.message).toContain(dangling);
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-wiersz-rejestru-runu-zleconego-z-plan] [ac:ac-zlecenie-remote-runu-niesie-w-task-na] the registry row carries the Remote Run\'s project, the Workflow project\'s id and the artifact; `task.workflow` is that id', async () => {
    const result = await run(fx.deps(), {});
    expect(taskOf(put().body).workflow).toBe('plan-execution');
    expect(fx.fullRow(result.runId)).toMatchObject({
      project_id: 'app',
      workflow: 'plan-execution',
      artifact_kind: 'plans',
      artifact_project_id: 'app',
      artifact_path: 'p1.md',
      task_version: 1,
    });
  });
});

/**
 * 2.1.97 (M55 `1la4achf`, `28fe18e4`) — the Runs module neither rejects a
 * shadow nor deletes shadow refs: the rejection is M56's, and the automatic
 * retention is not performed by the master at all.
 */
describe('Runs module after the shadow rejection (M55 1la4achf)', () => {
  it('[section:1la4achf] [section:28fe18e4] no source of the Runs module rejects a shadow or deletes a shadow ref — the rejection lives in M56', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const sources = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(sources).toContain('run-remote.ts');
    for (const file of sources) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text, file).not.toMatch(/\bdeleteShadowRefs\b/);
      expect(text, file).not.toMatch(/\brejectShadow\b/);
      expect(text, file).not.toMatch(/update-ref['"]?\s*,\s*['"]-d/);
    }
    // The rejection operation is M56's: its service exists outside the Runs module.
    expect(fs.existsSync(path.join(dir, '../services/release-reject-shadow.ts'))).toBe(true);
  });
});
