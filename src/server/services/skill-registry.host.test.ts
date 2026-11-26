import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostSkillSource, SKILL_PRECEDENCE, SkillRegistry, SkillResolver, type SkillSourceRegistration } from './skill-registry.js';
import { loadSkillFile } from './skill-operations.js';
import { SKILL_SOURCES } from '../../shared/writing-styles.js';
import { IMPLEMENTATION_ROLES } from '../../shared/implementations.js';
import {
  BRIEF_IMPLEMENTATION_SKILL,
  BRIEF_IMPLEMENTATION_SKILL_SLUG,
  registerBriefImplementationSkill,
  roleModeFile,
} from '../implementations/brief-implementation-skill.js';

/**
 * 2.1.103 — unit `role-context`: the skill registry's `host` source (M37
 * `zscui1qz`) carrying the built-in `brief-implementation` package (carrier
 * "Paczka hosta", `fgehgc8h`; `contextTypes` from code, `ddj327uy`; channel
 * scope row, `uo5ybjxr`), registered by M65 (`1zgve19j`).
 */
describe('the host skill source (M37 2.1.103)', () => {
  let dir: string;
  let registry: SkillRegistry;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-host-skill-')));
    registry = SkillRegistry.load([{ dir: path.join(dir, '.claude', 'skills'), source: 'user' }], { rescanTtlMs: 0 });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[section:zscui1qz] the registration: name host, source host, contextual only, not writable, push scan, no manifest limit, ranked in the contextual chain', () => {
    const source = registerBriefImplementationSkill(registry);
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
    const resolved = registry.resolve(BRIEF_IMPLEMENTATION_SKILL_SLUG);
    expect(resolved.content.startsWith('---')).toBe(false);
    expect(resolved.hash).toBeUndefined();
    expect(registry.winnerOf(BRIEF_IMPLEMENTATION_SKILL_SLUG)?.source).toBe('host');
  });

  it('[section:fgehgc8h] the host package: brief-implementation, content + files as literals, one mode file per role', () => {
    registerBriefImplementationSkill(registry);
    expect(Object.keys(BRIEF_IMPLEMENTATION_SKILL.files).sort()).toEqual(IMPLEMENTATION_ROLES.map((r) => `modes/${r}.md`).sort());
    const resolved = registry.resolve(BRIEF_IMPLEMENTATION_SKILL_SLUG);
    for (const role of IMPLEMENTATION_ROLES) {
      const file = resolved.files[roleModeFile(role)];
      expect(file, role).toBeDefined();
      expect(file!.isText, role).toBe(true);
      expect(file!.content, role).toBe(BRIEF_IMPLEMENTATION_SKILL.files[roleModeFile(role)]);
    }
    // The skill is in the registry, not on disk: nothing was written under the project.
    expect(fs.existsSync(path.join(dir, '.claude'))).toBe(false);
  });

  /**
   * 2.1.106 (M65 `1zgve19j`, `iwlvtnj7`; unit u9): the builder's mode file names
   * only its role's code-write tools for changing code, and mentions neither a
   * shell nor a built-in tool of the agent library.
   */
  it('[ac:ac-plik-trybu-buildera-skilla-brief-impl] the builder mode file of the brief-implementation skill names no built-in tool', () => {
    registerBriefImplementationSkill(registry);
    const builder = registry.resolve(BRIEF_IMPLEMENTATION_SKILL_SLUG).files[roleModeFile('builder')]!.content;
    const BUILT_IN_TOOLS = [
      'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS',
      'Bash', 'BashOutput', 'KillShell', 'KillBash', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'Skill', 'Monitor',
    ];
    for (const tool of BUILT_IN_TOOLS) expect(builder, tool).not.toMatch(new RegExp(`\\b${tool}\\b`));
    // No shell, by any name.
    expect(builder).not.toMatch(/\b(shell|bash|terminal|command line)\b/i);
    // What it does name for changing code: the four code-write tools of its role.
    for (const tool of ['smart_replace', 'write_code_file', 'move_code_file', 'delete_code_file']) expect(builder).toContain(tool);
  });

  it('[section:ddj327uy] contextTypes of a host entry come from the declaration in code: [brief_implementation]', () => {
    registerBriefImplementationSkill(registry);
    const entry = registry.list().find((m) => m.slug === BRIEF_IMPLEMENTATION_SKILL_SLUG)!;
    expect(entry.source).toBe('host');
    expect(entry.scope).toBe('contextual');
    expect(entry.contextTypes).toEqual(['brief_implementation']);
    expect(entry.contextTypes).toEqual([...BRIEF_IMPLEMENTATION_SKILL.contextTypes]);
  });

  it('[section:uo5ybjxr] loadable, read-only, and in the resolver set only in the types its contextTypes name', () => {
    registerBriefImplementationSkill(registry);
    const resolver = new SkillResolver(registry, dir, ['code_reader', 'brief_implementation']);
    expect(resolver.resolveForContext('brief_implementation').listing).toEqual([
      expect.objectContaining({ slug: BRIEF_IMPLEMENTATION_SKILL_SLUG, origin: 'host' }),
    ]);
    expect(resolver.resolveForContext('code_reader').listing.map((e) => e.slug)).not.toContain(BRIEF_IMPLEMENTATION_SKILL_SLUG);
    // Loadable through the read channel: the opening and a mode file.
    const opened = loadSkillFile(registry, BRIEF_IMPLEMENTATION_SKILL_SLUG);
    expect(opened.source).toBe('host');
    expect(opened.files?.map((f) => f.path).sort()).toEqual(IMPLEMENTATION_ROLES.map((r) => `modes/${r}.md`).sort());
    const mode = loadSkillFile(registry, BRIEF_IMPLEMENTATION_SKILL_SLUG, 'modes/verifier.md');
    expect(mode.content).toBe(BRIEF_IMPLEMENTATION_SKILL.files['modes/verifier.md']);
    // Read-only: the source declares no write, and offers no hash a write could be checked against.
    expect(opened.hash).toBeUndefined();
    expect(registry.listSelectable().map((m) => m.slug)).not.toContain(BRIEF_IMPLEMENTATION_SKILL_SLUG);
  });

  it('[section:fgehgc8h] not editable by the project: another contextual package under the same slug does not shadow the host package', () => {
    // A plugin pushes a contextual skill of the same slug before the host registers.
    registry.addPluginSkill(
      {
        slug: BRIEF_IMPLEMENTATION_SKILL_SLUG,
        title: 'Mine',
        description: 'mine',
        version: 1,
        language: 'en',
        scope: 'contextual',
        contextTypes: ['brief_implementation'],
        content: 'mine',
      } as never,
      ['brief_implementation'],
    );
    registerBriefImplementationSkill(registry);
    expect(registry.winnerOf(BRIEF_IMPLEMENTATION_SKILL_SLUG)?.source).toBe('host');
    expect(registry.resolve(BRIEF_IMPLEMENTATION_SKILL_SLUG).content).toBe(BRIEF_IMPLEMENTATION_SKILL.content.trimStart());
  });
});
