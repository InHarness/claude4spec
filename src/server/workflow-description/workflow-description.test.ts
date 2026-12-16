/**
 * 2.1.129 — M70 (Workflow Description): the root kind `workflow`, the
 * capability `workflow`, the read `get_workflow_description` with its `rest`
 * rendering `GET /api/workflow-description` and its `internal` rendering on
 * `workflow-description-tools`, and the consumers of the kind in M28
 * (`detect()`) and M17 (the `files` dimension of the release delta).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RootRegistry } from '../roots/registry.js';
import { KIND_DECLARATIONS, SYSTEM_ROOTS, kindDeclaration, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { namespaceExclusions } from '../roots/namespace.js';
import { releasesRouter } from '../routes/releases.js';
import { errorHandler } from '../routes/errors.js';
import { unreleasedCountOf } from '../../shared/unreleased-counter.js';
import { runMigrations } from '../db/migrate.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { FileSerializer } from '../services/file-serializer.js';
import type { FileVersionService } from '../services/file-version.js';
import { ReleaseService } from '../services/release.js';
import { ReleaseFileStore } from '../services/release-store.js';
import type { TagsService } from '../services/tags.js';
import type { VersionService } from '../services/versions.js';
import { SERVER_MOUNT_CONDITIONS } from '../services/turn-mcp-servers.js';
import { GET_WORKFLOW_DESCRIPTION_DESCRIPTION } from './workflow-description-tools-schema.js';
import { hostCapabilityRegistry, projectCapabilitySet } from '../project-types/capabilities.js';
import { moduleMounted } from '../project-types/module-requirements.js';
import { GitService } from '../services/git.js';
import { workflowDescriptionRouter } from '../routes/workflow-description.js';
import { CATALOG } from '../operations/catalog.js';
import {
  buildWorkflowDescriptionToolsServer,
  WORKFLOW_DESCRIPTION_TOOLS_SERVER,
  workflowDescriptionToolsMountCondition,
  workflowDescriptionToolsOperations,
} from '../mcp/workflow-description-tools.js';
import {
  planPinnedContextTypes,
  readWorkflowDescription,
  workflowDescriptionErrors,
  workflowDescriptionHash,
  workflowDescriptionReader,
} from './workflow-description.js';

const WORKFLOW = projectCapabilitySet(['workflow']);

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

describe('M70 — root kind `workflow` and capability `workflow` (2.1.129)', () => {
  it('[section:bl2pozns] the kind: one root `workflow` at `.claude4spec/workflow`, hidden, `workflow.json` → json on HEAD, release yes, references no, agentDirectFs no, zapis yes', () => {
    const decl = KIND_DECLARATIONS.workflow;
    expect(decl.source).toBe('code');
    expect(decl.capability).toBe('workflow');
    expect(decl.sidebar).toBe('hidden');
    expect(decl.fileMap).toEqual([{ pattern: 'workflow.json', format: 'json', track: 'HEAD' }]);
    expect(decl.flags).toEqual({ release: true, references: false, agentDirectFs: false, zapis: true });
    expect(decl.reactions).toEqual([]);
    expect(workflowDescriptionFileName()).toBe('workflow.json');
  });

  it('[section:oo6ingwv] the root exists only with the `workflow` capability; with it the root is a release-flag root (the `files` dimension) and on the agent deny-list', () => {
    expect(SYSTEM_ROOTS.some((r) => r.kind === 'workflow')).toBe(false);
    expect(new RootRegistry([]).byKind('workflow')).toEqual([]);
    const registry = new RootRegistry([], { capabilities: WORKFLOW });
    expect(registry.byKind('workflow')).toEqual([
      { id: 'workflow', name: 'Workflow', dir: '.claude4spec/workflow', kind: 'workflow', builtin: false },
    ]);
    expect(registry.withFlag('release').map((r) => r.id)).toContain('workflow');
    expect(registry.withFlag('agentDirectFs', false).map((r) => r.id)).toContain('workflow');
    expect(registry.facades().map((r) => r.id)).not.toContain('workflow');
  });

  it('[section:oo6ingwv] the capability is M70’s, depends on nothing; M70 is mounted only with it', () => {
    expect(hostCapabilityRegistry().get('workflow')).toEqual({ name: 'workflow', owner: 'M70', dependsOn: [] });
    expect(moduleMounted(WORKFLOW, 'M70')).toBe(true);
    expect(moduleMounted(projectCapabilitySet(['pages', 'entities']), 'M70')).toBe(false);
    expect(workflowDescriptionToolsMountCondition({ capabilities: WORKFLOW })).toBe(true);
    expect(workflowDescriptionToolsMountCondition({ capabilities: projectCapabilitySet(['code-root']) })).toBe(false);
    // The owner's condition is the one the turn reads.
    expect(SERVER_MOUNT_CONDITIONS[WORKFLOW_DESCRIPTION_TOOLS_SERVER]).toBe(workflowDescriptionToolsMountCondition);
  });
});

describe('M70 — get_workflow_description (2.1.129)', () => {
  let cwd: string;
  const root = { dir: '.claude4spec/workflow' };
  const file = () => path.join(cwd, root.dir, 'workflow.json');

  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wfd-')));
    fs.mkdirSync(path.join(cwd, root.dir), { recursive: true });
  });
  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  it('[entity:get-workflow-description] the catalog row: read, project, direct, internal on workflow-description-tools, rest direct, cli/mcp n/a', () => {
    const op = CATALOG.require('get_workflow_description');
    expect(op.opClass).toBe('read');
    expect(op.scope).toBe('project');
    expect(op.channels.internal.kind).toBe('direct');
    expect(op.channels.rest.kind).toBe('direct');
    expect(op.channels.cli.kind).toBe('na');
    expect(op.channels.mcp.kind).toBe('na');
    expect(op.renderings).toEqual({ internal: ['workflow-description-tools.get_workflow_description'] });
    expect(workflowDescriptionToolsOperations().map((o) => o.tool)).toContain('get_workflow_description');
  });

  it('[entity:workflow-description-response] no description file → content and hash null, no error, not a refusal', async () => {
    expect(await readWorkflowDescription(cwd, root)).toEqual({ content: null, hash: null, jsonError: null, errors: [], planPinnedContextTypes: planPinnedContextTypes() });
    // M72 `0n2vkgtm`: the values pinned to plan mode come from the rows' posture — pages_reader is one of them.
    expect(planPinnedContextTypes()).toContain('pages_reader');
    expect(planPinnedContextTypes()).not.toContain('chat');
  });

  it('[entity:workflow-description-response] a file that is not JSON comes back with its content, hash and the parser message, no rule counted', async () => {
    fs.writeFileSync(file(), '{ nope');
    const res = await readWorkflowDescription(cwd, root);
    expect(res.content).toBe('{ nope');
    expect(res.hash).toBe(workflowDescriptionHash('{ nope'));
    expect(typeof res.jsonError).toBe('string');
    expect(res.errors).toEqual([]);
  });

  it('[ac:ac-opis-z-wezlem-context-agent-w-wartosc] [entity:workflow-description-response] a context type the registry lacks is no error of the description: run conditions are checked before each instance', async () => {
    const desc = {
      $schema: 'c4s-workflow/1',
      name: 'x',
      inputs: {},
      commitRepository: 'spec',
      entry: 'review',
      nodes: { review: { type: 'context-agent', contextType: 'reviewer', prompt: 'p', result: {} } },
    };
    fs.writeFileSync(file(), JSON.stringify(desc));
    const res = await readWorkflowDescription(cwd, root);
    expect(res.jsonError).toBeNull();
    expect(res.errors.filter((e) => e.path.startsWith('nodes.review.contextType') || e.path.startsWith('nodes.review.args'))).toEqual([]);
    // A node of a value with a mandatory anchoring and no `args` key passes too.
    const patch = { ...desc, nodes: { review: { type: 'context-agent', contextType: 'patch', prompt: 'p', result: {} } } };
    expect(workflowDescriptionErrors(patch).filter((e) => e.path.startsWith('nodes.review.args'))).toEqual([]);
  });

  it('the engine rules: a wrong $schema is on `$schema`; a non-object is one error on the whole description', () => {
    expect(workflowDescriptionErrors({ $schema: 'other', nodes: {} })).toContainEqual(
      expect.objectContaining({ path: '$schema' }),
    );
    expect(workflowDescriptionErrors([1, 2])).toEqual([{ path: '', message: 'the description must be a JSON object' }]);
  });

  // The gate (no route and no tools without `workflow`) is proven on a real
  // project context in `workspace/context.workflow-description.route.test.ts`.
  it('[entity:get-api-workflow-description] GET /api/workflow-description answers the read with the DTO', async () => {
    fs.writeFileSync(file(), '{"$schema":"c4s-workflow/1"}');
    const withRoute = express().use('/api/workflow-description', workflowDescriptionRouter(workflowDescriptionReader(cwd, root)));
    const ok = await request(withRoute).get('/api/workflow-description');
    expect(ok.status).toBe(200);
    expect(ok.body.content).toBe('{"$schema":"c4s-workflow/1"}');
    expect(Object.keys(ok.body).sort()).toEqual(['content', 'errors', 'hash', 'jsonError', 'planPinnedContextTypes']);
  });

  it('[entity:workflow-description-tools-get-workflow-description] the server carries get_workflow_description: its description, readOnlyHint alone, and a toolSuccess envelope with the DTO', async () => {
    const server = buildWorkflowDescriptionToolsServer({ reader: workflowDescriptionReader(cwd, root), projectId: 'p' });
    expect(server.tools.map((t) => t.name)).toEqual(['get_workflow_description']);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = (await client.listTools()).tools;
      expect(listed.map((t) => t.name)).toEqual(['get_workflow_description']);
      expect(listed[0]!.description).toBe(GET_WORKFLOW_DESCRIPTION_DESCRIPTION);
      expect(listed[0]!.annotations).toEqual({ readOnlyHint: true });

      const call = async () => {
        const res = await client.callTool({ name: 'get_workflow_description', arguments: {} });
        const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
        return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
      };

      // No file: content and hash null, not a refusal.
      const empty = await call();
      expect(empty.isError).toBe(false);
      expect(empty.body).toMatchObject({ content: null, hash: null, jsonError: null, errors: [] });

      fs.writeFileSync(file(), '{ nope');
      const broken = await call();
      expect(broken.isError).toBe(false);
      expect(broken.body).toMatchObject({ content: '{ nope', hash: workflowDescriptionHash('{ nope'), errors: [] });
      expect(typeof broken.body.jsonError).toBe('string');
      for (const key of ['content', 'hash', 'jsonError', 'errors']) expect(broken.body).toHaveProperty(key);
    } finally {
      await client.close();
    }
  });
});

describe('M28 — detect() with the root of kind `workflow` (2.1.129)', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wfd-git-')));
    git(cwd, 'init', '-b', 'main');
    fs.mkdirSync(path.join(cwd, '.claude4spec', 'workflow'), { recursive: true });
  });
  afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

  it('[ac:ac-w-projekcie-typu-workflow-detect-wykr] [section:mm4bidri] in a project without pages, detect() finds the repository when the workflow description root lies in the worktree', async () => {
    const without = new GitService(cwd, [], undefined, null, null, { hasPages: false });
    expect((await without.detect()).detected).toBe(false);
    const withWorkflow = new GitService(cwd, [], undefined, null, null, {
      workflowRootDirs: [path.join(cwd, '.claude4spec', 'workflow')],
      hasPages: false,
    });
    const status = await withWorkflow.detect();
    expect(status).toMatchObject({ detected: true, rootPath: cwd });
    expect(withWorkflow.projectRegistryRoots()).toContainEqual({ dir: path.join(cwd, '.claude4spec', 'workflow'), kind: 'workflow' });
  });
});

describe('M17 — the workflow description in the release delta of a Workflow project (2.1.129)', () => {
  let dir: string;
  let db: Database.Database;
  let releaseStore: ReleaseFileStore;
  let service: ReleaseService;
  const workflowDir = () => path.join(dir, '.claude4spec', 'workflow');

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commit = (msg: string): void => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-m', msg);
  };
  /** A release row + its metadata file; the caller commits it (the marker). */
  const cut = (name: string, createdAt: string): number => {
    releaseStore.write(name, { name, slug: name, description: name, createdAt, createdBy: 'user', roots: [] });
    return Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, 'user', ?)`)
        .run(name, name, name, createdAt).lastInsertRowid,
    );
  };
  const v1Description = JSON.stringify({ $schema: 'c4s-workflow/1', name: 'flow', nodes: {} }, null, 2) + '\n';
  const v2Description = JSON.stringify({ $schema: 'c4s-workflow/1', name: 'flow-2', nodes: {} }, null, 2) + '\n';

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wfd-release-')));
    git(dir, 'init', '-b', 'main');
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'Test');
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'flow' }, null, 2));
    write('.claude4spec/workflow/workflow.json', v1Description);

    db = new Database(':memory:');
    runMigrations(db);
    releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    const host = {
      getEntity: () => null,
      listEntities: () => [],
      getAvailable: () => true,
      diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
    } as unknown as PluginHost;
    service = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      new FileSerializer({} as unknown as ConstructorParameters<typeof FileSerializer>[0]),
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      null,
      () => null,
      dir,
      [],
      [],
    );
    service.setReleaseStore(releaseStore);
    // A Workflow project: capabilities {workflow} — no page root, no entity axis.
    service.setGitService(
      new GitService(dir, [], undefined, null, null, { workflowRootDirs: [workflowDir()], hasPages: false }),
    );
    service.setEntitiesCapability(false);
    // The file roots as the project context derives them: release-flag roots of
    // the registry that are neither `pages` nor `entities` — here only `workflow`.
    const registry = new RootRegistry([], { capabilities: WORKFLOW });
    const fileRoots = registry
      .withFlag('release')
      .filter((r) => r.kind !== 'pages' && r.kind !== 'entities')
      .map((r) => {
        const namespace = namespaceExclusions(kindDeclaration(r.kind), { id: r.id, dir: r.dir }, dir);
        return { rootId: r.id, dir: path.join(dir, r.dir), excludes: (rel: string) => namespace.excludes(rel) };
      });
    expect(fileRoots.map((r) => r.rootId)).toEqual(['workflow']);
    service.setFileRoots(fileRoots);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** v1 committed; then the description changes, and files outside the root (a page-like markdown, an entity file) change too. */
  function changeDescription(): number {
    const v1 = cut('v1', '2026-12-01T00:00:00.000Z');
    commit('v1');
    write('.claude4spec/workflow/workflow.json', v2Description);
    write('pages/index.md', '# Not a page here\n');
    write('.claude4spec/entities/endpoint/e.json', '{"slug":"e"}\n');
    return v1;
  }

  it('[ac:ac-release-diff-dwoch-wydan-projektu-typ] [section:s7554pgt] the diff of two releases carries the changed `.claude4spec/workflow/workflow.json` in `files`, with a line diff', async () => {
    const v1 = changeDescription();
    const v2 = cut('v2', '2026-12-02T00:00:00.000Z');
    commit('v2');
    const delta = await service.getReleaseDiff(v1, v2);
    expect(delta.files).toHaveLength(1);
    const entry = delta.files[0]!;
    // The root's own path: rootId `workflow` (dir `.claude4spec/workflow`) + `workflow.json`.
    expect(entry).toMatchObject({ rootId: 'workflow', path: 'workflow.json', op: 'update' });
    expect(path.join(registryRootDir(), entry.path)).toBe('.claude4spec/workflow/workflow.json');
    const lines = (entry as { line_diff?: { lines: Array<{ op: string; content: string }> } }).line_diff?.lines ?? [];
    expect(lines).toContainEqual({ op: 'removed', content: '  "name": "flow",' });
    expect(lines).toContainEqual({ op: 'added', content: '  "name": "flow-2",' });
  });

  it('[ac:ac-w-projekcie-typu-workflow-delta-relea] [section:sst7382i] the delta of a Workflow project carries no page and no entity entries — even with markdown and entity files changed in the repository', async () => {
    const v1 = changeDescription();
    const unreleased = await service.getUnreleasedDiff(v1);
    expect(unreleased.pages).toEqual([]);
    expect(unreleased.entities).toEqual([]);
    expect(unreleased.files.map((f) => `${f.rootId}/${f.path}`)).toEqual(['workflow/workflow.json']);
    const v2 = cut('v2', '2026-12-02T00:00:00.000Z');
    commit('v2');
    const between = await service.getReleaseDiff(v1, v2);
    expect(between.pages).toEqual([]);
    expect(between.entities).toEqual([]);
  });

  it('[ac:ac-zmiana-opisu-workflowu-w-projekcie-wo] a change of the workflow description is an unreleased change: the counter counts it as one file', async () => {
    const v1 = changeDescription();
    const app = express().use(express.json()).use('/api/releases', releasesRouter(service)).use(errorHandler);
    const res = await request(app).get(`/api/releases/v1/diff/current?view=operation&summaryOnly=true`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.total).toEqual({ entities: 0, pages: 0, files: 1 });
    expect(unreleasedCountOf(res.body.data.total)).toBe(1);
    expect(res.body.data.files).toEqual([{ rootId: 'workflow', path: 'workflow.json', op: 'update' }]);
    expect(v1).toBeGreaterThan(0);
  });
});

/** The registry's dir of the `workflow` root, relative to the project. */
function registryRootDir(): string {
  return new RootRegistry([], { capabilities: WORKFLOW }).byKind('workflow')[0]!.dir;
}
