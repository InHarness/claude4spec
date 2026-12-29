/**
 * Registry ratchet T12 — skill MCP server names and skill REST route segments
 * outside their owners.
 *
 * The skill servers (`skill-tools`, `spec-skill-tools`) and the skill routers
 * (`/skills`, `/spec-skills`) are defined in four owner files. Every other
 * production file that spells such a name out again — the mount point, the
 * operation registry and profiles, HTTP clients, CLI commands — consumes the
 * name as a literal instead of reading it from a registry. This test counts
 * those literals in every production file under `src/` except the owners:
 *
 * - a server name: the whole literal, or a segment bounded by the literal's
 *   edge or by a separator `.`, `/`, `__` (`'skill-tools.load_skill_file'`,
 *   `'mcp__skill-tools__load_skill_file'`); `skill-tools` inside
 *   `spec-skill-tools` does not count (`matchServerNames`);
 * - a route: a literal starting with `/` or `/api/` whose FIRST segment is
 *   `skills` or `spec-skills`, followed by `/`, `?`, `${` or the end of the
 *   literal (`matchRouteSegments`). The skills root path
 *   (`.claude4spec/skills/`, `.claude/skills`), `/pages/skills`, a bare
 *   `'skills'` and the native `Skill()` are no hit.
 *
 * Every hit must be on a ledger below; the ledgers follow the scan of HEAD.
 */

import { describe, expect, it } from 'vitest';
import { SPEC_SKILL_TOOLS_SERVER } from '../../../src/server/mcp/spec-skill-tools.js';
import {
  assertFilesExist,
  assertRatchet,
  matchRouteSegments,
  matchServerNames,
  productionFiles,
  readRepoFile,
  scanFiles,
  type Found,
  type RatchetEntry,
} from './registry-ratchet.js';

const TEST_NAME = 'registry ratchet T12 (nazwy serwerów MCP i trasy REST skilli poza właścicielem)';

/**
 * The skill MCP server names. The code holds no single list of server names:
 * `spec-skill-tools` has a constant (imported), `skill-tools` is only the
 * literal passed to `createMcpServer` in its builder, so it is written here —
 * the exception to "names come from a declaration in code" (criterion 1). A
 * test below holds the builder to this literal, so it cannot rot unnoticed.
 */
const SKILL_TOOLS_SERVER = 'skill-tools';
export const SKILL_SERVER_NAMES: readonly string[] = [SKILL_TOOLS_SERVER, SPEC_SKILL_TOOLS_SERVER];

/**
 * The first segments of the skill REST routes. No declaration lists them (each
 * router is mounted under a literal in `project-context.ts`), so they are
 * written here — the same exception of criterion 1.
 */
export const SKILL_ROUTE_SEGMENTS: readonly string[] = ['skills', 'spec-skills'];

const SKILL_TOOLS_OWNER = 'src/server/mcp/skill-tools.ts';
const SPEC_SKILL_TOOLS_OWNER = 'src/server/mcp/spec-skill-tools.ts';

/**
 * The owners, not scanned: the two server builders (the only places where the
 * server name is a definition) and the two routers of the skill routes.
 */
export const SKILL_SURFACE_OWNERS: readonly string[] = [
  SKILL_TOOLS_OWNER,
  SPEC_SKILL_TOOLS_OWNER,
  'src/server/routes/skills.ts',
  'src/server/routes/spec-skills.ts',
];

/**
 * The one "not a route" exception, kept OUT of the ledger: the `/skills` entry
 * of the chat editor's slash popover (`label: '/skills'`) is a slash command,
 * not a REST route, but it has the route's shape. It is matched strictly by
 * (file, literal, count = 1): if it disappears, moves or a second such literal
 * appears in that file, the test goes red, so the exception cannot become a
 * loophole.
 */
const NOT_A_ROUTE = { file: 'src/client/skills/specSkillsSource.ts', literal: '/skills', count: 1 } as const;

const known = (file: string, literal: string, count: number, reason: string): RatchetEntry => ({
  file,
  literal,
  count,
  kind: 'znane',
  reason,
});

const SERVER_LEDGER: RatchetEntry[] = [
  known(
    'src/server/mcp/surface.ts',
    'skill-tools',
    2,
    "Zewnętrzna powierzchnia MCP podaje etykietę serwera literałem (name: 'skill-tools') i importuje builder ścieżką './skill-tools.js', zamiast czytać nazwę z rejestracji serwera.",
  ),
  known(
    'src/server/operations/core-operations.ts',
    'skill-tools',
    1,
    "Rejestr operacji wskazuje renderowanie load_skill_file literałem '<serwer>.<narzędzie>' (renderings.internal: 'skill-tools.load_skill_file').",
  ),
  known(
    'src/server/operations/core-operations.ts',
    'spec-skill-tools',
    1,
    "Rejestr operacji wskazuje renderowanie update_skill_file literałem 'spec-skill-tools.update_skill_file' zamiast SPEC_SKILL_TOOLS_SERVER.",
  ),
  known(
    'src/server/operations/profiles.ts',
    'spec-skill-tools',
    1,
    "Profile wiążą flagę specSkillTools z nazwą serwera literałem (['specSkillTools', 'spec-skill-tools']) zamiast SPEC_SKILL_TOOLS_SERVER.",
  ),
  known(
    'src/server/routes/agent-turn.ts',
    'skill-tools',
    2,
    "Tura montuje serwer pod kluczem-literałem ('skill-tools': () => buildSkillToolsServer(...)) i importuje builder ścieżką '../mcp/skill-tools.js'.",
  ),
  known(
    'src/server/routes/agent-turn.ts',
    'spec-skill-tools',
    1,
    "Import modułu właściciela ścieżką '../mcp/spec-skill-tools.js' (sama stała SPEC_SKILL_TOOLS_SERVER nie jest literałem i nie jest liczona).",
  ),
  known(
    'src/server/services/chat-context.ts',
    'skill-tools',
    2,
    "Listy narzędzi wbudowanych subagentów (spec-explore, diff-explore) wypisują 'mcp__skill-tools__load_skill_file' literałem.",
  ),
  known(
    'src/server/services/plugin-subagents.ts',
    'skill-tools',
    1,
    'Rama hosta subagentów pluginu wskazuje kanał skilli literałem mcp__skill-tools__load_skill_file w prozie promptu.',
  ),
  known(
    'src/server/services/system-prompt/blocks/m52-spec-skills.ts',
    'spec-skill-tools',
    1,
    "Blok M52 powtarza nazwę serwera we własnej stałej (SPEC_SKILL_TOOLS = 'spec-skill-tools') zamiast importować SPEC_SKILL_TOOLS_SERVER.",
  ),
  known(
    'src/server/workspace/project-context.ts',
    'spec-skill-tools',
    1,
    "Import modułu właściciela ścieżką '../mcp/spec-skill-tools.js'.",
  ),
];

const ROUTE_LEDGER: RatchetEntry[] = [
  known(
    'src/bin/c4s/commands/list-skills.ts',
    '/skills',
    1,
    "Komenda CLI list-skills deleguje do trasy literałem (delegateGet(args, '/skills', …)).",
  ),
  known(
    'src/bin/c4s/commands/load-skill-file.ts',
    '/skills',
    1,
    'Komenda CLI load-skill-file składa trasę literałem `/skills/${encodeURIComponent(slug)}`.',
  ),
  known(
    'src/client/lib/skills-api.ts',
    '/api/skills',
    1,
    'Klient HTTP listingu skilli składa trasę literałem `/api/skills?contextType=…`.',
  ),
  known(
    'src/client/lib/spec-skills-api.ts',
    '/api/spec-skills',
    2,
    'Klient HTTP M52 wpisuje trasy literałami (/api/spec-skills/exposed-projects, /api/spec-skills/style-forks).',
  ),
  known(
    'src/server/workspace/project-context.ts',
    '/skills',
    1,
    "Miejsce montażu routera skilli podaje segment literałem (router.use('/skills', …)).",
  ),
  known(
    'src/server/workspace/project-context.ts',
    '/spec-skills',
    1,
    "Miejsce montażu routera M52 podaje segment literałem ('/spec-skills').",
  ),
];

const corpus = (): string[] => {
  const owners = new Set(SKILL_SURFACE_OWNERS);
  return productionFiles().filter((file) => !owners.has(file));
};

describe(TEST_NAME, () => {
  it('owner files exist', () => {
    assertFilesExist(TEST_NAME, SKILL_SURFACE_OWNERS);
  });

  it('the written server name is still the one its builder defines', () => {
    expect(
      /createMcpServer\(\s*\{\s*name:\s*'skill-tools'/.test(readRepoFile(SKILL_TOOLS_OWNER)),
      `${TEST_NAME}: ${SKILL_TOOLS_OWNER} nie buduje już serwera o nazwie '${SKILL_TOOLS_SERVER}' — popraw SKILL_TOOLS_SERVER`,
    ).toBe(true);
  });

  it('every skill MCP server name outside the owners is on the ledger', () => {
    const found = scanFiles(corpus(), (source) => matchServerNames(source, SKILL_SERVER_NAMES));
    assertRatchet(`${TEST_NAME} — serwery`, found, SERVER_LEDGER);
  });

  it('the "not a route" exception matches exactly and stays off the ledger', () => {
    expect(
      ROUTE_LEDGER.some((e) => e.file === NOT_A_ROUTE.file && e.literal === NOT_A_ROUTE.literal),
      `${TEST_NAME}: wyjątek „nie trasa” nie może być pozycją listy zapadki`,
    ).toBe(false);
    const hits = scanFiles([NOT_A_ROUTE.file], (source) => matchRouteSegments(source, SKILL_ROUTE_SEGMENTS));
    expect(
      hits.map((f) => ({ file: f.file, literal: f.literal, count: f.count })),
      `${TEST_NAME}: wyjątek „nie trasa” w ${NOT_A_ROUTE.file} musi dawać dokładnie jedno trafienie '${NOT_A_ROUTE.literal}' (label komendy slash)`,
    ).toEqual([{ ...NOT_A_ROUTE }]);
  });

  it('every skill REST route outside the owners is on the ledger', () => {
    const found = scanFiles(corpus(), (source) => matchRouteSegments(source, SKILL_ROUTE_SEGMENTS));
    const isException = (f: Found): boolean =>
      f.file === NOT_A_ROUTE.file && f.literal === NOT_A_ROUTE.literal && f.count === NOT_A_ROUTE.count;
    assertRatchet(
      `${TEST_NAME} — trasy`,
      found.filter((f) => !isException(f)),
      ROUTE_LEDGER,
    );
  });
});
