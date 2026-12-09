/**
 * 2.1.129 — M66 (Workflow Runs), `1rjdg8u6`, `vhzwphy5`, `1pt9rpzs`: the start
 * reads the description of a Workflow project from the tree of the marker of
 * its LATEST release, keeps the release and the marker SHA in the run file
 * (`$schemaVersion: 3`), refuses with the registry's availability reasons and
 * validates the settings; a resume reads the description by the file's
 * `releaseSha`, and a run file of another version is not resumed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { releaseLoopLock, resetLoopLocksForTests } from './run-state.js';
import { admitWorkflowStart, WorkflowStartRefusalError, type WorkflowStartProject, type WorkflowStartRequest } from './start.js';
import type { WorkflowDescriptionSource, WorkflowDescriptionVersion } from './workflow-candidates.js';
import {
  TEST_WORKFLOW_RELEASE,
  TEST_WORKFLOW_RELEASE_SHA,
  testWorkflowDescription,
  testWorkflowSource,
} from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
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
  report: stepResultsReport,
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
    expect(admitted.decl).toBe(DECL);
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

  it('[ac:ac-c4s-run-workflow-z-workflowem-ktorego] a node whose contextType the run project lacks is 422 WORKFLOW_UNAVAILABLE with the node and the value', async () => {
    const desc = testWorkflowDescription(DECL);
    (desc.nodes as Record<string, Record<string, unknown>>).work!.contextType = 'no-such-context-type';
    const err = await refusalOf(admitWorkflowStart(project({ workflowSource: source([], { [WORKFLOW_ID]: desc }) }), NEW, deps()));
    expect([err.code, err.status, err.details]).toEqual(['WORKFLOW_UNAVAILABLE', 422, { node: 'work', value: 'no-such-context-type' }]);
  });

  it('an available description no declaration of the engine executes is no WORKFLOW_UNAVAILABLE refusal', async () => {
    const desc = testWorkflowDescription(DECL, { commitRepository: 'code' });
    const err = await refusalOf(admitWorkflowStart(project({ workflowSource: source([], { [WORKFLOW_ID]: desc }) }), NEW, deps()));
    expect(err.code).not.toBe('WORKFLOW_UNAVAILABLE');
    expect([err.code, err.status, err.details]).toEqual(['WORKFLOW_ENGINE_UNSUPPORTED', 501, undefined]);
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

  it('[ac:ac-wznowienie-przebiegu-ktorego-plik-ma] a run file with $schemaVersion 2 is 422 WORKFLOW_RUN_UNSUPPORTED', async () => {
    fs.writeFileSync(path.join(repo, RUNS_DIR, `${RUN_ID}.json`), JSON.stringify({ $schemaVersion: 2, id: RUN_ID, workflow: 'demo-flow' }));
    const err = await refusalOf(admitWorkflowStart(project(), { kind: 'resume', id: RUN_ID }, deps()));
    expect([err.code, err.status]).toEqual(['WORKFLOW_RUN_UNSUPPORTED', 422]);
  });
});
