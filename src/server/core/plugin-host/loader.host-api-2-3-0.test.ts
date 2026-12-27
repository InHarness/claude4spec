import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gateManifest, loadWorkspacePlugins } from './loader.js';
import { PluginRegistryImpl } from './registry.js';
import { HOST_API_VERSION, type PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { SkillRegistry, SkillResolver } from '../../services/skill-registry.js';
import { fanPluginSkills } from '../../workspace/project-skills.js';
import type { ChatContextType } from '../../../shared/entities.js';

/**
 * 2.1.89 (M33 `tdap83ol` / `9734yj2e`, M13 `irsmg4jn`) — Host API `2.3.0`: the
 * `ContextType` set gains `code_reader`. A skill omitting `contextTypes` gets the
 * set of the DECLARED version — the lower bound of its `hostApiVersion` range —
 * not of the host it loads on. Through the real loader, the fan-out into the
 * SkillRegistry and the M37 resolver.
 *
 * 2.1.151 (M33 `rr72s1tg`) — inside the baseline the 2.3.0 set is `chat`,
 * `patch`, `pages_reader`, `code_reader`, `codebase_chat`: `codebase_chat` (the code chat,
 * M74) joins it and `brief` leaves it. The project registry passed to the
 * resolver here has the rows of both a spec project and a Codebase project, so
 * every value of both sets is a turn that exists.
 *
 * 2.1.176 (M33 `adfgortd`) — inside the baseline `ask` of the 2.3.0 set is
 * renamed `pages_reader`, without an alias; the 2.2.0 set keeps `ask`.
 *
 * 2.2.26 (M33 `3wlhpmel`) — the running host is at 2.4.0 with the same set as
 * 2.3.0, so every claim here holds on it unchanged.
 *
 * 2.2.33 (M33 `zzyzt6zn`) — the running host is at 2.5.0, again with the 2.3.0
 * set, so every claim here still holds.
 *
 * 2.2.41 (M33 `0fpbj1cl`) — the running host is at 2.6.0, still with the 2.3.0
 * set, so every claim here still holds.
 */

const CODEBASE_CHAT = 'codebase_chat' as ChatContextType;
const CODE_READER = 'code_reader' as ChatContextType;
const PROJECT_REGISTRY: ChatContextType[] = ['chat', 'patch', 'pages_reader', CODE_READER, CODEBASE_CHAT];

const contextual = (slug: string, contextTypes?: string[]) => ({
  slug,
  title: slug,
  description: `${slug} description`,
  language: 'en' as const,
  scope: 'contextual' as const,
  content: `# ${slug}`,
  ...(contextTypes ? { contextTypes } : {}),
});

const pkg = (name: string, hostApiVersion: string, skills: unknown[]): { manifest: PluginManifest } => ({
  manifest: { name, version: '1.0.0', hostApiVersion, contributes: { skills } as PluginManifest['contributes'] },
});

function importerOf(modules: Record<string, unknown>) {
  return vi.fn(async (specifier: string) => {
    const key = specifier.split('?')[0]!;
    if (key in modules) return modules[key];
    throw new Error(`Cannot find package '${specifier}'`);
  });
}

let warn: ReturnType<typeof vi.spyOn>;
let cwd: string;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-host-api-2-3-'));
});
afterEach(() => {
  warn.mockRestore();
  fs.rmSync(cwd, { recursive: true, force: true });
});

async function load(modules: Record<string, { manifest: PluginManifest }>) {
  const plugins = new PluginRegistryImpl();
  const { records } = await loadWorkspacePlugins(plugins, Object.keys(modules), importerOf(modules));
  const skills = SkillRegistry.load([], { rescanTtlMs: 0 });
  fanPluginSkills(skills, plugins);
  const resolver = new SkillResolver(skills, cwd, PROJECT_REGISTRY);
  const listedIn = (ct: ChatContextType) => resolver.resolveForContext(ct, { writingStyle: null }).listing.map((l) => l.slug);
  return { records, plugins, skills, listedIn };
}

describe('M33 — Host API `2.3.0`: code_reader, codebase_chat and the declared version', () => {
  it('[ac:ac-skill-pluginu-z-hostapiversion-2-2-0] a ^2.2.0 plugin skill with no contextTypes is not listed in the codebase_chat conversation on a 2.3.0-or-later host', async () => {
    expect(HOST_API_VERSION).toBe('2.6.0');
    const { records, skills, listedIn } = await load({ 'pkg-22': pkg('@acme/p22', '^2.2.0', [contextual('open-22')]) });
    expect(records.map((r) => r.status)).toEqual(['loaded']);
    // The entry carries the 2.2.0 set — not the running host's.
    expect(skills.list().find((m) => m.slug === 'open-22')!.contextTypes).toEqual(['chat', 'brief', 'patch', 'ask']);
    expect(listedIn(CODEBASE_CHAT)).not.toContain('open-22');
    expect(listedIn(CODE_READER)).not.toContain('open-22');
    // …while it is listed in every value of its own set the project has a row for.
    for (const ct of ['chat', 'patch'] as const) expect(listedIn(ct), ct).toContain('open-22');
    // `ask` of the 2.2.0 set is not a registry value any more (renamed `pages_reader`, no alias).
    expect(listedIn('pages_reader')).not.toContain('open-22');
  });

  it('[ac:ac-skill-pluginu-z-hostapiversion-2-3-0] a ^2.3.0 plugin skill with no contextTypes is listed in the codebase_chat conversation', async () => {
    const { records, skills, listedIn } = await load({ 'pkg-23': pkg('@acme/p23', '^2.3.0', [contextual('open-23')]) });
    expect(records.map((r) => r.status)).toEqual(['loaded']);
    expect(skills.list().find((m) => m.slug === 'open-23')!.contextTypes).toEqual(['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat']);
    expect(listedIn(CODEBASE_CHAT)).toContain('open-23');
  });

  it('[section:9734yj2e] [section:tdap83ol] naming code_reader or codebase_chat needs a declared lower bound of at least 2.3.0; below it the entry is skipped with a warning', async () => {
    const { records, plugins, listedIn } = await load({
      'pkg-22': pkg('@acme/p22', '^2.2.0', [
        contextual('cr-22', ['code_reader']),
        contextual('cc-22', ['codebase_chat']),
        contextual('chat-22', ['chat']),
      ]),
      'pkg-23': pkg('@acme/p23', '^2.3.0', [contextual('cr-23', ['code_reader']), contextual('cc-23', ['codebase_chat'])]),
    });
    expect(records.map((r) => r.status)).toEqual(['loaded', 'loaded']);
    const warned = warn.mock.calls.flat().join(' ');
    expect(warned).toMatch(/@acme\/p22: skill "cr-22".*"code_reader".*declared Host API 2\.2\.0/);
    expect(warned).toMatch(/@acme\/p22: skill "cc-22".*"codebase_chat".*declared Host API 2\.2\.0/);
    expect(plugins.listUnloadedSkills().map((u) => u.slug).sort()).toEqual(['cc-22', 'cr-22']);
    expect(listedIn('chat')).toContain('chat-22');
    expect(listedIn(CODE_READER)).toEqual(['cr-23']);
    expect(listedIn(CODEBASE_CHAT)).toEqual(['cc-23']);
  });

  it('[section:tdap83ol] brief: a ^2.2.0 plugin naming it passes the gate and the value, absent from the project registry, is skipped without error; with a 2.3.0 lower bound the entry is skipped with a warning', async () => {
    const { records, plugins, skills, listedIn } = await load({
      'pkg-22': pkg('@acme/p22', '^2.2.0', [contextual('brief-22', ['brief', 'chat'])]),
      'pkg-23': pkg('@acme/p23', '^2.3.0', [contextual('brief-23', ['brief'])]),
    });
    expect(records.map((r) => r.status)).toEqual(['loaded', 'loaded']);
    expect(skills.list().some((m) => m.slug === 'brief-22')).toBe(true);
    expect(listedIn('chat')).toContain('brief-22');
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/brief-22/);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/@acme\/p23: skill "brief-23".*"brief".*declared Host API 2\.3\.0/);
    expect(plugins.listUnloadedSkills().map((u) => u.slug)).toEqual(['brief-23']);
  });

  it('[section:tdap83ol] caret ranges ^2.0.0 / ^2.1.0 / ^2.2.0 / ^2.3.0 load on the running host; tilde / exact 2.2.x ranges are skipped with PLUGIN_HOST_API_MISMATCH', () => {
    const m = (hostApiVersion: string) =>
      ({ name: '@acme/c4s-plugin-probe', version: '1.0.0', hostApiVersion, contributes: {} }) as PluginManifest;
    for (const range of ['^2.0.0', '^2.1.0', '^2.2.0', '^2.3.0']) expect(gateManifest(m(range)), range).toBeNull();
    for (const range of ['~2.2.0', '2.2.0']) {
      expect(gateManifest(m(range)), range).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
    }
  });
});
