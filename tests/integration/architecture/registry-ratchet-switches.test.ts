/**
 * Registry ratchet T3 — switch names outside their owners.
 *
 * Whether a project type has a switch (`multi-root`, `skill-exposure`, …) is
 * read from its capability model, not by comparing a switch name with a
 * literal. This test counts, in every production file under `src/` except the
 * owners, the comparisons and calls with a name of
 * {@link HOST_SWITCH_DECLARATIONS}: `X === L`, `X !== L`, `L === X`,
 * `L !== X`, `case L:`, `R.has(L)` and `R.includes(L)`. The operand is not
 * narrowed: switch names are unambiguous.
 *
 * The ledger follows the scan of HEAD. The brief expected it empty (outside
 * the owners the literals were thought to appear only in `*.test.ts` files and
 * in a comment of `src/server/project-types/resolve.ts`), but the scan finds
 * one comparison in `src/server/workspace/project-context.ts`. An empty ledger
 * would be a full ratchet too: the first hit is a `nowe naruszenie`. Uses of
 * the constants (`MULTI_ROOT_SWITCH`, `SKILL_EXPOSURE_SWITCH`) are no literals
 * and no hits.
 */

import { describe, it } from 'vitest';
import { HOST_SWITCH_DECLARATIONS } from '../../../src/server/project-types/capabilities.js';
import { assertFilesExist, assertRatchet, matchComparisons, productionFiles, scanFiles, type RatchetEntry } from './registry-ratchet.js';

const TEST_NAME = 'registry ratchet T3 (nazwa przełącznika)';

const SWITCH_NAMES = HOST_SWITCH_DECLARATIONS.map((d) => d.name);

/**
 * The owners of the switch names, skipped by the scan:
 * - `src/shared/subjects.ts` — the constants `MULTI_ROOT_SWITCH`, `SKILL_EXPOSURE_SWITCH`;
 * - `src/server/project-types/capabilities.ts` — the switch declarations;
 * - `src/server/project-types/entries.ts` — `switches: [...]` of the type entries.
 */
const OWNERS = ['src/shared/subjects.ts', 'src/server/project-types/capabilities.ts', 'src/server/project-types/entries.ts'];

const LEDGER: RatchetEntry[] = [
  {
    file: 'src/server/workspace/project-context.ts',
    literal: 'skill-exposure',
    count: 1,
    kind: 'znane',
    reason:
      'readExposedSkill sprawdza capabilities.has(skill-exposure) literałem zamiast stałej SKILL_EXPOSURE_SWITCH albo deklaracji przełącznika.',
  },
];

describe(TEST_NAME, () => {
  it('owner files exist', () => {
    assertFilesExist(TEST_NAME, OWNERS);
  });

  it('every switch name comparison outside the owners is on the ledger', () => {
    const files = productionFiles().filter((file) => !OWNERS.includes(file));
    const found = scanFiles(files, (source) => matchComparisons(source, SWITCH_NAMES));
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
