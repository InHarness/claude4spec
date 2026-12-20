/**
 * 2.2.18 — M65 `bvxnzz2u` (template `brief-implementation-quick`, code-snippet
 * `opis-workflow-brief-implementation-quick`) and `l14rt3hc` (parts instead of
 * waves and units): the shape of the template and a run of it end to end
 * through the graph executor (M66), from an imported, released Workflow
 * project, as `brief-implementation-run.test.ts` does for the thorough one.
 *
 *  - every part gets exactly one turn of `partBuilder`; `partFixer` runs only
 *    after a red check of the part (AC `ac-przebieg-brief-implementation-quick-o`);
 *  - the template has no verifier, no reviewer, no gate and no `gates` /
 *    `review` settings, and a run opens no such turn (AC
 *    `ac-przebieg-brief-implementation-quick-n`);
 *  - an empty `parts` of `partPlanner` goes `plannedParts` (`false`) →
 *    `stopCommit` → `stopped`, the run ending `stopped-at-planner` with no
 *    builder turn (AC `ac-pusta-lista-czesci-konczy-przebieg-br`);
 *  - the loop `partFixes` of a part: a builder that changed nothing goes
 *    `partCommit` (`empty`) on to the checks of the part
 *    (`ac-builder-czesci-ktory-niczego-nie-zmie`); green checks after the
 *    part's commit end the part with no `partFixer` turn
 *    (`ac-czesc-z-zielonymi-checkami-po-commici`); `partFixer` runs only after
 *    red checks, reading their findings (`ac-fixer-czesci-przebiegu-brief-implemen`);
 *    checks red through `settings.maxRounds` repeats stop the run with
 *    `max-rounds`, as `partFixes.exhausted` has no edge
 *    (`ac-czerwone-checki-czesci-po-wyczerpaniu`).
 *
 * Real git over temporary repositories; the agent turns are stubs that hand
 * their results through `submit_result`'s validation against the template's
 * result schemas; the check runner is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import { codeRootsFor, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { WORKFLOW_SUBJECT as WORKFLOW_CAPABILITY_NAME } from '../../shared/subjects.js';
import { STEP_WAITING, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { importWorkflowTemplate } from '../workflow-templates/workflow-templates.js';
import type { CheckRunResult, RunCheckOptions } from '../workflows/check-runner.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { readWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowDescriptionSource } from '../workflows/workflow-candidates.js';
import BRIEF_IMPLEMENTATION_QUICK_TEMPLATE_FILE from './brief-implementation-quick.json' with { type: 'json' };

/** The Workflow project carries the template's slug as its name, so the import picks the quick template. */
const WORKFLOW_PROJECT = 'brief-implementation-quick';
const RELEASE = '1.0.0';
const CODEBASE_ID = 'codebase-app';
const RUNS_DIR = '.claude4spec/workflow-runs';
const BRIEFS_DIR = '.claude4spec/briefs';
const BRIEF_PATH = 'b1.md';
const BRIEF_FILE = `${BRIEFS_DIR}/${BRIEF_PATH}`;
const RUN_ID = 'b1';

const BRIEF = `---
type: brief
title: B1
created_at: 2026-12-01T00:00:00.000Z
created_by: user
implemented: false
---
# B1

Make the endpoint and its route.
`;

const IMPLEMENTED_BRIEF = BRIEF.replace('implemented: false', 'implemented: true');

const TYPECHECK = { id: 'typecheck', kind: 'check', run: 'npm run typecheck', timeoutSeconds: 60 };
const RED_OUTPUT = 'src/endpoint.ts(1,14): error TS2304: Cannot find name ‘Handler’.';

const PARTS = [
  { id: 'p1', title: 'The endpoint', goal: 'the endpoint answers', scope: { sections: ['§1'], criteria: ['ac-endpoint'], entities: [] } },
  { id: 'p2', title: 'The route', goal: 'the route is registered', scope: { sections: ['§2'], criteria: ['ac-route'], entities: [] } },
];

let dir: string;
let wfDir: string;
let markerSha: string;
let turns: OpenThreadAndRunTurnInput[];
let results: PendingWorkflowResults;
let ran: string[];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function initRepo(at: string): void {
  git(at, 'init', '-q');
  git(at, 'config', 'user.email', 't@example.com');
  git(at, 'config', 'user.name', 'Test');
  git(at, 'config', 'commit.gpgsign', 'false');
}

function write(at: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
  fs.writeFileSync(path.join(at, rel), text, 'utf8');
}

const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

const workflowRoot = () => codeRootsFor(new Set([WORKFLOW_CAPABILITY_NAME])).find((r) => r.kind === 'workflow')!;
const descriptionRel = () => path.posix.join(workflowRoot().dir, workflowDescriptionFileName());

async function releasedWorkflowProject(): Promise<void> {
  initRepo(wfDir);
  await importWorkflowTemplate(wfDir, workflowRoot(), WORKFLOW_PROJECT);
  git(wfDir, 'add', '-A');
  git(wfDir, 'commit', '-q', '-m', `Release ${RELEASE}`);
  markerSha = git(wfDir, 'rev-parse', 'HEAD').trim();
  write(wfDir, descriptionRel(), '{ "$schema": "c4s-workflow/1" }\n');
}

function releaseService(): ReleaseService {
  const release = { name: RELEASE };
  return {
    listReleases: () => [release],
    releaseMarkerSha: async () => markerSha,
    releaseOfMarker: async (sha: string) => {
      if (!markerSha.startsWith(sha)) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${sha} is no marker`);
      return { release, sha: markerSha };
    },
    readReleaseFile: async (_release: unknown, rootId: string, fileName: string) => {
      expect(rootId).toBe(workflowRoot().id);
      return { kind: 'ok', content: git(wfDir, 'show', `${markerSha}:${path.posix.join(workflowRoot().dir, fileName)}`), truncated: false };
    },
  } as unknown as ReleaseService;
}

function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const briefsRoot = { id: 'briefs', kind: 'briefs', dir: BRIEFS_DIR };
  const all = [runsRoot, briefsRoot];
  const roots = {
    byKind: (kind: string) => all.filter((r) => r.kind === kind),
    list: () => all,
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: CODEBASE_ID,
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? dir : null),
    readSetting: () => undefined,
    readCommands: () => [TYPECHECK],
    workflowSource: workflowDescriptionSource({
      currentProjectId: CODEBASE_ID,
      currentContext: { cwd: dir },
      workspaceProjects: () => [
        { id: CODEBASE_ID, projectType: 'codebase' },
        { id: WORKFLOW_PROJECT, projectType: 'workflow' },
      ],
      capabilitiesOfCopy: (copy) => ({ has: (name: string) => copy === 'workflow' && name === WORKFLOW_CAPABILITY_NAME }),
      nameOf: () => null,
      providerContext: async () => ({ cwd: wfDir, releaseService: releaseService() }),
    }),
  };
}

type AgentScript = (pin: WorkflowStepPin, input: OpenThreadAndRunTurnInput) => Record<string, unknown>;

/** The stub check runner: the `n`-th run of the check gives `exits[n]` (the last one repeats). */
function stubRunner(exits: number[]) {
  return async (check: ImplementationCheck, _opts: RunCheckOptions): Promise<CheckRunResult> => {
    const exit = exits[Math.min(ran.length, exits.length - 1)]!;
    ran.push(check.name);
    return { name: check.name, exitCode: exit, timedOut: false, output: exit === 0 ? 'ok' : RED_OUTPUT, truncated: false, durationMs: 1 };
  };
}

function deps(scripts: Record<string, AgentScript>, exits: number[] = [0]): WorkflowLoopDeps {
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    log: () => {},
    runCheck: stubRunner(exits),
    runTurn: async (input): Promise<OpenThreadAndRunTurnResult> => {
      turns.push(input);
      const threadId = `sub-${turns.length}`;
      const pin = (input.thread as unknown as { workflowStepPin?: WorkflowStepPin }).workflowStepPin;
      if (!pin) throw new Error('a nudge is not expected: every stub submits in its first turn');
      const script = scripts[pin.node];
      if (!script) throw new Error(`no stub for node ${pin.node}`);
      const answer = submitWorkflowResult(threadId, workflowPinKey(dir, pin), { status: 'finished', ...script(pin, input) }, results);
      expect(answer, `${pin.path} submit_result`).toEqual({ accepted: true });
      return { threadId, outcome: { status: 'completed' } } as OpenThreadAndRunTurnResult;
    },
  };
}

/** The stubs of a whole run: each part writes its file, the fixer repairs, the audit is complete. */
function happyScripts(over: Record<string, AgentScript> = {}): Record<string, AgentScript> {
  return {
    partPlanner: () => ({ parts: PARTS }),
    partBuilder: (pin) => {
      if (pin.path.startsWith('parts[0]/')) write(dir, 'src/endpoint.ts', 'export const handler: Handler = () => 1;\n');
      else write(dir, 'src/route.ts', "export const route = '/endpoint';\n");
      return { deviations: [] };
    },
    partFixer: () => {
      write(dir, 'src/endpoint.ts', 'export const handler = () => 1;\n');
      return { deviations: [] };
    },
    auditor: () => ({ verdict: 'complete', findings: [] }),
    remedy: () => ({ deviations: [] }),
    followUp: () => ({ followupBrief: '', followupNote: [], resolved: [] }),
    finalize: () => {
      write(dir, BRIEF_FILE, IMPLEMENTED_BRIEF);
      return {};
    },
    ...over,
  };
}

const start = (d: WorkflowLoopDeps, settings?: Record<string, unknown>) =>
  startWorkflowRun(
    project(),
    { kind: 'new', workflowProject: WORKFLOW_PROJECT, input: { kind: '', projectId: CODEBASE_ID, path: BRIEF_PATH }, ...(settings ? { settings } : {}) },
    d,
  );

/** The steps of the run's commits, oldest first. */
function runCommitSteps(): string[] {
  const shas = git(dir, 'log', '--reverse', '--format=%H', `--grep=${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`).trim().split('\n').filter(Boolean);
  return shas.map((sha) => new RegExp(`${TRAILER_STEP}: (.+)`).exec(git(dir, 'log', '-1', '--format=%B', sha))?.[1]?.trim() ?? '');
}

const thread = (input: OpenThreadAndRunTurnInput) => input.thread as unknown as Record<string, unknown>;
const pinOf = (input: OpenThreadAndRunTurnInput) => thread(input).workflowStepPin as WorkflowStepPin;
const runFile = () => readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID) as WorkflowRunFile;

/** Every node of a description, nested bodies (`forEach`, `loop`) included: `[id, node]`. */
type DescNode = { type: string; body?: { nodes: Record<string, DescNode> }; gate?: boolean; contextType?: string };
function allNodes(nodes: Record<string, DescNode>): [string, DescNode][] {
  return Object.entries(nodes).flatMap(([id, node]) => [[id, node] as [string, DescNode], ...(node.body ? allNodes(node.body.nodes) : [])]);
}

beforeEach(async () => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-quick-run-'));
  wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-quick-wf-'));
  initRepo(dir);
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  write(dir, BRIEF_FILE, BRIEF);
  write(dir, 'README.md', '# code\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  await releasedWorkflowProject();
  turns = [];
  ran = [];
  results = new PendingWorkflowResults();
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(wfDir, { recursive: true, force: true });
});

describe('the template brief-implementation-quick.json (M65 bvxnzz2u, l14rt3hc)', () => {
  it('the released description is the host template file the import copied', () => {
    const released = git(wfDir, 'show', `${markerSha}:${descriptionRel()}`);
    expect(JSON.parse(released)).toEqual(BRIEF_IMPLEMENTATION_QUICK_TEMPLATE_FILE);
  });

  it('[ac:ac-przebieg-brief-implementation-quick-n] [section:l14rt3hc] the template has no verifier, no reviewer, no gate and no settings gates or review', () => {
    const desc = BRIEF_IMPLEMENTATION_QUICK_TEMPLATE_FILE as unknown as { settings: Record<string, unknown>; nodes: Record<string, DescNode> };
    expect(Object.keys(desc.settings).sort()).toEqual(['auditRounds', 'maxRounds']);
    expect(desc.settings).not.toHaveProperty('gates');
    expect(desc.settings).not.toHaveProperty('review');
    const nodes = allNodes(desc.nodes);
    const ids = nodes.map(([id]) => id);
    for (const id of ['verifier', 'reviewer', 'covered', 'reviewOn', 'approved', 'unitGate', 'unitGateOn', 'waveGate', 'waveGateOn']) {
      expect(ids).not.toContain(id);
    }
    expect(ids.filter((id) => /verif|review|gate/i.test(id))).toEqual([]);
    // No waiting node at all, so no gate: the only stops are the ends.
    expect(nodes.filter(([, n]) => n.type === 'wait' || n.gate === true)).toEqual([]);
    // The agent turns of the template: one builder per part, the fixer, and the shared audit and close nodes.
    expect(nodes.filter(([, n]) => n.type === 'context-agent').map(([id]) => id).sort()).toEqual(
      ['auditor', 'finalize', 'followUp', 'partBuilder', 'partFixer', 'partPlanner', 'remedy'].sort(),
    );
  });

  it('[ac:ac-przebieg-brief-implementation-quick-o] [section:l14rt3hc] partBuilder is the entry of the parts body and sits outside the fix loop, so a part has exactly one builder turn', () => {
    const desc = BRIEF_IMPLEMENTATION_QUICK_TEMPLATE_FILE as unknown as {
      nodes: Record<string, DescNode & { body?: { entry: string; nodes: Record<string, DescNode & { body?: { nodes: Record<string, DescNode> } }> } }>;
    };
    const parts = desc.nodes.parts!;
    expect(parts.type).toBe('forEach');
    expect(parts.body!.entry).toBe('partBuilder');
    expect(parts.body!.nodes.partFixes!.type).toBe('loop');
    expect(Object.keys(parts.body!.nodes.partFixes!.body!.nodes)).not.toContain('partBuilder');
    expect(allNodes(desc.nodes).filter(([id]) => id === 'partBuilder')).toHaveLength(1);
  });
});

describe('a run of brief-implementation-quick from its imported, released Workflow project (M65 bvxnzz2u, M66)', () => {
  it('[ac:ac-przebieg-brief-implementation-quick-o] [ac:ac-przebieg-brief-implementation-quick-n] two parts: exactly one partBuilder turn per part, the fixer only after a red check, no verifier and no reviewer turn', async () => {
    // Part p1: red check, then green after the fixer; part p2: green; the check of the whole: green.
    const started = await start(deps(happyScripts(), [2, 0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });

    const paths = turns.map((t) => pinOf(t).path);
    expect(paths).toEqual([
      'partPlanner',
      'parts[0]/partBuilder',
      'parts[0]/partFixes[1]/partFixer',
      'parts[1]/partBuilder',
      'audit[0]/auditor',
      'finalize',
    ]);
    // Exactly one builder turn per part.
    const builders = turns.filter((t) => pinOf(t).node === 'partBuilder').map((t) => pinOf(t).path);
    expect(builders).toEqual(PARTS.map((_, i) => `parts[${i}]/partBuilder`));
    // No verifier, reviewer or gate: neither as a turn nor as a node of the run file.
    const nodes = turns.map((t) => pinOf(t).node);
    expect(nodes).not.toContain('verifier');
    expect(nodes).not.toContain('reviewer');
    const file = runFile();
    expect(Object.keys(file.nodes).filter((k) => /verif|review|gate/i.test(k))).toEqual([]);
    expect(file.settings).not.toHaveProperty('gates');
    expect(file.settings).not.toHaveProperty('review');
    expect(file.settings).toMatchObject({ maxRounds: 3, auditRounds: 2 });
    expect(file.waiting).toBeNull();
    expect(runCommitSteps()).not.toContain(STEP_WAITING);

    // The prompts of the part builders name their parts.
    const [p1, p2] = turns.filter((t) => pinOf(t).node === 'partBuilder').map((t) => t.prompt);
    expect(p1).toContain('You implement part `p1` ("The endpoint")');
    expect(p2).toContain('You implement part `p2` ("The route")');
    expect(thread(turns[1]!).contextType).toBe('brief_implementation');

    // Checks: p1 twice (red, green), p2 once, the whole once.
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck', 'typecheck']);
    expect(file.nodes['parts[0]/partFixes[0]/partChecks']).toMatchObject({ status: 'done', findings: [{ from: 'check', id: 'typecheck', exit: 2 }] });
    expect(file.nodes['parts[0]/partFixes[1]/partChecks']).toMatchObject({ status: 'done', findings: [] });
    expect(file.nodes['parts[1]/partFixes[0]/partChecks']).toMatchObject({ status: 'done', findings: [] });
    expect(file.nodes['parts[1]/partFixes[0]/partFixer']).toBeUndefined();
    expect(file.endReason ?? null).toBeNull();
    expect(read(BRIEF_FILE)).toBe(IMPLEMENTED_BRIEF);
  });

  it('[ac:ac-pusta-lista-czesci-konczy-przebieg-br] an empty parts list goes plannedParts (false) → stopCommit → end stopped-at-planner, with no builder turn and the brief not implemented', async () => {
    const started = await start(deps(happyScripts({ partPlanner: () => ({ parts: [] }) })));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).node)).toEqual(['partPlanner']);
    const file = runFile();
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('stopped-at-planner');
    expect(file.nodes.plannedParts).toMatchObject({ status: 'done' });
    expect(file.nodes.stopCommit).toMatchObject({ status: 'done' });
    expect(file.nodes.stopped).toMatchObject({ status: 'done' });
    expect(Object.keys(file.nodes).some((k) => k.startsWith('parts['))).toBe(false);
    expect(file.nodes.finalize).toBeUndefined();
    expect(ran).toEqual([]);
    expect(read(BRIEF_FILE)).toBe(BRIEF);
    expect(runCommitSteps()).not.toContain('closeCommit');
  });
});

describe('the loop partFixes of brief-implementation-quick (M65 bvxnzz2u, l14rt3hc, 1kxniab9)', () => {
  it('[ac:ac-builder-czesci-ktory-niczego-nie-zmie] a part builder that changed nothing: partCommit takes the port empty, with no commit, and the run goes on to the checks of the part', async () => {
    const started = await start(
      deps(
        happyScripts({
          partBuilder: (pin) => {
            if (pin.path.startsWith('parts[1]/')) write(dir, 'src/route.ts', "export const route = '/endpoint';\n");
            return { deviations: [] };
          },
        }),
        [0],
      ),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });

    const file = runFile();
    // No commit of the empty part, yet the node is done and its checks ran right after it.
    expect(file.nodes['parts[0]/partCommit']).toMatchObject({ status: 'done' });
    expect(runCommitSteps()).not.toContain('parts[0]/partCommit');
    expect(file.nodes['parts[0]/partFixes[0]/partFirstPass']).toMatchObject({ status: 'done' });
    expect(file.nodes['parts[0]/partFixes[0]/partChecks']).toMatchObject({ status: 'done', findings: [] });
    expect(file.waiting ?? null).toBeNull();
    // The part with a change has its commit; the empty one opened no fixer.
    expect(runCommitSteps()).toContain('parts[1]/partCommit');
    expect(turns.map((t) => pinOf(t).path)).toEqual(['partPlanner', 'parts[0]/partBuilder', 'parts[1]/partBuilder', 'audit[0]/auditor', 'finalize']);
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck']);
  });

  it('[ac:ac-czesc-z-zielonymi-checkami-po-commici] green checks after the commit of the part builder end the part through @break, with no partFixer turn, and the next part follows', async () => {
    const started = await start(deps(happyScripts(), [0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });

    expect(turns.map((t) => pinOf(t).path)).toEqual(['partPlanner', 'parts[0]/partBuilder', 'parts[1]/partBuilder', 'audit[0]/auditor', 'finalize']);
    expect(turns.map((t) => pinOf(t).node)).not.toContain('partFixer');
    const file = runFile();
    for (const i of [0, 1]) {
      expect(file.nodes[`parts[${i}]/partFixes[0]/partChecks`]).toMatchObject({ status: 'done', findings: [] });
      expect(file.nodes[`parts[${i}]/partFixes`]).toMatchObject({ status: 'done', round: 0, repeats: 0 });
      expect(Object.keys(file.nodes).some((k) => k.startsWith(`parts[${i}]/partFixes[1]`))).toBe(false);
    }
    // The commit of each part comes before its checks: the builder's work is committed when they run.
    const steps = runCommitSteps();
    expect(steps).toContain('parts[0]/partCommit');
    expect(steps).toContain('parts[1]/partCommit');
    expect(steps.indexOf('parts[0]/partCommit')).toBeLessThan(steps.indexOf('parts[1]/partCommit'));
    // One check per part and one of the whole.
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck']);
  });

  it('[ac:ac-fixer-czesci-przebiegu-brief-implemen] partFixer runs only after red checks of the part (round > 0), with the findings of the checks before in its prompt', async () => {
    // p1: red, then green after the fixer; p2: green; the whole: green.
    const started = await start(deps(happyScripts(), [2, 0]));
    await expect(started.run).resolves.toEqual({ state: 'done' });

    const fixers = turns.filter((t) => pinOf(t).node === 'partFixer');
    expect(fixers.map((t) => pinOf(t).path)).toEqual(['parts[0]/partFixes[1]/partFixer']);
    const file = runFile();
    // Round 0 has no fixer: the first pass goes straight to the checks.
    expect(file.nodes['parts[0]/partFixes[0]/partFixer']).toBeUndefined();
    expect(file.nodes['parts[0]/partFixes[0]/partChecks']).toMatchObject({ findings: [{ from: 'check', id: 'typecheck', exit: 2 }] });
    // The green part has no fixer at all.
    expect(Object.keys(file.nodes).filter((k) => k.startsWith('parts[1]/') && k.endsWith('/partFixer'))).toEqual([]);
    // The fixer reads the red findings of the pass before.
    const prompt = fixers[0]!.prompt;
    expect(prompt).toContain('You fix part `p1` ("The endpoint")');
    expect(prompt).toContain('pass 1');
    expect(prompt).toContain('TS2304');
    expect(thread(fixers[0]!).contextType).toBe('brief_implementation');
    expect(file.nodes['parts[0]/partFixes']).toMatchObject({ status: 'done', round: 1 });
  });

  it('[ac:ac-czerwone-checki-czesci-po-wyczerpaniu] checks of a part red through settings.maxRounds repeats stop the run with max-rounds: partFixes.exhausted has no edge', async () => {
    const desc = BRIEF_IMPLEMENTATION_QUICK_TEMPLATE_FILE as unknown as {
      nodes: { parts: { body: { edges: { from: string; port: string }[] } } };
    };
    expect(desc.nodes.parts.body.edges.filter((e) => e.from === 'partFixes' && e.port === 'exhausted')).toEqual([]);

    const started = await start(deps(happyScripts(), [2]), { maxRounds: 2 });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });

    // The first pass and maxRounds (2) repeats, each with the fixer; no third repeat, no next part, no audit.
    expect(turns.map((t) => pinOf(t).path)).toEqual([
      'partPlanner',
      'parts[0]/partBuilder',
      'parts[0]/partFixes[1]/partFixer',
      'parts[0]/partFixes[2]/partFixer',
    ]);
    expect(ran).toEqual(['typecheck', 'typecheck', 'typecheck']);
    const file = runFile();
    expect(file.settings).toMatchObject({ maxRounds: 2 });
    expect(file.waiting).toMatchObject({ at: 'parts[0]/partFixes', reason: 'max-rounds' });
    expect(file.nodes['parts[0]/partFixes']).toMatchObject({ round: 2, repeats: 2 });
    expect(file.nodes['parts[0]/partFixes[3]/partFixer']).toBeUndefined();
    expect(Object.keys(file.nodes).some((k) => k.startsWith('parts[1]/'))).toBe(false);
    expect(Object.keys(file.nodes).some((k) => k.startsWith('audit'))).toBe(false);
    expect(file.done).not.toBe(true);
    expect(runCommitSteps().at(-1)).toBe('parts[0]/partFixes');
    expect(read(BRIEF_FILE)).toBe(BRIEF);
  });
});
