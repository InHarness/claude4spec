/**
 * 2.1.77 — M57 `rgkqgr2b`: a faulty switch declaration stops the SERVER START.
 * 2.2.8: likewise a faulty subject declaration (M77 `v7127atc`). The host's
 * registries are swapped (module seam) for faulty sets; `startServer` must
 * reject before it builds anything else.
 */
import { describe, expect, it, vi } from 'vitest';

const mode = vi.hoisted(() => ({ fault: 'switch' as 'switch' | 'subject' }));

vi.mock('./capabilities.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./capabilities.js')>();
  return {
    ...actual,
    hostSubjectRegistry: () =>
      mode.fault === 'subject'
        ? actual.buildSubjectRegistry([
            { id: 'pages', owner: 'M02', scope: 'project', root: 'pages', artifact: false, inEveryType: false, requires: [] },
            { id: 'pages', owner: 'M99', scope: 'project', root: 'pages', artifact: false, inEveryType: false, requires: [] },
          ])
        : actual.buildSubjectRegistry(actual.HOST_SUBJECT_DECLARATIONS),
    hostCapabilityRegistry: () =>
      actual.buildCapabilityRegistry(
        [
          { name: 'switch-a', owner: 'M13', requires: ['switch-b'] },
          { name: 'switch-b', owner: 'M21', requires: ['switch-a'] },
        ],
        actual.buildSubjectRegistry(actual.HOST_SUBJECT_DECLARATIONS),
      ),
  };
});

describe('M57 L19 / M77 L24 — start-time validation stops the server', () => {
  const opts = async () => {
    const { startServer } = await import('../index.js');
    return {
      startServer,
      opts: {
        cwd: '/nonexistent-c4s-start-refusal',
        port: 0,
        registry: { getWorkspace: () => undefined },
        workspace: { name: 'w' },
      } as unknown as Parameters<typeof startServer>[0],
    };
  };

  it('[ac:ac-deklaracje-mozliwosci-tworzace-cykl-z] startServer rejects with PROJECT_TYPE_REGISTRY_INVALID when the switch requirements form a cycle', async () => {
    mode.fault = 'switch';
    const { startServer, opts: o } = await opts();
    await expect(startServer(o)).rejects.toMatchObject({
      code: 'PROJECT_TYPE_REGISTRY_INVALID',
      name: 'ProjectTypeRegistryError',
    });
  });

  it('startServer rejects with SUBJECT_REGISTRY_INVALID when a subject is declared twice', async () => {
    mode.fault = 'subject';
    const { startServer, opts: o } = await opts();
    await expect(startServer(o)).rejects.toMatchObject({
      code: 'SUBJECT_REGISTRY_INVALID',
      name: 'SubjectRegistryError',
    });
  });
});
