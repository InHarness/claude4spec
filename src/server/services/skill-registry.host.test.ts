import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostSkillSource, SKILL_PRECEDENCE, SkillRegistry, SkillResolver, type HostSkillPackage, type SkillSourceRegistration } from './skill-registry.js';
import { loadSkillFile } from './skill-operations.js';
import { SKILL_SOURCES } from '../../shared/writing-styles.js';
import { BRIEF_AUTHORING_SKILL, BRIEF_AUTHORING_SKILL_SLUG, registerBriefAuthoringSkill } from './brief-authoring-skill.js';
import { ProjectRootedSkillSource } from './project-rooted-skills.js';

/**
 * The skill registry's `host` source (M37 `zscui1qz`), carrier "Paczka hosta"
 * (`fgehgc8h`; `contextTypes` from code, `ddj327uy`; channel scope row,
 * `uo5ybjxr`).
 *
 * 2.1.122 (M37 `fgehgc8h`, `zscui1qz`, `uo5ybjxr`): the registration and its
 * entries are brought by the modules of the processes the skills serve — M65
 * no longer declares it and its `brief-implementation` package with the role
 * modes is gone, so the one entry is M21's `brief-authoring`.
 */

/** A rig package with a subfile, to exercise a host entry's files (no real entry carries one today). */
const RIG_PACKAGE: HostSkillPackage = {
  slug: 'rig-host-process',
  title: 'Rig host process',
  description: 'a rig package of the host source',
  language: 'en',
  contextTypes: ['code_reader'],
  content: '# Rig\n\nOpen modes/one.md.\n',
  files: { 'modes/one.md': '# Mode one\n' },
};

describe('the host skill source (M37)', () => {
  let dir: string;
  let registry: SkillRegistry;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-host-skill-')));
    registry = SkillRegistry.load({ rescanTtlMs: 0 });
    registry.registerSource(new ProjectRootedSkillSource(path.join(dir, 'skills')));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:zscui1qz] the registration: name host, source host, contextual only, not writable, push scan, no manifest limit, ranked in the contextual chain', () => {
    const source = registerBriefAuthoringSkill(registry);
    expect(source).toBeInstanceOf(HostSkillSource);
    expect(source.name).toBe('host');
    expect(source.source).toBe('host');
    expect(source.scopes).toEqual(['contextual']);
    expect(source.writable).toBe(false);
    expect(source.scan).toBe('push');
    expect((source as SkillSourceRegistration).manifestLimit).toBeUndefined();
    expect(source.rank).toEqual({ contextual: 'host' });
    expect(SKILL_PRECEDENCE.contextual).toContain('host');
    expect(SKILL_PRECEDENCE['writing-style']).not.toContain('host');
    expect(SKILL_SOURCES).toContain('host');
    // Body read from memory: without frontmatter, no hash.
    const resolved = registry.resolve(BRIEF_AUTHORING_SKILL_SLUG);
    expect(resolved.content.startsWith('---')).toBe(false);
    expect(resolved.hash).toBeUndefined();
    expect(registry.winnerOf(BRIEF_AUTHORING_SKILL_SLUG)?.source).toBe('host');
  });

  it('[section:fgehgc8h] the one host entry today is brief-authoring; brief-implementation is no host package', () => {
    registerBriefAuthoringSkill(registry);
    expect(registry.list().filter((m) => m.source === 'host').map((m) => m.slug)).toEqual([BRIEF_AUTHORING_SKILL_SLUG]);
    expect(registry.list().some((m) => m.slug === 'brief-implementation')).toBe(false);
  });

  it('[section:fgehgc8h] a host package: content + files as literals, in the registry and not on disk', () => {
    registry.registerHostPackages([RIG_PACKAGE]);
    const resolved = registry.resolve(RIG_PACKAGE.slug);
    const file = resolved.files['modes/one.md'];
    expect(file).toBeDefined();
    expect(file!.isText).toBe(true);
    expect(file!.content).toBe(RIG_PACKAGE.files['modes/one.md']);
    // The skill is in the registry, not on disk: nothing was written under the project.
    expect(fs.existsSync(path.join(dir, 'skills'))).toBe(false);
  });

  it('[section:ddj327uy] contextTypes of a host entry come from the declaration in code', () => {
    registerBriefAuthoringSkill(registry);
    const entry = registry.list().find((m) => m.slug === BRIEF_AUTHORING_SKILL_SLUG)!;
    expect(entry.source).toBe('host');
    expect(entry.scope).toBe('contextual');
    expect(entry.contextTypes).toEqual(['codebase_chat']);
    expect(entry.contextTypes).toEqual([...BRIEF_AUTHORING_SKILL.contextTypes]);
  });

  it('[section:uo5ybjxr] loadable, read-only, and in the resolver set only in the types its contextTypes name', () => {
    registry.registerHostPackages([RIG_PACKAGE]);
    const resolver = new SkillResolver(registry, dir, ['code_reader', 'brief_implementation']);
    expect(resolver.resolveForContext('code_reader').listing).toEqual([expect.objectContaining({ slug: RIG_PACKAGE.slug, origin: 'host' })]);
    expect(resolver.resolveForContext('brief_implementation').listing.map((e) => e.slug)).not.toContain(RIG_PACKAGE.slug);
    // Loadable through the read channel: the opening and a subfile.
    const opened = loadSkillFile(registry, RIG_PACKAGE.slug);
    expect(opened.source).toBe('host');
    expect(opened.files?.map((f) => f.path)).toEqual(['modes/one.md']);
    const mode = loadSkillFile(registry, RIG_PACKAGE.slug, 'modes/one.md');
    expect(mode.content).toBe(RIG_PACKAGE.files['modes/one.md']);
    // Read-only: the source declares no write, and offers no hash a write could be checked against.
    expect(opened.hash).toBeUndefined();
    expect(registry.listSelectable().map((m) => m.slug)).not.toContain(RIG_PACKAGE.slug);
  });

  it('[section:fgehgc8h] not editable by the project: another contextual package under the same slug does not shadow the host package', () => {
    // A plugin pushes a contextual skill of the same slug before the host registers.
    registry.addPluginSkill(
      {
        slug: BRIEF_AUTHORING_SKILL_SLUG,
        title: 'Mine',
        description: 'mine',
        language: 'en',
        scope: 'contextual',
        contextTypes: ['codebase_chat'],
        content: 'mine',
      } as never,
      ['codebase_chat'],
    );
    registerBriefAuthoringSkill(registry);
    expect(registry.winnerOf(BRIEF_AUTHORING_SKILL_SLUG)?.source).toBe('host');
    expect(registry.resolve(BRIEF_AUTHORING_SKILL_SLUG).content).toBe(BRIEF_AUTHORING_SKILL.content.trimStart());
  });
});
