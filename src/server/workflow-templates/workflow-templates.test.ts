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
import {
  buildWorkflowTemplateCatalog,
  EMPTY_WORKFLOW_DESCRIPTION,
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

  it('[section:zz8f1kjj] [section:bvz0j1vx] the host package brings the templates brief-implementation (M65) and plan-execution (M63), both entering the catalog', () => {
    const warnings: string[] = [];
    const catalog = buildWorkflowTemplateCatalog(WORKFLOW_TEMPLATE_SOURCES, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
    expect(catalog.list().map((t) => [t.template, t.inputKind])).toEqual([
      ['brief-implementation', 'briefs'],
      ['plan-execution', 'plans'],
    ]);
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
