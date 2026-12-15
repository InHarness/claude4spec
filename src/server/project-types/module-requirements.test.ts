import { describe, expect, it } from 'vitest';
import {
  MODULE_REQUIREMENT_ALTERNATIVES,
  MODULE_REQUIREMENTS,
  moduleGatedBinder,
  moduleMounted,
  reactionModule,
} from './module-requirements.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { hostCapabilityRegistry } from './capabilities.js';
import { hostProjectTypeRegistry } from './registry.js';
import { projectCapabilitySet } from './capabilities.js';

describe('L19 `Moduł wymaga` — modules requiring `pages` (2.1.89)', () => {
  it('[section:iifnvhtu] the modules whose `Moduł wymaga` lists `pages` (M08, M12, M14, M15, M19, M23, M56) require exactly it, and it is a declared capability owned by M02', () => {
    const pagesModules = Object.keys(MODULE_REQUIREMENTS).filter((m) => MODULE_REQUIREMENTS[m]!.includes('pages'));
    // 2.1.121: M36 requires nothing (`z89ez33c`), M06 requires `pages` albo `briefs`
    // (`5w73z01e`). 2.1.129 (M63 `cgkfbaha`): Plan Execution Template requires nothing.
    // 2.1.176 (M10 `xb00jvp3`): Plans requires `plans`, not `pages`.
    expect(pagesModules.sort()).toEqual(
      ['M08', 'M12', 'M14', 'M15', 'M19', 'M23', 'M56'].sort(),
    );
    expect(MODULE_REQUIREMENTS.M10).toEqual(['plans']);
    expect(hostCapabilityRegistry().get('plans')).toEqual({ name: 'plans', owner: 'M10', dependsOn: [] });
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M63');
    // 2.1.121 (M23 `iifnvhtu`): Patches requires `pages`, not `briefs`.
    expect(moduleMounted(projectCapabilitySet(['code-root', 'code-write', 'briefs']), 'M23')).toBe(false);
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M36');
    // 2.1.121 (M46 `tu1lzvra` removed): Transagent requires nothing — a Codebase
    // project's `code_reader` orders a brief through it.
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M46');
    expect(moduleMounted(projectCapabilitySet(['code-root', 'code-write', 'briefs']), 'M46')).toBe(true);
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M06');
    // 2.1.99 (M22 `me0mgrms` removed): External Skills requires nothing — mounted in every type.
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M22');
    expect(moduleMounted(projectCapabilitySet(['code-root']), 'M22')).toBe(true);
    for (const m of pagesModules) expect(MODULE_REQUIREMENTS[m]).toEqual(['pages']);
    // 2.1.93 (M64 `mj4u0rz8`): the one module requiring another capability — `code-root`.
    // 2.1.103 (M65 `kku0ujzx`): and Brief Implementation, requiring `code-write`.
    expect(
      Object.keys(MODULE_REQUIREMENTS).filter((m) => !pagesModules.includes(m) && m !== 'M10' && m !== 'M70'),
    ).toEqual(['M64', 'M65']);
    expect(MODULE_REQUIREMENTS.M64).toEqual(['code-root']);
    expect(MODULE_REQUIREMENTS.M65).toEqual(['code-write']);
    expect(hostCapabilityRegistry().get('pages')).toEqual({ name: 'pages', owner: 'M02', dependsOn: [] });
  });

  it('a requiring module is not mounted without `pages`, is mounted with it; a module without a requirement is mounted in every type', () => {
    const none = projectCapabilitySet([]);
    const pages = projectCapabilitySet(['pages']);
    for (const m of Object.keys(MODULE_REQUIREMENTS).filter((k) => MODULE_REQUIREMENTS[k]!.includes('pages'))) {
      expect(moduleMounted(none, m), m).toBe(false);
      expect(moduleMounted(pages, m), m).toBe(true);
    }
    expect(moduleMounted(none, 'M05')).toBe(true);
  });

  it('[section:5w73z01e] M06 is mounted with `pages` or with `briefs`, and not without both; [section:z89ez33c] M36 is mounted in every type (2.1.121)', () => {
    // 2.1.176 (`m06-requires-m10`): `plans` is the third alternative.
    expect(MODULE_REQUIREMENT_ALTERNATIVES.M06).toEqual(['pages', 'briefs', 'plans']);
    expect(moduleMounted(projectCapabilitySet([]), 'M06')).toBe(false);
    expect(moduleMounted(projectCapabilitySet(['plans']), 'M06')).toBe(true);
    expect(moduleMounted(projectCapabilitySet(['pages']), 'M06')).toBe(true);
    expect(moduleMounted(projectCapabilitySet(['briefs']), 'M06')).toBe(true);
    expect(moduleMounted(projectCapabilitySet(['code-root', 'code-write', 'briefs']), 'M06')).toBe(true);
    for (const caps of [[], ['pages'], ['code-root', 'code-write', 'briefs']]) {
      expect(moduleMounted(projectCapabilitySet(caps), 'M36'), caps.join(',')).toBe(true);
    }
  });

  it('every host project type with `pages` mounts every requiring module; the Codebase type (M61, no `pages`) mounts none of them', () => {
    for (const entry of hostProjectTypeRegistry().list()) {
      const caps = projectCapabilitySet(entry.capabilities);
      const mounted = entry.slug !== 'codebase';
      expect(caps.has('pages'), entry.slug).toBe(mounted);
      for (const m of Object.keys(MODULE_REQUIREMENTS).filter((k) => MODULE_REQUIREMENTS[k]!.includes('pages'))) {
        expect(moduleMounted(caps, m), `${entry.slug}/${m}`).toBe(mounted);
      }
      // 2.1.93 (M64): mounted exactly in the types with `code-root` (Codebase).
      expect(moduleMounted(caps, 'M64'), `${entry.slug}/M64`).toBe(caps.has('code-root'));
      // 2.1.121: M06 with `pages` or `briefs` — Specification, Skill, Writing style and Codebase alike.
      expect(moduleMounted(caps, 'M06'), `${entry.slug}/M06`).toBe(caps.has('pages') || caps.has('briefs') || caps.has('plans'));
      // 2.1.176 (M10 `xb00jvp3`): Plans exactly in the types with `plans` — Specification, Skill, Writing style.
      expect(moduleMounted(caps, 'M10'), `${entry.slug}/M10`).toBe(caps.has('plans'));
      expect(caps.has('plans'), entry.slug).toBe(['spec', 'skill', 'writing-style'].includes(entry.slug));
    }
  });

  it('[goal:pages-capability] the settings fields of M15 (`writingStyle`) and M19 (`consistency.*`) are inactive without `pages`, active with it', () => {
    const keys = ['writingStyle', 'consistency.requireAcCoverage', 'consistency.requireModuleAc', 'consistency.requireTagConsumer'];
    const none = STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet([]));
    for (const k of keys) expect(none, k).toContain(k);
    const withPages = STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['pages']));
    expect(withPages).not.toContain('writingStyle');
    for (const k of keys) expect(STATIC_FIELD_REGISTRY.get(k)?.requires, k).toContain('pages');
  });

  it('[goal:pages-capability] the reaction binder drops M06 / M08 / M14 reactions without `pages`, M10 without `plans`, and passes every other reaction', () => {
    const bindAll = (caps: ReadonlySet<string>) => {
      const bound: string[] = [];
      const binder = moduleGatedBinder({ bindReaction: (id: string) => void bound.push(id) }, caps);
      for (const id of ['m06-anchor-injection', 'm06-section-indexer', 'm08-todos-indexer', 'm10-plan-updated', 'm14-link-indexer', 'm14-rename-sync', 'm02-file-changed', 'm17-capture']) {
        (binder.bindReaction as (id: string) => void)(id);
      }
      return bound;
    };
    expect(bindAll(projectCapabilitySet([]))).toEqual(['m02-file-changed', 'm17-capture']);
    // 2.1.176: `m10-plan-updated` follows `plans`, not `pages`.
    expect(bindAll(projectCapabilitySet(['pages']))).toHaveLength(7);
    expect(bindAll(projectCapabilitySet(['pages', 'plans']))).toHaveLength(8);
    // 2.1.121: with `briefs` alone M06 is mounted, so its reactions pass the binder —
    // only roots whose kind selects them get them (the briefs kind selects none).
    expect(bindAll(projectCapabilitySet(['briefs']))).toEqual([
      'm06-anchor-injection',
      'm06-section-indexer',
      'm02-file-changed',
      'm17-capture',
    ]);
    expect(reactionModule('m14-link-indexer')).toBe('M14');
    expect(reactionModule('base')).toBeNull();
  });
});
