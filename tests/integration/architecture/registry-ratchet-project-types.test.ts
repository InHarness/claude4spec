/**
 * Registry ratchet T1 — comparisons with a project-type slug.
 *
 * The host must read what a project type can do from the project-type
 * registry, not branch on the type's slug. This test counts, in every
 * production file under `src/` except the owner, the comparisons of a slug of
 * {@link HOST_PROJECT_TYPE_ENTRIES} with an operand that holds a project type:
 *
 * - `X === L`, `X !== L`, `L === X`, `L !== X` and `case L:` (operand of the
 *   `switch`), where `X` — after `?.` and `!` are dropped — ends in `slug`,
 *   `typeSlug`, `projectType`, `projectTypeSlug` or `type`, or is a call of a
 *   function whose name contains `ProjectType` (`readFileProjectType(dir)`);
 * - `R.has(L)` and `R.includes(L)`, where `R` ends in `types`, `slugs` or
 *   `projectTypes`.
 *
 * Every hit must be on the ledger below; the ledger follows the scan of HEAD.
 */

import { describe, it } from 'vitest';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../src/server/project-types/entries.js';
import {
  assertFilesExist,
  assertRatchet,
  matchComparisons,
  productionFiles,
  scanFiles,
  type Operand,
  type RatchetEntry,
} from './registry-ratchet.js';

const TEST_NAME = 'registry ratchet T1 (slug typu projektu)';

/** The names: every host project-type slug, taken from the declaration. */
const SLUGS = HOST_PROJECT_TYPE_ENTRIES.map((e) => e.slug);

/** The owner of the slugs: the declaration of the host's project-type entries. */
const OWNERS = ['src/server/project-types/entries.ts'];

const OPERAND_NAMES = new Set(['slug', 'typeSlug', 'projectType', 'projectTypeSlug', 'type']);
const RECEIVER_SUFFIXES = ['types', 'slugs', 'projectTypes'];

const operand = (o: Operand): boolean =>
  (o.last !== null && OPERAND_NAMES.has(o.last)) || (o.call !== null && o.call.includes('ProjectType'));

const receiver = (o: Operand): boolean => o.last !== null && RECEIVER_SUFFIXES.some((suffix) => o.last?.endsWith(suffix));

const LEDGER: RatchetEntry[] = [
  {
    file: 'src/server/services/exposed-projects.ts',
    literal: 'writing-style',
    count: 1,
    kind: 'dozwolone',
    anchor: 'app-spec#r8sajsmk',
    reason:
      'exposedScopeOf wyznacza scope wpisu project-exposed, który listSelectable filtruje do selektora stylu — przypadek M37 r8sajsmk dopuszczony przez specyfikację.',
  },
  {
    file: 'src/server/workspace/convert-to-workspace.ts',
    literal: 'codebase',
    count: 1,
    kind: 'znane',
    reason: 'Konwersja na workspace rozgałęzia się na slugu codebase zamiast na zdolności typu z rejestru.',
  },
  {
    file: 'src/server/workspace/start-rule.ts',
    literal: 'codebase',
    count: 1,
    kind: 'znane',
    reason: 'Reguła startu rozgałęzia się na slugu codebase zamiast na zdolności typu z rejestru.',
  },
];

describe(TEST_NAME, () => {
  it('owner file exists', () => {
    assertFilesExist(TEST_NAME, OWNERS);
  });

  it('every slug comparison outside the owner is on the ledger', () => {
    const files = productionFiles().filter((file) => !OWNERS.includes(file));
    const found = scanFiles(files, (source) => matchComparisons(source, SLUGS, { operand, receiver }));
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
