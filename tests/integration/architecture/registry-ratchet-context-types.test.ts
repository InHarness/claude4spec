/**
 * Registry ratchet T5 — context type literals in the skill domain.
 *
 * A skill does not name the context type it serves: which skill binds a turn is
 * read from the context-type registry row (`Wiążący skill`), not written into
 * the skill domain as a value literal. This test counts every quoted literal
 * (`'X'`, `"X"` or a whole template `` `X` ``) whose content is a value of the
 * registry (`CONTEXT_TYPE_ROWS.map((r) => r.value)`), searched only in the
 * skill domain files ({@link SKILL_DOMAIN_FILES}, the same set as T4).
 *
 * The owner of the values — `src/server/services/context-types/registry.ts`
 * and the rows in `src/server/services/context-types/rows/*.ts` — is not part
 * of the scanned set; the test asserts it. Every hit must be on the ledger
 * below; the ledger follows the scan of HEAD.
 */

import { describe, expect, it } from 'vitest';
import { CONTEXT_TYPE_ROWS } from '../../../src/server/services/context-types/registry.js';
import { assertFilesExist, assertRatchet, matchQuotedLiterals, scanFiles, type RatchetEntry } from './registry-ratchet.js';
import { SKILL_DOMAIN_FILES } from './skill-domain-files.js';

const TEST_NAME = 'registry ratchet T5 (literał typu kontekstu w domenie skilli)';

/** The owner of the context type values: the registry and its contributed rows. */
const OWNER_REGISTRY = 'src/server/services/context-types/registry.ts';
const OWNER_ROWS_DIR = 'src/server/services/context-types/rows/';

const isOwner = (file: string): boolean => file === OWNER_REGISTRY || file.startsWith(OWNER_ROWS_DIR);

const known = (file: string, literal: string, count: number, reason: string): RatchetEntry => ({
  file,
  literal,
  count,
  kind: 'znane',
  reason,
});

const LEDGER: RatchetEntry[] = [
  known(
    'src/client/skills/chatSkillListing.ts',
    'chat',
    1,
    'Listing skilli czatu wpisuje typ kontekstu literałem (CHAT_SKILL_CONTEXT = chat) zamiast brać wartość z rejestru typów kontekstu.',
  ),
  known(
    'src/server/services/brief-authoring-skill.ts',
    'codebase_chat',
    2,
    'Skill pisania briefu nazywa swój typ kontekstu literałem w deklaracji contextTypes: [codebase_chat] zamiast czytać wiązanie z wiersza rejestru. Drugie wystąpienie to "codebase_chat" w prozie template ciała skilla (<interaction_context type="codebase_chat">): proza w literale, nie komentarz, więc skaner liczy je zgodnie z regułą dopasowania.',
  ),
];

describe(TEST_NAME, () => {
  it('skill domain files exist', () => {
    assertFilesExist(TEST_NAME, SKILL_DOMAIN_FILES);
  });

  it('the owner of the context type values is outside the scanned set', () => {
    assertFilesExist(TEST_NAME, [OWNER_REGISTRY]);
    expect(SKILL_DOMAIN_FILES.filter(isOwner), `${TEST_NAME}: właściciel wartości typów kontekstu w zbiorze plików domeny skilli`).toEqual([]);
  });

  it('every context type literal in the skill domain is on the ledger', () => {
    const values = CONTEXT_TYPE_ROWS.map((r) => r.value);
    expect(values.length, `${TEST_NAME}: rejestr typów kontekstu jest pusty`).toBeGreaterThan(0);
    const found = scanFiles(SKILL_DOMAIN_FILES, (source) => matchQuotedLiterals(source, values));
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
