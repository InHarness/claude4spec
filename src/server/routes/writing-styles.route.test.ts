import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { configPath, readConfig } from '../config.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import { RootRegistry } from '../roots/registry.js';
import type { Root } from '../../shared/types.js';
import { registerCoreReactions } from '../workspace/core-reactions.js';
import { mountRegistryRoots } from '../workspace/root-registry-runtime.js';
import { SkillRegistry } from '../services/skill-registry.js';
import { registerProjectRootedSkills } from '../services/project-rooted-skills.js';
import { ProjectExposedSkillSource } from '../services/project-exposed-skills.js';
import { checkWritingStyleAtStart } from '../services/writing-style-start.js';
import { updateSkillFile } from '../services/skill-write.js';
import { slugify } from '../../shared/slug.js';
import {
  SKILL_SOURCES,
  WRITING_STYLE_SOURCE_BADGE,
  writingStyleOptionLabel,
  writingStyleSourceBadge,
  type WritingStyleSummary,
} from '../../shared/writing-styles.js';
import { configRouter } from './config.js';
import { PluginRegistryImpl } from '../core/plugin-host/registry.js';
import { SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { HOST_API_VERSION, type PluginManifest } from '../../shared/plugin-host/manifest.js';
import { fanPluginSkills } from '../workspace/project-skills.js';
import { DISABLED_PLUGINS_KEY } from '../core/plugin-host/disabled-plugins.js';

/**
 * 2.1.9 — M15 Writing Styles over every source of the skill registry (M37
 * `zscui1qz`): `GET /api/writing-styles`, the `writingStyle` write of
 * `PATCH /api/config` and the start-up check.
 *
 * The rig is a project registry built the way `project-context.ts` builds it:
 * the project `.claude/skills` root (`user`, scanned on demand), the project's
 * `skills` root (`project-rooted`, M52 — its facade mounted by
 * `mountRegistryRoots`), an attached exposed project (`project-exposed`, M52)
 * and the builtin envelopes pushed into the `plugin` source by the real loader.
 */

registerCoreReactions();

const USER_ROOTS: Root[] = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];
const STYLE_MD = (title: string, extra = ''): string =>
  ['---', `title: ${title}`, `description: ${title} — a test style.`, 'language: en', 'scope: writing-style', extra, '---', '', `# ${title}`, ''].join('\n');

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function rig(opts: { writingStyle?: string | null } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-writing-styles-all-'));
  cleanups.push(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
  fs.writeFileSync(configPath(cwd), JSON.stringify({ $schemaVersion: 4, writingStyle: opts.writingStyle ?? null }));

  const runtime = new FileWatchRuntime({ fsEvents: false });
  cleanups.push(() => runtime.close());
  const roots = new RootRegistry(USER_ROOTS);
  const mounted = await mountRegistryRoots({ cwd, registry: roots, userRoots: USER_ROOTS, w: runtime.scoped('context:writing-styles#1') });
  const skills = mounted.rootRuntimes.find((rt) => rt.root.id === 'skills');
  expect(skills, 'the skills root has a facade').toBeDefined();

  // `user` — the project's `.claude/skills` (no global root: the test must not read $HOME).
  const userDir = path.join(cwd, '.claude', 'skills');
  const registry = SkillRegistry.load([{ dir: userDir, source: 'user', registration: 'user-project' }], { rescanTtlMs: 0 });
  // `project-rooted` — the project's `skills` root.
  registerProjectRootedSkills(registry, roots, cwd);
  // `project-exposed` — a connected Writing Style project (`skills:read` toward `house`),
  // and an exposed Writing Style project the consumer is not connected to.
  const house = {
    projectId: 'house',
    name: 'house-rules',
    description: 'The house rules.',
    entry: 'index.md',
    projectType: 'writing-style',
    scope: 'writing-style' as const,
    contextTypes: undefined,
  };
  const foreign = { ...house, projectId: 'foreign', name: 'foreign-voice', description: 'Not connected.' };
  registry.registerSource(
    new ProjectExposedSkillSource('consumer', {
      connections: () => ({ connected: [house], unavailable: [], notConnected: [foreign] }),
      readProvider: async () => ({ content: '# House rules', files: {}, entry: 'index.md' }),
    }),
  );
  // `plugin` — the real builtin envelopes.
  const { PluginRegistryImpl } = await import('../core/plugin-host/registry.js');
  const { loadBuiltinEnvelopes } = await import('../core/plugin-host/loader.js');
  const plugins = new PluginRegistryImpl();
  await loadBuiltinEnvelopes(plugins);
  for (const skill of plugins.listSkills()) registry.addPluginSkill(skill);

  const app = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry }));
  const writeUserStyle = (slug: string, title: string) => {
    fs.mkdirSync(path.join(userDir, slug), { recursive: true });
    fs.writeFileSync(path.join(userDir, slug, 'SKILL.md'), STYLE_MD(title));
  };
  const writeRootedStyle = (slug: string, title: string) => {
    const dir = path.join(cwd, '.claude4spec', 'skills', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), STYLE_MD(title));
  };
  return { cwd, app, registry, skills: skills!, writeUserStyle, writeRootedStyle };
}

const available = async (app: express.Express): Promise<WritingStyleSummary[]> => {
  const res = await request(app).get('/writing-styles');
  expect(res.status).toBe(200);
  return res.body.available as WritingStyleSummary[];
};

describe('GET /api/writing-styles — styles of every registry source (M15, 2.1.9)', () => {
  it('[entity:writing-style-summary] each available[] element carries exactly slug, title, description, language and source — source a SkillSource value, no content, no files', async () => {
    const { app, writeUserStyle, writeRootedStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    writeRootedStyle('project-voice', 'Project Voice');
    const res = await request(app).get('/writing-styles');
    expect(Object.keys(res.body).sort()).toEqual(['active', 'available']);
    const list = res.body.available as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThanOrEqual(4);
    for (const s of list) {
      expect(Object.keys(s).sort(), String(s.slug)).toEqual(['description', 'language', 'slug', 'source', 'title']);
      expect(typeof s.slug).toBe('string');
      expect(typeof s.title).toBe('string');
      expect(typeof s.description).toBe('string');
      expect(typeof s.language).toBe('string');
      expect(SKILL_SOURCES).toContain(s.source);
    }
    expect(list.find((s) => s.slug === 'project-voice')).toEqual({
      slug: 'project-voice',
      title: 'Project Voice',
      description: 'Project Voice — a test style.',
      language: 'en',
      source: 'project-rooted',
    });
  });

  it('[ac:ac-kazdy-element-available-w-get-api] every available[] element carries source from the registry\'s set of sources — all four occur, and `bundled` never does', async () => {
    const { app, writeUserStyle, writeRootedStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    writeRootedStyle('project-voice', 'Project Voice');
    const list = await available(app);
    const sources = new Set(list.map((s) => s.source));
    for (const s of list) expect(SKILL_SOURCES, s.slug).toContain(s.source);
    // 2.1.103: `host` (M37 `zscui1qz`) admits `contextual` only, so it never delivers a style.
    expect([...sources].sort()).toEqual(SKILL_SOURCES.filter((x) => x !== 'host').sort());
    expect(JSON.stringify(list)).not.toContain('bundled');
  });

  it('[ac:ac-style-sa-odkrywane-z-wielu-rootow-in-pa] a scope "writing-style" entry of any registered source — .claude/skills, the project\'s skills root, an attached exposed project, a plugin — is in GET /writing-styles', async () => {
    const { app, registry, writeUserStyle, writeRootedStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    writeRootedStyle('project-voice', 'Project Voice');
    const bySlug = new Map((await available(app)).map((s) => [s.slug, s.source]));
    expect(bySlug.get('team-voice')).toBe('user');
    expect(bySlug.get('project-voice')).toBe('project-rooted');
    expect(bySlug.get('house-rules')).toBe('project-exposed');
    expect(bySlug.get('layered-vertical-slices')).toBe('plugin');
    // Every writing-style winner of the registry, whatever its source, is served — and only those.
    const styles = registry.list().filter((m) => m.scope === 'writing-style').map((m) => m.slug);
    expect([...bySlug.keys()].sort()).toEqual([...new Set(styles)].sort());
  });

  it('[ac:ac-skill-writing-style-author-scope-conte] writing-style-author (scope contextual) is neither in listSelectable() nor in GET /writing-styles, and config.writingStyle set to its slug fails the start like an unknown slug', async () => {
    const { app, registry } = await rig();
    expect(registry.has('writing-style-author')).toBe(true);
    expect(registry.listSelectable().map((s) => s.slug)).not.toContain('writing-style-author');
    expect((await available(app)).map((s) => s.slug)).not.toContain('writing-style-author');
    const verdict = checkWritingStyleAtStart(registry, 'writing-style-author');
    const unknown = checkWritingStyleAtStart(registry, 'no-such-style');
    expect(verdict.ok).toBe(false);
    expect(unknown.ok).toBe(false);
    if (!verdict.ok && !unknown.ok) {
      expect(verdict.reason).toBe('outside-registry');
      expect(verdict.reason).toBe(unknown.reason);
      expect(verdict.message).toContain('is not a selectable writing style');
    }
  });
});

describe('a style of a project without skills:read (M15 iki28xmv, M37 prwobscq, 2.2.8)', () => {
  it('[criterion:8.4-05] only a connected Writing Style project is in listSelectable() and GET /writing-styles (source project-exposed); the style of an unconnected one is neither, and PATCH refuses it', async () => {
    const { app, cwd, registry } = await rig();
    const list = await available(app);
    expect(list.find((s) => s.slug === 'house-rules')?.source).toBe('project-exposed');
    expect(list.map((s) => s.slug)).not.toContain('foreign-voice');
    expect(registry.listSelectable().map((s) => s.slug)).not.toContain('foreign-voice');
    expect(registry.unresolvedReason('foreign-voice')).toMatchObject({ reason: 'project-not-connected', target: 'foreign' });
    const res = await request(app).patch('/config').send({ writingStyle: 'foreign-voice' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('#skills');
    expect(readConfig(cwd).writingStyle).toBeNull();
    // The start refuses it too: it is no selectable style.
    expect(checkWritingStyleAtStart(registry, 'foreign-voice')).toMatchObject({ ok: false, reason: 'project-not-connected' });
  });
});

describe('the start-up check — available list (M15 edge cases, 2.1.9)', () => {
  it('[ac:ac-lista-available-w-komunikacie-hard-fa] the "Available:" list of the start hard-fail names the styles of every source — the project\'s skills, the attached exposed project, .claude/skills and the plugins', async () => {
    const { registry, writeUserStyle, writeRootedStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    writeRootedStyle('project-voice', 'Project Voice');
    const verdict = checkWritingStyleAtStart(registry, 'foo');
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.message).toContain('config.json: writingStyle "foo"');
    const list = /Available: ([^.]*)/.exec(verdict.message)?.[1] ?? '';
    const listed = list.split(',').map((s) => s.trim());
    for (const slug of ['project-voice', 'house-rules', 'team-voice', 'layered-vertical-slices']) {
      expect(listed, slug).toContain(slug);
    }
  });
});

describe('PATCH /api/config { writingStyle } over every source (M15 L17, 2.1.9)', () => {
  it('[ac:ac-patch-api-config-writingstyle-na] a style added to .claude/skills (source user, scanned on demand) after start is accepted by PATCH (200) without a restart', async () => {
    const { app, cwd, writeUserStyle } = await rig();
    // Not there yet: refused.
    expect((await request(app).patch('/config').send({ writingStyle: 'late-style' })).status).toBe(400);
    writeUserStyle('late-style', 'Late Style');
    const res = await request(app).patch('/config').send({ writingStyle: 'late-style' });
    expect(res.status).toBe(200);
    expect(readConfig(cwd).writingStyle).toBe('late-style');
    expect((await available(app)).find((s) => s.slug === 'late-style')?.source).toBe('user');
  });

  it('[ac:ac-patch-api-config-writingstyle-unkn] PATCH { writingStyle: "unknown-slug" } answers 400 with the list of available styles', async () => {
    const { app, cwd, writeRootedStyle } = await rig();
    writeRootedStyle('project-voice', 'Project Voice');
    const res = await request(app).patch('/config').send({ writingStyle: 'unknown-slug' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.message).toContain('writingStyle "unknown-slug"');
    const list = /Available: (.*)$/.exec(res.body.error.message as string)?.[1] ?? '';
    for (const slug of ['project-voice', 'house-rules', 'layered-vertical-slices']) expect(list, slug).toContain(slug);
    expect(readConfig(cwd).writingStyle).toBeNull();
  });

  it('[ac:ac-styl-user-authored-pojawia-sie-w-dropdow] a style of source `user` is offered in the writingStyle dropdown, badged by its source distinctly from every other source, and is selectable — PATCH /api/config persists it', async () => {
    const { app, cwd, writeUserStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    const list = await available(app);
    const mine = list.find((s) => s.slug === 'team-voice')!;
    expect(mine.source).toBe('user');
    // The dropdown option label (the settings element uses this very function).
    expect(writingStyleOptionLabel(mine)).toBe('Team Voice — yours');
    const badges = SKILL_SOURCES.map((s) => WRITING_STYLE_SOURCE_BADGE[s]);
    expect(new Set(badges).size).toBe(SKILL_SOURCES.length);
    for (const other of list.filter((s) => s.source !== 'user')) {
      expect(writingStyleOptionLabel(other)).not.toContain('— yours');
    }
    const res = await request(app).patch('/config').send({ writingStyle: 'team-voice' });
    expect(res.status).toBe(200);
    expect(readConfig(cwd).writingStyle).toBe('team-voice');
    expect((await request(app).get('/writing-styles')).body.active).toBe('team-voice');
  });

  it('[ac:ac-styl-user-authored-utworzony-przez-writi] a style written by writing-style-author into the project\'s skills root (update_skill_file) is selectable from the next query, without a restart', async () => {
    const { app, cwd, skills } = await rig();
    const title = 'Krótki i rzeczowy';
    const slug = slugify(title);
    expect((await available(app)).map((s) => s.slug)).not.toContain(slug);
    // The write the scaffold makes — the operation, through the skills root's facade.
    await updateSkillFile(
      { skillsRoot: () => ({ pages: skills.pages }) },
      { slug, file: 'workflows/brief.md', content: '# Brief\n', expectedHash: '' },
    );
    await updateSkillFile({ skillsRoot: () => ({ pages: skills.pages }) }, { slug, content: STYLE_MD(title), expectedHash: '' });
    expect(fs.existsSync(path.join(cwd, '.claude4spec', 'skills', slug, 'SKILL.md'))).toBe(true);
    const entry = (await available(app)).find((s) => s.slug === slug);
    expect(entry?.source).toBe('project-rooted');
    const res = await request(app).patch('/config').send({ writingStyle: slug });
    expect(res.status).toBe(200);
    expect(readConfig(cwd).writingStyle).toBe(slug);
  });
});

/**
 * 2.2.26 (M13 `m13actv0`, M15 `iki28xmv`/`m6ukdbsc`/`u8umzmas`, M58 `d4zumign`) —
 * the catalogue (`listSelectable`, GET /writing-styles, the PATCH validation)
 * reads the OFFER: a plugin the Specification filter rejects keeps its style
 * selectable; a plugin on the project's blacklist takes its style out of it.
 */
describe('the style catalogue reads the plugin offer (2.2.26)', () => {
  function styleOnlyPlugin(name: string, slug: string): PluginManifest {
    return {
      name,
      version: '1.0.0',
      hostApiVersion: `^${HOST_API_VERSION}`,
      contributes: {
        writingStyles: [{ slug, title: `Title ${slug}`, description: `${slug} style`, language: 'en', content: `# ${slug}` }],
      } as PluginManifest['contributes'],
    };
  }

  /** `blacklisted` — the plugin names the project's blacklist key lists. */
  function pluginRig(opts: { writingStyle: string | null; blacklisted?: string[] }) {
    const config = { writingStyle: opts.writingStyle, [DISABLED_PLUGINS_KEY]: opts.blacklisted ?? [] };
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-writing-styles-offer-'));
    cleanups.push(() => fs.rmSync(cwd, { recursive: true, force: true }));
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    fs.writeFileSync(configPath(cwd), JSON.stringify({ $schemaVersion: 4, writingStyle: opts.writingStyle }));
    const plugins = new PluginRegistryImpl();
    plugins.registerPlugin(styleOnlyPlugin('@acme/house-style', 'house'));
    const host = plugins.consolidate({ ...config }, SPEC_PROJECT_TYPE);
    const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
    fanPluginSkills(registry, plugins, undefined, host);
    const app = express().use(express.json()).use(configRouter({ cwd, skillRegistry: registry }));
    return { cwd, app, host };
  }

  it('[ac:ac-styl-pisania-z-pluginu-jest-do-wybran] a plugin style is offered by GET /writing-styles and accepted by PATCH in a Specification project that has not selected it', async () => {
    const { app, cwd, host } = pluginRig({ writingStyle: null });
    expect(host.partition().plugins.filtered.map((f) => f.name)).toEqual(['@acme/house-style']);
    expect((await available(app)).find((s) => s.slug === 'house')).toMatchObject({ source: 'plugin', title: 'Title house' });
    const res = await request(app).patch('/config').send({ writingStyle: 'house' });
    expect(res.status).toBe(200);
    expect(readConfig(cwd).writingStyle).toBe('house');
  });

  it('[ac:ac-plugin-bez-typow-encji-wnoszacy-sam-s] a blacklisted style-only plugin (no entity types) is gone from GET /writing-styles with its style, and PATCH refuses the slug', async () => {
    const { app, cwd, host } = pluginRig({ writingStyle: null, blacklisted: ['@acme/house-style'] });
    expect(host.partition().plugins.disabled).toEqual(['@acme/house-style']);
    expect((await available(app)).map((s) => s.slug)).not.toContain('house');
    const res = await request(app).patch('/config').send({ writingStyle: 'house' });
    expect(res.status).toBe(400);
    expect(readConfig(cwd).writingStyle).toBeNull();
  });
});

describe('the style source badge map (M15 L2 `ssh0om79`, 2.1.17)', () => {
  it('[section:ssh0om79] one complete source → label map: user → yours, plugin → plugin, project-rooted → project skill, project-exposed → attached project; no two sources share a label, and both `user` registrations (project and global .claude/skills) share `yours`', async () => {
    // The map, row by row, and complete over the registry's source set.
    expect({ ...WRITING_STYLE_SOURCE_BADGE }).toEqual({
      user: 'yours',
      plugin: 'plugin',
      'project-rooted': 'project skill',
      'project-exposed': 'attached project',
      // 2.1.103: complete over the source set; `host` delivers no style, so the label is never shown.
      host: 'built-in',
    });
    expect(Object.keys(WRITING_STYLE_SOURCE_BADGE).sort()).toEqual([...SKILL_SOURCES].sort());
    expect(new Set(Object.values(WRITING_STYLE_SOURCE_BADGE)).size).toBe(SKILL_SOURCES.length);
    for (const source of SKILL_SOURCES) {
      expect(writingStyleSourceBadge(source)).toBe(WRITING_STYLE_SOURCE_BADGE[source]);
    }

    // Every source the rig's registry actually emits is badged from the map.
    const { app, writeUserStyle, writeRootedStyle } = await rig();
    writeUserStyle('team-voice', 'Team Voice');
    writeRootedStyle('project-voice', 'Project Voice');
    const emitted = new Set((await available(app)).map((s) => s.source));
    expect([...emitted].sort()).toEqual(SKILL_SOURCES.filter((x) => x !== 'host').sort());

    // The two `user` registrations: a style of the project root and one of the
    // global root both come out as `source: user`, so both read `yours`.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-writing-styles-user-roots-'));
    cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
    const projectDir = path.join(base, 'project', '.claude', 'skills');
    const globalDir = path.join(base, 'home', '.claude', 'skills');
    for (const [dir, slug, title] of [
      [projectDir, 'project-local-voice', 'Project Local Voice'],
      [globalDir, 'global-voice', 'Global Voice'],
    ] as const) {
      fs.mkdirSync(path.join(dir, slug), { recursive: true });
      fs.writeFileSync(path.join(dir, slug, 'SKILL.md'), STYLE_MD(title));
    }
    const registry = SkillRegistry.load(
      [
        { dir: projectDir, source: 'user', registration: 'user-project' },
        { dir: globalDir, source: 'user', registration: 'user-global' },
      ],
      { rescanTtlMs: 0 },
    );
    const cfgDir = path.join(base, 'project');
    fs.mkdirSync(path.dirname(configPath(cfgDir)), { recursive: true });
    fs.writeFileSync(configPath(cfgDir), JSON.stringify({ $schemaVersion: 4, writingStyle: null }));
    const userApp = express().use(express.json()).use(configRouter({ cwd: cfgDir, skillRegistry: registry }));
    const list = await available(userApp);
    for (const slug of ['project-local-voice', 'global-voice']) {
      const style = list.find((s) => s.slug === slug)!;
      expect(style.source, slug).toBe('user');
      expect(writingStyleSourceBadge(style.source), slug).toBe('yours');
    }
  });
});
