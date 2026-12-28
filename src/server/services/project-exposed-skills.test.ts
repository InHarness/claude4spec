import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildSkillToolsServer } from '../mcp/skill-tools.js';
import type { WsEvent } from '../../shared/types.js';
import type { ExpansionContext } from '../../core/references/types.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { configPath, readConfig, writeConfig } from '../config.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { RootRegistry } from '../roots/registry.js';
import { sidebarAccordionsRouter } from '../routes/sidebar-accordions.js';
import { buildSystemPrompt, type SystemPromptInput } from './chat-context.js';
import {
  SKILLS_READ_OTHERS,
  attachmentContextTypes,
  listExposedProjectRows,
  skillsReadPasses,
  type ExposedProject,
  type SkillConnections,
  type WorkspaceProjectRef,
} from './exposed-projects.js';
import { PagesService } from './pages.js';
import {
  EXPOSED_SKILL_MANIFEST_LIMIT,
  ProjectExposedSkillSource,
  exposedReadOnlyReason,
  readExposedPackage,
  stripForSkill,
  workspaceExposedSkillAccess,
  type ExposedSkillAccess,
  type ExposedSkillPackage,
} from './project-exposed-skills.js';
import { registerProjectRootedSkills } from './project-rooted-skills.js';
import { SidebarAccordionsService } from './sidebar-accordions.js';
import { SkillRegistry, SkillResolver, toPackageFiles } from './skill-registry.js';
import { loadSkillFileLive } from './skill-operations.js';
import { DomainError } from './tags.js';
import { ProjectContextCache } from '../workspace/context-cache.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { ProjectRecord } from '../workspace/types.js';
import { checkWritingStyleAtStart } from './writing-style-start.js';

/**
 * 2.2.8 — M52's `project-exposed` skill source (`ybbal0vf`, `9j9cxrsr`,
 * `gx7f584v`, `rkbsi6ky`) under the M37 source contract (`zscui1qz`,
 * `aw9kcadc`, `vsa4f54s`, `ixkjxpua`, `7pj9yx9k`), over CONNECTIONS: `access`
 * entries whose `skills:read` passes the access evaluation (M77 `sk51nzdg`),
 * keyed by the provider's project id. Reason 4 of an unresolved slug (`project
 * not connected`) is refused by load_skill_file with ACCESS_DENIED (M77
 * `3wkpfj2n`).
 *
 * Most cases drive the source through a hand-made {@link ExposedSkillAccess}
 * (the connections and the provider read); the live-read and
 * no-materialisation cases read a real provider base root through a
 * `PagesService`, and the relation cases read real `config.json` files.
 */

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-project-exposed-'));
  tmpDirs.push(d);
  return d;
}

function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const host = { listEntities: () => [] } as unknown as ProjectPluginHost;

function prompt(overrides: Partial<SystemPromptInput>): string {
  return buildSystemPrompt({
    host,
    projectName: 'Consumer',
    cwd: '/tmp/consumer',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'chat',
    ...overrides,
  });
}

function availableSkillsBlock(text: string): string {
  return /<available_skills>[\s\S]*?<\/available_skills>/.exec(text)?.[0] ?? '';
}

const BILLING: ExposedProject = {
  projectId: 'billing',
  name: 'billing-rules',
  description: 'How billing works.',
  entry: 'index.md',
  projectType: 'skill',
  scope: 'contextual',
  contextTypes: undefined,
};

function pkg(content: string, files: Record<string, string> = {}): ExposedSkillPackage {
  return { entry: 'index.md', content, files: toPackageFiles(files) };
}

/** Hand-made connections over a mutable state: `connected` are provider ids in append order. */
function connectionsOf(state: { connected: string[]; exposed: ExposedProject[]; names?: Record<string, string> }): SkillConnections {
  const byId = new Map(state.exposed.map((p) => [p.projectId, p]));
  return {
    connected: state.connected.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
    unavailable: state.connected.filter((id) => !byId.has(id)).map((id) => ({ projectId: id, name: state.names?.[id] ?? null })),
    notConnected: state.exposed.filter((p) => !state.connected.includes(p.projectId)),
  };
}

/** A consumer registry with only the `project-exposed` source over a mutable state. */
function consumer(initial: {
  connected?: string[];
  exposed?: ExposedProject[];
  names?: Record<string, string>;
  packages?: Record<string, () => ExposedSkillPackage | Promise<ExposedSkillPackage>>;
}) {
  const state: {
    connected: string[];
    exposed: ExposedProject[];
    names: Record<string, string>;
    packages: Record<string, () => ExposedSkillPackage | Promise<ExposedSkillPackage>>;
  } = {
    connected: initial.connected ?? [],
    exposed: initial.exposed ?? [],
    names: initial.names ?? {},
    packages: initial.packages ?? {},
  };
  const reads: string[] = [];
  const access: ExposedSkillAccess = {
    connections: () => connectionsOf(state),
    readProvider: async (id) => {
      reads.push(id);
      const read = state.packages[id];
      if (!read) throw new Error(`provider "${id}" is gone`);
      return read();
    },
  };
  const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
  registry.registerSource(new ProjectExposedSkillSource('consumer', access));
  const cwd = tmp();
  const resolver = new SkillResolver(registry, cwd);
  return { state, reads, registry, resolver, cwd };
}

async function refusal(p: Promise<unknown>): Promise<DomainError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    return err as DomainError;
  }
  throw new Error('expected a refusal');
}

/** Every file under `dir`, relative, sorted — to prove nothing was written. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string, rel: string) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else out.push(r);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** An M19 expansion context of the PROVIDER: one endpoint and one section it knows. */
const PROVIDER_EXPANSION: ExpansionContext = {
  readEntities: (_type, slugs) =>
    slugs.map((slug) => ({ slug, entity: slug === 'get-invoice' ? { slug, title: 'GET /invoices/:id' } : null })),
  listByTags: () => [],
  sectionHeading: (anchor) => (anchor === 'inv00001' ? 'Invoice lifecycle' : null),
  findPageLinks: () => [],
  pageTitle: () => null,
};

/** A provider project on disk: its base root `pages/` read through a real `PagesService`. */
function providerOnDisk() {
  const cwd = tmp();
  const pagesDir = path.join(cwd, 'pages');
  put(
    path.join(pagesDir, 'index.md'),
    [
      '---',
      'title: Billing',
      '---',
      '<!-- anchor: idx00001 -->',
      '# Billing rules v1',
      '',
      'Read <inline_mention type="endpoint" slug="get-invoice"/> and <section_ref anchor="inv00001"/>.',
      '',
    ].join('\n'),
  );
  put(path.join(pagesDir, 'modules/invoices.md'), '<!-- anchor: inv00001 -->\n# Invoice lifecycle\n\nDraft, issued, paid.\n');
  const pages = new PagesService(cwd, 'pages', 'pages');
  const read = () =>
    readExposedPackage(
      {
        listPages: () => pages.listMarkdownFilesReadonly(),
        readRaw: (rel) => pages.readRaw(rel),
        rootId: 'pages',
        expansion: PROVIDER_EXPANSION,
      },
      'index.md',
    );
  return { cwd, pagesDir, read };
}

/** A workspace on disk; `shop` is the consumer, the others are written by the caller. */
function workspaceOnDisk(providers: Array<{ id: string; projectType: string; name: string; description?: string | null }>, shopAccess: Record<string, unknown>) {
  const cwds: Record<string, string> = {};
  const projects: WorkspaceProjectRef[] = [];
  for (const p of providers) {
    cwds[p.id] = tmp();
    writeConfig(cwds[p.id]!, {
      name: p.id,
      projectType: p.projectType,
      skill: { name: p.name, description: p.description === undefined ? `About ${p.name}.` : p.description },
    });
    projects.push({ id: p.id, cwd: cwds[p.id]!, projectType: p.projectType });
  }
  cwds.shop = tmp();
  writeConfig(cwds.shop, { name: 'Shop', access: shopAccess } as never);
  projects.push({ id: 'shop', cwd: cwds.shop });
  const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
  const access = workspaceExposedSkillAccess({
    consumerId: 'shop',
    readOwnAccess: () => readConfig(cwds.shop!).access,
    readWorkspaceProjects: () => projects,
    readProvider: async (id) => pkg(`# ${id}\n`),
  });
  const source = new ProjectExposedSkillSource('shop', access);
  registry.registerSource(source);
  return { cwds, projects, registry, source, access, resolver: new SkillResolver(registry, cwds.shop), rows: () => listExposedProjectRows({ consumerId: 'shop', access: readConfig(cwds.shop!).access, projects, warn: () => {} }) };
}

describe('project-exposed source — listing and precedence (M52 + M37, 2.2.8)', () => {
  it('[ac:ac-pozycja-available-skills-projektu-wys] the <available_skills> row of a connected exposed project carries `project` with the provider id', () => {
    const { resolver } = consumer({ connected: ['billing'], exposed: [BILLING] });
    const { listing } = resolver.resolveForContext('chat', { writingStyle: null });
    expect(listing).toEqual([
      { slug: 'billing-rules', description: 'How billing works.', origin: 'project-exposed', project: 'billing' },
    ]);
    expect(availableSkillsBlock(prompt({ availableSkills: listing }))).toContain(
      '<skill slug="billing-rules" description="How billing works." origin="project-exposed" project="billing"/>',
    );
  });

  it('[ac:ac-skill-contextual-projektu-wystawioneg] a `contextual` skill of an exposed project under the slug of a plugin `contextual` skill does not shadow the plugin entry', async () => {
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: () => pkg('EXPOSED BODY') } });
    c.registry.addPluginSkill({
      slug: 'billing-rules',
      title: 'Billing (plugin)',
      description: 'The plugin one.',
      language: 'en',
      scope: 'contextual',
      content: 'PLUGIN BODY',
    });
    expect(c.registry.winnerOf('billing-rules')?.source).toBe('plugin');
    expect(c.resolver.resolveForContext('chat', { writingStyle: null }).listing).toEqual([
      { slug: 'billing-rules', description: 'The plugin one.', origin: 'plugin' },
    ]);
    const open = await loadSkillFileLive(c.registry, 'billing-rules');
    expect(open.source).toBe('plugin');
    expect(open.content).toBe('PLUGIN BODY');
    // The provider was never read: the exposed entry lost the chain.
    expect(c.reads).toEqual([]);
  });

  it('[ac:ac-styl-source-plugin-przeslania-bundl] listSelectable() settles a slug collision by the chain project-rooted > <cwd>/.claude/skills > project-exposed > ~/.claude/skills > plugin', () => {
    const cwd = tmp();
    const home = tmp();
    const roots = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    const skillsDir = path.join(cwd, roots.byKind('skills')[0]!.dir);
    const userProject = path.join(cwd, '.claude', 'skills');
    const userGlobal = path.join(home, '.claude', 'skills');
    const style = (title: string) => `---\ntitle: ${title}\ndescription: House style (${title}).\nversion: 1\nlanguage: en\n---\n# ${title}\n`;
    put(path.join(skillsDir, 'house-style', 'SKILL.md'), style('rooted'));
    put(path.join(userProject, 'house-style', 'SKILL.md'), style('user-project'));
    put(path.join(userGlobal, 'house-style', 'SKILL.md'), style('user-global'));

    const registry = SkillRegistry.load(
      [
        { dir: userProject, source: 'user', registration: 'user-project' },
        { dir: userGlobal, source: 'user', registration: 'user-global' },
      ],
      { rescanTtlMs: 0 },
    );
    registerProjectRootedSkills(registry, roots, cwd);
    const state = { connected: ['billing'], exposed: [{ ...BILLING, name: 'house-style', projectType: 'writing-style', scope: 'writing-style' as const }] };
    registry.registerSource(
      new ProjectExposedSkillSource('consumer', {
        connections: () => connectionsOf(state),
        readProvider: async () => pkg('exposed'),
      }),
    );
    registry.addPluginStyle({ slug: 'house-style', title: 'plugin', description: 'House style (plugin).', language: 'en', content: 'plugin' });

    const winner = () => {
      const m = registry.listSelectable().find((s) => s.slug === 'house-style')!;
      return m.source === 'user' ? (m.path.startsWith(userProject) ? 'user-project' : 'user-global') : m.source;
    };
    expect(winner()).toBe('project-rooted');
    fs.rmSync(path.join(skillsDir, 'house-style'), { recursive: true });
    expect(winner()).toBe('user-project');
    fs.rmSync(path.join(userProject, 'house-style'), { recursive: true });
    expect(winner()).toBe('project-exposed');
    state.connected = [];
    expect(winner()).toBe('user-global');
    fs.rmSync(path.join(userGlobal, 'house-style'), { recursive: true });
    expect(winner()).toBe('plugin');
    // One row per slug at every step.
    expect(registry.listSelectable().filter((s) => s.slug === 'house-style')).toHaveLength(1);
  });

  it('[ac:ac-w-projekcie-bez-zaladowanych-pluginow] with no plugins, no `contextual` package in the `skills` root and no connections, the chat turn\'s <available_skills> has zero rows', () => {
    const cwd = tmp();
    const roots = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    const registry = SkillRegistry.load([], { rescanTtlMs: 0 });
    registerProjectRootedSkills(registry, roots, cwd);
    registry.registerSource(
      new ProjectExposedSkillSource('consumer', {
        connections: () => connectionsOf({ connected: [], exposed: [BILLING] }),
        readProvider: async () => pkg('never read'),
      }),
    );
    const { listing } = new SkillResolver(registry, cwd).resolveForContext('chat', { writingStyle: null });
    expect(listing).toEqual([]);
    const block = availableSkillsBlock(prompt({ availableSkills: listing }));
    expect(block.startsWith('<available_skills>')).toBe(true);
    expect(block).not.toContain('<skill ');
  });

  it('[section:aw9kcadc] within the rank project-exposed the provider whose entry comes earlier in append order wins a shared slug', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk(
      [
        { id: 'alpha', projectType: 'skill', name: 'shared-rules' },
        { id: 'beta', projectType: 'skill', name: 'shared-rules' },
      ],
      { beta: { allow: ['skills:read'] }, alpha: { allow: ['skills:read'] } },
    );
    expect(ws.registry.winnerOf('shared-rules')?.project).toBe('beta');
    expect((await loadSkillFileLive(ws.registry, 'shared-rules')).content).toBe('# beta\n');
    // No ambiguity: both rows are plain ok rows, keyed by their ids.
    expect(ws.rows().map((r) => [r.projectId, r.status])).toEqual([
      ['alpha', 'ok'],
      ['beta', 'ok'],
    ]);
    // The append order decides, not the workspace order: reversed entries, reversed winner.
    writeConfig(ws.cwds.shop!, { access: { beta: null } } as never);
    writeConfig(ws.cwds.shop!, { access: { beta: { allow: ['skills:read'] } } } as never);
    expect(Object.keys(readConfig(ws.cwds.shop!).access ?? {})).toEqual(['alpha', 'beta']);
    expect(ws.registry.winnerOf('shared-rules')?.project).toBe('alpha');
  });

  it('[section:ybbal0vf] the own project never resolves as a provider, not even under a "*" entry with skills:read', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const relation = { access: { '*': { allow: ['skills:read'] }, consumer: { allow: ['skills:read'] } }, others: SKILLS_READ_OTHERS };
    expect(skillsReadPasses('consumer', relation, 'consumer')).toBe(false);
    expect(skillsReadPasses('consumer', relation, 'billing')).toBe(true);
    const own: ExposedProject = { ...BILLING, projectId: 'consumer', name: 'my-skill' };
    // Even a hand-made access that hands the own project in is filtered by the source.
    const { registry, resolver } = consumer({ connected: ['consumer', 'billing'], exposed: [own, BILLING] });
    expect(registry.has('my-skill')).toBe(false);
    expect(registry.unresolvedReason('my-skill')?.reason).toBe('outside-registry');
    expect(resolver.resolveForContext('chat', { writingStyle: null }).listing.map((l) => l.slug)).toEqual(['billing-rules']);
  });
});

describe('connections keyed by the provider id (M52 ybbal0vf, M77 q7663nq1 / 9tul0ejb, 2.2.8)', () => {
  it('[section:q7663nq1] a "*" entry with skills:read follows the evaluation: every provider is connected, and a concrete entry denying it disconnects one', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk(
      [
        { id: 'billing', projectType: 'skill', name: 'billing-rules' },
        { id: 'legal', projectType: 'skill', name: 'legal-terms' },
      ],
      { '*': { allow: ['skills:read'] } },
    );
    expect(ws.registry.has('billing-rules')).toBe(true);
    expect(ws.registry.has('legal-terms')).toBe(true);
    writeConfig(ws.cwds.shop!, { access: { legal: { deny: ['skills:read'] } } } as never);
    expect(ws.registry.has('legal-terms')).toBe(false);
    expect(ws.registry.unresolvedReason('legal-terms')).toMatchObject({ reason: 'project-not-connected', target: 'legal' });
  });

  it('[section:9tul0ejb] the attachment map of the consumer\'s entry is the contextTypes carrier; an entry without a map attaches in every value', () => {
    expect(attachmentContextTypes({ billing: { allow: ['skills:read'] } }, 'billing')).toBeUndefined();
    expect(attachmentContextTypes({ billing: { allow: { 'skills:read': ['chat'] } } }, 'billing')).toEqual(['chat']);
    expect(attachmentContextTypes({ billing: { allow: { 'skills:read': '*' } } }, 'billing')).toBeUndefined();
    expect(attachmentContextTypes({ '*': { allow: { 'skills:read': ['pages_reader'] } } }, 'billing')).toEqual(['pages_reader']);
    // The target's own entry wins over "*": allowing skills:read without a map attaches in every value.
    expect(
      attachmentContextTypes({ '*': { allow: { 'skills:read': ['pages_reader'] } }, billing: { allow: ['skills:read'] } }, 'billing'),
    ).toBeUndefined();
    expect(
      attachmentContextTypes({ '*': { allow: { 'skills:read': ['pages_reader'] } }, billing: { allow: '*' } }, 'billing'),
    ).toBeUndefined();
    // An own entry that does not allow skills:read (deny-only) falls back to the "*" map.
    expect(
      attachmentContextTypes({ '*': { allow: { 'skills:read': ['pages_reader'] } }, billing: { deny: ['pages:write'] } }, 'billing'),
    ).toEqual(['pages_reader']);

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mapped = workspaceOnDisk([{ id: 'billing', projectType: 'skill', name: 'billing-rules' }], {
      billing: { allow: { 'skills:read': ['pages_reader'] } },
    });
    expect(mapped.access.connections().connected[0]?.contextTypes).toEqual(['pages_reader']);
    expect(mapped.registry.winnerOf('billing-rules')?.contextTypes).toEqual(['pages_reader']);
    // Not attached in a chat turn, still loadable: the map decides attachment, not access.
    expect(mapped.resolver.resolveForContext('chat', { writingStyle: null }).listing).toEqual([]);
    expect(mapped.registry.has('billing-rules')).toBe(true);

    const plain = workspaceOnDisk([{ id: 'billing', projectType: 'skill', name: 'billing-rules' }], { billing: { allow: ['skills:read'] } });
    expect(plain.registry.winnerOf('billing-rules')).not.toHaveProperty('contextTypes');
    expect(plain.resolver.resolveForContext('chat', { writingStyle: null }).listing.map((l) => l.slug)).toEqual(['billing-rules']);
  });

  it('[section:x0gbjqo9] connections are not transitive: the provider\'s own connections give the consumer nothing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk(
      [
        { id: 'billing', projectType: 'skill', name: 'billing-rules' },
        { id: 'legal', projectType: 'skill', name: 'legal-terms' },
      ],
      { billing: { allow: ['skills:read'] } },
    );
    writeConfig(ws.cwds.billing!, { access: { legal: { allow: ['skills:read'] } } } as never);
    expect(ws.registry.has('billing-rules')).toBe(true);
    expect(ws.registry.has('legal-terms')).toBe(false);
  });
});

describe('project-exposed source — reading (M52 + M37, 2.2.8)', () => {
  it('[ac:ac-otwarcie-projektu-wystawionego-o-mani] opening an exposed project whose manifest is over the limit answers `truncated: true`; a left-out page stays addressable', async () => {
    const files: Record<string, string> = {};
    const total = EXPOSED_SKILL_MANIFEST_LIMIT + 5;
    for (let i = 0; i < total; i++) files[`p-${String(i).padStart(3, '0')}.md`] = `page ${i}\n`;
    const { registry } = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: () => pkg('# Entry\n', files) } });

    const open = await loadSkillFileLive(registry, 'billing-rules');
    expect(open.truncated).toBe(true);
    expect(open.files).toHaveLength(EXPOSED_SKILL_MANIFEST_LIMIT);
    expect(open.truncationHint).toContain(`${EXPOSED_SKILL_MANIFEST_LIMIT} of its ${total}`);
    expect(open.source).toBe('project-exposed');
    expect(open).not.toHaveProperty('hash');
    const last = `p-${String(total - 1).padStart(3, '0')}.md`;
    expect(open.files!.some((f) => f.path === last)).toBe(false);
    expect((await loadSkillFileLive(registry, 'billing-rules', last)).content).toBe(`page ${total - 1}\n`);
  });

  it('[ac:ac-slug-z-nieosiagalnego-dostawcy-podpie] a connected entry whose target is no provider is known-unresolved with the reason "attached provider unreachable", and load_skill_file answers SKILL_NOT_FOUND', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { registry, resolver } = consumer({ connected: ['ghost'], exposed: [], names: { ghost: 'ghost-rules' } });
    expect(registry.has('ghost-rules')).toBe(false);
    expect(registry.unresolvedReason('ghost-rules')).toMatchObject({ reason: 'provider-unreachable', target: 'ghost' });
    expect(resolver.resolveForContext('chat', { writingStyle: null }).listing).toEqual([]);
    const err = await refusal(loadSkillFileLive(registry, 'ghost-rules'));
    expect(err.code).toBe('SKILL_NOT_FOUND');
    expect(err.message).toContain('attached provider unreachable');
    expect(warn).toHaveBeenCalled();
  });

  it('[ac:m52-edge-provider-gone-current-thread] a connected provider that disappears after the listing was built: its slug read in the current thread is SKILL_NOT_FOUND with the reason "attached provider unreachable"', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: () => pkg('# Billing\n') } });
    // The thread's listing is built once (frozen) — it carries the slug.
    const frozen = c.resolver.resolveForContext('chat', { writingStyle: null }).listing;
    expect(frozen.map((l) => l.slug)).toEqual(['billing-rules']);
    // The provider clears its skill.name (it is no provider any more); the entry stays.
    c.state.exposed = [];
    const err = await refusal(loadSkillFileLive(c.registry, 'billing-rules'));
    expect(err.code).toBe('SKILL_NOT_FOUND');
    expect(err.message).toContain('attached provider unreachable');
    expect(c.registry.unresolvedReason('billing-rules')).toMatchObject({ reason: 'provider-unreachable', target: 'billing' });
  });

  it('[ac:m37-edge-project-not-connected] the slug of an exposed workspace project that is not connected is known-unresolved "project not connected"; load_skill_file refuses it with ACCESS_DENIED pointing at the #skills card', async () => {
    const c = consumer({ connected: [], exposed: [BILLING], packages: { billing: () => pkg('# Billing\n') } });
    expect(c.registry.has('billing-rules')).toBe(false);
    expect(c.registry.unresolvedReason('billing-rules')).toMatchObject({ reason: 'project-not-connected', target: 'billing' });
    expect(c.resolver.resolveForContext('chat', { writingStyle: null }).listing).toEqual([]);
    for (const file of [undefined, 'modules/x.md']) {
      const err = await refusal(loadSkillFileLive(c.registry, 'billing-rules', file));
      expect(err).toBeInstanceOf(AccessDeniedError);
      expect(err.code).toBe('ACCESS_DENIED');
      expect((err as AccessDeniedError).details).toMatchObject({ level: 2, cell: 'skills:read', target: 'billing' });
      expect(err.hint).toContain('#skills');
    }
    // The provider was never read.
    expect(c.reads).toEqual([]);
    // Other reasons keep SKILL_NOT_FOUND.
    expect((await refusal(loadSkillFileLive(c.registry, 'no-such-skill'))).code).toBe('SKILL_NOT_FOUND');
  });

  it('[ac:m52-provider-change-visible-next-load] a change of a page at the provider is visible in the consumer\'s next load_skill_file', async () => {
    const provider = providerOnDisk();
    const { registry } = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: provider.read } });
    const first = await loadSkillFileLive(registry, 'billing-rules');
    expect(first.content).toContain('# Billing rules v1');
    expect((await loadSkillFileLive(registry, 'billing-rules', 'modules/invoices.md')).content).toContain('Draft, issued, paid.');

    put(path.join(provider.pagesDir, 'index.md'), '# Billing rules v2\n');
    put(path.join(provider.pagesDir, 'modules/invoices.md'), '# Invoice lifecycle\n\nDraft, issued, paid, refunded.\n');
    expect((await loadSkillFileLive(registry, 'billing-rules')).content).toContain('# Billing rules v2');
    expect((await loadSkillFileLive(registry, 'billing-rules', 'modules/invoices.md')).content).toContain('refunded');
  });

  it('[section:1v62dbhb] the source holds no handle of the provider\'s context: after the implementor releases and rebuilds it, the next read reaches the new context', async () => {
    // The layer's implementor — the M31 cache — hands out the provider's context on request.
    let version = 0;
    const cache = new ProjectContextCache(async (p) => {
      const v = ++version;
      return {
        projectId: p.id,
        hasInFlightTurn: () => false,
        dispose: vi.fn(async () => {}),
        readExposedSkill: async () => pkg(`# Billing rules v${v}\n`),
      } as unknown as ProjectContext;
    });
    const provider: ProjectRecord = { id: 'billing', cwd: '/projects/billing', addedAt: '2026-10-28T00:00:00.000Z' };
    try {
      const { registry } = consumer({
        connected: ['billing'],
        exposed: [BILLING],
        packages: { billing: async () => (await cache.get(provider)).readExposedSkill() },
      });
      expect((await loadSkillFileLive(registry, 'billing-rules')).content).toContain('# Billing rules v1');
      const first = cache.getLive('billing')!;

      // The implementor releases the provider's context (an invalidation) and builds its successor.
      cache.invalidate('billing');
      expect(first.dispose).toHaveBeenCalledTimes(1);
      expect((await loadSkillFileLive(registry, 'billing-rules')).content).toContain('# Billing rules v2');
      expect(cache.getLive('billing')).not.toBe(first);
    } finally {
      await cache.disposeAll();
    }
  });

  it('the content arrives expanded in the provider\'s context, without frontmatter and anchor lines; subfiles are the base-root pages by path', async () => {
    const provider = providerOnDisk();
    const read = await provider.read();
    expect(read.content).not.toContain('title: Billing');
    expect(read.content).not.toContain('<!-- anchor:');
    expect(read.content).not.toContain('<inline_mention');
    expect(read.content).not.toContain('<section_ref');
    expect(read.content).toContain('GET /invoices/:id');
    expect(read.content).toContain('Invoice lifecycle');
    expect(Object.keys(read.files)).toEqual(['modules/invoices.md']);
    expect(stripForSkill('---\na: 1\n---\n<!-- anchor: abcdef12 -->\n# H\n')).toBe('# H\n');
  });

  it('[ac:ac-zadna-tura-agenta-nie-przekazuje-pola] no skill package — the content of an exposed project included — is materialised on disk for the agent', async () => {
    const provider = providerOnDisk();
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: provider.read } });
    const before = { provider: tree(provider.cwd), consumer: tree(c.cwd) };

    const open = await loadSkillFileLive(c.registry, 'billing-rules');
    const sub = await loadSkillFileLive(c.registry, 'billing-rules', 'modules/invoices.md');

    // Nothing written or copied: the provider's tree and the consumer's are byte-for-byte the same set of files.
    expect(tree(provider.cwd)).toEqual(before.provider);
    expect(tree(c.cwd)).toEqual(before.consumer);
    // Served as payload only — no disk path in either answer.
    expect(JSON.stringify([open, sub])).not.toContain(provider.cwd);
    expect(open).not.toHaveProperty('path');
    expect(sub.path).toBe('modules/invoices.md');
  });
});

describe('a writing style of a connection whose provider is unreachable (M01 7yzu5k8u)', () => {
  const dangling = () => consumer({ connected: ['style'], exposed: [], names: { style: 'house-style' } });
  const reachable = () =>
    consumer({
      connected: ['style'],
      exposed: [{ ...BILLING, projectId: 'style', name: 'house-style', projectType: 'writing-style', scope: 'writing-style' }],
      packages: { style: () => pkg('# House style\n') },
    });

  it('[ac:ac-config-writingstyle-na-styl-podpieteg] `config.writingStyle` on the style of a connected exposed project with an unreachable provider → the server start does not hard-fail', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const verdict = checkWritingStyleAtStart(dangling().registry, 'house-style');
    expect(verdict.ok).toBe(true);
    expect(verdict.ok && verdict.warning).toMatch(/provider is unreachable/);
  });

  it('[ac:ac-config-writingstyle-wskazujacy-styl-p] `config.writingStyle` pointing at a style of an exposed project whose provider is unreachable does not stop the start — the other unresolved causes still do', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(checkWritingStyleAtStart(dangling().registry, 'house-style')).toMatchObject({ ok: true });
    // Contrast: a slug nobody knows still stops it.
    expect(checkWritingStyleAtStart(dangling().registry, 'no-such-style')).toMatchObject({ ok: false, reason: 'outside-registry' });
    // And a reachable provider's style is selectable — no warning at all.
    expect(checkWritingStyleAtStart(reachable().registry, 'house-style')).toEqual({ ok: true });
  });

  it('[ac:ac-config-writingstyle-na-styl-podpieteg-2] `config.writingStyle` on the style of a connected exposed project with an unreachable provider → the prompt of a new thread has no <binding_skill> block', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { bindingSkill } = dangling().resolver.resolveForContext('chat', { writingStyle: 'house-style' });
    expect(bindingSkill).toBeNull();
    expect(prompt({ bindingSkill })).not.toContain('<binding_skill');
  });

  it('[ac:ac-gdy-config-writingstyle-wskazuje-styl-2] when `config.writingStyle` points at a style of an exposed project whose provider is unreachable, the first turn of a new thread carries no <binding_skill/> block; once the provider resolves it does', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const down = dangling().resolver.resolveForContext('chat', { writingStyle: 'house-style' });
    expect(down.bindingSkill).toBeNull();
    expect(prompt({ bindingSkill: down.bindingSkill, availableSkills: down.listing })).not.toContain('<binding_skill');
    const up = reachable().resolver.resolveForContext('chat', { writingStyle: 'house-style' });
    expect(up.bindingSkill).toEqual({ slug: 'house-style', title: 'house-style', source: 'writing-style' });
    expect(prompt({ bindingSkill: up.bindingSkill })).toContain('<binding_skill slug="house-style"');
  });
});

describe('connections against real project configs (M52, 2.2.8)', () => {
  // The connection is keyed by the provider's id, so a renamed provider stays
  // connected under its new name — a new slug, no redirect.
  it('[section:9i7bwoyy] after the provider changes its `skill.name`, the connection follows it: the new name is attached, the old one is gone', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk([{ id: 'billing', projectType: 'skill', name: 'billing-rules', description: 'How billing works.' }], {
      billing: { allow: ['skills:read'] },
    });
    expect(ws.rows()).toEqual([
      { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
    ]);
    expect(ws.registry.has('billing-rules')).toBe(true);

    writeConfig(ws.cwds.billing!, { skill: { name: 'billing-v2' } });
    expect(ws.rows()).toEqual([
      { name: 'billing-v2', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
    ]);
    expect(ws.registry.has('billing-rules')).toBe(false);
    expect(ws.registry.has('billing-v2')).toBe(true);
  });

  it('[section:ybbal0vf] the connection survives the provider\'s directory moving: the entry is keyed by the project id', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk([{ id: 'billing', projectType: 'skill', name: 'billing-rules' }], { billing: { allow: ['skills:read'] } });
    const moved = path.join(tmp(), 'moved-billing');
    fs.cpSync(ws.cwds.billing!, moved, { recursive: true });
    const record = ws.projects.find((p) => p.id === 'billing')!;
    record.cwd = moved;
    expect(ws.registry.winnerOf('billing-rules')?.project).toBe('billing');
  });

  it('[ac:m52-exposed-project-not-in-consumer-sidebar] a connected exposed project has no place in the consumer\'s sidebar: its accordions are the consumer\'s own roots, connected or not', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk([{ id: 'billing', projectType: 'skill', name: 'billing-rules' }], { billing: { allow: ['skills:read'] } });
    const shopCwd = ws.cwds.shop!;
    const accordions = async () => {
      const svc = new SidebarAccordionsService({
        cwd: shopCwd,
        registry: new RootRegistry(readConfig(shopCwd).roots),
        ws: { broadcast: (_e: WsEvent) => {} },
        projectKey: shopCwd,
        warn: () => {},
      });
      const res = await request(express().use('/api/sidebar-accordions', sidebarAccordionsRouter(svc))).get('/api/sidebar-accordions');
      expect(res.status).toBe(200);
      return res.body.data as Array<{ rootId: string; key: string; label: string; path: string }>;
    };
    // The connection is live in the consumer's registry…
    expect(ws.registry.has('billing-rules')).toBe(true);
    const attached = await accordions();
    const ownRoots = new Set(new RootRegistry(readConfig(shopCwd).roots).list().map((r) => r.id));
    expect(attached.every((a) => ownRoots.has(a.rootId))).toBe(true);
    expect(JSON.stringify(attached)).not.toMatch(/billing/i);
    // …and the sidebar is exactly what it is without it.
    writeConfig(shopCwd, { access: { billing: null } } as never);
    expect(await accordions()).toEqual(attached);
  });
});

describe('the `mcp` channel (M12 ecawzsbr)', () => {
  it('a connected exposed project is a row of THIS project\'s registry on the external surface: list_skills shows it with origin + project, load_skill_file reads it live — no other project addressed', async () => {
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: () => pkg('# Billing rules\n') } });
    const server = buildSkillToolsServer(c.registry, 'consumer', { resolver: c.resolver });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const res = await client.callTool({ name, arguments: args });
        expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
        return JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as Record<string, any>;
      };
      const listing = await call('list_skills', { contextType: 'chat' });
      expect(listing.listing).toEqual([
        { slug: 'billing-rules', description: 'How billing works.', origin: 'project-exposed', project: 'billing' },
      ]);
      const open = await call('load_skill_file', { slug: 'billing-rules' });
      expect(open).toMatchObject({ slug: 'billing-rules', source: 'project-exposed', content: '# Billing rules\n' });
      expect(c.reads).toEqual(['billing']);
    } finally {
      await client.close();
    }
  });
});

describe('update_skill_file read-only rule (M52 02j9n6j5)', () => {
  it('a slug won by an exposed project and absent from the own `skills` root is read-only (pointing at ask on the provider); any other slug is not', () => {
    expect(exposedReadOnlyReason({ slug: 'billing-rules', source: 'project-exposed', project: 'billing' })).toBe(
      'skill "billing-rules" comes from an exposed project and is read-only here — propose the change to its owner with ask({ project: "billing" })',
    );
    expect(exposedReadOnlyReason({ slug: 'billing-rules', source: 'project-exposed', project: 'billing' }, true)).toBeNull();
    expect(exposedReadOnlyReason({ slug: 'own', source: 'project-rooted' })).toBeNull();
    expect(exposedReadOnlyReason(undefined)).toBeNull();
  });
});

/**
 * M52 `ybbal0vf` / `rkbsi6ky`: a connection in the repository's committed
 * `config.json` works as committed — an entry a commit appends (the file
 * edited, no API call) needs no confirmation and works from the next query.
 */
describe('connections from the repository work without confirmation (M52 ybbal0vf)', () => {
  it('[criterion:8.4-01] an access entry with skills:read appended by a commit (file edited, no API, no confirmation) works from the next thread', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ws = workspaceOnDisk(
      [
        { id: 'billing', projectType: 'skill', name: 'billing-rules', description: 'How billing works.' },
        { id: 'legal', projectType: 'skill', name: 'legal-terms', description: 'Terms.' },
      ],
      { billing: { allow: ['skills:read'] } },
    );
    const thread = () => ws.resolver.resolveForContext('chat', { writingStyle: null }).listing.map((l) => l.slug);
    expect(thread()).toEqual(['billing-rules']);
    expect(ws.registry.unresolvedReason('legal-terms')?.reason).toBe('project-not-connected');

    // A commit (pulled into the working tree) edits the file by hand: a new entry, appended.
    const file = configPath(ws.cwds.shop!);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { access: Record<string, unknown> };
    raw.access.legal = { allow: ['skills:read'] };
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));

    // The next thread lists both — nothing to confirm, nothing unresolved.
    expect(thread().sort()).toEqual(['billing-rules', 'legal-terms']);
    expect(ws.source.unresolved()).toEqual([]);
    expect(ws.rows()).toEqual([
      { name: 'billing-rules', description: 'How billing works.', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' },
      { name: 'legal-terms', description: 'Terms.', projectId: 'legal', projectType: 'skill', uses: true, status: 'ok' },
    ]);
  });

  it('[section:ybbal0vf] a connection resolves to its provider and is read live; taking skills:read off makes the slug "project not connected"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: () => pkg('# Billing rules\n') } });
    expect(c.registry.has('billing-rules')).toBe(true);
    expect(c.registry.unresolvedReason('billing-rules')).toBeNull();
    expect((await loadSkillFileLive(c.registry, 'billing-rules')).content).toContain('# Billing rules');
    expect(c.reads).toEqual(['billing']);
    expect(warn.mock.calls.map((args) => String(args[0])).some((m) => m.includes('confirm'))).toBe(false);
    c.state.connected = [];
    expect(c.resolver.resolveForContext('chat', { writingStyle: null }).listing).toEqual([]);
    expect(c.registry.unresolvedReason('billing-rules')?.reason).toBe('project-not-connected');
  });

  it('[section:ybbal0vf] one query reads the relation and the project list once each, every providing peer once, never the consumer as a peer', () => {
    const peerReads: string[] = [];
    let registryReads = 0;
    let relationReads = 0;
    const ws = workspaceOnDisk(
      [
        { id: 'billing', projectType: 'skill', name: 'billing-rules' },
        { id: 'legal', projectType: 'skill', name: 'legal-terms' },
      ],
      { billing: { allow: ['skills:read'] } },
    );
    const source = new ProjectExposedSkillSource(
      'shop',
      workspaceExposedSkillAccess({
        consumerId: 'shop',
        readOwnAccess: () => {
          relationReads += 1;
          return readConfig(ws.cwds.shop!).access;
        },
        readWorkspaceProjects: () => {
          registryReads += 1;
          return ws.projects.map((p) => ({ ...p }));
        },
        readPeerSkill: (cwd) => {
          peerReads.push(cwd);
          return { name: cwd === ws.cwds.billing ? 'billing-rules' : 'legal-terms', description: 'd', entry: 'index.md' };
        },
        readProvider: async () => pkg('# Billing\n'),
      }),
    );
    expect(source.list().entries.map((e) => [e.slug, e.project])).toEqual([['billing-rules', 'billing']]);
    expect(registryReads).toBe(1);
    expect(relationReads).toBe(1);
    expect([...peerReads].sort()).toEqual([ws.cwds.billing!, ws.cwds.legal!].sort());
    expect(peerReads).not.toContain(ws.cwds.shop);
  });

  it('rows of the #skills list are keyed by the provider id: two providers sharing a name are two ok rows, an entry outside the workspace an unavailable row', () => {
    const rows = listExposedProjectRows({
      consumerId: 'shop',
      access: { ghost: { allow: ['skills:read'] }, alpha: { allow: ['skills:read'] } },
      projects: [
        { id: 'alpha', cwd: '/a', projectType: 'skill' },
        { id: 'beta', cwd: '/b', projectType: 'skill' },
        { id: 'shop', cwd: '/s' },
      ],
      readSkill: () => ({ name: 'shared', description: 'd', entry: 'index.md' }),
      warn: () => {},
    });
    expect(rows.map((r) => [r.name, r.projectId, r.uses, r.status])).toEqual([
      ['ghost', 'ghost', true, 'unavailable'],
      ['shared', 'alpha', true, 'ok'],
      ['shared', 'beta', false, 'ok'],
    ]);
  });
});

/**
 * 2.1.57 — M52 `9j9cxrsr` / `x0gbjqo9`: a connection does not pin the
 * provider's release — the content is read live on every load_skill_file.
 */
describe('a connection pins no provider release (M52 x0gbjqo9)', () => {
  it('[section:x0gbjqo9] every load reads the provider now, so a provider change acts at once with nothing bumped at the consumer', async () => {
    const provider = providerOnDisk();
    const c = consumer({ connected: ['billing'], exposed: [BILLING], packages: { billing: provider.read } });
    const connectedBefore = [...c.state.connected];

    expect((await loadSkillFileLive(c.registry, 'billing-rules')).content).toContain('# Billing rules v1');
    put(path.join(provider.pagesDir, 'index.md'), '# Billing rules v2\n');
    expect((await loadSkillFileLive(c.registry, 'billing-rules')).content).toContain('# Billing rules v2');
    put(path.join(provider.pagesDir, 'index.md'), '# Billing rules v3\n');
    expect((await loadSkillFileLive(c.registry, 'billing-rules')).content).toContain('# Billing rules v3');

    // One provider read per load — no pinned copy, no cache.
    expect(c.reads).toEqual(['billing', 'billing', 'billing']);
    // Nothing at the consumer names a release: the connection is still the bare id.
    expect(c.state.connected).toEqual(connectedBefore);
    expect(c.state.connected).toEqual(['billing']);
    // Nothing is copied into the consumer either.
    expect(tree(c.cwd)).toEqual([]);
  });
});
