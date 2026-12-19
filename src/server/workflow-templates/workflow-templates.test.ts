/**
 * 2.1.129 — M66 `lp42hwva` (the template catalog) and M69 (Project Type:
 * Workflow): `list_workflow_templates` (`GET /api/workflow-templates`) and
 * `import_workflow_template` (`POST /api/workflow-templates/import`).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workflowTemplatesRouter } from '../routes/workflow-templates.js';
import { updateWorkflowDescription, workflowDescriptionHash } from '../workflow-description/workflow-description.js';
import { CATALOG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { HUMAN_DECISION_OPERATIONS } from '../operations/human-decision.js';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import { codeRootsFor, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { WORKFLOW_SUBJECT as WORKFLOW_CAPABILITY_NAME } from '../../shared/subjects.js';
import { STEP_CLOSE, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile, type WorkflowStepPin } from '../../shared/workflow-runs.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults, submitWorkflowResult, workflowPinKey } from '../workflows/role-results.js';
import { listWorkflowRunIds, readWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowDescriptionSource } from '../workflows/workflow-candidates.js';
import PATCH_APPLICATION_TEMPLATE_FILE from '../patch-application/patch-application.json' with { type: 'json' };
import {
  buildWorkflowTemplateCatalog,
  EMPTY_WORKFLOW_DESCRIPTION,
  importWorkflowTemplate,
  listWorkflowTemplates,
  WORKFLOW_TEMPLATE_SOURCES,
  workflowTemplates,
  type WorkflowTemplateSource,
} from './workflow-templates.js';

const ROOT = { dir: '.claude4spec/workflow' };

/** A template passing the schema and the static rules, kept as written — odd spacing included. */
const PLAN_TEMPLATE = `{
  "$schema": "c4s-workflow/1",
  "description": "Execute an approved plan stage by stage.",
  "inputs": { "plan": { "type": "artifact", "kind": "plans" } },
  "commitRepository": "spec",
  "entry": "done",
  "nodes": {   "done": { "type": "end" } }
}
`;

const SOURCES: WorkflowTemplateSource[] = [
  { template: 'plan-execution', content: PLAN_TEMPLATE },
  { template: 'broken', content: '{ "$schema": "c4s-workflow/1" }' },
  { template: 'not-json', content: '{ nope' },
];

let cwd: string;
const file = () => path.join(cwd, ROOT.dir, 'workflow.json');
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function app(root: typeof ROOT | null = ROOT) {
  const catalog = buildWorkflowTemplateCatalog(SOURCES, () => undefined);
  return express()
    .use(express.json())
    .use('/api/workflow-templates', workflowTemplatesRouter(workflowTemplates(cwd, root ?? undefined, catalog)));
}

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wft-'));
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd });
});

afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
});

describe('the template catalog (M66 lp42hwva)', () => {
  it('[entity:list-workflow-templates] keeps only the templates passing the schema and the static rules, in slug order, each with its description and input kind', () => {
    const warnings: string[] = [];
    const catalog = buildWorkflowTemplateCatalog(
      [...SOURCES, { template: 'a-flow', content: PLAN_TEMPLATE.replace('plans', 'briefs') }, { template: 'empty', content: PLAN_TEMPLATE }],
      (m) => warnings.push(m),
    );
    expect(listWorkflowTemplates(catalog).data).toEqual([
      { template: 'a-flow', description: 'Execute an approved plan stage by stage.', inputKind: 'briefs' },
      { template: 'plan-execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' },
    ]);
    expect(warnings).toHaveLength(3);
  });

  it('[entity:get-api-workflow-templates] GET /api/workflow-templates answers { data } and an empty catalog is an empty list', async () => {
    const ok = await request(app()).get('/api/workflow-templates');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      data: [{ template: 'plan-execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' }],
    });
    const none = express().use('/t', workflowTemplatesRouter(workflowTemplates(cwd, ROOT, buildWorkflowTemplateCatalog([]))));
    expect((await request(none).get('/t')).body).toEqual({ data: [] });
  });

  it('[section:zz8f1kjj] [section:bvz0j1vx] [section:p0mu1od9] the host package brings the templates brief-implementation (M65), patch-application (M75) and plan-execution (M63), all entering the catalog', () => {
    const warnings: string[] = [];
    const catalog = buildWorkflowTemplateCatalog(WORKFLOW_TEMPLATE_SOURCES, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
    expect(catalog.list().map((t) => [t.template, t.inputKind])).toEqual([
      ['brief-implementation', 'briefs'],
      ['patch-application', 'patches'],
      ['plan-execution', 'plans'],
    ]);
    const patch = JSON.parse(catalog.get('patch-application')!.content);
    expect(patch).toEqual(PATCH_APPLICATION_TEMPLATE_FILE);
    expect(patch.settings).toEqual({
      verify: { type: 'boolean', default: true },
      maxRounds: { type: 'integer', default: 2, minimum: 1, maximum: 10 },
    });
    expect(patch.inputs).toEqual({ patch: { type: 'artifact', kind: 'patches' } });
    expect(patch.nodes.verifyOn).toEqual({ type: 'branch', predicate: { path: 'settings.verify', equals: true } });
    // No `@prompt:` marker survives: the four prompts are inlined.
    expect(catalog.get('patch-application')!.content).not.toContain('@prompt:');
    const brief = JSON.parse(catalog.get('brief-implementation')!.content);
    expect(brief).not.toHaveProperty('name');
    expect(brief.settings).toEqual({
      gates: { type: 'string', default: 'none', enum: ['none', 'wave', 'unit'] },
      review: { type: 'boolean', default: true },
      maxRounds: { type: 'integer', default: 3, minimum: 1, maximum: 10 },
    });
    const plan = JSON.parse(catalog.get('plan-execution')!.content);
    expect(plan.settings).toEqual({
      review: { type: 'boolean', default: true },
      maxRounds: { type: 'integer', default: 2, minimum: 1, maximum: 10 },
    });
    expect(plan.nodes.reviewOn).toEqual({ type: 'branch', predicate: { path: 'settings.review', equals: true } });
  });

  it('both operations are catalog rows rendered on rest alone', () => {
    registerCoreOperations();
    const list = CATALOG.require('list_workflow_templates');
    expect(list.scope).toBe('workspace');
    expect(list.channels.rest.kind).toBe('direct');
    const imp = CATALOG.require('import_workflow_template');
    expect(imp.mediation).toBe('human-mediated');
    expect(imp.errorCodes).toEqual(['WORKFLOW_DESCRIPTION_EXISTS', 'WORKFLOW_TEMPLATE_NOT_FOUND', 'WORKFLOW_ROOT_MISSING', 'INVALID_ARGUMENT']);
  });
});

describe('POST /api/workflow-templates/import (M69)', () => {
  it('[ac:ac-import-szablonu-zapisuje-jego-tresc-j] writes workflow.json with exactly the template content and answers 201 with its hash', async () => {
    const res = await request(app()).post('/api/workflow-templates/import').send({ template: 'plan-execution' });
    expect(res.status).toBe(201);
    expect(fs.readFileSync(file(), 'utf8')).toBe(PLAN_TEMPLATE);
    expect(res.body).toEqual({ hash: workflowDescriptionHash(PLAN_TEMPLATE) });
  });

  it('[ac:ac-import-empty-zapisuje-opis-z-samym-sc] `empty` writes a description whose only field is $schema c4s-workflow/1', async () => {
    const res = await request(app()).post('/api/workflow-templates/import').send({ template: 'empty' });
    expect(res.status).toBe(201);
    const written = fs.readFileSync(file(), 'utf8');
    expect(written).toBe(EMPTY_WORKFLOW_DESCRIPTION);
    expect(JSON.parse(written)).toEqual({ $schema: 'c4s-workflow/1' });
  });

  it('[ac:ac-import-szablonu-nie-tworzy-wydania] the import makes no commit and no release: HEAD stays, the file is untracked', async () => {
    const head = git('rev-parse', 'HEAD');
    await request(app()).post('/api/workflow-templates/import').send({ template: 'plan-execution' });
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toContain('.claude4spec/');
    expect(git('tag')).toBe('');
  });

  it('[ac:ac-import-sluga-spoza-katalogu-odmawia-w] a slug outside the catalog is 404 WORKFLOW_TEMPLATE_NOT_FOUND and writes nothing (a rejected template is not in the catalog)', async () => {
    for (const template of ['nope', 'broken']) {
      const res = await request(app()).post('/api/workflow-templates/import').send({ template });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORKFLOW_TEMPLATE_NOT_FOUND');
    }
    expect(fs.existsSync(file())).toBe(false);
  });

  it('[ac:ac-import-przy-istniejacym-opisie-odmawi] [ac:ac-import-przy-istniejacym-opisie-nie-zm] an existing workflow.json is 409 WORKFLOW_DESCRIPTION_EXISTS and stays unchanged', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), '{"mine":true}');
    for (const template of ['plan-execution', 'empty']) {
      const res = await request(app()).post('/api/workflow-templates/import').send({ template });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORKFLOW_DESCRIPTION_EXISTS');
    }
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"mine":true}');
  });

  it('the import and the agent creating the description share one queue: run together, one writes, the other is refused, and the file holds the winner', async () => {
    const catalog = buildWorkflowTemplateCatalog(SOURCES, () => undefined);
    const agent = '{"$schema":"c4s-workflow/1","description":"by the agent"}';

    const [first, second] = await Promise.allSettled([
      updateWorkflowDescription(cwd, ROOT, { content: agent }),
      workflowTemplates(cwd, ROOT, catalog).import('plan-execution'),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    expect((second as PromiseRejectedResult).reason.code).toBe('WORKFLOW_DESCRIPTION_EXISTS');
    expect(fs.readFileSync(file(), 'utf8')).toBe(agent);

    fs.rmSync(file());
    const [imported, updated] = await Promise.allSettled([
      workflowTemplates(cwd, ROOT, catalog).import('plan-execution'),
      updateWorkflowDescription(cwd, ROOT, { content: agent }),
    ]);
    expect(imported.status).toBe('fulfilled');
    expect(updated.status).toBe('rejected');
    expect((updated as PromiseRejectedResult).reason.code).toBe('WORKFLOW_DESCRIPTION_CONFLICT');
    expect(fs.readFileSync(file(), 'utf8')).toBe(PLAN_TEMPLATE);
  });

  it('a body without template is 400 INVALID_ARGUMENT; a project without the root of kind workflow is 404 WORKFLOW_ROOT_MISSING before the template is looked up', async () => {
    const bad = await request(app()).post('/api/workflow-templates/import').send({});
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_ARGUMENT');
    const noRoot = await request(app(null)).post('/api/workflow-templates/import').send({ template: 'nope' });
    expect(noRoot.status).toBe(404);
    expect(noRoot.body.error.code).toBe('WORKFLOW_ROOT_MISSING');
    expect(fs.existsSync(file())).toBe(false);
  });
});

// ─── 2.1.199 — M75 (Patch Application): the template patch-application.json ───

type PromptNode = { prompt: string; planMode: boolean; result: { required: string[]; properties: Record<string, Record<string, unknown>> } };
const PA_NODES = PATCH_APPLICATION_TEMPLATE_FILE.nodes as unknown as {
  applier: PromptNode;
  verify: { body: { nodes: { fixer: PromptNode; verifier: PromptNode } } };
  gaps: PromptNode;
};
const PA_APPLIER = PA_NODES.applier;
const PA_FIXER = PA_NODES.verify.body.nodes.fixer;
const PA_VERIFIER = PA_NODES.verify.body.nodes.verifier;
const PA_GAPS = PA_NODES.gaps;

/** The operations a prompt lists by name in its human-decision rule. */
function humanDecisionListOf(prompt: string): string[] {
  const list = /operacji decyzji człowieka \(([^)]*)\)/.exec(prompt)?.[1];
  expect(list, 'the prompt names the human-decision operations').toBeDefined();
  return [...list!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!).sort();
}

describe('the template patch-application.json (M75 p0mu1od9)', () => {
  it('[section:wytv5mty] [section:rp99fpc1] the human-decision operations the applier and fixer prompts name are exactly the keys of HUMAN_DECISION_OPERATIONS', () => {
    const keys = Object.keys(HUMAN_DECISION_OPERATIONS).sort();
    expect(humanDecisionListOf(PA_APPLIER.prompt)).toEqual(keys);
    expect(humanDecisionListOf(PA_FIXER.prompt)).toEqual(keys);
  });

  it('[ac:ac-wezel-applier-oddaje-spor-w-polu-wyni] [ac:ac-wezel-applier-oddaje-w-conflicts-punk] [ac:ac-wezel-fixer-oddaje-spor-w-polu-wyniku] [ac:ac-wezel-fixer-oddaje-w-conflicts-punkt] applier and fixer do not ask: a dispute and a point needing a human decision or a write in another project go to conflicts', () => {
    expect(PA_APPLIER.prompt).toContain('nie pytasz: spór oddajesz w `conflicts`');
    expect(PA_FIXER.prompt).toContain('nie pytasz:');
    expect(PA_FIXER.prompt).toContain('oddajesz w `conflicts` (`at`, `detail`, `question`, `options`)');
    for (const node of [PA_APPLIER, PA_FIXER]) {
      expect(node.prompt).toContain('ani zapisu w innym projekcie nie wykonujesz; punkt, który by ich wymagał, oddajesz w `conflicts`, z projektem docelowym;');
      expect(node.result.required).toContain('conflicts');
      expect(node.planMode).toBe(false);
    }
  });

  it('[ac:ac-wezel-applier-przy-rozstrzygnieciu-ap] [ac:ac-wezel-applier-przy-rozstrzygnieciu-de] [ac:ac-pierwszy-wpis-decisions-wezla-applier] the applier marks the patch last on applied and already-applied only, and its first decisions entry is the resolution with its reason', () => {
    const p = PA_APPLIER.prompt;
    expect(p).toContain('`applied` — wdrażasz to, co niesie patch, wąsko, i jako ostatni krok wołasz `mark_patch_applied`;');
    expect(p).toContain('`already-applied` — specyfikacja już mówi to, co patch zgłasza, także jako skutek innego patcha; treści nie zapisujesz, wołasz tylko `mark_patch_applied`;');
    expect(p).toContain('nic nie zapisujesz i nie wołasz `mark_patch_applied`;');
    expect(p).toContain('nic nie zapisujesz i nie wołasz `mark_patch_applied`.');
    expect(p).toContain('pierwszy wpis `decisions` to rozstrzygnięcie: `at` to `{{input.patch}}`, `decision` to wartość `resolution`, `why` to powód;');
    expect(PA_APPLIER.result.required).toEqual(['resolution', 'reason', 'decisions', 'conflicts']);
    expect(PA_APPLIER.result.properties.resolution).toEqual({ enum: ['applied', 'already-applied', 'deferred', 'rejected'] });
    expect(PA_APPLIER.result.properties.decisions).toMatchObject({ minItems: 1 });
    expect(PA_FIXER.prompt).toContain('`mark_patch_applied` wołasz tylko przy rozstrzygnięciu `applied` albo `already-applied`, jako ostatni krok; przy `deferred` i `rejected` go nie wołasz;');
  });

  it('[ac:ac-wezel-fixer-poprawia-tylko-uwagi-osta] the fixer gets the findings of the last assessment only and fixes only those', () => {
    expect(PA_FIXER.prompt).toContain('{{previous.nodes.verifier.findings}}');
    expect(PA_FIXER.prompt).not.toContain('all.nodes.verifier');
    expect(PA_FIXER.prompt).toContain('Poprawiasz tylko te uwagi.');
  });

  it('[ac:ac-wezel-verifier-ocenia-zmiane-przebieg] [ac:ac-wezel-verifier-niczego-nie-zapisuje-i] the verifier runs in plan mode, writes nothing and judges the run diff against the applier resolution', () => {
    expect(PA_VERIFIER.planMode).toBe(true);
    expect(PA_VERIFIER.prompt).toContain('nie wołaj `update_plan`, `create_plan` ani `mark_patch_applied`, niczego nie zapisuj');
    expect(PA_VERIFIER.prompt).toContain('`get_run_diff` bez `scope`');
    expect(PA_VERIFIER.prompt).toContain('Rozstrzygnięcie wdrażającego: `{{nodes.applier.resolution}}`');
    for (const r of ['applied', 'already-applied', 'deferred', 'rejected']) expect(PA_VERIFIER.prompt).toContain(`\`${r}\``);
  });

  it('[ac:ac-wezel-gaps-niczego-nie-zapisuje-i-nie] [ac:ac-wezel-gaps-oddaje-w-conflicts-tylko-u] gaps runs in plan mode, writes nothing and hands only the findings still current after the whole run', () => {
    expect(PA_GAPS.planMode).toBe(true);
    expect(PA_GAPS.prompt).toContain('nie wołaj `update_plan`, `create_plan` ani `mark_patch_applied`, niczego nie zapisuj');
    expect(PA_GAPS.prompt).toContain('{{all.nodes.verifier.findings}}');
    expect(PA_GAPS.prompt).toContain('wobec stanu po całym przebiegu');
    expect(PA_GAPS.prompt).toContain('Do `conflicts` (`at`, `detail`) oddajesz tylko uwagi nadal aktualne');
  });
});

// ─── 2.1.199 — M75 run behaviour through the graph executor (M66) ───

const PA_PROJECT = 'patch-application';
const PA_RELEASE = '1.0.0';
const PA_RUNS_DIR = '.claude4spec/workflow-runs';
const PA_PATCHES_DIR = '.claude4spec/patches';
const PA_PATCH_PATH = 'fix-term.md';
const PA_PATCH_FILE = `${PA_PATCHES_DIR}/${PA_PATCH_PATH}`;
const PA_PATCH = `---
type: patch
title: Fix the term
created_at: 2026-12-01T00:00:00.000Z
created_by: agent
applied: false
---
# Fix the term

Rename foo to bar on the M10 page.
`;
const PA_APPLIED_PATCH = PA_PATCH.replace('applied: false', 'applied: true');

describe('a run of patch-application from its imported, released Workflow project (M75, M66)', () => {
  let dir: string;
  let wfDir: string;
  let markerSha: string;
  let turns: OpenThreadAndRunTurnInput[];
  let results: PendingWorkflowResults;

  const sh = (at: string, ...args: string[]) => execFileSync('git', args, { cwd: at, encoding: 'utf8' });
  const put = (at: string, rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
    fs.writeFileSync(path.join(at, rel), text, 'utf8');
  };
  const initRepo = (at: string) => {
    sh(at, 'init', '-q');
    sh(at, 'config', 'user.email', 't@example.com');
    sh(at, 'config', 'user.name', 'Test');
    sh(at, 'config', 'commit.gpgsign', 'false');
  };
  const workflowRoot = () => codeRootsFor(new Set([WORKFLOW_CAPABILITY_NAME])).find((r) => r.kind === 'workflow')!;
  const runsRoot = () => ({ rootId: 'workflow-runs', dir: path.join(dir, PA_RUNS_DIR) });
  const runId = () => {
    const ids = listWorkflowRunIds(runsRoot());
    expect(ids).toHaveLength(1);
    return ids[0]!;
  };
  const runFile = () => readWorkflowRunFile(runsRoot(), runId()) as WorkflowRunFile;
  const pinOf = (t: OpenThreadAndRunTurnInput) => (t.thread as unknown as { workflowStepPin: WorkflowStepPin }).workflowStepPin;
  const threadOf = (t: OpenThreadAndRunTurnInput) => t.thread as unknown as Record<string, unknown>;
  const patchText = () => fs.readFileSync(path.join(dir, PA_PATCH_FILE), 'utf8');

  function runCommits(): { sha: string; step: string; files: string[] }[] {
    const id = runId();
    const shas = sh(dir, 'log', '--reverse', '--format=%H', `--grep=${TRAILER_WORKFLOW_RUN}: ${id}`).trim().split('\n').filter(Boolean);
    return shas.map((sha) => {
      const body = sh(dir, 'log', '-1', '--format=%B', sha);
      const step = new RegExp(`${TRAILER_STEP}: (.+)`).exec(body)?.[1]?.trim() ?? '';
      const files = sh(dir, 'show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);
      return { sha, step, files };
    });
  }

  function releaseService(): ReleaseService {
    const release = { name: PA_RELEASE };
    return {
      listReleases: () => [release],
      releaseMarkerSha: async () => markerSha,
      releaseOfMarker: async (sha: string) => {
        if (!markerSha.startsWith(sha)) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${sha} is no marker`);
        return { release, sha: markerSha };
      },
      readReleaseFile: async (_release: unknown, _rootId: string, fileName: string) => ({
        kind: 'ok',
        content: sh(wfDir, 'show', `${markerSha}:${path.posix.join(workflowRoot().dir, fileName)}`),
        truncated: false,
      }),
    } as unknown as ReleaseService;
  }

  function project(): WorkflowStartProject {
    const all = [
      { id: 'workflow-runs', kind: 'workflow-runs', dir: PA_RUNS_DIR },
      { id: 'patches', kind: 'patches', dir: PA_PATCHES_DIR },
      { id: 'releases', kind: 'releases', dir: '.claude4spec/releases' },
    ];
    const roots = {
      byKind: (kind: string) => all.filter((r) => r.kind === kind),
      list: () => all,
    } as unknown as WorkflowStartProject['roots'];
    return {
      projectId: 'p',
      projectDir: dir,
      roots,
      capabilities: { has: () => true },
      repoRootFor: (repository) => (repository === 'spec' ? dir : null),
      readSetting: () => undefined,
      workflowSource: workflowDescriptionSource({
        currentProjectId: 'p',
        currentContext: { cwd: dir },
        workspaceProjects: () => [
          { id: 'p', projectType: 'spec' },
          { id: PA_PROJECT, projectType: 'workflow' },
        ],
        capabilitiesOfCopy: (copy) => ({ has: (name: string) => copy === 'workflow' && name === WORKFLOW_CAPABILITY_NAME }),
        nameOf: () => null,
        providerContext: async () => ({ cwd: wfDir, releaseService: releaseService() }),
      }),
    };
  }

  type AgentScript = (pin: WorkflowStepPin, input: OpenThreadAndRunTurnInput) => Record<string, unknown>;

  function deps(scripts: Record<string, AgentScript>): WorkflowLoopDeps {
    return {
      results,
      memory: new WorkflowLoopMemory(),
      workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
      log: () => {},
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

  const start = (d: WorkflowLoopDeps, settings?: Record<string, unknown>) =>
    startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: PA_PROJECT, input: { kind: 'patches', projectId: 'p', path: PA_PATCH_PATH }, ...(settings ? { settings } : {}) },
      d,
    );

  const resolution = (r: string, why = `because ${r}`) => ({ at: PA_PATCH_PATH, decision: r, why });
  const applier = (r: string, conflicts: Record<string, unknown>[] = [], extra: Record<string, unknown>[] = []) => ({
    resolution: r,
    reason: `because ${r}`,
    decisions: [resolution(r), ...extra],
    conflicts,
  });
  const confirmed = () => ({ verdict: 'confirmed', findings: [] });

  beforeEach(async () => {
    resetLoopLocksForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-app-run-'));
    wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-app-wf-'));
    initRepo(dir);
    fs.mkdirSync(path.join(dir, PA_RUNS_DIR), { recursive: true });
    put(dir, PA_PATCH_FILE, PA_PATCH);
    put(dir, 'pages/m10.md', '# M10\n\nfoo\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'initial');
    initRepo(wfDir);
    await importWorkflowTemplate(wfDir, workflowRoot(), PA_PROJECT);
    sh(wfDir, 'add', '-A');
    sh(wfDir, 'commit', '-q', '-m', `Release ${PA_RELEASE}`);
    markerSha = sh(wfDir, 'rev-parse', 'HEAD').trim();
    turns = [];
    results = new PendingWorkflowResults();
  });

  afterEach(() => {
    resetLoopLocksForTests();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(wfDir, { recursive: true, force: true });
  });

  it('[ac:ac-pierwszy-wpis-decisions-wezla-applier] [ac:ac-wezel-verifier-ocenia-zmiane-przebieg] applied: applier → applyCommit (page and flag) → verifier confirmed → done, the resolution first in decisions', async () => {
    const started = await start(
      deps({
        applier: () => {
          put(dir, 'pages/m10.md', '# M10\n\nbar\n');
          put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
          return applier('applied', [], [{ at: 'pages/m10.md', decision: 'kept the heading', why: 'not asked' }]);
        },
        verifier: confirmed,
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => pinOf(t).path)).toEqual(['applier', 'verify[0]/verifier']);
    for (const t of turns) expect(threadOf(t)).toMatchObject({ contextType: 'patch', patchPath: PA_PATCH_PATH });
    expect(turns.map((t) => threadOf(t).planMode === true)).toEqual([false, true]);
    expect(turns[1]!.prompt).toContain('Rozstrzygnięcie wdrażającego: `applied` — because applied');
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['applyCommit', STEP_CLOSE]);
    expect(commits[0]!.files).toEqual(expect.arrayContaining(['pages/m10.md', PA_PATCH_FILE]));
    expect(report.outcome).toBe('done');
    expect(report.conflicts).toEqual([]);
    expect(report.decisions).toHaveLength(2);
    expect(JSON.parse(report.decisions[0]!)).toEqual(resolution('applied'));
  });

  it('[ac:ac-przy-ustawieniu-verify-false-przebieg] with verify: false the run opens no verifier and ends done after the apply commit', async () => {
    const started = await start(
      deps({
        applier: () => {
          put(dir, 'pages/m10.md', '# M10\n\nbar\n');
          put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
          return applier('applied');
        },
      }),
      { verify: false },
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns.map((t) => pinOf(t).node)).toEqual(['applier']);
    expect(runCommits().map((c) => c.step)).toEqual(['applyCommit', STEP_CLOSE]);
    expect(runFile().nodes.verify).toBeUndefined();
    expect((await started.report).outcome).toBe('done');
  });

  it('[ac:ac-rozstrzygniecie-deferred-nie-daje-prz] [ac:ac-wezel-applier-przy-rozstrzygnieciu-de] deferred: nothing written, the patch stays unapplied, the run ends done (not waiting) with the question in conflicts', async () => {
    const conflict = { at: 'pages/m10.md', detail: 'two readings of foo', resolution: 'deferred', question: 'which term?', options: ['bar', 'baz'] };
    const started = await start(
      deps({
        applier: () => applier('deferred', [conflict]),
        verifier: (_pin, input) => {
          expect(input.prompt).toContain('which term?');
          return confirmed();
        },
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(runFile().waiting ?? null).toBeNull();
    expect(runCommits().map((c) => c.step)).toEqual([STEP_CLOSE]);
    expect(patchText()).toBe(PA_PATCH);
    expect(report.outcome).toBe('partial');
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]).toContain('which term?');
    expect(JSON.parse(report.decisions[0]!)).toEqual(resolution('deferred'));
  });

  it('[ac:ac-patch-rozstrzygniety-przez-wdrazajace] [ac:ac-wezel-applier-przy-rozstrzygnieciu-de] rejected: the patch keeps applied: false after the run', async () => {
    const started = await start(
      deps({
        applier: () => applier('rejected', [{ at: 'pages/m10.md', detail: 'M10 says foo is the M30 term', resolution: 'rejected' }]),
        verifier: confirmed,
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(patchText()).toBe(PA_PATCH);
    expect(sh(dir, 'show', `HEAD:${PA_PATCH_FILE}`)).toBe(PA_PATCH);
    expect(runCommits().map((c) => c.step)).not.toContain('applyCommit');
  });

  it('[ac:ac-przy-rozstrzygnieciu-already-applied] [ac:ac-wezel-applier-przy-rozstrzygnieciu-ap] already-applied on an unapplied patch: the apply commit changes only the patch flag', async () => {
    const started = await start(
      deps({
        applier: () => {
          put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
          return applier('already-applied');
        },
        verifier: confirmed,
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const commits = runCommits();
    expect(commits.map((c) => c.step)).toEqual(['applyCommit', STEP_CLOSE]);
    const apply = commits[0]!;
    expect(apply.files.filter((f) => !f.startsWith(PA_RUNS_DIR))).toEqual([PA_PATCH_FILE]);
    expect(sh(dir, 'show', `${apply.sha}:${PA_PATCH_FILE}`)).toBe(PA_APPLIED_PATCH);
    expect(sh(dir, 'show', `${apply.sha}~1:${PA_PATCH_FILE}`)).toBe(PA_PATCH);
  });

  it('[ac:ac-przebieg-patch-application-uruchomion] [ac:ac-raport-przebiegu-patch-application-ur] a run on a patch with applied: true ends done and its report carries already-applied in decisions', async () => {
    put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
    sh(dir, 'commit', '-q', '-am', 'applied');
    const started = await start(deps({ applier: () => applier('already-applied'), verifier: confirmed }));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(runCommits().map((c) => c.step)).toEqual([STEP_CLOSE]);
    expect(report.outcome).toBe('done');
    expect(JSON.parse(report.decisions[0]!)).toMatchObject({ decision: 'already-applied' });
  });

  it('[ac:ac-wyczerpany-limit-rund-petli-verify-ni] [ac:ac-wyczerpany-limit-rund-petli-verify-z] exhausted verify rounds go to gaps, not waiting; a finding still current gives outcome partial', async () => {
    const started = await start(
      deps({
        applier: () => {
          put(dir, 'pages/m10.md', '# M10\n\nbar\n');
          put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
          return applier('applied');
        },
        verifier: () => ({ verdict: 'gaps', findings: [{ at: 'pages/m10.md', text: 'the M20 page still says foo' }] }),
        // `maxRounds` counts the repeats after the first pass (M66 `977hk73a`): one fix round, then exhausted.
        fixer: () => ({ decisions: [], conflicts: [] }),
        gaps: (_pin, input) => {
          expect(input.prompt).toContain('the M20 page still says foo');
          return { conflicts: [{ at: 'pages/m20.md', detail: 'the M20 page still says foo; say bar' }] };
        },
      }),
      { maxRounds: 1 },
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => pinOf(t).path)).toEqual(['applier', 'verify[0]/verifier', 'verify[1]/fixer', 'verify[1]/verifier', 'gaps']);
    expect(threadOf(turns[4]!).planMode).toBe(true);
    expect(runFile().waiting ?? null).toBeNull();
    expect(report.outcome).toBe('partial');
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0]).toContain('pages/m20.md');
  });

  it('[ac:ac-wezel-gaps-oddaje-w-conflicts-tylko-u] exhausted rounds whose findings gaps found fixed end done with empty conflicts', async () => {
    const started = await start(
      deps({
        applier: () => applier('deferred'),
        verifier: () => ({ verdict: 'gaps', findings: [{ at: PA_PATCH_PATH, text: 'the deferral names no options' }] }),
        fixer: () => ({ decisions: [], conflicts: [] }),
        gaps: () => ({ conflicts: [] }),
      }),
      { maxRounds: 1 },
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(report.conflicts).toEqual([]);
    expect(report.outcome).toBe('done');
  });

  it('[ac:ac-przebieg-w-ktorym-weryfikator-oddal-c] [ac:ac-wezel-fixer-poprawia-tylko-uwagi-osta] the fixer gets only the last findings; confirmed after a fix leaves no earlier finding in conflicts', async () => {
    const started = await start(
      deps({
        applier: () => {
          put(dir, 'pages/m10.md', '# M10\n\nbar\n');
          put(dir, PA_PATCH_FILE, PA_APPLIED_PATCH);
          return applier('applied');
        },
        verifier: (pin) => {
          if (pin.path === 'verify[0]/verifier') return { verdict: 'gaps', findings: [{ at: 'pages/m10.md', text: 'first finding: link M20' }] };
          if (pin.path === 'verify[1]/verifier') return { verdict: 'gaps', findings: [{ at: 'pages/m10.md', text: 'second finding: name the term' }] };
          return confirmed();
        },
        fixer: (pin, input) => {
          if (pin.path === 'verify[1]/fixer') {
            expect(input.prompt).toContain('first finding: link M20');
            put(dir, 'pages/m10.md', '# M10\n\nbar, see M20\n');
          } else {
            expect(input.prompt).toContain('second finding: name the term');
            expect(input.prompt).not.toContain('first finding: link M20');
            put(dir, 'pages/m10.md', '# M10\n\nbar (the term), see M20\n');
          }
          return { decisions: [], conflicts: [] };
        },
        gaps: () => {
          throw new Error('gaps must not run after a confirmed verdict');
        },
      }),
      { maxRounds: 3 },
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const report = await started.report;
    expect(turns.map((t) => pinOf(t).path)).toEqual([
      'applier',
      'verify[0]/verifier',
      'verify[1]/fixer',
      'verify[1]/verifier',
      'verify[2]/fixer',
      'verify[2]/verifier',
    ]);
    expect(runCommits().map((c) => c.step)).toEqual(['applyCommit', 'verify[1]/fixCommit', 'verify[2]/fixCommit', STEP_CLOSE]);
    expect(report.conflicts).toEqual([]);
    expect(report.outcome).toBe('done');
  });
});
