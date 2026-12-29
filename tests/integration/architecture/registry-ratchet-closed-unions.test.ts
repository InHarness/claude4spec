/**
 * Registry ratchet T6 — closed unions of skill source names and binding kinds.
 *
 * The set of skill sources is {@link SKILL_SOURCES}; the binding-skill kinds
 * are the discriminator of `ContextTypeBindingSkill`. A union (`'a' | 'b'`) or
 * an array (`['a', 'b']`) that spells such names out again is a second closed
 * list that does not follow the declaration. This test counts those unions and
 * arrays in every production file under `src/`: at least two elements, every
 * one a member of {@link UNION_MEMBERS}, at least one outside
 * {@link AMBIGUOUS_UNION_NAMES}. The ledger's literal is the elements in source
 * order joined with `' | '`.
 *
 * Owners, not scanned: the declaration `export const SKILL_SOURCES = [...]`
 * (blanked out; the rest of `src/shared/writing-styles.ts` is scanned) and
 * `src/server/services/context-types/row.ts` (the declaration of the binding
 * kinds). Every hit must be on the ledger below; the ledger follows the scan
 * of HEAD.
 */

import { describe, expect, it } from 'vitest';
import { CONTEXT_TYPE_ROWS } from '../../../src/server/services/context-types/registry.js';
import { SKILL_SOURCES } from '../../../src/shared/writing-styles.js';
import { assertFilesExist, assertRatchet, matchLiteralUnions, productionFiles, readRepoFile, scanFiles, type RatchetEntry } from './registry-ratchet.js';

const TEST_NAME = 'registry ratchet T6 (zamknięta unia źródeł skilli i rodzajów wiązania)';

/**
 * The binding-skill kinds (`ContextTypeBindingSkill['kind']` in
 * `src/server/services/context-types/row.ts`). A type union has no runtime
 * value to import, so the kinds are written here — the exception to "names
 * come from a declaration in code" (criterion 1). The test below holds every
 * registry row's `bindingSkill.kind` to this list, so it cannot rot unnoticed.
 */
export const BINDING_SKILL_KINDS: readonly string[] = ['writing-style', 'host-skill', 'none'];

/**
 * Names that collide with other vocabularies of the host, so a union made only
 * of them says nothing about skill sources or binding kinds:
 * `contributedBy?: 'host' | 'plugin'` in `src/server/operations/catalog.ts`,
 * `'none'` of side effects and gates, `'writing-style'` as a project type slug
 * and a skill scope. A union counts only when at least one element is outside
 * this list. Every name here is a skill source or a binding kind (checked
 * below).
 */
export const AMBIGUOUS_UNION_NAMES: readonly string[] = ['host', 'plugin', 'writing-style', 'none'];

/** Skill sources ∪ binding kinds. */
const UNION_MEMBERS: readonly string[] = [...new Set<string>([...SKILL_SOURCES, ...BINDING_SKILL_KINDS])];

const WRITING_STYLES = 'src/shared/writing-styles.ts';
const ROW_OWNER = 'src/server/services/context-types/row.ts';

/** The owner declaration, blanked out of `writing-styles.ts` before matching. */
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
    'src/client/lib/skills-api.ts',
    'plugin | project-rooted | project-exposed',
    1,
    'Klient wypisuje pochodzenie skilla (SkillOrigin) zamkniętą unią nazw źródeł zamiast typu wyprowadzonego z SKILL_SOURCES.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'host | plugin | project-rooted | project-exposed',
    1,
    'Tablica rangi zakresu contextual w rejestrze skilli wylicza źródła literałami zamiast z rejestracji źródeł.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'host | project-rooted | project-exposed | plugin',
    1,
    'Typ SkillRung powtarza zamkniętą unią nazwy źródeł skilli zamiast wyprowadzać je z SKILL_SOURCES.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'project-rooted | project-exposed | plugin',
    1,
    'Tablica rangi zakresu writing-style w rejestrze skilli wylicza źródła literałami zamiast z rejestracji źródeł.',
  ),
  known(
    'src/server/services/skill-registry.ts',
    'writing-style | host-skill',
    1,
    'Typ BindingSkillSource powtarza rodzaje wiązania zamkniętą unią zamiast wyprowadzać je z ContextTypeBindingSkill.',
  ),
  known(
    'src/server/services/system-prompt/types.ts',
    'plugin | project-rooted | project-exposed | host',
    1,
    'Pole origin typów promptu systemowego wylicza źródła skilli zamkniętą unią zamiast typu SkillSource.',
  ),
];

describe(TEST_NAME, () => {
  it('every registry row binding kind is on the written list', () => {
    const kinds = new Set(BINDING_SKILL_KINDS);
    const stale = CONTEXT_TYPE_ROWS.map((r) => r.bindingSkill.kind).filter((kind) => !kinds.has(kind));
    expect(stale, `${TEST_NAME}: BINDING_SKILL_KINDS nie obejmuje rodzajów wiązania z rejestru`).toEqual([]);
  });

  it('every ambiguous name is a skill source or a binding kind', () => {
    const members = new Set(UNION_MEMBERS);
    const stale = AMBIGUOUS_UNION_NAMES.filter((name) => !members.has(name));
    expect(stale, `${TEST_NAME}: AMBIGUOUS_UNION_NAMES zawiera nazwy spoza SKILL_SOURCES i rodzajów wiązania`).toEqual([]);
  });

  it('owner files exist', () => {
    assertFilesExist(TEST_NAME, [WRITING_STYLES, ROW_OWNER]);
    expect(DECLARATION.test(readRepoFile(WRITING_STYLES)), `${TEST_NAME}: brak deklaracji SKILL_SOURCES w ${WRITING_STYLES}`).toBe(true);
  });

  it('every closed union of skill sources and binding kinds is on the ledger', () => {
    const files = productionFiles().filter((file) => file !== ROW_OWNER);
    const found = files.flatMap((file) =>
      scanFiles([file], (source) =>
        matchLiteralUnions(file === WRITING_STYLES ? blankDeclaration(source) : source, UNION_MEMBERS, AMBIGUOUS_UNION_NAMES),
      ),
    );
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
