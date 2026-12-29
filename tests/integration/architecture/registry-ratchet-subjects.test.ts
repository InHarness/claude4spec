/**
 * Registry ratchet T2 — comparisons with a subject id.
 *
 * Whether a project has a subject (pages, entities, plans, …) is read from its
 * capability model, built from the subject registry — not from comparing the
 * subject id with a literal. This test counts, in every production file under
 * `src/` except the owners, the comparisons of an id of {@link HOST_SUBJECT_IDS}
 * with an operand that holds a subject:
 *
 * - `X === L`, `X !== L`, `L === X`, `L !== X` and `case L:` (operand of the
 *   `switch`), where the last identifier of `X` is `przedmiot`, `subject` or
 *   `subjectId`;
 * - `R.has(L)` and `R.includes(L)`, where `R` ends in `capabilities`, `caps`,
 *   `capabilitySet`, `subjects` or `model`.
 *
 * `include.includes('pages')` and comparisons of `rootId`/`id`/`dir` are no
 * hit: those operands hold other names that happen to share the spelling.
 * Every hit must be on the ledger below; the ledger follows the scan of HEAD.
 */

import { describe, it } from 'vitest';
import { HOST_SUBJECT_IDS } from '../../../src/shared/subjects.js';
import {
  assertFilesExist,
  assertRatchet,
  matchComparisons,
  productionFiles,
  scanFiles,
  type Operand,
  type RatchetEntry,
} from './registry-ratchet.js';

const TEST_NAME = 'registry ratchet T2 (id przedmiotu)';

/**
 * The owners of the subject ids, skipped by the scan:
 * - `src/shared/subjects.ts` — declares the ids (`HOST_SUBJECT_IDS`);
 * - `src/server/project-types/capabilities.ts` — the subject registry and its
 *   validation (`SUBJECT_REGISTRY_INVALID`).
 */
const OWNERS = ['src/shared/subjects.ts', 'src/server/project-types/capabilities.ts'];

const OPERAND_NAMES = new Set(['przedmiot', 'subject', 'subjectId']);
const RECEIVER_SUFFIXES = ['capabilities', 'caps', 'capabilitySet', 'subjects', 'model'];

const operand = (o: Operand): boolean => o.last !== null && OPERAND_NAMES.has(o.last);

const receiver = (o: Operand): boolean => o.last !== null && RECEIVER_SUFFIXES.some((suffix) => o.last?.endsWith(suffix));

const known = (file: string, literal: string, count: number, reason: string): RatchetEntry => ({
  file,
  literal,
  count,
  kind: 'znane',
  reason,
});

const ACCESS_DENIED = 'Komunikat odmowy dostępu mapuje id przedmiotu na kategorię literałem zamiast brać ją z rejestru przedmiotów.';
const PROFILES = 'classOfCell rozgałęzia się na przedmiocie komórki (przedmiot === …) zamiast czytać klasę z rejestru przedmiotów.';
const SKILL_TEMPLATE = 'Szablon zewnętrznego skilla wybiera wariant po obecności przedmiotu entities nazwanego literałem.';

const LEDGER: RatchetEntry[] = [
  known('src/client/lib/landing.ts', 'pages', 1, 'Wybór strony lądowania sprawdza przedmiot pages po nazwie w zbiorze zdolności projektu.'),
  known('src/server/access/access-denied.ts', 'patches', 1, ACCESS_DENIED),
  known('src/server/access/access-denied.ts', 'releases', 1, ACCESS_DENIED),
  known('src/server/access/access-denied.ts', 'skills', 1, ACCESS_DENIED),
  known(
    'src/server/core/plugin-host/project-host.ts',
    'entities',
    1,
    'Host wtyczki ustala hasEntities literałem entities na liście przedmiotów typu projektu.',
  ),
  known('src/server/external-skills/external-skills-service.ts', 'entities', 1, SKILL_TEMPLATE),
  known('src/server/external-skills/refactor-template.ts', 'entities', 1, SKILL_TEMPLATE),
  known('src/server/external-skills/spec-reader-template.ts', 'entities', 1, SKILL_TEMPLATE),
  known('src/server/mcp/surface.ts', 'entities', 1, 'Powierzchnia MCP ukrywa narzędzia encji po literale entities w zbiorze zdolności.'),
  known('src/server/operations/profiles.ts', 'briefs', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'consultations', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'plans', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'remote-runs', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'threads', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'workflow', 1, PROFILES),
  known('src/server/operations/profiles.ts', 'workflow-runs', 1, PROFILES),
  known(
    'src/server/routes/agent-turn.ts',
    'pages',
    3,
    'Tura agenta gasi bloki promptu i język specyfikacji po literale pages w zbiorze zdolności projektu.',
  ),
  known('src/server/routes/agent-turn.ts', 'plans', 1, 'Tura agenta ustala hasPlans literałem plans w zbiorze zdolności projektu.'),
  known('src/server/services/chat-context.ts', 'briefs', 1, 'Subagent diff-explore włączany po literale briefs w zbiorze zdolności.'),
  known('src/server/services/chat-context.ts', 'entities', 1, 'Kontekst czatu sprawdza przedmiot entities po nazwie w zbiorze zdolności.'),
  known(
    'src/server/services/context-types/registry.ts',
    'plans',
    1,
    'Walidacja rejestru typów kontekstu wymaga nośnika planów po literale plans w zbiorze zdolności.',
  ),
];

describe(TEST_NAME, () => {
  it('owner files exist', () => {
    assertFilesExist(TEST_NAME, OWNERS);
  });

  it('every subject id comparison outside the owners is on the ledger', () => {
    const files = productionFiles().filter((file) => !OWNERS.includes(file));
    const found = scanFiles(files, (source) => matchComparisons(source, HOST_SUBJECT_IDS, { operand, receiver }));
    assertRatchet(TEST_NAME, found, LEDGER);
  });
});
