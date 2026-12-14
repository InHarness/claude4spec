/**
 * 2.1.134 — M66 (Workflow Runs) `vhzwphy5`, `0funew1v`, `0xhb15qq`: the loop
 * writes the run file through the content-write primitive (M42 `544jcpq5`) —
 * the record store of the `workflow-runs` root the project context builds —
 * so every write is an atomic swap with no visible temp file, and its change
 * reaches the interface as `file:changed` with the origin `server`. Fixtures
 * without a store write through the variant without the primitive.
 *
 * Real git and a real watch runtime over a temporary repository; the core
 * reactions collect their WS events, every projection a no-op.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RootRegistry } from '../roots/registry.js';
import { FileWatchRuntime, type WatchSubscriber } from '../fs/watcher.js';
import { ReactionBinder } from '../fs/reactions.js';
import { registerCoreReactions, type CoreReactionContext } from '../workspace/core-reactions.js';
import { bindRegistryReactions, mountRegistryRoots, type MountedRegistry } from '../workspace/root-registry-runtime.js';
import type { Root, WsEvent } from '../../shared/types.js';
import { WORKFLOW_RUNS_KIND } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import {
  newWorkflowRunFile,
  persistWorkflowRunFile,
  readWorkflowRunFile,
  serializeWorkflowRunFile,
  workflowRunsRoot,
  writeWorkflowRunFile,
  type WorkflowRunFileStore,
  type WorkflowRunFileStoreResolver,
} from './run-file.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

registerCoreReactions();

const RUN_ID = 'a';
const INPUT = { kind: 'plans', projectId: 'p', path: 'a.md' };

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
  roles: [role('executor', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

/** A `wait` node at the entry: the loop writes the run file, then its `waiting`, and commits it. */
const WAIT_DESCRIPTION = testWorkflowDescription(DECL, {
  entry: 'ask',
  nodes: { ask: { type: 'wait', reason: 'confirm', question: 'Go on with the plan?' }, done: { type: 'end' } },
  edges: [{ from: 'ask', port: 'answer', to: 'done' }],
});

/** One agent node, then its commit (empty without a change) and the end. */
const AGENT_DESCRIPTION = testWorkflowDescription(DECL, {
  entry: 'work',
  nodes: {
    work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: { summary: { type: 'string' } } } },
    save: { type: 'commit', subject: 'work' },
    done: { type: 'end', reason: 'finished' },
  },
  edges: [
    { from: 'work', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

const NOOP: WatchSubscriber = { onChange: () => {}, onUnlink: () => {} };

function observedCtx(events: WsEvent[]): CoreReactionContext {
  return {
    ws: { broadcast: (e: WsEvent) => void events.push(e) } as unknown as CoreReactionContext['ws'],
    frontmatterIndexer: NOOP,
    anchorInjectionFor: () => NOOP,
    sectionIndexer: NOOP,
    todosIndexer: NOOP,
    linkIndexer: NOOP,
    versionCapture: NOOP,
    entityIndexer: NOOP,
    releaseIndexer: NOOP,
    sidebarReducer: NOOP,
  };
}

type FileChanged = Extract<WsEvent, { kind: 'file:changed' }>;

let dir: string;
let runtime: FileWatchRuntime;
let registry: RootRegistry;
let mounted: MountedRegistry;
let events: WsEvent[];
let scope: ReturnType<FileWatchRuntime['scoped']>;
let scopeSeq = 0;
const USER_ROOTS: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];

/** One context's mounts: a fresh watch scope, the registry mounted in it, the core reactions bound into `events`. */
async function mountContext(): Promise<void> {
  scope = runtime.scoped(`context:run-file-store#${++scopeSeq}`);
  registry = new RootRegistry(USER_ROOTS);
  mounted = await mountRegistryRoots({ cwd: dir, registry, userRoots: USER_ROOTS, w: scope });
  events = [];
  bindRegistryReactions(registry, mounted.sourceByRootId, new ReactionBinder(scope, observedCtx(events)), mounted.namespaceByRootId);
}

/** The store of the CURRENT context, read per call — as the project context hands it to the loop. */
const liveStoreFor: WorkflowRunFileStoreResolver = (rootId) => mounted.runFileStoreByRootId.get(rootId);

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

const runFileEvents = (): FileChanged[] =>
  events.filter((e): e is FileChanged => e.kind === 'file:changed' && e.rootId === WORKFLOW_RUNS_KIND && e.path === `${RUN_ID}.json`);

/** The names in the runs root's directory, temp files included. */
function runsDirEntries(): string[] {
  const root = workflowRunsRoot(dir, registry)!;
  return fs.existsSync(root.dir) ? fs.readdirSync(root.dir).sort() : [];
}

function project(
  description: Record<string, unknown> = WAIT_DESCRIPTION,
  storeFor: WorkflowRunFileStoreResolver = liveStoreFor,
): WorkflowStartProject {
  return {
    projectId: 'p',
    projectDir: dir,
    roots: registry,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
    runFileStoreFor: storeFor,
  };
}

function deps(over: Partial<WorkflowLoopDeps> = {}): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    runTurn: async () => {
      throw new Error('no turn is expected in this case');
    },
    ...over,
  };
}

/** The project's run file store with its `write` replaced; every other member is the real store's. */
function storesWithWrite(
  write: (real: WorkflowRunFileStore, ...args: Parameters<WorkflowRunFileStore['write']>) => ReturnType<WorkflowRunFileStore['write']>,
): WorkflowRunFileStoreResolver {
  const real = mounted.runFileStoreByRootId.get(WORKFLOW_RUNS_KIND)!;
  const proxy = new Proxy(real, {
    get(target, prop) {
      if (prop === 'write') return (...args: Parameters<WorkflowRunFileStore['write']>) => write(target, ...args);
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return (rootId) => (rootId === WORKFLOW_RUNS_KIND ? proxy : undefined);
}

beforeEach(async () => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-file-store-'));
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'initial');
  runtime = new FileWatchRuntime({ fsEvents: false });
  await mountContext();
});

afterEach(async () => {
  resetLoopLocksForTests();
  await runtime.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the run file through the record store (M66 vhzwphy5, 0funew1v; M42 544jcpq5)', () => {
  it('[section:0funew1v] the context builds a json record store for the `workflow-runs` root, over its directory, and the runs root carries it', () => {
    const store = mounted.runFileStoreByRootId.get(WORKFLOW_RUNS_KIND)!;
    expect(store.adapter.format).toBe('json');
    const root = workflowRunsRoot(dir, registry, liveStoreFor)!;
    expect(store.dir).toBe(root.dir);
    expect(root.storeOf!()).toBe(store);
    // Without a resolver (fixtures) the root has none.
    expect(workflowRunsRoot(dir, registry)!.storeOf).toBeUndefined();
  });

  it('[ac:ac-zapis-pliku-przebiegu-przez-petle-daj] a write of the run file by the loop gives `file:changed` with `origin: server`, and leaves no temp file beside it', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'confirm' });

    const changed = runFileEvents();
    expect(changed.length).toBeGreaterThan(0);
    expect(changed[0]).toEqual({ kind: 'file:changed', event: 'add', path: `${RUN_ID}.json`, rootId: WORKFLOW_RUNS_KIND, origin: 'server' });
    expect(changed.every((e) => e.origin === 'server')).toBe(true);

    // The file is whole, in the run file's canonical form; no temp file, hidden or not, is left.
    const root = workflowRunsRoot(dir, registry, liveStoreFor)!;
    const file = readWorkflowRunFile(root, RUN_ID)!;
    expect(file.waiting).toMatchObject({ at: 'ask', reason: 'confirm' });
    expect(fs.readFileSync(path.join(root.dir, `${RUN_ID}.json`), 'utf8')).toBe(serializeWorkflowRunFile(file));
    expect(runsDirEntries()).toEqual([`${RUN_ID}.json`]);
    // The commit `waiting` took the file from the disk, after the queued writes.
    expect(JSON.parse(gitIn('show', `HEAD:.claude4spec/workflow-runs/${RUN_ID}.json`)).waiting).toMatchObject({ reason: 'confirm' });
  });

  it('[ac:ac-zapis-pliku-przebiegu-przez-petle-daj] a run outliving its context: after the scope is disposed and the registry remounted during a turn, the next write still gives `file:changed` with `origin: server` in the new scope', async () => {
    const results = new PendingWorkflowResults();
    let fresh = 0;
    let rebuilt = false;
    const started = await startWorkflowRun(
      project(AGENT_DESCRIPTION),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({
        results,
        runTurn: async (input) => {
          const threadId = 'threadId' in input.thread ? input.thread.threadId : `sub-${++fresh}`;
          // The context the run started in is disposed and a new one mounts the registry again.
          await scope.dispose();
          await mountContext();
          rebuilt = true;
          results.submit(threadId, { node: 'work', path: 'work', status: 'finished', result: { status: 'finished', summary: 'ok' } });
          return { threadId, outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(rebuilt).toBe(true);

    // `events` is the new scope's: the writes after the turn reached it, every one from the server.
    const changed = runFileEvents();
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((e) => e.origin === 'server')).toBe(true);
    expect(changed.at(-1)).toMatchObject({ kind: 'file:changed', path: `${RUN_ID}.json`, rootId: WORKFLOW_RUNS_KIND, origin: 'server' });
    expect(runsDirEntries()).toEqual([`${RUN_ID}.json`]);
  });

  it('[section:vhzwphy5] no read of the tree runs while a write is in flight: the snapshot before an agent holds no temp file of the queued write', async () => {
    // Every write keeps the primitive's hidden temp file on disk for a while before it goes through the real store.
    const tmpName = `.${RUN_ID}.json.tmp`;
    const stores = storesWithWrite(async (real, rel, file, opts) => {
      const tmp = path.join(real.dir, tmpName);
      fs.mkdirSync(real.dir, { recursive: true });
      fs.writeFileSync(tmp, 'in flight');
      await new Promise((resolve) => setTimeout(resolve, 40));
      fs.rmSync(tmp, { force: true });
      return real.write(rel, file, opts);
    });
    const results = new PendingWorkflowResults();
    const seen: { file: WorkflowRunFile | null } = { file: null };
    let fresh = 0;
    const started = await startWorkflowRun(
      project(AGENT_DESCRIPTION, stores),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({
        results,
        runTurn: async (input) => {
          const threadId = 'threadId' in input.thread ? input.thread.threadId : `sub-${++fresh}`;
          seen.file = readWorkflowRunFile(workflowRunsRoot(dir, registry)!, RUN_ID);
          results.submit(threadId, { node: 'work', path: 'work', status: 'finished', result: { status: 'finished', summary: 'ok' } });
          return { threadId, outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });

    const files = Object.keys(seen.file!.instanceSnapshot!.files);
    expect(seen.file!.instanceSnapshot!.at).toBe('work');
    expect(files.some((p) => p.endsWith(tmpName))).toBe(false);
    expect(Object.keys(seen.file!.treeSnapshot ?? {}).some((p) => p.endsWith(tmpName))).toBe(false);
    expect(runsDirEntries()).toEqual([`${RUN_ID}.json`]);
  });

  it('[section:vhzwphy5] a queued write that fails ends the run `interrupted`, its error in the memory of failures and the report `failed`; no temp file is left', async () => {
    // The writes before the `waiting` go through; the write of the `waiting` fails.
    const stores = storesWithWrite((real, rel, file, opts) =>
      file.waiting ? Promise.reject(new Error('disk full')) : real.write(rel, file, opts),
    );
    const memory = new WorkflowLoopMemory();
    const started = await startWorkflowRun(
      project(WAIT_DESCRIPTION, stores),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({ memory }),
    );
    await expect(started.run).resolves.toEqual({ state: 'interrupted', error: 'disk full' });
    expect([...memory.failures.values()]).toEqual(['disk full']);
    const report = await started.report;
    expect(report.outcome).toBe('failed');
    expect(report.summary).toContain('disk full');

    // No `waiting` reached the disk or a commit, and no temp file is left.
    const root = workflowRunsRoot(dir, registry)!;
    expect(readWorkflowRunFile(root, RUN_ID)!.waiting ?? null).toBeNull();
    expect(runsDirEntries()).toEqual([`${RUN_ID}.json`]);
  });

  it('[section:vhzwphy5] persistWorkflowRunFile writes through the store with the origin `server`; the variant without the store writes the same text and no event of the primitive', async () => {
    const file = newWorkflowRunFile({
      id: RUN_ID,
      workflowProject: DECL.workflow.name,
      source: { release: '1.0.0', releaseSha: 'abc' },
      input: INPUT,
      createdBy: 'user',
      baseSha: 'deadbeef',
      settings: {},
    });
    const withStore = workflowRunsRoot(dir, registry, liveStoreFor)!;
    await persistWorkflowRunFile(withStore, file);
    expect(runFileEvents()).toEqual([{ kind: 'file:changed', event: 'add', path: `${RUN_ID}.json`, rootId: WORKFLOW_RUNS_KIND, origin: 'server' }]);
    expect(fs.readFileSync(path.join(withStore.dir, `${RUN_ID}.json`), 'utf8')).toBe(serializeWorkflowRunFile(file));

    // Fixture variant: the same canonical text, atomically, with no visible `<id>.json.tmp`.
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-file-fixture-'));
    try {
      const abs = writeWorkflowRunFile({ rootId: 'workflow-runs', dir: fixtureDir }, { ...file, cursor: 'ask' });
      expect(fs.readFileSync(abs, 'utf8')).toBe(serializeWorkflowRunFile({ ...file, cursor: 'ask' }));
      expect(fs.readdirSync(fixtureDir)).toEqual([`${RUN_ID}.json`]);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
