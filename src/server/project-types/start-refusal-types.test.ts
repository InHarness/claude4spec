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
    expect((err as Error).message).toContain('requires "entities"');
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

  it('2.2.8 (M57 `91ci7cqx`): an entry whose `others` cell gives `write` the mode `open` makes startServer reject with PROJECT_TYPE_REGISTRY_INVALID', async () => {
    const err = await startWith([
      { ...base, capabilities: { ...base.capabilities, others: { 'patches:write': 'open' } } },
    ]).catch((e: unknown) => e);
    expect(err).toMatchObject({ ...refusal, declaration: 'skill' });
    expect((err as Error).message).toContain('at most pick');
  });
});
