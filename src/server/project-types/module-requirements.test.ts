import { describe, expect, it } from 'vitest';
import { MODULE_REQUIREMENTS, moduleGatedBinder, moduleMounted, reactionModule } from './module-requirements.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { hostCapabilityRegistry } from './capabilities.js';
import { hostProjectTypeRegistry } from './registry.js';
import { projectCapabilitySet } from './capabilities.js';

describe('L19 `Moduł wymaga` — modules requiring `pages` (2.1.89)', () => {
  it('the modules whose `Moduł wymaga` lists `pages` (M06, M08, M10, M12, M14, M15, M19, M36, M46, M56, M63) require exactly it, and it is a declared capability owned by M02', () => {
    const pagesModules = Object.keys(MODULE_REQUIREMENTS).filter((m) => MODULE_REQUIREMENTS[m]!.includes('pages'));
    // 2.1.113 (M63 `gwwpggbk`): Plan Execution joins.
    expect(pagesModules.sort()).toEqual(
      ['M06', 'M08', 'M10', 'M12', 'M14', 'M15', 'M19', 'M36', 'M46', 'M56', 'M63'].sort(),
    );
    // 2.1.99 (M22 `me0mgrms` removed): External Skills requires nothing — mounted in every type.
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M22');
    expect(moduleMounted(projectCapabilitySet(['code-root']), 'M22')).toBe(true);
    for (const m of pagesModules) expect(MODULE_REQUIREMENTS[m]).toEqual(['pages']);
    // 2.1.93 (M64 `mj4u0rz8`): the one module requiring another capability — `code-root`.
    // 2.1.103 (M65 `kku0ujzx`): and Brief Implementation, requiring `code-write`.
    expect(Object.keys(MODULE_REQUIREMENTS).filter((m) => !pagesModules.includes(m))).toEqual(['M64', 'M65']);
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

  it('[goal:pages-capability] the reaction binder drops M06 / M08 / M10 / M14 reactions without `pages` and passes every other reaction', () => {
    const bindAll = (caps: ReadonlySet<string>) => {
      const bound: string[] = [];
      const binder = moduleGatedBinder({ bindReaction: (id: string) => void bound.push(id) }, caps);
      for (const id of ['m06-anchor-injection', 'm06-section-indexer', 'm08-todos-indexer', 'm10-plan-updated', 'm14-link-indexer', 'm14-rename-sync', 'm02-file-changed', 'm17-capture']) {
        (binder.bindReaction as (id: string) => void)(id);
      }
      return bound;
    };
    expect(bindAll(projectCapabilitySet([]))).toEqual(['m02-file-changed', 'm17-capture']);
    expect(bindAll(projectCapabilitySet(['pages']))).toHaveLength(8);
    expect(reactionModule('m14-link-indexer')).toBe('M14');
    expect(reactionModule('base')).toBeNull();
  });
});
