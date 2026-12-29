/**
 * Registry ratchet T4 — comparisons with a skill source name.
 *
 * What a skill can do is read from its registry entry, not by comparing its
 * source with a literal. This test counts the comparisons and calls with a name
 * of {@link SKILL_SOURCES}: `X === L`, `X !== L`, `L === X`, `L !== X`,
 * `case L:`, `R.has(L)` and `R.includes(L)`, without narrowing the operand.
 *
 * - A name outside {@link AMBIGUOUS_SKILL_SOURCES} is searched in every
 *   production file under `src/`. A new source added to `SKILL_SOURCES` lands
 *   in this wide scan by default.
 * - A name of {@link AMBIGUOUS_SKILL_SOURCES} is searched only in the skill
 *   domain files ({@link SKILL_DOMAIN_FILES}).
 *
 * The only allowed place is the declaration `export const SKILL_SOURCES = [...]`
 * itself; the rest of `src/shared/writing-styles.ts` is scanned (the keys of
 * `WRITING_STYLE_SOURCE_BADGE` are no comparisons). Every hit must be on the
 * ledger below; the ledger follows the scan of HEAD.
 */

import { describe, expect, it } from 'vitest';
import { SKILL_SOURCES } from '../../../src/shared/writing-styles.js';
import { assertFilesExist, assertRatchet, matchComparisons, productionFiles, scanFiles, type RatchetEntry } from './registry-ratchet.js';
import { SKILL_DOMAIN_FILES } from './skill-domain-files.js';

const TEST_NAME = 'registry ratchet T4 (nazwa źródła skilla)';

/**
 * Skill source names that collide with other vocabularies of the host (R8),
 * so a comparison with them outside the skill domain says nothing about skill
 * sources: `op.contributedBy !== 'plugin'` in `src/server/operations/*`,
 * `scope === 'host'` of subjects, `event === 'host'` in
 * `runner-hosts/supervisor.ts`, `row.source === 'host'` in `runs/run-read.ts`.
 * They are searched only in {@link SKILL_DOMAIN_FILES}. This list is the one
 * exception to "names come from a declaration in code" (criterion 1); it lists
 * no unambiguous name.
 */
export const AMBIGUOUS_SKILL_SOURCES: readonly string[] = ['plugin', 'host'];

const WRITING_STYLES = 'src/shared/writing-styles.ts';

/** The allowed declaration, blanked out of `writing-styles.ts` before matching. */
const DECLARATION = /export\s+const\s+SKILL_SOURCES\s*=\s*\[[^\]]*\]/;

const blankDeclaration = (source: string): string =>
  source.replace(DECLARATION, (decl) => decl.replace(/[^\r\n]/g, ' '));

const known = (file: string, literal: string, count: number, reason: string): RatchetEntry => ({
  file,
  literal,
  count,
  kind: 'znane',
  reason,
});

const LEDGER: RatchetEntry[] = [
  known(
    'src/client/components/spec-skills/specSkillsSettings.tsx',
    'plugin',
    1,
    'Ustawienia skilli specyfikacji rozgałęziają się na active?.source === plugin zamiast czytać zdolność wpisu z rejestru.',
  ),
  known(
    'src/server/services/project-rooted-skills.ts',
    'project-rooted',
    1,
    'Źródło skilli korzenia projektu sprawdza winner.source !== project-rooted literałem.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'host',
    2,
    'Rejestr skilli porównuje s.name === host i m.source === host literałem zamiast brać właściwość źródła z rejestracji.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'project-exposed',
    1,
    'Rejestr skilli rozgałęzia się na winner.source === project-exposed literałem.',
  ),
  known('src/server/services/style-fork.ts', 'plugin', 1, 'Fork stylu sprawdza winner.source !== plugin literałem.'),
  known(
    'src/server/services/system-prompt/blocks/m37-skills.ts',
    'project-exposed',
    1,
    'Blok promptu M37 wyróżnia skille źródła project-exposed porównaniem z literałem.',
  ),
  known(
    'src/server/services/system-prompt/blocks/m52-spec-skills.ts',
    'project-exposed',
    1,
    'Blok promptu M52 wyróżnia skille źródła project-exposed porównaniem z literałem.',
  ),
];

describe(TEST_NAME, () => {
  it('every ambiguous name is a skill source', () => {
    const sources: readonly string[] = SKILL_SOURCES;
    const stale = AMBIGUOUS_SKILL_SOURCES.filter((name) => !sources.includes(name));
    expect(stale, `${TEST_NAME}: AMBIGUOUS_SKILL_SOURCES zawiera nazwy spoza SKILL_SOURCES`).toEqual([]);
  });

  it('skill domain files exist', () => {
    assertFilesExist(TEST_NAME, SKILL_DOMAIN_FILES);
  });

  it('every skill source comparison is on the ledger', () => {
    const ambiguous = new Set(AMBIGUOUS_SKILL_SOURCES);
    const domain = new Set(SKILL_DOMAIN_FILES);
    const wide = SKILL_SOURCES.filter((name) => !ambiguous.has(name));
    const files = [...new Set([...productionFiles(), ...SKILL_DOMAIN_FILES])].sort();

    const found = files.flatMap((file) => {
      const names = domain.has(file) ? [...wide, ...AMBIGUOUS_SKILL_SOURCES] : wide;
      return scanFiles([file], (source) => matchComparisons(file === WRITING_STYLES ? blankDeclaration(source) : source, names));
    });
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
