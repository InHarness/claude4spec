import { describe, expect, it } from 'vitest';
import { CONTEXT_TYPE_REGISTRY, CONTEXT_TYPE_ROWS, projectContextTypeRows } from './registry.js';
import type { ContextTypeRow } from './row.js';
import { capabilityModelOf } from '../../project-types/capabilities.js';
import { typeItemsOf } from '../../project-types/registry.js';
import { CODEBASE_PROJECT_TYPE, SKILL_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../../project-types/entries.js';

/**
 * 2.2.8 (M44 `tug9fzdn`, M77 `5vfx9tqw`, criterion 3.6-13) — a context-type value
 * whose `Wymaga` (the contributing module's requirements plus the row's own
 * `requires`) names a subject or a switch the project's Capability Model lacks
 * is absent from that project's registry.
 */
const valuesIn = (items: readonly string[], rows: readonly ContextTypeRow[] = CONTEXT_TYPE_ROWS): string[] =>
  projectContextTypeRows(capabilityModelOf(items), rows).map((r) => r.value);

/** A synthetic row: a real row with only its requirements replaced. */
const synthetic = (value: string, moduleRequires: readonly string[], requires: readonly string[]): ContextTypeRow =>
  ({ ...CONTEXT_TYPE_REGISTRY.chat, value, moduleRequires, requires }) as unknown as ContextTypeRow;

describe('project registry drops values whose requirements the project lacks (3.6-13)', () => {
  it('[section:tug9fzdn] patch is absent without patches and present with it', () => {
    expect(valuesIn(['pages', 'entities', 'plans'])).not.toContain('patch');
    expect(valuesIn(['pages', 'entities', 'plans', 'patches'])).toContain('patch');
  });

  it('[section:tug9fzdn] pages_reader is absent without pages and present with it', () => {
    expect(valuesIn(['sources', 'briefs', 'commands'])).not.toContain('pages_reader');
    expect(valuesIn(['workflow'])).not.toContain('pages_reader');
    expect(valuesIn(['pages'])).toContain('pages_reader');
  });

  it('[section:tug9fzdn] codebase_chat is absent without sources and briefs, present only with both', () => {
    expect(valuesIn(['pages', 'entities', 'plans', 'patches'])).not.toContain('codebase_chat');
    expect(valuesIn(['sources'])).not.toContain('codebase_chat');
    expect(valuesIn(['briefs'])).not.toContain('codebase_chat');
    expect(valuesIn(['sources', 'briefs'])).toContain('codebase_chat');
  });

  it('[section:tug9fzdn] a row requiring a switch is absent without the switch', () => {
    const multiRoot = synthetic('synthetic_multi_root', [], ['multi-root']);
    const exposure = synthetic('synthetic_skill_exposure', ['pages'], ['skill-exposure']);
    const rows = [multiRoot, exposure];

    expect(valuesIn(['pages'], rows)).toEqual([]);
    expect(valuesIn(['pages', 'multi-root'], rows)).toEqual(['synthetic_multi_root']);
    expect(valuesIn(['pages', 'skill-exposure'], rows)).toEqual(['synthetic_skill_exposure']);
    // The subject requirement of the module still holds next to the switch.
    expect(valuesIn(['skill-exposure'], rows)).toEqual([]);
  });

  it('[section:tug9fzdn] a switch requirement follows the project type’s Capability Model', () => {
    const rows = [
      synthetic('synthetic_multi_root', [], ['multi-root']),
      synthetic('synthetic_skill_exposure', [], ['skill-exposure']),
    ];
    expect(valuesIn(typeItemsOf(SPEC_PROJECT_TYPE), rows)).toEqual(['synthetic_multi_root']);
    expect(valuesIn(typeItemsOf(CODEBASE_PROJECT_TYPE), rows)).toEqual(['synthetic_multi_root']);
    expect(valuesIn(typeItemsOf(SKILL_PROJECT_TYPE), rows)).toEqual(['synthetic_skill_exposure']);
  });

  it('[section:5vfx9tqw] the requirement is checked against the listed subjects and switches', () => {
    // A project that lists nothing has only the subjects in every type; every value
    // of the host registry requires a listed subject, so none is present.
    expect(valuesIn([])).toEqual([]);
    // A switch alone satisfies a switch requirement, with no subject listed.
    expect(valuesIn(['multi-root'], [synthetic('synthetic_multi_root', [], ['multi-root'])])).toEqual([
      'synthetic_multi_root',
    ]);
    // (That a row never requires a subject in every type is the start-up check's
    // concern, covered in registry-cells.test.ts.)
  });
});
