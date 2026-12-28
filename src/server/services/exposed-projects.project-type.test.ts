/**
 * 2.1.77 — the project type decides the exposure of a skill (M52 `ybbal0vf`,
 * `0ay8qh6u`, `8zu57gsf`, `wqvq1esb`, `1osy2o5r`; M37 `prwobscq`, `r8sajsmk`;
 * M15 `2oha8chk`, `m15edg001`).
 *
 * A provider is a project whose type has `skill-exposure`, read from the type
 * copy in the workspace record — no toggle. The scope of its entry follows from
 * the type: `writing-style` → a selectable writing style, `skill` → a
 * `contextual` listing entry. A type the current version does not know does not
 * activate: no entry, the name known and unresolved. Without `skill-exposure`
 * the exposure keys are inactive: `GET /api/config` does not return them.
 *
 * The rig is the project context's own wiring of the `project-exposed` source
 * (`workspaceExposedSkillAccess` over a registry record and the projects'
 * `config.json` on disk, read through the sanctioned peer read).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { configPath, normalizeSkillConfig, readConfig, writeConfig } from '../config.js';
import { configRouter } from '../routes/config.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { buildSystemPrompt } from './chat-context.js';
import { exposedScopeOf, listExposedProjectRows, listExposedProjects, type WorkspaceProjectRef } from './exposed-projects.js';
import { ProjectExposedSkillSource, workspaceExposedSkillAccess } from './project-exposed-skills.js';
import { SkillRegistry, SkillResolver } from './skill-registry.js';
import { loadSkillFileLive } from './skill-operations.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function dir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-exposure-by-type-'));
  tmpDirs.push(d);
  return d;
}

/** The capability sets of the host's types (M58 / M59 / M60). */
// 2.2.8 (brief §3.1): the `patch` row requires the subject `patches`.
const SPEC_CAPS = projectCapabilitySet(['pages', 'briefs', 'entities', 'patches', 'multi-root']);
const PROVIDER_CAPS = projectCapabilitySet(['pages', 'skill-exposure']);

/**
 * A workspace on disk: the consumer `app` (a Specification) attaches
 * `house-style` (a Writing Style project),
 * `team-skill` (a Skill project), `odd-skill` (a project of a type this version
 * does not know) and `spec-skill` (a Specification with exposure keys copied
 * into its file).
 */
function workspace() {
  const cwds = { app: dir(), style: dir(), team: dir(), odd: dir(), spec: dir() };
  // 2.2.8 (file v6): the attachments are `access` connections with `skills:read`.
  const skillsRead = { allow: ['skills:read'] };
  writeConfig(cwds.app, { name: 'App', access: { style: skillsRead, team: skillsRead, odd: skillsRead, spec: skillsRead } });
  writeConfig(cwds.style, { name: 'Style', projectType: 'writing-style', skill: { name: 'house-style', description: 'The house writing style.' } });
  writeConfig(cwds.team, { name: 'Team', projectType: 'skill', skill: { name: 'team-skill', description: 'How the team works.' } });
  writeConfig(cwds.odd, { name: 'Odd', projectType: 'future-type', skill: { name: 'odd-skill', description: 'From a newer version.' } });
  writeConfig(cwds.spec, { name: 'Spec', skill: { name: 'spec-skill', description: 'Copied by hand.' } });
  const projects: WorkspaceProjectRef[] = [
    { id: 'app', cwd: cwds.app },
    { id: 'style', cwd: cwds.style, projectType: 'writing-style' },
    { id: 'team', cwd: cwds.team, projectType: 'skill' },
    { id: 'odd', cwd: cwds.odd, projectType: 'future-type' },
    { id: 'spec', cwd: cwds.spec },
  ];
  const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
  registry.registerSource(
    new ProjectExposedSkillSource(
      'app',
      workspaceExposedSkillAccess({
        consumerId: 'app',
        readOwnAccess: () => readConfig(cwds.app).access,
        readWorkspaceProjects: () => projects,
        readProvider: async (id) => ({ entry: 'index.md', content: `# ${id}\n`, files: {} }),
      }),
    ),
  );
  const app = express().use(express.json()).use(configRouter({ cwd: cwds.app, skillRegistry: registry, capabilities: SPEC_CAPS }));
  // 2.2.8: the rows of the #skills list over the relation, keyed by the providers' ids.
  const rows = () => listExposedProjectRows({ consumerId: 'app', access: readConfig(cwds.app).access, projects, warn: () => {} });
  return { cwds, projects, registry, app, rows, resolver: new SkillResolver(registry, cwds.app) };
}

const host = { listEntities: () => [] } as unknown as ProjectPluginHost;

describe('the provider\'s type decides its entry (M37 r8sajsmk, M52 8zu57gsf, 2.1.77)', () => {
  it('[criterion:8.4-05] [ac:ac-styl-podpietego-projektu-typu-writing] the style of a Writing Style project with skills:read is a position of listSelectable() and of the GET /api/writing-styles answer with source "project-exposed"; without skills:read it is neither', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { registry, app, cwds } = workspace();
    const selectable = registry.listSelectable().find((m) => m.slug === 'house-style');
    expect(selectable).toMatchObject({ slug: 'house-style', scope: 'writing-style', source: 'project-exposed', project: 'style' });
    const res = await request(app).get('/writing-styles');
    expect(res.status).toBe(200);
    expect(res.body.available).toContainEqual(expect.objectContaining({ slug: 'house-style', source: 'project-exposed' }));

    // The entry loses skills:read (the other connections stay): the style is no selectable position any more.
    const skillsRead = { allow: ['skills:read'] };
    writeConfig(cwds.app, { access: { style: null, team: skillsRead, odd: skillsRead, spec: skillsRead } } as never);
    expect(registry.listSelectable().map((m) => m.slug)).not.toContain('house-style');
    expect(registry.unresolvedReason('house-style')).toMatchObject({ reason: 'project-not-connected', target: 'style' });
    const after = await request(app).get('/writing-styles');
    expect((after.body.available as Array<{ slug: string }>).map((s) => s.slug)).not.toContain('house-style');
  });

  it('[ac:ac-wpis-podpietego-projektu-typu-skill-n] the entry of an attached Skill project is not a position of listSelectable() — it is a contextual entry of list()', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { registry } = workspace();
    expect(registry.list().filter((m) => m.slug === 'team-skill')).toEqual([
      expect.objectContaining({ slug: 'team-skill', scope: 'contextual', source: 'project-exposed', project: 'team' }),
    ]);
    expect(registry.listSelectable().map((m) => m.slug)).not.toContain('team-skill');
    expect(registry.isSelectable('team-skill')).toBe(false);
  });

  it('[ac:ac-element-writing-style-na-karcie-proje] the `Writing style` element of the #project card shows no option for the style of an attached Skill project: its options are GET /api/writing-styles `available[]`, which does not carry it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { app } = workspace();
    const res = await request(app).get('/writing-styles');
    // The element maps `available[]` one to one onto its options (pinned in
    // client writingStyleSourceBadge.test.ts `[section:m6ukdbsc]`).
    const slugs = (res.body.available as Array<{ slug: string }>).map((s) => s.slug);
    expect(slugs).not.toContain('team-skill');
    // The Writing Style project's style is offered — the filter is the provider's type.
    expect(slugs).toContain('house-style');
  });

  it('[ac:ac-podpiety-projekt-o-typie-nieznanym-bi] an attached project of a type the current version does not know brings no entry into the registry\'s list(); its name is known, unresolved — provider unreachable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { registry } = workspace();
    expect(registry.list().map((m) => m.slug)).not.toContain('odd-skill');
    expect(registry.has('odd-skill')).toBe(false);
    expect(registry.unresolvedReason('odd-skill')?.reason).toBe('provider-unreachable');
    // The branch itself: an unknown type is no provider, nor is a type without `skill-exposure`.
    expect(exposedScopeOf('future-type')).toBeNull();
    expect(exposedScopeOf('spec')).toBeNull();
    expect(exposedScopeOf(undefined)).toBeNull();
    expect(exposedScopeOf('skill')).toBe('contextual');
    expect(exposedScopeOf('writing-style')).toBe('writing-style');
  });

  it('[criterion:8.4-02] [ac:ac-podpiety-projekt-typu-skill-jest-pozy] an attached Skill project is a position of the consumer\'s <available_skills> in a `chat` turn', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { resolver } = workspace();
    const { listing } = resolver.resolveForContext('chat', { writingStyle: null });
    expect(listing).toContainEqual({ slug: 'team-skill', description: 'How the team works.', origin: 'project-exposed', project: 'team' });
    const text = buildSystemPrompt({
      host,
      projectName: 'App',
      cwd: '/tmp/app',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'chat',
      availableSkills: listing,
    });
    const block = /<available_skills>[\s\S]*?<\/available_skills>/.exec(text)?.[0] ?? '';
    expect(block).toContain('<skill slug="team-skill" description="How the team works." origin="project-exposed" project="team"/>');
    // The Writing Style project is no listing entry: its style is a selectable style.
    expect(block).not.toContain('slug="house-style"');
  });

  it('[criterion:8.4-03] a Specification with exposure keys in its file is no provider: its skills:read entry gives no item, no entry, only an unavailable row; a provider without skill.description is none either', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { registry, projects, cwds, resolver, rows } = workspace();
    expect(registry.has('spec-skill')).toBe(false);
    expect(resolver.resolveForContext('chat', { writingStyle: null }).listing.map((l) => l.slug)).not.toContain('spec-skill');
    expect(listExposedProjects(projects).map((p) => p.name).sort()).toEqual(['house-style', 'team-skill']);
    // M52 `rkbsi6ky` #17: a Skill project without a description is no listing entry and no row.
    writeConfig(cwds.team, { skill: { description: null } });
    expect(registry.has('team-skill')).toBe(false);
    const list = rows();
    // The described Skill project is no `ok` row any more: only the entry's `unavailable` row is left, named by the target id.
    expect(list.find((r) => r.projectId === 'team')).toEqual({ name: 'team', projectId: 'team', uses: true, status: 'unavailable' });
    // The other provider (the Writing Style project, which has its description) keeps its row.
    expect(list.map((r) => [r.name, r.status])).toEqual([
      ['house-style', 'ok'],
      ['odd', 'unavailable'],
      ['spec', 'unavailable'],
      ['team', 'unavailable'],
    ]);
  });
});

/** The `<available_skills>` block of a turn of `contextType` over `listing`. */
function availableSkillsOf(listing: ReturnType<SkillResolver['resolveForContext']>['listing'], contextType: 'chat' | 'pages_reader' = 'chat'): string {
  const text = buildSystemPrompt({
    host,
    projectName: 'App',
    cwd: '/tmp/app',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType,
    availableSkills: listing,
  });
  return /<available_skills>[\s\S]*?<\/available_skills>/.exec(text)?.[0] ?? '';
}

describe('the attachment map decides the item, not the access (M37 m37attach / llz6o66a, M52 6evgp041, M77 9tul0ejb, 2.2.8)', () => {
  it('[criterion:8.4-04] a provider whose attachment map does not cover the turn\'s value is not an item there, yet load_skill_file still opens it in that value', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { cwds, registry, resolver } = workspace();
    const skillsRead = { allow: ['skills:read'] };
    writeConfig(cwds.app, {
      access: { style: skillsRead, team: { allow: { 'skills:read': ['pages_reader'] } }, odd: skillsRead, spec: skillsRead },
    } as never);

    // Outside the map (`chat`): no item, no exposed-project line.
    const chat = resolver.resolveForContext('chat', { writingStyle: null }).listing;
    expect(chat.map((l) => l.slug)).not.toContain('team-skill');
    expect(availableSkillsOf(chat)).not.toContain('slug="team-skill"');
    expect(availableSkillsOf(chat)).not.toContain('origin="project-exposed"');
    // The map is no access gate: the skill opens in the chat turn all the same.
    const open = await loadSkillFileLive(registry, 'team-skill');
    expect(open.source).toBe('project-exposed');
    expect(open.content).toBe('# team\n');

    // Inside the map (`pages_reader`): an item carrying the provider id.
    const reader = resolver.resolveForContext('pages_reader', { writingStyle: null }).listing;
    expect(reader).toContainEqual({ slug: 'team-skill', description: 'How the team works.', origin: 'project-exposed', project: 'team' });
    expect(availableSkillsOf(reader, 'pages_reader')).toContain('origin="project-exposed" project="team"');

    // An empty map keeps the access without any attachment.
    writeConfig(cwds.app, { access: { team: { allow: { 'skills:read': [] } } } } as never);
    for (const ct of ['chat', 'patch', 'pages_reader'] as const) {
      expect(resolver.resolveForContext(ct, { writingStyle: null }).listing.map((l) => l.slug), ct).not.toContain('team-skill');
    }
    expect((await loadSkillFileLive(registry, 'team-skill')).content).toBe('# team\n');
  });
});

describe('a project is never an item of its own turns (M37 m37attach, M52 z22iidmi, M15 m15edg001, 2.2.8)', () => {
  it('[criterion:8.4-08] an exposed project is not an item of <available_skills> in its own turns, not even under a "*" entry with skills:read; a Writing Style project does not list its own style', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { cwds, projects } = workspace();
    const everything = { '*': { allow: ['skills:read'] } };
    writeConfig(cwds.team, { access: everything } as never);
    writeConfig(cwds.style, { access: everything } as never);
    const own = (id: string, cwd: string) => {
      const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
      registry.registerSource(
        new ProjectExposedSkillSource(
          id,
          workspaceExposedSkillAccess({
            consumerId: id,
            readOwnAccess: () => readConfig(cwd).access,
            readWorkspaceProjects: () => projects,
            readProvider: async (p) => ({ entry: 'index.md', content: `# ${p}\n`, files: {} }),
          }),
        ),
      );
      return { registry, resolver: new SkillResolver(registry, cwd) };
    };

    // The Skill project `team`: the other providers reach it, its own skill does not.
    const team = own('team', cwds.team);
    for (const ct of ['chat', 'pages_reader'] as const) {
      const listing = team.resolver.resolveForContext(ct, { writingStyle: null }).listing;
      expect(listing.map((l) => l.slug), ct).not.toContain('team-skill');
      expect(availableSkillsOf(listing, ct)).not.toContain('project="team"');
    }
    expect(team.registry.has('team-skill')).toBe(false);
    expect(team.registry.listSelectable().map((m) => m.slug)).toContain('house-style');

    // The Writing Style project `style`: its own style is no selectable position, while the Skill project is an item.
    const style = own('style', cwds.style);
    expect(style.registry.listSelectable().map((m) => m.slug)).not.toContain('house-style');
    const listing = style.resolver.resolveForContext('chat', { writingStyle: null }).listing;
    expect(listing).toContainEqual({ slug: 'team-skill', description: 'How the team works.', origin: 'project-exposed', project: 'team' });
    expect(listing.map((l) => l.project)).not.toContain('style');
  });
});

describe('a Writing Style project cannot select the style it exposes itself (M15 m15edg001, 2.1.77)', () => {
  it('[ac:ac-w-projekcie-typu-writing-style-patch] in a Writing Style project PATCH /api/config { writingStyle } with the slug of the style the same project exposes answers 400 as for an unknown slug', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const styleCwd = dir();
    const appCwd = dir();
    // The Writing Style project exposes `house-style`. 2.2.8 (file v6): a
    // connection to itself is no `access` entry (own id refused), so only `app` connects.
    writeConfig(styleCwd, {
      name: 'Style',
      projectType: 'writing-style',
      skill: { name: 'house-style', description: 'The house writing style.' },
    });
    writeConfig(appCwd, { name: 'App', access: { style: { allow: ['skills:read'] } } });
    const projects: WorkspaceProjectRef[] = [
      { id: 'style', cwd: styleCwd, projectType: 'writing-style' },
      { id: 'app', cwd: appCwd },
    ];
    const rig = (id: string, cwd: string, capabilities: ReadonlySet<string>) => {
      const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
      registry.registerSource(
        new ProjectExposedSkillSource(
          id,
          workspaceExposedSkillAccess({
            consumerId: id,
            readOwnAccess: () => readConfig(cwd).access,
            readWorkspaceProjects: () => projects,
            readProvider: async () => ({ entry: 'index.md', content: '# House style\n', files: {} }),
          }),
        ),
      );
      return express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry, capabilities }));
    };
    const style = rig('style', styleCwd, PROVIDER_CAPS);
    const before = fs.readFileSync(configPath(styleCwd), 'utf8');

    const own = await request(style).patch('/config').send({ writingStyle: 'house-style' });
    const unknown = await request(style).patch('/config').send({ writingStyle: 'no-such-style' });
    expect(own.status).toBe(400);
    expect(unknown.status).toBe(400);
    // The same refusal as an unknown slug: the same code, the same field, the same wording.
    expect(own.body.error.code).toBe(unknown.body.error.code);
    expect(own.body.error.details).toEqual(unknown.body.error.details);
    expect(own.body.error.message.replace('house-style', '<slug>')).toBe(unknown.body.error.message.replace('no-such-style', '<slug>'));
    expect(fs.readFileSync(configPath(styleCwd), 'utf8')).toBe(before);
    expect((await request(style).get('/writing-styles')).body.available.map((s: { slug: string }) => s.slug)).not.toContain('house-style');

    // Another project attaching it selects it (200): the refusal is the self-attachment, not the style.
    const app = rig('app', appCwd, SPEC_CAPS);
    expect((await request(app).patch('/config').send({ writingStyle: 'house-style' })).status).toBe(200);
  });
});

describe('without skill-exposure the exposure keys are gone (M52 0ay8qh6u, wqvq1esb, rkbsi6ky #18, 2.1.77)', () => {
  it('[ac:ac-get-api-config-projektu-typu-specyfik] GET /api/config of a Specification project does not return the key `skill.name`, even when the config file carries it', async () => {
    const cwd = dir();
    writeConfig(cwd, { name: 'Spec', skill: { name: 'copied-skill', description: 'Copied by hand.' } });
    const raw = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as { skill: Record<string, unknown> };
    expect(raw.skill.name).toBe('copied-skill');
    const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
    const spec = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry, capabilities: SPEC_CAPS }));
    const res = await request(spec).get('/config');
    expect(res.status).toBe(200);
    expect(res.body.skill).not.toHaveProperty('name');
    expect(res.body.skill).not.toHaveProperty('description');
    // 2.2.8 (file v6): `skill.uses` is no key any more — the attachments are `access` entries.
    expect(res.body.skill ?? {}).not.toHaveProperty('uses');
    // The file keeps the key untouched.
    expect(JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')).skill.name).toBe('copied-skill');
    // A project whose type has `skill-exposure` returns it.
    const skill = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry, capabilities: PROVIDER_CAPS }));
    expect((await request(skill).get('/config')).body.skill.name).toBe('copied-skill');
  });

  it('the three exposure keys require skill-exposure; the exposure toggle, the scope key, skill.uses and skill.contextTypes are no keys of the registry any more', () => {
    for (const key of ['skill.name', 'skill.description', 'skill.entry']) {
      expect(STATIC_FIELD_REGISTRY.get(key)?.requires, key).toEqual(['skill-exposure']);
    }
    // 2.2.8 (M52 `wqvq1esb`, M77 `m5rt1n64`, file v6).
    expect(STATIC_FIELD_REGISTRY.get('skill.uses')).toBeUndefined();
    expect(STATIC_FIELD_REGISTRY.get('skill.contextTypes')).toBeUndefined();
    expect(STATIC_FIELD_REGISTRY.get('skill.exposed')).toBeUndefined();
    expect(STATIC_FIELD_REGISTRY.get('skill.scope')).toBeUndefined();
    expect(STATIC_FIELD_REGISTRY.crossFieldRules().map((r) => r.id)).not.toContain('skill-exposure-required-fields');
    expect(STATIC_FIELD_REGISTRY.inactiveKeys(SPEC_CAPS).filter((k) => k.startsWith('skill.')).sort()).toEqual([
      'skill.description',
      'skill.entry',
      'skill.name',
    ]);
    // A legacy file key is ignored, never copied into the normalized config.
    const cwd = dir();
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    fs.writeFileSync(configPath(cwd), JSON.stringify({ $schemaVersion: 4, name: 'Old', skill: { exposed: true, scope: 'writing-style', name: 'old' } }));
    const normalized = normalizeSkillConfig(readConfig(cwd));
    expect(normalized).not.toHaveProperty('exposed');
    expect(normalized).not.toHaveProperty('scope');
  });
});

describe('a row carries its provider\'s type (M52, 2.1.86)', () => {
  it('[ac:ac-get-api-spec-skills-exposed-projects] an ok row carries the type slug from the record copy; an entry toward a provider of an unknown type is an unavailable row with none, named by its id', () => {
    const { rows: rowsOf } = workspace();
    const rows = rowsOf();
    expect(rows.map((r) => [r.name, r.status, r.projectType])).toEqual([
      ['house-style', 'ok', 'writing-style'],
      ['odd', 'unavailable', undefined],
      ['spec', 'unavailable', undefined],
      ['team-skill', 'ok', 'skill'],
    ]);
    for (const row of rows.filter((r) => r.status !== 'ok')) expect(row).not.toHaveProperty('projectType');
  });
});

describe('the project registry\'s context types; skill.contextTypes is gone (M52 wqvq1esb, 1osy2o5r; 2.2.8 file v6)', () => {
  it('GET /config hands the registry values; a PATCH of skill.contextTypes writes nothing — the key is no field any more', async () => {
    const cwd = dir();
    writeConfig(cwd, { name: 'Team skill', skill: { name: 'team-skill', description: 'Team procedures.' } });
    const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
    // A Skill project (`skill-exposure`, no `briefs`, no `entities`): its registry is chat + pages_reader.
    const app = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry, capabilities: PROVIDER_CAPS }));

    const got = await request(app).get('/config');
    expect(got.status).toBe(200);
    expect(got.body.contextTypes).toEqual(['chat', 'pages_reader']);
    expect(got.body.skill.contextTypes).toBeUndefined();

    // 2.2.8: an undeclared key is dropped by the PATCH, so the file never gets it.
    await request(app).patch('/config').send({ skill: { contextTypes: ['pages_reader'] } });
    const raw = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as { skill?: Record<string, unknown> };
    expect(raw.skill ?? {}).not.toHaveProperty('contextTypes');

    // A Specification project has patch on top of chat and pages_reader — no brief since 2.1.121 (the row requires `code-root`).
    const specCwd = dir();
    writeConfig(specCwd, { name: 'Spec' });
    const spec = express().use(express.json()).use(configRouter({ cwd: specCwd, skillRegistry: registry, capabilities: SPEC_CAPS }));
    expect((await request(spec).get('/config')).body.contextTypes).toEqual(['chat', 'patch', 'pages_reader']);
  });
});

describe('GET /config hands the chat shell its registry rows (M53 64xb1u7b, 2.1.88)', () => {
  it('[section:64xb1u7b] `contextTypeRows` is the project registry in the two columns the shell branches on: `Wątek` (thread column + artifact kind, or null) and `Powłoka`', async () => {
    const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
    const specCwd = dir();
    writeConfig(specCwd, { name: 'Spec' });
    const spec = express().use(express.json()).use(configRouter({ cwd: specCwd, skillRegistry: registry, capabilities: SPEC_CAPS }));
    expect((await request(spec).get('/config')).body.contextTypeRows).toEqual([
      { value: 'chat', thread: { column: 'plan_path', artifactKind: 'plan', anchoring: 'optional' }, shell: 'overlay' },
      // 2.1.121: no `brief` row in a project without `code-root`.
      { value: 'patch', thread: { column: 'patch_path', artifactKind: 'patch', anchoring: 'required' }, shell: 'overlay' },
      { value: 'pages_reader', thread: null, shell: 'overlay' },
    ]);
    // A project without `briefs` has no brief/patch rows — the shell knows no such value there.
    const cwd = dir();
    writeConfig(cwd, { name: 'Team skill', skill: { name: 'team-skill', description: 'Team procedures.' } });
    const skill = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry, capabilities: PROVIDER_CAPS }));
    expect((await request(skill).get('/config')).body.contextTypeRows.map((r: { value: string }) => r.value)).toEqual(['chat', 'pages_reader']);
  });
});
