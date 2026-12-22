/**
 * 2.1.77 — M57 `91ci7cqx`: a faulty project-type entry stops the SERVER START
 * with `PROJECT_TYPE_REGISTRY_INVALID`. The host's entries (and, for the
 * capability-fit case, the settings layer) are swapped through their module
 * seams; the real `buildProjectTypeRegistry` validates them inside `startServer`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectTypeEntry } from './registry.js';
import type { FieldDeclaration } from '../settings/field-registry.js';

type Start = typeof import('../index.js')['startServer'];

const START_OPTS = {
  cwd: '/nonexistent-c4s-start-refusal-types',
  port: 0,
  registry: { getWorkspace: () => undefined },
  workspace: { name: 'w' },
} as unknown as Parameters<Start>[0];

const base: ProjectTypeEntry = {
  slug: 'skill',
  name: 'Skill',
  description: 'd',
  position: 10,
  icon: 'Sparkles',
  railLabel: 'Skills',
  promptDescription: 'p',
  // 2.1.89: `skill-exposure` depends on `pages`, and a set with `pages` needs a template.
  capabilities: { subjects: ['pages'], switches: ['skill-exposure'], others: {} },
  onboarding: null,
  starterContent: { path: 'index.md', template: '# Skill', entryKeys: [] },
};

/** Swaps the host's type entries, then starts the server. */
async function startWith(entries: ProjectTypeEntry[], extraFields: FieldDeclaration[] = []) {
  vi.resetModules();
  vi.doMock('./entries.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./entries.js')>()),
    HOST_PROJECT_TYPE_ENTRIES: entries,
  }));
  vi.doMock('../settings/registry.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../settings/registry.js')>();
    return {
      ...actual,
      buildFieldRegistry: (...args: Parameters<typeof actual.buildFieldRegistry>) =>
        actual.buildFieldRegistry(...args).register(...extraFields),
    };
  });
  const { startServer } = await import('../index.js');
  return startServer(START_OPTS);
}

const refusal = { code: 'PROJECT_TYPE_REGISTRY_INVALID', name: 'ProjectTypeRegistryError' };

afterEach(() => {
  vi.doUnmock('./entries.js');
  vi.doUnmock('../settings/registry.js');
  vi.resetModules();
});

describe('M57 L20 — a faulty type entry stops the server start (2.1.77)', () => {
  it('[ac:ac-dwa-wpisy-typu-projektu-o-tym-samym-s] two entries with the same slug make startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the slug', async () => {
    await expect(startWith([base, { ...base, name: 'Skill 2' }])).rejects.toMatchObject({
      ...refusal,
      declaration: 'skill',
    });
  });

  it('[ac:ac-dwa-wpisy-typu-projektu-o-tej-samej-p] two entries with the same position make startServer reject with PROJECT_TYPE_REGISTRY_INVALID (2.1.86)', async () => {
    await expect(
      startWith([base, { ...base, slug: 'other-skill', name: 'Other Skill' }]),
    ).rejects.toMatchObject({ ...refusal, declaration: 'other-skill' });
  });

  it('a zero, negative or non-integer position makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID (2.1.86)', async () => {
    for (const position of [0, -1, 2.5]) {
      await expect(startWith([{ ...base, position }])).rejects.toMatchObject({ ...refusal, declaration: 'skill' });
    }
  });

  it('[ac:ac-wpis-typu-projektu-z-pusta-ikona-zatr] an entry with an empty icon makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the entry (2.1.150)', async () => {
    const err = await startWith([{ ...base, icon: '' }]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('icon is empty');
  });

  it('[ac:ac-wpis-typu-projektu-z-pusta-etykieta-s] an entry with an empty rail label makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the entry (2.1.150)', async () => {
    const err = await startWith([{ ...base, railLabel: '' }]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('rail label is empty');
  });

  it('[ac:ac-wpis-typu-projektu-z-etykieta-szyny-d] an entry with a rail label longer than 10 characters makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the entry (2.1.150)', async () => {
    const err = await startWith([{ ...base, railLabel: 'Skill packs' }]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('longer than 10 characters');
  });

  it('[ac:ac-wpis-typu-projektu-nazywajacy-niezade] an entry naming an undeclared capability makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the entry', async () => {
    await expect(
      startWith([{ ...base, capabilities: { ...base.capabilities, subjects: ['pages', 'no-such-capability'] } }]),
    ).rejects.toMatchObject({ ...refusal, declaration: 'skill' });
  });

  it('[ac:ac-wpis-typu-projektu-z-kluczem-onboardi] an entry with an onboarding key not declared in the project settings layer makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID', async () => {
    await expect(
      startWith([{ ...base, onboarding: { typeKeys: ['no.such.configKey'], steps: [] } }]),
    ).rejects.toMatchObject({ ...refusal, declaration: 'skill' });
  });

  it('[ac:ac-wpis-typu-projektu-z-kluczem-onboardi-2] an entry with an onboarding key whose required capability is outside the type set makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID', async () => {
    const entityKey: FieldDeclaration = {
      key: 'testOnly.entityBoundKey',
      owner: 'test',
      type: 'string',
      default: '',
      effect: 'none',
      resumeLock: false,
      apiWritable: true,
      requires: ['entities'],
    };
    const err = await startWith(
      [{ ...base, onboarding: { typeKeys: ['testOnly.entityBoundKey'], steps: [] } }],
      [entityKey],
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    // The key IS declared — the refusal is the capability fit, not an unknown key.
    expect((err as Error).message).toContain('onboarding key "testOnly.entityBoundKey" requires "entities"');
  });

  it('[ac-wpis-typu-bez-mozliwosci-pages-z-szab] an entry without `pages` but with a starter-content template makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID (2.1.89)', async () => {
    const err = await startWith([
      { ...base, slug: 'no-pages', capabilities: { subjects: [], switches: [], others: {} }, starterContent: { path: 'index.md', template: '# Hi', entryKeys: [] } },
    ]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'no-pages' });
    expect((err as Error).message).toContain('starter content requires subject "pages"');
  });

  it('[ac-wpis-typu-z-mozliwoscia-pages-bez-sza] an entry with `pages` but without a starter-content template makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID (2.1.89)', async () => {
    const err = await startWith([{ ...base, starterContent: null }]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('must have starter content');
  });

  it('[ac:ac-wpis-typu-projektu-z-komorka-capabili] an entry whose `others` cell gives `write` the mode `open` makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID (2.2.8, M57 `91ci7cqx`)', async () => {
    for (const cell of ['patches:write', '*:write', 'pages:*']) {
      const err = await startWith([
        { ...base, capabilities: { ...base.capabilities, others: { [cell]: 'open' } } },
      ]).catch((e: unknown) => e);
      expect(err, cell).toMatchObject({ ...refusal, declaration: 'skill' });
      expect((err as Error).message, cell).toContain('at most pick');
    }
  });

  it('[ac:ac-wpis-typu-projektu-wymieniajacy-przed] an entry naming a subject in every type makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the entry', async () => {
    const err = await startWith([
      { ...base, capabilities: { ...base.capabilities, subjects: ['pages', 'threads'] } },
    ]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('every type has');
  });

  it('[ac:ac-wymaganie-modulu-ktorego-pozycja-jest] a module requirement whose item is a cell makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the module', async () => {
    vi.resetModules();
    vi.doMock('./module-requirements.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./module-requirements.js')>();
      return {
        ...actual,
        assertRequirementDeclarations: (
          vocabulary: Parameters<typeof actual.assertRequirementDeclarations>[0],
          declarations: Parameters<typeof actual.assertRequirementDeclarations>[1] = {},
        ) =>
          actual.assertRequirementDeclarations(vocabulary, {
            ...declarations,
            modules: { ...actual.MODULE_REQUIREMENTS, M99: ['pages:read'] },
          }),
      };
    });
    try {
      const { startServer } = await import('../index.js');
      const err = await startServer(START_OPTS).catch((e: unknown) => e);
      expect(err).toMatchObject({ ...refusal, declaration: 'M99' });
      expect((err as Error).message).toContain('"pages:read", a cell');
    } finally {
      vi.doUnmock('./module-requirements.js');
    }
  });

  it('[ac:ac-wymaganie-ktore-nie-parsuje-sie-w-gra] a requirement that does not parse in the requirement grammar makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID naming the declaration', async () => {
    for (const bad of ['pages ||', '+ sources', 'pages sources', '(pages | sources)']) {
      vi.resetModules();
      vi.doMock('./module-requirements.js', async (importOriginal) => {
        const actual = await importOriginal<typeof import('./module-requirements.js')>();
        return {
          ...actual,
          assertRequirementDeclarations: (
            vocabulary: Parameters<typeof actual.assertRequirementDeclarations>[0],
            declarations: Parameters<typeof actual.assertRequirementDeclarations>[1] = {},
          ) =>
            actual.assertRequirementDeclarations(vocabulary, {
              ...declarations,
              modules: { ...actual.MODULE_REQUIREMENTS, M99: bad },
            }),
        };
      });
      try {
        const { startServer } = await import('../index.js');
        const err = await startServer(START_OPTS).catch((e: unknown) => e);
        expect(err, bad).toMatchObject({ ...refusal, declaration: 'M99' });
        expect((err as Error).message, bad).toContain('does not parse');
      } finally {
        vi.doUnmock('./module-requirements.js');
      }
    }
  });
});

describe('M57 L20 — the host entries pass the start validation (2.2.18)', () => {
  it('the host entries, `agent` among them, pass every rule of the type and requirement registries', async () => {
    vi.resetModules();
    const { HOST_PROJECT_TYPE_ENTRIES } = await import('./entries.js');
    const { buildProjectTypeRegistry } = await import('./registry.js');
    const { hostCapabilityRegistry } = await import('./capabilities.js');
    const { assertRequirementDeclarations } = await import('./module-requirements.js');
    const { buildFieldRegistry } = await import('../settings/registry.js');
    expect(HOST_PROJECT_TYPE_ENTRIES.map((e) => e.slug)).toContain('agent');
    const capabilities = hostCapabilityRegistry();
    const fields = buildFieldRegistry();
    expect(() => assertRequirementDeclarations(capabilities, { fields: fields.list() })).not.toThrow();
    expect(() => buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, { capabilities, fields })).not.toThrow();
  });
});
