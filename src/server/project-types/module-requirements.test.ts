import { describe, expect, it } from 'vitest';
import {
  MODULE_REQUIREMENT_ALTERNATIVES,
  MODULE_REQUIREMENTS,
  assertRequirementDeclarations,
  moduleGatedBinder,
  moduleMounted,
  reactionModule,
} from './module-requirements.js';
import { STATIC_FIELD_REGISTRY } from '../settings/registry.js';
import { hostCapabilityRegistry } from './capabilities.js';
import { hostProjectTypeRegistry } from './registry.js';
import { ProjectTypeRegistryError, projectCapabilitySet } from './capabilities.js';
import { CONTEXT_TYPE_ROWS } from '../services/context-types/registry.js';

const PAGES = 'pages';

const rowOfWorkflowEditor = () => CONTEXT_TYPE_ROWS.find((r) => r.value === 'workflow_editor')!;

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
    expect(hostCapabilityRegistry().get('plans')).toEqual({ kind: 'subject', name: 'plans', owner: 'M10', requires: [], inEveryType: false });
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M63');
    // 2.1.121 (M23 `iifnvhtu`): Patches requires `pages`, not `briefs`.
    expect(moduleMounted(projectCapabilitySet(['sources', 'briefs', 'commands']), 'M23')).toBe(false);
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M36');
    // 2.1.121 (M46 `tu1lzvra` removed): Transagent requires nothing — a Codebase
    // project's `code_reader` orders a brief through it.
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M46');
    expect(moduleMounted(projectCapabilitySet(['sources', 'briefs', 'commands']), 'M46')).toBe(true);
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M06');
    // 2.1.99 (M22 `me0mgrms` removed): External Skills requires nothing — mounted in every type.
    expect(MODULE_REQUIREMENTS).not.toHaveProperty('M22');
    expect(moduleMounted(projectCapabilitySet(['sources']), 'M22')).toBe(true);
    for (const m of pagesModules) expect(MODULE_REQUIREMENTS[m]).toEqual(['pages']);
    // 2.1.93 (M64 `mj4u0rz8`): `sources`. 2.2.8 (brief §1.5): Brief Implementation
    // `sources` + `commands` + `briefs`, Project Commands `commands`, Workflow
    // Description `workflow`, Codebase Chat `sources` + `briefs`.
    expect(
      Object.keys(MODULE_REQUIREMENTS).filter((m) => !pagesModules.includes(m) && m !== 'M10'),
    ).toEqual(['M64', 'M65', 'M68', 'M70', 'M74']);
    expect(MODULE_REQUIREMENTS.M64).toEqual(['sources']);
    expect(MODULE_REQUIREMENTS.M65).toEqual(['sources', 'commands', 'briefs']);
    expect(MODULE_REQUIREMENTS.M68).toEqual(['commands']);
    expect(MODULE_REQUIREMENTS.M70).toEqual(['workflow']);
    expect(MODULE_REQUIREMENTS.M74).toEqual(['sources', 'briefs']);
    // 2.2.8 (brief §1.5): M22, M36, M46, M55, M63 and M77 require nothing.
    for (const m of ['M22', 'M36', 'M46', 'M55', 'M63', 'M77']) {
      expect(MODULE_REQUIREMENTS, m).not.toHaveProperty(m);
      expect(MODULE_REQUIREMENT_ALTERNATIVES, m).not.toHaveProperty(m);
      expect(moduleMounted(projectCapabilitySet([]), m), m).toBe(true);
    }
    expect(hostCapabilityRegistry().get('pages')).toEqual({ kind: 'subject', name: 'pages', owner: 'M02', requires: [], inEveryType: false });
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
    expect(moduleMounted(projectCapabilitySet(['sources', 'briefs', 'commands']), 'M06')).toBe(true);
    for (const caps of [[], ['pages'], ['sources', 'briefs', 'commands']]) {
      expect(moduleMounted(projectCapabilitySet(caps), 'M36'), caps.join(',')).toBe(true);
    }
  });

  it('every host project type with `pages` mounts every requiring module; the Codebase (M61) and Workflow (M69) types (no `pages`) mount none of them', () => {
    const types = hostProjectTypeRegistry();
    for (const entry of types.list()) {
      const caps = types.modelOf(entry);
      const mounted = entry.slug !== 'codebase' && entry.slug !== 'workflow';
      expect(caps.has('pages'), entry.slug).toBe(mounted);
      for (const m of Object.keys(MODULE_REQUIREMENTS).filter((k) => MODULE_REQUIREMENTS[k]!.includes('pages'))) {
        expect(moduleMounted(caps, m), `${entry.slug}/${m}`).toBe(mounted);
      }
      // 2.1.93 (M64): mounted exactly in the types with the subject `sources` (Codebase).
      expect(moduleMounted(caps, 'M64'), `${entry.slug}/M64`).toBe(caps.has('sources'));
      // 2.2.8 (M65): Brief Implementation exactly in Codebase.
      expect(moduleMounted(caps, 'M65'), `${entry.slug}/M65`).toBe(entry.slug === 'codebase');
      // 2.2.8 (brief §1.5): M68 with `commands`, M74 with `sources` + `briefs`, M70 with `workflow`.
      expect(moduleMounted(caps, 'M68'), `${entry.slug}/M68`).toBe(caps.has('commands'));
      expect(moduleMounted(caps, 'M74'), `${entry.slug}/M74`).toBe(caps.has('sources') && caps.has('briefs'));
      expect(moduleMounted(caps, 'M70'), `${entry.slug}/M70`).toBe(caps.has('workflow'));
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

  it('2.2.8 (brief §1.5): the `commands` key follows M68 — inactive without the subject `commands`, active with it', () => {
    expect(STATIC_FIELD_REGISTRY.get('commands')?.requires).toEqual(['commands']);
    expect(STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['pages']))).toContain('commands');
    expect(STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(['commands']))).not.toContain('commands');
  });

  it('[section:rgkqgr2b] the host\'s module, settings-field and context-type requirements name only subjects and switches', () => {
    const vocabulary = hostCapabilityRegistry();
    expect(() =>
      assertRequirementDeclarations(vocabulary, { fields: STATIC_FIELD_REGISTRY.list(), contextTypeRows: CONTEXT_TYPE_ROWS }),
    ).not.toThrow();
    expect(rowOfWorkflowEditor().moduleRequires).toEqual(MODULE_REQUIREMENTS.M70);
  });

  it('[section:rgkqgr2b] a cell, an access entry, an unknown name or a subject in every type as a requirement is PROJECT_TYPE_REGISTRY_INVALID', () => {
    const vocabulary = hostCapabilityRegistry();
    const refusal = (fn: () => void): ProjectTypeRegistryError => {
      try {
        fn();
      } catch (err) {
        return err as ProjectTypeRegistryError;
      }
      throw new Error('expected a refusal');
    };
    const cell = refusal(() => assertRequirementDeclarations(vocabulary, { fields: [{ key: 'x.y', requires: ['pages:read'] }] }));
    expect(cell).toBeInstanceOf(ProjectTypeRegistryError);
    expect(cell.code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
    expect(cell.declaration).toBe('settings field x.y');
    const everyType = refusal(() =>
      assertRequirementDeclarations(vocabulary, {
        contextTypeRows: [{ value: 'v', moduleRequires: ['threads'], requires: [] }],
      }),
    );
    expect(everyType.code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
    expect(everyType.declaration).toBe('context type v');
    const access = refusal(() =>
      assertRequirementDeclarations(vocabulary, {
        contextTypeRows: [{ value: 'w', moduleRequires: [], requires: ['access'] }],
      }),
    );
    expect(access.code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
    // A switch is a valid requirement.
    expect(() => assertRequirementDeclarations(vocabulary, { fields: [{ key: 'z', requires: ['multi-root'] }] })).not.toThrow();
  });

  it('[ac:ac-wymaganie-modulu-ktorego-pozycja-jest] a module requirement (plain or alternative) whose item is a cell stops the start with PROJECT_TYPE_REGISTRY_INVALID naming the module', () => {
    const vocabulary = hostCapabilityRegistry();
    for (const cell of ['pages:read', 'pages:*', '*:write', '*:*']) {
      let err: unknown;
      try {
        assertRequirementDeclarations(vocabulary, { modules: { ...MODULE_REQUIREMENTS, M99: [PAGES, cell] } });
      } catch (e) {
        err = e;
      }
      expect(err, cell).toBeInstanceOf(ProjectTypeRegistryError);
      expect((err as ProjectTypeRegistryError).code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
      expect((err as ProjectTypeRegistryError).declaration).toBe('M99');
      expect((err as Error).message).toContain('a cell');
    }
    expect(() =>
      assertRequirementDeclarations(vocabulary, {
        moduleAlternatives: { ...MODULE_REQUIREMENT_ALTERNATIVES, M98: ['briefs', 'briefs:read'] },
      }),
    ).toThrow(/^PROJECT_TYPE_REGISTRY_INVALID: M98/);
    // The host's own module lists pass.
    expect(() => assertRequirementDeclarations(vocabulary)).not.toThrow();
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
