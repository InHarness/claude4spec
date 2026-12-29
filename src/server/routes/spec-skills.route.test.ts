import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { operationClassOf } from '../operations/profiles.js';
import { readConfig, writeConfig, type SkillConfig } from '../config.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { expectOperationMatchesRecord } from '../../../tests/helpers/operation-records.js';
import { listExposedProjectRows } from '../services/exposed-projects.js';
import { specSkillsRouter } from './spec-skills.js';
import type { SkillMetadata, SkillRegistry } from '../services/skill-registry.js';

/**
 * 2.1.9 — M52 L4: `GET /api/spec-skills/exposed-projects` (endpoint
 * `get-api-spec-skills-exposed-projects`, DTO `exposed-project-row`), the `rest`
 * rendering of `list_exposed_projects` (sheet `katalog-operacji-m52`, row 4).
 *
 * The rig is a workspace of real project directories with real `config.json`
 * files; the route is bound to the current project exactly as the project
 * context binds it (its id, its attachments read per call, the workspace's
 * exposed projects read per call).
 *
 * 2.2.8 (file v6): `skill.uses` left the file — the connections are `access`
 * entries with `skills:read`, keyed by the provider's project id; the rows are
 * read from the relation, one per project id, never grouped by name, and their
 * status is `ok` or `unavailable` (DTO `exposed-project-row`).
 */

registerCoreOperations();

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/**
 * A project directory; 2.1.77 (M52 `ybbal0vf`): a provider is a project of a
 * type with `skill-exposure` (here `skill`), the type in the file and in its
 * workspace record — there is no exposure toggle.
 */
function project(name: string, skill: SkillConfig, projectType?: string): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-spec-skills-route-'));
  tmpDirs.push(cwd);
  writeConfig(cwd, { name, ...(projectType ? { projectType } : {}), skill });
  return cwd;
}

/** A workspace: `shop` (current) connects `billing`, `ghost` (outside the workspace) and both `docs` providers. */
function workspace(opts: { isReady?: (id: string) => boolean } = {}) {
  const skillsRead = { allow: ['skills:read'] };
  const projects = [
    { id: 'shop', projectType: 'skill', cwd: project('Shop', { name: 'shop-skill', description: 'The shop.' }, 'skill') },
    { id: 'billing', projectType: 'skill', cwd: project('Billing', { name: 'billing-rules', description: 'How billing works.' }, 'skill') },
    { id: 'docs-a', projectType: 'skill', cwd: project('Docs A', { name: 'docs', description: 'Docs A.' }, 'skill') },
    { id: 'docs-b', projectType: 'skill', cwd: project('Docs B', { name: 'docs', description: 'Docs B.' }, 'skill') },
    { id: 'legal', projectType: 'skill', cwd: project('Legal', { name: 'legal-terms', description: 'Terms.' }, 'skill') },
    // A Specification (no record type = `spec`) with exposure keys in its file: no provider.
    { id: 'hidden', cwd: project('Hidden', { name: 'hidden-skill', description: 'Not exposed.' }) },
  ];
  const shop = projects[0]!.cwd;
  writeConfig(shop, { access: { billing: skillsRead, ghost: skillsRead, 'docs-a': skillsRead, 'docs-b': skillsRead } } as never);
  const app = express().use(
    '/api/spec-skills',
    specSkillsRouter({
      listExposedProjects: () =>
        listExposedProjectRows({
          consumerId: 'shop',
          access: readConfig(shop).access,
          projects,
          warn: () => {},
          ...(opts.isReady ? { isReady: opts.isReady } : {}),
        }),
    }),
  );
  return { app, shop, projects };
}

describe('GET /api/spec-skills/exposed-projects (M52 L4, 2.1.9)', () => {
  it('[entity:get-api-spec-skills-exposed-projects] GET answers 200 { data: rows } — every exposed project of the workspace, every attachment of the current project, dangling included; read-only', async () => {
    const { app, shop } = workspace();
    const before = fs.readFileSync(path.join(shop, '.claude4spec', 'config.json'), 'utf8');
    const res = await request(app).get('/api/spec-skills/exposed-projects');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect((res.body.data as Array<{ name: string }>).map((r) => r.name)).toEqual([
      'billing-rules',
      'docs',
      'docs',
      'ghost',
      'legal-terms',
    ]);
    // Read-only: the current project's config is untouched.
    expect(fs.readFileSync(path.join(shop, '.claude4spec', 'config.json'), 'utf8')).toBe(before);
    // No other verb on the route.
    expect((await request(app).post('/api/spec-skills/exposed-projects').send({})).status).toBe(404);
  });

  it('[ac:ac-get-api-spec-skills-exposed-projects] a provider row with status ok carries the slug of its project type from the record copy; unavailable rows carry none (2.1.86)', async () => {
    const { app } = workspace();
    const rows = (await request(app).get('/api/spec-skills/exposed-projects')).body.data as Array<Record<string, unknown>>;
    for (const row of rows) {
      if (row.status === 'ok') expect(row.projectType).toBe('skill');
      else expect(row).not.toHaveProperty('projectType');
    }
    expect(rows.some((r) => r.status === 'ok')).toBe(true);
    expect(rows.some((r) => r.status !== 'ok')).toBe(true);
  });

  it('[entity:exposed-project-row] each row carries name, description?, projectId, projectType?, uses and status (ok | unavailable) — one row per provider id, no ambiguity, no confirmation field', async () => {
    const { app } = workspace();
    const res = await request(app).get('/api/spec-skills/exposed-projects');
    expect(res.body.data).toEqual([
      { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
      // Two providers share the name `docs`: two rows, keyed by their ids — no ambiguity.
      { name: 'docs', description: 'Docs A.', projectId: 'docs-a', projectType: 'skill', uses: true, status: 'ok' },
      { name: 'docs', description: 'Docs B.', projectId: 'docs-b', projectType: 'skill', uses: true, status: 'ok' },
      // An entry toward a project outside the workspace: named by its id, unavailable.
      { name: 'ghost', projectId: 'ghost', uses: true, status: 'unavailable' },
      // Exposed, not attached.
      { name: 'legal-terms', description: 'Terms.', projectId: 'legal', projectType: 'skill', uses: false, status: 'ok' },
    ]);
    for (const row of res.body.data as Array<Record<string, unknown>>) {
      expect(Object.keys(row).every((k) => ['name', 'description', 'projectId', 'projectType', 'uses', 'status'].includes(k))).toBe(true);
      // `projectId` is required — the key of the access entry.
      expect(typeof row.projectId).toBe('string');
      expect(row).not.toHaveProperty('confirmed');
      expect(typeof row.name).toBe('string');
      expect(typeof row.uses).toBe('boolean');
      expect(['ok', 'unavailable']).toContain(row.status);
    }
    // The current project never has a row.
    expect(JSON.stringify(res.body.data)).not.toContain('shop');
  });

  it('[ac:m52-dangling-attachment-marked-unavailable] a dangling attachment comes back with status `unavailable` — the #skills card marks it Unavailable', async () => {
    const { app, projects } = workspace();
    const ghost = (await request(app).get('/api/spec-skills/exposed-projects')).body.data.find((r: { name: string }) => r.name === 'ghost');
    expect(ghost).toEqual({ name: 'ghost', projectId: 'ghost', uses: true, status: 'unavailable' });
    // The provider `billing` clears its `skill.name`: that connection is unavailable now, too (named by its id).
    writeConfig(projects[1]!.cwd, { skill: { name: null } });
    const billing = (await request(app).get('/api/spec-skills/exposed-projects')).body.data.find(
      (r: { projectId?: string }) => r.projectId === 'billing',
    );
    expect(billing).toEqual({ name: 'billing', projectId: 'billing', uses: true, status: 'unavailable' });
  });

  it('[criterion:8.4-07] an entry with skills:read toward an unavailable project is a row with status unavailable, named by the target id, with no description and no type — outside the workspace, not ready, without skill-exposure, without skill.description', async () => {
    const notReady = new Set<string>();
    const { app, shop, projects } = workspace({ isReady: (id) => !notReady.has(id) });
    const skillsRead = { allow: ['skills:read'] };
    // `hidden` (a Specification, no `skill-exposure`) and `legal` get an entry too.
    writeConfig(shop, { access: { hidden: skillsRead, legal: skillsRead } } as never);
    // `docs-b` loses its description; `billing` is not ready.
    writeConfig(projects[3]!.cwd, { skill: { description: null } });
    notReady.add('billing');
    const rows = (await request(app).get('/api/spec-skills/exposed-projects')).body.data as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      { name: 'billing', projectId: 'billing', uses: true, status: 'unavailable' },
      { name: 'docs', description: 'Docs A.', projectId: 'docs-a', projectType: 'skill', uses: true, status: 'ok' },
      { name: 'docs-b', projectId: 'docs-b', uses: true, status: 'unavailable' },
      { name: 'ghost', projectId: 'ghost', uses: true, status: 'unavailable' },
      { name: 'hidden', projectId: 'hidden', uses: true, status: 'unavailable' },
      { name: 'legal-terms', description: 'Terms.', projectId: 'legal', projectType: 'skill', uses: true, status: 'ok' },
    ]);
  });

  it('[entity:exposed-project-row] an unavailable entry is logged as a warning, not an error; a provider without description and without an entry has no row', () => {
    const warnings: string[] = [];
    const { shop, projects } = workspace();
    writeConfig(projects[4]!.cwd, { skill: { description: null } });
    const rows = listExposedProjectRows({ consumerId: 'shop', access: readConfig(shop).access, projects, warn: (m) => warnings.push(m) });
    expect(rows.map((r) => r.projectId)).not.toContain('legal');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"ghost"');
    expect(warnings[0]).toContain('unavailable');
  });

  it('[entity:exposed-project-row] `uses` is the `allow` of the entry toward the provider: a "*" entry with skills:read ticks no row, and the current project never has a row', () => {
    const { shop, projects } = workspace();
    writeConfig(shop, { access: { billing: null, ghost: null, 'docs-a': null, 'docs-b': null } } as never);
    writeConfig(shop, { access: { '*': { allow: ['skills:read'] }, shop: { allow: ['skills:read'] } } } as never);
    const rows = listExposedProjectRows({ consumerId: 'shop', access: readConfig(shop).access, projects, warn: () => {} });
    expect(rows.map((r) => [r.projectId, r.uses, r.status])).toEqual([
      ['billing', false, 'ok'],
      ['docs-a', false, 'ok'],
      ['docs-b', false, 'ok'],
      ['legal', false, 'ok'],
    ]);
  });

  /**
   * 2.1.26 — the M52 page embeds the `spec-operation` records instead of the
   * `katalog-operacji-m52` sheet, so the row is held against its record
   * `list-exposed-projects`.
   */
  it('[entity:list-exposed-projects] list_exposed_projects: workspace, direct, internal/cli/mcp n/a with the record\'s reason, rest direct, no effects, idempotent, no codes, no renderings, addressed by the current project — and its rest rendering answers the same twice', async () => {
    const CARD_ONLY = 'zasila wyłącznie kartę ustawień';
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'list_exposed_projects',
        zasieg: 'workspace',
        channels: {
          internal: { kind: 'na', reason: CARD_ONLY },
          cli: { kind: 'na', reason: CARD_ONLY },
          mcp: { kind: 'na', reason: CARD_ONLY },
          rest: { kind: 'direct' },
        },
        efekty: ['none'],
        idempotencja: true,
        opisTresci: undefined,
        kodyBledow: [],
        narzedzia: {},
      },
      {},
    );
    expect(operationClassOf(op)).toBe('read');
    // Addressed by the current project (its attachments), not by an argument; no paging.
    expect(op.inputSchema).toEqual({});
    // Observable: the read has no guard — it answers, and answers the same twice.
    const { app } = workspace();
    const a = await request(app).get('/api/spec-skills/exposed-projects');
    const b = await request(app).get('/api/spec-skills/exposed-projects');
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
  });
});

/**
 * 2.1.9 — M52 L4: `POST /api/spec-skills/style-forks` (endpoint
 * `post-api-spec-skills-style-forks`, DTOs `fork-writing-style-request` /
 * `fork-writing-style-response`), the `rest` rendering of `fork_writing_style`
 * (sheet `katalog-operacji-m52`, row 3).
 *
 * The rig is a project as `project-context.ts` builds it: the registry roots
 * mounted (the `skills` root with its facade), the project registry with its
 * `project-rooted` source and the builtin envelopes
 * pushed by the real loader — the reference style `layered-vertical-slices`
 * comes from a plugin, with its `workflows/` and `templates/` files.
 */
/**
 * A writing style that does not come from a plugin: one entry of a minimal
 * `project-exposed` registration (an attached exposed project's style), read
 * from memory.
 */
function exposeStyle(registry: SkillRegistry, slug: string, title: string): void {
  const meta: SkillMetadata = { slug, title, description: 'Ours.', language: 'en', scope: 'writing-style', source: 'project-exposed', path: '', project: 'billing' };
  registry.registerSource({
    name: `project-exposed:test:${slug}`,
    source: 'project-exposed',
    scopes: ['writing-style'],
    rank: { 'writing-style': 'project-exposed' },
    writable: false,
    scan: 'push',
    list: () => ({ entries: [meta], skipped: [] }),
    read: () => ({ content: `# ${title}\n`, files: {} }),
    unresolved: () => [],
  });
}

describe('POST /api/spec-skills/style-forks (M52 L4, 2.1.9)', () => {
  const PLUGIN_STYLE = 'layered-vertical-slices';
  const INACTIVE_PLUGIN_STYLE = 'plain-notes';

  async function forkRig() {
    const { FileWatchRuntime } = await import('../fs/watcher.js');
    const { RootRegistry } = await import('../roots/registry.js');
    const { registerCoreReactions } = await import('../workspace/core-reactions.js');
    const { mountRegistryRoots } = await import('../workspace/root-registry-runtime.js');
    const { SkillRegistry } = await import('../services/skill-registry.js');
    const { registerProjectRootedSkills } = await import('../services/project-rooted-skills.js');
    const { forkWritingStyle } = await import('../services/style-fork.js');
    const { PluginRegistryImpl } = await import('../core/plugin-host/registry.js');
    const { loadBuiltinEnvelopes } = await import('../core/plugin-host/loader.js');
    const { configRouter } = await import('./config.js');
    registerCoreReactions();

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-style-forks-'));
    tmpDirs.push(cwd);
    writeConfig(cwd, { name: 'Shop', writingStyle: PLUGIN_STYLE });
    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    const runtime = new FileWatchRuntime({ fsEvents: false });
    const roots = new RootRegistry(userRoots);
    const mounted = await mountRegistryRoots({ cwd, registry: roots, userRoots, w: runtime.scoped('context:style-forks#1') });
    const skills = mounted.rootRuntimes.find((rt) => rt.root.id === 'skills');
    expect(skills, 'the skills root has a facade').toBeDefined();
    const registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registerProjectRootedSkills(registry, roots, cwd);
    const plugins = new PluginRegistryImpl();
    await loadBuiltinEnvelopes(plugins);
    for (const skill of plugins.listSkills()) registry.addPluginSkill(skill);
    // 2.1.17 — a second writing style from a plugin, NOT the active one
    // (`config.writingStyle` is the reference style).
    registry.addPluginStyle({
      slug: INACTIVE_PLUGIN_STYLE,
      title: 'Plain Notes',
      description: 'A plugin style no project setting points at.',
      compatVersion: 1,
      language: 'en',
      content: '# Plain Notes\n\nWrite plainly.\n',
      files: { 'templates/note.md': '# Note\n' },
    });

    const app = express()
      .use(
        '/api/spec-skills',
        specSkillsRouter({
          listExposedProjects: () => [],
          forkWritingStyle: (input) => forkWritingStyle({ registry, skillsRoot: () => ({ pages: skills!.pages }) }, input),
        }),
      )
      .use('/api', express.json(), configRouter({ cwd, skillRegistry: registry }));
    const skillsDir = path.join(cwd, '.claude4spec', 'skills');
    const configBytes = () => fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8');
    const frontmatterOf = async (slug: string) => {
      const matter = (await import('gray-matter')).default;
      return matter(fs.readFileSync(path.join(skillsDir, slug, 'SKILL.md'), 'utf8'), {}).data as Record<string, unknown>;
    };
    return { cwd, app, registry, skillsDir, configBytes, frontmatterOf, close: () => runtime.close() };
  }

  it('[entity:post-api-spec-skills-style-forks] POST answers 201 with the copy\'s address and writes the plugin style\'s package into the skills root — for any plugin style, the slug is not compared with config.writingStyle; refuses a taken slug (409 SKILL_ALREADY_EXISTS), an unknown style (404 SKILL_NOT_FOUND) and a style that does not come from a plugin (400 INVALID_ARGUMENT)', async () => {
    const r = await forkRig();
    try {
      const plugin = r.registry.resolve(PLUGIN_STYLE);
      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ slug: PLUGIN_STYLE, path: `${PLUGIN_STYLE}/SKILL.md` });
      // The whole package: SKILL.md plus every file the plugin carries.
      expect(fs.existsSync(path.join(r.skillsDir, PLUGIN_STYLE, 'SKILL.md'))).toBe(true);
      const fileNames = Object.keys(plugin.files);
      expect(fileNames.length).toBeGreaterThan(0);
      for (const f of fileNames) {
        expect(fs.readFileSync(path.join(r.skillsDir, PLUGIN_STYLE, f), 'utf8'), f).toBe(plugin.files[f]!.content);
      }

      const again = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('SKILL_ALREADY_EXISTS');

      const unknown = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: 'no-such-style' });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('SKILL_NOT_FOUND');

      // A style of an attached exposed project is not a plugin's.
      exposeStyle(r.registry, 'team-voice', 'Team Voice');
      const notPlugin = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: 'team-voice' });
      expect(notPlugin.status).toBe(400);
      expect(notPlugin.body.error.code).toBe('INVALID_ARGUMENT');
      expect(fs.existsSync(path.join(r.skillsDir, 'team-voice'))).toBe(false);

      // A plugin style other than the active one is copied too (2.1.17).
      const other = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: INACTIVE_PLUGIN_STYLE });
      expect(other.status).toBe(201);
      expect(other.body).toEqual({ slug: INACTIVE_PLUGIN_STYLE, path: `${INACTIVE_PLUGIN_STYLE}/SKILL.md` });

      // POST only.
      expect((await request(r.app).get('/api/spec-skills/style-forks')).status).toBe(404);
    } finally {
      await r.close();
    }
  });

  it('[entity:fork-writing-style-request] the body carries `slug`, the plugin style to copy — not necessarily config.writingStyle; the local package gets that very slug; a body without it is a 400', async () => {
    const r = await forkRig();
    try {
      const missing = await request(r.app).post('/api/spec-skills/style-forks').send({});
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('INVALID_ARGUMENT');
      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(res.status).toBe(201);
      expect(res.body.slug).toBe(PLUGIN_STYLE);
      expect(fs.existsSync(path.join(r.skillsDir, PLUGIN_STYLE, 'SKILL.md'))).toBe(true);
      // `slug` need not equal config.writingStyle.
      expect(readConfig(r.cwd).writingStyle).not.toBe(INACTIVE_PLUGIN_STYLE);
      const other = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: INACTIVE_PLUGIN_STYLE });
      expect(other.status).toBe(201);
      expect(other.body.slug).toBe(INACTIVE_PLUGIN_STYLE);
      expect(fs.existsSync(path.join(r.skillsDir, INACTIVE_PLUGIN_STYLE, 'SKILL.md'))).toBe(true);
    } finally {
      await r.close();
    }
  });

  it('[entity:fork-writing-style-response] the 201 body is exactly { slug, path } — the created package\'s slug and its SKILL.md path relative to the skills root; no content', async () => {
    const r = await forkRig();
    try {
      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(res.status).toBe(201);
      expect(Object.keys(res.body).sort()).toEqual(['path', 'slug']);
      expect(res.body.slug).toBe(PLUGIN_STYLE);
      expect(res.body.path).toBe(`${PLUGIN_STYLE}/SKILL.md`);
      expect(fs.existsSync(path.join(r.skillsDir, res.body.path as string))).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('Layered Vertical Slices');
    } finally {
      await r.close();
    }
  });

  /**
   * 2.1.26 — held against the `spec-operation` record `fork-writing-style` (the
   * M52 page no longer embeds the `katalog-operacji-m52` sheet).
   */
  it('[entity:fork-writing-style] fork_writing_style: project, human-mediated, internal/cli/mcp n/a with the record\'s reason, rest direct, file + ui-notify effects, not idempotent, no content input, codes SKILL_NOT_FOUND, SKILL_ALREADY_EXISTS, INVALID_ARGUMENT, no renderings, addressed by the slug of any plugin style — an existing package of the slug is refused, never overwritten, and a style not from a plugin is INVALID_ARGUMENT', async () => {
    const SETTINGS_CARD = 'akcja karty ustawień';
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'fork_writing_style',
        mediacja: 'human-mediated',
        channels: {
          internal: { kind: 'na', reason: SETTINGS_CARD },
          cli: { kind: 'na', reason: SETTINGS_CARD },
          mcp: { kind: 'na', reason: SETTINGS_CARD },
          rest: { kind: 'direct' },
        },
        efekty: ['file', 'ui-notify'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: ['SKILL_NOT_FOUND', 'SKILL_ALREADY_EXISTS', 'INVALID_ARGUMENT'],
        narzedzia: {},
      },
      {},
    );
    expect(operationClassOf(op)).toBe('write');
    expect(Object.keys(op.inputSchema)).toEqual(['slug']);
    // Addressing: the slug of a plugin writing style — any, not only the active one.
    expect(op.summary).toContain('not only the active one');
    expect(op.summary).toContain('not compared with `config.writingStyle`');

    const r = await forkRig();
    try {
      // A package of that slug already lies in the skills root (even an invalid one).
      const own = path.join(r.skillsDir, PLUGIN_STYLE);
      fs.mkdirSync(own, { recursive: true });
      fs.writeFileSync(path.join(own, 'notes.md'), 'mine\n');
      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SKILL_ALREADY_EXISTS');
      expect(fs.readdirSync(own)).toEqual(['notes.md']);
      expect(fs.readFileSync(path.join(own, 'notes.md'), 'utf8')).toBe('mine\n');

      // The record's `zachowanie`: a style that does not come from a plugin is INVALID_ARGUMENT.
      exposeStyle(r.registry, 'house-voice', 'House Voice');
      const notPlugin = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: 'house-voice' });
      expect(notPlugin.status).toBe(400);
      expect(notPlugin.body.error.code).toBe('INVALID_ARGUMENT');
      expect(fs.existsSync(path.join(r.skillsDir, 'house-voice'))).toBe(false);
    } finally {
      await r.close();
    }
  });

  it('[ac:m52-style-fork-keeps-writing-style-config] the fork leaves config.writingStyle unchanged — the active style now resolves to the local copy, which records its origin in forkedFrom', async () => {
    const r = await forkRig();
    try {
      const before = r.configBytes();
      expect((await request(r.app).get('/api/writing-styles')).body.available.find((s: { slug: string }) => s.slug === PLUGIN_STYLE).source).toBe(
        'plugin',
      );
      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE });
      expect(res.status).toBe(201);
      expect(r.configBytes()).toBe(before);
      expect(readConfig(r.cwd).writingStyle).toBe(PLUGIN_STYLE);
      const styles = (await request(r.app).get('/api/writing-styles')).body;
      expect(styles.active).toBe(PLUGIN_STYLE);
      expect(styles.available.find((s: { slug: string }) => s.slug === PLUGIN_STYLE).source).toBe('project-rooted');
      const matter = (await import('gray-matter')).default;
      const data = matter(fs.readFileSync(path.join(r.skillsDir, PLUGIN_STYLE, 'SKILL.md'), 'utf8'), {}).data;
      expect(data).toMatchObject({ scope: 'writing-style', title: 'Layered Vertical Slices' });
      expect(String(data.forkedFrom)).toContain(PLUGIN_STYLE);
      // A header the skills root reads: the reference style carries no compatVersion,
      // so neither does the copy (absent = compatible, never checked) — and no `version`.
      expect(data.compatVersion).toBeUndefined();
      expect(data).not.toHaveProperty('version');
    } finally {
      await r.close();
    }
  });

  it('[ac:m52-style-fork-accepts-inactive-plugin-style] forking a plugin writing style whose slug differs from config.writingStyle creates a local package of that slug, and switches nothing', async () => {
    const r = await forkRig();
    try {
      const before = r.configBytes();
      expect(readConfig(r.cwd).writingStyle).toBe(PLUGIN_STYLE);
      expect(r.registry.winnerOf(INACTIVE_PLUGIN_STYLE)?.source).toBe('plugin');

      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: INACTIVE_PLUGIN_STYLE });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ slug: INACTIVE_PLUGIN_STYLE, path: `${INACTIVE_PLUGIN_STYLE}/SKILL.md` });
      // The local package of that very slug: SKILL.md and the style's files.
      expect(fs.existsSync(path.join(r.skillsDir, INACTIVE_PLUGIN_STYLE, 'SKILL.md'))).toBe(true);
      expect(fs.readFileSync(path.join(r.skillsDir, INACTIVE_PLUGIN_STYLE, 'templates', 'note.md'), 'utf8')).toBe('# Note\n');
      // A valid package: the registry now resolves the slug to the local copy.
      expect(r.registry.winnerOf(INACTIVE_PLUGIN_STYLE)?.source).toBe('project-rooted');
      // Nothing switched: the config is byte-identical, the active style is still the other one.
      expect(r.configBytes()).toBe(before);
      expect((await request(r.app).get('/api/writing-styles')).body.active).toBe(PLUGIN_STYLE);
      // No package of the active style was made.
      expect(fs.existsSync(path.join(r.skillsDir, PLUGIN_STYLE))).toBe(false);
    } finally {
      await r.close();
    }
  });

  it('[ac:m52-style-fork-clamps-unsupported-version] after forking a plugin style whose compatVersion is above the supported one, load_skill_file for its slug serves the copy from the project-rooted source', async () => {
    const { SUPPORTED_SKILL_COMPAT_VERSION } = await import('../services/skill-registry.js');
    const { loadSkillFile } = await import('../services/skill-operations.js');
    const r = await forkRig();
    try {
      // A plugin style carrying a compatVersion the disk sources would skip (the
      // plugin source does not check it, M37 `r23brl2y`).
      const FUTURE_STYLE = 'future-notes';
      const pluginCompat = SUPPORTED_SKILL_COMPAT_VERSION + 1;
      r.registry.addPluginStyle({
        slug: FUTURE_STYLE,
        title: 'Future Notes',
        description: 'A plugin style from a newer package format.',
        compatVersion: pluginCompat,
        language: 'en',
        content: '# Future Notes\n',
      });
      expect(loadSkillFile(r.registry, FUTURE_STYLE).source).toBe('plugin');

      const res = await request(r.app).post('/api/spec-skills/style-forks').send({ slug: FUTURE_STYLE });
      expect(res.status).toBe(201);

      // The copy carries no compatVersion at all (absent = compatible, never skipped).
      const data = await r.frontmatterOf(FUTURE_STYLE);
      expect(data).not.toHaveProperty('compatVersion');
      // load_skill_file now serves the copy, from `project-rooted`, not an invalid package.
      const served = loadSkillFile(r.registry, FUTURE_STYLE);
      expect(served.source).toBe('project-rooted');
      expect(served.invalid).toBeUndefined();

    } finally {
      await r.close();
    }
  });

  it('[ac:m52-style-fork-omits-compat-version] after a fork the copy\'s SKILL.md frontmatter carries no compatVersion', async () => {
    const r = await forkRig();
    try {
      // A plugin style WITH compatVersion (the rig declares 1) and one without.
      expect(r.registry.winnerOf(INACTIVE_PLUGIN_STYLE)!.compatVersion).toBe(1);
      expect((await request(r.app).post('/api/spec-skills/style-forks').send({ slug: INACTIVE_PLUGIN_STYLE })).status).toBe(201);
      expect(await r.frontmatterOf(INACTIVE_PLUGIN_STYLE)).not.toHaveProperty('compatVersion');
      expect((await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE })).status).toBe(201);
      expect(await r.frontmatterOf(PLUGIN_STYLE)).not.toHaveProperty('compatVersion');
    } finally {
      await r.close();
    }
  });

  it('[ac:m52-style-fork-records-forked-from] after a fork the copy\'s SKILL.md frontmatter carries forkedFrom = plugin:<slug>', async () => {
    const r = await forkRig();
    try {
      expect((await request(r.app).post('/api/spec-skills/style-forks').send({ slug: PLUGIN_STYLE })).status).toBe(201);
      const data = await r.frontmatterOf(PLUGIN_STYLE);
      expect(data.forkedFrom).toBe(`plugin:${PLUGIN_STYLE}`);

      expect((await request(r.app).post('/api/spec-skills/style-forks').send({ slug: INACTIVE_PLUGIN_STYLE })).status).toBe(201);
      // No version suffix, even for a style that declares a compatVersion.
      expect((await r.frontmatterOf(INACTIVE_PLUGIN_STYLE)).forkedFrom).toBe(`plugin:${INACTIVE_PLUGIN_STYLE}`);
    } finally {
      await r.close();
    }
  });
});

/**
 * 2.1.116 — M52 `qtq9iusb`: an attachment needs no confirmation on the machine.
 * The confirmation write (`PUT /api/spec-skills/uses-confirmation`) is gone with
 * its DTOs, and an attachment from `skill.uses` shows in the list as committed.
 */
describe('no attachment confirmation (M52 qtq9iusb, 2.1.116)', () => {
  function rig() {
    const shop = project('Shop', {});
    const state: { access: Record<string, { allow: string[] }> } = {
      access: { billing: { allow: ['skills:read'] }, legal: { allow: ['skills:read'] } },
    };
    const billing = project('Billing', { name: 'billing-rules', description: 'How billing works.' }, 'skill');
    const projects = () => [
      { id: 'shop', cwd: shop },
      { id: 'billing', cwd: billing, projectType: 'skill' },
    ];
    const app = express().use(
      '/api/spec-skills',
      specSkillsRouter({
        listExposedProjects: () =>
          listExposedProjectRows({ consumerId: 'shop', access: state.access, projects: projects(), warn: () => {} }),
      }),
    );
    return { app, shop, state };
  }

  it('[section:qtq9iusb] the router has no confirmation write — PUT, GET and POST on /uses-confirmation are 404, and the config stays untouched', async () => {
    const r = rig();
    const before = fs.readFileSync(path.join(r.shop, '.claude4spec', 'config.json'), 'utf8');
    expect((await request(r.app).put('/api/spec-skills/uses-confirmation').send({ names: ['billing-rules'] })).status).toBe(404);
    expect((await request(r.app).get('/api/spec-skills/uses-confirmation')).status).toBe(404);
    expect((await request(r.app).post('/api/spec-skills/uses-confirmation').send({ names: [] })).status).toBe(404);
    expect(fs.readFileSync(path.join(r.shop, '.claude4spec', 'config.json'), 'utf8')).toBe(before);
  });

  it('[section:qtq9iusb] a connection added to access by a commit shows as committed — resolved when exposed, unavailable when not; removing it removes its row only if nobody exposes it', async () => {
    const r = rig();
    const rows = async () => (await request(r.app).get('/api/spec-skills/exposed-projects')).body.data;
    expect(await rows()).toEqual([
      { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
      { name: 'legal', projectId: 'legal', uses: true, status: 'unavailable' },
    ]);
    r.state.access = {};
    expect(await rows()).toEqual([
      { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: false, status: 'ok' },
    ]);
  });
});

/**
 * 2.1.57 — M52 `f1nbs7qy`: the copy from a style snapshot is never merged with
 * its upstream. `forkedFrom` records only the source and the slug (2.1.127), so
 * no content divergence is derivable from stored data, and no snapshot base is
 * stored, so a three-way merge is out of scope.
 */
describe('a forked style is not merged with upstream (M52 f1nbs7qy, 2.1.57)', () => {
  it('[section:f1nbs7qy] the copy keeps only SKILL.md (with forkedFrom) and the package files — no stored base; forking again never merges or overwrites it', async () => {
    const { FileWatchRuntime } = await import('../fs/watcher.js');
    const { RootRegistry } = await import('../roots/registry.js');
    const { registerCoreReactions } = await import('../workspace/core-reactions.js');
    const { mountRegistryRoots } = await import('../workspace/root-registry-runtime.js');
    const { SkillRegistry } = await import('../services/skill-registry.js');
    const { registerProjectRootedSkills } = await import('../services/project-rooted-skills.js');
    const { forkWritingStyle } = await import('../services/style-fork.js');
    registerCoreReactions();

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-style-no-merge-'));
    tmpDirs.push(cwd);
    writeConfig(cwd, { name: 'Shop' });
    const userRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true }];
    const runtime = new FileWatchRuntime({ fsEvents: false });
    try {
      const roots = new RootRegistry(userRoots);
      const mounted = await mountRegistryRoots({ cwd, registry: roots, userRoots, w: runtime.scoped('context:style-no-merge#1') });
      const skills = mounted.rootRuntimes.find((rt) => rt.root.id === 'skills')!;
      const registry = SkillRegistry.load({ rescanTtlMs: 0 });
      registerProjectRootedSkills(registry, roots, cwd);
      registry.addPluginStyle({
        slug: 'plain-notes',
        title: 'Plain Notes',
        description: 'Upstream style.',
        language: 'en',
        content: '# Plain Notes\n\nWrite plainly.\n',
        files: { 'templates/note.md': '# Note\n' },
      });
      const app = express().use(
        '/api/spec-skills',
        specSkillsRouter({
          listExposedProjects: () => [],
          forkWritingStyle: (input) => forkWritingStyle({ registry, skillsRoot: () => ({ pages: skills.pages }) }, input),
        }),
      );
      const pkgDir = path.join(cwd, '.claude4spec', 'skills', 'plain-notes');

      expect((await request(app).post('/api/spec-skills/style-forks').send({ slug: 'plain-notes' })).status).toBe(201);
      // The whole copy: SKILL.md and the style's own files — no base snapshot stored next to it.
      const files = (dir: string, rel = ''): string[] =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? files(path.join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`],
        );
      expect(files(pkgDir).sort()).toEqual(['SKILL.md', 'templates/note.md']);
      const matter = (await import('gray-matter')).default;
      const fm = matter(fs.readFileSync(path.join(pkgDir, 'SKILL.md'), 'utf8'), {}).data as Record<string, unknown>;
      // The only record of the origin, nothing to merge from. The upstream carries no
      // compatVersion (2.1.127), so neither the copy nor the suffix has one.
      expect(fm.forkedFrom).toBe('plugin:plain-notes');
      expect(Object.keys(fm).sort()).toEqual(['description', 'forkedFrom', 'language', 'scope', 'title']);

      // The local copy is edited; a second fork does not merge the upstream into it, nor overwrite it.
      const edited = fs.readFileSync(path.join(pkgDir, 'SKILL.md'), 'utf8').replace('Write plainly.', 'Write plainly, our way.');
      fs.writeFileSync(path.join(pkgDir, 'SKILL.md'), edited);
      const again = await request(app).post('/api/spec-skills/style-forks').send({ slug: 'plain-notes' });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('SKILL_ALREADY_EXISTS');
      expect(fs.readFileSync(path.join(pkgDir, 'SKILL.md'), 'utf8')).toBe(edited);
      expect(files(pkgDir).sort()).toEqual(['SKILL.md', 'templates/note.md']);
      // No merge endpoint exists.
      expect((await request(app).post('/api/spec-skills/style-merges').send({ slug: 'plain-notes' })).status).toBe(404);
    } finally {
      await runtime.close();
    }
  });
});
