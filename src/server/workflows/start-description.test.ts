/**
 * 2.1.129 — M66 (Workflow Runs), `1rjdg8u6`, `vhzwphy5`, `1pt9rpzs`: the start
 * reads the description of a Workflow project from the tree of the marker of
 * its LATEST release, keeps the release and the marker SHA in the run file
 * (`$schemaVersion: 3`), refuses with the registry's availability reasons and
 * validates the settings; a resume reads the description by the file's
 * `releaseSha`, and a run file of another version is not resumed. The admitted
 * start carries the description the loop walks; no code declaration executes it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { DomainError } from '../services/tags.js';
import { readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { releaseLoopLock, resetLoopLocksForTests } from './run-state.js';
import { admitWorkflowStart, WorkflowStartRefusalError, type WorkflowStartProject, type WorkflowStartRequest } from './start.js';
import type { WorkflowDescriptionRead, WorkflowDescriptionSource, WorkflowDescriptionVersion } from './workflow-candidates.js';
import {
  TEST_WORKFLOW_RELEASE,
  TEST_WORKFLOW_RELEASE_SHA,
  testWorkflowDescription,
  testWorkflowSource,
} from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
/** M66 `1rjdg8u6`: the id of a new run is the input file's name without its extension. */
const RUN_ID = 'p';
const INPUT = { kind: '', projectId: 'app-spec', path: 'p.md' };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: null, gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

/** The Workflow project `my-workflow`, executed by `DECL`, with two settings. */
const WORKFLOW_ID = 'my-workflow';
const DESCRIPTION = testWorkflowDescription(DECL, {
  settings: { review: { type: 'boolean', default: true }, maxRounds: { type: 'integer', default: 2, minimum: 1, maximum: 5 } },
});

let repo: string;
const gitIn = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const runsRoot = () => ({ rootId: 'workflow-runs', dir: path.join(repo, RUNS_DIR) });

/** A source over `my-workflow` (and `DECL` by its name), recording every read. */
function source(reads: WorkflowDescriptionVersion[] = [], descriptions: Record<string, Record<string, unknown>> = {}): WorkflowDescriptionSource {
  const inner = testWorkflowSource([DECL, { ...DECL, workflow: { ...DECL.workflow, name: WORKFLOW_ID } }], {
    [WORKFLOW_ID]: DESCRIPTION,
    ...descriptions,
  });
  return {
    read: (id, version) => {
      reads.push(version);
      return inner.read(id, version);
    },
  };
}

function project(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  return {
    projectId: 'app-spec',
    projectDir: repo,
    roots: { byKind: (k: string) => (k === 'workflow-runs' ? [root] : []), list: () => [root] } as unknown as WorkflowStartProject['roots'],
    capabilities: { has: () => true },
    repoRootFor: (r) => (r === 'spec' ? repo : null),
    readSetting: () => undefined,
    workflowSource: source(),
    readCommands: () => [{ id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300 }],
    ...over,
  };
}

const deps = () => ({ registry: new Map([[DECL.workflow.name, DECL]]) });
const NEW: WorkflowStartRequest = { kind: 'new', workflowProject: WORKFLOW_ID, input: INPUT };

async function refusalOf(p: Promise<unknown>): Promise<WorkflowStartRefusalError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(WorkflowStartRefusalError);
  return err as WorkflowStartRefusalError;
}

beforeEach(() => {
  resetLoopLocksForTests();
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-start-desc-'));
  fs.mkdirSync(path.join(repo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'README.md'), '# app\n');
  gitIn('add', '-A');
  gitIn('commit', '-q', '-m', 'initial');
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('the start of a run from the latest release of a Workflow project (M66 1rjdg8u6)', () => {
  it('[ac:ac-start-przebiegu-zapisuje-plik-przebie] [ac:ac-start-z-input-project-id-zapisuje-w-i] reads the latest release and writes a v3 file with workflowProject, release, releaseSha and the input project', async () => {
    const reads: WorkflowDescriptionVersion[] = [];
    const admitted = await admitWorkflowStart(project({ workflowSource: source(reads) }), NEW, deps());
    expect(reads).toEqual([{ kind: 'latest' }]);
    expect(admitted.description).toEqual(DESCRIPTION);
    expect(admitted.file).toMatchObject({
      $schemaVersion: 3,
      id: RUN_ID,
      workflowProject: WORKFLOW_ID,
      release: TEST_WORKFLOW_RELEASE,
      releaseSha: TEST_WORKFLOW_RELEASE_SHA,
      // M66 `vhzwphy5`: the key of the artifact kind of the description's input, not the declaration's kind.
      input: { kind: 'plans', projectId: 'app-spec', path: 'p.md' },
    });
    expect(admitted.file.draft).toBeUndefined();
    writeWorkflowRunFile(runsRoot(), admitted.file);
    expect(readWorkflowRunFile(runsRoot(), RUN_ID)).toMatchObject({ $schemaVersion: 3, workflowProject: WORKFLOW_ID, releaseSha: TEST_WORKFLOW_RELEASE_SHA });
  });

  it('[ac:ac-c4s-run-workflow-workflow-artefakt-se] freezes the settings: a given value replaces the default, a key not given takes the default, the commands are copied', async () => {
    const admitted = await admitWorkflowStart(project(), { ...NEW, settings: { review: 'false' } } as WorkflowStartRequest, deps());
    expect(admitted.file.settings).toEqual({
      review: false,
      maxRounds: 2,
      commands: [{ id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300 }],
    });
  });

  it('[ac:ac-plik-przebiegu-ktorego-zestaw-komend] a command set with params is frozen whole and gives run file $schemaVersion 4; without params 3', async () => {
    const withParams = [
      { id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300 },
      {
        id: 'test-files',
        kind: 'check',
        run: 'pnpm vitest run {{files}}',
        timeoutSeconds: 600,
        params: [{ name: 'files', description: 'test files', required: false, multiple: true }],
      },
    ];
    const admitted = await admitWorkflowStart(project({ readCommands: () => withParams }), NEW, deps());
    expect(admitted.file.$schemaVersion).toBe(4);
    expect(admitted.file.settings.commands).toEqual(withParams);
    writeWorkflowRunFile(runsRoot(), admitted.file);
    const text = fs.readFileSync(path.join(repo, RUNS_DIR, `${RUN_ID}.json`), 'utf8');
    expect(JSON.parse(text)).toMatchObject({ $schemaVersion: 4, settings: { commands: withParams } });
    expect(readWorkflowRunFile(runsRoot(), RUN_ID)).toMatchObject({ $schemaVersion: 4, settings: { commands: withParams } });
    releaseLoopLock(repo, RUN_ID);

    // Empty `params` carry nothing: the file stays at 3.
    const emptyParams = [{ id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300, params: [] }];
    const plain = await admitWorkflowStart(project({ readCommands: () => emptyParams }), { ...NEW, forceNew: true } as WorkflowStartRequest, deps());
    expect(plain.file.$schemaVersion).toBe(3);
    writeWorkflowRunFile(runsRoot(), plain.file);
    expect(JSON.parse(fs.readFileSync(path.join(repo, RUNS_DIR, `${plain.file.id}.json`), 'utf8')).$schemaVersion).toBe(3);
  });

  it('[ac:ac-c4s-run-workflow-workflow-artefakt-dr] a draft start reads the working tree and keeps a copy of the description', async () => {
    const reads: WorkflowDescriptionVersion[] = [];
    const admitted = await admitWorkflowStart(project({ workflowSource: source(reads) }), { ...NEW, draft: true } as WorkflowStartRequest, deps());
    expect(reads).toEqual([{ kind: 'draft' }]);
    expect(admitted.file.draft).toBe(true);
    expect(admitted.file.description).toEqual(DESCRIPTION);
    expect(admitted.file.release).toBeUndefined();
    writeWorkflowRunFile(runsRoot(), admitted.file);
    expect(readWorkflowRunFile(runsRoot(), RUN_ID)).toMatchObject({ draft: true, description: DESCRIPTION });
  });

  it('[ac:ac-start-z-kluczem-ustawienia-spoza-dekl] a settings key outside the declarations, or a value against its type, is 422 WORKFLOW_SETTING_INVALID before the loop lock', async () => {
    for (const settings of [{ nope: 1 }, { maxRounds: '9' }, { review: 'maybe' }]) {
      const err = await refusalOf(admitWorkflowStart(project(), { ...NEW, settings } as WorkflowStartRequest, deps()));
      expect([err.code, err.status]).toEqual(['WORKFLOW_SETTING_INVALID', 422]);
    }
    // The lock was never taken: a valid start goes through.
    await expect(admitWorkflowStart(project(), NEW, deps())).resolves.toBeTruthy();
  });

  it('[ac:ac-nieznana-nazwa-workflow-daje-422-work] an id that is no Workflow project of the workspace is 422 WORKFLOW_NOT_FOUND', async () => {
    const err = await refusalOf(admitWorkflowStart(project(), { ...NEW, workflowProject: 'nope' } as WorkflowStartRequest, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_NOT_FOUND', 422]);
  });

  it('[ac:ac-start-workflowu-z-projektu-workflow-b] a Workflow project without a release is 422 WORKFLOW_NOT_RELEASED', async () => {
    const unreleased: WorkflowDescriptionSource = { read: async () => ({ kind: 'not-released' }) };
    const err = await refusalOf(admitWorkflowStart(project({ workflowSource: unreleased }), NEW, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_NOT_RELEASED', 422]);
  });

  it('[ac:ac-c4s-run-workflow-z-workflowem-ktorego-2] a node whose contextType the run project lacks does not refuse the start: the run conditions are checked before each instance', async () => {
    const desc = testWorkflowDescription(DECL);
    (desc.nodes as Record<string, Record<string, unknown>>).work!.contextType = 'no-such-context-type';
    const admitted = await admitWorkflowStart(project({ workflowSource: source([], { [WORKFLOW_ID]: desc }) }), NEW, deps());
    expect(admitted.file).toMatchObject({ id: RUN_ID, workflowProject: WORKFLOW_ID });
    expect(admitted.ctx.capabilities).toBeDefined();
  });

  it('an available description no code declaration matches is admitted: the run executes the description itself', async () => {
    // No declaration of the registry commits to `code`: the description alone drives the run.
    const desc = testWorkflowDescription(DECL, { commitRepository: 'code' });
    const admitted = await admitWorkflowStart(
      project({ workflowSource: source([], { [WORKFLOW_ID]: desc }), repoRootFor: () => repo }),
      NEW,
      { registry: new Map() },
    );
    expect(admitted.start).toBe('new');
    expect(admitted.description).toEqual(desc);
    expect(admitted.ctx.repoRoot).toBe(repo);
  });

  it('the commit repository comes from the description: a project without it is 422 WORKFLOW_NOT_FOUND', async () => {
    const desc = testWorkflowDescription(DECL, { commitRepository: 'code' });
    const err = await refusalOf(admitWorkflowStart(project({ workflowSource: source([], { [WORKFLOW_ID]: desc }) }), NEW, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_NOT_FOUND', 422]);
  });

  it('a next run of the same input gets the suffix -2, -3', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const admitted = await admitWorkflowStart(project(), { ...NEW, forceNew: true } as WorkflowStartRequest, deps());
      writeWorkflowRunFile(runsRoot(), admitted.file);
      releaseLoopLock(repo, admitted.file.id);
      ids.push(admitted.file.id);
    }
    expect(ids).toEqual([RUN_ID, `${RUN_ID}-2`, `${RUN_ID}-3`]);
  });

  it('an explicit releaseSha that is no marker of the project is 409 RELEASE_CONTENT_UNAVAILABLE', async () => {
    const err = await refusalOf(admitWorkflowStart(project(), { ...NEW, releaseSha: 'abc1234' } as WorkflowStartRequest, deps()));
    expect([err.code, err.status]).toEqual(['RELEASE_CONTENT_UNAVAILABLE', 409]);
  });

  it('an invalid description is 422 WORKFLOW_DESCRIPTION_INVALID; draft with releaseSha is 400 INVALID_ARGS', async () => {
    const bad = await refusalOf(
      admitWorkflowStart(project({ workflowSource: source([], { [WORKFLOW_ID]: { ...DESCRIPTION, name: 'old' } }) }), NEW, deps()),
    );
    expect([bad.code, bad.status]).toEqual(['WORKFLOW_DESCRIPTION_INVALID', 422]);
    const both = await refusalOf(admitWorkflowStart(project(), { ...NEW, draft: true, releaseSha: 'abc1234' } as WorkflowStartRequest, deps()));
    expect([both.code, both.status]).toEqual(['INVALID_ARGS', 400]);
  });
});

describe('the resume reads the description by releaseSha (M66 1pt9rpzs)', () => {
  it('[ac:ac-wznowienie-przebiegu-po-nowym-wydaniu] a resume reads by the file\'s releaseSha, never the latest release', async () => {
    const first = await admitWorkflowStart(project(), NEW, deps());
    writeWorkflowRunFile(runsRoot(), first.file);
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'run file', '-m', `C4s-Workflow-Run: ${RUN_ID}\nC4s-Step: start`);
    releaseLoopLock(repo, RUN_ID);
    const reads: WorkflowDescriptionVersion[] = [];
    await admitWorkflowStart(project({ workflowSource: source(reads) }), { kind: 'resume', id: RUN_ID }, deps());
    expect(reads).toEqual([{ kind: 'sha', sha: TEST_WORKFLOW_RELEASE_SHA }]);
  });

  it('a marker no longer in the history is 409 RELEASE_CONTENT_UNAVAILABLE', async () => {
    const first = await admitWorkflowStart(project(), NEW, deps());
    writeWorkflowRunFile(runsRoot(), { ...first.file, releaseSha: '0'.repeat(40) });
    releaseLoopLock(repo, RUN_ID);
    const err = await refusalOf(admitWorkflowStart(project(), { kind: 'resume', id: RUN_ID }, deps()));
    expect([err.code, err.status]).toEqual(['RELEASE_CONTENT_UNAVAILABLE', 409]);
  });

  it('a resume of a done run is 409 WORKFLOW_DONE, without reading the description', async () => {
    const first = await admitWorkflowStart(project(), NEW, deps());
    writeWorkflowRunFile(runsRoot(), { ...first.file, done: true });
    releaseLoopLock(repo, RUN_ID);
    const reads: WorkflowDescriptionVersion[] = [];
    const err = await refusalOf(admitWorkflowStart(project({ workflowSource: source(reads) }), { kind: 'resume', id: RUN_ID }, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_DONE', 409]);
    expect(reads).toEqual([]);
  });

  it('[ac:ac-wznowienie-przebiegu-ktorego-plik-ma] a run file with $schemaVersion 2 is 422 WORKFLOW_RUN_UNSUPPORTED', async () => {
    fs.writeFileSync(path.join(repo, RUNS_DIR, `${RUN_ID}.json`), JSON.stringify({ $schemaVersion: 2, id: RUN_ID, workflow: 'demo-flow' }));
    const err = await refusalOf(admitWorkflowStart(project(), { kind: 'resume', id: RUN_ID }, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_RUN_UNSUPPORTED', 422]);
  });

  it('[ac:ac-wznowienie-przebiegu-z-plikiem-w-wers] a version-3 run file resumes; a version outside 3, 4 is 422 WORKFLOW_RUN_UNSUPPORTED', async () => {
    const first = await admitWorkflowStart(project(), NEW, deps());
    expect(first.file.$schemaVersion).toBe(3);
    writeWorkflowRunFile(runsRoot(), first.file);
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'run file', '-m', `C4s-Workflow-Run: ${RUN_ID}\nC4s-Step: start`);
    releaseLoopLock(repo, RUN_ID);
    const resumed = await admitWorkflowStart(project(), { kind: 'resume', id: RUN_ID }, deps());
    expect(resumed.file).toMatchObject({ $schemaVersion: 3, id: RUN_ID });
    releaseLoopLock(repo, RUN_ID);

    const abs = path.join(repo, RUNS_DIR, `${RUN_ID}.json`);
    const raw = JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(abs, JSON.stringify({ ...raw, $schemaVersion: 5 }));
    const err = await refusalOf(admitWorkflowStart(project(), { kind: 'resume', id: RUN_ID }, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_RUN_UNSUPPORTED', 422]);
    expect(err.message).toMatch(/3, 4/);
  });
});

/** The Workflow project `my-workflow` as its reader sees it: releases with their marker trees, and a working tree. */
interface WorkflowProjectState {
  releases: { name: string; sha: string; description: Record<string, unknown> }[];
  /** The description in the working tree; `null` once it was deleted. */
  working: Record<string, unknown> | null;
}

function historySource(state: WorkflowProjectState, reads: WorkflowDescriptionVersion[] = []): WorkflowDescriptionSource {
  const read = (release: string | null, releaseSha: string | null, description: Record<string, unknown>): WorkflowDescriptionRead => ({
    kind: 'read',
    release,
    releaseSha,
    file: { kind: 'ok', content: JSON.stringify(description), truncated: false },
  });
  return {
    async read(id, version) {
      reads.push(version);
      if (id !== WORKFLOW_ID) return { kind: 'not-found' };
      if (version.kind === 'draft') {
        if (!state.working) throw new Error('the working tree has no description');
        return read(null, null, state.working);
      }
      if (version.kind === 'latest') {
        const latest = state.releases[state.releases.length - 1];
        return latest ? read(latest.name, latest.sha, latest.description) : { kind: 'not-released' };
      }
      const marker = state.releases.find((r) => r.sha.startsWith(version.sha));
      if (!marker) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${version.sha} is no marker`);
      return read(marker.name, marker.sha, marker.description);
    },
  };
}

/** A description of `my-workflow` whose one agent node has `prompt` — the graphs below differ by it. */
function graph(prompt: string): Record<string, unknown> {
  const desc = testWorkflowDescription(DECL);
  (desc.nodes as Record<string, Record<string, unknown>>).work!.prompt = prompt;
  return desc;
}

const SHA_V1 = '1'.repeat(40);
const SHA_V2 = '2'.repeat(40);

describe('the run executes the description of the release marker tree (M66 1rjdg8u6, 59lf33kc, 1pt9rpzs)', () => {
  it('[ac:ac-przebieg-wykonuje-opis-z-drzewa-commi] a start reads the description from the tree of the latest release marker, not from the differing working tree', async () => {
    const state: WorkflowProjectState = {
      releases: [{ name: 'v1', sha: SHA_V1, description: graph('Released work.') }],
      working: graph('Unreleased edit of an agent.'),
    };
    const reads: WorkflowDescriptionVersion[] = [];
    const admitted = await admitWorkflowStart(project({ workflowSource: historySource(state, reads) }), NEW, deps());
    expect(reads).toEqual([{ kind: 'latest' }]);
    expect(admitted.description).toEqual(graph('Released work.'));
    expect(admitted.description).not.toEqual(state.working);
    expect(admitted.file).toMatchObject({ release: 'v1', releaseSha: SHA_V1 });
    // A run on a release carries the marker's SHA, not a copy of the description.
    expect(admitted.file.description).toBeUndefined();
    expect(admitted.file.draft).toBeUndefined();
  });

  it('[ac:ac-zmiana-opisu-w-projekcie-workflow-po] a resume after a new release and after deleting the description runs the graph the run started with', async () => {
    const state: WorkflowProjectState = {
      releases: [{ name: 'v1', sha: SHA_V1, description: graph('Original graph.') }],
      working: graph('Original graph.'),
    };
    const first = await admitWorkflowStart(project({ workflowSource: historySource(state) }), NEW, deps());
    writeWorkflowRunFile(runsRoot(), first.file);
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'run file', '-m', `C4s-Workflow-Run: ${RUN_ID}\nC4s-Step: start`);
    releaseLoopLock(repo, RUN_ID);

    // A new release with another graph, then the description deleted from the working tree.
    state.releases.push({ name: 'v2', sha: SHA_V2, description: graph('Changed graph.') });
    const reads: WorkflowDescriptionVersion[] = [];
    const afterRelease = await admitWorkflowStart(project({ workflowSource: historySource(state, reads) }), { kind: 'resume', id: RUN_ID }, deps());
    expect(afterRelease.description).toEqual(graph('Original graph.'));
    releaseLoopLock(repo, RUN_ID);

    state.working = null;
    const afterDelete = await admitWorkflowStart(project({ workflowSource: historySource(state, reads) }), { kind: 'resume', id: RUN_ID }, deps());
    expect(afterDelete.description).toEqual(graph('Original graph.'));
    expect(afterDelete.file).toMatchObject({ workflowProject: WORKFLOW_ID, release: 'v1', releaseSha: SHA_V1 });
    // Every read went to the run file's marker: never the latest release, never the working tree.
    expect(reads).toEqual([
      { kind: 'sha', sha: SHA_V1 },
      { kind: 'sha', sha: SHA_V1 },
    ]);
  });

  it('a resumed draft run executes its copy, whatever the working tree holds now', async () => {
    const state: WorkflowProjectState = { releases: [], working: graph('Draft graph.') };
    const first = await admitWorkflowStart(project({ workflowSource: historySource(state) }), { ...NEW, draft: true } as WorkflowStartRequest, deps());
    writeWorkflowRunFile(runsRoot(), first.file);
    gitIn('add', '-A');
    gitIn('commit', '-q', '-m', 'run file', '-m', `C4s-Workflow-Run: ${RUN_ID}\nC4s-Step: start`);
    releaseLoopLock(repo, RUN_ID);
    state.working = null;
    const reads: WorkflowDescriptionVersion[] = [];
    const resumed = await admitWorkflowStart(project({ workflowSource: historySource(state, reads) }), { kind: 'resume', id: RUN_ID }, deps());
    expect(resumed.description).toEqual(graph('Draft graph.'));
    expect(reads).toEqual([]);
  });
});
